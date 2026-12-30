import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { activity, findChanges } from "../src/changes.js";
import { createServer } from "../src/server.js";
import { Store } from "../src/store.js";

const HOUR = 3_600_000;
const START = Date.parse("2030-02-10T18:00:00Z");
const at = (hours) => new Date(START + hours * HOUR).toISOString();
const old = { created_at: at(-1000) };
const course = (assignments, id = 10) => ({ id, code: `EXAM ${id}`, assignments });
const seen = (hours, assignments, announcements = []) => ({ readAt: START + hours * HOUR, work: [course(assignments)], announcements });
const names = (items) => items.map((item) => item.name ?? item.title);
const nothing = { new_grades: [], new_assignments: [], moved_due_dates: [], announcements: [] };

test("the first check looks back a week and explains what it can't see", () => {
  const { changes } = findChanges(
    seen(0, [
      { ...old, id: 1, name: "Graded this week", submission: { score: 9, graded_at: at(-24) } },
      { ...old, id: 2, name: "Graded long ago", submission: { score: 9, graded_at: at(-500) } },
      { id: 3, name: "Added this week", created_at: at(-48), due_at: at(100) },
    ]),
    {}
  );
  assert.deepEqual([names(changes.new_grades), names(changes.new_assignments)], [["Graded this week"], ["Added this week"]]);
  assert.match(changes.note, /first check/);
});

test("later checks report only what is new, including moved due dates", () => {
  const essay = { ...old, id: 1, name: "Essay", due_at: at(48), submission: {} };
  const quiz = { ...old, id: 2, name: "Quiz", due_at: at(72), submission: {} };
  const first = findChanges(seen(0, [essay, quiz]), {});
  assert.deepEqual(findChanges(seen(1, [essay, quiz]), first.save).changes, { since: "2030-02-10T12:00:00-06:00", ...nothing });

  const { changes, save } = findChanges(
    seen(5, [{ ...essay, due_at: at(96) }, { ...quiz, submission: { score: 0, graded_at: at(2) } }], [
      { context_code: "course_10", title: "Class moved", posted_at: at(3) },
      { context_code: "course_10", title: "Welcome", posted_at: at(-3) },
    ]),
    first.save
  );
  assert.deepEqual(changes.moved_due_dates.map(({ name, from, to }) => [name, from, to]), [
    ["Essay", "2030-02-12T12:00:00-06:00", "2030-02-14T12:00:00-06:00"],
  ]);
  assert.deepEqual([names(changes.new_grades), names(changes.announcements)], [["Quiz"], ["Class moved"]]);

  const again = seen(6, [{ ...essay, due_at: at(96) }, quiz]);
  assert.deepEqual(findChanges(again, save).changes.moved_due_dates, []);
  assert.deepEqual(names(findChanges(again, save, { days: 2 }).changes.moved_due_dates), ["Essay"]);
});

test("a grade counts from when it was shown, and a hidden one isn't reported", () => {
  const saved = { checked_at: START, due_dates: {}, moves: [] };
  const { changes } = findChanges(
    seen(5, [
      { ...old, id: 1, name: "Shown later", submission: { score: 8, graded_at: at(-9), posted_at: at(1) } },
      { ...old, id: 2, name: "Hidden", submission: { score: null, graded_at: at(1) } },
    ]),
    saved
  );
  assert.deepEqual(names(changes.new_grades), ["Shown later"]);
});

test("a course that can't be read keeps its saved dates and is named", () => {
  const saved = { checked_at: START, due_dates: { 10: { 1: at(48) } }, moves: [] };
  const { changes, save } = findChanges({ readAt: START + HOUR, work: [course(null)], announcements: [] }, saved);
  assert.deepEqual(save.due_dates, saved.due_dates);
  assert.deepEqual(changes.courses_not_read, [{ course_id: 10, course: "EXAM 10" }]);
});

test("an older reading never moves the last check back", () => {
  const saved = { checked_at: START, due_dates: {}, moves: [] };
  assert.equal(findChanges(seen(-1, []), saved).save, saved);
});

test("between terms nothing is asked about announcements", async () => {
  const asked = [];
  const api = { getList: async (path) => (asked.push(path), []) };
  assert.deepEqual((await activity(api)).announcements, []);
  assert.equal(asked.length, 1);
  const { changes } = findChanges({ readAt: START, work: [], announcements: [] }, {});
  assert.match(changes.note, /no courses in a term that is running/);
});

test("the saved file holds due dates but no names or scores", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "unt-store-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const now = Date.now();
  const graded = { id: 1, name: "Secret essay", due_at: at(0), submission: { score: 87.5, graded_at: new Date(now - HOUR).toISOString() } };
  const session = { read: async () => ({ result: { readAt: now, work: [course([graded])], announcements: [] } }) };
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  await createServer(session, { stores: { lastCheck: new Store("last-check.json", folder) } }).connect(theirs);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(ours);
  t.after(() => client.close());
  const { content } = await client.callTool({ name: "get_changes", arguments: {} });
  assert.equal(JSON.parse(content[0].text).new_grades[0].score, 87.5);
  const text = readFileSync(join(folder, "last-check.json"), "utf8");
  assert.deepEqual(JSON.parse(text), { checked_at: now, due_dates: { 10: { 1: at(0) } }, moves: [] });
});
