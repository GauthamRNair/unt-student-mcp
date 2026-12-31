import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { canvas as canvasSource } from "./canvas.js";
import { registerCanvasTools } from "./canvas-tools.js";
import { registerCourseworkTools } from "./coursework-tools.js";
import { addDays, isDate, monthsBefore, today } from "./dates.js";
import { UntError } from "./errors.js";
import { mealPlan } from "./meal-plan.js";
import { mealPlanHistory } from "./meal-plan-history.js";
import { RecentAnswers } from "./recent.js";
import { fresh, reply, replyWithRecent } from "./reply.js";
import { classSchedule } from "./schedule.js";

export const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

// Long enough to cover a term.
const HISTORY_MONTHS = 6;
const SIGN_IN_NOTE = "Never opens a window. If a sign-in is needed, the answer says what to do.";

export function createServer(session, { canvas = true, stores, updates, openUpdate } = {}) {
  const server = new McpServer({ name: "unt-student-mcp", version });
  if (updates) {
    const register = server.registerTool.bind(server);
    server.registerTool = (name, config, tool) => register(name, config, updates.wrap(tool));
  }
  const recent = new RecentAnswers(session);

  server.registerTool(
    "get_meal_plan",
    {
      title: "Get meal plan",
      description: `The user's UNT meal plan balances (Flex, Dining Dollars, swipes) and the last few transactions, newest first. For more than the last few, use get_meal_plan_history. Amounts are in dollars unless the plan counts swipes, and spending is negative. ${SIGN_IN_NOTE}`,
      inputSchema: {
        transactions: z.number().int().min(0).max(50).default(10).describe("Most recent transactions per account. This page lists only the last few"),
        fresh,
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ transactions, fresh }) =>
      replyWithRecent(
        () => recent.read("get_meal_plan", mealPlan, { fresh }),
        (accounts) =>
          accounts.map((account) => ({
            ...account,
            transactions: account.transactions.slice(0, transactions),
          }))
      )
  );

  server.registerTool(
    "get_meal_plan_history",
    {
      title: "Get meal plan history",
      description:
        "Every UNT meal plan transaction in a period, newest first, with the balance after each. Covers the last 6 months unless dates are given. " +
        "The balances are checked against each other: if `complete` is false, tell the user what `problem` says and don't treat the list as the full history. " +
        "The same transaction always has the same when, description, amount and balance_after, so together they can be used to find new ones. " +
        `Times are in US Central, and spending is negative. ${SIGN_IN_NOTE}`,
      inputSchema: {
        start: z.string().optional().describe("First day, such as 2030-01-15"),
        end: z.string().optional().describe("Last day, included. Today unless given"),
        account: z.string().trim().min(1).optional().describe("Only accounts whose name contains this, such as 'flex'"),
        fresh,
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ start, end = today(), account, fresh }) =>
      replyWithRecent(
        async () => {
          if (!isDate(end) || (start !== undefined && !isDate(start))) throw new UntError("Dates must look like 2030-01-15.");
          const period = { start: start ?? monthsBefore(end, HISTORY_MONTHS), end };
          if (period.start > end) throw new UntError("start must not be after end.");
          const answer = await recent.read(`history ${period.start} ${end}`, mealPlanHistory(period), { fresh });
          return { ...answer, value: { ...period, ...answer.value } };
        },
        ({ accounts, ...rest }) => {
          const wanted = accounts.filter(({ name }) => !account || (name ?? "").toLowerCase().includes(account.toLowerCase()));
          return { ...rest, accounts: wanted, ...(!wanted.length && { account_names: accounts.map(({ name }) => name) }) };
        }
      )
  );

  server.registerTool(
    "get_class_schedule",
    {
      title: "Get class schedule",
      description:
        "The user's registered UNT classes from myUNT, with sections, days, times, rooms and units. " +
        `Covers the term myUNT opens by default and leaves out waitlisted classes. ${SIGN_IN_NOTE}`,
      inputSchema: { fresh },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ fresh }) =>
      replyWithRecent(
        () => recent.read("get_class_schedule", classSchedule, { fresh }),
        ({ term, classes, notices, problem }) => {
          const listed = new Set(classes.flatMap((c) => c.sections.map((s) => s.class_number)));
          return {
            term,
            total_units: classes.some((c) => c.units === null) ? null : classes.reduce((total, c) => total + c.units, 0),
            classes,
            ...(problem && { problem }),
            // myUNT can announce that a class was removed while still listing it.
            notices: notices.map((n) => ({ ...n, still_on_schedule: listed.has(n.class_number) })),
          };
        }
      )
  );

  if (canvas) {
    registerCanvasTools(server, recent, SIGN_IN_NOTE);
    registerCourseworkTools(server, recent, SIGN_IN_NOTE, stores);
  }

  const sites = [mealPlan, classSchedule, ...(canvas ? [canvasSource(async () => null)] : [])];
  server.registerTool(
    "sign_in",
    {
      title: "Sign in",
      description:
        "Opens a browser window on the user's computer, where they sign in to one UNT site by hand. " +
        "Call this only after another tool said that a sign-in is needed and the user agreed to it. Never ask for their password in the chat.",
      inputSchema: { site: z.enum(sites.map(({ site }) => site)).describe("The site to sign in to. Each has its own sign-in") },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    ({ site }) =>
      reply(async () => {
        const source = sites.find((source) => source.site === site);
        await session.signIn(source);
        return `Signed in to ${source.name}.`;
      })
  );

  server.registerTool(
    "sign_out",
    {
      title: "Sign out",
      description: "Forget the current UNT session. The next request needs a new sign-in.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    () =>
      reply(async () => {
        await recent.signOut();
        return "Signed out.";
      })
  );

  if (openUpdate) {
    server.registerTool(
      "update",
      {
        title: "Update",
        description:
          "Downloads the latest version of UNT Student and opens Claude's install window, where the user selects Install. " +
          "Call this only when the user asked for the update or agreed to it.",
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      () => reply(openUpdate)
    );
  }

  return server;
}
