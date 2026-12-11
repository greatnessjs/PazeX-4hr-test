# Findings

## Trip lifecycle and payments

**Evidence.** Supplied runner: starter **0/8** (`evidence/starter-trip-results-2.json`), fixed **8/8 with 2 and 4 workers** (`trip-results-2.json`, `trip-results.json`), stable over 3 repeats. `exercises/lifecycle/test/regressions.test.cjs` adds 5 real-process cases (concurrent requests, late accept, concurrent pay, replayed/tampered webhooks, provider 503): all fail on the starter, pass now.

**How the issues were found** (starter, fresh `npm start` per scenario):

| Command | Starter observation |
|---|---|
| `npm run reproduce -- cancel-accept` | Accept and cancel both 200 in 4/6 rounds; 3/6 end `accepted` after a successful cancel; rider events in either order |
| `npm run reproduce -- rematch` | Replacement offer expired at 2.8 s old (TTL 8 s); rider got `noDrivers` twice; replacement driver never told |
| `npm run reproduce -- market` | `no_drivers` with d3–d7 available within 5 km |
| `npm run reproduce -- pay` | 502 (1034.12 × 100 = 103411.99999… kobo, rejected by provider); retry 409 "payment already in progress" |
| `node qa/trips.cjs --workers=2` | 0/8, including 2 net charges for one trip and a signed event without amount marking a booking paid |

| Ticket | Cause | Fix |
|---|---|---|
| 1 | Read-check-write across separate statements; notifications written afterwards | Each transition is one `BEGIN IMMEDIATE` transaction that re-reads and compare-and-sets status; notifications commit with it |
| 2 | Expiry from `created_at`; every worker expired unconditionally; no `offerWithdrawn` | Per-offer `offer_expires_at`; conditional expiry notifies rider and driver once and releases the driver; late accept/decline refused |
| 3 | Nearest driver `d3` has no vehicle; `vehicle.category` threw and aborted matching | Drivers without usable vehicle data are skipped (left available: their data is wrong, not their availability); per-driver errors contained |
| 4 | Unknown intent blocked retry; `expireIntents` then allowed a second reference; decline returned 502 | Retries re-submit the same reference; only a definitive decline frees the booking, returning 402; `expireIntents` removed |
| 5 | Unrounded kobo; tips inserted per attempt and summed | Integer fare/tip on the intent; charge, earning, tip, notifications settle in one transaction when provider data matches; unique indexes per booking |

**Race (ticket 1, starter), booking B offered to D.**
1. W1 (accept) reads B `offered` → valid.
2. W2 (rider cancel) reads B `offered` → valid.
3. W2 writes `cancelled_by_rider`, frees D, notifies `tripCancelled`.
4. W1 writes `accepted`, sets D `on_trip`, notifies `tripAccepted`.

The cancel returned 200, yet the rider sees "driver on the way" and D holds a trip the rider no longer has. Now step 4 re-reads B inside its transaction, sees the cancel and returns 409; SQLite's write lock orders transactions across processes.

**Payment outcomes.** Intent states: `pending` (unknown), `succeeded`, `failed`, `refund_due`, `refunded`.
- Timeout, network error, 5xx or unexpected shape keeps the reference `pending`; the API returns `status: pending`.
- Retries and a recovery job in every worker re-submit the same reference; the provider returns the stored result without charging again, so the outcome becomes definite when it recovers. Webhooks are a second path, not the only one.
- Value is granted only when reference and integer `amount_minor` match the intent. A signed webhook without `amount_minor` gets 400; duplicates find the intent settled.
- A success that cannot be applied (booking already paid) becomes `refund_due` and is refunded by a job, or stays flagged.
- Separate non-overlapping job timers keep a stalled provider from delaying offer expiry.

**Remaining risks.** Recovery retries indefinitely with no alert; an unexpected provider status (e.g. `refunded`) leaves an intent `pending` with `last_error`; synchronous SQLite blocks a worker while waiting for the write lock; a driver going offline mid-offer is released only by expiry. Reconciliation (not built): daily, match ledger `rider_charge`/`refund` to provider settlements by reference; flag one-sided references, amount mismatches and `refund_due` older than an hour.

## Mobile preview

**Scope.** Emulator only (`sdk_gphone64_arm64`, Android 16, 60 Hz, 16.67 ms budget); not evidence about physical phones or iOS. Identical profile-mode workload: `tool/profile_visits.sh <label> <device> [flags]`, 5 s warmup, ten 15 s visits returning to the desk. Engine `FrameTiming` per frame; `dumpsys meminfo` every 5 s. Data: `evidence/mobile-*`.

**Causes (starter).** Visit listeners never cancelled; each re-decoded the 1024×1024 marker every second and retained it; `route.json` parsed every animation frame; whole screen including the native map transform rebuilt per frame; route path re-recorded per frame; feed timer never stopped.

| ~9,000 frames each | Before | After |
|---|---|---|
| UI build p50 / p95 / p99 ms | 2.60 / 4.41 / 6.60 | 0.78 / 1.58 / 2.62 |
| Raster p95 / p99 ms | 22.6 / 32.6 | 17.8 / 24.9 |
| Frames with total span > 33 ms | 839 | 195 |
| UI p95, visit 1 → 10 | 3.8 → 4.5 (peak 5.4) | 1.3 → 1.5 |
| Marker images / feed listeners after 10 visits | 1,101 / 11 | 1 / 0 |
| Route parses per visit | ~880 | 0 (one per app run) |
| Feed ticks during 5 s idle | 5 | 0 |
| Process PSS first → last sample | 127.9 → 141.8 MB | 123.8 → 133.6 MB |

- UI work fell ~3× and no longer grows across visits.
- Raster p50 stays ~16 ms in both: raster is still the bottleneck. On the emulator it includes host GPU translation, so only the tail is informative (p99 −24%, long frames −77%).
- PSS rises in both runs and is not settled. The emulator reports 0 graphics memory, so the starter's ~4 MB textures per decode are invisible here; the object counters show the leak and fix, PSS does not.
- `test/preview_lifecycle_test.dart` checks repeated visits leave no listener, stop the timer and decode once. The preview ignores updates after dispose and any update older than the one shown.

**Android configuration experiment.** Same fixed code, `--no-enable-impeller`. Effective: default logged "Impeller rendering backend (OpenGLES)"; the flagged run logged no Impeller line (Skia). Skia: raster p95 18.7 vs 17.8 ms, p99 32.3 vs 24.9 ms, long frames 426 vs 195, worst in the first visits. Not supported; default kept. Untested: platform-view composition under the blur/opacity layers, Vulkan on real devices, removing `BackdropFilter` (design change) and decoding the marker at display size.

## Rollout

1. **Transactional lifecycle and per-offer deadlines.** Roll back if accept/cancel 409 or `no_drivers` rates rise materially, or any booking/driver state mismatch appears.
2. **Same-reference payment retry and recovery.** Roll back the API path (keep data) if provider charges per paid booking ≠ 1 or daily ledger charges ≠ provider settlements.

**Signal beyond HTTP 200:** each participant's last notification for a booking matches its committed status, and the driver's `state` agrees (`accepted` ↔ `on_trip`, terminal ↔ `available`).

## LLM use

- Rejected: an LLM suggestion to send notifications after the transaction commits; it reintroduced cross-worker ordering failures.
- Rejected: expiring unknown intents after a TTL; that enabled the double charge.
- Accepted: compare-and-set transactions instead of a lock service; re-submitting the same reference rather than trusting a `GET` 404.
- Accepted with changes: a `traceAction` profiling harness failed on Android (VM service unreachable); replaced by `FrameTiming` collection.

## Time

TIME_SPENT
