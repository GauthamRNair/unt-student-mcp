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
// Canvas needs time for each assignment that it lists: 1,725 ms for all of them on 2026-12-30, without descriptions, on top of
// what every answer takes, and 2,585 ms with them.
const listing = (path) => {
  const { pathname, searchParams } = new URL(path, "https://unt.instructure.com");
  if (pathname.endsWith("/assignments")) return 2585;
  if (!pathname.endsWith("/assignment_groups") || !searchParams.has("include[]")) return 0;
  return 1725 * Math.min(1, Number(searchParams.get("per_page")) / GROUPS);
};
// "distant" is what the real sites took on 2026-12-30, signed in, over a distant connection. "us" is an estimate: the same
// times, less the difference one trip makes between that connection and one in the US (271, 242 and 227 ms, measured
// signed out). Nobody has measured the signed-in sites from the US.
const slowness = ({ canvas, front, statement, csv, myUnt }) => (host, path) => {
  if (host === "unt.instructure.com") return canvas + listing(path);
  if (host === "my.unt.edu") return myUnt;
  if (host !== "mealplans.unt.edu") return 100;
  if (path.includes("format=csv")) return csv;
  return path.startsWith("/statementdetail.php") ? statement : front;
};
export const NETWORKS = {
  even: { about: "100 ms for every answer", slow: 100 },
  us: {
    about: "delays estimated for the US: Canvas 90 ms, meal plan 950 ms, statement 1,750 ms, its CSV 160 ms, myUNT 680 ms",
    slow: slowness({ canvas: 90, front: 950, statement: 1750, csv: 160, myUnt: 680 }),
  },
  distant: {
    about: "delays measured over a distant connection: Canvas 360 ms, meal plan 1,200 ms, statement 2,000 ms, its CSV 400 ms, myUNT 910 ms",
    slow: slowness({ canvas: 360, front: 1200, statement: 2000, csv: 400, myUnt: 910 }),
  },
};
const REPEATS = 2;
const GROUPS = 4;

const many = (count, make) => Array.from({ length: count }, (_, i) => make(i + 1));
const assignments = many(100, (id) => ({
  id,
  name: `Example ${id}`,
  assignment_group_id: (id % GROUPS) + 1,
  due_at: "2030-02-01T05:59:00Z",
  points_possible: 10,
  submission: { score: 9, workflow_state: "graded" },
}));
const canvasData = {
  "/api/v1/courses/10/assignments": json(assignments),
  "/api/v1/courses/10/assignment_groups": ({ searchParams }) => {
    const size = Number(searchParams.get("per_page"));
    const from = (Number(searchParams.get("page") ?? 1) - 1) * size;
    const withWork = searchParams.has("include[]");
    return json(
      many(GROUPS, (id) => ({
        id,
        name: `Group ${id}`,
        group_weight: 25,
        rules: {},
        ...(withWork && { assignments: assignments.filter((a) => a.assignment_group_id === id) }),
      })).slice(from, from + size)
    );
  },
  "/api/v1/users/self/todo": json(many(10, (id) => ({ type: "submitting", assignment: { name: `Example ${id}` } }))),
  "/api/v1/announcements": json(many(10, (id) => ({ context_code: "course_10", title: `Example ${id}`, message: "Hello" }))),
};

// An example mix: 24 courses, of which Canvas lists 14 by id only, and four classes this term.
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
    const http = wrap(await open(cookies), "get", "Read page or API");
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
export async function measure(root, { profile = false, network = "even" } = {}) {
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
  // First calls are timed with their sign-in. Older versions always open the window themselves.
  const read = session.read.bind(session);
  session.read = (source, options) => read(source, { window: true, ...options });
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
    for (let n = 0; n < REPEATS; n++) {
      for (const [name, args] of network === "even" ? TOOLS : [...TOOLS, ...COURSEWORK]) {
        if (!available.has(name)) continue;
        const live = await timeCall(client, spans, [name, { ...args, fresh: true }]);
        const recent = await timeCall(client, spans, [name, args]);
        samples.push({ name, ...live }, { name: `${name}, asked again`, ...recent });
      }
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
