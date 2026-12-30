import { isDeepStrictEqual } from "node:util";

// Canvas takes seconds to list a course's assignments, mostly to prepare their descriptions and
// rubrics, which no tool here shows. Only its list of grading categories can leave those out.
const UNUSED = ["description", "rubric", "attachments", "needs_grading_count", "in_closed_grading_period"];
const LIGHT = ["include[]=assignments", "include[]=submission", ...UNUSED.map((name) => `exclude_response_fields[]=${name}`), "per_page=100"].join("&");

// By due date, with undated ones last.
const dueAt = ({ due_at }) => Date.parse(due_at ?? "") || Infinity;
const byDueDate = (a, b) => (dueAt(a) === dueAt(b) ? a.id - b.id : dueAt(a) - dueAt(b));

async function readLists(api, course) {
  const groups = await api.getList(`${course}/assignment_groups?${LIGHT}`);
  const nested = groups.flatMap((group) => group.assignments ?? []);
  // Without the submissions, finished work would look unfinished.
  const isWhole = groups.every((group) => Array.isArray(group.assignments)) && nested.some((assignment) => assignment.submission);
  // Without categories, or if Canvas leaves something out, the plain list still has everything.
  const assignments = isWhole ? nested : await api.getList(`${course}/assignments?include[]=submission&order_by=due_at&per_page=100`);
  return { groups, assignments: [...assignments].sort(byDueDate) };
}

// GraphQL returns only the fields that are asked for, so Canvas has much less to prepare. Canvas
// leaves out the submissions of some past courses, and those keep using the lists.
const QUERY = (id) => `query { course(id: "${id}") {
  assignmentsConnection(first: 100) {
    pageInfo { hasNextPage }
    nodes { _id name dueAt createdAt pointsPossible htmlUrl omitFromFinalGrade assignmentGroup { _id name groupWeight } }
  }
  submissionsConnection(first: 100, filter: { states: [unsubmitted, submitted, pending_review, graded] }) {
    pageInfo { hasNextPage }
    nodes { assignmentId score state late missing excused submittedAt gradedAt postedAt }
  }
} }`;

const time = (date) => (date ? new Date(date).toISOString().replace(".000Z", "Z") : null);

/** The same as readLists, or null if GraphQL doesn't return every assignment. */
async function readQuery(api, courseId) {
  const { assignmentsConnection: list, submissionsConnection: own } = (await api.query(QUERY(courseId)))?.course ?? {};
  if ([list, own].some((found) => found?.pageInfo?.hasNextPage !== false || !Array.isArray(found.nodes))) return null;
  try {
    const submissions = new Map(own.nodes.map((submission) => [submission.assignmentId, submission]));
    const groups = new Map();
    const assignments = list.nodes.map(({ assignmentGroup: group, ...a }) => {
      if (group) groups.set(group._id, { id: Number(group._id), name: group.name, group_weight: group.groupWeight });
      const s = submissions.get(a._id);
      return {
        id: Number(a._id),
        name: a.name,
        assignment_group_id: group ? Number(group._id) : null,
        due_at: time(a.dueAt),
        created_at: time(a.createdAt),
        points_possible: a.pointsPossible,
        html_url: a.htmlUrl,
        omit_from_final_grade: a.omitFromFinalGrade,
        submission: s && {
          score: s.score,
          workflow_state: s.state,
          late: s.late,
          missing: s.missing,
          excused: s.excused,
          submitted_at: time(s.submittedAt),
          graded_at: time(s.gradedAt),
          posted_at: time(s.postedAt),
        },
      };
    });
    return { groups: [...groups.values()], assignments: assignments.sort(byDueDate) };
  } catch {
    return null;
  }
}

// Everything that the tools use, written the same way for both.
function used({ groups, assignments }) {
  const categories = new Map(groups.map((group) => [group.id, [group.name, group.group_weight ?? null]]));
  return assignments.map(({ submission: s, ...a }) => [
    [a.id, a.name, a.html_url ?? null, a.points_possible ?? null, Boolean(a.omit_from_final_grade)],
    [a.due_at, a.created_at, s?.submitted_at, s?.graded_at, s?.posted_at].map((date) => time(date)),
    [s?.score ?? null, s?.workflow_state ?? null, Boolean(s?.late), Boolean(s?.missing), Boolean(s?.excused)],
    categories.get(a.assignment_group_id) ?? null,
  ]);
}

const COMPARED_MS = 60 * 60_000;

/**
 * A course's assignments with the user's submissions, and its grading categories. GraphQL is
 * used for a course only after its answer was the same as the usual one, in every field that
 * the tools use. That is checked again every hour.
 */
export async function courseWork(api, courseId) {
  const course = `/api/v1/courses/${courseId}`;
  const { compared } = api;
  const { at = -Infinity, same = false } = compared?.get(courseId) ?? {};
  const isRecent = Date.now() - at < COMPARED_MS;
  if (isRecent && same) {
    const answer = await readQuery(api, courseId);
    if (answer) return answer;
    compared.delete(courseId);
  }
  const [lists, answer] = await Promise.all([readLists(api, course), compared && !isRecent ? readQuery(api, courseId) : null]);
  if (compared && !isRecent) compared.set(courseId, { at: Date.now(), same: Boolean(answer) && isDeepStrictEqual(used(answer), used(lists)) });
  return lists;
}
