// Measures speed on the stand-in sites. Never contacts UNT.
//   node bench/run.js                     this copy
//   node bench/run.js ../old .            two copies, taking turns so noise affects both
// Options: --runs=N (default 3), --out=FOLDER (default dist/bench), --real (also use delays measured on the real sites)
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { measure, NETWORKS } from "./measure.js";
import { launchBrowser } from "../src/browser.js";
import { comparison, htmlReport } from "./report.js";

const args = process.argv.slice(2);
const option = (name, fallback) => args.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1] ?? fallback;
const runs = Number(option("runs", 3));
const out = option("out", "dist/bench");
const roots = args.filter((arg) => !arg.startsWith("--"));
if (!roots.length) roots.push(".");
if (roots.length > 2 || !Number.isInteger(runs) || runs < 1) {
  console.error("Usage: node bench/run.js [OLD] [NEW] [--runs=N] [--out=FOLDER]");
  process.exit(1);
}

async function compare(network, runs, { profile = false } = {}) {
  const results = roots.map((root) => ({ root, samples: [], cpu: null }));
  for (let run = 1; run <= runs; run++) {
    // Swap who goes first each time.
    for (const result of run % 2 ? results : [...results].reverse()) {
      console.error(`${network}, run ${run} of ${runs}: ${result.root}`);
      const { samples, cpu } = await measure(result.root, { network, profile: profile && run === runs });
      result.samples.push(...samples);
      result.cpu = cpu || result.cpu;
    }
  }
  return results;
}
const results = await compare("even", runs, { profile: true });

const quantile = (values, q) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(q * sorted.length) - 1];
};
const summarize = ({ samples }) =>
  new Map(
    [...new Set(samples.map((sample) => sample.name))].map((name) => {
      const values = samples.filter((sample) => sample.name === name).map((sample) => sample.ms ?? sample.megabytes);
      return [name, { median: quantile(values, 0.5), slow: quantile(values, 0.9), count: values.length }];
    })
  );

const current = results.at(-1);
const before = results.length > 1;
const show = (name, value) => `${value < 0.5 ? "under 1" : Math.round(value)} ${name === "Server memory" ? "MB" : "ms"}`;
const rowsOf = (results) => {
  const now = summarize(results.at(-1));
  const then = before ? summarize(results[0]) : null;
  return [...now].map(([name, { median, slow, count }]) => {
    const cells = [name];
    const old = then?.get(name);
    if (before) cells.push(old ? show(name, old.median) : "new");
    cells.push(show(name, median));
    if (before) cells.push(old ? `${median > old.median ? "+" : ""}${Math.round((median / old.median - 1) * 100)}%` : "");
    return [...cells, show(name, slow), count];
  });
};
const rows = rowsOf(results);
const header = ["", ...(before ? ["Before", "After", "Change"] : ["Median"]), "Slow end (90th percentile)", "Samples"];
const tableOf = (header, rows) => [header, header.map((_, i) => (i ? "---:" : "---")), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");
const table = tableOf(header, rows);

// Live calls with the delays of the real sites. Answers from memory don't belong here.
const real = [];
if (args.includes("--real")) {
  for (const network of ["us", "distant"]) {
    const live = rowsOf(await compare(network, 2)).filter(([name]) => !/Server|first call|asked again/.test(name));
    const columns = before ? 4 : 2;
    real.push(`**Live calls with ${NETWORKS[network].about}**\n\n${tableOf(header.slice(0, columns), live.map((row) => row.slice(0, columns)))}\n`);
  }
}

// Where the time goes in repeat calls, which are what people wait for most.
const repeats = current.samples.filter((sample) => sample.phases && !/first call|Server|asked again|at once/.test(sample.name));
const phases = [...new Set(repeats.flatMap((sample) => Object.keys(sample.phases)))]
  .map((phase) => [phase, repeats.reduce((sum, sample) => sum + (sample.phases[phase] ?? 0), 0) / repeats.length])
  .sort((a, b) => b[1] - a[1]);
const breakdown = ["| Average live repeat call | Time |", "| --- | ---: |", ...phases.map(([phase, ms]) => `| ${phase} | ${Math.round(ms)} ms |`)].join("\n");

const setup = `Stand-in sites with ${NETWORKS.even.about}. Rows marked "asked again" may use a recent answer from memory. The others always read the site. Node ${process.version}, ${process.platform}, ${cpus().length} cores.`;
const markdown = `## Speed\n\n${table}\n\n${breakdown}\n\n${setup}\n`;
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "summary.md"), `${markdown}\n${real.join("\n")}`);
writeFileSync(join(out, "real.md"), real.join("\n"));
writeFileSync(join(out, "results.json"), JSON.stringify(results.map(({ root, samples }) => ({ root, samples }))));
writeFileSync(join(out, "profile.cpuprofile"), JSON.stringify(current.cpu));
writeFileSync(join(out, "report.html"), htmlReport({ samples: current.samples, cpu: current.cpu, rows: [header, ...rows], phases, setup }));
if (before) {
  const [old] = results;
  // Sample counts stay in the summary, to keep the image readable.
  const short = [header, ...rows].map((row) => row.slice(0, 4));
  const file = resolve(out, "comparison.html");
  writeFileSync(file, comparison({ before: old, after: current, rows: short, setup }));
  const browser = await launchBrowser({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1464, height: 900 }, deviceScaleFactor: 2, colorScheme: "light" });
  const page = await context.newPage();
  await page.goto(pathToFileURL(file).href);
  await page.screenshot({ path: join(out, "comparison.png"), fullPage: true });
  await browser.close();
}
console.log(`${markdown}\n${real.join("\n")}`);
process.exit(0);
