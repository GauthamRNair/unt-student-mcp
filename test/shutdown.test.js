import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Browser profiles are created in the temp folder, so its path identifies the server's browsers.
function browsersUsing(folder) {
  const [command, args] =
    process.platform === "win32"
      ? ["powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' or Name='msedge.exe'\" | ForEach-Object CommandLine"]]
      : ["ps", ["-axww", "-o", "command"]];
  const lines = execFileSync(command, args, { encoding: "utf8", maxBuffer: 1e8 }).split("\n");
  return lines.filter((line) => line.includes(folder) && /--user-data-dir/.test(line)).length;
}

test("no browser is left running when the client quits during a sign-in", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "unt-shutdown-"));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("helpers/server.js", import.meta.url))],
      env: { ...process.env, TMPDIR: folder, TEMP: folder, TMP: folder },
    })
  );
  t.after(() => client.close());
  // A slow computer may need more than one call to get as far as the sign-in.
  let text = "";
  for (let i = 0; i < 5 && !text.includes("window is open"); i++) {
    const { content } = await client.callTool({ name: "get_meal_plan", arguments: {} });
    text = content[0].text;
  }
  assert.match(text, /window is open/);
  assert.ok(browsersUsing(folder) > 0, "the sign-in browser should be running");

  await client.close();
  for (let i = 0; i < 4 && browsersUsing(folder); i++) await sleep(2000);
  assert.equal(browsersUsing(folder), 0);
});
