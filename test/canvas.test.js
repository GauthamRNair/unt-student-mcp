import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { courseWork } from "../src/assignments.js";
import { apiUrl, inTerm } from "../src/canvas.js";
import { createServer } from "../src/server.js";

// Calls a tool against canned API responses, matched by the start of the path.
async function call(t, name, args, responses) {
  const requested = [];
  const get = async (path) => {
    requested.push(path);
    return responses.find(([prefix]) => path.startsWith(prefix))[1];
  };
  const api = { get, getList: get, getAll: async (path) => ({ data: await get(path), truncated: false }) };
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

test("assignments come with their categories in one request, without descriptions", async (t) => {
  const { result, requested } = await call(t, "get_assignments", { course_id: 10 }, [
    ["/api/v1/courses/10/assignment_groups?", [
      { id: 7, name: "Writing", group_weight: 40, assignments: [
        { id: 1, name: "Undated", assignment_group_id: 7, due_at: null },
        { id: 2, name: "Second", assignment_group_id: 7, due_at: "2030-02-09T05:59:00Z", submission: { score: 9, workflow_state: "graded" } },
      ] },
      { id: 8, name: "Labs", group_weight: 60, assignments: [{ id: 3, name: "First", assignment_group_id: 8, due_at: "2030-02-02T05:59:00Z" }] },
      { id: 9, name: "Empty", group_weight: 0, assignments: [] },
    ]],
  ]);
  assert.deepEqual(result.map((item) => [item.name, item.category, item.score]), [["First", "Labs", null], ["Second", "Writing", 9], ["Undated", "Writing", null]]);
  assert.equal(requested.length, 1);
  const query = new URL(requested[0], "https://example.test").searchParams;
  assert.deepEqual(query.getAll("include[]"), ["assignments", "submission"]);
  assert.ok(query.getAll("exclude_response_fields[]").includes("description"));
});

test("GraphQL is used only while it says the same as the usual answer", async () => {
  const lists = [{ id: 7, name: "Writing", group_weight: 40, assignments: [
    { id: 1, name: "Essay", assignment_group_id: 7, due_at: "2030-02-02T05:59:00Z", created_at: "2030-01-15T06:00:00Z", points_possible: 10, html_url: "https://example.test/1", omit_from_final_grade: false, submission: { score: 9, workflow_state: "graded", late: false, missing: false, excused: false, graded_at: "2030-02-03T05:59:00Z" } },
    { id: 2, name: "Undated", assignment_group_id: 7, due_at: null, points_possible: 5, html_url: "https://example.test/2", submission: { score: null, workflow_state: "unsubmitted", excused: null } },
  ] }];
  const node = (a) => ({
    _id: String(a.id), name: a.name, dueAt: a.due_at && "2030-02-01T23:59:00-06:00", createdAt: a.created_at ?? null, pointsPossible: a.points_possible, htmlUrl: a.html_url, omitFromFinalGrade: false,
    assignmentGroup: { _id: "7", name: "Writing", groupWeight: 40 },
  });
  const own = lists[0].assignments.map(({ id, submission: s }) => ({ assignmentId: String(id), score: s.score, state: s.workflow_state, late: false, missing: false, excused: false, submittedAt: null, gradedAt: s.graded_at ?? null, postedAt: null }));
  const whole = { hasNextPage: false };
  const read = async (change = {}, submissions = own) => {
    const asked = [];
    const api = {
      compared: new Map(),
      getList: async (path) => (asked.push("list"), structuredClone(lists)),
      query: async () => (asked.push("query"), { course: { assignmentsConnection: { pageInfo: whole, nodes: lists[0].assignments.map(node), ...change }, submissionsConnection: { pageInfo: whole, nodes: submissions } } }),
    };
    const first = await courseWork(api, 10);
    const second = await courseWork(api, 10);
    return { asked: asked.join(" "), first, second, api };
  };

  const usual = await read();
  assert.equal(usual.asked, "list query query");
  assert.deepEqual(usual.second.assignments.map((a) => [a.id, a.due_at, a.submission.score]), [[1, "2030-02-02T05:59:00Z", 9], [2, null, null]]);
  assert.deepEqual(usual.second.groups, [{ id: 7, name: "Writing", group_weight: 40 }]);
  // If it stops working, the usual answer is there in the same call.
  usual.api.query = async () => null;
  assert.equal((await courseWork(usual.api, 10)).assignments.length, 2);

  assert.equal((await read({}, [{ ...own[0], score: 8 }, own[1]])).asked, "list query list");
  // Canvas does this for some past courses.
  assert.equal((await read({}, [])).asked, "list query list");
  assert.equal((await read({ nodes: [node(lists[0].assignments[1])] })).asked, "list query list");
  assert.equal((await read({ pageInfo: { hasNextPage: true } })).asked, "list query list");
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

test("courses without grades have null scores", async (t) => {
  const responses = [["/api/v1/courses", [{ id: 1, name: "Examples", enrollments: [{ type: "student" }] }]]];
  const { result } = await call(t, "list_courses", { term: "all" }, responses);
  assert.equal(result.courses[0].current_score, null);
  assert.equal(result.courses[0].final_score, null);
});
