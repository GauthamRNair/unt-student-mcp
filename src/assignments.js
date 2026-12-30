// Canvas takes seconds to list a course's assignments, mostly to prepare their descriptions and
// rubrics, which no tool here shows. Only its list of grading categories can leave those out.
const UNUSED = ["description", "rubric", "attachments", "needs_grading_count", "in_closed_grading_period"];
const LIGHT = ["include[]=assignments", "include[]=submission", ...UNUSED.map((name) => `exclude_response_fields[]=${name}`), "per_page=100"].join("&");

// By due date, with undated ones last. Those due together stay in Canvas's order.
const dueAt = ({ due_at }) => Date.parse(due_at ?? "") || Infinity;
const byDueDate = (a, b) => (dueAt(a) === dueAt(b) ? 0 : dueAt(a) - dueAt(b));

/** A course's assignments with the user's submissions, and its grading categories. */
export async function courseWork(api, courseId) {
  const course = `/api/v1/courses/${courseId}`;
  const groups = await api.getList(`${course}/assignment_groups?${LIGHT}`);
  const nested = groups.flatMap((group) => group.assignments ?? []);
  // Without the submissions, finished work would look unfinished.
  const isWhole = groups.every((group) => Array.isArray(group.assignments)) && nested.some((assignment) => assignment.submission);
  if (isWhole) return { groups, assignments: nested.sort(byDueDate) };
  // Without categories, or if Canvas leaves something out, the plain list still has everything.
  return { groups, assignments: await api.getList(`${course}/assignments?include[]=submission&order_by=due_at&per_page=100`) };
}
