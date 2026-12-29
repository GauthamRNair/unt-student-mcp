#!/usr/bin/env node
import { setTimeout as sleep } from "node:timers/promises";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { launchBrowser } from "./browser.js";
import { createServer, version } from "./server.js";
import { Session } from "./session.js";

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
  const browser = await launchBrowser({ headless: true });
  await browser.newPage(); // Chrome on Windows can hang on close if it never had a page.
  console.log(`Ready. Using ${browser.browserType().name()} ${browser.version()}.`);
  await browser.close();
} else if (flag) {
  console.error(`Unknown option: ${flag}\n\n${HELP}`);
  process.exitCode = 1;
} else {
  const session = new Session();
  const stop = async () => {
    // Chrome occasionally hangs while closing. Exiting ends it either way.
    await Promise.race([session.signOut(), sleep(3000)]);
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.stdin.once("end", stop);
  const canvas = process.env.UNT_CANVAS !== "false";
  await createServer(session, { canvas }).connect(new StdioServerTransport());
}
