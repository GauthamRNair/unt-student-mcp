import assert from "node:assert/strict";
import { test } from "node:test";
import { CanvasRefused } from "../src/canvas.js";
import { assignmentFeedback, courseFeedback } from "../src/feedback.js";

const said = (author_id, author_name, comment, extra) => ({ author_id, author_name, comment, created_at: "2030-02-02T18:00:00Z", ...extra });
const submissions = {
  1: { assignment_id: 1, user_id: 5, score: 8, submission_comments: [said(5, "Student Example", "Here is my link"), said(6, "Teacher Example", "Good work")] },
  2: { assignment_id: 2, user_id: 5, score: 12, submission_comments: [], rubric_assessment: { a: { points: 7, rating_id: "a1", comments: "" }, b: { points: 5, rating_id: null, comments: "Too short" }, gone: { points: 1, comments: "" } } },
  3: { assignment_id: 3, user_id: 5, score: 10, submission_comments: [] },
};
const assignments = [
  { id: 1, name: "Essay", due_at: "2030-02-09T05:59:00Z", points_possible: 10, html_url: "u1", submission: {} },
  { id: 2, name: "Project", due_at: "2030-02-02T05:59:00Z", points_possible: 15, html_url: "u2", submission: {} },
  { id: 3, name: "Quiz", due_at: null, points_possible: 10, html_url: "u3", submission: {} },
];
const rubric = [
  { id: "a", description: "Content", points: 8, ratings: [{ id: "a1", description: "Nearly there" }] },
  { id: "b", description: "Length", points: 6, ratings: [] },
  { id: "c", description: "Images", points: 1, ratings: [] },
];

function canvas({ ended = false, refused = [], settings } = {}) {
  const requested = [];
  const get = async (path) => {
    requested.push(path);
    const { pathname } = new URL(path, "https://example.test");
    if (pathname.endsWith("/students/submissions")) {
      if (ended) throw new CanvasRefused("no");
      return Object.values(submissions);
    }
    if (pathname.endsWith("/assignment_groups")) return [{ id: 7, assignments }];
    const [, id, own] = /\/assignments\/(\d+)(\/submissions\/self)?$/.exec(pathname);
    if (own && refused.includes(Number(id))) throw new CanvasRefused("no");
    return own ? submissions[id] : { ...assignments.find((item) => item.id === Number(id)), rubric, rubric_settings: settings };
  };
  return { requested, get, getList: get, getPage: get };
}

const project = {
  assignment_id: 2,
  name: "Project",
  score: 12,
  points_possible: 15,
  comments: [],
  rubric: [
    { criterion: "Content", points: 7, points_possible: 8, rating: "Nearly there" },
    { criterion: "Length", points: 5, points_possible: 6, rating: null, comment: "Too short" },
    { criterion: "Images", points: null, points_possible: 1, rating: null },
    { criterion: null, points: 1, points_possible: null, rating: null },
  ],
  url: "u2",
};
const essay = {
  assignment_id: 1,
  name: "Essay",
  score: 8,
  points_possible: 10,
  comments: [
    { from: "the student", posted_at: "2030-02-02T12:00:00-06:00", text: "Here is my link" },
    { from: "Teacher Example", posted_at: "2030-02-02T12:00:00-06:00", text: "Good work" },
  ],
  rubric: [],
  url: "u1",
};

test("feedback in a course lists only work that has some, by due date", async () => {
  const api = canvas();
  assert.deepEqual(await courseFeedback(api, 10), { assignments_checked: 3, feedback: [project, essay] });
  // Only the assignment with rubric marks needs its rubric read.
  assert.deepEqual(api.requested.filter((path) => /assignments\/\d/.test(path)), ["/api/v1/courses/10/assignments/2"]);
});

test("feedback in a course that has ended is read one assignment at a time", async () => {
  assert.deepEqual(await courseFeedback(canvas({ ended: true }), 10), { assignments_checked: 3, feedback: [project, essay] });
  const partly = await courseFeedback(canvas({ ended: true, refused: [1] }), 10);
  assert.deepEqual([partly.assignments_checked, partly.not_read, partly.feedback], [2, [1], [project]]);
});

test("feedback on one assignment needs two requests", async () => {
  const api = canvas();
  assert.deepEqual(await assignmentFeedback(api, 10, 2), project);
  assert.equal(api.requested.length, 2);
  await assert.rejects(assignmentFeedback(canvas({ refused: [2] }), 10, 2), CanvasRefused);
});

test("points that a teacher hides in the rubric stay hidden", async () => {
  const { rubric: rows } = await assignmentFeedback(canvas({ settings: { hide_points: true } }), 10, 2);
  assert.deepEqual(rows[0], { criterion: "Content", rating: "Nearly there" });
});

test("files and recordings in a comment are named", async () => {
  const api = canvas();
  const files = [{ display_name: "notes.pdf" }];
  const get = async (path) =>
    path.includes("/submissions/self") ? { assignment_id: 1, user_id: 5, submission_comments: [said(6, "Teacher Example", "See file", { attachments: files, media_comment: { url: "https://example.test/m" } })] } : api.get(path);
  const { comments } = await assignmentFeedback({ ...api, get }, 10, 1);
  assert.deepEqual([comments[0].files, comments[0].recording], [["notes.pdf"], "https://example.test/m"]);
});
