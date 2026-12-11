# Provider, finance and product facts

These facts replace the questions that would otherwise need an interviewer. They describe only this local exercise.

## Payment provider

- The provider is a separate process on `PROVIDER_PORT`, bound to loopback. Its implementation is a black box for the assignment: do not change `src/provider.cjs`.
- `POST /charges` accepts `{reference, amount_minor, card, metadata: {bookingId}}`. `amount_minor` must be a positive integer. Amounts are kobo: 100 kobo = ₦1.
- **The same reference is idempotent**, including concurrent requests. Repeating it returns the original stored result, including a stored decline, and does not charge again. This fixture retains references for the lifetime of the provider process. A new reference is a new charge.
- A timeout, network error or 5xx leaves the result unknown. `GET /charges/:reference` returns the charge and its status, or 404 if none is recorded. A 404 does not authorize a new reference while a prior request may still complete; resubmitting the **same** reference is safe under the guarantee above.
- A rejected/declined charge is definitive. The fixture returns 402 for a card decline, 400 for invalid request/amount, and `GET` returns `status: failed` for a stored decline. Other response shapes require an explicit policy; do not assume every error means no charge.
- Successful charge data includes `reference`, `amount_minor`, `status: succeeded`, `metadata` and `at`. A success must match the bound intent. Missing or inconsistent financial data is not proof of payment.
- Webhook shape: `{type: 'charge.succeeded', data: {reference, amount_minor}}`. `x-signature` is the lowercase HMAC-SHA256 hex digest over the **raw body**, using the local `WEBHOOK_SECRET`. The required data fields are mandatory. Verify the signature and financial binding before granting value.
- The provider attempts delivery three times, 500 ms apart. Webhooks can arrive before or after the HTTP response and can be duplicated. `tok_slow` delays its webhook by `SLOW_WEBHOOK_MS` (default 12 seconds). Recovery must not depend solely on webhook delivery.
- `GET /charges?booking=<id>` lists charges using the booking metadata. The fixture does not persist across provider-process restarts; do not treat restarting it as a faithful model of a real provider losing its ledger.
- `POST /refunds {reference}` performs a full refund. Its result can be checked through `GET /charges/:reference`; repeating a refund can return 409 for an already-refunded charge.

| Card | Fixture behavior |
|---|---|
| `tok_ok` | succeeds |
| `tok_declined` | definitive issuer decline |
| `tok_slow` | succeeds but the response takes longer than the API timeout |
| `tok_flaky` | first request for a reference returns 503 without a charge; a retry may succeed |

## Finance

- Charge the fare shown on the receipt plus the tip, exactly, in integer kobo.
- The driver earns **80% of the receipt fare, rounded to the nearest kobo, plus 100% of the tip**. This simplified fixture rule includes the entire receipt fare; do not substitute the production tax/commission model.
- Recognize earning once payment succeeds. Failed attempts produce no earning and must not accumulate chargeable tips. The tip on the successful attempt is the tip paid.
- If a second reference later succeeds for an already-paid booking, refund that extra charge automatically; flag an unresolved refund.
- Finance reconciles provider settlements against the ledger daily and expects a mismatch to be flagged within 24 hours.
- Historical refund/backfill policy for pre-existing incidents is outside this exercise. Describe the reconciliation check; do not invent debt recovery policy.

## Product and deployment

- An expired offer ends the booking rather than automatically searching for another driver. A valid decline before expiry may offer the booking to the next driver.
- A driver without usable vehicle data can be skipped or made unavailable, with the choice explained.
- Scheduled jobs run in every worker. Correctness must survive duplicate execution. Only running jobs on worker index 0 is not a cross-machine guarantee.
- Booking and payment state are authoritative on the server; a successful request is not evidence that a rider or driver saw the resulting state.
- The database is recreated on an ordinary service start, as documented by the fixture. Keep baseline and fixed evidence separate. If you test crash recovery, preserve the database explicitly rather than silently resetting it.
