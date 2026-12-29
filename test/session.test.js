import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { launchBrowser } from "../src/browser.js";
import { canvas, listCourses } from "../src/canvas.js";
import { mealPlan } from "../src/meal-plan.js";
import { classSchedule } from "../src/schedule.js";
import { Session } from "../src/session.js";
import { fakeUnt, signInByHand } from "./helpers/fake-unt.js";

// One hidden browser is shared by most tests, because starting Chrome is slow.
let chrome;
before(async () => {
  chrome = await launchBrowser({ headless: true });
  await chrome.newPage();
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
function setup(t, { site = {}, onWindow = signInByHand, ...options } = {}) {
  const unt = fakeUnt(site);
  const windows = [];
  const session = new Session({
    launch: sharedBrowser,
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

test("meal plan: signs in once, then reuses the session", async (t) => {
  const { session, windows } = setup(t, { launch: () => launchBrowser({ headless: true }) });
  const accounts = await session.read(mealPlan);
  assert.deepEqual(accounts, [
    {
      name: "Flex",
      balance: 1234.5,
      transactions: [
        { when: "1/12/2030 12:01PM", description: "Example Cafe & Grill", amount: -8.25 },
        { when: "1/11/2030 09:30AM", description: "Example Market", amount: -3 },
      ],
    },
    { name: "Meal Swipes", balance: "Unlimited", transactions: [] },
  ]);
  assert.deepEqual(await session.read(mealPlan), accounts);
  assert.equal(windows.length, 1);
});

test("schedule: reads classes, sections and notices", async (t) => {
  const { session, unt } = setup(t);
  const { term, classes, notices } = await session.read(classSchedule);
  assert.equal(term, "2030 Spring");
  assert.deepEqual(classes.map((c) => [c.course, c.title, c.status, c.units, c.sections.length]), [
    ["EXAM 1000", "INTRO TO EXAMPLES", "Enrolled", 3, 2],
    ["EXAM 2000", "EXAMPLE LAB", "Enrolled", 1, 1],
  ]);
  assert.equal(classes[0].sections[0].days, null);
  assert.deepEqual(classes[0].sections[1], {
    section: "205",
    class_number: "1002",
    days: "Monday Wednesday",
    times: "2:00PM to 3:20PM",
    room: "HALL 101",
    start: "01/14/2030",
    end: "05/10/2030",
  });
  assert.deepEqual(notices, [{ class_number: "1002", text: "Class removed: EXAM 1000 was removed." }]);
  const opened = new Set(unt.visited.map((path) => path.split("/").pop()));
  assert.deepEqual([...opened].sort(), ["", "SSR_STUDENT_FL.SSR_START_PAGE_FL.GBL", "home"]);
});

test("schedule: a term without classes is an empty list", async (t) => {
  const { session } = setup(t, { site: { noClasses: true } });
  assert.deepEqual((await session.read(classSchedule)).classes, []);
});

test("canvas: signs in, follows pages and fills in past courses", async (t) => {
  const { session, windows } = setup(t);
  const { result } = await session.read(canvas(listCourses));
  assert.deepEqual(result.map((course) => course.name), ["Examples", "Past Examples", undefined]);
  await assert.rejects(session.read(canvas((api) => api.get("/api/v1/courses/12"))), /401.*not authorized/);
  assert.equal(windows.length, 1);
});

test("slow sign-in: the call returns early and a later call gets the data", async (t) => {
  let finish;
  const { session, windows } = setup(t, {
    replyWithin: 6000,
    onWindow: (page) => new Promise((resolve) => (finish = () => resolve(signInByHand(page)))),
  });
  await assert.rejects(session.read(mealPlan), /window is open.*meal plan/);
  finish();
  assert.equal((await session.read(mealPlan)).length, 2);
  assert.equal(windows.length, 1);
});

test("two requests at once open one window at a time", async (t) => {
  const { session, windows } = setup(t);
  const [accounts, schedule] = await Promise.all([session.read(mealPlan), session.read(classSchedule)]);
  assert.equal(accounts.length, 2);
  assert.equal(schedule.classes.length, 2);
  assert.equal(windows.length, 2);
});

test("closing the window is reported", async (t) => {
  const { session } = setup(t, {
    onWindow: async (page) => {
      await page.locator("#userid").waitFor();
      await page.close();
    },
  });
  await assert.rejects(session.read(mealPlan), /closed before sign-in finished/);
});

test("a sign-in loop suggests turning off a VPN", async (t) => {
  const { session } = setup(t, { site: { loop: true } });
  await assert.rejects(session.read(mealPlan), /VPN/);
});

test("signing out forgets the session", async (t) => {
  const { session, windows } = setup(t);
  await session.read(mealPlan);
  await session.signOut();
  await session.read(mealPlan);
  assert.equal(windows.length, 2);
});
