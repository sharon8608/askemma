# Ask Emma — activation and duplicate-reply reference (2026-12-23)

This is **offline test code**, not a live service or a Make blueprint. No credentials,
network calls, actual purchases, Airtable writes, AI API requests or WhatsApp
messages are needed. Node.js 24+:
```sh
node --test prototype/*.test.mjs
```

## Current live integration evidence
- The Make shared scenario opens and shows webhook, Tools, HTTP (Airtable),
  router, Airtable create/update, OpenAI, Twilio send and webhook response modules.
  The preview does not prove filters, credentials, execution history or active
  endpoint configuration. A router can process multiple matching branches; that
  remains a hypothesis about the historical duplication, not a confirmed cause.
- Airtable invitation identifies Dog Trainer; the connected account returns no
  accessible bases. Do not create a replacement base or change permissions without
  confirming the original data source.
- Gumroad PDF and receipts have been corrected on all three paid offers. Activation
  is still not confirmed in production. Keep commercial relaunch on hold.

## Existing scenario repair checklist
Obtain a **sanitized export blueprint JSON for each original scenario** (without
tokens, URL secrets, credentials, customer records), plus relevant anonymized
execution/error history. Do not import a public copy into production.

1. Inspect the inbound trigger, exact Twilio sender and webhook. Authenticate Twilio
   requests against the original public URL and full request parameters.
2. Reject callbacks, outbound deliveries, wrong sender/receiver and invalid payloads
   before AI processing. Reserve a unique MessageSid atomically in persistent storage
   before any branch. An Airtable search followed by create is not an atomic lock.
3. Make the router exclusive: activation command; START; no active purchase; active
   coaching. Return exactly one bounded response on a single output path. A status
   webhook must not trigger the router again. Do not send START text to the model.
4. Gumroad sale webhook: validate the notification/signed origin and independently
   verify product, purchase and payment state with Gumroad. Map actual verified
   product IDs to 7days/30days/custom; no entitlement for any unknown product.
   Record a sale only once. Handle refunds and chargebacks, even if they arrive first.
5. Issue a private single-use, high-entropy activation code to the verified buyer
   using a separately authorized, budgeted mail channel. Store only the hash;
   do not log codes. A valid code binds only to the authenticated WhatsApp identity.
   START is never proof of payment. Implement authenticated code rotation for a lost
   code; never silently reissue it on repeated sale events.
6. Confirm expiry and decide renewal/overlap policy. This prototype starts a pass
   on first successful activation, not payment; overlapping passes are independent.
   Product decision required before public terms or checkout change. Custom pass
   includes a separate promised plan whose generation/delivery is not implemented.
7. Airtable is suitable as a support/customer dashboard, but keep atomic event claim
   and access state in an appropriate durable transactional store (SQLite locally;
   a shared transactional service for multi-instance production). Decide how to
   reconcile mirrors; do not treat Airtable as both independent authority and cache.
8. Route ambiguous send timeouts to reconciliation, never blind retry. Implement
   recovery/monitoring, rate limits, budget gates, access re-check before cost
   reservation and delivery, privacy retention, refund latency policy and auditing.
9. Verify compliance of the WhatsApp use case with Meta/Twilio, validate actual
   provider signatures, run isolated mocked scenarios, then obtain an explicit
   cost ceiling before any real end-to-end test. No purchases, outbound message
   or OpenAI request until that approval. No existing ChatGPT task changed.

## Coverage and limitations
The test suite includes the previous 12 tests plus 12 new tests for purchase
replay, invalid/unknown plan, START, binding, expiry, refund and out-of-order
refund, two independent database handles on a persistent file, reopen after
delivery/uncertain failure/reserved crash, gating and mutually exclusive routing.
The code uses deterministic fake dependencies and synthetic identifiers only.

Not production-ready: actual Gumroad and Twilio signature/API verification,
email activation delivery, verified account/session, actual Airtable schema,
rate limits, quota enforcement, deployment storage, multi-host concurrent
transactions, refund races and retry reconciliation remain unintegrated.
The current live PDF only says START; do not advertise the activation-code
mechanism until it is deployed and verified.
