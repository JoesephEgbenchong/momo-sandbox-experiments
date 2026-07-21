require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { logEvent } = require("../../../shared/logger.js");

const LOG_PATH = path.join(__dirname, "log.jsonl");
const WEBHOOK_LOG_PATH = path.join(
  __dirname,
  "..",
  "..",
  "notchpay",
  "webhook-events.jsonl"
);

const PAYMENTS_URL = "https://api.notchpay.co/payments";
const VERIFY_URL = (reference) => `https://api.notchpay.co/payments/${reference}`;

const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 5 * 60 * 1000;
const PLUS_SNAPSHOT_DELAY_MS = 30 * 1000;
const SETTLE_STEP_MS = 5000;
const SETTLE_TIMEOUT_MS = 60 * 1000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shallowKeyDiff(a, b) {
  a = a || {};
  b = b || {};
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  const onlyInA = keysA.filter((k) => !keysB.includes(k));
  const onlyInB = keysB.filter((k) => !keysA.includes(k));
  const differing = keysA.filter(
    (k) => keysB.includes(k) && JSON.stringify(a[k]) !== JSON.stringify(b[k])
  );
  return { onlyInA, onlyInB, differing };
}

async function initiatePayment() {
  const callbackUrl = `https://${process.env.WEBHOOK_NGROK_DOMAIN}/callback`;
  const start = Date.now();
  const body = {
    amount: 5000,
    currency: "XAF",
    customer: { email: "john@example.com" },
    reference: `exp1314-${Date.now()}`,
    callback: callbackUrl,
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

async function pollUntilComplete(reference) {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const result = await verifyPayment(reference);
    const status = result.response.body && result.response.body.transaction && result.response.body.transaction.status;
    if (status === "complete") {
      return { ...result, completedAt: new Date().toISOString() };
    }
    await sleep(POLL_INTERVAL_MS);
  }
  return null;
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

function eventMatchesReference(event, refs) {
  const haystack = JSON.stringify(event);
  return refs.some((ref) => ref && haystack.includes(ref));
}

async function waitForWebhookAndCallback(refs) {
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  let webhookEvent = null;
  let callbackEvent = null;
  while (Date.now() < deadline && (!webhookEvent || !callbackEvent)) {
    const matches = readWebhookEvents().filter((e) => eventMatchesReference(e, refs));
    if (!webhookEvent) webhookEvent = matches.find((e) => e.type === "webhook") || null;
    if (!callbackEvent) callbackEvent = matches.find((e) => e.type === "callback") || null;
    if (webhookEvent && callbackEvent) break;
    await sleep(SETTLE_STEP_MS);
  }
  return { webhookEvent, callbackEvent };
}

async function main() {
  if (!process.env.WEBHOOK_NGROK_DOMAIN) {
    console.error("WEBHOOK_NGROK_DOMAIN is not set in .env — required to build the callback URL.");
    process.exit(1);
  }
  if (!fs.existsSync(WEBHOOK_LOG_PATH)) {
    console.warn(
      "Warning: webhook-events.jsonl does not exist yet. Make sure `node shared/webhookServer.js` " +
        "is running in another terminal before completing the payment, or 1.4 will have nothing to read."
    );
  }

  const init = await initiatePayment();
  const transaction = init.response.body && init.response.body.transaction;
  const authorizationUrl = init.response.body && init.response.body.authorization_url;
  const internalReference = transaction && transaction.reference;

  if (!authorizationUrl || !internalReference) {
    logEvent(LOG_PATH, {
      experiment: "1.3",
      request: init.request,
      response: init.response,
      timingMs: init.timingMs,
      docReference: "https://docs.notchpay.co/api-reference/payments/initialize",
      verdict: "Bug/failure — initiation did not return authorization_url/reference",
    });
    logEvent(LOG_PATH, {
      experiment: "1.4",
      request: init.request,
      response: init.response,
      timingMs: init.timingMs,
      docReference: "https://docs.notchpay.co/api-reference/payments/initialize",
      verdict: "Bug/failure — initiation did not return authorization_url/reference",
    });
    console.error("Initiation failed, see log.jsonl for details.");
    return;
  }

  console.log("Payment initiated.");
  console.log("Merchant reference:", init.merchantReference);
  console.log("Internal reference:", internalReference);
  console.log("Authorization URL:", authorizationUrl);
  console.log(
    "\nOpen the URL above and complete the payment with +237670000000 (Cameroon MTN, success)."
  );
  console.log(
    "Let the browser follow the redirect all the way through — do not close the tab, unlike 1.2's Run B."
  );
  console.log("\nWaiting for payment to reach status: complete (polling verify endpoint)...");

  const completeResult = await pollUntilComplete(internalReference);
  if (!completeResult) {
    const timeoutVerdict = "Bug/failure — payment never reached status: complete within timeout";
    logEvent(LOG_PATH, {
      experiment: "1.3",
      reference: internalReference,
      request: null,
      response: null,
      timingMs: null,
      docReference: "none",
      verdict: timeoutVerdict,
    });
    logEvent(LOG_PATH, {
      experiment: "1.4",
      reference: internalReference,
      request: null,
      response: null,
      timingMs: null,
      docReference: "none",
      verdict: timeoutVerdict,
    });
    console.error(timeoutVerdict);
    return;
  }

  console.log("Payment complete at", completeResult.completedAt, "— taking +30s snapshot...");
  await sleep(PLUS_SNAPSHOT_DELAY_MS);
  const laterResult = await verifyPayment(internalReference);

  const verifyDiff = shallowKeyDiff(
    completeResult.response.body && completeResult.response.body.transaction,
    laterResult.response.body && laterResult.response.body.transaction
  );

  logEvent(LOG_PATH, {
    experiment: "1.3",
    reference: internalReference,
    immediateVerify: { response: completeResult.response, timingMs: completeResult.timingMs, at: completeResult.completedAt },
    plus30sVerify: { response: laterResult.response, timingMs: laterResult.timingMs },
    diffImmediateVsPlus30s: verifyDiff,
    docReference: "https://docs.notchpay.co/api-reference/payments/verify",
    verdict:
      verifyDiff.onlyInA.length || verifyDiff.onlyInB.length || verifyDiff.differing.length
        ? `Verify response changed between immediate and +30s: ${JSON.stringify(verifyDiff)}`
        : "Verify response identical (transaction object) between immediate and +30s",
  });

  console.log("Waiting for webhook and callback to arrive...");
  const { webhookEvent, callbackEvent } = await waitForWebhookAndCallback([
    init.merchantReference,
    internalReference,
  ]);

  const timeline = [
    { label: "completion", timestamp: completeResult.completedAt },
    webhookEvent && { label: "webhook", timestamp: webhookEvent.timestamp },
    callbackEvent && { label: "callback", timestamp: callbackEvent.timestamp },
  ]
    .filter(Boolean)
    .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

  const webhookVsVerifyDiff = webhookEvent
    ? shallowKeyDiff(
        laterResult.response.body && laterResult.response.body.transaction,
        webhookEvent.parsedBody && (webhookEvent.parsedBody.transaction || webhookEvent.parsedBody)
      )
    : null;

  const missingParts = [];
  if (!webhookEvent) missingParts.push("webhook");
  if (!callbackEvent) missingParts.push("callback");

  logEvent(LOG_PATH, {
    experiment: "1.4",
    reference: internalReference,
    completedAt: completeResult.completedAt,
    webhookEvent: webhookEvent
      ? { timestamp: webhookEvent.timestamp, headers: webhookEvent.headers, parsedBody: webhookEvent.parsedBody }
      : null,
    callbackEvent: callbackEvent ? { timestamp: callbackEvent.timestamp, query: callbackEvent.query } : null,
    arrivalOrder: timeline.map((t) => t.label),
    timeline,
    diffWebhookVsVerify: webhookVsVerifyDiff,
    docReference: "https://docs.notchpay.co/webhooks",
    verdict: missingParts.length
      ? `Bug/failure or timing issue — ${missingParts.join(" and ")} not received within ${SETTLE_TIMEOUT_MS / 1000}s of completion`
      : `Arrival order: ${timeline.map((t) => t.label).join(" -> ")}`,
  });

  console.log("Done. Arrival order:", timeline.map((t) => t.label).join(" -> ") || "none received");
  if (missingParts.length) {
    console.warn(`Missing: ${missingParts.join(", ")} — check that shared/webhookServer.js was running and the URL is registered in the Notchpay dashboard.`);
  }
}

main().catch((error) => {
  logEvent(LOG_PATH, {
    experiment: "1.3-1.4",
    request: null,
    response: null,
    timingMs: 0,
    docReference: "none",
    verdict: `Bug/failure — unhandled error: ${error.message}`,
  });
  console.error("Error:", error);
});
