import { z } from "zod";
import { courseWork } from "./assignments.js";
import { canvas, inTerm, lastTerm, listCourses } from "./canvas.js";
import { toCentral } from "./dates.js";
import { assignmentFeedback, courseFeedback } from "./feedback.js";
import { fresh, replyWithRecent } from "./reply.js";

const courseId = z.number().int().positive().describe("Canvas course id, from list_courses");

export function registerCanvasTools(server, recent, signInNote) {
  const tool = (name, title, description, inputSchema, query) =>
    server.registerTool(
      name,
      {
        title,
        description: `${description} ${signInNote}`,
        inputSchema: { ...inputSchema, fresh },
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      ({ fresh, ...args }) => {
        const key = `${name} ${JSON.stringify(args)}`;
        return replyWithRecent(
          () => recent.read(key, canvas((api) => query(api, args), key), { fresh }),
          ({ result }) => result
        );
      }
    );

  tool(
    "list_courses",
    "List courses",
    "The user's Canvas courses with current and final scores in percent. Courses that Canvas has locked are only counted. Between terms, 'current' gives the term that ended last and says so. If none match, lists the terms that have courses.",
    {
      term: z
        .string()
        .default("current")
        .describe("'current', 'all', or part of a term name such as 'Fall 2026'"),
    },
    async (api, { term }) => {
      const listed = await listCourses(api);
      // Canvas gives nothing but an id for these.
      const all = listed.filter((course) => course.name);
      const count = listed.length - all.length;
      const locked = count && {
        locked_courses: count,
        locked_note: "Canvas gives no name, term or scores for these, usually because the course has ended or hasn't started.",
      };
      let matches = all.filter((course) => inTerm(course.term, term));
      const last = !matches.length && term.trim().toLowerCase() === "current" ? lastTerm(all) : null;
      if (last) matches = all.filter((course) => course.term?.name === last);
      if (!matches.length) {
        return { courses: [], available_terms: [...new Set(all.map((c) => c.term?.name).filter(Boolean))], ...locked };
      }
      const courses = matches.map((course) => {
        const enrollment = course.enrollments?.find((e) => e.type === "student");
        return {
          id: course.id,
          code: course.course_code ?? null,
          name: course.name ?? null,
          term: course.term?.name ?? null,
          current_score: enrollment?.computed_current_score ?? null,
          current_grade: enrollment?.computed_current_grade ?? null,
          final_score: enrollment?.computed_final_score ?? null,
        };
      });
      if (last) return { note: `No term is running right now, so these are from ${last}.`, courses };
      // A question about the current term is answered without them.
      return term.trim().toLowerCase() === "current" ? { courses } : { courses, ...locked };
    }
  );

  tool(
    "get_assignments",
    "Get assignments",
    "Every assignment in one Canvas course, with due date, score, status and grading category. Times are in US Central.",
    { course_id: courseId },
    async (api, { course_id }) => {
      const { groups, assignments } = await courseWork(api, course_id);
      const categories = new Map(groups.map((group) => [group.id, group]));
      return assignments.map((assignment) => {
        const category = categories.get(assignment.assignment_group_id);
        const { submission } = assignment;
        return {
          id: assignment.id,
          name: assignment.name,
          category: category?.name ?? null,
          category_weight: category?.group_weight ?? null,
          due_at: toCentral(assignment.due_at),
          points_possible: assignment.points_possible ?? null,
          score: submission?.score ?? null,
          status: submission?.workflow_state ?? null,
          excused: submission?.excused ?? false,
          late: submission?.late ?? false,
          missing: submission?.missing ?? false,
          counts_toward_grade: !assignment.omit_from_final_grade,
          url: assignment.html_url,
        };
      });
    }
  );

  tool(
    "get_feedback",
    "Get teacher feedback",
    "Comments and rubric marks on the user's work in one Canvas course, by due date. Give assignment_id for one assignment, which is faster. " +
      "Without it, only assignments that have feedback are listed. Notes a teacher wrote on the file itself aren't included. Times are in US Central.",
    { course_id: courseId, assignment_id: z.number().int().positive().optional().describe("From get_assignments, for only that one") },
    (api, { course_id, assignment_id }) => (assignment_id ? assignmentFeedback(api, course_id, assignment_id) : courseFeedback(api, course_id))
  );

  tool(
    "get_assignment_groups",
    "Get grading categories",
    "Grading categories, weights and drop rules for one Canvas course.",
    { course_id: courseId },
    async (api, { course_id }) =>
      (await api.getList(`/api/v1/courses/${course_id}/assignment_groups?per_page=100`)).map((group) => ({
        id: group.id,
        name: group.name,
        weight: group.group_weight,
        rules: group.rules,
      }))
  );

  tool(
    "get_todo",
    "Get to-do list",
    "The user's Canvas to-do list: upcoming work that has not been submitted. Times are in US Central.",
    {},
    async (api) =>
      (await api.getList("/api/v1/users/self/todo?per_page=100")).map((item) => {
        const work = item.assignment ?? item.quiz;
        return {
          type: item.type,
          course: item.context_name ?? null,
          course_id: item.course_id ?? null,
          name: work?.name ?? work?.title ?? null,
          due_at: toCentral(work?.due_at),
          points_possible: work?.points_possible ?? null,
          url: item.html_url ?? null,
        };
      })
  );

  tool(
    "get_announcements",
    "Get announcements",
    "Recent announcements in one or more Canvas courses. Canvas returns none for courses that have ended. Times are in US Central.",
    {
      course_ids: z.array(courseId).min(1).max(10),
      days: z.number().int().min(1).max(365).default(14).describe("How many days to look back"),
    },
    async (api, { course_ids, days }) => {
      const query = new URLSearchParams({
        start_date: new Date(Date.now() - days * 86_400_000).toISOString(),
        end_date: new Date().toISOString(),
        per_page: "50",
      });
      course_ids.forEach((id) => query.append("context_codes[]", `course_${id}`));
      return (await api.getList(`/api/v1/announcements?${query}`)).map((announcement) => ({
        course_id: Number(announcement.context_code.replace("course_", "")),
        title: announcement.title,
        posted_at: toCentral(announcement.posted_at),
        message_html: announcement.message,
        url: announcement.html_url,
      }));
    }
  );

  tool(
    "canvas_get",
    "Read from the Canvas API",
    "A read-only GET of any Canvas REST API path, for anything the other tools don't cover. Returns `data`, with times in UTC, and `truncated` if there was more than could be read.",
    { path: z.string().startsWith("/api/v1/").describe("For example /api/v1/courses/123/modules") },
    (api, { path }) => api.getAll(path)
  );
}
