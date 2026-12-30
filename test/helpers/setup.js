import { after, before } from "node:test";
import { launchBrowser } from "../../src/browser.js";
import { Session } from "../../src/session.js";
import { fakeUnt, signInByHand } from "./fake-unt.js";

// One hidden browser is shared by most tests, because starting Chrome is slow.
let chrome;
before(async () => {
  chrome = await launchBrowser({ headless: true });
});
after(() => chrome.close());

async function sharedBrowser() {
  const contexts = [];
  return {
    newContext: async (options) => {
      const context = await chrome.newContext(options);
      contexts.push(context);
      return context;
    },
    contexts: () => contexts,
    close: () => Promise.all(contexts.map((context) => context.close())),
  };
}

export function opensWindows(session) {
  const read = session.read.bind(session);
  session.read = (source, options) => read(source, { window: true, ...options });
  return session;
}

// Most tests aren't about signing in, so there every read may open a window, as if the student had
// asked for it. With a saved login, or `asks: false`, reads work as they do for the tools.
// `onWindow` plays the student when a window opens.
export function setup(t, { site = {}, onWindow = signInByHand, onStart = () => {}, onHidden = () => {}, asks, ...options } = {}) {
  const unt = fakeUnt(site);
  const windows = [];
  const session = new Session({
    launch: () => {
      onStart();
      return sharedBrowser();
    },
    connect: unt.connect,
    prepare: async (context, { headless }) => {
      await unt.prepare(context);
      if (headless) return void context.on("page", onHidden);
      context.on("page", (page) => {
        windows.push(page);
        onWindow(page).catch(() => {});
      });
    },
    ...options,
  });
  if (asks ?? !(options.login || options.canvasLogin)) opensWindows(session);
  t.after(() => session.signOut());
  return { session, unt, windows };
}
