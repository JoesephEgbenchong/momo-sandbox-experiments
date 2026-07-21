const fs = require("fs");
const path = require("path");

function logEvent(sessionPath, eventObject) {
  fs.mkdirSync(path.dirname(sessionPath), { recursive: true });
  const entry = { timestamp: new Date().toISOString(), ...eventObject };
  fs.appendFileSync(sessionPath, JSON.stringify(entry) + "\n");
}

module.exports = { logEvent };
