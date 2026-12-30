// The server as an MCP client would start it, but on the fake sites and with hidden windows.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { launchBrowser } from "../../src/browser.js";
import { createServer } from "../../src/server.js";
import { Session } from "../../src/session.js";
import { stopWithClient } from "../../src/shutdown.js";
import { fakeUnt } from "./fake-unt.js";
import { opensWindows } from "./setup.js";

const unt = fakeUnt();
const session = new Session({
  launch: () => launchBrowser({ headless: true }),
  prepare: unt.prepare,
  connect: unt.connect,
  replyWithin: 8000,
});
stopWithClient(session);
await createServer(opensWindows(session)).connect(new StdioServerTransport());
