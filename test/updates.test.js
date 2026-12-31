import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { UntError } from "../src/errors.js";
import { createServer } from "../src/server.js";
import { isNewer, Updates } from "../src/updates.js";

const DAY = 24 * 60 * 60_000;
const answer = async () => ({ content: [{ type: "text", text: "answer" }] });
const settled = () => sleep(30);
const updates = (options) => new Updates("0.4.0", { quiet: 1, ...options });

test("only a later release counts as newer", () => {
  for (const [version, current] of [["0.4.1", "0.4.0"], ["0.10.0", "0.9.9"], ["1.0.0", "0.9.9"], ["v0.5.0", "0.4.0"]]) {
    assert.equal(isNewer(version, current), true, `${version} after ${current}`);
  }
  for (const [version, current] of [["0.4.0", "0.4.0"], ["0.4.0", "0.5.0"], ["0.9.9", "0.10.0"], ["0.5.0-beta.1", "0.4.0"], ["", "0.4.0"], [undefined, "0.4.0"]]) {
    assert.equal(isNewer(version, current), false, `${version} after ${current}`);
  }
});

test("it only looks once every call is answered, and a later one brings the notice once", async () => {
  let finish;
  let arrive;
  let checks = 0;
  const latest = () => {
    checks += 1;
    return new Promise((resolve) => (arrive = resolve));
  };
  const both = updates({ latest });
  const tool = both.wrap(answer);
  const long = both.wrap(() => new Promise((resolve) => (finish = resolve)))();
  assert.equal((await tool()).content.length, 1);
  await settled();
  assert.equal(checks, 0, "another call was still busy");
  finish(await answer());
  assert.equal((await long).content.length, 1);
  await settled();
  assert.equal(checks, 1);
  assert.equal((await tool()).content.length, 1);
  arrive("0.5.0");
  await settled();
  const { content } = await tool();
  assert.equal(content[0].text, "answer");
  assert.match(content[1].text, /0\.5\.0 is out, and this is 0\.4\.0/);
  assert.equal((await tool()).content.length, 1);
  assert.equal(checks, 1);
});

test("it looks again after a day", async () => {
  let now = 0;
  let checks = 0;
  const latest = async () => {
    checks += 1;
    return "0.5.0";
  };
  const tool = updates({ latest, now: () => now }).wrap(answer);
  const notices = [];
  for (now of [0, 1, DAY - 1, DAY, DAY + 1, DAY + 2]) {
    notices.push((await tool()).content.length - 1);
    await settled();
  }
  assert.deepEqual(notices, [0, 1, 0, 0, 1, 0]);
  assert.equal(checks, 2);
});

test("a failed check stays silent, and so does the latest version", async () => {
  for (const latest of [async () => "0.4.0", async () => undefined, () => Promise.reject(new Error("offline"))]) {
    const tool = updates({ latest }).wrap(answer);
    await tool();
    await settled();
    assert.equal((await tool()).content.length, 1);
  }
});

test("the notice says how to update this kind of install", async () => {
  const notice = async (options) => {
    const tool = updates({ ...options, latest: async () => "0.5.0" }).wrap(answer);
    await tool();
    await settled();
    return (await tool()).content[1].text;
  };
  assert.match(await notice({ extension: true }), /latest\/download\/unt-student-mcp\.mcpb and double-click/);
  assert.match(await notice({ extension: true, tool: true }), /call the update tool/);
  assert.match(await notice(), /npm install --global git\+https/);
});

test("the server adds it to any tool's answer, but not to an error", async (t) => {
  let fail = true;
  const session = {
    read: async () => {
      if (fail) throw new UntError("site is down");
      return [];
    },
  };
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([createServer(session, { updates: updates({ latest: async () => "0.5.0" }) }).connect(theirs), client.connect(ours)]);
  t.after(() => client.close());
  const call = () => client.callTool({ name: "get_meal_plan", arguments: {} });
  assert.equal((await call()).content.length, 1);
  await settled();
  assert.equal((await call()).content.length, 1);
  fail = false;
  assert.match((await call()).content.at(-1).text, /0\.5\.0 is out/);
});
