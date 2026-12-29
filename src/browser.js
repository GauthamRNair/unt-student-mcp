import { existsSync } from "node:fs";
import { chromium } from "playwright-core";

// Uses a browser that is already installed, so there is nothing to download.
// Chrome has no build for Linux on ARM, so a Raspberry Pi uses its own Chromium.
const LINUX_CHROMIUM = ["/usr/bin/chromium", "/usr/bin/chromium-browser"];

function candidates() {
  const custom = process.env.UNT_BROWSER;
  if (custom) return [{ executablePath: custom }];
  const chromiums = process.platform === "linux" ? LINUX_CHROMIUM.filter((path) => existsSync(path)) : [];
  return [{ channel: "chrome" }, { channel: "msedge" }, ...chromiums.map((executablePath) => ({ executablePath }))];
}

export async function launchBrowser({ headless }) {
  if (!headless && process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw new Error("Signing in to UNT needs a screen, and this computer doesn't have one available.");
  }
  for (const candidate of candidates()) {
    try {
      return await chromium.launch({ ...candidate, headless });
    } catch (error) {
      if (!/is not found at|executable doesn't exist|unsupported platform|is not supported on/i.test(error.message)) throw error;
    }
  }
  throw new Error("No supported browser found. Install Chrome, Edge or Chromium, or set UNT_BROWSER to its path.");
}
