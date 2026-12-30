import assert from "node:assert/strict";
import { test } from "node:test";
import { canvas, listCourses } from "../src/canvas.js";
import { mealPlan } from "../src/meal-plan.js";
import { json, signInByHand } from "./helpers/fake-unt.js";
import { setup } from "./helpers/setup.js";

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

test("canvas: an answer that isn't a list is an error, not an empty list", async (t) => {
  const { session, unt } = setup(t);
  await session.read(canvas(async () => true));
  unt.site.canvas = { "/api/v1/courses": json({ message: "Something new" }) };
  await assert.rejects(session.read(canvas(listCourses)), /unexpected answer for \/api\/v1\/courses\./);
  // A list that stops halfway isn't used either.
  unt.site.canvas = { "/api/v1/courses": json([{ id: 10, name: "Examples" }], { next: "/api/v1/courses?page=2" }), "/api/v1/courses?page=2": json({}, { status: 500 }) };
  await assert.rejects(session.read(canvas(listCourses)), /having problems \(HTTP 500\)/);
});

test("canvas: a GraphQL query is sent with Canvas's own token, and a refused one is only a missing answer", async (t) => {
  const { session, unt, windows } = setup(t);
  await session.read(canvas(async () => true));
  let answer = json({ data: { course: { name: "Examples" } } });
  unt.site.canvas = {
    "/api/graphql": (request) => (request.method() === "POST" && request.headers()["x-csrf-token"] === "example+token" ? { ...answer, seen: request.postData() } : json({}, { status: 422 })),
  };
  const ask = async () => (await session.read(canvas((api) => api.query("query { course(id: 10) { name } }"), "ask"))).result;
  assert.deepEqual(await ask(), { course: { name: "Examples" } });
  assert.deepEqual(await ask(), { course: { name: "Examples" } });
  for (answer of [json({ data: { course: null }, errors: [{ message: "no" }] }), json({}, { status: 500 }), { status: 200, contentType: "text/html", body: "<h1>Sorry</h1>" }]) {
    assert.equal(await ask(), null);
  }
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

test("canvas: a course that Canvas doesn't describe isn't asked about every time", async (t) => {
  const { session, unt } = setup(t);
  const names = async () => (await session.read(canvas(listCourses, "courses"))).result.map((course) => course.name);
  const asked = () => unt.direct.filter((path) => path.startsWith("/api/v1/courses/12")).length;
  await session.read(canvas(async () => true));
  assert.deepEqual(await names(), ["Examples", "Past Examples", undefined]);
  assert.equal(asked(), 1);
  assert.deepEqual(await names(), ["Examples", "Past Examples", undefined]);
  assert.deepEqual(await names(), ["Examples", "Past Examples", undefined]);
  // The second call had already sent its requests by the time it knew.
  assert.ok(asked() <= 2, `asked ${asked()} times`);
  // Once the course opens, the list has its name.
  unt.site.canvas = { "/api/v1/courses?page=2": json([{ id: 12, name: "Open again" }]) };
  assert.deepEqual(await names(), ["Examples", "Past Examples", "Open again"]);
});
