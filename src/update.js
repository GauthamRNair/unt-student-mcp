import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UntError } from "./errors.js";
import { DOWNLOAD } from "./updates.js";

const DOWNLOAD_MS = 120_000;

async function download() {
  const response = await fetch(DOWNLOAD, { signal: AbortSignal.timeout(DOWNLOAD_MS) });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

// Claude Desktop for Windows doesn't register .mcpb files, so Windows can't open one by itself.
// It does come with this command, which hands a file to the app that is already running.
function openInClaude(file) {
  const command = join(process.env.LOCALAPPDATA ?? "", "Microsoft", "WindowsApps", "claude-desktop.exe");
  return new Promise((resolve, reject) => {
    const child = spawn(command, [file], { detached: true, stdio: "ignore" });
    child.on("error", reject);
    child.on("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

/** Downloads the latest release and opens Claude's own install window, where the user decides. */
export async function openUpdate({ get = download, open = openInClaude, folder = tmpdir() } = {}) {
  const file = join(folder, "unt-student-mcp.mcpb");
  try {
    await writeFile(file, await get());
  } catch {
    throw new UntError(`The new version couldn't be downloaded. The user can get it from ${DOWNLOAD}`);
  }
  try {
    await open(file);
  } catch {
    throw new UntError(`Claude's install window didn't open. The user can drag ${file} onto the Extensions page in Claude's settings.`);
  }
  return "Claude's install window is opening. The user selects Install there. Their settings are kept, and the old version doesn't have to be removed first.";
}
