# momo-sandbox-experiments

Empirical documentation of Notchpay and Campay API behavior in 
sandbox environments. This research feeds the design of an 
abstraction layer that makes Mobile Money APIs reliable and 
predictable for Cameroonian developers.

## What This Is

Cameroonian developers integrating Mobile Money payments spend a 
disproportionate share of their engineering time debugging 
infrastructure failures — unreliable webhooks, inconsistent 
transaction states, undocumented behavior. This repo documents 
those failures systematically so we can solve them once rather 
than every developer solving them separately.

## Structure

- `/experiments/notchpay` — experiments against Notchpay sandbox
- `/experiments/campay` — experiments against Campay demo environment  
- `/experiments/comparison` — side-by-side findings across both providers
- `/shared` — reusable pieces (webhook capture server, file logger)
- `index.js`, `service.js`, `endpoint.js` — leftover ngrok starter/demo files, not part of the experiment workflow itself

## Setup

Requires Node.js 18+ and an [ngrok](https://ngrok.com) account (free tier works).

```bash
npm install
cp .env.example .env
```

Fill in `.env`:

| Variable | Where to get it |
|---|---|
| `NGROK_AUTHTOKEN` | [ngrok dashboard](https://dashboard.ngrok.com/get-started/your-authtoken) |
| `WEBHOOK_NGROK_DOMAIN` | A reserved ngrok domain — register this URL + `/webhook` as your Notchpay sandbox webhook endpoint |
| `NOTCHPAY_PUBLIC_KEY` | business.notchpay.co → Developers |
| `NOTCHPAY_SECRET_KEY` | business.notchpay.co → Developers (needed for the Transfers API, Experiment 4.4) |
| `NOTCHPAY_WEBHOOK_SECRET` | business.notchpay.co → Developers (needed for signature verification, Experiment 2.1) |

`.env` is gitignored — never commit real keys.

## Running an experiment

Most experiments need a live webhook tunnel plus the experiment script itself, run in two terminals:

```bash
# Terminal 1 — capture webhook + callback events, log them to
# experiments/notchpay/webhook-events.jsonl
node shared/webhookServer.js

# Terminal 2 — run a specific experiment
node experiments/notchpay/session-01-happy-path/experiment-1.1-payment-initiation.js
```

Each experiment script talks to the Notchpay sandbox API directly and appends its own findings to a `log.jsonl` file alongside it in the same session folder. Both `log.jsonl` and `webhook-events.jsonl` are gitignored (they capture live sandbox tokens and your ngrok hostname) — see `sandbox_experimentation.md` (local-only, also gitignored) for the full experiment plan and methodology.

## Status

🔬 Active experimentation — findings updated as experiments complete

## Related

This research informs [momobridge](#) — coming soon.

## License

All rights reserved. This code and its findings are not licensed for reuse, modification, or redistribution.