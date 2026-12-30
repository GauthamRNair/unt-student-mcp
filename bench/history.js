// Times every call on several versions with the same delays, for a graph of how the speed changed.
// node bench/history.js OUTPUT NAME=FOLDER...
import { writeFileSync } from "node:fs";
import { measure } from "./measure.js";

const [output, ...versions] = process.argv.slice(2);
const results = [];
for (const entry of versions) {
  const [name, folder] = entry.split("=");
  for (const network of ["india", "us"]) {
    const { samples } = await measure(folder, { network, repeats: 5, onlyLive: true });
    const times = {};
    for (const { name: call, ms } of samples) if (ms) (times[call] ??= []).push(Math.round(ms));
    // The first call after a sign-in may still be learning, so it is left out of the averages.
    const calls = Object.fromEntries(Object.entries(times).map(([call, all]) => [call, all.length > 1 ? all.slice(1) : all]));
    results.push({ name, network, calls });
    console.log(name, network, JSON.stringify(calls));
    writeFileSync(output, JSON.stringify(results));
  }
}
process.exit(0);
