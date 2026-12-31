import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { UntError } from "../src/errors.js";
import { createServer } from "../src/server.js";

const root = new URL("../", import.meta.url);
const json = (file) => JSON.parse(readFileSync(new URL(file, root), "utf8"));

async function connect(t, transport) {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(transport);
  t.after(() => client.close());
  return client;
}

async function withSession(t, session, options) {
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  await createServer(session, options).connect(theirs);
  return connect(t, ours);
}

test("starts over stdio and matches the extension manifest", async (t) => {
  const client = await connect(
    t,
    new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("src/index.js", root))], env: { ...process.env, UNT_EXTENSION: "true" } })
  );
  const manifest = json("manifest.json");
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name), manifest.tools.map((tool) => tool.name).filter((name) => name !== "update" || process.platform === "win32"));
  assert.ok(tools.every((tool) => tool.annotations.readOnlyHint || ["sign_in", "sign_out", "correct_whats_due", "update"].includes(tool.name)));
  assert.equal(client.getServerVersion().version, manifest.version);
  assert.equal(manifest.version, json("package.json").version);
});

test("limits transactions", async (t) => {
  const accounts = [{ name: "Flex", balance: 1, transactions: [{ amount: 1 }, { amount: 2 }] }];
  const client = await withSession(t, { read: async () => accounts });
  const { content } = await client.callTool({ name: "get_meal_plan", arguments: { transactions: 1 } });
  assert.deepEqual(JSON.parse(content[0].text)[0].transactions, [{ amount: 1 }]);
});

test("answers have no indentation, and line breaks in the text survive", async (t) => {
  const accounts = [{ name: "Flex\nand more", balance: 1, transactions: [{ amount: 1 }] }];
  const client = await withSession(t, { read: async () => accounts });
  const { content } = await client.callTool({ name: "get_meal_plan" });
  assert.equal(content[0].text, '[{"name":"Flex\\nand more","balance":1,"transactions":[{"amount":1}]}]');
});

test("totals units and flags notices for classes still listed", async (t) => {
  const schedule = {
    term: "2030 Spring",
    classes: [{ units: 3, sections: [{ class_number: "1001" }] }, { units: 1, sections: [] }],
    notices: [{ class_number: "1001", text: "a" }, { class_number: "9", text: "b" }],
  };
  const client = await withSession(t, { read: async () => schedule });
  const { content } = await client.callTool({ name: "get_class_schedule" });
  const result = JSON.parse(content[0].text);
  assert.equal(result.total_units, 4);
  assert.deepEqual(result.notices.map((n) => n.still_on_schedule), [true, false]);
});

test("failures come back as tool errors", async (t) => {
  const client = await withSession(t, {
    read: async () => {
      throw new UntError("site is down");
    },
  });
  const result = await client.callTool({ name: "get_class_schedule" });
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "site is down");
});

test("Canvas tools can be turned off", async (t) => {
  const client = await withSession(t, {}, { canvas: false });
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name), ["get_meal_plan", "get_meal_plan_history", "get_class_schedule", "sign_in", "sign_out"]);
});

test("unknown units leave the total out instead of undercounting", async (t) => {
  const schedule = { term: null, classes: [{ units: 3, sections: [] }, { units: null, sections: [] }], notices: [] };
  const client = await withSession(t, { read: async () => schedule });
  const { content } = await client.callTool({ name: "get_class_schedule" });
  assert.equal(JSON.parse(content[0].text).total_units, null);
});
