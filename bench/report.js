const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const COLORS = {
  "Start browser": "#4269d0",
  "Open blank page": "#6cc5b0",
  "Load pages": "#efb118",
  "Pause between checks": "#ff725c",
  "Read page or API": "#3ca951",
  "Copy cookies": "#a463f2",
  "Close browser": "#9c6b4e",
};

function timeline(sample) {
  const lanes = Object.keys(COLORS).filter((phase) => sample.timeline.some((span) => span.phase === phase));
  const percent = (ms) => ((ms / sample.ms) * 100).toFixed(2);
  const rows = lanes.map((phase) => {
    const bars = sample.timeline
      .filter((span) => span.phase === phase)
      .map(({ start, end }) => {
        const label = `${phase}: ${Math.round(end - start)} ms`;
        return `<i title="${label}" style="left:${percent(start)}%;width:max(1px,${percent(end - start)}%);background:${COLORS[phase]}"></i>`;
      });
    return `<div class="lane"><span>${phase}</span><div>${bars.join("")}</div></div>`;
  });
  return `<h3>${escape(sample.name)}: ${Math.round(sample.ms)} ms</h3>${rows.join("")}`;
}

// Turns a V8 CPU profile into nested boxes. Idle time is left out.
function flameGraph(cpu) {
  const nodes = new Map(cpu.nodes.map((node) => [node.id, { ...node, self: 0 }]));
  cpu.samples.forEach((id, i) => (nodes.get(id).self += cpu.timeDeltas[i] / 1000));
  const skipped = new Set(["(idle)", "(program)"]);
  const build = (node) => {
    const children = (node.children ?? []).map((id) => build(nodes.get(id))).filter(Boolean);
    const total = node.self + children.reduce((sum, child) => sum + child.total, 0);
    if (skipped.has(node.callFrame.functionName) || total < 0.3) return null;
    const { functionName, url, lineNumber } = node.callFrame;
    const file = url.split("/node_modules/").pop().split("/").slice(-3).join("/");
    return { name: functionName || "(anonymous)", file: file && `${file}:${lineNumber + 1}`, ours: /\/src\/[\w-]+\.js$/.test(url) && !url.includes("node_modules"), total, children };
  };
  const root = build(nodes.get(cpu.nodes[0].id));
  if (!root) return "<p>No measurable CPU time.</p>";
  const draw = (box, parent) => {
    const label = `${box.name} ${box.file} ${box.total.toFixed(1)} ms`;
    const inner = box.children.sort((a, b) => b.total - a.total).map((child) => draw(child, box.total)).join("");
    return `<div class="box" style="width:${((box.total / parent) * 100).toFixed(2)}%"><b class="${box.ours ? "ours" : ""}" title="${escape(label)}">${escape(box.name)}</b><div class="row">${inner}</div></div>`;
  };
  return `<p>${Math.round(root.total)} ms of CPU time over all repeat calls, including a little from the test itself. Each box sits on the one that called it, and wider means more time. Darker boxes are this project's code. Hover for details.</p><div class="flame">${draw(root, root.total)}</div>`;
}

export function htmlReport({ samples, cpu, rows, phases, setup }) {
  const [header, ...body] = rows;
  const table = `<table><tr>${header.map((cell) => `<th>${escape(cell)}</th>`).join("")}</tr>${body
    .map((row) => `<tr>${row.map((cell) => `<td>${escape(cell)}</td>`).join("")}</tr>`)
    .join("")}</table>`;
  const total = phases.reduce((sum, [, ms]) => sum + ms, 0);
  const breakdown = phases
    .map(([phase, ms]) => `<div class="lane"><span>${phase}</span><div><i style="left:0;width:${((ms / total) * 100).toFixed(1)}%;background:${COLORS[phase] ?? "#888"}"></i><em>${Math.round(ms)} ms</em></div></div>`)
    .join("");
  const latest = (name) => samples.filter((sample) => sample.name === name).at(-1);
  const examples = ["Canvas: first call", "get_assignments", "get_meal_plan", "get_class_schedule"].map(latest).filter(Boolean);
  return `<!DOCTYPE html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>UNT Student MCP speed</title>
<style>
  :root { color-scheme: light dark; --line: light-dark(#ddd, #444); --box: light-dark(#f7d9a8, #6b4e1f); --ours: light-dark(#f0963a, #c46a12); }
  body { font: 15px/1.5 system-ui, sans-serif; max-width: 1000px; margin: 2rem auto; padding: 0 1rem; background: light-dark(#fff, #181818); color: light-dark(#222, #eee); }
  table { border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th, td { padding: .3rem .8rem; border-bottom: 1px solid var(--line); text-align: right; }
  th:first-child, td:first-child { text-align: left; }
  .lane { display: flex; align-items: center; margin: 3px 0; }
  .lane span { width: 11rem; flex: none; font-size: 13px; }
  .lane div { position: relative; height: 18px; flex: 1; background: light-dark(#f3f3f3, #262626); }
  .lane i { position: absolute; top: 0; bottom: 0; }
  .lane em { position: absolute; right: 6px; font-size: 12px; font-style: normal; }
  .flame { overflow-x: auto; }
  .box { flex: none; min-width: 0; display: flex; flex-direction: column-reverse; }
  .box b { display: block; flex: none; height: 17px; overflow: hidden; white-space: nowrap; font: 11px/17px ui-monospace, monospace; padding-left: 2px; background: var(--box); border: solid light-dark(#fff, #181818); border-width: 0 1px 1px 0; box-sizing: border-box; }
  .box b.ours { background: var(--ours); }
  .row { display: flex; align-items: flex-end; }
</style>
<h1>UNT Student MCP speed</h1><p>${escape(setup)}</p>${table}
<h2>Where an average repeat call goes</h2>${breakdown}
<h2>Timelines</h2>${examples.map(timeline).join("")}
<h2>Flame graph</h2>${flameGraph(cpu)}
</html>
`;
}
