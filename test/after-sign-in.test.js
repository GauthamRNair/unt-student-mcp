import assert from "node:assert/strict";
import { test } from "node:test";
import { classSchedule } from "../src/schedule.js";
import { setup } from "./helpers/setup.js";

// Keeps the page busy, so that nothing can look into it.
const busy = "<script>const end = Date.now() + 15000; while (Date.now() < end);</script>";

test("schedule: signing in starts at the login page and passes over the busy home page", async (t) => {
  const { session, unt, windows } = setup(t);
  unt.site.home = `Loading ${busy}`;
  const start = Date.now();
  assert.equal((await session.read(classSchedule)).classes.length, 2);
  assert.ok(Date.now() - start < 14_000, "it waited for the home page");
  assert.equal(windows.length, 1);
  const pages = unt.visited.map((path) => path.split("/").pop());
  assert.deepEqual(pages.slice(0, 3), ["", "", "SSR_STUDENT_FL.SSR_START_PAGE_FL.GBL"], "the login page, the login itself, and the classes");
  assert.equal(pages.filter((name) => name === "SSR_STUDENT_FL.SSR_START_PAGE_FL.GBL").length, 1);
});

test("schedule: a class page that keeps leading home ends with an explanation", async (t) => {
  const { session, unt } = setup(t, { signInTimeout: 6000, replyWithin: 20_000 });
  unt.site.classesLeadHome = true;
  await assert.rejects(session.read(classSchedule), /sign-in was not finished in time/);
  assert.ok(unt.visited.filter((path) => path.endsWith("SSR_START_PAGE_FL.GBL")).length <= 6);
});
