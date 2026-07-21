require("dotenv").config();
const path = require("path");
const express = require("express");
const ngrok = require("@ngrok/ngrok");
const { logEvent } = require("./logger");

const PORT = process.env.WEBHOOK_PORT || 8081;
const LOG_PATH = path.join(
  __dirname,
  "..",
  "experiments",
  "notchpay",
  "webhook-events.jsonl"
);

const app = express();

// Raw body is captured unconditionally (not express.json()) so signature
// verification experiments (2.1) can inspect the exact bytes Notchpay sent.
app.use(express.raw({ type: "*/*", limit: "5mb" }));

app.post("/webhook", (req, res) => {
  const rawBody = req.body.toString("utf8");
  let parsedBody = null;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    parsedBody = null;
  }

  console.log(`[${new Date().toISOString()}] Received POST /webhook`);

  logEvent(LOG_PATH, {
    type: "webhook",
    headers: req.headers,
    rawBody,
    parsedBody,
  });

  res.sendStatus(200);
});

// Notchpay redirects the user's browser here after a payment reaches a
// terminal state (the `callback` field on payment initiation). Captured
// separately from /webhook so Experiment 1.4 can compare arrival order
// between the server-to-server webhook and the browser-side redirect.
app.get("/callback", (req, res) => {
  console.log(`[${new Date().toISOString()}] Received GET /callback`, req.query);

  logEvent(LOG_PATH, {
    type: "callback",
    query: req.query,
    headers: req.headers,
  });

  res.status(200).send("Payment flow complete — you can close this tab.");
});

// Catches any request that didn't match /webhook or /callback — useful for
// spotting a misconfigured dashboard URL (e.g. registered without the
// /webhook path), which otherwise fails silently with no log entry.
app.use((req, res) => {
  console.log(`[${new Date().toISOString()}] Unmatched request: ${req.method} ${req.originalUrl}`);
  res.sendStatus(404);
});

async function main() {
  app.listen(PORT, () => {
    console.log(`Webhook server listening on port ${PORT}`);
  });

  // Deliberately separate from endpoint.js's tunnel and its Google OAuth
  // traffic policy — an OAuth-gated tunnel would bounce Notchpay's
  // server-to-server webhook POSTs off a login redirect. No policy here.
  const forwarder = await ngrok.forward({
    addr: PORT,
    authtoken: process.env.NGROK_AUTHTOKEN,
    domain: process.env.WEBHOOK_NGROK_DOMAIN,
  });

  console.log(`Webhook tunnel available at: ${forwarder.url()}`);

  setInterval(() => {}, 1 << 30);
}

main();
