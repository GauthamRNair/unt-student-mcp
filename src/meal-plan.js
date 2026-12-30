import { toIso } from "./dates.js";
import { getPage } from "./direct.js";
import { SignInRequired, UntError } from "./errors.js";
import { parseHtml } from "./html.js";
import { openPage } from "./open.js";
import { formWith, targetOf, walk } from "./plain-sign-in.js";
import { continueFront, rememberFront } from "./meal-plan-csv.js";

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

const SSO = "https://sso.unt.edu";
const MAX_CHECKS = 10;
const CHECK_AGAIN_MS = 1000;

/**
 * Signs in with plain requests, the way the pages do it: UNT's sign-in, then a page that waits
 * until the site has the balances. Resolves to the address of the balances, or to null as soon
 * as anything is different. The rest gives the saved login, and is told when it is sent and what
 * became of it.
 */
function signInDirectly(http, { login: savedLogin, sending, accepted, rejected, askedAgain }) {
  let sent = false;
  let through = false;
  let checks = 0;
  let front = null;
  const next = async (page) => {
    const { url, html, root } = page;
    if (url.origin === SSO) {
      if (through) return void (await askedAgain());
      const login = formWith(page, "j_password");
      if (login) {
        if (sent) return void (await rejected());
        if (login !== formWith(page, "j_username") || targetOf(page, login).origin !== SSO) return null;
        const { user, password } = await savedLogin();
        sent = true;
        await sending();
        return { form: login, extra: { j_username: user, j_password: password } };
      }
      const result = formWith(page, "SAMLResponse");
      if (result && sent) {
        through = true;
        await accepted();
      }
      // Before the login, a page that only checks what the browser can do.
      const form = result ?? (sent ? null : formWith(page, "shib_idp_ls_supported"));
      return form ? { form } : null;
    }
    if (url.pathname === "/login-check.php") {
      const status = root.first("message")?.text();
      if (status === "1") return { result: front };
      return status !== "-1" && ++checks < MAX_CHECKS ? { open: url.href, wait: CHECK_AGAIN_MS } : null;
    }
    // The addresses are in the page's script. Those without a key only lead back to the login.
    const [address, name] = /\/?(login|index)\.php\?skey=[^"'\s&]+[^"'\s]*/.exec(html) ?? [];
    if (name === "login") return url.searchParams.has("skey") ? null : { open: address };
    const check = /login-check\.php\?[^"'\s]*skey=[^"'\s&]+[^"'\s]*/.exec(html)?.[0];
    if (!address || !check) return null;
    front = new URL(address, url).href;
    return { open: check };
  };
  // Duo comes only after the password was right.
  const leaves = ({ host }) => (sent && host.endsWith(".duosecurity.com") ? accepted() : null);
  return walk(http, mealPlan.url, { origins: [SSO, HOME], next, leaves });
}

export const mealPlan = {
  name: "UNT Meal Plans",
  site: "meal_plan",
  url: `${HOME}/login.php?cid=338`,
  // Where a saved login may be filled in, and the names of the fields there.
  login: { origin: "https://sso.unt.edu", user: "j_username", password: "j_password", button: 'button[name="_eventId_proceed"]' },
  signInDirectly,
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
