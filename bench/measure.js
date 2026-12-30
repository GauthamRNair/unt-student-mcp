// Times one copy of the server against the stand-in sites.
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { Session as Inspector } from "node:inspector/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { fakeUnt, json, signInByHand, statement } from "../test/helpers/fake-unt.js";

// How long each answer takes. "even" makes extra requests easy to see, and stays the same so results can be compared.
// The other two add the time that UNT's sites needed themselves, measured signed in on 2026-12-30, to one trip there and
// back. The trip was measured from a laptop in India, and signed out from a machine in Iowa.
const isLight = (path) => path.includes("exclude_response_fields");
const serverTime = (host, path) => {
  if (host === "my.unt.edu") return path.includes("ICAJAX") ? 479 : 606;
  if (host === "mealplans.unt.edu") {
    if (path.includes("format=csv")) return 50;
    return path.startsWith("/statementdetail.php") ? 1680 : 605;
  }
  if (host !== "unt.instructure.com") return 100;
  if (path.startsWith("/api/graphql")) return 607;
  if (/\/assignments\b(?!=)/.test(path.split("?")[0])) return 2650;
  if (path.includes("/assignment_groups")) return isLight(path) ? 1790 : 65;
  if (path.includes("/users/self/todo")) return 175;
  if (path.includes("/announcements")) return 77;
  return /\/courses\/?(\?|$)/.test(path) ? 162 : 65;
};
const from = (trips) => (host, path) => serverTime(host, path) + (trips[host] ?? 0);
export const NETWORKS = {
  even: { about: "100 ms for every answer", slow: 100 },
  us: {
    about: "the time each site needs itself, plus an estimated trip from the US (20 to 40 ms)",
    slow: from({ "unt.instructure.com": 37, "mealplans.unt.edu": 40, "my.unt.edu": 22 }),
  },
  india: {
    about: "the time each site needs itself, plus a trip from India (265 to 325 ms)",
    slow: from({ "unt.instructure.com": 300, "mealplans.unt.edu": 324, "my.unt.edu": 265 }),
  },
};
const REPEATS = 2;

const many = (count, make) => Array.from({ length: count }, (_, i) => make(i + 1));
const assignments = many(100, (id) => ({
  id,
  name: `Example ${id}`,
  assignment_group_id: (id % 4) + 1,
  due_at: "2030-02-01T05:59:00Z",
  points_possible: 10,
  submission: { score: 9, workflow_state: "graded" },
}));
// The same assignments as GraphQL lists them.
const nodes = assignments.map((a) => ({
  _id: String(a.id),
  name: a.name,
  dueAt: a.due_at,
  pointsPossible: a.points_possible,
  assignmentGroup: { _id: String(a.assignment_group_id), name: `Group ${a.assignment_group_id}`, groupWeight: 25 },
}));
const own = assignments.map(({ id, submission }) => ({ assignmentId: String(id), score: submission.score, state: submission.workflow_state }));
const whole = { hasNextPage: false };
const canvasData = {
  "/api/graphql": json({ data: { course: { assignmentsConnection: { pageInfo: whole, nodes }, submissionsConnection: { pageInfo: whole, nodes: own } } } }),
  "/api/v1/courses/10/assignments": json(assignments),
  "/api/v1/courses/10/assignment_groups": json(
    many(4, (id) => ({ id, name: `Group ${id}`, group_weight: 25, rules: {}, assignments: assignments.filter((a) => a.assignment_group_id === id) }))
  ),
  "/api/v1/users/self/todo": json(many(10, (id) => ({ type: "submitting", assignment: { name: `Example ${id}` } }))),
  "/api/v1/announcements": json(many(10, (id) => ({ context_code: "course_10", title: `Example ${id}`, message: "Hello" }))),
};

// A student's real mix: 24 courses, of which Canvas lists 14 by id only, and four classes this term.
const inDays = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
const thisTerm = { name: "This term", start_at: inDays(-60), end_at: inDays(60) };
const past = { name: "Past term", start_at: inDays(-400), end_at: inDays(-300) };
const ids = many(24, (n) => 100 + n);
const realCourses = {
  "/api/v1/courses": json(ids.map((id, n) => (n < 10 ? { id, name: `Example ${id}`, term: n < 4 ? thisTerm : past } : { id }))),
  ...Object.fromEntries(ids.slice(10).map((id) => [`/api/v1/courses/${id}`, json({ id, name: `Example ${id}`, term: past })])),
  ...Object.fromEntries(
    ids.slice(0, 4).flatMap((id) => ["assignments", "assignment_groups"].map((list) => [`/api/v1/courses/${id}/${list}`, canvasData[`/api/v1/courses/10/${list}`]]))
  ),
};
// The same list, for a student whose 14 past courses Canvas doesn't describe at all.
const noAccess = json({ status: "unauthorized", errors: [{ message: "user not authorized" }] }, { status: 401 });
const hiddenIds = many(14, (n) => 300 + n);
const hiddenCourses = {
  "/api/v1/courses": json([...ids.slice(0, 10).map((id) => ({ id, name: `Example ${id}`, term: past })), ...hiddenIds.map((id) => ({ id }))]),
  ...Object.fromEntries(hiddenIds.map((id) => [`/api/v1/courses/${id}`, noAccess])),
};
// One Flex account with 51 purchases in the period, of which the front page shows the latest five.
const purchases = many(51, (n) => [`Mar ${28 - Math.floor(n / 2)}, 2030 ${n % 2 ? "08:15AM" : "12:40PM"}`, `Example ${n}`, "-5.00", (95 + 5 * n).toFixed(2)]);
const tableRow = ([when, what, amount]) =>
  `<tr><td class="jsa_month">${when.replace(/^Mar (\d+), /, "3/$1/")}</td><td class="jsa_desc">${what}</td><td class="jsa_amount">${amount}</td></tr>`;
const oneAccount = {
  mealPlan: `<h3 class="table-heading">Flex</h3><table>${[["", "Current Balance", "$100.00"], ...purchases.slice(0, 5)].map(tableRow).join("")}</table>
    `,
  statement: (dates) => statement({ ...dates, opening: "355.00", closing: "100.00", rows: purchases }),
};
const COURSEWORK = [["get_whats_due"], ["get_changes"]];
// get_changes saves the time of the last check. Keep that away from the real one.
process.env.UNT_DATA_DIR = mkdtempSync(join(tmpdir(), "unt-bench-"));

// The first call to each site includes its sign-in.
const FIRST = { get_meal_plan: "Meal plan", get_class_schedule: "myUNT", list_courses: "Canvas" };
const TOOLS = [
  ["get_meal_plan"],
  ["get_meal_plan_history", { start: "2030-01-01", end: "2030-06-30" }],
  ["get_class_schedule"],
  ["list_courses", { term: "all" }],
  ["get_assignments", { course_id: 10 }],
  ["get_assignment_groups", { course_id: 10 }],
  ["get_todo"],
  ["get_announcements", { course_ids: [10] }],
  ["canvas_get", { path: "/api/v1/users/self" }],
];

/** Records what the server is waiting for, as spans of { phase, start, end }. */
function recorder() {
  const spans = [];
  const wrap = (target, method, phase) => {
    const original = target[method].bind(target);
    target[method] = async (...args) => {
      const span = { phase, start: performance.now() };
      try {
        return await original(...args);
      } finally {
        span.end = performance.now();
        spans.push(span);
      }
    };
    return target;
  };
  const watchBrowser = (browser) => {
    const newContext = browser.newContext;
    wrap(browser, "close", "Close browser");
    browser.newContext = async (options) => {
      const context = await newContext(options);
      wrap(context, "storageState", "Copy cookies");
      const newPage = context.newPage.bind(context);
      context.newPage = async () => {
        const page = await newPage();
        wrap(page, "goto", "Load pages");
        wrap(page, "waitForTimeout", "Pause between checks");
        return wrap(page, "evaluate", "Read page or API");
      };
      return wrap(context, "newPage", "Open blank page");
    };
    return wrap(browser, "newContext", "Open blank page");
  };
  const launch = (launchBrowser) => {
    const starter = wrap({ launch: () => launchBrowser({ headless: true }) }, "launch", "Start browser");
    return async () => watchBrowser(await starter.launch());
  };
  const connect = (open) => async (cookies) => {
    const http = wrap(wrap(await open(cookies), "get", "Read page or API"), "post", "Read page or API");
    return wrap(http, "storageState", "Copy cookies");
  };
  return { spans, launch, connect };
}

// Overlapping spans, such as parallel requests, count once.
function covered(spans) {
  let total = 0;
  let reached = -Infinity;
  for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
    total += Math.max(0, end - Math.max(start, reached));
    reached = Math.max(reached, end);
  }
  return total;
}

async function timeCall(client, spans, ...calls) {
  spans.length = 0;
  const start = performance.now();
  const results = await Promise.all(calls.map(([name, args = {}]) => client.callTool({ name, arguments: args })));
  const end = performance.now();
  const failed = results.find((result) => result.isError);
  if (failed) throw new Error(`${calls[0][0]} failed: ${failed.content[0].text}`);
  const phases = {};
  for (const phase of new Set(spans.map((span) => span.phase))) {
    phases[phase] = covered(spans.filter((span) => span.phase === phase));
  }
  phases["Everything else"] = end - start - covered(spans);
  const timeline = spans.map(({ phase, start: s, end: e }) => ({ phase, start: s - start, end: e - start }));
  return { ms: end - start, phases, timeline };
}

function memoryOf(pid) {
  if (process.platform === "win32") {
    const row = execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8" });
    return Number(row.trim().split('","')[4].replace(/\D/g, "")) / 1024;
  }
  return Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" })) / 1024;
}

async function startup(root) {
  const start = performance.now();
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, "src/index.js")] });
  const client = new Client({ name: "bench", version: "1.0.0" });
  await client.connect(transport);
  await client.listTools();
  const ms = performance.now() - start;
  const memory = memoryOf(transport.pid);
  await client.close();
  return { ms, memory };
}

/** One full run: start the server, sign in to each site, then repeat every tool. */
export async function measure(root, { profile = false, network = "even", repeats = REPEATS, onlyLive = false } = {}) {
  const load = (file) => import(pathToFileURL(resolve(root, "src", file)));
  const [{ Session }, { launchBrowser }, { createServer }] = await Promise.all(["session.js", "browser.js", "server.js"].map(load));
  const samples = [];
  const { ms, memory } = await startup(root);
  samples.push({ name: "Server start", ms, phases: {} }, { name: "Server memory", megabytes: memory });

  const { spans, launch, connect } = recorder();
  const site = network === "even" ? { canvas: canvasData } : { canvas: { ...canvasData, ...realCourses }, ...oneAccount };
  const unt = fakeUnt({ slow: NETWORKS[network].slow, ...site });
  const session = new Session({
    launch: launch(launchBrowser),
    connect: connect(unt.connect),
    prepare: async (context, { headless }) => {
      await unt.prepare(context);
      if (!headless) context.on("page", (page) => signInByHand(page, "secret", { pause: 0 }).catch(() => {}));
    },
  });
  const client = new Client({ name: "bench", version: "1.0.0" });
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  await createServer(session).connect(theirs);
  await client.connect(ours);

  // An older version may not have every tool.
  const available = new Set((await client.listTools()).tools.map((tool) => tool.name));
  try {
    for (const tool of TOOLS.filter(([name]) => FIRST[name])) {
      samples.push({ name: `${FIRST[tool[0]]}: first call`, ...(await timeCall(client, spans, tool)) });
    }
    const inspector = profile && new Inspector();
    if (inspector) {
      inspector.connect();
      await inspector.post("Profiler.enable");
      await inspector.post("Profiler.setSamplingInterval", { interval: 200 });
      await inspector.post("Profiler.start");
    }
    for (let n = 0; n < repeats; n++) {
      for (const [name, args] of network === "even" ? TOOLS : [...TOOLS, ...COURSEWORK]) {
        if (!available.has(name)) continue;
        const live = await timeCall(client, spans, [name, { ...args, fresh: true }]);
        if (onlyLive) {
          samples.push({ name, ...live });
          continue;
        }
        const recent = await timeCall(client, spans, [name, args]);
        samples.push({ name, ...live }, { name: `${name}, asked again`, ...recent });
      }
      if (onlyLive) continue;
      const together = TOOLS.slice(-5).map(([name, args]) => [name, { ...args, fresh: true }]);
      samples.push({ name: "Five Canvas calls at once", ...(await timeCall(client, spans, ...together)) });
      if (network !== "even") {
        const usual = unt.site.canvas;
        unt.site.canvas = { ...usual, ...hiddenCourses };
        const list = ["list_courses", { term: "all", fresh: true }];
        await timeCall(client, spans, list);
        samples.push({ name: "list_courses, past courses hidden", ...(await timeCall(client, spans, list)) });
        unt.site.canvas = usual;
        // Real lists don't switch back and forth, so let the server see the usual one again first.
        await timeCall(client, spans, list);
      }
    }
    const cpu = inspector && (await inspector.post("Profiler.stop")).profile;
    return { samples, cpu };
  } finally {
    await session.signOut();
    await client.close();
  }
}
