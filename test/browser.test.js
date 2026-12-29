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
