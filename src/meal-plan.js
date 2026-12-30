import { toIso } from "./dates.js";
import { SignInRequired, UntError } from "./errors.js";
import { parseHtml } from "./html.js";

const HOME = "https://mealplans.unt.edu";
const REQUEST_MS = 15_000;

function toAmount(value) {
  if (/unlimited/i.test(value)) return "Unlimited";
  const match = /-?\$?\d[\d,]*(\.\d+)?/.exec(value);
  return match ? Number(match[0].replace(/[$,]/g, "")) : null;
}

/** The accounts on the front page, with their balances and latest transactions. */
export function readAccounts(html) {
  // The amount cell also holds a hidden running balance.
  const hidden = (element) => element.tag === "div" || element.hasClass("sr-only");
  const text = (element) => element?.text(hidden) ?? "";
  const accounts = [];
  let current = null;
  const parts = parseHtml(html).all((e) => e.tag === "table" || (e.tag === "h3" && e.hasClass("table-heading")));
  for (const element of parts) {
    if (element.tag === "h3") {
      current = { name: text(element), balance: null, transactions: [] };
      accounts.push(current);
      continue;
    }
    // Only the first table after a heading belongs to it.
    const account = current;
    current = null;
    if (!account) continue;
    const headings = new Set(element.all("thead").flatMap((head) => head.all("tr")));
    for (const row of element.all("tr").filter((r) => !headings.has(r))) {
      const cell = (name) => text(row.first((e) => e.hasClass(name)));
      const description = cell("jsa_desc");
      const amount = toAmount(cell("jsa_amount"));
      if (/^current balance$/i.test(description)) account.balance = amount;
      else if (description) account.transactions.push({ when: toIso(cell("jsa_month")), description, amount });
    }
  }
  return accounts;
}

/**
 * Requests one of the site's pages without a browser. Anything unusual is left to the
 * browser, which can follow it or explain it.
 */
export async function getDirectly(http, address) {
  try {
    const response = await http.get(address, { headers: { Accept: "text/html" }, timeout: REQUEST_MS, maxRedirects: 0 });
    const html = await response.text();
    const status = response.status();
    await response.dispose();
    if (status === 200) return html;
  } catch {
    // The original error can quote the session cookies.
  }
  throw new SignInRequired("UNT Meal Plans has to be opened in the browser.");
}

export const mealPlan = {
  name: "UNT Meal Plans",
  url: `${HOME}/login.php?cid=338`,
  // The login page asks for the password every time, even during a session.
  reopen: true,
  checkDirect: true,
  readDirectly: async (http, { address }) => {
    const accounts = readAccounts(await getDirectly(http, address));
    if (!accounts.length || accounts.every((account) => account.balance === null)) {
      throw new SignInRequired("UNT Meal Plans needs a sign-in.");
    }
    return accounts;
  },
  createReader: () => {
    let openedLogin = false;
    return async (page) => {
      const url = new URL(page.url());
      if (url.origin !== HOME || url.pathname !== "/index.php") return null;
      // The balances are part of the page itself, so its images and scripts don't matter.
      await page.waitForLoadState("domcontentloaded");
      const accounts = readAccounts(await page.content());
      if (!accounts.length) {
        // Once the session ends, this page shows a login link in place of the balances.
        if (!openedLogin && (await page.locator('a[href*="login.php"]').count())) {
          openedLogin = true;
          await page.goto(mealPlan.url, { waitUntil: "domcontentloaded" });
        }
        return null;
      }
      if (accounts.every((account) => account.balance === null)) {
        throw new UntError("UNT Meal Plans opened, but no balance could be found on the page. The page may have changed.");
      }
      return accounts;
    };
  },
};
