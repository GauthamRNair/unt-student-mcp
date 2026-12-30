import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

async function toolsWith(t, setting) {
  const { UNT_CANVAS, ...env } = process.env;
  const client = new Client({ name: "test", version: "1.0.0" });
  t.after(() => client.close());
  const args = [fileURLToPath(new URL("../src/index.js", import.meta.url))];
  await client.connect(new StdioClientTransport({ command: process.execPath, args, env: { ...env, ...setting } }));
  return (await client.listTools()).tools;
}

test("the Canvas tools are there unless they are turned off", async (t) => {
  for (const setting of [{}, { UNT_CANVAS: "" }, { UNT_CANVAS: "true" }]) {
    assert.ok((await toolsWith(t, setting)).some(({ name }) => name === "list_courses"), JSON.stringify(setting));
  }
});

test("turned off, no tool can reach Canvas or even mentions it", async (t) => {
  for (const UNT_CANVAS of ["false", "False", "0", "off", " no "]) {
    const tools = await toolsWith(t, { UNT_CANVAS });
    assert.deepEqual(
      tools.map(({ name }) => name).sort(),
      ["get_class_schedule", "get_meal_plan", "get_meal_plan_history", "sign_in", "sign_out"],
      UNT_CANVAS
    );
    assert.doesNotMatch(JSON.stringify(tools), /canvas/i);
  }
});
