import assert from "node:assert/strict";
import { test } from "node:test";
import { launchBrowser } from "../src/browser.js";
import { mealPlan as anyMealPlan } from "../src/meal-plan.js";
import { Session } from "../src/session.js";
import { fakeUnt } from "./helpers/fake-unt.js";
import { setup } from "./helpers/setup.js";

// These tests are about the browser, so the meal plan is never read without one.
const mealPlan = { ...anyMealPlan, readDirectly: undefined };

const never = () => new Promise(() => {});

test("a browser that starts but never opens a page is replaced", async (t) => {
  const events = [];
  const { prepare } = fakeUnt({ down: "mealplans.unt.edu" });
  const session = new Session({
    // A real browser has to open a page within this, also on a busy computer.
    blankPageTimeout: 10_000,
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
  await assert.rejects(session.signIn(mealPlan), /having problems \(HTTP 503\)/);
  assert.deepEqual(events, ["closed", "stalled"]);
});

test("browsers that never open a page end in a clear message", async (t) => {
  const { session } = setup(t, {
    blankPageTimeout: 100,
    launch: async () => ({ newContext: never, close: async () => {} }),
  });
  await assert.rejects(session.read(mealPlan), /started but didn't respond/);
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
  // On a slow computer, the page for the next read takes a while to open.
  const isReady = () => hidden[0].browser.contexts()[0]?.pages().length;
  for (let i = 0; i < 200 && !isReady(); i++) await new Promise((resolve) => setTimeout(resolve, 100));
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
