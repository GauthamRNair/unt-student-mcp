// Measures how long each real site keeps you signed in. You sign in once to each, then it runs by itself:
//   node test/lifetime.js                    checks after 15 and 30 minutes, then 1, 2 and 4 hours
//   node test/lifetime.js --minutes=5,10     waits these many minutes before each check instead
// Every check uses the session, which can extend it, so the waits show how long a session lasts unused.
// It never opens a second window for a site, and prints no private data.
import { setTimeout as sleep } from "node:timers/promises";
import { canvas } from "../src/canvas.js";
import { SignInRequired } from "../src/errors.js";
import { mealPlan } from "../src/meal-plan.js";
import { classSchedule } from "../src/schedule.js";
import { Session } from "../src/session.js";

const minutes = (process.argv[2]?.replace("--minutes=", "") ?? "15,30,60,120,240").split(",").map(Number);
if (!minutes.every((n) => n > 0)) {
  console.error("Usage: node test/lifetime.js [--minutes=15,30,60]");
  process.exit(1);
}

const session = new Session({ replyWithin: 6 * 60_000 });
const say = (text) => console.log(`${new Date().toLocaleTimeString()}  ${text}`);
const length = (n) => (n < 60 ? `${n} minutes` : `${n / 60} hour${n === 60 ? "" : "s"}`);

const sites = new Map();
for (const source of [canvas(async () => true), classSchedule, mealPlan]) {
  say(`${source.name}: sign in when the window opens`);
  try {
    await session.signIn(source);
    sites.set(source.name, { source, kept: 0 });
    say(`${source.name}: signed in`);
  } catch (error) {
    say(`${source.name}: left out. ${error.message}`);
  }
}

for (const wait of minutes) {
  if (![...sites.values()].some((site) => !site.ended)) break;
  say(`Next check in ${length(wait)}. Leave this window open and the computer awake.`);
  await sleep(wait * 60_000);
  for (const [name, site] of sites) {
    if (site.ended) continue;
    try {
      await session.read(site.source, { background: true });
      site.kept = wait;
      say(`${name}: still signed in after ${length(wait)} unused`);
    } catch (error) {
      if (error instanceof SignInRequired) {
        site.ended = wait;
        say(`${name}: signed out after ${length(wait)} unused`);
      } else {
        say(`${name}: couldn't tell. ${error.message}`);
      }
    }
  }
}

console.log("\nHow long a session lasts unused:");
for (const [name, { kept, ended }] of sites) {
  const least = kept ? `at least ${length(kept)}` : "not confirmed";
  console.log(`  ${name}: ${least}${ended ? `, but signed out after ${length(ended)}` : ""}`);
}
await session.signOut();
process.exit(0);
