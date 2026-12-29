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

// `onWindow` plays the student when a sign-in window opens.
export function setup(t, { site = {}, onWindow = signInByHand, onStart = () => {}, ...options } = {}) {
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
      if (headless) return;
      context.on("page", (page) => {
        windows.push(page);
        onWindow(page).catch(() => {});
      });
    },
    ...options,
  });
  t.after(() => session.signOut());
  return { session, unt, windows };
}
