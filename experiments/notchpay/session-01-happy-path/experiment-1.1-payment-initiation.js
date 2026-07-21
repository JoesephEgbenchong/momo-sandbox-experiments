require("dotenv").config();
const path = require("path");
const { logEvent } = require("../../../shared/logger.js");

const LOG_PATH = path.join(__dirname, "log.jsonl");
const API_URL = "https://api.notchpay.co/payments";

async function initiatePayment(body) {
  const start = Date.now();
  const response = await fetch(API_URL, {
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
    request: { method: "POST", url: API_URL, headers: { "Content-Type": "application/json" }, body },
    response: { status: response.status, headers: Object.fromEntries(response.headers.entries()), body: data },
    timingMs,
  };
}

function diffResponses(a, b) {
  const aKeys = new Set(Object.keys(a || {}));
  const bKeys = new Set(Object.keys(b || {}));
  const onlyInA = [...aKeys].filter((k) => !bKeys.has(k));
  const onlyInB = [...bKeys].filter((k) => !aKeys.has(k));
  const differing = [...aKeys]
    .filter((k) => bKeys.has(k) && JSON.stringify(a[k]) !== JSON.stringify(b[k]))
    .map((k) => ({ key: k, min: a[k], all: b[k] }));
  return { onlyInMin: onlyInA, onlyInAll: onlyInB, differingValues: differing };
}

async function main() {
  // Probe 1: empirically discover the minimum viable field set.
  const escalation = [
    { amount: 5000, currency: "XAF", customer: { email: "john@example.com" } },
    { amount: 5000, currency: "XAF", customer: { email: "john@example.com", name: "John Doe" } },
    { amount: 5000, currency: "XAF", customer: { email: "john@example.com", name: "John Doe", phone: "+237670393007" } },
    { amount: 5000, currency: "XAF", customer: { email: "john@example.com", name: "John Doe", phone: "+237670393007" }, description: "Payment for Order #123567845" },
  ];

  let minResult = null;
  for (const [i, candidateBody] of escalation.entries()) {
    const result = await initiatePayment(candidateBody);
    const ok = result.response.status >= 200 && result.response.status < 300;
    logEvent(LOG_PATH, {
      experiment: "1.1-min-discovery",
      request: result.request,
      response: result.response,
      timingMs: result.timingMs,
      docReference: "https://docs.notchpay.co/api-reference/payments/initialize",
      verdict: ok ? `Succeeded at escalation step ${i} (${Object.keys(candidateBody).join(", ")})` : "Rejected — escalating field set",
    });
    if (ok) {
      minResult = result;
      break;
    }
  }

  if (!minResult) {
    logEvent(LOG_PATH, {
      experiment: "1.1-min",
      request: null,
      response: null,
      timingMs: 0,
      docReference: "none",
      verdict: "Bug/failure — no escalation step succeeded",
    });
    return;
  }

  // Probe 2: log the final successful minimal call. Also answers reference auto-generation.
  const minTransaction = minResult.response.body && minResult.response.body.transaction;
  const minAutoReference = minTransaction && minTransaction.reference;
  const minMerchantReference = minTransaction && minTransaction.merchant_reference;
  logEvent(LOG_PATH, {
    experiment: "1.1-min",
    request: minResult.request,
    response: minResult.response,
    timingMs: minResult.timingMs,
    docReference: "https://docs.notchpay.co/api-reference/payments/initialize",
    verdict: minAutoReference
      ? `Undocumented but works — internal transaction.reference "${minAutoReference}" is always auto-generated; merchant_reference/trxref (${minMerchantReference ?? "absent"}) is set only when the client supplies a \`reference\` field`
      : "Undocumented but works — no reference present at all when omitted",
  });

  // Probe 3: all-fields request (mirrors paymentRequest.js's shape).
  const allFieldsBody = {
    amount: 5000,
    currency: "XAF",
    customer: {
      name: "John Doe",
      email: "john@example.com",
      phone: "+237670393007",
    },
    description: "Payment for Order #123567845",
    callback: "https://your-website.com/callback",
    reference: "exp11-all-fields",
  };
  const allResult = await initiatePayment(allFieldsBody);
  logEvent(LOG_PATH, {
    experiment: "1.1-all",
    request: allResult.request,
    response: allResult.response,
    timingMs: allResult.timingMs,
    docReference: "https://docs.notchpay.co/api-reference/payments/initialize",
    verdict: allResult.response.status >= 200 && allResult.response.status < 300 ? "Matches documentation" : "Bug/failure",
  });

  // Probe 4: structural diff between min and all-fields responses (including the `sandbox` field).
  const diff = diffResponses(minResult.response.body, allResult.response.body);
  const minSandbox = minResult.response.body && minResult.response.body.sandbox;
  const allSandbox = allResult.response.body && allResult.response.body.sandbox;
  logEvent(LOG_PATH, {
    experiment: "1.1-diff",
    request: null,
    response: { minBody: minResult.response.body, allBody: allResult.response.body },
    timingMs: 0,
    docReference: "none",
    verdict: JSON.stringify({ ...diff, minSandbox, allSandbox, sandboxFieldsMatch: minSandbox === allSandbox }),
  });

  // Probe 5: duplicate reference — same body, fired twice.
  const duplicateBody = {
    amount: 5000,
    currency: "XAF",
    customer: { email: "john@example.com" },
    reference: "exp11-dup-test",
  };
  const dupFirst = await initiatePayment(duplicateBody);
  const dupSecond = await initiatePayment(duplicateBody);
  logEvent(LOG_PATH, {
    experiment: "1.1-duplicate-reference",
    request: dupFirst.request,
    response: { first: dupFirst.response, second: dupSecond.response },
    timingMs: dupFirst.timingMs + dupSecond.timingMs,
    docReference: "none",
    verdict:
      dupSecond.response.status >= 200 && dupSecond.response.status < 300
        ? "Undocumented — duplicate reference silently allowed"
        : "Undocumented — duplicate reference rejected",
  });

  // Probe 6: callback URL validation timing — malformed callback value.
  const badCallbackBody = {
    amount: 5000,
    currency: "XAF",
    customer: { email: "john@example.com" },
    callback: "not-a-url",
  };
  const callbackResult = await initiatePayment(badCallbackBody);
  logEvent(LOG_PATH, {
    experiment: "1.1-callback-validation",
    request: callbackResult.request,
    response: callbackResult.response,
    timingMs: callbackResult.timingMs,
    docReference: "none",
    verdict:
      callbackResult.response.status >= 200 && callbackResult.response.status < 300
        ? "Undocumented — malformed callback URL accepted at initiation time"
        : "Undocumented — malformed callback URL rejected at initiation time",
  });

  console.log("Experiment 1.1 complete. See log.jsonl for results.");
}

main().catch((error) => {
  logEvent(LOG_PATH, {
    experiment: "1.1",
    request: null,
    response: null,
    timingMs: 0,
    docReference: "none",
    verdict: `Bug/failure — unhandled error: ${error.message}`,
  });
  console.error("Error:", error);
});
