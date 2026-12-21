# Emma relaunch: offline message protocol prototype

This branch contains a narrow, dependency-free regression prototype. The live landing page is unchanged. No deployment, provider keys, customer records, API calls, or billing configuration are included.

Run with Node.js 20+:
```sh
node --test prototype/core.test.mjs
```

The tests reproduce historical integration failure modes using synthetic inputs: invalid/empty message body, channel prefix and direction errors, outgoing status callbacks, raw JSON replies, duplicate concurrent delivery, and ambiguous failures. The web adapter claims the request against an authenticated server-side user identifier.

**Not production-ready.** The in-memory ledger only proves behavior within one process; production requires an atomic persistent unique key, durable outbox and reconciliation, authenticated web sessions, verified provider signatures, entitlement and usage checks, safe AI outputs, retention controls, logs, and regression tests against actual provider fixtures. Do not expose a webhook or connect a paid provider on this branch. WhatsApp must be enabled only if the proposed product is confirmed eligible under current platform rules.

Recommended first deployment is a web chat and training plans, independent of a messaging vendor; a messaging adapter can be added later if appropriate.
