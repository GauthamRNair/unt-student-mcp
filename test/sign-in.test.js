import assert from "node:assert/strict";
import { test } from "node:test";
import { canvas, listCourses } from "../src/canvas.js";
import { mealPlan } from "../src/meal-plan.js";
import { classSchedule } from "../src/schedule.js";
import { json, signInByHand } from "./helpers/fake-unt.js";
import { setup } from "./helpers/setup.js";

test("slow sign-in: the call returns early and a later call gets the data", async (t) => {
  let finish;
  const { session, windows } = setup(t, {
    replyWithin: 10_000,
    onWindow: (page) => new Promise((resolve) => (finish = () => resolve(signInByHand(page)))),
  });
  await assert.rejects(session.read(mealPlan), /window is open.*UNT Meal Plans/);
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

for (const source of [mealPlan, canvas(listCourses)]) {
  test(`${source.name}: being asked again after signing in is reported as a loop`, async (t) => {
    const { session, windows } = setup(t, { site: { loop: true } });
    await assert.rejects(session.read(source), /asked for the sign-in again.*If the user is on a VPN/);
    assert.equal(windows.length, 1);
  });
}

test("canvas: taking time over the email step is not a loop", async (t) => {
  const { session, unt, windows } = setup(t, {
    onWindow: async (page) => {
      await page.locator("#userid").waitFor();
      await page.waitForTimeout(2000);
      await signInByHand(page);
    },
  });
  assert.equal((await session.read(canvas(listCourses))).result.length, 3);
  assert.equal(windows.length, 1);
  assert.ok(unt.visited.includes("unt.instructure.com/SAML2/Login"));
});

test("canvas: a wrong password can be corrected in the same window", async (t) => {
  const { session, windows } = setup(t, {
    onWindow: async (page) => {
      await signInByHand(page, "wrong");
      await page.getByText("Wrong password").waitFor();
      await signInByHand(page);
    },
  });
  assert.equal((await session.read(canvas(listCourses))).result.length, 3);
  assert.equal(windows.length, 1);
});

test("signing out forgets the session", async (t) => {
  const { session, windows } = setup(t);
  await session.read(mealPlan);
  await session.signOut();
  await session.read(mealPlan);
  assert.equal(windows.length, 2);
});

test("a wrong password can be corrected in the same window", async (t) => {
  const { session, windows } = setup(t, {
    onWindow: async (page) => {
      await signInByHand(page, "wrong");
      await page.getByText("Wrong password").waitFor();
      await signInByHand(page);
    },
  });
  assert.equal((await session.read(mealPlan)).length, 2);
  assert.equal(windows.length, 1);
});

test("an unfinished sign-in ends, and the next call can start over", async (t) => {
  let signsIn = false;
  const { session, windows } = setup(t, {
    signInTimeout: 6000,
    onWindow: async (page) => signsIn && signInByHand(page),
  });
  await assert.rejects(session.read(mealPlan), /not finished in time/);
  signsIn = true;
  assert.equal((await session.read(mealPlan)).length, 2);
  assert.equal(windows.length, 2);
});

test("a loop found after the reply is reported by the next call, without another window", async (t) => {
  let finish;
  const { session, windows } = setup(t, {
    site: { loop: true },
    replyWithin: 10_000,
    onWindow: (page) => new Promise((resolve) => (finish = () => resolve(signInByHand(page)))),
  });
  await assert.rejects(session.read(mealPlan), /window is open/);
  finish();
  await assert.rejects(session.read(mealPlan), /asked for the sign-in again/);
  assert.equal(windows.length, 1);
});

test("an expired session asks for a new sign-in", async (t) => {
  const { session, unt, windows } = setup(t);
  await session.read(mealPlan);
  unt.site.expired = true;
  assert.equal((await session.read(mealPlan)).length, 2);
  assert.equal(windows.length, 2);
});

test("meal plan: repeat reads don't go back through the login page", async (t) => {
  const { session, unt, windows } = setup(t);
  const accounts = await session.read(mealPlan);
  unt.visited.length = 0;
  assert.deepEqual(await session.read(mealPlan), accounts);
  assert.deepEqual(unt.visited, ["mealplans.unt.edu/index.php"]);
  assert.equal(windows.length, 1);
});

test("canvas: a session that ends during a request asks for a new sign-in", async (t) => {
  const { session, unt, windows } = setup(t);
  unt.site.canvas = {
    "/api/v1/courses/11": () => {
      if (windows.length > 1) return json({ id: 11, name: "Past Examples" });
      if (unt.site.ready) unt.site.expired = true;
      return unt.site.expired ? json({ status: "unauthenticated" }, { status: 401 }) : json({ id: 11, name: "Past Examples" });
    },
  };
  await session.read(canvas(listCourses));
  unt.site.ready = true;
  const { result } = await session.read(canvas(listCourses));
  assert.equal(result[1].name, "Past Examples");
  assert.equal(windows.length, 2);
});

test("two Canvas requests while signed out share one sign-in", async (t) => {
  const { session, windows } = setup(t);
  const results = await Promise.all([session.read(canvas(listCourses)), session.read(canvas(listCourses))]);
  assert.deepEqual(results.map(({ result }) => result.length), [3, 3]);
  assert.equal(windows.length, 1);
});

test("a frozen page is given up on and doesn't block later calls", async (t) => {
  const { session } = setup(t, { readTimeout: 1000, grace: 1000 });
  await session.read(mealPlan);
  const frozen = {
    ...mealPlan,
    reopen: false,
    createReader: () => (page) => page.evaluate(() => new Promise(() => {})),
    url: "https://unt.instructure.com/",
  };
  await assert.rejects(session.read(frozen), /too long to respond/);
  await assert.rejects(session.read({ ...frozen, createReader: () => async () => null }), /expected information/);
});

test("the first read opens a window without trying a hidden browser first", async (t) => {
  const { session, unt, windows } = setup(t);
  await session.read(mealPlan);
  assert.equal(windows.length, 1);
  assert.equal(unt.visited.filter((path) => path === "mealplans.unt.edu/login.php").length, 2);
});

test("canvas: a hidden read stuck on a slow login page opens a window", async (t) => {
  const { session, unt, windows } = setup(t, { readTimeout: 3000 });
  await session.read(canvas(listCourses));
  unt.site.expired = true;
  unt.site.slowLogin = 6000;
  assert.equal((await session.read(canvas(listCourses))).result.length, 3);
  assert.equal(windows.length, 2);
});
