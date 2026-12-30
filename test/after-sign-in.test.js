import assert from "node:assert/strict";
import { test } from "node:test";
import { accountsOnMenu } from "../src/meal-plan-csv.js";
import { mealPlanHistory } from "../src/meal-plan-history.js";
import { mealPlan } from "../src/meal-plan.js";
import { classSchedule } from "../src/schedule.js";
import { signInByHand } from "./helpers/fake-unt.js";
import { setup } from "./helpers/setup.js";

const period = (month) => ({ start: `2030-0${month}-01`, end: "2030-03-31" });
const requests = (unt, path) => unt.direct.filter((address) => address.startsWith(path)).length;

test("schedule: signing in starts at the login page and doesn't wait for the home page", async (t) => {
  const { session, unt, windows } = setup(t);
  // Until it has loaded, the home page doesn't say who is signed in.
  unt.site.home = "Loading";
  assert.equal((await session.read(classSchedule)).classes.length, 2);
  assert.equal(windows.length, 1);
  const pages = unt.visited.map((path) => path.split("/").pop());
  assert.deepEqual(pages.slice(0, 2), ["", ""], "the login page comes first, and then the login itself");
  assert.equal(pages.filter((name) => name === "SSR_STUDENT_FL.SSR_START_PAGE_FL.GBL").length, 1);
});

test("meal plan: a read right after signing in shares the slow first request", async (t) => {
  const { session, unt } = setup(t);
  const accounts = await session.read(mealPlan);
  unt.site.slow = 300;
  const [first, second] = await Promise.all([session.read(mealPlan), session.read(mealPlan)]);
  assert.deepEqual([first, second], [accounts, accounts]);
  await unt.followed();
});

test("meal plan: the statement menu is read once for every period", async (t) => {
  const { session, unt } = setup(t);
  await session.read(mealPlan);
  for (const month of [1, 2, 3]) {
    const { accounts } = await session.read(mealPlanHistory(period(month)));
    assert.equal(accounts.length, 2);
  }
  assert.equal(requests(unt, "/statementnew.php"), 1);
});

test("meal plan: failing requests after the sign-in change nothing", async (t) => {
  const { unt } = setup(t);
  let windows = 0;
  let failing = true;
  const { session } = setup(t, {
    connect: async (state) => {
      const http = await unt.connect(state);
      return { ...http, get: (...request) => (failing ? Promise.reject(new Error("dropped")) : http.get(...request)) };
    },
    prepare: async (context, { headless }) => {
      await unt.prepare(context);
      if (headless) return;
      context.on("page", (page) => {
        windows += 1;
        signInByHand(page).catch(() => {});
      });
    },
  });
  const accounts = await session.read(mealPlan);
  failing = false;
  assert.deepEqual(await session.read(mealPlan), accounts);
  assert.equal((await session.read(mealPlanHistory(period(1)))).accounts.length, 2);
  assert.equal(windows, 1);
});

test("the statement menu is asked for again after a failure or a new sign-in", async () => {
  const front = (key) => `https://mealplans.unt.edu/index.php?skey=${key}&cid=338`;
  const memory = new Map();
  let asked = 0;
  const answers = (html) => async () => (asked++, html);
  const fails = async () => {
    asked++;
    throw new Error("dropped");
  };
  assert.deepEqual(await accountsOnMenu(memory, front("a"), fails), []);
  const menu = answers('<a href="statementdetail.php?acct=4">Flex</a>');
  assert.deepEqual(await Promise.all([1, 2].map(() => accountsOnMenu(memory, front("a"), menu))), [["4"], ["4"]]);
  assert.equal(asked, 2);
  assert.deepEqual(await accountsOnMenu(memory, front("b"), answers('<a href="?acct=7">Swipes</a>')), ["7"]);
  assert.equal(asked, 3);
});
