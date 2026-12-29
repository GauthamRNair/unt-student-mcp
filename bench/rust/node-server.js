// The real server with its real Canvas code, already signed in to the stand-in site of compare.js.
import http from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { request } from "playwright-core";
import { createServer } from "../../src/server.js";

const [port, client] = process.argv.slice(2);
const home = `http://127.0.0.1:${port}`;
const local = (address) => home + new URL(address).pathname + new URL(address).search;

// Requests with Node's own HTTP client, to see what Playwright's costs.
const agent = new http.Agent({ keepAlive: true });
const plain = {
  get: (address, { headers }) =>
    new Promise((resolve, reject) => {
      const sent = http.get(local(address), { agent, headers: { ...headers, cookie: "canvas=1" } }, (answer) => {
        const parts = [];
        answer.on("data", (part) => parts.push(part));
        answer.on("error", reject);
        answer.on("end", () =>
          resolve({
            status: () => answer.statusCode,
            headers: () => answer.headers,
            text: async () => Buffer.concat(parts).toString("utf8"),
            dispose: async () => {},
          })
        );
      });
      sent.on("error", reject);
    }),
  storageState: async () => null,
};

async function playwright() {
  const context = await request.newContext({ extraHTTPHeaders: { cookie: "canvas=1" } });
  return { get: (address, options) => context.get(local(address), options), storageState: () => context.storageState() };
}

const connection = client === "node" ? Promise.resolve(plain) : playwright();
const plans = new Map();
const session = {
  read: async (source) => {
    const ready = await connection;
    const value = await source.readDirectly(ready, { plans });
    await ready.storageState();
    return value;
  },
  signOut: async () => {},
};
await createServer(session).connect(new StdioServerTransport());
