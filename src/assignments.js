// Canvas takes seconds to list a course's assignments, mostly to prepare their descriptions and
// rubrics, which no tool here shows. Only its list of grading categories can leave those out.
const UNUSED = ["description", "rubric", "attachments", "needs_grading_count", "in_closed_grading_period"];
const LIGHT = ["include[]=assignments", "include[]=submission", ...UNUSED.map((name) => `exclude_response_fields[]=${name}`)].join("&");
// Canvas needs about 30 ms for each assignment, so a course is read in parts, all at the same time.
// More than these would only wait for each other.
const MAX_PARTS = 10;

// By due date, with undated ones last. Those due together stay in Canvas's order.
const dueAt = ({ due_at }) => Date.parse(due_at ?? "") || Infinity;
const byDueDate = (a, b) => (dueAt(a) === dueAt(b) ? 0 : dueAt(a) - dueAt(b));

const idsOf = (items) => items.map(({ id }) => id).join();

/** The grading categories with their assignments. */
async function readGroups(api, path, maxParts) {
  const whole = () => api.getList(`${path}?${LIGHT}&per_page=100`);
  if (maxParts < 2) return whole();
  // The names alone are quick, and say how many parts there are.
  const listed = await api.getList(`${path}?per_page=100`);
  if (listed.length < 2) return whole();
  const size = Math.ceil(listed.length / maxParts);
  const parts = Array.from({ length: Math.ceil(listed.length / size) }, (_, i) => api.getPage(`${path}?${LIGHT}&per_page=${size}&page=${i + 1}`));
  const groups = (await Promise.all(parts)).flat();
  const ids = groups.flatMap((group) => group.assignments ?? []).map(({ id }) => id);
  // If a teacher changes the categories in between, a part could repeat something or leave it out.
  return idsOf(groups) === idsOf(listed) && new Set(ids).size === ids.length ? groups : whole();
}

/**
 * A course's assignments with the user's submissions, and its grading categories.
 * `together` is how many courses are read at the same time.
 */
export async function courseWork(api, courseId, { together = 1 } = {}) {
  const course = `/api/v1/courses/${courseId}`;
  const groups = await readGroups(api, `${course}/assignment_groups`, Math.floor(MAX_PARTS / together));
  const nested = groups.flatMap((group) => group.assignments ?? []);
  // Without the submissions, finished work would look unfinished.
  const isWhole = groups.every((group) => Array.isArray(group.assignments)) && nested.some((assignment) => assignment.submission);
  if (isWhole) return { groups, assignments: nested.sort(byDueDate) };
  // Without categories, or if Canvas leaves something out, the plain list still has everything.
  return { groups, assignments: await api.getList(`${course}/assignments?include[]=submission&order_by=due_at&per_page=100`) };
}
