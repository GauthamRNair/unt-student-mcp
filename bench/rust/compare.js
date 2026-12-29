// Compares one live Canvas call in the real server and in a small Rust version of it.
// Usage: cargo build --release --manifest-path bench/rust/Cargo.toml && node bench/rust/compare.js
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const self = JSON.stringify({ id: 1, name: "Example Student" });
const assignments = JSON.stringify(
  Array.from({ length: 50 }, (_, id) => ({ id, name: `Example ${id}`, due_at: "2030-02-01T05:59:59Z", points_possible: 10, submission: { score: 9, workflow_state: "graded" } }))
);
let wait = 0;
const site = createServer(async (request, answer) => {
  if (wait) await sleep(wait);
  const body = `while(1);${request.url.startsWith("/api/v1/users/self") ? self : assignments}`;
  answer.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  answer.end(body);
});
await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
site.keepAliveTimeout = 60_000;
const { port } = site.address();

const exe = join(here, "target/release", `unt-rust-comparison${process.platform === "win32" ? ".exe" : ""}`);
const servers = {
  "Node, as it is now": [process.execPath, [join(here, "node-server.js"), port, "playwright"]],
  "Node, with its own HTTP client": [process.execPath, [join(here, "node-server.js"), port, "node"]],
  Rust: [exe, [String(port)]],
};

const quantile = (values, q) => [...values].sort((a, b) => a - b)[Math.ceil(q * values.length) - 1];
const megabytes = (pid) => {
  try {
    if (process.platform === "win32") {
      const row = execFileSync("tasklist", ["/fi", `PID eq ${pid}`, "/fo", "csv", "/nh"], { encoding: "utf8" });
      return Number(/"([\d,.]+) K"/.exec(row)[1].replace(/\D/g, "")) / 1024;
    }
    return Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" })) / 1024;
  } catch {
    return NaN;
  }
};

async function start([command, args]) {
  const begun = performance.now();
  const child = spawn(command, args.map(String), { stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message.result);
    waiting.delete(message.id);
  });
  let id = 0;
  const call = (method, params) =>
    new Promise((resolve) => {
      waiting.set(++id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "compare", version: "1.0.0" } });
  const started = performance.now() - begun;
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  return { child, call, started };
}

const results = Object.fromEntries(Object.keys(servers).map((name) => [name, { started: [], 0: [], 34: [] }]));
const args = { name: "canvas_get", arguments: { path: "/api/v1/courses/10/assignments", fresh: true } };
let expected = null;
for (let round = 0; round < 5; round++) {
  for (const [name, command] of Object.entries(servers)) {
    const { child, call, started } = await start(command);
    const result = results[name];
    result.started.push(started);
    wait = 0;
    for (let i = 0; i < 30; i++) await call("tools/call", args);
    for (const delay of [0, 34]) {
      wait = delay;
      for (let i = 0; i < 40; i++) {
        const begun = performance.now();
        const { content, isError } = await call("tools/call", args);
        result[delay].push(performance.now() - begun);
        expected ??= content[0].text;
        if (isError || content[0].text !== expected) throw new Error(`${name} gave a wrong answer: ${content[0].text.slice(0, 200)}`);
      }
    }
    result.memory = megabytes(child.pid);
    child.kill();
  }
}
site.close();
site.closeAllConnections();

const ms = (values, q = 0.5) => `${quantile(values, q).toFixed(1)} ms`;
const table = [
  "| | Live call, Canvas takes 34 ms | Slow end (90th percentile) | Our own part of a call | Start | Memory |",
  "| --- | ---: | ---: | ---: | ---: | ---: |",
  ...Object.entries(results).map(
    ([name, r]) => `| ${name} | ${ms(r[34])} | ${ms(r[34], 0.9)} | ${ms(r[0])} | ${Math.round(quantile(r.started, 0.5))} ms | ${Math.round(r.memory)} MB |`
  ),
].join("\n");
console.log(table);
mkdirSync("dist", { recursive: true });
writeFileSync("dist/rust-comparison.md", `${table}\n`);
