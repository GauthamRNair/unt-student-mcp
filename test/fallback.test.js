// In its own file, so that it runs in a new process. A browser that was slow to start in
// another test would otherwise already be last in line here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { launchBrowser } from "../src/browser.js";

test("Edge is used when Chrome doesn't start, and is tried first after that", async (t) => {
  const custom = process.env.UNT_BROWSER;
  delete process.env.UNT_BROWSER;
  t.after(() => custom && (process.env.UNT_BROWSER = custom));
  const tried = [];
  const fake = {
    isConnected: () => false,
    newBrowserCDPSession: async () => ({
      send: async () => ({ processInfo: [{ type: "browser", id: 0 }] }),
    }),
  };
  t.mock.method(chromium, "launch", async ({ channel }) => {
    tried.push(channel);
    if (channel === "chrome") throw new Error("browserType.launch: Timeout 10000ms exceeded.");
    return fake;
  });
  assert.equal((await launchBrowser({ headless: true })).name, "msedge");
  assert.equal((await launchBrowser({ headless: true })).name, "msedge");
  assert.deepEqual(tried, ["chrome", "msedge", "msedge"]);
});
