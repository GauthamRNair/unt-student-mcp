// Reads each real site once with your own account. You sign in by hand in the windows that open.
// Prints counts only, and stops at the first failure so it never repeats a sign-in.
import { canvas, listCourses } from "../src/canvas.js";
import { mealPlan } from "../src/meal-plan.js";
import { classSchedule } from "../src/schedule.js";
import { Session } from "../src/session.js";

const checks = [
  ["Canvas", canvas(listCourses), ({ result }) => `${result.length} courses, ${result.filter((c) => c.name).length} named`],
  ["myUNT", classSchedule, ({ term, classes }) => `${classes.length} classes, term ${term ? "found" : "missing"}`],
  ["Meal plan", mealPlan, (accounts) => `${accounts.length} accounts, ${accounts.filter((a) => a.balance !== null).length} with a balance`],
];

const session = new Session({ replyWithin: 6 * 60_000 });
try {
  for (const [name, source, summarize] of checks) {
    console.log(`${name}: signing in...`);
    console.log(`${name}: ${summarize(await session.read(source))}`);
    await session.read(source);
    console.log(`${name}: session reused`);
  }
} catch (error) {
  console.error(`Stopped: ${error.message}`);
  process.exitCode = 1;
} finally {
  await session.signOut();
}
