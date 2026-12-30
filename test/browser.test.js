import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { launchBrowser } from "../src/browser.js";
import { mealPlan } from "../src/meal-plan.js";
import { Session } from "../src/session.js";
import { fakeUnt } from "./helpers/fake-unt.js";
import { setup } from "./helpers/setup.js";

const never = () => new Promise(() => {});

test("a browser that starts but never opens a page is replaced", async (t) => {
  const events = [];
  const { prepare } = fakeUnt({ down: "mealplans.unt.edu" });
  const session = new Session({
    blankPageTimeout: 3000,
    prepare,
    launch: async () => {
      if (events.length) return launchBrowser({ headless: true });
      return {
        newContext: never,
        markStalled: () => events.push("stalled"),
        close: async () => events.push("closed"),
      };
    },
  });
  t.after(() => session.signOut());
  // Reaching the site's own error shows that the second browser works.
  await assert.rejects(session.read(mealPlan), /having problems \(HTTP 503\)/);
  assert.deepEqual(events, ["closed", "stalled"]);
});

test("browsers that never open a page end in a clear message", async (t) => {
  const { session } = setup(t, {
    blankPageTimeout: 100,
    launch: async () => ({ newContext: never, close: async () => {} }),
  });
  await assert.rejects(session.read(mealPlan), /started but didn't respond/);
});

test("Edge is used when Chrome doesn't start, and is tried first after that", async (t) => {
  const custom = process.env.UNT_BROWSER;
  delete process.env.UNT_BROWSER;
  t.after(() => custom && (process.env.UNT_BROWSER = custom));
  const tried = [];
  const fake = {
    isConnected: () => false,
    newBrowserCDPSession: async () => ({
      send: async () => ({ processInfo: [{ type: "browser", id: 0 }] }),
    }),
  };
  t.mock.method(chromium, "launch", async ({ channel }) => {
    tried.push(channel);
    if (channel === "chrome") throw new Error("browserType.launch: Timeout 10000ms exceeded.");
    return fake;
  });
  assert.equal((await launchBrowser({ headless: true })).name, "msedge");
  assert.equal((await launchBrowser({ headless: true })).name, "msedge");
  assert.deepEqual(tried, ["chrome", "msedge", "msedge"]);
});

// Signs in once, then counts the hidden browsers that later reads start.
async function signedIn(t, options) {
  const hidden = [];
  const { session, windows } = setup(t, {
    ...options,
    launch: async ({ headless }) => {
      const browser = await launchBrowser({ headless: true });
      if (headless) {
        const { close } = browser;
        const entry = { browser, closed: false };
        browser.close = () => {
          entry.closed = true;
          return close();
        };
        hidden.push(entry);
      }
      return browser;
    },
  });
  const accounts = await session.read(mealPlan);
  return { session, windows, hidden, accounts };
}

test("repeat reads share one hidden browser, and signing out closes it", async (t) => {
  const { session, windows, hidden, accounts } = await signedIn(t);
  for (let i = 0; i < 3; i++) assert.deepEqual(await session.read(mealPlan), accounts);
  assert.equal(hidden.length, 1);
  // Only the blank page for the next read is left.
  const contexts = () => hidden[0].browser.contexts();
  for (let i = 0; i < 50 && !contexts().length; i++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(contexts().length, 1);
  assert.deepEqual(await contexts()[0].cookies(), []);
  assert.equal(hidden[0].closed, false);
  await session.signOut();
  assert.equal(hidden[0].closed, true);
  assert.equal(windows.length, 1);
});

test("a kept browser that has crashed is replaced without a new sign-in", async (t) => {
  const { session, windows, hidden, accounts } = await signedIn(t);
  await session.read(mealPlan);
  await hidden[0].browser.close();
  assert.deepEqual(await session.read(mealPlan), accounts);
  assert.equal(hidden.length, 2);
  assert.equal(windows.length, 1);
});

test("a kept browser that stops responding is replaced without a new sign-in", async (t) => {
  const { session, windows, hidden, accounts } = await signedIn(t, { blankPageTimeout: 4000 });
  await session.read(mealPlan);
  hidden[0].browser.newContext = never;
  // This read uses the page that was already open, and the next one gets stuck.
  await session.read(mealPlan);
  assert.equal(hidden.length, 1);
  assert.deepEqual(await session.read(mealPlan), accounts);
  assert.equal(hidden.length, 2);
  assert.equal(hidden[0].closed, true);
  assert.equal(windows.length, 1);
});

test("the kept browser closes when it isn't used", async (t) => {
  const { session, hidden, accounts } = await signedIn(t, { idleTimeout: 300 });
  await session.read(mealPlan);
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal(hidden[0].closed, true);
  assert.deepEqual(await session.read(mealPlan), accounts);
  assert.equal(hidden.length, 2);
});
