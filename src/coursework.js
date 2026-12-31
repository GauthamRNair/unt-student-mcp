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

const isGraded = ({ submission }) => submission?.workflow_state === "graded";

// Canvas can mark work as missing and still grade it. An automatic 0 leaves something to do. Full points, which
// teachers give for work done in class, don't.
function isDone(assignment) {
  const { submission, points_possible } = assignment;
  if (submission?.excused || submission?.submitted_at) return true;
  if (!isGraded(assignment)) return false;
  return !submission.missing || (submission.score > 0 && submission.score >= (points_possible ?? 0));
}

/**
 * Work due from now until `days` from now, after the student's corrections. Unfinished work that is
 * past due or has no date is listed whatever `days` is, so that nothing is left out without a word.
 * `corrections` has an entry for each course id: { note, ignored: [id], moved: { id: date }, added: [item] }.
 */
export function whatsDue(work, corrections, { days, now = Date.now() }) {
  const until = now + days * DAY_MS;
  const due = [];
  const missing = [];
  const pastDue = [];
  const undated = [];
  const ignored = [];
  const courses = work.map(({ id, code, name, assignments }) => {
    const { note = null, ignored: skip = [], moved = {}, added = [] } = corrections[id] ?? {};
    const inRange = (date) => Date.parse(date) >= now && Date.parse(date) <= until;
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
        ...(isGraded(assignment) && { score: assignment.submission.score ?? null }),
        source: change ? "canvas, date changed by student" : "canvas",
        url: assignment.html_url ?? null,
      };
      if (inRange(date)) due.push(full);
      else if (date && Date.parse(date) > until) continue;
      else if (assignment.submission?.missing) missing.push(full);
      // How it is handed in tells a paper test, which Canvas can't see, from a forgotten upload.
      else (date ? pastDue : undated).push({ ...full, submission_types: assignment.submission_types ?? null });
    }
    for (const { id: addedId, name: title, due_at } of added) {
      if (!inRange(due_at)) continue;
      due.push({ course_id: id, course: code, added_id: addedId, name: title, due_at: toCentral(due_at), source: "added by student" });
    }
    return { id, code, name, note, ...(assignments === null && { problem: "Canvas doesn't let this account see the assignments." }) };
  });
  // A teacher can mark work without a date as missing, and that goes last.
  const time = ({ due_at }) => Date.parse(due_at ?? "") || Number.MAX_SAFE_INTEGER;
  const byDate = (a, b) => time(a) - time(b);
  return {
    until: toCentral(new Date(until).toISOString()),
    due: due.sort(byDate),
    missing: missing.sort(byDate),
    past_due: pastDue.sort(byDate),
    no_due_date: undated,
    ignored,
    courses,
    ...breakNote(work),
  };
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
