// Measures speed on the stand-in sites. Never contacts UNT.
//   node bench/run.js                     this copy
//   node bench/run.js ../old .            two copies, taking turns so noise affects both
// Options: --runs=N (default 3), --out=FOLDER (default dist/bench)
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { measure, NETWORK_MS } from "./measure.js";
import { htmlReport } from "./report.js";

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

const results = roots.map((root) => ({ root, samples: [], cpu: null }));
for (let run = 1; run <= runs; run++) {
  // Swap who goes first each time.
  for (const result of run % 2 ? results : [...results].reverse()) {
    console.error(`Run ${run} of ${runs}: ${result.root}`);
    const { samples, cpu } = await measure(result.root, { profile: run === runs });
    result.samples.push(...samples);
    result.cpu = cpu || result.cpu;
  }
}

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
const now = summarize(current);
const before = results.length > 1 ? summarize(results[0]) : null;
const unit = (name) => (name === "Server memory" ? "MB" : "ms");
const rows = [...now].map(([name, { median, slow, count }]) => {
  const cells = [name];
  const old = before?.get(name);
  if (before) cells.push(old ? `${Math.round(old.median)} ${unit(name)}` : "new");
  cells.push(`${Math.round(median)} ${unit(name)}`);
  if (before) cells.push(old ? `${median > old.median ? "+" : ""}${Math.round((median / old.median - 1) * 100)}%` : "");
  return [...cells, `${Math.round(slow)} ${unit(name)}`, count];
});
const header = ["", ...(before ? ["Before", "After", "Change"] : ["Median"]), "Slow end (90th percentile)", "Samples"];
const table = [header, header.map((_, i) => (i ? "---:" : "---")), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");

// Where the time goes in repeat calls, which are what people wait for most.
const repeats = current.samples.filter((sample) => sample.phases && !/first call|Server/.test(sample.name));
const phases = [...new Set(repeats.flatMap((sample) => Object.keys(sample.phases)))]
  .map((phase) => [phase, repeats.reduce((sum, sample) => sum + (sample.phases[phase] ?? 0), 0) / repeats.length])
  .sort((a, b) => b[1] - a[1]);
const breakdown = ["| Average repeat call | Time |", "| --- | ---: |", ...phases.map(([phase, ms]) => `| ${phase} | ${Math.round(ms)} ms |`)].join("\n");

const setup = `Stand-in sites with a ${NETWORK_MS} ms delay on every answer. Node ${process.version}, ${process.platform}, ${cpus().length} cores.`;
const markdown = `## Speed\n\n${table}\n\n${breakdown}\n\n${setup}\n`;
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "summary.md"), markdown);
writeFileSync(join(out, "results.json"), JSON.stringify(results.map(({ root, samples }) => ({ root, samples }))));
writeFileSync(join(out, "profile.cpuprofile"), JSON.stringify(current.cpu));
writeFileSync(join(out, "report.html"), htmlReport({ samples: current.samples, cpu: current.cpu, rows: [header, ...rows], phases, setup }));
console.log(markdown);
process.exit(0);
