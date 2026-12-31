#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { launchBrowser } from "./browser.js";
import { createServer, version } from "./server.js";
import { SavedSignIn } from "./saved-sign-in.js";
import { savedCanvasLogin, SavedLogin } from "./saved-login.js";
import { Session } from "./session.js";
import { stopWithClient } from "./shutdown.js";
import { openUpdate } from "./update.js";
import { Updates } from "./updates.js";

const HELP = `unt-student-mcp ${version}

An MCP server, normally started by an MCP client over stdio.

  --check              confirm that a supported browser is installed
  --save-login         save your UNT login for myUNT and the meal plan site (Windows only)
  --save-canvas-login  save your UNT email and password for Canvas (Windows only)
  --forget-login       delete everything saved by these two
  --version            print the version
  --help               show this message

Environment variables:
  UNT_CANVAS=false         leave out the Canvas tools
  UNT_UPDATE_CHECK=false   don't ask GitHub if there is a new version
  UNT_BROWSER=PATH         use this Chrome, Edge or Chromium`;

const [flag] = process.argv.slice(2);
const LOGIN_FLAGS = ["--save-login", "--save-canvas-login", "--forget-login"];

if (flag === "--help") {
  console.log(HELP);
} else if (flag === "--version") {
  console.log(version);
} else if (flag === "--check") {
  try {
    const browser = await launchBrowser({ headless: true });
    console.log(`Ready. Found browser version ${browser.version()}.`);
    process.exit(0);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
} else if (LOGIN_FLAGS.includes(flag) && process.platform !== "win32") {
  console.error("Saving a login only works on Windows. Everything else works without it: you sign in in the browser.");
  process.exitCode = 1;
} else if (flag === "--save-login" || flag === "--save-canvas-login") {
  const forCanvas = flag === "--save-canvas-login";
  console.log(`Type your ${forCanvas ? "UNT email address" : "EUID"} and password in the Windows window that opens. It can be behind other windows.`);
  try {
    const saved = await (forCanvas ? savedCanvasLogin() : new SavedLogin()).save();
    console.log(saved ? "Saved in Windows Credential Manager. It will be used from the next sign-in on." : `Nothing was saved.${forCanvas ? " Canvas needs the whole email address." : ""}`);
  } catch {
    console.error("The login couldn't be saved.");
    process.exitCode = 1;
  }
} else if (flag === "--forget-login") {
  try {
    await Promise.all([new SavedLogin(), savedCanvasLogin()].map((login) => login.forget()));
    console.log("Deleted the saved login.");
  } catch {
    console.error("The login couldn't be deleted. You can remove unt-student-mcp in Windows Credential Manager yourself.");
    process.exitCode = 1;
  }
} else if (flag) {
  console.error(`Unknown option: ${flag}\n\n${HELP}`);
  process.exitCode = 1;
} else {
  // Only Windows has a way to encrypt the file that needs no extra software.
  const keep = process.env.UNT_KEEP_CANVAS_SIGN_IN === "true" && process.platform === "win32";
  const session = new Session({
    saved: keep ? new SavedSignIn("unt.instructure.com") : null,
    login: process.platform === "win32" ? new SavedLogin() : null,
    canvasLogin: process.platform === "win32" ? savedCanvasLogin() : null,
  });
  stopWithClient(session);
  // Someone who turned a thing off must not get it because of how they wrote it.
  const isOn = (setting) => !/^\s*(false|0|off|no)\s*$/i.test(process.env[setting] ?? "");
  const extension = process.env.UNT_EXTENSION === "true";
  const tool = extension && process.platform === "win32";
  const updates = isOn("UNT_UPDATE_CHECK") ? new Updates(version, { extension, tool }) : null;
  await createServer(session, { canvas: isOn("UNT_CANVAS"), updates, openUpdate: tool ? () => openUpdate() : undefined }).connect(new StdioServerTransport());
}
