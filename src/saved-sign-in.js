import { spawn } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { dataFolder } from "./store.js";

// Windows encrypts the text with a key that belongs to the user's Windows account. The text goes
// through stdin and stdout, so it never shows up in the list of running programs.
const convert = (method) => `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${method}($bytes, $null, 'CurrentUser'))`;

function run(method, input) {
  const script = Buffer.from(convert(method), "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", script], {
      windowsHide: true,
      timeout: 15_000,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let output = "";
    child.stdout.on("data", (part) => (output += part));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 && output.trim() ? resolve(output.trim()) : reject(new Error(`${method} failed`))));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/** Encrypts text for the current Windows user. */
export const windowsCipher = {
  encrypt: (text) => run("Protect", Buffer.from(text, "utf8").toString("base64")),
  decrypt: async (text) => Buffer.from(await run("Unprotect", text), "base64").toString("utf8"),
};

const SAVE_EVERY_MS = 10 * 60_000;

/**
 * Keeps the cookies of one site in an encrypted file, so that quitting the app doesn't end the
 * sign-in. It never makes a session last longer than the site allows. Any problem with the
 * file only means that the student signs in again.
 */
export class SavedSignIn {
  #file;
  #folder;
  #cipher;
  #now;
  #savedAt = -Infinity;
  #queue = Promise.resolve();

  constructor(host, { folder = dataFolder(), cipher = windowsCipher, now = Date.now } = {}) {
    this.host = host;
    this.#folder = folder;
    this.#file = join(folder, "canvas-sign-in.dat");
    this.#cipher = cipher;
    this.#now = now;
  }

  /** The saved cookies, or null. */
  async load() {
    try {
      const { host, cookies } = JSON.parse(await this.#cipher.decrypt(await readFile(this.#file, "utf8")));
      return host === this.host && cookies.length ? cookies : null;
    } catch {
      return null;
    }
  }

  /** Saves the site's own cookies, and no others. At most every ten minutes, unless it is a new sign-in. */
  save(cookies, { now = false } = {}) {
    const own = cookies.filter(({ domain }) => domain.replace(/^\./, "") === this.host);
    if (!own.length || (!now && this.#now() - this.#savedAt < SAVE_EVERY_MS)) return this.#queue;
    this.#savedAt = this.#now();
    return this.#next(async () => {
      const text = await this.#cipher.encrypt(JSON.stringify({ host: this.host, cookies: own }));
      await mkdir(this.#folder, { recursive: true, mode: 0o700 });
      await writeFile(`${this.#file}.new`, text, { mode: 0o600 });
      await rename(`${this.#file}.new`, this.#file);
    });
  }

  clear() {
    this.#savedAt = -Infinity;
    return this.#next(() => rm(this.#file, { force: true }));
  }

  #next(work) {
    this.#queue = this.#queue.then(work).catch(() => {});
    return this.#queue;
  }
}
