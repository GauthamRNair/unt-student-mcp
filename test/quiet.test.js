import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import { powershell } from "../src/powershell.js";
import { SavedLogin, windowsVault } from "../src/saved-login.js";
import { Store } from "../src/store.js";
import { watchWindows } from "./helpers/watch-windows.js";

const TARGET = "unt-student-mcp-quiet-test";
const skip = process.platform !== "win32";

// Like an app without a console, such as Claude Desktop. Anything the server starts carelessly
// would get a console window of its own.
function startLikeAnApp(file, args) {
  const child = spawn(process.execPath, [file, ...args], { detached: true, stdio: ["pipe", "pipe", "ignore"] });
  const buffer = new ReadBuffer();
  const transport = {
    start: async () => {
      child.on("close", () => transport.onclose?.());
      child.stdout.on("data", (part) => {
        buffer.append(part);
        for (let message; (message = buffer.readMessage()); ) transport.onmessage?.(message);
      });
    },
    send: async (message) => void child.stdin.write(serializeMessage(message)),
    close: () => new Promise((resolve) => child.once("exit", resolve) && child.stdin.end()),
  };
  return transport;
}

test("the watcher notices a window", { skip }, async () => {
  const watcher = await watchWindows(process.pid);
  // Far off the screen, so that nobody sees it.
  await powershell(`Add-Type -AssemblyName System.Windows.Forms
$look = New-Object System.Windows.Forms.CreateParams
$look.Style = 0x90000000; $look.ExStyle = 0x08000080; $look.X = -9000; $look.Y = -9000; $look.Width = 50; $look.Height = 50
(New-Object System.Windows.Forms.NativeWindow).CreateHandle($look)
Start-Sleep -Milliseconds 300`);
  const seen = await watcher.stop();
  assert.ok(seen.some((line) => line.startsWith("window ")), `it saw ${seen.join(", ") || "nothing"}`);
});

test("with saved logins, nothing shows on the screen from start to finish", { skip }, async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "unt-quiet-"));
  const names = ["", "-canvas"];
  t.after(async () => {
    for (const name of names) await windowsVault(`${TARGET}${name}`).remove();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  for (const name of names) {
    const vault = windowsVault(`${TARGET}${name}`);
    await vault.write("student@example.edu", "made-up");
    // Only the dialog is left out.
    await new SavedLogin({ vault: { ...vault, ask: async () => true }, store: new Store(`login${name}.json`, folder) }).save();
  }

  const watcher = await watchWindows(process.pid);
  const answers = {};
  // The second start reads the encrypted Canvas session.
  for (const start of ["first", "second"]) {
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(startLikeAnApp(fileURLToPath(new URL("helpers/quiet-server.js", import.meta.url)), [folder, TARGET]));
    for (const name of ["get_meal_plan", "get_class_schedule", "list_courses", "sign_out"]) {
      if (name === "sign_out" && start === "first") continue;
      const { isError, content } = await client.callTool({ name, arguments: {} });
      answers[`${start} ${name}`] = isError ? content[0].text : "ok";
    }
    await client.close();
  }
  assert.deepEqual(await watcher.stop(), []);
  assert.deepEqual(new Set(Object.values(answers)), new Set(["ok"]), JSON.stringify(answers));
});
