import { setTimeout as sleep } from "node:timers/promises";

const FAILED_FAST = /ERR_(INTERNET|NAME|CONNECTION|NETWORK|ADDRESS|EMPTY_RESPONSE|SOCKET|TIMED_OUT)/;
const RETRY_AFTER_MS = [500, 2_000, 5_000];

/**
 * Opens an address, and tries again if the connection drops. A page that is only slow isn't
 * opened again, because that would start it over.
 */
export async function openPage(page, address, { timeout } = {}) {
  for (let tries = 0; ; tries++) {
    try {
      return await page.goto(address, { waitUntil: "domcontentloaded", timeout });
    } catch (error) {
      const wait = RETRY_AFTER_MS[tries];
      if (wait === undefined || page.isClosed() || !FAILED_FAST.test(error.message)) throw error;
      await sleep(wait);
    }
  }
}

const REASONS = [
  [/ERR_NAME/, "its address couldn't be looked up"],
  [/ERR_INTERNET/, "this computer is offline"],
  [/ERR_(CONNECTION_)?TIMED_OUT|Timeout \d+ms exceeded/, "it didn't answer in time"],
  [/ERR_CONNECTION_REFUSED/, "it refused the connection"],
  [/ERR_(CONNECTION|NETWORK|ADDRESS|EMPTY_RESPONSE|SOCKET)/, "the connection was dropped"],
  [/ERR_ABORTED/, "the page stopped loading"],
];

/** Says why a site couldn't be reached, or returns null if the error is about something else. */
export function whyUnreachable(message) {
  const reason = REASONS.find(([pattern]) => pattern.test(message))?.[1];
  const code = /ERR_[A-Z_]+/.exec(message)?.[0];
  return reason ? `${reason}${code ? ` (${code})` : ""}` : null;
}
