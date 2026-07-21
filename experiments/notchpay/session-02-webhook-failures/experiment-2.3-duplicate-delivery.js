require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { logEvent } = require("../../../shared/logger.js");

const LOG_PATH = path.join(__dirname, "log.jsonl");
const EVENTS_PATH = path.join(__dirname, "..", "webhook-events.jsonl");

const PAYMENTS_URL = "https://api.notchpay.co/payments";
const VERIFY_URL = (reference) => `https://api.notchpay.co/payments/${reference}`;

// Test success number from Experiment 1.2 (Settings > Developer, Cameroon MTN, suffix 000000 = success).
const TEST_SUCCESS_NUMBER = "+237670000000";

const RUN_COUNT = 5;
const COMPLETION_POLL_INTERVAL_MS = 5 * 1000;
const COMPLETION_TIMEOUT_MS = 15 * 60 * 1000; // per round, waiting on manual browser completion
const WATCH_INTERVAL_MS = 10 * 1000;
const WATCH_DURATION_MS = 2 * 60 * 1000; // post-completion duplicate watch window

const DOC_REFERENCE_INITIATE = "https://docs.notchpay.co/api-reference/payments/initialize";
const DOC_REFERENCE_WEBHOOKS = "https://developer.notchpay.co/get-started/webhooks";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function initiatePayment(runIndex) {
  const start = Date.now();
  const body = {
    amount: 5000,
    currency: "XAF",
    customer: { email: "john@example.com" },
    reference: `exp23-${Date.now()}-run${runIndex}`,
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

// Isolates the webhook deliveries that belong to this run's payment, out of
// every event logged across all runs (and any other traffic on the tunnel).
function findDeliveriesForRun(reference, merchantReference) {
  return readWebhookEvents().filter((e) => {
    if (e.type !== "webhook" || !e.parsedBody) return false;
    const haystack = JSON.stringify(e.parsedBody);
    return haystack.includes(reference) || (merchantReference && haystack.includes(merchantReference));
  });
}

// A duplicate is the same event `id` delivered more than once — not just any
// two webhooks for this payment, since one payment legitimately fires
// multiple distinct events (e.g. payment.created, then later a completion
// event) as part of its normal lifecycle.
function groupById(deliveries) {
  const byId = {};
  for (const d of deliveries) {
    const id = d.parsedBody && d.parsedBody.id;
    if (!id) continue;
    (byId[id] = byId[id] || []).push(d);
  }
  return byId;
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

function analyzeDuplicates(deliveries) {
  const byId = groupById(deliveries);
  const duplicateDetails = Object.entries(byId)
    .filter(([, group]) => group.length > 1)
    .map(([eventId, group]) => {
      const sorted = group.slice().sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
      const [first, second] = sorted;
      const refOf = (d) => d.parsedBody.data && (d.parsedBody.data.reference || d.parsedBody.data.trxref);
      return {
        eventId,
        deliveryCount: group.length,
        timeGapMs: new Date(second.timestamp) - new Date(first.timestamp),
        referenceIdentical: refOf(first) === refOf(second),
        fieldDiffs: diffPayloads(first.parsedBody, second.parsedBody),
      };
    });
  return { totalDeliveries: deliveries.length, duplicateDetails };
}

// Polls the verify endpoint until the payment leaves pending/processing —
// this is the wait for the manual browser completion step, detected
// automatically rather than requiring the user to signal readiness.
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

async function runRound(index) {
  console.log(`\n=== Round ${index}/${RUN_COUNT} ===`);
  const init = await initiatePayment(index);
  const transaction = init.response.body && init.response.body.transaction;
  const internalReference = transaction && transaction.reference;
  const merchantReference = init.merchantReference;
  const authorizationUrl = init.response.body && init.response.body.authorization_url;

  if (!internalReference) {
    logEvent(LOG_PATH, {
      experiment: `2.3-run${index}`,
      request: init.request,
      response: init.response,
      timingMs: init.timingMs,
      docReference: DOC_REFERENCE_INITIATE,
      verdict: "Bug/failure — initiation did not return a reference",
    });
    console.error(`Round ${index}: initiation failed, skipping.`);
    return { index, outcome: "initiation-failed" };
  }

  console.log(`Round ${index}: open this URL and complete payment with test number ${TEST_SUCCESS_NUMBER} (MTN success):`);
  console.log(authorizationUrl);
  console.log(`Reference: ${internalReference} (merchant: ${merchantReference})`);
  console.log("Waiting for completion (auto-polling verify endpoint)...");

  const startedAt = Date.now();
  const terminalResult = await pollUntilTerminal(internalReference, startedAt);

  if (terminalResult.outcome === "timeout") {
    logEvent(LOG_PATH, {
      experiment: `2.3-run${index}`,
      reference: internalReference,
      merchantReference,
      docReference: DOC_REFERENCE_INITIATE,
      verdict: `Bug/failure or payment not completed — status never left pending/processing within ${COMPLETION_TIMEOUT_MS / 60000} min`,
    });
    console.error(`Round ${index}: timed out waiting for completion, skipping duplicate watch.`);
    return { index, outcome: "completion-timeout", internalReference, merchantReference };
  }

  console.log(
    `Round ${index}: reached terminal status "${terminalResult.status}" after ~${Math.round(terminalResult.elapsedMs / 1000)}s. ` +
      `Watching for duplicate webhook deliveries for ${WATCH_DURATION_MS / 60000} min...`
  );

  const watchDeadline = Date.now() + WATCH_DURATION_MS;
  while (Date.now() < watchDeadline) {
    await sleep(WATCH_INTERVAL_MS);
    console.log(`  watching... ${Math.round((watchDeadline - Date.now()) / 1000)}s left`);
  }

  const deliveries = findDeliveriesForRun(internalReference, merchantReference);
  const { totalDeliveries, duplicateDetails } = analyzeDuplicates(deliveries);

  const verdict =
    duplicateDetails.length > 0
      ? `Duplicate delivery observed — ${duplicateDetails.length} event id(s) delivered more than once: ${JSON.stringify(duplicateDetails)}`
      : `No duplicate delivery observed in this round (${totalDeliveries} total webhook event(s) logged for this reference)`;

  logEvent(LOG_PATH, {
    experiment: `2.3-run${index}`,
    reference: internalReference,
    merchantReference,
    terminalStatus: terminalResult.status,
    completionElapsedMs: terminalResult.elapsedMs,
    totalDeliveries,
    duplicateDetails,
    docReference: DOC_REFERENCE_WEBHOOKS,
    verdict,
  });

  console.log(`Round ${index} done: ${verdict}`);

  return {
    index,
    outcome: "completed",
    internalReference,
    merchantReference,
    terminalStatus: terminalResult.status,
    duplicated: duplicateDetails.length > 0,
    duplicateDetails,
  };
}

async function main() {
  if (!fs.existsSync(EVENTS_PATH)) {
    console.warn(
      "Warning: webhook-events.jsonl does not exist yet. Make sure `node shared/webhookServer.js` " +
        "is running in another terminal, or duplicate deliveries will never be observed."
    );
  }

  const results = [];
  for (let i = 1; i <= RUN_COUNT; i++) {
    results.push(await runRound(i));
  }

  const completedRuns = results.filter((r) => r.outcome === "completed");
  const duplicatedRuns = completedRuns.filter((r) => r.duplicated);

  const summary = {
    totalRuns: results.length,
    completedRuns: completedRuns.length,
    duplicateRate: `${duplicatedRuns.length}/${completedRuns.length}`,
    perRun: results.map((r) => ({
      index: r.index,
      outcome: r.outcome,
      reference: r.internalReference || null,
      duplicated: r.duplicated || false,
      duplicateDetails: r.duplicateDetails || [],
    })),
  };

  logEvent(LOG_PATH, {
    experiment: "2.3-summary",
    request: null,
    response: null,
    timingMs: 0,
    docReference: DOC_REFERENCE_WEBHOOKS,
    verdict: JSON.stringify(summary),
  });

  console.log("\nExperiment 2.3 complete. See log.jsonl for full results.");
  console.log(`Duplicate rate: ${summary.duplicateRate}`);
}

main().catch((error) => {
  logEvent(LOG_PATH, {
    experiment: "2.3",
    request: null,
    response: null,
    timingMs: 0,
    docReference: "none",
    verdict: `Bug/failure — unhandled error: ${error.message}`,
  });
  console.error("Error:", error);
});
