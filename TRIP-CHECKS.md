# Complete local trip checks

Run the automated journey checks with both worker counts. Then use **Trip controls** in the Flutter app to check the screen behavior. Match evidence to a booking ID, card, amount and final state. Do not report an HTTP response alone as a completed check.

| Journey | Actions | Required observations |
|---|---|---|
| Complete and pay | Request at depot, accept, start, open preview, close it, complete at 4.3 km, pay `tok_ok`, retry | Receipt agrees with one provider charge; one earning; correct final participant state; retry adds no money |
| Cancel/accept race | Send accept and rider cancel concurrently | One coherent final booking/driver state; no cancelled trip revived; notification order agrees |
| Replacement | Let most of the first offer window elapse, decline, wait for the second offer | Second driver gets a full window; eventual expiry notifies both parties once and releases the driver |
| Market | Request a standard trip at `(10, 10)` | A missing vehicle on one nearby driver does not prevent other eligible drivers being offered |
| Decline and retry | Complete a trip; pay `tok_declined` with a tip; retry `tok_ok` | Immediate retry succeeds; only one successful charge, earning and tip |
| Unknown charge | Complete; use `tok_slow`; retry before the delayed result; wait past the webhook | One net charge; definite eventual payment/earning; duplicate/late delivery adds nothing |
| Provider stall | Make provider requests time out while a different trip waits for offer expiry, then restore the provider | Unrelated dispatch deadlines hold; uncertain payments recover automatically with one charge and earning each |
| Invalid financial payload | Deliver a signed success event without its required amount | No booking is marked paid and no financial entry is created from incomplete proof |

## Manual app checks

1. In Trip controls, request a depot trip as the fixture rider. Accept and start as its assigned fixture driver. Keep the booking ID in your notes.
2. Open that trip's preview for 15 seconds. Observe live position/animation, both zoom extremes, and details. Return to controls and complete/pay. Confirm the server's receipt and payment state. Repeat a complete trip after another booking was cancelled.
3. For the performance/lifecycle experiment, perform ten preview visits of 15 seconds, returning between visits. You may use one started trip across these visits to isolate the navigation workload; complete it afterward. Compare before/after with the same device, build mode, zoom/actions and warmup.
4. Verify resource behavior while on screen and after leaving. Include a check that updates remain fresh and older async work cannot change a newer screen.
5. Show a reproducible before/after failure or fix, and distinguish app timing counters, process memory, actual screen behavior, and the API's persisted state.

The short runner covers common journeys, not every ordering, packet loss or outage. Tests you add should verify a meaningful failure mode rather than merely assert that the rewritten functions were called.
