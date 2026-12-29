import { addDays, toIso } from "./dates.js";
import { UntError } from "./errors.js";
import { mealPlan } from "./meal-plan.js";

const REQUEST_MS = 15_000;

// Runs in the page. Reads the statement of every account through the site's own links.
async function readStatements({ start, end, timeout }) {
  const parse = (html) => new DOMParser().parseFromString(html, "text/html");
  const text = (element) => (element?.textContent ?? "").replace(/\s+/g, " ").trim();
  const session = new URLSearchParams(location.search);
  const open = async (path, query = {}) => {
    const url = new URL(path, location.href);
    const params = { cid: session.get("cid") ?? "338", skey: session.get("skey"), ...query };
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    const response = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parse(await response.text());
  };
  const accountsIn = (page) => {
    const linked = [...page.querySelectorAll('a[href*="acct="]')].map((a) => /[?&]acct=(\w+)/.exec(a.getAttribute("href"))?.[1]);
    const listed = [...page.querySelectorAll('select[name="acct"] option, input[name="acct"]')].map((field) => field.value);
    return [...new Set([...linked, ...listed])].filter(Boolean);
  };

  try {
    // The front page may link to only some accounts, and the statement menu to the rest.
    const menu = await open("statementnew.php").catch(() => null);
    const ids = [...new Set([...accountsIn(document), ...(menu ? accountsIn(menu) : [])])];
    return await Promise.all(
      ids.map(async (acct) => {
        const page = await open("statementdetail.php", { startdate: start, enddate: end, acct });
        const all = text(page.body);
        const rows = [...page.querySelectorAll("tr")]
          .map((row) => [...row.querySelectorAll("td")].map(text))
          .filter((cells) => cells.length >= 3);
        return {
          name: /Account Name:\s*(.+?)\s*Account Number:/.exec(all)?.[1] ?? null,
          // The heading before it can run into the month without a space.
          from: /((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}, \d{4}) thru /.exec(all)?.[1] ?? null,
          opening: /beginning balance this period was:\s*(\S+)/.exec(all)?.[1] ?? null,
          closing: /ending balance is:\s*(\S+)/.exec(all)?.[1] ?? null,
          rows,
        };
      })
    );
  } catch (error) {
    return { failed: error.name === "TimeoutError" ? "it took too long" : /^HTTP \d+$/.test(error.message) ? error.message : "a page didn't load" };
  }
}

const NUMBER = /-?\$?-?\d[\d,]*(?:\.\d+)?/;
const toNumber = (text) => {
  const match = NUMBER.exec(text ?? "");
  return match ? Number(match[0].replace(/[$,]/g, "")) : null;
};
const cents = (amount) => Math.round(amount * 100);

function toTransaction([when, description, amount, last]) {
  // The amount cell also holds the balance after the purchase, hidden on wide screens.
  const [own, balance] = amount.split(/Transaction Balance/i);
  return { when: toIso(when), description, amount: toNumber(own), balance_after: toNumber(balance ?? last) };
}

// Explains why a list can't be trusted to be complete, or returns null.
function findProblem({ opening, closing, from }, transactions, start) {
  if (from !== start) return "The site didn't show the period that was asked for.";
  if (transactions.some((t) => !/^\d{4}-\d{2}-\d{2}T/.test(t.when) || t.amount === null || t.balance_after === null)) {
    return "Some rows could not be read.";
  }
  if (opening === null || closing === null) return "The site didn't show the opening and closing balance to check against.";
  let balance = cents(opening);
  // The newest is listed first.
  for (const t of [...transactions].reverse()) {
    balance += cents(t.amount);
    if (balance !== cents(t.balance_after)) return `The balances don't add up at ${t.when}, so transactions may be missing.`;
  }
  return balance === cents(closing) ? null : "The balances don't add up to the closing balance, so transactions may be missing.";
}

export function toHistory(statements, { start, end }) {
  return statements.map(({ name, from, opening, closing, rows }) => {
    const transactions = rows.map(toTransaction);
    const summary = { opening: toNumber(opening), closing: toNumber(closing), from: toIso(from) };
    const problem = findProblem(summary, transactions, start);
    return {
      name,
      opening_balance: summary.opening,
      closing_balance: summary.closing,
      complete: problem === null,
      ...(problem && { problem }),
      transactions: transactions.filter((t) => !(t.when?.slice(0, 10) > end)),
    };
  });
}

/** Every transaction from `start` to `end`, both included, for every account. */
export const mealPlanHistory = ({ start, end }) => ({
  ...mealPlan,
  createReader: () => {
    const signedIn = mealPlan.createReader();
    return async (page) => {
      const balances = await signedIn(page);
      if (!balances) return null;
      // One day more, in case the site leaves out the last day.
      const statements = await page.evaluate(readStatements, { start, end: addDays(end, 1), timeout: REQUEST_MS });
      if (statements.failed) throw new UntError(`Could not read the meal plan statement: ${statements.failed}. Try again in a minute.`);
      if (!statements.length) {
        throw new UntError("UNT Meal Plans opened, but no accounts could be found on the statement page. The page may have changed.");
      }
      const accounts = toHistory(statements, { start, end });
      const absent = balances.length - accounts.length;
      return { accounts, ...(absent > 0 && { note: `The site lists ${balances.length} balances, but only ${accounts.length} had a statement.` }) };
    };
  },
});
