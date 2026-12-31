import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { apiUrl, inTerm } from "../src/canvas.js";
import { createServer } from "../src/server.js";

// Calls a tool against canned API responses, matched by the start of the path.
async function call(t, name, args, responses) {
  const requested = [];
  const get = async (path) => {
    requested.push(path);
    const answer = responses.find(([prefix]) => path.startsWith(prefix))[1];
    return typeof answer === "function" ? answer(path) : answer;
  };
  const api = { get, getList: get, getPage: get, getAll: async (path) => ({ data: await get(path), truncated: false }) };
  // Runs the tool's query directly, standing in for a signed-in Canvas page.
  const session = { read: async (source) => ({ result: await source.query(api) }) };
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([createServer(session).connect(theirs), client.connect(ours)]);
  t.after(() => client.close());
  const { content, isError } = await client.callTool({ name, arguments: args });
  return { isError, requested, result: isError ? content[0].text : JSON.parse(content[0].text) };
}

test("API paths can't leave the Canvas API", () => {
  assert.equal(apiUrl("/api/v1/courses?page=2"), "https://unt.instructure.com/api/v1/courses?page=2");
  assert.match(apiUrl("/api/v1/conversations/5"), /auto_mark_as_read=false/);
  for (const path of ["/api/v1/../../logout", "/api/v1/%2e%2e/%2e%2e/logout", "//evil.example/api/v1/x", "https://evil.example/api/v1/x"]) {
    assert.throws(() => apiUrl(path), /Only Canvas paths/);
  }
});

test("terms match by date or by name", () => {
  const term = { name: "Spring 2030", start_at: "2030-01-14T00:00:00Z", end_at: "2030-05-10T00:00:00Z" };
  const february = Date.parse("2030-02-01");
  assert.equal(inTerm(term, "current", february), true);
  assert.equal(inTerm(term, "current", Date.parse("2030-08-01")), false);
  assert.equal(inTerm({ name: "Ongoing" }, "current", february), false);
  assert.equal(inTerm(term, "spring 2030"), true);
  assert.equal(inTerm(undefined, "Fall"), false);
  assert.equal(inTerm(undefined, "all"), true);
});

test("assignments carry their category and submission", async (t) => {
  const { result } = await call(t, "get_assignments", { course_id: 10 }, [
    ["/api/v1/courses/10/assignments?", [
      { id: 1, name: "Essay", assignment_group_id: 7, due_at: null, points_possible: 10, html_url: "u", submission: { score: 9, workflow_state: "graded", late: true } },
      { id: 2, name: "Practice", assignment_group_id: 8, omit_from_final_grade: true },
    ]],
    ["/api/v1/courses/10/assignment_groups", [{ id: 7, name: "Writing", group_weight: 40 }]],
  ]);
  const [essay, practice] = result;
  assert.deepEqual([essay.category, essay.category_weight, essay.score, essay.late, essay.counts_toward_grade], ["Writing", 40, 9, true, true]);
  assert.deepEqual([practice.category, practice.score, practice.missing, practice.counts_toward_grade], [null, null, false, false]);
});

// Grading categories as Canvas pages them.
const paged = (groups) => (path) => {
  const { searchParams } = new URL(path, "https://example.test");
  const size = Number(searchParams.get("per_page"));
  const from = (Number(searchParams.get("page") ?? 1) - 1) * size;
  const page = groups.slice(from, from + size);
  return searchParams.has("include[]") ? page : page.map(({ assignments, ...group }) => group);
};
const course = [
  { id: 7, name: "Writing", group_weight: 40, assignments: [
    { id: 1, name: "Undated", assignment_group_id: 7, due_at: null },
    { id: 2, name: "Second", assignment_group_id: 7, due_at: "2030-02-09T05:59:00Z", submission: { score: 9, workflow_state: "graded" } },
  ] },
  { id: 8, name: "Labs", group_weight: 60, assignments: [{ id: 3, name: "First", assignment_group_id: 8, due_at: "2030-02-02T05:59:00Z" }] },
  { id: 9, name: "Empty", group_weight: 0, assignments: [] },
];
const listed = [["First", "Labs", null], ["Second", "Writing", 9], ["Undated", "Writing", null]];
const shown = (result) => result.map((item) => [item.name, item.category, item.score]);

test("assignments come with their categories, one part for each, without descriptions", async (t) => {
  const { result, requested } = await call(t, "get_assignments", { course_id: 10 }, [["/api/v1/courses/10/assignment_groups?", paged(course)]]);
  assert.deepEqual(shown(result), listed);
  assert.equal(requested.length, 4);
  for (const path of requested.slice(1)) {
    const query = new URL(path, "https://example.test").searchParams;
    assert.deepEqual(query.getAll("include[]"), ["assignments", "submission"]);
    assert.ok(query.getAll("exclude_response_fields[]").includes("description"));
  }
});

test("many categories are read in at most ten parts, with nothing left out", async (t) => {
  const groups = Array.from({ length: 23 }, (_, n) => ({ id: n + 1, name: `Group ${n + 1}`, assignments: [{ id: 100 + n, name: `Work ${n + 1}`, assignment_group_id: n + 1, submission: {} }] }));
  const { result, requested } = await call(t, "get_assignments", { course_id: 10 }, [["/api/v1/courses/10/assignment_groups?", paged(groups)]]);
  assert.deepEqual(result.map((item) => [item.name, item.category]), groups.map((group, n) => [`Work ${n + 1}`, group.name]));
  assert.equal(requested.length, 1 + 8);
});

test("parts that don't fit together are read again as a whole", async (t) => {
  const moved = [course[0], { ...course[1], assignments: [...course[1].assignments, course[0].assignments[0]] }, course[2]];
  const changes = {
    "a category was added": paged([{ id: 6, name: "New", assignments: [] }, ...course]),
    "a category was removed": paged(course.slice(1)),
    "the order changed": paged([course[1], course[0], course[2]]),
    "an assignment moved": paged(moved),
  };
  for (const [what, during] of Object.entries(changes)) {
    const before = paged(course);
    const answer = (path) => (path.includes("&page=") ? during(path) : before(path));
    const { result, requested } = await call(t, "get_assignments", { course_id: 10 }, [["/api/v1/courses/10/assignment_groups?", answer]]);
    assert.deepEqual(shown(result), listed, what);
    assert.match(requested.at(-1), /per_page=100$/, what);
  }
});

test("a course without grading categories still lists its assignments", async (t) => {
  const { result } = await call(t, "get_assignments", { course_id: 10 }, [
    ["/api/v1/courses/10/assignment_groups", []],
    ["/api/v1/courses/10/assignments?", [{ id: 1, name: "Essay" }]],
  ]);
  assert.deepEqual(result.map((item) => [item.name, item.category]), [["Essay", null]]);
});

test("assignments that come without their submissions are read from the plain list", async (t) => {
  const { result } = await call(t, "get_assignments", { course_id: 10 }, [
    ["/api/v1/courses/10/assignment_groups", [{ id: 7, name: "Writing", assignments: [{ id: 1, name: "Essay", assignment_group_id: 7 }] }]],
    ["/api/v1/courses/10/assignments?", [{ id: 1, name: "Essay", assignment_group_id: 7, submission: { score: 9, workflow_state: "graded" } }]],
  ]);
  assert.deepEqual(result.map((item) => [item.name, item.category, item.status]), [["Essay", "Writing", "graded"]]);
});

test("to-do items cover assignments and quizzes", async (t) => {
  const { result } = await call(t, "get_todo", {}, [
    ["/api/v1/users/self/todo", [
      { type: "submitting", context_name: "Examples", assignment: { name: "Essay", due_at: "2030-02-02T05:59:00Z" } },
      { type: "submitting", quiz: { title: "Quiz 1" } },
    ]],
  ]);
  assert.deepEqual(result.map((item) => item.name), ["Essay", "Quiz 1"]);
  assert.deepEqual(result.map((item) => item.due_at), ["2030-02-01T23:59:00-06:00", null]);
});

test("announcements ask for each course", async (t) => {
  const { result, requested } = await call(t, "get_announcements", { course_ids: [10, 11] }, [
    ["/api/v1/announcements", [{ context_code: "course_10", title: "Welcome" }]],
  ]);
  assert.equal(result[0].course_id, 10);
  const query = new URL(requested[0], "https://example.test").searchParams;
  assert.deepEqual(query.getAll("context_codes[]"), ["course_10", "course_11"]);
});

test("between terms, list_courses names the terms it does have", async (t) => {
  const responses = [["/api/v1/courses", [{ id: 1, name: "Old", term: { name: "Fall 2029" } }, { id: 2, name: "Shell" }]]];
  const { result } = await call(t, "list_courses", {}, responses);
  assert.deepEqual(result, { courses: [], available_terms: ["Fall 2029"] });
});

test("between terms, list_courses falls back to the term that ended last", async (t) => {
  const term = (name, end_at) => ({ name, start_at: "2020-01-01T00:00:00Z", end_at });
  const responses = [["/api/v1/courses", [
    { id: 1, name: "Older", term: term("Spring 2021", "2021-05-10T00:00:00Z") },
    { id: 2, name: "Newer", term: term("Fall 2021", "2021-12-10T00:00:00Z") },
    { id: 3, name: "Next", term: { name: "Spring 2100", start_at: "2100-01-10T00:00:00Z", end_at: "2100-05-10T00:00:00Z" } },
  ]]];
  const { result } = await call(t, "list_courses", {}, responses);
  assert.deepEqual(result.courses.map((course) => course.name), ["Newer"]);
  assert.match(result.note, /No term is running right now, so these are from Fall 2021/);
  const { result: named } = await call(t, "list_courses", { term: "Winter" }, responses);
  assert.deepEqual(named.courses, []);
});

test("list_courses counts the courses that Canvas has locked", async (t) => {
  const term = { name: "Fall 2029", start_at: "2020-01-01T00:00:00Z", end_at: "2100-01-01T00:00:00Z" };
  const locked = (id) => ({ id, access_restricted_by_date: true });
  const responses = [
    ["/api/v1/courses/3", locked(3)],
    ["/api/v1/courses/4", locked(4)],
    ["/api/v1/courses?", [{ id: 1, name: "Open", term }, locked(3), locked(4)]],
  ];
  const { result } = await call(t, "list_courses", { term: "all" }, responses);
  assert.deepEqual(result.courses.map((course) => course.id), [1]);
  assert.equal(result.locked_courses, 2);
  assert.match(result.locked_note, /ended or hasn't started/);

  const { result: other } = await call(t, "list_courses", { term: "Spring 1999" }, responses);
  assert.deepEqual([other.courses, other.locked_courses], [[], 2]);

  const { result: current } = await call(t, "list_courses", {}, responses);
  assert.deepEqual(Object.keys(current), ["courses"]);
});

test("courses without grades have null scores", async (t) => {
  const responses = [["/api/v1/courses", [{ id: 1, name: "Examples", enrollments: [{ type: "student" }] }]]];
  const { result } = await call(t, "list_courses", { term: "all" }, responses);
  assert.equal(result.courses[0].current_score, null);
  assert.equal(result.courses[0].final_score, null);
});
