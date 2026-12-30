import { toIso } from "./dates.js";
import { getPage } from "./direct.js";
import { SignInRequired, UntError } from "./errors.js";
import { parseHtml } from "./html.js";
import { openPage } from "./open.js";
import { accountsOnMenu, continueFront, rememberFront } from "./meal-plan-csv.js";

const HOME = "https://mealplans.unt.edu";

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

const isIncomplete = ({ balance, transactions }) =>
  balance === null || transactions.some(({ when, amount }) => !when || amount === null);

export const mealPlan = {
  name: "UNT Meal Plans",
  url: `${HOME}/login.php?cid=338`,
  // Where a saved login may be filled in, and the names of the fields there.
  login: { origin: "https://sso.unt.edu", user: "j_username", password: "j_password", button: 'button[name="_eventId_proceed"]' },
  // The login page asks for the password every time, even during a session.
  reopen: true,
  checkDirect: true,
  readDirectly: async (http, { address, plans }) => {
    const continued = await continueFront(http, address, plans);
    if (continued) return continued;
    const html = await getPage(http, mealPlan.name, address);
    const accounts = readAccounts(html);
    if (!accounts.length || accounts.some(isIncomplete)) {
      throw new SignInRequired("UNT Meal Plans needs a sign-in.");
    }
    rememberFront(plans, html, accounts);
    return accounts;
  },
  // The site takes several seconds for the first of each of these after a sign-in. Later reads
  // wait for the balance, but only the history needs the menu.
  afterSignIn: async (http, { address, plans }) => {
    await mealPlan.readDirectly(http, { address, plans });
    accountsOnMenu(plans, address, (url) => getPage(http, mealPlan.name, url));
  },
  createReader: (last, plans = new Map()) => {
    let openedLogin = false;
    return async (page) => {
      const url = new URL(page.url());
      if (url.origin !== HOME || url.pathname !== "/index.php") return null;
      // The balances are part of the page itself, so its images and scripts don't matter.
      await page.waitForLoadState("domcontentloaded");
      const html = await page.content();
      const accounts = readAccounts(html);
      if (!accounts.length) {
        // Once the session ends, this page shows a login link in place of the balances.
        if (!openedLogin && (await page.locator('a[href*="login.php"]').count())) {
          openedLogin = true;
          await openPage(page, mealPlan.url);
        }
        return null;
      }
      if (accounts.every((account) => account.balance === null)) {
        throw new UntError("UNT Meal Plans opened, but no balance could be found on the page. The page may have changed.");
      }
      if (accounts.some(isIncomplete)) {
        return accounts.map((account) => (isIncomplete(account) ? { ...account, problem: "Part of this account could not be read. The page may have changed." } : account));
      }
      rememberFront(plans, html, accounts);
      return accounts;
    };
  },
};
