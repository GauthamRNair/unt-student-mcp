import { toIso } from "./dates.js";
import { UntError } from "./errors.js";

const HOME = "https://mealplans.unt.edu";

// Runs in the page.
function readAccounts() {
  const text = (element) => {
    if (!element) return "";
    const copy = element.cloneNode(true);
    // The amount cell also holds a hidden running balance.
    copy.querySelectorAll(".sr-only, div").forEach((child) => child.remove());
    return copy.textContent.replace(/\s+/g, " ").trim();
  };
  const amount = (value) => {
    if (/unlimited/i.test(value)) return "Unlimited";
    const match = /-?\$?\d[\d,]*(\.\d+)?/.exec(value);
    return match ? Number(match[0].replace(/[$,]/g, "")) : null;
  };

  const accounts = [];
  let current = null;
  for (const element of document.querySelectorAll("h3.table-heading, table")) {
    if (element.matches("h3")) {
      current = { name: text(element), balance: null, transactions: [], filled: false };
      accounts.push(current);
      continue;
    }
    if (!current || current.filled) continue;
    current.filled = true;
    for (const row of element.querySelectorAll("tbody tr")) {
      const description = text(row.querySelector(".jsa_desc"));
      const value = amount(text(row.querySelector(".jsa_amount")));
      if (/^current balance$/i.test(description)) current.balance = value;
      else if (description) {
        current.transactions.push({ when: text(row.querySelector(".jsa_month")), description, amount: value });
      }
    }
  }
  return accounts.map(({ filled, ...account }) => account);
}

export const mealPlan = {
  name: "UNT Meal Plans",
  url: `${HOME}/login.php?cid=338`,
  // The login page asks for the password every time, even during a session.
  reopen: true,
  createReader: () => {
    let openedLogin = false;
    return async (page) => {
      const url = new URL(page.url());
      if (url.origin !== HOME || url.pathname !== "/index.php") return null;
      await page.waitForLoadState("load");
      const accounts = await page.evaluate(readAccounts);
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
      return accounts.map((account) => ({
        ...account,
        transactions: account.transactions.map((t) => ({ ...t, when: toIso(t.when) })),
      }));
    };
  },
};
