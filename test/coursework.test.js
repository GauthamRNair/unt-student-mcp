import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { termWork, whatsDue } from "../src/coursework.js";
import { centralToUtc } from "../src/dates.js";
import { createServer } from "../src/server.js";
import { Store } from "../src/store.js";
import { CanvasRefused } from "../src/canvas.js";

const DAY = 86_400_000;
const inDays = (n) => new Date(Date.now() + n * DAY).toISOString();
const work = () => [
  {
    id: 10,
    code: "EXAM 1000",
    name: "Examples",
    assignments: [
      { id: 1, name: "Later", due_at: inDays(5), points_possible: 10, submission: { workflow_state: "unsubmitted" } },
      { id: 2, name: "Sooner", due_at: inDays(2), submission: { workflow_state: "unsubmitted" } },
      { id: 3, name: "Handed in", due_at: inDays(2), submission: { workflow_state: "submitted", submitted_at: inDays(-1) } },
      { id: 4, name: "Excused", due_at: inDays(2), submission: { workflow_state: "unsubmitted", excused: true } },
      { id: 5, name: "Far off", due_at: inDays(40), submission: {} },
      { id: 6, name: "Missed", due_at: inDays(-3), submission: { workflow_state: "unsubmitted", missing: true } },
      { id: 7, name: "On paper, past", due_at: inDays(-3), submission_types: ["on_paper"], submission: { workflow_state: "unsubmitted" } },
      { id: 8, name: "No date", due_at: null, points_possible: 100, submission_types: ["none"], submission: {} },
    ],
  },
  { id: 11, code: "EXAM 2000", name: "Hidden", assignments: null },
];

async function connect(t, { folder = mkdtempSync(join(tmpdir(), "unt-store-")) } = {}) {
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const session = { read: async () => ({ result: work() }) };
  await createServer(session, { stores: { corrections: new Store("corrections.json", folder) } }).connect(theirs);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(ours);
  t.after(() => client.close());
  const call = async (name, args = {}) => {
    const { content, isError } = await client.callTool({ name, arguments: args });
    return isError ? { error: content[0].text } : JSON.parse(content[0].text);
  };
  return { folder, due: (args) => call("get_whats_due", args), correct: (args) => call("correct_whats_due", { course_id: 10, ...args }) };
}
const names = (items) => items.map((item) => item.name);

test("what's due: unfinished work in date order, with missing, past due and undated work kept apart", async (t) => {
  const { due, folder } = await connect(t);
  const result = await due();
  assert.deepEqual(names(result.due), ["Sooner", "Later"]);
  assert.deepEqual(names(result.missing), ["Missed"]);
  assert.deepEqual(names(result.past_due), ["On paper, past"]);
  assert.deepEqual(result.past_due[0].submission_types, ["on_paper"]);
  assert.deepEqual(names(result.no_due_date), ["No date"]);
  assert.deepEqual([result.no_due_date[0].due_at, result.no_due_date[0].points_possible], [null, 100]);
  assert.match(result.courses[1].problem, /doesn't let this account/);
  assert.deepEqual(names((await due({ days: 60 })).due), ["Sooner", "Later", "Far off"]);
  assert.deepEqual(readdirSync(folder), []);
});

test("corrections: ignore, change a date, add work and keep a note", async (t) => {
  const { due, correct } = await connect(t);
  await correct({ action: "ignore", assignment_id: 2 });
  await correct({ action: "change_date", assignment_id: 8, due_at: "2030-02-01" });
  const tomorrow = inDays(1).slice(0, 10);
  await correct({ action: "add", name: "Paper quiz", due_at: `${tomorrow}T10:00` });
  await correct({ action: "change_date", assignment_id: 1, due_at: `${tomorrow}T12:00` });
  await correct({ action: "set_note", note: "Only labs count" });
  const result = await due();
  assert.deepEqual(names(result.due), ["Paper quiz", "Later"]);
  assert.deepEqual(result.due.map((item) => item.source), ["added by student", "canvas, date changed by student"]);
  assert.ok(result.due[1].canvas_due_at > result.due[1].due_at);
  assert.deepEqual(names(result.ignored), ["Sooner"]);
  assert.equal(result.courses[0].note, "Only labs count");
  assert.deepEqual(result.no_due_date, []);
});

test("corrections also apply to past due and undated work", async (t) => {
  const { due, correct } = await connect(t);
  await correct({ action: "ignore", assignment_id: 7 });
  await correct({ action: "ignore", assignment_id: 8 });
  await correct({ action: "change_date", assignment_id: 1, due_at: inDays(-2).slice(0, 10) });
  const result = await due();
  assert.deepEqual([names(result.past_due), result.no_due_date], [["Later"], []]);
  assert.deepEqual(names(result.ignored), ["On paper, past", "No date"]);
});

test("every unfinished assignment is listed once, or is due after the days asked for", () => {
  const states = [{}, { missing: true }, { submitted_at: inDays(-1) }, { excused: true }, { workflow_state: "graded" }];
  const assignments = [null, -100, -1, 1, 100].flatMap((days, i) =>
    states.map((submission, j) => ({ id: i * 10 + j, name: `${days} ${j}`, due_at: days && inDays(days), submission }))
  );
  const { due, missing, past_due, no_due_date } = whatsDue([{ id: 1, assignments }], {}, { days: 14 });
  assert.deepEqual([due, missing, past_due, no_due_date].map(names), [["1 0", "1 1"], ["-100 1", "-1 1", "null 1"], ["-100 0", "-1 0"], ["null 0"]]);
});

test("missing work that already has a grade is listed with its score, unless it got full points", () => {
  const graded = (id, submission, days = -3) => ({ id, name: `Work ${id}`, due_at: inDays(days), points_possible: 10, submission: { workflow_state: "graded", ...submission } });
  const assignments = [
    graded(1, { missing: true, score: 0 }),
    graded(2, { missing: false, score: 0 }),
    graded(3, { missing: true, score: 0, excused: true }),
    graded(4, { missing: true, score: 5, submitted_at: inDays(-2) }),
    graded(5, { missing: true, score: 0 }, 3),
    graded(7, { missing: true, score: 10 }),
    graded(8, { missing: true, score: 5 }, -4),
    { id: 6, name: "Work 6", due_at: inDays(-2), submission: { workflow_state: "unsubmitted", missing: true } },
  ];
  const { due, missing, past_due } = whatsDue([{ id: 1, assignments }], {}, { days: 14 });
  const scores = (items) => items.map(({ assignment_id, score }) => [assignment_id, score]);
  assert.deepEqual([due, missing, past_due].map(scores), [[[5, 0]], [[8, 5], [1, 0], [6, undefined]], []]);
  assert.deepEqual(names(whatsDue([{ id: 1, assignments }], { 1: { ignored: [1] } }, { days: 14 }).missing), ["Work 8", "Work 6"]);
});

test("corrections can be undone one at a time", async (t) => {
  const { due, correct } = await connect(t);
  await correct({ action: "ignore", assignment_id: 1 });
  await correct({ action: "ignore", assignment_id: 2 });
  const soon = `${inDays(1).slice(0, 10)}T06:00`;
  await correct({ action: "add", name: "First", due_at: soon });
  const { added } = await correct({ action: "add", name: "Second", due_at: soon });
  assert.deepEqual(added.map((item) => item.added_id), [1, 2]);
  await correct({ action: "undo", added_id: 1 });
  const saved = await correct({ action: "undo", assignment_id: 2 });
  assert.deepEqual([saved.ignored, names(saved.added)], [[1], ["Second"]]);
  assert.deepEqual(names((await due()).due), ["Second", "Sooner"]);
});

test("corrections made together are all kept, and survive a restart", async (t) => {
  const { folder, correct } = await connect(t);
  await Promise.all([1, 2, 3, 4, 5].map((assignment_id) => correct({ action: "ignore", assignment_id })));
  const { due } = await connect(t, { folder });
  assert.equal((await due()).ignored.length, 5);
});

test("corrections that make no sense are explained and not saved", async (t) => {
  const { folder, correct } = await connect(t);
  assert.match((await correct({ action: "change_date", assignment_id: 1 })).error, /needs due_at/);
  assert.match((await correct({ action: "add", name: "x", due_at: "next Friday" })).error, /must look like/);
  assert.match((await correct({ action: "add", name: "x", due_at: "2030-02-31" })).error, /must look like/);
  assert.match((await correct({ action: "undo" })).error, /needs assignment_id or added_id/);
  assert.deepEqual(readdirSync(folder), []);
});

test("a damaged corrections file is reported and left alone", async (t) => {
  const { folder, due, correct } = await connect(t);
  const file = join(folder, "corrections.json");
  writeFileSync(file, "{ half");
  assert.match((await due()).error, /damaged/);
  assert.match((await correct({ action: "ignore", assignment_id: 1 })).error, /damaged/);
  assert.equal(readFileSync(file, "utf8"), "{ half");
});

test("only this term's courses are read, and one refused course doesn't hide the rest", async () => {
  const now = { name: "Now", start_at: inDays(-30), end_at: inDays(30) };
  const old = { name: "Old", start_at: inDays(-300), end_at: inDays(-200) };
  const api = {
    getList: async (path) => {
      if (path.startsWith("/api/v1/courses?")) return [{ id: 1, term: now }, { id: 2, term: old }, { id: 3, term: now }];
      if (path.startsWith("/api/v1/courses/3/")) throw new CanvasRefused("no");
      return [{ id: 9 }];
    },
  };
  assert.deepEqual((await termWork(api)).map((course) => [course.id, course.assignments]), [[1, [{ id: 9 }]], [3, null]]);
});

test("dates in US Central follow daylight saving time", () => {
  assert.equal(centralToUtc("2030-02-01"), "2030-02-02T05:59:00.000Z");
  assert.equal(centralToUtc("2030-07-01T09:00"), "2030-07-01T14:00:00.000Z");
  assert.equal(centralToUtc("2030-02-01T25:00"), null);
  assert.equal(centralToUtc("tomorrow"), null);
});

test("courses read together share the parts", async () => {
  const term = { name: "Now", start_at: inDays(-30), end_at: inDays(30) };
  const read = async (count) => {
    const parts = [];
    const groups = Array.from({ length: 9 }, (_, n) => ({ id: n + 1, assignments: [{ id: 100 + n, submission: {} }] }));
    const api = {
      getList: async (path) => (path.startsWith("/api/v1/courses?") ? Array.from({ length: count }, (_, n) => ({ id: n + 1, term })) : groups),
      getPage: async (path) => {
        const { searchParams } = new URL(path, "https://example.test");
        const size = Number(searchParams.get("per_page"));
        parts.push(path);
        return groups.slice((searchParams.get("page") - 1) * size, searchParams.get("page") * size);
      },
    };
    for (const { assignments } of await termWork(api)) assert.equal(assignments.length, 9);
    return parts.length;
  };
  assert.deepEqual([await read(1), await read(4), await read(6)], [9, 8, 0]);
});
