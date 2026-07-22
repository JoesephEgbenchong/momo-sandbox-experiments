# Memory — momo-sandbox-experiments session

Last updated: 2026-07-22

## What was built

- **`experiments/notchpay/session-02-webhook-failures/experiment-2.5-delivery-failure-retry.js`**
  built and run — Experiment 2.5 (webhook delivery failure and retry). Unlike every prior experiment,
  this one needed its own temporary webhook-receiving server rather than relying on
  `shared/webhookServer.js`: it spins up a local Express server whose `/webhook` route unconditionally
  responds 500 (binding the same port/tunnel domain `shared/webhookServer.js` normally uses), initiates
  a payment, waits for manual completion via the test success number, then watches until 60 minutes
  pass with no new delivery attempt before writing a summary. Every attempt is logged into the shared
  `webhook-events.jsonl` (tagged `forcedStatus: 500`) plus a summary verdict in this session's
  `log.jsonl`.
- **`context/progress-tracker.md`** updated: 2.5 checked off, session log entry added with findings,
  a new open-question entry added for the attempt-count discrepancy (see below), header timestamp
  bumped to 2026-07-22.

## Decisions made

- **Own temporary server per-experiment, not a toggle on `shared/webhookServer.js`** — keeps the
  shared server simple and failure-free for every other experiment (especially 2.6, which runs right
  after). Cost: the user has to manually stop `shared/webhookServer.js` before running 2.5's script,
  and restart it afterward before running anything else.
- **Fail permanently for the whole run (no flip back to 200)** — avoids guessing an arbitrary cutoff
  count/time before we'd ever observed Notchpay's retry cadence. Recovery-after-success behavior was
  deliberately left untested, as a possible future experiment.
- **Idle-window stop condition: 60 minutes since the *last* attempt**, not a flat cap — so a slow
  backoff wouldn't get cut off mid-sequence. The idle clock is seeded from payment-completion time if
  no attempt has arrived yet.
- **Raw delivery attempts logged into the shared `webhook-events.jsonl`** (same file/shape every other
  experiment reads), not siloed into this experiment's own `log.jsonl` — keeps one single source of
  truth for every delivery Notchpay has ever made, with `forcedStatus: 500` marking these as
  deliberately-failed rather than a normal delivery.
- **Test number choice doesn't matter for this experiment**: per 1.4/2.4's prior findings, Notchpay
  only ever sends one webhook (`payment.created`), firing early and independent of eventual payment
  outcome — confirmed again this run (attempt #1 arrived ~66s *before* the payment reached `complete`).
  So the success test number was used, consistent with every prior experiment; using a failure test
  number (`XXX000001`-`XXX000004`) remains untried and unrelated to 2.5's scope.

## Problems solved

- N/A this session — no blocking implementation problems; the main design question (own server vs.
  shared-server toggle) was resolved during `/architect` planning, not debugged after the fact.

## Current state

- Phase 0 (Infrastructure): fully complete.
- Session 1 (Happy Path Mapping): fully complete (1.1–1.4).
- Session 2 (Webhook Failure Modes): **2.1–2.5 done**; 2.6 not started.
- Sessions 3–4, Phases 2–3 (Campay, comparison table): not started, deferred by design.
- `shared/webhookServer.js` is currently **stopped** (was killed to free port 8081 for 2.5's temporary
  server). It must be restarted (`node shared/webhookServer.js`) before running Experiment 2.6 or any
  other experiment.

## Experiment 2.5 findings (for context, not yet acted on)

- **Retry pattern** (reference `trx.test_kfTL3OCwMt1VkGC0RFJqPaih`): 3 delivery attempts observed, all
  forced to fail with 500 — attempt #1 immediate (before completion), #2 ~10.5s after #1, #3 ~100.7s
  after #2, then 60 minutes of silence (Notchpay gave up). Suggestive of a short backoff (~10s → ~100s,
  roughly ×10 each step) capped at a handful of tries — one run isn't enough to confirm this is a fixed
  schedule rather than coincidence.
- **Dashboard surfaces failure, but no manual resend**: the Notchpay sandbox dashboard shows individual
  webhook-call log entries (id prefix `whc_test`) per attempt, each with the exact captured response
  (`500`, `"Internal Server Error"`) and a top-level `status: "failed"`. No manual resend/retry button
  exists anywhere in that UI.
- **Unresolved discrepancy**: the dashboard showed **4** failed delivery attempts for this reference,
  one more than the 3 our server logged. User confirmed all 4 dashboard timestamps fall inside the same
  ~100s window our script watched, ruling out a delivery landing outside the watch window. Leading
  theory: a connection-level failure that never completed the HTTP round-trip to our Express route
  (so our attempt-counter, which only counts requests reaching the `/webhook` handler, never saw it),
  but Notchpay still counted it as an attempt on their end. Not resolved — low priority unless an exact
  attempt count becomes load-bearing later.

## Next session starts with

Session 2, Experiment 2.6 — Webhook with ngrok down. Stop the tunnel mid-payment, complete the payment,
restart the tunnel with the same URL; record whether the webhook eventually arrives and what the
dashboard shows. Run `/architect` first, as was done for 2.1–2.5. **Before starting, restart
`node shared/webhookServer.js`** (currently stopped from 2.5).

## Open questions

- The 2.1 docs-contradiction finding (Notchpay's own signature-verification example is broken) still
  needs to actually be sent to Notchpay's technical team — decided but not yet done.
- Whether Notchpay's cancellation webhook silence (2.4's finding) is specific to the sandbox environment
  or also true in production remains genuinely unknown — the user has no production usage to compare
  against, so this can't be resolved from this project alone; not worth chasing further here.
- docs.notchpay.co's expired TLS certificate — noted but not reported anywhere or investigated further;
  worth flagging alongside the 2.1 escalation if a broader docs-quality list gets compiled.
- New (2.5): the 4-vs-3 delivery-attempt discrepancy between the Notchpay dashboard and our own server's
  log — see "Experiment 2.5 findings" above. Unresolved, low priority.
