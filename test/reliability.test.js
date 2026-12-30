import assert from "node:assert/strict";
import { test } from "node:test";
import { mealPlan } from "../src/meal-plan.js";
import { whyUnreachable } from "../src/open.js";
import { classSchedule } from "../src/schedule.js";
import { setup } from "./helpers/setup.js";

test("a site that is down or unreachable is named, and opens no window once signed in", async (t) => {
  const { session, unt, windows } = setup(t);
  const failures = async () => {
    unt.site.down = "mealplans.unt.edu";
    await assert.rejects(session.read(mealPlan), /UNT Meal Plans is having problems \(HTTP 503\)/);
    unt.site.offline = "my.unt.edu";
    await assert.rejects(session.read(classSchedule), /Could not reach myUNT/);
    unt.site.down = unt.site.offline = undefined;
  };
  await failures();
  await session.read(mealPlan);
  await session.read(classSchedule);
  const before = windows.length;
  await failures();
  assert.equal(windows.length, before);
});

test("a connection that drops is tried again", async (t) => {
  const { session, unt, windows } = setup(t, { site: { offline: "mealplans.unt.edu" } });
  setTimeout(() => (unt.site.offline = undefined), 1500);
  assert.equal((await session.read(mealPlan)).length, 2);
  assert.equal(windows.length, 1);
});

test("an error says what failed", async (t) => {
  const { session } = setup(t, { site: { offline: "mealplans.unt.edu" } });
  await assert.rejects(session.read(mealPlan), /Could not reach UNT Meal Plans: it refused the connection \(ERR_CONNECTION_REFUSED\)/);
  assert.equal(whyUnreachable("page.goto: net::ERR_CONNECTION_RESET at https://example.com/?skey=x"), "the connection was dropped (ERR_CONNECTION_RESET)");
  assert.equal(whyUnreachable("page.goto: Timeout 30000ms exceeded."), "it didn't answer in time");
  assert.equal(whyUnreachable("page.goto: net::ERR_ABORTED"), "the page stopped loading (ERR_ABORTED)");
  assert.equal(whyUnreachable("x is not a function"), null);
});

test("meal plan: an account that can only be read in part is marked", async (t) => {
  const { session, unt } = setup(t);
  await session.read(mealPlan);
  unt.site.mealPlan = `<h3 class="table-heading">Flex</h3><table><tbody>
    <tr><td class="jsa_month"></td><td class="jsa_desc">Current Balance</td><td class="jsa_amount">$5.00</td></tr></tbody></table>
    <h3 class="table-heading">Meals</h3><table><tbody>
    <tr><td class="jsa_month"></td><td class="jsa_desc">Current Balance</td><td class="jsa_amount">soon</td></tr></tbody></table>`;
  for (let i = 0; i < 2; i++) {
    const [flex, meals] = await session.read(mealPlan);
    assert.equal(flex.balance, 5);
    assert.equal(flex.problem, undefined);
    assert.equal(meals.balance, null);
    assert.match(meals.problem, /could not be read/);
  }
});

test("schedule: a class that can only be read in part is named, with and without the browser", async (t) => {
  const { session, unt } = setup(t);
  assert.equal((await session.read(classSchedule)).problem, undefined);
  const whole = `<a id="DERIVED_SSR_FL_SSR_SCRTAB_DTLS$0">EXAM 1000 X</a>
    <table><tr id="STDNT_ENRL_SSV1$0_row_0"><td>Enrolled</td><td>3.00</td><td>Graded</td><td></td></tr></table>
    <table><tr id="STDNT_ENRL_SSVW$0_row_0"><td>Section 001 - Class Nbr 1001</td></tr></table>`;
  unt.site.schedule = `<span id="TERM_VAL_TBL_DESCR">2030 Spring</span>${whole}<a id="DERIVED_SSR_FL_SSR_SCRTAB_DTLS$1">EXAM 2000 Y</a>`;
  for (let i = 0; i < 2; i++) assert.match((await session.read(classSchedule)).problem, /details of EXAM 2000 could not be read/);
});
