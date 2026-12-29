import assert from "node:assert/strict";
import { test } from "node:test";
import { mealPlan } from "../src/meal-plan.js";
import { RecentAnswers } from "../src/recent.js";
import { replyWithRecent } from "../src/reply.js";
import { setup } from "./helpers/setup.js";

const MINUTE = 60_000;
const settle = () => new Promise((resolve) => setImmediate(resolve));

// Counts reads and answers each with its number. `clock.now` moves time.
function counting() {
  const clock = { now: 1_000_000 };
  const reads = [];
  const session = {
    fail: null,
    read: async (source, options) => {
      reads.push(options?.background ? "background" : "live");
      if (session.fail) throw session.fail;
      return reads.length;
    },
    signOut: async () => {},
  };
  return { clock, reads, session, recent: new RecentAnswers(session, { now: () => clock.now }) };
}

test("asking again within a minute sends nothing", async () => {
  const { clock, reads, recent } = counting();
  assert.deepEqual(await recent.read("a", {}), { value: 1, readAt: null });
  clock.now += MINUTE - 1;
  assert.deepEqual(await recent.read("a", {}), { value: 1, readAt: 1_000_000 });
  await recent.read("b", {});
  assert.deepEqual(reads, ["live", "live"]);
});

test("an answer over a minute old is used once more while a new one is read", async () => {
  const { clock, reads, recent } = counting();
  await recent.read("a", {});
  clock.now += 2 * MINUTE;
  const [first, second] = await Promise.all([recent.read("a", {}), recent.read("a", {})]);
  assert.deepEqual([first.value, second.value], [1, 1]);
  await settle();
  assert.deepEqual(reads, ["live", "background"]);
  assert.deepEqual(await recent.read("a", {}), { value: 2, readAt: clock.now });
});

test("an answer over five minutes old is never used", async () => {
  const { clock, reads, recent } = counting();
  await recent.read("a", {});
  clock.now += 5 * MINUTE;
  assert.deepEqual(await recent.read("a", {}), { value: 2, readAt: null });
  assert.deepEqual(reads, ["live", "live"]);
});

test("fresh always reads the site", async () => {
  const { reads, recent } = counting();
  await recent.read("a", {});
  assert.deepEqual(await recent.read("a", {}, { fresh: true }), { value: 2, readAt: null });
  assert.deepEqual(reads, ["live", "live"]);
});

test("a failed read drops the old answer", async () => {
  const { clock, session, recent } = counting();
  await recent.read("a", {});
  clock.now += 2 * MINUTE;
  session.fail = new Error("signed out");
  await recent.read("a", {});
  await settle();
  await assert.rejects(recent.read("a", {}), /signed out/);
});

test("signing out forgets answers, including one still being read", async () => {
  const { session, recent } = counting();
  await recent.read("a", {});
  let finish;
  session.read = () => new Promise((resolve) => (finish = resolve));
  const pending = recent.read("b", {});
  await recent.signOut();
  finish("old");
  await pending;
  session.read = async () => "new";
  assert.equal((await recent.read("a", {})).value, "new");
  assert.equal((await recent.read("b", {})).value, "new");
});

test("only an answer from memory says when it was read", async () => {
  const live = await replyWithRecent(async () => ({ value: 1, readAt: null }));
  assert.equal(live.content.length, 1);
  const kept = await replyWithRecent(async () => ({ value: 1, readAt: Date.parse("2030-02-01T18:05:00Z") }));
  assert.equal(kept.content[0].text, "1");
  assert.match(kept.content[1].text, /2030-02-01T12:05:00-06:00/);
});

test("a background read never opens a sign-in window", async (t) => {
  const { session, unt, windows } = setup(t, { readTimeout: 2500 });
  await assert.rejects(session.read(mealPlan, { background: true }), /needs a sign-in/);
  assert.equal(windows.length, 0);
  await session.read(mealPlan);
  unt.site.expired = true;
  await assert.rejects(session.read(mealPlan, { background: true }), /needs a sign-in/);
  assert.equal(windows.length, 1);
});
