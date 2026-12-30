import { spawn } from "node:child_process";

/**
 * Runs a script in Windows PowerShell, which every Windows computer has. Private text goes through
 * stdin and stdout, so it never shows up in the list of running programs, and errors never quote it.
 */
export function powershell(script, { input = "", timeout = 30_000, dialog = false } = {}) {
  const encoded = Buffer.from(`$ErrorActionPreference = 'Stop'\n${script}`, "utf16le").toString("base64");
  // Newer versions of PowerShell pass on their own module folder, which this one can't use.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== "psmodulepath"));
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", ...(dialog ? [] : ["-NonInteractive"]), "-EncodedCommand", encoded], {
      windowsHide: !dialog,
      timeout,
      env,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let output = "";
    child.stdout.on("data", (part) => (output += part));
    child.on("error", () => reject(new Error("PowerShell didn't start.")));
    child.on("close", (code) => (code === 0 ? resolve(output.trim()) : reject(new Error("A PowerShell script failed."))));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
