import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";
import { openUpdate } from "../src/update.js";

async function connect(t, options) {
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([createServer({}, options).connect(theirs), client.connect(ours)]);
  t.after(() => client.close());
  return client;
}

async function folderFor(t) {
  const folder = await mkdtemp(join(tmpdir(), "unt-update-"));
  t.after(() => rm(folder, { recursive: true }));
  return folder;
}

test("the update tool downloads the new version and opens it", async (t) => {
  const folder = await folderFor(t);
  const opened = [];
  const client = await connect(t, {
    openUpdate: () => openUpdate({ folder, get: async () => Buffer.from("new version"), open: async (file) => opened.push(file) }),
  });
  const { content, isError } = await client.callTool({ name: "update", arguments: {} });
  assert.ok(!isError);
  assert.match(content[0].text, /selects Install/);
  assert.deepEqual(opened, [join(folder, "unt-student-mcp.mcpb")]);
  assert.equal(await readFile(opened[0], "utf8"), "new version");
});

test("if the download or the window fails, the answer says what to do instead", async (t) => {
  const folder = await folderFor(t);
  const fail = () => Promise.reject(new Error("no"));
  let opened = false;
  await assert.rejects(openUpdate({ folder, get: fail, open: async () => (opened = true) }), /couldn't be downloaded.*releases\/latest\/download/);
  assert.equal(opened, false);
  await assert.rejects(openUpdate({ folder, get: async () => "new", open: fail }), /drag .*unt-student-mcp\.mcpb onto the Extensions page/);
});

test("without a way to open it, there is no update tool", async (t) => {
  const { tools } = await (await connect(t)).listTools();
  assert.ok(!tools.some(({ name }) => name === "update"));
});
