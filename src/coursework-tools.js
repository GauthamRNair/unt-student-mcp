import { z } from "zod";
import { canvas } from "./canvas.js";
import { activity, findChanges, MAX_DAYS } from "./changes.js";
import { correct, termWork, whatsDue } from "./coursework.js";
import { centralToUtc, toCentral } from "./dates.js";
import { UntError } from "./errors.js";
import { fresh, reply, replyWithRecent } from "./reply.js";
import { Store } from "./store.js";

const NEEDS = {
  ignore: ["assignment_id"],
  change_date: ["assignment_id", "due_at"],
  add: ["name", "due_at"],
  set_note: ["note"],
  undo: [],
};

export function registerCourseworkTools(
  server,
  recent,
  signInNote,
  { corrections = new Store("corrections.json"), lastCheck = new Store("last-check.json") } = {}
) {
  const readWork = (options) => recent.read("term work", canvas((api) => termWork(api), "term work"), options);

  server.registerTool(
    "get_whats_due",
    {
      title: "Get what's due",
      description:
        "Unfinished work due soon in every Canvas course this term, soonest first, plus work Canvas marks as `missing`. " +
        "Missing work with a `score` already has a grade, often an automatic 0. Whether it can still be handed in is up to the teacher. " +
        "`past_due` is older work with no submission or grade that Canvas doesn't mark as missing, and `no_due_date` is unfinished work without a date, often tests. " +
        "Mention both, but don't call them missed: Canvas can't see work done on paper, and `submission_types` says how each is handed in. " +
        "Applies the corrections saved with correct_whats_due, and each item says where it came from. " +
        "Follow any course note when answering. Canvas can be wrong or incomplete. " +
        `Times are in US Central. ${signInNote}`,
      inputSchema: {
        days: z.number().int().min(1).max(120).default(14).describe("How many days to look ahead"),
        fresh,
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ days, fresh }) =>
      replyWithRecent(
        () => readWork({ fresh }),
        async ({ result }) => whatsDue(result, await corrections.load(), { days })
      )
  );

  server.registerTool(
    "get_changes",
    {
      title: "Get what changed",
      description:
        "What is new in this term's Canvas courses since the last time this was asked: grades, assignments, moved due dates and announcements. " +
        "Asking moves that point forward, so set `days` to see earlier changes again. `since` in the answer says how far back it looked. " +
        `Times are in US Central. ${signInNote}`,
      inputSchema: {
        days: z.number().int().min(1).max(MAX_DAYS).optional().describe("Look back this many days instead of to the last check"),
        fresh,
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ days, fresh }) =>
      replyWithRecent(
        () => recent.read("changes", canvas(activity, "changes"), { fresh }),
        async ({ result }) => {
          let changes;
          await lastCheck.update((saved) => {
            const found = findChanges(result, saved, { days });
            changes = found.changes;
            return found.save;
          });
          return changes;
        }
      )
  );

  server.registerTool(
    "correct_whats_due",
    {
      title: "Correct what's due",
      description:
        "Saves a correction for get_whats_due on this computer. Nothing in Canvas changes. Use it when the user says Canvas is wrong, " +
        "or shares a syllabus. Actions: 'ignore' an assignment that doesn't matter; 'change_date' of an assignment; " +
        "'add' work that isn't on Canvas; 'set_note' to keep a rule for the course, such as 'only labs count' (an empty note clears it); " +
        "'undo' the corrections to an assignment_id, or remove an added_id.",
      inputSchema: {
        course_id: z.number().int().positive().describe("Canvas course id, from list_courses or get_whats_due"),
        action: z.enum(Object.keys(NEEDS)),
        assignment_id: z.number().int().positive().optional(),
        added_id: z.number().int().positive().optional().describe("Id of work added earlier, for 'undo'"),
        name: z.string().trim().min(1).max(200).optional().describe("Name of the work to add"),
        due_at: z
          .string()
          .optional()
          .describe("US Central, such as 2030-02-01T23:59. A date alone means 11:59 PM"),
        note: z.string().trim().max(2000).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ course_id, ...change }) =>
      reply(async () => {
        const { action } = change;
        const absent = NEEDS[action].filter((field) => change[field] === undefined);
        if (absent.length) throw new UntError(`'${action}' needs ${absent.join(" and ")}.`);
        if (action === "undo" && !change.assignment_id && !change.added_id) {
          throw new UntError("'undo' needs assignment_id or added_id.");
        }
        if (change.due_at) change.due_at = centralToUtc(change.due_at);
        if (change.due_at === null) throw new UntError("due_at must look like 2030-02-01 or 2030-02-01T23:59.");
        const saved = await corrections.update((data) => ({ ...data, [course_id]: correct(data[course_id], change) }));
        const { note = null, ignored, moved, added } = saved[course_id];
        return {
          course_id,
          note,
          ignored,
          changed_dates: Object.entries(moved).map(([id, date]) => ({ assignment_id: Number(id), due_at: toCentral(date) })),
          added: added.map((item) => ({ added_id: item.id, name: item.name, due_at: toCentral(item.due_at) })),
        };
      })
  );
}
