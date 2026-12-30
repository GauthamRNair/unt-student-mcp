#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { launchBrowser } from "./browser.js";
import { createServer, version } from "./server.js";
import { SavedSignIn } from "./saved-sign-in.js";
import { Session } from "./session.js";
import { stopWithClient } from "./shutdown.js";

const HELP = `unt-student-mcp ${version}

An MCP server, normally started by an MCP client over stdio.

  --check     confirm that a supported browser is installed
  --version   print the version
  --help      show this message

Environment variables:
  UNT_CANVAS=false   leave out the Canvas tools
  UNT_BROWSER=PATH   use this Chrome, Edge or Chromium`;

const [flag] = process.argv.slice(2);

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
} else if (flag) {
  console.error(`Unknown option: ${flag}\n\n${HELP}`);
  process.exitCode = 1;
} else {
  // Only Windows has a way to encrypt the file that needs no extra software.
  const keep = process.env.UNT_KEEP_CANVAS_SIGN_IN === "true" && process.platform === "win32";
  const session = new Session({ saved: keep ? new SavedSignIn("unt.instructure.com") : null });
  stopWithClient(session);
  const canvas = process.env.UNT_CANVAS !== "false";
  await createServer(session, { canvas }).connect(new StdioServerTransport());
}
