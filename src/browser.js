import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { UntError } from "./errors.js";

// Uses a browser that is already installed, so there is nothing to download.
// Chrome has no build for Linux on ARM, so a Raspberry Pi uses its own Chromium.
const LINUX_CHROMIUM = ["/usr/bin/chromium", "/usr/bin/chromium-browser"];

function candidates() {
  const custom = process.env.UNT_BROWSER;
  if (custom) return [{ executablePath: custom }];
  const chromiums = process.platform === "linux" ? LINUX_CHROMIUM.filter((path) => existsSync(path)) : [];
  return [{ channel: "chrome" }, { channel: "msedge" }, ...chromiums.map((executablePath) => ({ executablePath }))];
}

// Chrome can take seconds to close, and sometimes never does. MCP clients force the
// server to quit sooner than that, which would leave Chrome running. Its profile is
// temporary, so ending the process loses nothing.
async function withFastClose(browser) {
  const devtools = await browser.newBrowserCDPSession();
  const { processInfo } = await devtools.send("SystemInfo.getProcessInfo");
  const { id } = processInfo.find((process) => process.type === "browser");
  return {
    newContext: (options) => browser.newContext(options),
    contexts: () => browser.contexts(),
    version: () => browser.version(),
    close: async () => {
      if (browser.isConnected()) process.kill(id, "SIGKILL");
    },
  };
}

export async function launchBrowser({ headless }) {
  if (!headless && process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw new UntError("Signing in to UNT needs a screen, and this computer doesn't have one available.");
  }
  for (const candidate of candidates()) {
    try {
      return await withFastClose(await chromium.launch({ ...candidate, headless, timeout: 20_000 }));
    } catch (error) {
      if (!/is not found at|executable doesn't exist|unsupported platform|is not supported on/i.test(error.message)) throw error;
    }
  }
  throw new UntError("No supported browser found. Install Chrome, Edge or Chromium, or set UNT_BROWSER to its path.");
}
