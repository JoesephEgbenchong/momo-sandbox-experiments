require("dotenv").config();
const path = require("path");
const express = require("express");
const ngrok = require("@ngrok/ngrok");
const { logEvent } = require("../../../shared/logger.js");

const LOG_PATH = path.join(__dirname, "log.jsonl");
const EVENTS_PATH = path.join(__dirname, "..", "webhook-events.jsonl");

const PORT = process.env.WEBHOOK_PORT || 8081;

const PAYMENTS_URL = "https://api.notchpay.co/payments";
const VERIFY_URL = (reference) => `https://api.notchpay.co/payments/${reference}`;

// Test success number from Experiment 1.2 (Settings > Developer, Cameroon MTN, suffix 000000 = success).
const TEST_SUCCESS_NUMBER = "+237670000000";

const COMPLETION_POLL_INTERVAL_MS = 5 * 1000;
const COMPLETION_TIMEOUT_MS = 15 * 60 * 1000;
// No new delivery attempt for this long is treated as "retries have stopped" —
// chosen over a flat cap since the retry cadence is unknown going in.
const IDLE_TIMEOUT_MS = 60 * 60 * 1000;

const DOC_REFERENCE_INITIATE = "https://docs.notchpay.co/api-reference/payments/initialize";
const DOC_REFERENCE_WEBHOOKS = "https://developer.notchpay.co/get-started/webhooks";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function initiatePayment() {
  const start = Date.now();
  const body = {
    amount: 5000,
    currency: "XAF",
    customer: { email: "john@example.com" },
    reference: `exp25-${Date.now()}`,
  };
  const response = await fetch(PAYMENTS_URL, {
    method: "POST",
    headers: { Authorization: process.env.NOTCHPAY_PUBLIC_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const timingMs = Date.now() - start;
  const data = await response.json().catch(() => null);
  return {
    merchantReference: body.reference,
    request: { method: "POST", url: PAYMENTS_URL, headers: { "Content-Type": "application/json" }, body },
    response: { status: response.status, headers: Object.fromEntries(response.headers.entries()), body: data },
    timingMs,
  };
}

async function verifyPayment(reference) {
  const url = VERIFY_URL(reference);
  const start = Date.now();
  const response = await fetch(url, { method: "GET", headers: { Authorization: process.env.NOTCHPAY_PUBLIC_KEY } });
  const timingMs = Date.now() - start;
  const data = await response.json().catch(() => null);
  return {
    request: { method: "GET", url, headers: {} },
    response: { status: response.status, headers: Object.fromEntries(response.headers.entries()), body: data },
    timingMs,
  };
}

// Polls the verify endpoint until the payment leaves pending/processing — the
// wait for the manual browser completion step, same pattern as 2.3/2.4.
async function pollUntilTerminal(reference, startedAt) {
  const deadline = Date.now() + COMPLETION_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const verifyResult = await verifyPayment(reference);
    const status = verifyResult.response.body && verifyResult.response.body.transaction && verifyResult.response.body.transaction.status;
    const elapsedMs = Date.now() - startedAt;
    console.log(`  [+${Math.round(elapsedMs / 1000)}s] status=${status}`);

    if (status && status !== "pending" && status !== "processing") {
      return { outcome: "terminal", status, elapsedMs };
    }
    await sleep(COMPLETION_POLL_INTERVAL_MS);
  }
  return { outcome: "timeout", status: null, elapsedMs: Date.now() - startedAt };
}

// Resolves once IDLE_TIMEOUT_MS has passed without reset() being called again —
// used to detect "retries have stopped" without guessing a flat time cap.
function createIdleWatcher(idleMs) {
  let timer = null;
  let resolveDone;
  const donePromise = new Promise((resolve) => {
    resolveDone = resolve;
  });
  function reset() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(resolveDone, idleMs);
  }
  return { reset, donePromise };
}

async function main() {
  console.log(
    "IMPORTANT: make sure `node shared/webhookServer.js` is NOT currently running — this script " +
      "starts its own server on the same port/tunnel domain and will fail to bind if it's already in use."
  );

  const attempts = [];
  const idleWatcher = createIdleWatcher(IDLE_TIMEOUT_MS);

  const app = express();
  app.use(express.raw({ type: "*/*", limit: "5mb" }));

  app.post("/webhook", (req, res) => {
    const rawBody = req.body.toString("utf8");
    let parsedBody = null;
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      parsedBody = null;
    }

    const attempt = { attemptIndex: attempts.length + 1, timestampMs: Date.now(), timestamp: new Date().toISOString() };
    attempts.push(attempt);

    console.log(`[${attempt.timestamp}] Received POST /webhook — attempt #${attempt.attemptIndex}, responding 500 (forced failure)`);

    logEvent(EVENTS_PATH, {
      type: "webhook",
      headers: req.headers,
      rawBody,
      parsedBody,
      forcedStatus: 500,
      experiment: "2.5",
      attemptIndex: attempt.attemptIndex,
    });

    idleWatcher.reset();
    res.sendStatus(500);
  });

  app.use((req, res) => {
    console.log(`[${new Date().toISOString()}] Unmatched request: ${req.method} ${req.originalUrl}`);
    res.sendStatus(404);
  });

  const server = app.listen(PORT, () => {
    console.log(`Experiment 2.5 webhook server (forced 500) listening on port ${PORT}`);
  });

  const forwarder = await ngrok.forward({
    addr: PORT,
    authtoken: process.env.NGROK_AUTHTOKEN,
    domain: process.env.WEBHOOK_NGROK_DOMAIN,
  });
  console.log(`Webhook tunnel available at: ${forwarder.url()}`);

  const init = await initiatePayment();
  const transaction = init.response.body && init.response.body.transaction;
  const internalReference = transaction && transaction.reference;
  const merchantReference = init.merchantReference;
  const authorizationUrl = init.response.body && init.response.body.authorization_url;

  if (!internalReference) {
    logEvent(LOG_PATH, {
      experiment: "2.5",
      request: init.request,
      response: init.response,
      timingMs: init.timingMs,
      docReference: DOC_REFERENCE_INITIATE,
      verdict: "Bug/failure — initiation did not return a reference",
    });
    console.error("Initiation failed, see log.jsonl for details.");
    await forwarder.close();
    server.close();
    return;
  }

  console.log(`Open this URL and complete payment with test number ${TEST_SUCCESS_NUMBER} (MTN success):`);
  console.log(authorizationUrl);
  console.log(`Reference: ${internalReference} (merchant: ${merchantReference})`);
  console.log("Waiting for completion (auto-polling verify endpoint)...");

  const startedAt = Date.now();
  const terminalResult = await pollUntilTerminal(internalReference, startedAt);
  const paymentCompletedAt = Date.now();

  const completionNote =
    terminalResult.outcome === "timeout"
      ? `Completion not confirmed within ${COMPLETION_TIMEOUT_MS / 60000} min — proceeding to watch anyway, since payment.created may already have fired independent of completion`
      : `Reached terminal status "${terminalResult.status}" after ~${Math.round(terminalResult.elapsedMs / 1000)}s`;
  console.log(completionNote);

  console.log(
    `Watching for webhook delivery attempts (every one forced to fail with 500) until ${IDLE_TIMEOUT_MS / 60000} min pass with no new attempt...`
  );

  idleWatcher.reset();
  await idleWatcher.donePromise;

  await forwarder.close();
  server.close();

  const intervals = attempts.map((attempt, i) => {
    const previousMs = i === 0 ? paymentCompletedAt : attempts[i - 1].timestampMs;
    return { attemptIndex: attempt.attemptIndex, timestamp: attempt.timestamp, gapSincePreviousMs: attempt.timestampMs - previousMs };
  });

  let verdict;
  if (attempts.length === 0) {
    verdict = `No delivery attempt observed at all within ${IDLE_TIMEOUT_MS / 60000} min of payment completion — Notchpay did not retry a failed delivery in this window (or never attempted delivery in the first place)`;
  } else {
    const totalElapsedMs = attempts[attempts.length - 1].timestampMs - paymentCompletedAt;
    verdict = `${attempts.length} delivery attempt(s) observed, all forced to fail with 500, spanning ~${Math.round(totalElapsedMs / 1000)}s before retries stopped (${IDLE_TIMEOUT_MS / 60000} min idle with no further attempt). Gaps: ${JSON.stringify(intervals.map((i) => i.gapSincePreviousMs))}`;
  }

  logEvent(LOG_PATH, {
    experiment: "2.5",
    reference: internalReference,
    merchantReference,
    completionOutcome: terminalResult.outcome,
    completionStatus: terminalResult.status,
    paymentCompletedAt: new Date(paymentCompletedAt).toISOString(),
    attemptCount: attempts.length,
    intervals,
    docReference: DOC_REFERENCE_WEBHOOKS,
    verdict,
    dashboardStatus: null,
  });

  console.log("\nExperiment 2.5 complete. See log.jsonl for full results.");
  console.log(verdict);
  console.log(
    `\nNow check the Notchpay sandbox dashboard for reference ${internalReference} (or merchant reference ${merchantReference}) ` +
      "and report back whether it shows a delivery-failure indicator or a manual-resend option — this gets appended to the log as a manual note."
  );
  console.log("\nRemember to restart `node shared/webhookServer.js` before running any other experiment (e.g. 2.6).");
}

main().catch((error) => {
  logEvent(LOG_PATH, {
    experiment: "2.5",
    request: null,
    response: null,
    timingMs: 0,
    docReference: "none",
    verdict: `Bug/failure — unhandled error: ${error.message}`,
  });
  console.error("Error:", error);
});
