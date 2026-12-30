import { addDays, toIso } from "./dates.js";
import { getPage } from "./direct.js";
import { SignInRequired, UntError } from "./errors.js";
import { parseHtml } from "./html.js";
import { mealPlan, readAccounts } from "./meal-plan.js";

const REQUEST_MS = 15_000;
// The Flex account's number on the site, for when no page mentions one.
const USUAL_ACCOUNT = "4";
// More than any student has. Keeps a page full of numbers from turning into many requests.
const MAX_ACCOUNTS = 6;

// Runs in the page, so the request carries the student's session.
async function fetchPage({ url, timeout }) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    return response.ok ? { html: await response.text() } : { failed: `HTTP ${response.status}` };
  } catch (error) {
    return { failed: error.name === "TimeoutError" ? "it took too long" : "a page didn't load" };
  }
}

/** The account numbers a page mentions in its links, forms or scripts. */
export function accountsIn(html) {
  const mentioned = [...html.matchAll(/\bacct(?:=|%3d|["']?\s*[:=,]\s*["']?)(\d{1,4})\b/gi)].map((match) => match[1]);
  const fields = parseHtml(html).all((e) => e.attributes.name === "acct");
  const listed = fields.flatMap((field) => [field, ...field.all("option")]).map((e) => e.attributes.value ?? "");
  return [...new Set([...mentioned, ...listed.filter((value) => /^\d{1,4}$/.test(value))])];
}

function readStatement(html) {
  const page = parseHtml(html);
  const all = page.text();
  return {
    name: /Account Name:\s*(.+?)\s*Account Number:/.exec(all)?.[1] ?? null,
    // The heading before it can run into the month without a space.
    from: /((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}, \d{4}) thru /.exec(all)?.[1] ?? null,
    current: /Current Balance:\s*(-?\$?-?\d[\d,]*(?:\.\d+)?)/.exec(all)?.[1] ?? null,
    opening: /beginning balance this period was:\s*(\S+)/.exec(all)?.[1] ?? null,
    closing: /ending balance is:\s*(\S+)/.exec(all)?.[1] ?? null,
    rows: page
      .all("tr")
      .map((row) => row.all("td").map((cell) => cell.text()))
      .filter((cells) => cells.length >= 3),
  };
}

/**
 * Reads the statement of every account. `front` is the page with the balances, and `get`
 * resolves to the HTML of an address. Accounts in `expected` are requested right away,
 * without waiting for the statement menu to list them.
 */
async function readStatements({ address, front, get, start, end, expected = [] }) {
  const session = new URL(address).searchParams;
  const open = async (path, query) => {
    const url = new URL(path, address);
    const params = { cid: session.get("cid") ?? "338", skey: session.get("skey") ?? "", ...query };
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    return get(url.href);
  };
  const requested = new Map();
  const statement = (acct) => {
    if (!requested.has(acct)) {
      // One day more, in case the site leaves out the last day.
      const answer = open("statementdetail.php", { startdate: start, enddate: addDays(end, 1), acct }).then(readStatement);
      answer.catch(() => {});
      requested.set(acct, answer);
    }
    return requested.get(acct);
  };

  expected.forEach(statement);
  // The front page may mention only some accounts, and the statement menu the rest.
  const [page, menu] = await Promise.all([front, open("statementnew.php", {}).catch(() => "")]);
  const ids = [...new Set([...accountsIn(page), ...accountsIn(menu)])].slice(0, MAX_ACCOUNTS);
  if (ids.length) {
    const found = (await Promise.all(ids.map(statement))).map((answer, i) => ({ id: ids[i], answer }));
    // A number that only looked like an account opens a page without a statement.
    const real = found.filter(({ answer }) => answer.name || answer.from);
    const used = real.length ? real : found;
    return { ids: used.map(({ id }) => id), statements: used.map(({ answer }) => answer) };
  }

  const usual = await statement(USUAL_ACCOUNT);
  const known = readAccounts(page).some(({ balance }) => typeof balance === "number" && balance === toNumber(usual.current));
  return known ? { ids: [USUAL_ACCOUNT], statements: [usual] } : { ids: [], statements: [] };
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

function toAnswer(statements, balances, period) {
  const accounts = toHistory(statements, period);
  const absent = balances.length - accounts.length;
  return { accounts, ...(absent > 0 && { note: `The site lists ${balances.length} balances, but only ${accounts.length} had a statement.` }) };
}

/** Every transaction from `start` to `end`, both included, for every account. */
export const mealPlanHistory = ({ start, end }) => ({
  ...mealPlan,
  checkDirect: false,
  readDirectly: async (http, { address, plans }) => {
    const get = (url) => getPage(http, mealPlan.name, url);
    const front = get(address);
    const reading = readStatements({ address, front, get, start, end, expected: plans.get("statements") });
    const [page, { ids, statements }] = await Promise.all([front, reading]);
    const balances = readAccounts(page);
    const answer = toAnswer(statements, balances, { start, end });
    // Balances that don't add up may mean that the browser sees more.
    if (!balances.length || !ids.length || answer.accounts.some((account) => !account.complete)) {
      throw new SignInRequired("UNT Meal Plans has to be opened in the browser.");
    }
    plans.set("statements", ids);
    return answer;
  },
  createReader: () => {
    const signedIn = mealPlan.createReader();
    return async (page) => {
      const balances = await signedIn(page);
      if (!balances) return null;
      const get = async (url) => {
        const { html, failed } = await page.evaluate(fetchPage, { url, timeout: REQUEST_MS });
        if (failed) throw new UntError(`Could not read the meal plan statement: ${failed}. Try again in a minute.`);
        return html;
      };
      const { statements } = await readStatements({ address: page.url(), front: page.content(), get, start, end });
      if (!statements.length) {
        throw new UntError("UNT Meal Plans opened, but no accounts could be found on the statement page. The page may have changed.");
      }
      return toAnswer(statements, balances, { start, end });
    };
  },
});
