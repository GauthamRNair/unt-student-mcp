import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { UntError } from "./errors.js";

// Uses a browser that is already installed, so there is nothing to download.
// Chrome has no build for Linux on ARM, so a Raspberry Pi uses its own Chromium.
const LINUX_CHROMIUM = ["/usr/bin/chromium", "/usr/bin/chromium-browser"];

const START_MS = 10_000;
// A small computer can need longer, so the last browser to try gets more time.
const LAST_START_MS = 20_000;

// Browsers that started but stopped responding. They are tried last from then on.
const stalled = new Set();
const nameOf = ({ channel, executablePath }) => channel ?? executablePath;

export const NO_RESPONSE =
  "The browser started but didn't respond. Restarting the computer may fix that. " +
  "To use a different browser, set UNT_BROWSER to its path.";

function candidates() {
  const custom = process.env.UNT_BROWSER;
  if (custom) return [{ executablePath: custom }];
  const chromiums = process.platform === "linux" ? LINUX_CHROMIUM.filter((path) => existsSync(path)) : [];
  return [{ channel: "chrome" }, { channel: "msedge" }, ...chromiums.map((executablePath) => ({ executablePath }))];
}

// Chrome can take seconds to close, and sometimes never does. MCP clients force the
// server to quit sooner than that, which would leave Chrome running. Its profile is
// temporary, so ending the process loses nothing.
async function withFastClose(browser, name) {
  const devtools = await browser.newBrowserCDPSession();
  const { processInfo } = await devtools.send("SystemInfo.getProcessInfo");
  const { id } = processInfo.find((process) => process.type === "browser");
  return {
    name,
    markStalled: () => stalled.add(name),
    newContext: (options) => browser.newContext(options),
    contexts: () => browser.contexts(),
    version: () => browser.version(),
    close: async () => {
      if (browser.isConnected()) process.kill(id, "SIGKILL");
    },
  };
}

/** Minimizes a sign-in window, or shows it again. It stays as it is if the browser can't do that. */
export async function showWindow(page, shown) {
  try {
    const devtools = await page.context().newCDPSession(page);
    const { windowId } = await devtools.send("Browser.getWindowForTarget");
    await devtools.send("Browser.setWindowBounds", { windowId, bounds: { windowState: shown ? "normal" : "minimized" } });
    if (shown) await page.bringToFront();
    await devtools.detach();
  } catch {}
}

/**
 * Opens `to` in place of a page that the site leads to, before that page is requested. Only the
 * first time, so a site that insists on the page gets its way. If the browser can't do that,
 * the page simply loads.
 */
export async function passOver(page, { path, to }) {
  try {
    const { origin } = new URL(to);
    const devtools = await page.context().newCDPSession(page);
    devtools.on("Fetch.requestPaused", ({ requestId }) => {
      const location = { name: "Location", value: to };
      devtools
        .send("Fetch.fulfillRequest", { requestId, responseCode: 302, responseHeaders: [location] })
        .catch(() => devtools.send("Fetch.continueRequest", { requestId }))
        .then(() => devtools.send("Fetch.disable"))
        .catch(() => {});
    });
    await devtools.send("Fetch.enable", { patterns: [{ urlPattern: `${origin}${path}*`, resourceType: "Document" }] });
  } catch {}
}

async function start(candidate, { headless, timeout }) {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ ...candidate, headless, timeout });
  const ready = await Promise.race([withFastClose(browser, nameOf(candidate)), sleep(timeout, null, { ref: false })]);
  if (ready) return ready;
  browser.close().catch(() => {});
  throw new Error(`Timeout ${timeout}ms exceeded.`);
}

/** Starts an installed browser, moving on to the next one if it is missing or doesn't respond. */
export async function launchBrowser({ headless }) {
  if (!headless && process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw new UntError("Signing in to UNT needs a screen, and this computer doesn't have one available.");
  }
  const isStalled = (candidate) => stalled.has(nameOf(candidate));
  const order = candidates().sort((a, b) => isStalled(a) - isStalled(b));
  let unresponsive = false;
  for (const candidate of order) {
    const timeout = candidate === order.at(-1) ? LAST_START_MS : START_MS;
    try {
      return await start(candidate, { headless, timeout });
    } catch (error) {
      if (/Timeout \d+ms exceeded/.test(error.message)) {
        unresponsive = true;
        stalled.add(nameOf(candidate));
      } else if (!/is not found at|executable doesn't exist|unsupported platform|is not supported on/i.test(error.message)) {
        throw error;
      }
    }
  }
  if (unresponsive) throw new UntError(NO_RESPONSE);
  throw new UntError("No supported browser found. Install Chrome, Edge or Chromium, or set UNT_BROWSER to its path.");
}
