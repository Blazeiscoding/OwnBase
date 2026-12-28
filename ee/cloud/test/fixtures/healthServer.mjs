// A stand-in for the OwnBase server in the control plane's tests: answers
// /api/health on the port after --port, and nothing else. A number in
// fail-starts, beside its --data folder, is how many more starts stop at once
// with code 1, as one that cannot open its database does. "backup" writes a
// folder with a manifest and "verify-backup" is content with it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";

const given = (flag) =>
  process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : null;
const command = process.argv[2];

if (command === "backup") {
  mkdirSync(given("--out"), { recursive: true });
  writeFileSync(join(given("--out"), "manifest.json"), "{}");
} else if (command !== "verify-backup") {
  const fails = given("--data") && join(dirname(given("--data")), "fail-starts");
  const left = fails && existsSync(fails) ? Number(readFileSync(fails, "utf8")) : 0;
  if (left > 0) {
    writeFileSync(fails, String(left - 1));
    process.exit(1);
  }
  createServer((req, res) => {
    res.writeHead(req.url === "/api/health" ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok", pid: process.pid }));
  }).listen(Number(given("--port")), "127.0.0.1");
}
