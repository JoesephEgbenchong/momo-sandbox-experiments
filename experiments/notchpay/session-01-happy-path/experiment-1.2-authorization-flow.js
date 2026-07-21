require("dotenv").config();
const path = require("path");
const { logEvent } = require("../../../shared/logger.js");

const LOG_PATH = path.join(__dirname, "log.jsonl");
const PAYMENTS_URL = "https://api.notchpay.co/payments";
const VERIFY_URL = (reference) => `https://api.notchpay.co/payments/${reference}`;

const RUN_LABELS = {
  A: "A-full-completion",
  B: "B-abandon-mid-flow",
};

async function initiatePayment(run) {
  const start = Date.now();
  const body = {
    amount: 5000,
    currency: "XAF",
    customer: { email: "john@example.com" },
    reference: `exp12-run-${run.toLowerCase()}-${Date.now()}`,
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

async function main() {
  const runArg = process.argv.find((a) => a.startsWith("--run="));
  const verifyArg = process.argv.find((a) => a.startsWith("--verify="));

  if (verifyArg) {
    const reference = verifyArg.split("=")[1];
    const result = await verifyPayment(reference);
    logEvent(LOG_PATH, {
      experiment: "1.2",
      run: RUN_LABELS.B,
      screenIndex: null,
      screenDescription: null,
      userAction: null,
      countdownVisible: null,
      request: result.request,
      response: result.response,
      timingMs: result.timingMs,
      docReference: "none",
      verdict: `Post-abandon verification status: ${result.response.body && result.response.body.transaction && result.response.body.transaction.status}`,
    });
    console.log("Verification check logged. Status:", result.response.status, "Body:", JSON.stringify(result.response.body));
    return;
  }

  const run = runArg ? runArg.split("=")[1].toUpperCase() : null;
  if (run !== "A" && run !== "B") {
    console.error("Usage: node experiment-1.2-authorization-flow.js --run=A|B");
    console.error("       node experiment-1.2-authorization-flow.js --verify=<reference>");
    process.exit(1);
  }

  const result = await initiatePayment(run);
  const transaction = result.response.body && result.response.body.transaction;
  const authorizationUrl = result.response.body && result.response.body.authorization_url;
  const reference = transaction && transaction.reference;

  logEvent(LOG_PATH, {
    experiment: "1.2",
    run: RUN_LABELS[run],
    screenIndex: 0,
    screenDescription: "Payment initiated via API — authorization_url issued",
    userAction: null,
    countdownVisible: null,
    request: result.request,
    response: result.response,
    timingMs: result.timingMs,
    docReference: "https://docs.notchpay.co/api-reference/payments/initialize",
    verdict: authorizationUrl ? "Initiation succeeded" : "Bug/failure — no authorization_url returned",
  });

  console.log(`Run ${run} initiated.`);
  console.log("Reference:", reference);
  console.log("Authorization URL:", authorizationUrl);
  console.log("\nOpen the URL above in your browser and use test number +237670000000 (Cameroon MTN, success).");
  if (run === "B") {
    console.log("For this run: get partway through, then close the browser tab WITHOUT completing.");
    console.log(`Once closed, run: node experiment-1.2-authorization-flow.js --verify=${reference}`);
  } else {
    console.log("For this run: walk it all the way to a completed/success screen.");
  }
}

main().catch((error) => {
  logEvent(LOG_PATH, {
    experiment: "1.2",
    run: null,
    screenIndex: null,
    screenDescription: null,
    userAction: null,
    countdownVisible: null,
    request: null,
    response: null,
    timingMs: 0,
    docReference: "none",
    verdict: `Bug/failure — unhandled error: ${error.message}`,
  });
  console.error("Error:", error);
});
