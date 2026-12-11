# Four-hour engineering take-home

Investigate a Flutter delivery preview and a multi-worker trip/payment API. The application uses generated routes, invented accounts, and a local payment-provider stand-in. There are no production credentials or services.

**Time limit: four hours of work after the toolchains and starter build successfully.** Stop at four hours. Submit incomplete work with clear evidence and remaining risks. Using an LLM and public documentation is allowed. Include a short record of the important suggestions you accepted or rejected.

## Your assignment

| Work | Suggested budget |
|---|---:|
| Read the brief and capture reproducible baselines | 15 min |
| Improve the mobile preview, with measured evidence | 105 min |
| Repair trip lifecycle and payment correctness | 90 min |
| Run complete local trip journeys and regressions | 20 min |
| Finish findings and handover | 10 min |
| **Total** | **240 min** |

Read [the assignment](ASSIGNMENT.md), [setup](SETUP.md), [provider/product facts](CONTRACTS.md), and [trip check sheet](TRIP-CHECKS.md). `exercises/mobile` and `exercises/lifecycle` contain the starter code. Their `BRIEF.md` files point to this single assignment; there is no additional live round, sharing feature, scale essay, or hidden interview conversation.

The supplied Flutter app has a **Trip controls** screen for rider and driver actions against the actual local API. Its **Preview delivery** screen also runs independently for profiling. Positions replay from generated local route data; booking state, receipt and payment come from the running API. This is a complete local QA journey, not a production or GPS trip.

## Submit

- Your source changes as a Git commit or patch; no build outputs or dependency folders.
- Tests and exact commands to reproduce your checks, using real local service processes where applicable.
- `FINDINGS.md`, at most **1,200 words**, covering causes, evidence, before/after mobile results, one cross-worker race, payment outcome handling, remaining risks, rollout/rollback, and time spent.
- `trip-results.json` from the supplied trip runner, plus a short record of the manual app checks. A failing check is useful evidence; never edit a result to make it pass.

Show what you measured and label anything unverified. We assess diagnosis, preserved behavior, correctness and verification. We do not score visual polish, extra features, or work beyond four hours. Prioritize payment integrity and state consistency over secondary optimizations. The provider and receipt/driver-earnings rules are supplied so you can work without an interviewer.
