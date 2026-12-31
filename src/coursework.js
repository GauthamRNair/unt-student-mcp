import { courseWork } from "./assignments.js";
import { CanvasRefused, inTerm } from "./canvas.js";
import { toCentral } from "./dates.js";

const DAY_MS = 86_400_000;
/** Tells an empty answer during a break apart from one with nothing to do. */
export const breakNote = (work) =>
  work.length ? {} : { note: "Canvas shows no courses in a term that is running right now, so there was nothing to check." };

/** The courses the user is taking this term. */
export async function currentCourses(api) {
  const courses = await api.getList(
    "/api/v1/courses?enrollment_state=active&enrollment_type=student&include[]=term&per_page=100"
  );
  return courses.filter((course) => inTerm(course.term, "current"));
}

/** Every assignment in the courses the user is taking this term. */
export async function termWork(api, courses) {
  const current = courses ?? (await currentCourses(api));
  return Promise.all(
    current.map(async ({ id, course_code, name }) => {
      const course = { id, code: course_code ?? null, name: name ?? null };
      try {
        return { ...course, assignments: (await courseWork(api, id, { together: current.length })).assignments };
      } catch (error) {
        if (!(error instanceof CanvasRefused)) throw error;
        return { ...course, assignments: null };
      }
    })
  );
}

function isDone({ submission }) {
  return Boolean(submission?.excused || submission?.submitted_at || submission?.workflow_state === "graded");
}

/**
 * Work due from now until `days` from now, after the student's corrections.
 * `corrections` has an entry for each course id: { note, ignored: [id], moved: { id: date }, added: [item] }.
 */
export function whatsDue(work, corrections, { days, now = Date.now() }) {
  const until = now + days * DAY_MS;
  const due = [];
  const missing = [];
  const ignored = [];
  const courses = work.map(({ id, code, name, assignments }) => {
    const { note = null, ignored: skip = [], moved = {}, added = [] } = corrections[id] ?? {};
    const inRange = (date) => Date.parse(date) >= now && Date.parse(date) <= until;
    let undated = 0;
    for (const assignment of assignments ?? []) {
      const item = { course_id: id, course: code, assignment_id: assignment.id, name: assignment.name };
      if (skip.includes(assignment.id)) {
        ignored.push(item);
        continue;
      }
      if (isDone(assignment)) continue;
      const change = moved[assignment.id];
      const date = change ?? assignment.due_at;
      const full = {
        ...item,
        due_at: toCentral(date),
        ...(change && { canvas_due_at: toCentral(assignment.due_at) }),
        points_possible: assignment.points_possible ?? null,
        source: change ? "canvas, date changed by student" : "canvas",
        url: assignment.html_url ?? null,
      };
      if (!date) undated += 1;
      else if (inRange(date)) due.push(full);
      else if (assignment.submission?.missing && Date.parse(date) < now) missing.push(full);
    }
    for (const { id: addedId, name: title, due_at } of added) {
      if (!inRange(due_at)) continue;
      due.push({ course_id: id, course: code, added_id: addedId, name: title, due_at: toCentral(due_at), source: "added by student" });
    }
    return { id, code, name, note, undated, ...(assignments === null && { problem: "Canvas doesn't let this account see the assignments." }) };
  });
  const byDate = (a, b) => Date.parse(a.due_at) - Date.parse(b.due_at);
  return { until: toCentral(new Date(until).toISOString()), due: due.sort(byDate), missing: missing.sort(byDate), ignored, courses, ...breakNote(work) };
}

const without = (list = [], id) => list.filter((item) => (item.id ?? item) !== id);

/** Applies one correction to a course's saved entry and returns the new entry. */
export function correct(entry, { action, assignment_id, added_id, name, due_at, note }) {
  const { ignored = [], moved = {}, added = [], ...rest } = entry ?? {};
  const { [assignment_id]: old, ...otherMoves } = moved;
  switch (action) {
    case "ignore":
      return { ...rest, ignored: [...without(ignored, assignment_id), assignment_id], moved, added };
    case "change_date":
      return { ...rest, ignored, moved: { ...moved, [assignment_id]: due_at }, added };
    case "add": {
      const id = Math.max(0, ...added.map((item) => item.id)) + 1;
      return { ...rest, ignored, moved, added: [...added, { id, name, due_at }] };
    }
    case "set_note":
      return { ...rest, note: note || null, ignored, moved, added };
    default:
      return { ...rest, ignored: without(ignored, assignment_id), moved: otherMoves, added: without(added, added_id) };
  }
}
