// Reads the real sites with your own account. You sign in by hand in the windows that open.
//   node test/live.js            checks every site
//   node test/live.js canvas     checks one: canvas, due, changes, myunt, mealplan, history or csv
// Prints counts only. Each check gets at most one sign-in window, so a failure never repeats a sign-in.
import { launchBrowser } from "../src/browser.js";
import { canvas, listCourses } from "../src/canvas.js";
import { activity } from "../src/changes.js";
import { termWork } from "../src/coursework.js";
import { UntError } from "../src/errors.js";
import { addDays, monthsBefore, today } from "../src/dates.js";
import { mealPlan } from "../src/meal-plan.js";
import { mealPlanHistory } from "../src/meal-plan-history.js";
import { classSchedule } from "../src/schedule.js";
import { Session } from "../src/session.js";
import { recordPages } from "./helpers/trace.js";

// Finds out whether the statement's CSV could be used. Shows its column names, never its contents.
const csvProbe = {
  ...mealPlan,
  createReader: () => {
    const signedIn = mealPlan.createReader();
    return async (page) => {
      if (!(await signedIn(page))) return null;
      return page.evaluate(async ([startdate, enddate]) => {
        const get = async (path, query) => {
          const url = new URL(path, location.href);
          url.searchParams.set("skey", new URLSearchParams(location.search).get("skey"));
          for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
          return fetch(url);
        };
        const read = async (response) => new DOMParser().parseFromString(await response.text(), "text/html");
        const accountIn = (page) => /[?&]acct=(\w+)/.exec([...page.querySelectorAll('a[href*="acct="]')].map((a) => a.getAttribute("href")).join(" "))?.[1];
        const acct = accountIn(document) ?? accountIn(await read(await get("statementnew.php", { cid: "338" })));
        if (!acct) return "no account link found";
        const page = await read(await get("statementdetail.php", { cid: "338", acct, startdate, enddate }));
        const control = [...page.querySelectorAll("a, button, input")].find((e) => /^csv$/i.test((e.textContent || e.value || "").trim()));
        if (!control) return "no CSV link found";
        const href = control.getAttribute("href") ?? "";
        if (!/\.php/.test(href)) return `the CSV button is a <${control.localName}> without an address`;
        const names = [...new URL(href, location.href).searchParams.keys()].join(", ");
        const lines = (await (await get(href, {})).text()).trim().split(/\r?\n/);
        const header = lines.find((line) => /date/i.test(line) && /amount/i.test(line) && !/\d/.test(line));
        return `link with ${names}; ${lines.length} lines; columns: ${header ?? "not recognized"}`;
      }, [monthsBefore(today(), 6), addDays(today(), 1)]);
    };
  },
};

const checks = {
  canvas: ["Canvas", canvas(listCourses, "courses"), ({ result }) => `${result.length} courses, ${result.filter((c) => c.name).length} named`],
  due: ["Canvas work this term", canvas(termWork, "term work"), ({ result }) => `${result.length} current courses, ${result.flatMap((c) => c.assignments ?? []).length} assignments`],
  changes: ["Canvas changes", canvas(activity, "changes"), ({ result }) => `${result.work.length} current courses, ${result.announcements.length} recent announcements`],
  myunt: ["myUNT", classSchedule, ({ term, classes }) => `${classes.length} classes, term ${term ? "found" : "missing"}`],
  mealplan: ["Meal plan", mealPlan, (accounts) => `${accounts.length} accounts, ${accounts.filter((a) => a.balance !== null).length} with a balance`],
  history: [
    "Meal plan history",
    mealPlanHistory({ start: monthsBefore(today(), 6), end: today() }),
    ({ accounts, note }) =>
      accounts.map((a) => `${a.transactions.length} transactions ${a.complete ? "that add up" : `(${a.problem})`}`).join(", ") + (note ? `. ${note}` : ""),
  ],
  csv: ["Meal plan CSV", csvProbe, (answer) => answer],
};

const wanted = process.argv.slice(2).map((name) => name.toLowerCase());
const unknown = wanted.filter((name) => !Object.hasOwn(checks, name));
if (unknown.length) {
  console.error(`Unknown site: ${unknown.join(", ")}. Choose from ${Object.keys(checks).join(", ")}.`);
  process.exit(1);
}

const REMIND_MS = 10_000;
let pages = [];
let windows = 0;
let started = 0;
let step;
const begin = (name, message) => {
  step = { name, message, since: Date.now() };
  console.log(`${name}: ${message}`);
};
const reminder = setInterval(() => {
  if (step) console.log(`${step.name}: still waiting (${Math.round((Date.now() - step.since) / 1000)} s so far)`);
}, REMIND_MS);

const session = new Session({
  replyWithin: 6 * 60_000,
  launch: async (options) => {
    started += 1;
    const browser = await launchBrowser(options);
    pages.push(`${options.headless ? "Hidden browser" : "Sign-in window"} (${browser.name})`);
    return browser;
  },
  prepare: async (context, { headless }) => {
    recordPages(context, pages);
    if (headless) return;
    if (windows) throw new UntError("The session was not kept, so the site wanted a second sign-in.");
    context.on("page", () => {
      windows += 1;
      begin(step.name, "a sign-in window is open (check the taskbar if you can't see it). The login page can take half a minute. Waiting for you to sign in");
    });
  },
});

const failed = [];
for (const key of wanted.length ? wanted : Object.keys(checks)) {
  const [name, source, summarize] = checks[key];
  pages = [];
  windows = 0;
  try {
    begin(name, "reading. A sign-in window opens if one is needed");
    const summary = summarize(await session.read(source));
    begin(name, `${summary}. Checking that the session is kept`);
    started = 0;
    const since = Date.now();
    await session.read(source);
    console.log(`${name}: session reused in ${Date.now() - since} ms, ${started ? "with" : "without"} starting a browser`);
  } catch (error) {
    failed.push(name);
    console.error(`${name}: failed. ${error.message}`);
    console.error(`Pages visited (no private data):\n  ${pages.join("\n  ")}`);
  }
}
clearInterval(reminder);
await session.signOut();
console.log(failed.length ? `Failed: ${failed.join(", ")}` : "All checks passed");
// Browser helper processes can keep this one waiting after the browser has closed.
process.exit(failed.length ? 1 : 0);
