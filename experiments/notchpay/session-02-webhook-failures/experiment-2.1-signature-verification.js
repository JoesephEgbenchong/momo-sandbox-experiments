require("dotenv").config();
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { logEvent } = require("../../../shared/logger.js");

const LOG_PATH = path.join(__dirname, "log.jsonl");
const EVENTS_PATH = path.join(__dirname, "..", "webhook-events.jsonl");
const DOC_REFERENCE = "https://developer.notchpay.co/get-started/webhooks/verify";

// Reuses a real, already-captured delivery (raw bytes + genuine x-notch-signature
// header) rather than triggering a fresh payment — Notchpay only delivers to one
// registered URL at a time, so a live dual-endpoint comparison isn't possible anyway.
function loadCapturedDelivery() {
  const lines = fs.readFileSync(EVENTS_PATH, "utf8").trim().split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const entry = JSON.parse(lines[i]);
    if (entry.type === "webhook" && entry.headers && entry.headers["x-notch-signature"] && entry.rawBody) {
      return entry;
    }
  }
  throw new Error("No captured webhook delivery with a signature header found in webhook-events.jsonl");
}

function computeSignature(payloadString) {
  return crypto.createHmac("sha256", process.env.NOTCHPAY_WEBHOOK_SECRET).update(payloadString).digest("hex");
}

// Deliberately does not length-check before calling timingSafeEqual — letting it
// throw naturally is how Experiment 2.1 observes Node's actual thrown error text.
function verify(payloadString, signatureHeader) {
  const expected = computeSignature(payloadString);
  try {
    const expectedBuf = Buffer.from(expected, "hex");
    const actualBuf = Buffer.from(signatureHeader, "hex");
    const matches = crypto.timingSafeEqual(expectedBuf, actualBuf);
    return { outcome: matches ? "verified" : "mismatched", expected, error: null };
  } catch (error) {
    return { outcome: "threw", expected, error: error.message };
  }
}

function startTestServer() {
  const app = express();

  // Test A — mirrors Notchpay's own documented Node.js example: express.json()
  // parses the body, then JSON.stringify(req.body) re-serializes it for hashing.
  app.post("/replay-json", express.json(), (req, res) => {
    const payloadUsed = JSON.stringify(req.body);
    res.json({ ...verify(payloadUsed, req.headers["x-notch-signature"]), payloadUsed });
  });

  // Test B — express.raw() keeps the exact original bytes Notchpay sent.
  app.post("/replay-raw", express.raw({ type: "*/*" }), (req, res) => {
    const payloadUsed = req.body.toString("utf8");
    res.json({ ...verify(payloadUsed, req.headers["x-notch-signature"]), payloadUsed });
  });

  return new Promise((resolve) => {
    const server = app.listen(0, () => resolve(server));
  });
}

async function replay(baseUrl, route, rawBody, contentType, signatureHeader) {
  const headers = { "Content-Type": contentType };
  if (signatureHeader !== undefined) headers["x-notch-signature"] = signatureHeader;
  const res = await fetch(`${baseUrl}${route}`, { method: "POST", headers, body: rawBody });
  return res.json();
}

async function main() {
  const delivery = loadCapturedDelivery();
  const rawBody = delivery.rawBody;
  const signature = delivery.headers["x-notch-signature"];
  const contentType = delivery.headers["content-type"] || "application/json";
  const sourceReference = JSON.parse(rawBody).data && JSON.parse(rawBody).data.reference;

  const server = await startTestServer();
  const port = server.address().port;
  const baseUrl = `http://localhost:${port}`;

  // Probe 1: Test A — docs' own express.json() + JSON.stringify(req.body) example.
  const jsonResult = await replay(baseUrl, "/replay-json", rawBody, contentType, signature);
  logEvent(LOG_PATH, {
    experiment: "2.1-json",
    request: { method: "POST", url: "/replay-json (local replay)", headers: { "content-type": contentType, "x-notch-signature": signature }, body: `replayed real webhook rawBody from webhook-events.jsonl (reference ${sourceReference})` },
    response: jsonResult,
    timingMs: 0,
    docReference: DOC_REFERENCE,
    verdict:
      jsonResult.outcome === "verified"
        ? "Undocumented but works — Notchpay's own express.json()+JSON.stringify(req.body) example verifies correctly against this real payload"
        : `Bug/failure in docs — Notchpay's own express.json()+JSON.stringify(req.body) example FAILS to verify (outcome: ${jsonResult.outcome}) despite being their documented example`,
  });

  // Probe 2: Test B — raw, untouched bytes.
  const rawResult = await replay(baseUrl, "/replay-raw", rawBody, contentType, signature);
  logEvent(LOG_PATH, {
    experiment: "2.1-raw",
    request: { method: "POST", url: "/replay-raw (local replay)", headers: { "content-type": contentType, "x-notch-signature": signature }, body: `replayed real webhook rawBody from webhook-events.jsonl (reference ${sourceReference})` },
    response: rawResult,
    timingMs: 0,
    docReference: DOC_REFERENCE,
    verdict: rawResult.outcome === "verified" ? "Matches documentation — raw body verification succeeds" : `Bug/failure — expected raw body verification to succeed but got outcome: ${rawResult.outcome}`,
  });

  // Probe 3: signature header missing entirely.
  const missingResult = await replay(baseUrl, "/replay-raw", rawBody, contentType, undefined);
  logEvent(LOG_PATH, {
    experiment: "2.1-missing-signature",
    request: { method: "POST", url: "/replay-raw (local replay, header omitted)", headers: { "content-type": contentType }, body: `replayed real webhook rawBody from webhook-events.jsonl (reference ${sourceReference})` },
    response: missingResult,
    timingMs: 0,
    docReference: DOC_REFERENCE,
    verdict:
      missingResult.outcome === "threw"
        ? `Undocumented — missing signature header throws rather than failing silently: "${missingResult.error}"`
        : `Undocumented — missing signature header outcome: ${missingResult.outcome}`,
  });

  // Probe 4: signature header present but malformed (non-hex garbage).
  const malformedResult = await replay(baseUrl, "/replay-raw", rawBody, contentType, "not-a-real-signature");
  logEvent(LOG_PATH, {
    experiment: "2.1-malformed-signature",
    request: { method: "POST", url: "/replay-raw (local replay, garbage signature)", headers: { "content-type": contentType, "x-notch-signature": "not-a-real-signature" }, body: `replayed real webhook rawBody from webhook-events.jsonl (reference ${sourceReference})` },
    response: malformedResult,
    timingMs: 0,
    docReference: DOC_REFERENCE,
    verdict:
      malformedResult.outcome === "threw"
        ? `Undocumented — malformed (non-hex) signature header throws: "${malformedResult.error}"`
        : `Undocumented — malformed signature header outcome: ${malformedResult.outcome}`,
  });

  logEvent(LOG_PATH, {
    experiment: "2.1-summary",
    request: null,
    response: null,
    timingMs: 0,
    docReference: DOC_REFERENCE,
    verdict: JSON.stringify({
      sourceDelivery: { reference: sourceReference, capturedAt: delivery.timestamp },
      headerName: "x-notch-signature",
      encoding: "hex",
      jsonMiddlewareVerifies: jsonResult.outcome === "verified",
      rawMiddlewareVerifies: rawResult.outcome === "verified",
      missingSignatureBehavior: missingResult.outcome,
      malformedSignatureBehavior: malformedResult.outcome,
      docsRawBodyRequirementStated:
        'Docs state "the payload should be the raw JSON string" but their own Node.js example computes JSON.stringify(req.body) after express.json() parsing — contradicts the raw-body instruction',
    }),
  });

  server.close();
  console.log("Experiment 2.1 complete. See log.jsonl for results.");
}

main().catch((error) => {
  logEvent(LOG_PATH, {
    experiment: "2.1",
    request: null,
    response: null,
    timingMs: 0,
    docReference: "none",
    verdict: `Bug/failure — unhandled error: ${error.message}`,
  });
  console.error("Error:", error);
});
