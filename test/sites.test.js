import assert from "node:assert/strict";
import { test } from "node:test";
import { launchBrowser } from "../src/browser.js";
import { canvas, listCourses } from "../src/canvas.js";
import { mealPlan } from "../src/meal-plan.js";
import { classSchedule } from "../src/schedule.js";
import { json, signInByHand } from "./helpers/fake-unt.js";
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
  assert.deepEqual([...opened].sort(), ["", "SSR_STUDENT_FL.SSR_START_PAGE_FL.GBL", "home"]);
});

test("schedule: a term without classes is an empty list", async (t) => {
  const { session } = setup(t, { site: { schedule: '<span id="TERM_VAL_TBL_DESCR">2030 Fall</span>' } });
  assert.deepEqual((await session.read(classSchedule)).classes, []);
});

test("canvas: signs in, follows pages and fills in past courses", async (t) => {
  const { session, windows } = setup(t);
  const { result } = await session.read(canvas(listCourses));
  assert.deepEqual(result.map((course) => course.name), ["Examples", "Past Examples", undefined]);
  await assert.rejects(session.read(canvas((api) => api.get("/api/v1/courses/12"))), /doesn't let this account see/);
  assert.equal(windows.length, 1);
});

test("canvas: outages and rate limits are retried, then explained, without a sign-in", async (t) => {
  const { session, unt, windows } = setup(t);
  await session.read(canvas(async () => true));
  const limited = { ...json({}), status: 403, body: "403 Forbidden (Rate Limit Exceeded)" };
  let calls = 0;
  unt.site.canvas = { "/api/v1/flaky": () => (++calls < 2 ? json({}, { status: 502 }) : json({ fine: true })), "/api/v1/busy": limited };
  assert.deepEqual((await session.read(canvas((api) => api.get("/api/v1/flaky")))).result, { fine: true });
  assert.equal(calls, 2);
  await assert.rejects(session.read(canvas((api) => api.get("/api/v1/busy"))), /limiting requests/);
  unt.site.canvas = { "/api/v1/users/self": json({}, { status: 500 }) };
  await assert.rejects(session.read(canvas(listCourses)), /having problems \(HTTP 500\)/);
  await assert.rejects(session.read(canvas((api) => api.get("/api/v1/nothing"))), /having problems/);
  assert.equal(windows.length, 1);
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

test("schedule: a page that asks for a term is explained", async (t) => {
  const { session } = setup(t, { site: { schedule: "Select a term" } });
  await assert.rejects(session.read(classSchedule), /choose a term/);
});

test("a site that is too slow is named, without a cancelled-page error", async (t) => {
  const { session, windows } = setup(t, { site: { slow: 1200 }, loadTimeout: 1000 });
  await assert.rejects(session.read(canvas(listCourses)), /Could not reach Canvas/);
  assert.equal(windows.length, 1);
});

test("canvas: repeat reads need no browser", async (t) => {
  let started = 0;
  const { session, unt, windows } = setup(t, { onStart: () => (started += 1) });
  const { result: first } = await session.read(canvas(listCourses));
  started = 0;
  assert.deepEqual((await session.read(canvas(listCourses))).result, first);
  assert.equal(started, 0);
  assert.ok(unt.direct.includes("/api/v1/users/self"));
  assert.equal(windows.length, 1);
});

test("canvas: an answer without a valid session is not used", async (t) => {
  const { session, unt, windows } = setup(t);
  await session.read(canvas(listCourses));
  let checks = 0;
  const signedOut = json({ status: "unauthenticated" }, { status: 401 });
  const student = json({ id: 1 });
  let answers = 0;
  unt.site.canvas = {
    "/api/v1/users/self": () => (++checks === 1 ? signedOut : student),
    "/api/v1/public": () => json({ answer: ++answers }),
  };
  const { result } = await session.read(canvas((api) => api.get("/api/v1/public")));
  assert.equal(result.answer, 2);
  assert.equal(windows.length, 1);
});

test("canvas: a web page in place of data is left to the browser", async (t) => {
  const { session, unt } = setup(t);
  await session.read(canvas(listCourses));
  const page = { contentType: "text/html", body: "<p>Checking your browser</p>" };
  let asked = 0;
  unt.site.canvas = { "/api/v1/odd": () => (++asked === 1 ? page : json({ fine: true })) };
  assert.deepEqual((await session.read(canvas((api) => api.get("/api/v1/odd")))).result, { fine: true });
  assert.equal(asked, 2);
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

test("canvas: calls made together are answered together, even while another site waits for a sign-in", async (t) => {
  let release;
  const student = new Promise((resolve) => (release = resolve));
  let opened = 0;
  const { session, unt } = setup(t, {
    onWindow: async (page) => {
      if (++opened === 2) await student;
      await signInByHand(page);
    },
  });
  await session.read(canvas(listCourses));
  const plan = session.read(mealPlan);
  unt.site.slow = 300;
  const read = () => session.read(canvas((api) => api.get("/api/v1/courses/11")));
  const start = Date.now();
  const answers = await Promise.all([read(), read(), read(), read(), read()]);
  const took = Date.now() - start;
  unt.site.slow = 0;
  assert.ok(answers.every(({ result }) => result.name === "Past Examples"));
  assert.ok(took < 1200, `five reads of 300 ms took ${took} ms`);
  release();
  assert.equal((await plan).length, 2);
});

test("canvas: a sign-in to another site doesn't cut off a read under way", async (t) => {
  const { session, unt } = setup(t);
  await session.read(canvas(listCourses));
  let finish;
  const held = new Promise((resolve) => (finish = resolve));
  unt.site.canvas = { "/api/v1/slow": json({ fine: true }) };
  const slow = session.read(canvas(async (api) => {
    await held;
    return api.get("/api/v1/slow");
  }));
  await session.read(mealPlan);
  finish();
  assert.deepEqual((await slow).result, { fine: true });
});

test("canvas: a repeated call sends its requests together, and every answer is new", async (t) => {
  const { session, unt } = setup(t);
  const courses = () => session.read(canvas(listCourses, "courses"));
  await courses();
  await courses();
  unt.site.slow = 300;
  let start = Date.now();
  await courses();
  const took = Date.now() - start;
  assert.ok(took < 700, `three steps of 300 ms took ${took} ms`);

  // Course 11 has been renamed, and a new course 13 has appeared.
  unt.site.slow = 0;
  unt.site.canvas = {
    "/api/v1/courses": json([{ id: 11 }, { id: 13 }]),
    "/api/v1/courses/11": json({ id: 11, name: "Renamed" }),
    "/api/v1/courses/13": json({ id: 13, name: "New" }),
  };
  assert.deepEqual((await courses()).result.map((course) => course.name), ["Renamed", "New"]);
  assert.deepEqual((await courses()).result.map((course) => course.name), ["Renamed", "New"]);
});

test("canvas: no more than ten requests are open at once", async (t) => {
  const { session, unt } = setup(t);
  await session.read(canvas(async () => true));
  let open = 0;
  let most = 0;
  unt.site.slow = () => {
    most = Math.max(most, ++open);
    setTimeout(() => (open -= 1), 40);
    return 50;
  };
  const many = (api) => Promise.all(Array.from({ length: 15 }, () => api.get("/api/v1/courses/11")));
  await Promise.all([session.read(canvas(many)), session.read(canvas(many))]);
  assert.ok(most <= 10, `${most} at once`);
  assert.ok(most > 5);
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

test("canvas: calls made together share one session check, and the next call checks again", async (t) => {
  const { session, unt } = setup(t);
  await session.read(canvas(async () => true));
  const checks = () => unt.direct.filter((path) => path === "/api/v1/users/self").length;
  unt.site.slow = 100;
  const read = () => session.read(canvas((api) => api.get("/api/v1/courses/11")));
  await read();
  const before = checks();
  await Promise.all([read(), read(), read()]);
  assert.equal(checks() - before, 1);
  await read();
  assert.equal(checks() - before, 2);
  unt.site.expired = true;
  assert.equal((await read()).result.id, 11);
});

test("schedule: later reads need no browser, and still see changes", async (t) => {
  const { session, unt, windows } = setup(t);
  const first = await session.read(classSchedule);
  const pages = () => unt.visited.length;
  let before = pages();
  assert.deepEqual(await session.read(classSchedule), first);
  assert.equal(pages() - before, 1);
  unt.site.schedule = `<span id="TERM_VAL_TBL_DESCR">2030 Spring</span><a id="DERIVED_SSR_FL_SSR_SCRTAB_DTLS$0">EXAM 3000 Swapped</a>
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
