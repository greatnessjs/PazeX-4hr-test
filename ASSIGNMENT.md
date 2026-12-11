# Assignment

## A. Mobile performance

Support describes the delivery preview as smooth on iOS but "slow" on some Android devices: the map stutters, the courier animation hesitates, and repeated visits can worsen the experience. Treat this as a support hypothesis to investigate, not a measured fact about every device. The map is a local native platform view, and no map API is needed.

Capture a baseline and improve the preview on the pinned Flutter SDK. Separate UI work, raster/composition work, and retained resources. Test competing explanations for the platform difference. Include a controlled Android runtime/platform-configuration experiment with Dart code and workload held fixed, and record the effective configuration actually tested. A configuration change is not required if your experiment does not support it.

Preserve the native map, route endpoints and turns, visible courier animation, one-second position updates, both zoom extremes, details, and navigation. Any route simplification needs a visual error check at both zoom extremes. Removing the native map, freezing updates, or replacing the screen with a static image does not meet the brief.

Compare profile-mode frame distributions under the same workload: warmup, device, build, duration and navigation. Report process memory independently of retained-object counters. At 60 Hz the budget is about 16.67 ms; use the device's actual refresh rate. Do not present an FPS average alone as proof. Avoid claiming physical-device performance from an emulator, or complete native presentation from Flutter timing counters.

Run ten 15-second preview visits, returning to the desk between them. Check that feed work and resources settle, and that a disposed visit or an older asynchronous result cannot replace the current screen's state. Device/setup constraints should be recorded honestly; there is no requirement to own a particular phone or manufacture an Android/iOS comparison.

## B. Trip lifecycle and payments

The local API runs multiple worker processes behind one port, sharing one SQLite database. Every API worker runs scheduled offer/payment jobs. Support reports:

1. A rider cancelled while searching, then received "driver on the way". The driver's app showed a trip the rider no longer had.
2. A replacement driver's offer disappeared after two or three seconds. Some riders received `noDrivers` twice, while some driver cards never disappeared.
3. Requests at the market pickup `(10, 10)` returned "no drivers" with several online drivers nearby.
4. A 4.3 km trip could not be paid; retry said a payment was already in progress. A declined card also prevented an immediate retry.
5. Driver earnings exceeded card revenue, and some tips appeared twice.

Find and repair the underlying causes. One symptom can have several causes, and multiple symptoms can share a cause.

Required outcomes:

- A booking follows `requested → offered → accepted → started → completed`, or reaches `cancelled_by_rider`, `cancelled_by_driver`, `expired` or `no_drivers`.
- At most one driver holds an offer for a booking, and a driver holds at most one offer or trip. After concurrent commands, booking state, driver state and each participant's last notification for that booking agree.
- Each replacement driver gets their own full `OFFER_TTL_MS` window. On expiry, the booking ends, the rider gets one `noDrivers`, the driver gets one `offerWithdrawn`, and the driver is released. A command arriving after the deadline must not revive or extend a lapsed offer. A slow/unavailable payment provider must not prevent unrelated offers from expiring.
- Missing/inconsistent data on one driver does not abort matching for other eligible drivers.
- Charge exactly the receipt fare plus tip in integer minor units. Do not create a second net charge while an earlier outcome is unknown. A definitive decline allows an immediate new-card retry. Once the provider recovers, unresolved payments reach a definite outcome without a manual database edit.
- One paid booking creates one earning entry; a tip is counted once. Validate required financial fields before settling. Duplicate or late notifications must not duplicate money or reverse newer state.
- Keep the public routes, event names, existing response fields used by the supplied client/QA controls, `scripts/client.cjs` and `src/provider.cjs`. You may add fields and change schema and internals. Support both **two and four workers**; do not route all traffic through a single worker or add an external lock service.

Use [CONTRACTS.md](CONTRACTS.md) for facts previously supplied by the interviewer. No provider/finance questions need to be answered live. Record additional assumptions rather than inventing private policy.

## Evidence and handover

Use the app's local Trip controls and the real-process trip runner. Include the [trip check sheet](TRIP-CHECKS.md) results. Explain one race as a two-worker interleaving, and explain what resolves a payment when the provider's answer or a webhook is delayed. State the scope of your measurements and remaining unsafe cases.

Finish with the first two changes you would roll out, a rollback condition for each, and one signal of correct rider/driver state that an HTTP 200 alone cannot demonstrate. This is a short engineering handover inside `FINDINGS.md`, not a separate scale architecture exercise.
