require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { logEvent } = require("../../../shared/logger.js");

const LOG_PATH = path.join(__dirname, "log.jsonl");
const EVENTS_PATH = path.join(__dirname, "..", "webhook-events.jsonl");

const PAYMENTS_URL = "https://api.notchpay.co/payments";
const VERIFY_URL = (reference) => `https://api.notchpay.co/payments/${reference}`;
const CANCEL_URL = (reference) => `https://api.notchpay.co/payments/${reference}`;

const CANCEL_POLL_INTERVAL_MS = 5 * 1000;
const CANCEL_POLL_TIMEOUT_MS = 2 * 60 * 1000; // short — cancellation is a synchronous action, not a long wait like 2.2's expiry
const WATCH_INTERVAL_MS = 10 * 1000;
const WATCH_DURATION_MS = 2 * 60 * 1000; // post-cancellation webhook watch window, matches 2.3's precedent

const DOC_REFERENCE_INITIATE = "https://docs.notchpay.co/api-reference/payments/initialize";
const DOC_REFERENCE_CANCEL = "https://developer.notchpay.co/api-reference/cancel-a-payment";
const DOC_REFERENCE_WEBHOOKS = "https://developer.notchpay.co/get-started/webhooks";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function initiatePayment(label) {
  const start = Date.now();
  const body = {
    amount: 5000,
    currency: "XAF",
    customer: { email: "john@example.com" },
    reference: `exp24-${label}-${Date.now()}`,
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

// Tries the public key first (consistent with every other call in this repo);
// docs only say "API Key" for the DELETE endpoint without specifying which
// tier a destructive call requires, so a 401 falls back to the secret key.
async function cancelViaApi(reference) {
  const url = CANCEL_URL(reference);
  const tryKey = async (keyName) => {
    const start = Date.now();
    const response = await fetch(url, {
      method: "DELETE",
      headers: { Authorization: process.env[keyName] },
    });
    const timingMs = Date.now() - start;
    const data = await response.json().catch(() => null);
    return {
      keyName,
      request: { method: "DELETE", url, headers: {} },
      response: { status: response.status, headers: Object.fromEntries(response.headers.entries()), body: data },
      timingMs,
    };
  };

  let result = await tryKey("NOTCHPAY_PUBLIC_KEY");
  if (result.response.status === 401) {
    result = await tryKey("NOTCHPAY_SECRET_KEY");
  }
  return result;
}

function readWebhookEvents() {
  if (!fs.existsSync(EVENTS_PATH)) return [];
  return fs
    .readFileSync(EVENTS_PATH, "utf8")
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

function findDeliveriesForRun(reference, merchantReference) {
  return readWebhookEvents().filter((e) => {
    if (e.type !== "webhook" || !e.parsedBody) return false;
    const haystack = JSON.stringify(e.parsedBody);
    return haystack.includes(reference) || (merchantReference && haystack.includes(merchantReference));
  });
}

// Anything beyond the initial payment.created is a candidate cancellation webhook.
function findCancellationWebhooks(deliveries) {
  return deliveries.filter((d) => d.parsedBody.event !== "payment.created");
}

async function pollUntilCanceled(reference, startedAt) {
  const deadline = Date.now() + CANCEL_POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const verifyResult = await verifyPayment(reference);
    const status = verifyResult.response.body && verifyResult.response.body.transaction && verifyResult.response.body.transaction.status;
    const elapsedMs = Date.now() - startedAt;
    console.log(`  [+${Math.round(elapsedMs / 1000)}s] status=${status}`);

    if (status && status !== "pending" && status !== "processing") {
      return { outcome: "terminal", status, elapsedMs };
    }
    await sleep(CANCEL_POLL_INTERVAL_MS);
  }
  return { outcome: "timeout", status: null, elapsedMs: Date.now() - startedAt };
}

async function watchForWebhooks(reference, merchantReference) {
  const watchDeadline = Date.now() + WATCH_DURATION_MS;
  while (Date.now() < watchDeadline) {
    await sleep(WATCH_INTERVAL_MS);
    console.log(`  watching... ${Math.round((watchDeadline - Date.now()) / 1000)}s left`);
  }
  const deliveries = findDeliveriesForRun(reference, merchantReference);
  return { allDeliveries: deliveries, cancellationWebhooks: findCancellationWebhooks(deliveries) };
}

async function runUiCancelRound() {
  console.log("\n=== Round 1: UI cancel ===");
  const init = await initiatePayment("ui");
  const transaction = init.response.body && init.response.body.transaction;
  const internalReference = transaction && transaction.reference;
  const merchantReference = init.merchantReference;
  const authorizationUrl = init.response.body && init.response.body.authorization_url;

  if (!internalReference) {
    logEvent(LOG_PATH, {
      experiment: "2.4-round1-ui",
      request: init.request,
      response: init.response,
      timingMs: init.timingMs,
      docReference: DOC_REFERENCE_INITIATE,
      verdict: "Bug/failure — initiation did not return a reference",
    });
    console.error("Round 1: initiation failed, skipping.");
    return { outcome: "initiation-failed" };
  }

  console.log(`Round 1: open this URL and click "Back to Aurora" on the checkout screen to cancel:`);
  console.log(authorizationUrl);
  console.log(`Reference: ${internalReference} (merchant: ${merchantReference})`);
  console.log('Do NOT complete the payment or just close the tab — use the "Back to Aurora" link. Waiting for status change...');

  const startedAt = Date.now();
  const terminalResult = await pollUntilCanceled(internalReference, startedAt);

  if (terminalResult.outcome === "timeout") {
    logEvent(LOG_PATH, {
      experiment: "2.4-round1-ui",
      reference: internalReference,
      merchantReference,
      docReference: DOC_REFERENCE_INITIATE,
      verdict: `Bug/failure or cancellation not performed — status never left pending/processing within ${CANCEL_POLL_TIMEOUT_MS / 60000} min`,
    });
    console.error("Round 1: timed out waiting for cancellation, skipping webhook watch.");
    return { outcome: "timeout", internalReference, merchantReference };
  }

  console.log(
    `Round 1: reached status "${terminalResult.status}" after ~${Math.round(terminalResult.elapsedMs / 1000)}s. ` +
      `Watching for a cancellation webhook for ${WATCH_DURATION_MS / 60000} min...`
  );
  const { allDeliveries, cancellationWebhooks } = await watchForWebhooks(internalReference, merchantReference);

  const verdict =
    cancellationWebhooks.length > 0
      ? `Cancellation webhook observed: ${cancellationWebhooks.map((w) => w.parsedBody.event).join(", ")}`
      : `No cancellation-specific webhook observed within ${WATCH_DURATION_MS / 60000} min (${allDeliveries.length} total delivery/deliveries logged for this reference)`;

  logEvent(LOG_PATH, {
    experiment: "2.4-round1-ui",
    reference: internalReference,
    merchantReference,
    verifyStatus: terminalResult.status,
    cancelElapsedMs: terminalResult.elapsedMs,
    totalDeliveries: allDeliveries.length,
    cancellationWebhooks: cancellationWebhooks.map((w) => w.parsedBody),
    docReference: DOC_REFERENCE_WEBHOOKS,
    verdict,
  });

  console.log(`Round 1 done: ${verdict}`);
  return {
    outcome: "completed",
    internalReference,
    merchantReference,
    verifyStatus: terminalResult.status,
    cancellationWebhooks,
  };
}

async function runApiCancelRound() {
  console.log("\n=== Round 2: API cancel ===");
  const init = await initiatePayment("api");
  const transaction = init.response.body && init.response.body.transaction;
  const internalReference = transaction && transaction.reference;
  const merchantReference = init.merchantReference;

  if (!internalReference) {
    logEvent(LOG_PATH, {
      experiment: "2.4-round2-api",
      request: init.request,
      response: init.response,
      timingMs: init.timingMs,
      docReference: DOC_REFERENCE_INITIATE,
      verdict: "Bug/failure — initiation did not return a reference",
    });
    console.error("Round 2: initiation failed, skipping.");
    return { outcome: "initiation-failed" };
  }

  console.log(`Round 2: initiated ${internalReference}, calling DELETE cancel endpoint immediately...`);
  const cancelResult = await cancelViaApi(internalReference);

  logEvent(LOG_PATH, {
    experiment: "2.4-round2-api-cancel-call",
    reference: internalReference,
    merchantReference,
    keyUsed: cancelResult.keyName,
    request: cancelResult.request,
    response: cancelResult.response,
    timingMs: cancelResult.timingMs,
    docReference: DOC_REFERENCE_CANCEL,
    verdict:
      cancelResult.response.status === 202
        ? `Cancel call accepted using ${cancelResult.keyName}`
        : `Unexpected cancel response: ${cancelResult.response.status}`,
  });

  if (cancelResult.response.status !== 202) {
    console.error(`Round 2: cancel call did not return 202 (got ${cancelResult.response.status}), skipping remainder.`);
    return { outcome: "cancel-call-failed", internalReference, merchantReference };
  }

  const startedAt = Date.now();
  const terminalResult = await pollUntilCanceled(internalReference, startedAt);

  if (terminalResult.outcome === "timeout") {
    logEvent(LOG_PATH, {
      experiment: "2.4-round2-api",
      reference: internalReference,
      merchantReference,
      docReference: DOC_REFERENCE_CANCEL,
      verdict: `Bug/failure — verify status never reflected cancellation within ${CANCEL_POLL_TIMEOUT_MS / 60000} min despite a 202 accept`,
    });
    console.error("Round 2: timed out waiting for verify status to reflect cancellation, skipping webhook watch.");
    return { outcome: "timeout", internalReference, merchantReference };
  }

  console.log(
    `Round 2: reached status "${terminalResult.status}" after ~${Math.round(terminalResult.elapsedMs / 1000)}s. ` +
      `Watching for a cancellation webhook for ${WATCH_DURATION_MS / 60000} min...`
  );
  const { allDeliveries, cancellationWebhooks } = await watchForWebhooks(internalReference, merchantReference);

  const verdict =
    cancellationWebhooks.length > 0
      ? `Cancellation webhook observed: ${cancellationWebhooks.map((w) => w.parsedBody.event).join(", ")}`
      : `No cancellation-specific webhook observed within ${WATCH_DURATION_MS / 60000} min (${allDeliveries.length} total delivery/deliveries logged for this reference)`;

  logEvent(LOG_PATH, {
    experiment: "2.4-round2-api",
    reference: internalReference,
    merchantReference,
    verifyStatus: terminalResult.status,
    cancelElapsedMs: terminalResult.elapsedMs,
    totalDeliveries: allDeliveries.length,
    cancellationWebhooks: cancellationWebhooks.map((w) => w.parsedBody),
    docReference: DOC_REFERENCE_WEBHOOKS,
    verdict,
  });

  console.log(`Round 2 done: ${verdict}`);
  return {
    outcome: "completed",
    internalReference,
    merchantReference,
    verifyStatus: terminalResult.status,
    cancellationWebhooks,
  };
}

function diffPayloads(a, b) {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  const diffs = [];
  for (const key of keys) {
    if (JSON.stringify(a ? a[key] : undefined) !== JSON.stringify(b ? b[key] : undefined)) {
      diffs.push(key);
    }
  }
  return diffs;
}

async function main() {
  if (!fs.existsSync(EVENTS_PATH)) {
    console.warn(
      "Warning: webhook-events.jsonl does not exist yet. Make sure `node shared/webhookServer.js` " +
        "is running in another terminal, or cancellation webhooks will never be observed."
    );
  }

  const round1 = await runUiCancelRound();
  const round2 = await runApiCancelRound();

  const round1Webhook = round1.cancellationWebhooks && round1.cancellationWebhooks[0] && round1.cancellationWebhooks[0].parsedBody;
  const round2Webhook = round2.cancellationWebhooks && round2.cancellationWebhooks[0] && round2.cancellationWebhooks[0].parsedBody;

  let comparisonVerdict;
  if (round1Webhook && round2Webhook) {
    const fieldDiffs = diffPayloads(round1Webhook, round2Webhook);
    comparisonVerdict =
      fieldDiffs.length > 0
        ? `Both rounds produced a cancellation webhook; fields differ: ${fieldDiffs.join(", ")}`
        : "Both rounds produced a cancellation webhook with identical field sets (values naturally differ by reference/timestamp)";
  } else if (round1Webhook && !round2Webhook) {
    comparisonVerdict = "UI cancel produced a cancellation webhook; API cancel did not";
  } else if (!round1Webhook && round2Webhook) {
    comparisonVerdict = "API cancel produced a cancellation webhook; UI cancel did not";
  } else {
    comparisonVerdict =
      "Neither cancellation path produced a distinct cancellation webhook within the watch window — only payment.created was observed for each";
  }

  logEvent(LOG_PATH, {
    experiment: "2.4-summary",
    request: null,
    response: null,
    timingMs: 0,
    docReference: DOC_REFERENCE_WEBHOOKS,
    verdict: comparisonVerdict,
  });

  console.log("\nExperiment 2.4 complete. See log.jsonl for full results.");
  console.log(comparisonVerdict);
}

main().catch((error) => {
  logEvent(LOG_PATH, {
    experiment: "2.4",
    request: null,
    response: null,
    timingMs: 0,
    docReference: "none",
    verdict: `Bug/failure — unhandled error: ${error.message}`,
  });
  console.error("Error:", error);
});
