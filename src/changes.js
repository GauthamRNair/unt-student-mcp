import { breakNote, currentCourses, termWork } from "./coursework.js";
import { toCentral } from "./dates.js";

const DAY_MS = 86_400_000;
/** The furthest back that changes are kept and announcements are read. */
export const MAX_DAYS = 30;
const FIRST_LOOK_DAYS = 7;

/** This term's assignments and recent announcements, with the time the reading began. */
export async function activity(api) {
  const readAt = Date.now();
  const courses = await currentCourses(api);
  if (!courses.length) return { readAt, work: [], announcements: [] };
  const day = (time) => new Date(time).toISOString().slice(0, 10);
  const query = new URLSearchParams({
    start_date: day(readAt - (MAX_DAYS + 1) * DAY_MS),
    end_date: day(readAt + 2 * DAY_MS),
    per_page: "50",
  });
  courses.forEach(({ id }) => query.append("context_codes[]", `course_${id}`));
  const [work, announcements] = await Promise.all([termWork(api, courses), api.getList(`/api/v1/announcements?${query}`)]);
  return { readAt, work, announcements };
}

const time = (date) => (date ? Date.parse(date) : 0);

/**
 * Compares Canvas with what was saved at the last check. Returns what changed and what to save next.
 * Canvas dates its grades, assignments and announcements, so only due dates have to be saved.
 */
export function findChanges({ readAt, work, announcements }, saved, { days } = {}) {
  const first = !saved.checked_at;
  const since = days || first ? readAt - (days ?? FIRST_LOOK_DAYS) * DAY_MS : saved.checked_at;
  const moves = (saved.moves ?? []).filter((move) => move.noticed_at > readAt - MAX_DAYS * DAY_MS);
  const dueDates = {};
  const changes = { new_grades: [], new_assignments: [], moved_due_dates: [], announcements: [] };

  for (const { id, code, assignments } of work) {
    const before = saved.due_dates?.[id];
    if (!assignments) {
      if (before) dueDates[id] = before;
      continue;
    }
    dueDates[id] = {};
    for (const assignment of assignments) {
      const { submission } = assignment;
      const due = assignment.due_at ?? null;
      const item = { course_id: id, course: code, assignment_id: assignment.id, name: assignment.name };
      const link = { url: assignment.html_url ?? null };
      dueDates[id][assignment.id] = due;

      const old = before?.[assignment.id];
      if (old !== undefined && time(old) !== time(due)) {
        moves.push({ course_id: id, assignment_id: assignment.id, from: old, to: due, noticed_at: readAt });
      }
      for (const move of moves) {
        if (move.course_id !== id || move.assignment_id !== assignment.id || move.noticed_at <= since) continue;
        changes.moved_due_dates.push({ ...item, from: toCentral(move.from), to: toCentral(move.to), ...link });
      }
      if (time(assignment.created_at) > since) {
        changes.new_assignments.push({ ...item, due_at: toCentral(due), points_possible: assignment.points_possible ?? null, ...link });
      }
      // A teacher can grade first and show the grade later.
      const gradedAt = Math.max(time(submission?.graded_at), time(submission?.posted_at));
      if (gradedAt > since && (submission.score ?? null) !== null) {
        changes.new_grades.push({
          ...item,
          score: submission.score,
          points_possible: assignment.points_possible ?? null,
          graded_at: toCentral(new Date(gradedAt).toISOString()),
          ...link,
        });
      }
    }
  }

  const codes = new Map(work.map((course) => [course.id, course.code]));
  for (const { context_code, title, posted_at, html_url } of announcements) {
    if (time(posted_at) <= since) continue;
    const id = Number(context_code.replace("course_", ""));
    changes.announcements.push({ course_id: id, course: codes.get(id) ?? null, title, posted_at: toCentral(posted_at), url: html_url ?? null });
  }

  const notRead = work.filter((course) => !course.assignments).map(({ id, code }) => ({ course_id: id, course: code }));
  return {
    changes: {
      since: toCentral(new Date(since).toISOString()),
      ...changes,
      ...(notRead.length && { courses_not_read: notRead }),
      ...(first && { note: "This is the first check, so due dates that moved can only be noticed from now on." }),
      ...breakNote(work),
    },
    // An answer from memory can be older than the last check.
    save: saved.checked_at > readAt ? saved : { checked_at: readAt, due_dates: dueDates, moves },
  };
}
