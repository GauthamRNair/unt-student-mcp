import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { registerCanvasTools } from "./canvas-tools.js";
import { mealPlan } from "./meal-plan.js";
import { reply } from "./reply.js";
import { classSchedule } from "./schedule.js";

export const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const SIGN_IN_NOTE = "May open a browser window for the user to sign in to UNT.";

export function createServer(session, { canvas = true } = {}) {
  const server = new McpServer({ name: "unt-student-mcp", version });

  server.registerTool(
    "get_meal_plan",
    {
      title: "Get meal plan",
      description: `The user's UNT meal plan balances (Flex, Dining Dollars, swipes) and recent transactions, newest first. Amounts are in dollars unless the plan counts swipes, and spending is negative. ${SIGN_IN_NOTE}`,
      inputSchema: {
        transactions: z.number().int().min(0).max(50).default(10).describe("Most recent transactions per account"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ transactions }) =>
      reply(async () => {
        const accounts = await session.read(mealPlan);
        return accounts.map((account) => ({
          ...account,
          transactions: account.transactions.slice(0, transactions),
        }));
      })
  );

  server.registerTool(
    "get_class_schedule",
    {
      title: "Get class schedule",
      description:
        "The user's registered UNT classes from myUNT, with sections, days, times, rooms and units. " +
        `Covers the term myUNT opens by default and leaves out waitlisted classes. ${SIGN_IN_NOTE}`,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () =>
      reply(async () => {
        const { term, classes, notices } = await session.read(classSchedule);
        const listed = new Set(classes.flatMap((c) => c.sections.map((s) => s.class_number)));
        return {
          term,
          total_units: classes.some((c) => c.units === null) ? null : classes.reduce((total, c) => total + c.units, 0),
          classes,
          // myUNT can announce that a class was removed while still listing it.
          notices: notices.map((n) => ({ ...n, still_on_schedule: listed.has(n.class_number) })),
        };
      })
  );

  if (canvas) registerCanvasTools(server, session, SIGN_IN_NOTE);

  server.registerTool(
    "sign_out",
    {
      title: "Sign out",
      description: "Forget the current UNT session. The next request will ask the user to sign in again.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    () =>
      reply(async () => {
        await session.signOut();
        return "Signed out.";
      })
  );

  return server;
}
