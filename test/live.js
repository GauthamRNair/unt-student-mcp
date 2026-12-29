// Reads the real sites with your own account. You sign in by hand in the windows that open.
//   node test/live.js            checks every site
//   node test/live.js canvas     checks one: canvas, myunt or mealplan
// Prints counts only. Each site gets one sign-in window, so a failure never repeats a sign-in.
import { canvas, listCourses } from "../src/canvas.js";
import { UntError } from "../src/errors.js";
import { mealPlan } from "../src/meal-plan.js";
import { classSchedule } from "../src/schedule.js";
import { Session } from "../src/session.js";
import { recordPages } from "./helpers/trace.js";

const checks = {
  canvas: ["Canvas", canvas(listCourses), ({ result }) => `${result.length} courses, ${result.filter((c) => c.name).length} named`],
  myunt: ["myUNT", classSchedule, ({ term, classes }) => `${classes.length} classes, term ${term ? "found" : "missing"}`],
  mealplan: ["Meal plan", mealPlan, (accounts) => `${accounts.length} accounts, ${accounts.filter((a) => a.balance !== null).length} with a balance`],
};

const wanted = process.argv.slice(2).map((name) => name.toLowerCase());
const unknown = wanted.filter((name) => !Object.hasOwn(checks, name));
if (unknown.length) {
  console.error(`Unknown site: ${unknown.join(", ")}. Choose from ${Object.keys(checks).join(", ")}.`);
  process.exit(1);
}

let pages = [];
let windows = 0;
const session = new Session({
  replyWithin: 6 * 60_000,
  prepare: async (context, { headless }) => {
    if (!headless && ++windows > 1) throw new UntError("The session was not kept, so the site wanted a second sign-in.");
    pages.push(headless ? "Hidden browser" : "Sign-in window");
    recordPages(context, pages);
  },
});

const failed = [];
for (const key of wanted.length ? wanted : Object.keys(checks)) {
  const [name, source, summarize] = checks[key];
  pages = [];
  windows = 0;
  try {
    console.log(`${name}: opening. Sign in if a window appears.`);
    console.log(`${name}: ${summarize(await session.read(source))}`);
    await session.read(source);
    console.log(`${name}: session reused`);
  } catch (error) {
    failed.push(name);
    console.error(`${name}: failed. ${error.message}`);
    console.error(`Pages visited (no private data):\n  ${pages.join("\n  ")}`);
  }
}
await session.signOut();
console.log(failed.length ? `Failed: ${failed.join(", ")}` : "All checks passed");
if (failed.length) process.exitCode = 1;
