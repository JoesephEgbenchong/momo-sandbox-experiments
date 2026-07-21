require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { logEvent } = require("../../../shared/logger.js");

const LOG_PATH = path.join(__dirname, "log.jsonl");
const WEBHOOK_LOG_PATH = path.join(__dirname, "..", "webhook-events.jsonl");

const PAYMENTS_URL = "https://api.notchpay.co/payments";
const VERIFY_URL = (reference) => `https://api.notchpay.co/payments/${reference}`;

const POLL_INTERVAL_MS = 60 * 1000;
const POLL_TIMEOUT_MS = 40 * 60 * 1000;

const DOC_REFERENCE_INITIATE = "https://docs.notchpay.co/api-reference/payments/initialize";
const DOC_REFERENCE_WEBHOOKS = "https://developer.notchpay.co/get-started/webhooks";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Deliberately never opened/acted on — the payment must sit untouched to expire,
// unlike Experiment 1.2's Run B which still completed after a mid-flow tab close.
async function initiatePayment() {
  const start = Date.now();
  const body = {
    amount: 5000,
    currency: "XAF",
    customer: { email: "john@example.com" },
    reference: `exp22-${Date.now()}`,
  };
  const response = await fetch(PAYMENTS_URL, {
    method: "POST",
    headers: {
      Authorization: process.env.NOTCHPAY_PUBLIC_KEY,
      "Content-Type": "application/json",
    },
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
  const response = await fetch(url, {
    method: "GET",
    headers: { Authorization: process.env.NOTCHPAY_PUBLIC_KEY },
  });
  const timingMs = Date.now() - start;
  const data = await response.json().catch(() => null);
  return {
    request: { method: "GET", url, headers: {} },
    response: { status: response.status, headers: Object.fromEntries(response.headers.entries()), body: data },
    timingMs,
  };
}

function readWebhookEvents() {
  if (!fs.existsSync(WEBHOOK_LOG_PATH)) return [];
  return fs
    .readFileSync(WEBHOOK_LOG_PATH, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function findExpiryWebhook(refs) {
  const events = readWebhookEvents();
  return (
    events.find((e) => {
      if (e.type !== "webhook" || !e.parsedBody) return false;
      const haystack = JSON.stringify(e.parsedBody);
      const matchesRef = refs.some((ref) => ref && haystack.includes(ref));
      if (!matchesRef) return false;
      const eventType = e.parsedBody.event || (e.parsedBody.data && e.parsedBody.data.event);
      return eventType === "payment.expired" || eventType === "payment.failed";
    }) || null
  );
}

// Self-contained poll loop (not the invoking shell's timeout) so this can run
// for up to POLL_TIMEOUT_MS under `run_in_background` without being killed by
// a foreground tool timeout — mirrors how shared/webhookServer.js runs standalone.
async function pollUntilExpiredOrTimeout(reference, merchantReference, startedAt) {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  const snapshots = [];

  while (Date.now() < deadline) {
    const elapsedMs = Date.now() - startedAt;
    const verifyResult = await verifyPayment(reference);
    const status = verifyResult.response.body && verifyResult.response.body.transaction && verifyResult.response.body.transaction.status;
    const webhookEvent = findExpiryWebhook([merchantReference, reference]);

    snapshots.push({
      elapsedMs,
      apiStatus: status,
      webhookSeen: Boolean(webhookEvent),
    });
    console.log(`[+${Math.round(elapsedMs / 1000)}s] status=${status} webhookSeen=${Boolean(webhookEvent)}`);

    if (webhookEvent || (status && status !== "pending" && status !== "processing")) {
      return { outcome: "settled", snapshots, finalVerify: verifyResult, webhookEvent, elapsedMs };
    }

    await sleep(POLL_INTERVAL_MS);
  }

  const finalVerify = await verifyPayment(reference);
  const webhookEvent = findExpiryWebhook([merchantReference, reference]);
  return { outcome: "timeout", snapshots, finalVerify, webhookEvent, elapsedMs: Date.now() - startedAt };
}

async function main() {
  if (!fs.existsSync(WEBHOOK_LOG_PATH)) {
    console.warn(
      "Warning: webhook-events.jsonl does not exist yet. Make sure `node shared/webhookServer.js` " +
        "is running in another terminal, or this experiment will never see a payment.expired webhook."
    );
  }

  const init = await initiatePayment();
  const transaction = init.response.body && init.response.body.transaction;
  const internalReference = transaction && transaction.reference;

  if (!internalReference) {
    logEvent(LOG_PATH, {
      experiment: "2.2",
      request: init.request,
      response: init.response,
      timingMs: init.timingMs,
      docReference: DOC_REFERENCE_INITIATE,
      verdict: "Bug/failure — initiation did not return a reference",
    });
    console.error("Initiation failed, see log.jsonl for details.");
    return;
  }

  logEvent(LOG_PATH, {
    experiment: "2.2-initiate",
    request: init.request,
    response: init.response,
    timingMs: init.timingMs,
    docReference: DOC_REFERENCE_INITIATE,
    verdict: `Payment initiated and left untouched (reference ${internalReference}) — polling for expiry`,
  });

  console.log("Payment initiated and will NOT be touched — no authorization_url will be opened.");
  console.log("Merchant reference:", init.merchantReference);
  console.log("Internal reference:", internalReference);
  console.log(`Polling every ${POLL_INTERVAL_MS / 1000}s for up to ${POLL_TIMEOUT_MS / 60000} minutes...`);

  const startedAt = Date.now();
  const result = await pollUntilExpiredOrTimeout(internalReference, init.merchantReference, startedAt);

  const finalStatus =
    result.finalVerify.response.body && result.finalVerify.response.body.transaction && result.finalVerify.response.body.transaction.status;
  const webhookEventType =
    result.webhookEvent && result.webhookEvent.parsedBody && (result.webhookEvent.parsedBody.event || (result.webhookEvent.parsedBody.data && result.webhookEvent.parsedBody.data.event));

  let verdict;
  if (result.outcome === "timeout") {
    verdict = `Bug/failure or undocumented — no payment.expired/payment.failed webhook and no terminal API status within ${POLL_TIMEOUT_MS / 60000} minutes (final API status: ${finalStatus})`;
  } else if (result.webhookEvent) {
    verdict = `Expiration webhook fired: event=${webhookEventType}, ~${Math.round(result.elapsedMs / 60000)} min after initiation. Final API status: ${finalStatus}.`;
  } else {
    verdict = `API status changed to a terminal state (${finalStatus}) ~${Math.round(result.elapsedMs / 60000)} min after initiation, but no matching payment.expired/payment.failed webhook was seen.`;
  }

  logEvent(LOG_PATH, {
    experiment: "2.2",
    reference: internalReference,
    merchantReference: init.merchantReference,
    startedAt: new Date(startedAt).toISOString(),
    outcome: result.outcome,
    snapshots: result.snapshots,
    finalVerify: result.finalVerify,
    webhookEvent: result.webhookEvent
      ? { timestamp: result.webhookEvent.timestamp, headers: result.webhookEvent.headers, parsedBody: result.webhookEvent.parsedBody }
      : null,
    webhookEventType: webhookEventType || null,
    elapsedMs: result.elapsedMs,
    docReference: DOC_REFERENCE_WEBHOOKS,
    verdict,
    dashboardStatus: null,
  });

  console.log("\nDone.", verdict);
  console.log(`\nNow check the Notchpay sandbox dashboard for reference ${internalReference} (or merchant reference ${init.merchantReference})`);
  console.log("and report back what status/wording it shows — this gets appended to the log as a manual note.");
}

main().catch((error) => {
  logEvent(LOG_PATH, {
    experiment: "2.2",
    request: null,
    response: null,
    timingMs: 0,
    docReference: "none",
    verdict: `Bug/failure — unhandled error: ${error.message}`,
  });
  console.error("Error:", error);
});
