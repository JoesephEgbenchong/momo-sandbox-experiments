# Memory — momo-sandbox-experiments session

Last updated: 2026-07-20

## What was built

- **`experiments/notchpay/session-02-webhook-failures/experiment-2.4-cancelled-payments.js`** built and
  run — Experiment 2.4 (webhook on cancelled payments). Single script, two sequential rounds: round 1
  initiates a payment and waits for the user to cancel via the checkout UI (the "Back to Aurora"
  merchant-return link), polling the verify endpoint every 5s for the status to leave `pending`; round 2
  initiates a payment and immediately calls the API cancel endpoint
  (`DELETE https://api.notchpay.co/payments/{reference}`, public key first with a secret-key fallback on
  401). Both rounds then watch `webhook-events.jsonl` for 2 minutes for any webhook beyond the initial
  `payment.created`, and a final step diffs the two rounds' cancellation webhooks if both exist.
- **`context/progress-tracker.md`** updated: 2.4 checked off, session log entry added with findings and
  the docs.notchpay.co cert-expiry note, header timestamp bumped. Also updated (from the prior session's
  open-question resolutions): the 3h4m expiry gap and happy-path-duplicate open questions marked
  resolved, and the 2.1 docs-contradiction item marked with a decided action (escalate to Notchpay's
  technical team, not yet sent).

## Decisions made

- **Auth for the DELETE cancel endpoint**: try `NOTCHPAY_PUBLIC_KEY` first, fall back to
  `NOTCHPAY_SECRET_KEY` only on a 401 — turned out unnecessary in practice, the public key worked
  directly (202 Accepted).
- **Script shape for 2.4**: one script, two sequential rounds (UI then API), following 2.3's
  `runRound`-per-scenario pattern rather than separate files — consistent with the established
  per-experiment script convention in this repo.
- **Post-cancellation/duplicate watch window kept at 2 minutes**, matching 2.3's precedent, for
  consistency across Session 2 experiments rather than tuning per-experiment.
- **The 3h4m expiry gap (from 2.2) is treated as the true first-delivery expiry timer, not
  retry-inflated** — the user was actively watching the transaction on the Notchpay dashboard throughout
  that window, which rules out an earlier missed delivery. No longer deferred to Experiment 2.5.
- **The 2.1 docs-contradiction finding (broken signature-verification example) will be escalated
  directly to Notchpay's technical team** rather than only being noted in the eventual comparison
  table/abstraction-layer spec. Not yet sent.
- **Whether Notchpay ever duplicates a webhook on the happy path is considered answered** by 2.3's 5-run
  result (0/5) — not treated as open anymore.

## Problems solved

- User didn't recall a cancel button in the checkout UI. Resolved with a quick live pre-check (throwaway
  payment, manual look) before committing to the 2.4 script design — found the **"Back to Aurora"**
  merchant-return link on the checkout screen does genuinely cancel the payment server-side (confirmed
  via verify endpoint: `status: "canceled"`), unlike closing the tab, which 1.2 already proved does not
  cancel. The resulting screen reads "cancelled by the operator," which doesn't obviously read as
  user-initiated — worth remembering if this ever needs explaining to someone else.
- Found the exact API-cancel endpoint via live docs research: `docs.notchpay.co` (used by earlier
  experiments' `docReference` links) currently serves with an **expired TLS certificate**;
  `developer.notchpay.co` (a different subdomain) is unaffected and has the same API reference content,
  reachable via its `llms.txt` index. Used that path to confirm
  `DELETE https://api.notchpay.co/payments/{reference}` (no body, only works while `pending`, 202 on
  success).

## Current state

- Phase 0 (Infrastructure): fully complete.
- Session 1 (Happy Path Mapping): fully complete (1.1–1.4).
- Session 2 (Webhook Failure Modes): **2.1, 2.2, 2.3, and 2.4 done**; 2.5–2.6 not started.
- Sessions 3–4, Phases 2–3 (Campay, comparison table): not started, deferred by design.
- Repo hygiene (`.gitignore`, `.env.example`, README, license stance, git remote): all in place from the
  prior session, unchanged this session.

## Experiment 2.4 finding (for context, not yet acted on)

Neither UI cancel nor API cancel produced a distinct cancellation webhook — both rounds only ever
logged the original `payment.created` delivery, even though the verify endpoint correctly showed
`status: "canceled"` in both cases (UI: ~31s, API: ~60ms). Since both rounds behaved identically, no
payload comparison was possible. Interpretation: cancellation is currently silent to a webhook-only
integration — a real gap for the eventual abstraction layer (would need to poll the verify endpoint to
learn a payment was cancelled), not just a documentation gap.

## Next session starts with

Session 2, Experiment 2.5 — Webhook delivery failure and retry. Temporarily make the webhook endpoint
return a 500, complete a payment, and record retry count/interval and whether the dashboard surfaces
delivery failure or offers a manual resend. Run `/architect` first, as was done for 2.1–2.4.

## Open questions

- The 2.1 docs-contradiction finding (Notchpay's own signature-verification example is broken) still
  needs to actually be sent to Notchpay's technical team — decided but not yet done.
- Whether Notchpay's cancellation webhook silence (2.4's finding) is specific to the sandbox environment
  or also true in production remains unconfirmed — low priority unless a future experiment surfaces a
  contradiction.
- docs.notchpay.co's expired TLS certificate — noted but not reported anywhere or investigated further;
  worth flagging alongside the 2.1 escalation if a broader docs-quality list gets compiled.
