// The server on the fake sites, with everything else as it is for a student who saved their logins:
// the browser, Windows Credential Manager and the encrypted Canvas session.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SavedLogin, windowsVault } from "../../src/saved-login.js";
import { SavedSignIn } from "../../src/saved-sign-in.js";
import { createServer } from "../../src/server.js";
import { Session } from "../../src/session.js";
import { stopWithClient } from "../../src/shutdown.js";
import { Store } from "../../src/store.js";
import { fakeUnt } from "./fake-unt.js";

const [folder, target] = process.argv.slice(2);
const unt = fakeUnt();
const login = (name) => new SavedLogin({ vault: windowsVault(`${target}${name}`), store: new Store(`login${name}.json`, folder) });
const session = new Session({
  prepare: unt.prepare,
  connect: unt.connect,
  saved: new SavedSignIn("unt.instructure.com", { folder }),
  login: login(""),
  canvasLogin: login("-canvas"),
});
stopWithClient(session);
await createServer(session).connect(new StdioServerTransport());
