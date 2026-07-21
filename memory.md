# Memory — momo-sandbox-experiments session

Last updated: 2026-07-21

## What was built

- **`.gitignore`** updated to exclude proprietary/private planning docs (`context/`,
  `sandbox_experimentation.md`) and raw capture files that embed sandbox tokens + the personal ngrok
  hostname (`experiments/**/log.jsonl`, `experiments/**/webhook-events.jsonl`). All were untracked at
  the time, so no history had to be purged.
- **`.env.example`** created (real `.env` stays gitignored) — placeholder template for every required
  var (`NGROK_AUTHTOKEN`, `NGROK_DOMAIN`, `NOTCHPAY_PUBLIC_KEY`, `NOTCHPAY_SECRET_KEY`,
  `NOTCHPAY_WEBHOOK_SECRET`, `WEBHOOK_NGROK_DOMAIN`, `WEBHOOK_PORT`), with a `!.env.example` exception
  added to `.gitignore` so the template itself stays trackable despite the `.env.*` ignore rule.
- **`README.md`** rewritten with real setup/run instructions: `Setup` section (Node 18+, `npm install`,
  copy `.env.example`, table of where to get each var), `Running an experiment` section (two-terminal
  pattern: `shared/webhookServer.js` + a specific experiment script), corrected `Structure` section to
  reflect the actual `/experiments` nesting, flagged `index.js`/`service.js`/`endpoint.js` as leftover
  ngrok starter files not part of the real workflow, and added a `License` section ("All rights
  reserved" — no MIT, no `LICENSE` file needed since that's GitHub's default with none present).
- **Git remote repointed**: `origin` was still `git@github.com:ngrok/node-sdk-example.git` (the
  original template repo) — changed to `https://github.com/JoesephEgbenchong/momo-sandbox-experiments.git`.
  User confirmed the repo already existed on GitHub and has since pushed.
- **`experiments/notchpay/session-02-webhook-failures/experiment-2.3-duplicate-delivery.js`** built and
  run — Experiment 2.3 (webhook duplicate delivery). Single script loops 5 rounds internally: initiates
  a payment, prints the `authorization_url` + known success test number (`+237670000000`) for manual
  browser completion, auto-polls the verify endpoint until terminal (no readline needed), then watches
  `webhook-events.jsonl` for 2 minutes past completion for a duplicate delivery of the same webhook
  event `id`. Logs one `2.3-run<N>` entry per round plus a `2.3-summary` entry.
- **`context/progress-tracker.md`** updated: 2.3 checked off, session log entry added with findings,
  header timestamp bumped.

## Decisions made

- **License: all rights reserved, not MIT.** Reasoning: this repo explicitly feeds a future commercial
  product (`momobridge`, "coming soon" per README), and MIT would let anyone — including a competitor —
  freely reuse the documented findings. Consistent with `context/` and `sandbox_experimentation.md`
  already being treated as proprietary.
- **Raw `.jsonl` capture files gitignored, not just the planning docs.** They contain a live sandbox
  `authorization_url` token and the personal ngrok subdomain repeated across every entry — judged
  sensitive enough to exclude even though they're sandbox-only and arguably part of the "deliverable."
- **Experiment 2.3 script shape: one script looping all 5 rounds internally**, rather than one script
  invoked 5 separate times (the pattern 1.2 used). Chosen because completion detection can be fully
  automated via polling (no need for the user to signal "done" via stdin), so bundling all 5 rounds into
  one run reduces re-invocation overhead.
- **2-minute post-completion watch window per round** for duplicate detection — balances total
  experiment runtime against catching a near-immediate re-send.
- **"Duplicate" defined narrowly**: the *same* webhook event `id` delivered more than once, not just
  any two webhooks for one payment (a single payment legitimately fires multiple distinct events across
  its lifecycle, e.g. `payment.created` then a completion event).

## Problems solved

- Confirmed via a live doc fetch (developer.notchpay.co/get-started/testing) that **no API-only payment
  completion path exists** in Notchpay's sandbox — ruled out fully automating Experiment 2.3's 5 runs
  before committing to the manual-browser-completion approach (mirrors how 2.2 checked for a fast-expire
  option before committing to a real wait).

## Current state

- Phase 0 (Infrastructure): fully complete.
- Session 1 (Happy Path Mapping): fully complete (1.1–1.4).
- Session 2 (Webhook Failure Modes): **2.1, 2.2, and 2.3 done**; 2.4–2.6 not started.
- Sessions 3–4, Phases 2–3 (Campay, comparison table): not started, deferred by design.
- Repo hygiene: `.gitignore`, `.env.example`, README, and license stance are all in place. Git remote
  now correctly points at the user's own GitHub repo and has been pushed.

## Experiment 2.3 finding (for context, not yet acted on)

0/5 duplicate rate — all 5 completed payments (25.8s–31.0s each) produced exactly one webhook delivery
each, no repeats within the 2-minute watch window. Interpretation: `shared/webhookServer.js` always acks
with `200`, so there was no delivery-failure condition to trigger a retry; Notchpay's retry-on-failure
behavior is what Experiment 2.5 tests directly. Flagged as a possible design input for the abstraction
layer — webhook handlers likely still want idempotency-by-event-`id` as a defensive measure even though
duplicate delivery wasn't observed here.

## Next session starts with

Session 2, Experiment 2.4 — Webhook on cancelled payments. Compare two cancellation paths: (1) initiate
a payment, cancel it via the UI cancel button on the payment interface, record whether a webhook fires
and what it contains; (2) initiate a payment, cancel it via the API cancel endpoint directly, record the
same. Compare the two payloads. Run `/architect` first, as was done for 2.1, 2.2, and 2.3.

## Open questions

- Whether the ~3h4m expiry gap found in 2.2 is the true first-delivery expiry timer or inflated by a
  retry — still deferred to Experiment 2.5 rather than re-tested standalone.
- 2.1's docs-contradiction finding (Notchpay's own signature-verification example is broken) still
  needs escalating explicitly when Part 3's comparison table / abstraction-layer spec gets written.
- Whether Notchpay ever duplicates a webhook delivery on the *happy path* (not just on delivery
  failure/retry) remains formally unconfirmed beyond this single 5-run sample at a 2-minute window —
  low priority to revisit unless a future experiment surfaces a contradiction.
