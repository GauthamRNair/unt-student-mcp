import assert from "node:assert/strict";
import { test } from "node:test";
import { launchBrowser } from "../src/browser.js";
import { canvas, listCourses } from "../src/canvas.js";
import { mealPlan } from "../src/meal-plan.js";
import { whyUnreachable } from "../src/open.js";
import { classSchedule, findListAddress } from "../src/schedule.js";
import { statement } from "./helpers/fake-unt.js";
import { setup } from "./helpers/setup.js";

test("meal plan: signs in once, then reuses the session", async (t) => {
  const { session, windows } = setup(t, { launch: () => launchBrowser({ headless: true }) });
  const accounts = await session.read(mealPlan);
  assert.deepEqual(accounts, [
    {
      name: "Flex",
      balance: 1234.5,
      transactions: [
        { when: "2030-01-12T12:01", description: "Example Cafe & Grill", amount: -8.25 },
        { when: "2030-01-11T09:30", description: "Example Market", amount: -3 },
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
    start: "2030-01-14",
    end: "2030-05-10",
  });
  assert.deepEqual(notices, [{ class_number: "1002", text: "Class removed: EXAM 1000 was removed." }]);
  const opened = new Set(unt.visited.map((path) => path.split("/").pop()));
  assert.deepEqual([...opened].sort(), ["", "SSR_STUDENT_FL.SSR_MD_SP_FL.GBL", "SSR_STUDENT_FL.SSR_START_PAGE_FL.GBL", "home"]);
});

test("schedule: a term without classes is an empty list", async (t) => {
  const { session } = setup(t, { site: { schedule: '<span id="TERM_VAL_TBL_DESCR">2030 Fall</span>' } });
  assert.deepEqual((await session.read(classSchedule)).classes, []);
});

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

test("changed pages are errors, not empty results or zero balances", async (t) => {
  const { session, unt } = setup(t, { readTimeout: 2500 });
  await session.read(mealPlan);
  unt.site.mealPlan = "<h1>Our new site</h1>";
  await assert.rejects(session.read(mealPlan), /expected information wasn't there/);
  unt.site.mealPlan = '<h3 class="table-heading">Flex</h3><table><tbody><tr><td>$5.00</td></tr></tbody></table>';
  await assert.rejects(session.read(mealPlan), /no balance could be found/);
  await session.read(classSchedule);
  unt.site.schedule = '<span id="TERM_VAL_TBL_DESCR">2030 Spring</span><a id="DERIVED_SSR_FL_SSR_SCRTAB_DTLS$0">EXAM 1000 X</a>';
  await assert.rejects(session.read(classSchedule), /sections could not be read/);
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

test("schedule: a page that asks for a term is explained", async (t) => {
  const { session } = setup(t, { site: { schedule: "Select a term" } });
  await assert.rejects(session.read(classSchedule), /choose a term/);
});

test("a site that is too slow is named, without a cancelled-page error", async (t) => {
  const { session, windows } = setup(t, { site: { slow: 1200 }, loadTimeout: 1000 });
  await assert.rejects(session.read(canvas(listCourses)), /Could not reach Canvas/);
  assert.equal(windows.length, 1);
});

test("schedule: a list that is still filling in is not taken as complete", async (t) => {
  const { session, unt } = setup(t);
  const row = (n) => `<a id="DERIVED_SSR_FL_SSR_SCRTAB_DTLS$${n}">EXAM ${n}000 Example</a>
    <table><tr id="STDNT_ENRL_SSVW$${n}_row_${n}"><td>Section 001 - Class Nbr 100${n}</td></tr></table>`;
  // Classes appear one at a time, 300 ms apart.
  const filling = (count) => `<span id="TERM_VAL_TBL_DESCR">2030 Spring</span><div id="list"></div><script>
    const rows = ${JSON.stringify(Array.from({ length: count }, (_, n) => row(n)))};
    const add = () => { if (rows.length) { list.insertAdjacentHTML("beforeend", rows.shift()); setTimeout(add, 300); } };
    add();</script>`;
  unt.site.schedule = filling(3);
  assert.equal((await session.read(classSchedule)).classes.length, 3);
  assert.equal((await session.read(classSchedule)).classes.length, 3);
  unt.site.schedule = filling(2);
  assert.equal((await session.read(classSchedule)).classes.length, 2);
});

test("meal plan: read without a browser once that gives the same as the browser", async (t) => {
  const { session, unt, windows } = setup(t);
  const plan = (balance) =>
    `<h3 class="table-heading">Flex</h3><table><tr><td class="jsa_desc">Current Balance</td><td class="jsa_amount">$${balance}</td></tr></table>`;
  const balance = async () => (await session.read(mealPlan))[0].balance;
  unt.site.mealPlan = plan(10);
  assert.equal(await balance(), 10);
  // The first answer without a browser differs from the last one, so the browser checks it.
  unt.site.mealPlan = plan(9);
  let pages = unt.visited.length;
  assert.equal(await balance(), 9);
  assert.equal(unt.visited.length - pages, 2);
  assert.equal(await balance(), 9);
  // It has matched now, so later changes don't need a browser.
  unt.site.mealPlan = plan(8);
  pages = unt.visited.length;
  assert.equal(await balance(), 8);
  assert.equal(unt.visited.length - pages, 1);
  assert.equal(windows.length, 1);
});

test("meal plan: a page that needs its scripts is always read in the browser", async (t) => {
  const { session, unt } = setup(t);
  unt.site.mealPlan = `<h3 class="table-heading">Flex</h3><table><tr><td class="jsa_desc">Current Balance</td><td class="jsa_amount" id="a">$0.00</td></tr></table>
    <script>document.getElementById("a").textContent = "$7.00"</script>`;
  for (let i = 0; i < 3; i++) assert.equal((await session.read(mealPlan))[0].balance, 7);
});

test("meal plan: a session that has ended leads to a new sign-in", async (t) => {
  const { session, unt, windows } = setup(t);
  const accounts = await session.read(mealPlan);
  await session.read(mealPlan);
  unt.site.expired = true;
  assert.deepEqual(await session.read(mealPlan), accounts);
  assert.equal(windows.length, 2);
});

test("schedule: later reads need no browser, and still see changes", async (t) => {
  const { session, unt, windows } = setup(t);
  const first = await session.read(classSchedule);
  const pages = () => unt.visited.length;
  let before = pages();
  assert.deepEqual(await session.read(classSchedule), first);
  assert.equal(pages() - before, 1);
  unt.site.schedule = `<span id="TERM_VAL_TBL_DESCR">2030 Spring</span><a id="DERIVED_SSR_FL_SSR_SCRTAB_DTLS$0">EXAM 3000 Swapped</a>
    <table><tr id="STDNT_ENRL_SSV1$0_row_0"><td>Enrolled</td><td>3.00</td><td>Graded</td><td></td></tr></table>
    <table><tr id="STDNT_ENRL_SSVW$0_row_0"><td>Section 001 - Class Nbr 1009</td></tr></table>`;
  before = pages();
  assert.deepEqual((await session.read(classSchedule)).classes.map((c) => c.course), ["EXAM 3000"]);
  assert.equal(pages() - before, 1);
  // An empty list could still be filling in, so the browser looks at it for longer.
  unt.site.schedule = '<span id="TERM_VAL_TBL_DESCR">2030 Fall</span>';
  assert.deepEqual((await session.read(classSchedule)).classes, []);
  unt.site.schedule = undefined;
  unt.site.expired = true;
  assert.deepEqual(await session.read(classSchedule), first);
  assert.equal(windows.length, 2);
});

test("schedule: the address of the class list is taken from the page, and only on myUNT", () => {
  const form = (action) => findListAddress(`<form action="https://my.unt.edu/search"></form><form action="${action}"></form>`);
  const path = "EMPLOYEE/SA/c/SSR_STUDENT_FL.SSR_COMPONENT_FL.GBL";
  assert.equal(
    form(`https://my.unt.edu/psc/ps_14/${path}?Page=A&amp;pslnkid=B&amp;ICAJAX=1&amp;ICMDTarget=start`),
    `https://my.unt.edu/psc/ps/${path}?Page=A&pslnkid=B&ICAJAX=1&ICMDTarget=start`
  );
  assert.equal(form(`https://example.com/psc/ps/${path}?Page=A`), null);
  assert.equal(form("https://my.unt.edu/other"), null);
});

test("meal plan: with one account, later reads use the statement's CSV", async (t) => {
  const { session, unt, windows } = setup(t);
  const days = [9, 8, 7, 6, 5];
  let purchases = days.map((day) => [day, -1]);
  const rows = () => {
    let balance = 100;
    return purchases.toReversed().map(([day, amount]) => [`Jan ${day}, 2030 12:00PM`, `Example ${day}`, amount.toFixed(2), (balance += amount).toFixed(2)]).toReversed();
  };
  const row = (when, what, amount) => `<tr><td class="jsa_month">${when}</td><td class="jsa_desc">${what}</td><td class="jsa_amount">${amount}</td></tr>`;
  const showFront = () => {
    const latest = rows().slice(0, 5);
    unt.site.mealPlan = `<h3 class="table-heading">Flex</h3><table>${row("", "Current Balance", `$${latest[0][3]}`)}
      ${latest.map(([when, what, amount]) => row(when.replace(/Jan (\d+), (\d+)/, "1/$1/$2"), what, amount)).join("")}</table>`;
  };
  unt.site.statement = (dates) => statement({ ...dates, closing: "0", rows: rows() });
  showFront();
  const first = await session.read(mealPlan);
  assert.equal(first[0].balance, 95);
  const direct = () => unt.direct.length;
  let before = direct();
  assert.deepEqual(await session.read(mealPlan), first);
  assert.deepEqual(unt.direct.slice(before).map((path) => /format=csv/.test(path)), [true]);

  purchases = [[10, -7.5], ...purchases];
  showFront();
  const [account] = await session.read(mealPlan);
  assert.equal(account.balance, 87.5);
  assert.deepEqual(account.transactions[0], { when: "2030-01-10T12:00", description: "Example 10", amount: -7.5 });
  assert.equal(account.transactions.length, 5);

  // When the two disagree, the page decides.
  unt.site.statement = (dates) => statement({ ...dates, closing: "0", rows: rows().slice(3) });
  assert.equal((await session.read(mealPlan))[0].balance, 87.5);
  unt.site.expired = true;
  assert.equal((await session.read(mealPlan))[0].balance, 87.5);
  assert.equal(windows.length, 2);
});
