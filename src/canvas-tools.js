import { z } from "zod";
import { canvas, inTerm, listCourses } from "./canvas.js";
import { reply } from "./reply.js";

const courseId = z.number().int().positive().describe("Canvas course id, from list_courses");

export function registerCanvasTools(server, session, signInNote) {
  const tool = (name, title, description, inputSchema, query) =>
    server.registerTool(
      name,
      {
        title,
        description: `${description} ${signInNote}`,
        inputSchema,
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      (args) => reply(async () => (await session.read(canvas((api) => query(api, args)))).result)
    );

  tool(
    "list_courses",
    "List courses",
    "The user's Canvas courses with current and final scores.",
    {
      term: z
        .string()
        .default("current")
        .describe("'current', 'all', or part of a term name such as 'Fall 2026'"),
    },
    async (api, { term }) =>
      (await listCourses(api))
        .filter((course) => inTerm(course.term, term))
        .map((course) => {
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
        })
  );

  tool(
    "get_assignments",
    "Get assignments",
    "Every assignment in one Canvas course, with due date, score, status and grading category.",
    { course_id: courseId },
    async (api, { course_id }) => {
      const course = `/api/v1/courses/${course_id}`;
      const [assignments, groups] = await Promise.all([
        api.get(`${course}/assignments?include[]=submission&order_by=due_at&per_page=100`),
        api.get(`${course}/assignment_groups?per_page=100`),
      ]);
      const categories = new Map(groups.map((group) => [group.id, group]));
      return assignments.map((assignment) => {
        const category = categories.get(assignment.assignment_group_id);
        const { submission } = assignment;
        return {
          id: assignment.id,
          name: assignment.name,
          category: category?.name ?? null,
          category_weight: category?.group_weight ?? null,
          due_at: assignment.due_at,
          points_possible: assignment.points_possible,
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
    "get_assignment_groups",
    "Get grading categories",
    "Grading categories, weights and drop rules for one Canvas course.",
    { course_id: courseId },
    async (api, { course_id }) =>
      (await api.get(`/api/v1/courses/${course_id}/assignment_groups?per_page=100`)).map((group) => ({
        id: group.id,
        name: group.name,
        weight: group.group_weight,
        rules: group.rules,
      }))
  );

  tool(
    "get_todo",
    "Get to-do list",
    "The user's Canvas to-do list: upcoming work that has not been submitted.",
    {},
    async (api) =>
      (await api.get("/api/v1/users/self/todo?per_page=100")).map((item) => {
        const work = item.assignment ?? item.quiz;
        return {
          type: item.type,
          course: item.context_name ?? null,
          course_id: item.course_id ?? null,
          name: work?.name ?? work?.title ?? null,
          due_at: work?.due_at ?? null,
          points_possible: work?.points_possible ?? null,
          url: item.html_url ?? null,
        };
      })
  );

  tool(
    "get_announcements",
    "Get announcements",
    "Recent announcements in one or more Canvas courses. Canvas returns none for courses that have ended.",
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
      return (await api.get(`/api/v1/announcements?${query}`)).map((announcement) => ({
        course_id: Number(announcement.context_code.replace("course_", "")),
        title: announcement.title,
        posted_at: announcement.posted_at,
        message_html: announcement.message,
        url: announcement.html_url,
      }));
    }
  );

  tool(
    "canvas_get",
    "Read from the Canvas API",
    "A read-only GET of any Canvas REST API path, for anything the other tools don't cover.",
    { path: z.string().startsWith("/api/v1/").describe("For example /api/v1/courses/123/modules") },
    (api, { path }) => api.getAll(path)
  );
}
