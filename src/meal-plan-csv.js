import { addDays, today } from "./dates.js";
import { getPage } from "./direct.js";
import { parseHtml } from "./html.js";

// The CSV of a statement is much faster than its page, but doesn't say what the balance was at
// the start. So it is used only to continue a list that was read from the page before: every
// transaction in that list has to be there again, and each new one has to add up from it.

const CHECKED_MS = 60 * 60_000;
const MAX_CHECKED = 20;
/** The Flex account's number on the site, for when no page mentions one. */
export const USUAL_ACCOUNT = "4";

export const cents = (amount) => Math.round(amount * 100);

/** The account numbers a page mentions in its links, forms or scripts. */
export function accountsIn(html) {
  const mentioned = [...html.matchAll(/\bacct(?:=|%3d|["']?\s*[:=,]\s*["']?)(\d{1,4})\b/gi)].map((match) => match[1]);
  const fields = parseHtml(html).all((e) => e.attributes.name === "acct");
  const listed = fields.flatMap((field) => [field, ...field.all("option")]).map((e) => e.attributes.value ?? "");
  return [...new Set([...mentioned, ...listed.filter((value) => /^\d{1,4}$/.test(value))])];
}

/** The address of one of the site's pages, with the session from the address of the front page. */
export function planAddress(front, path, query) {
  const session = new URL(front).searchParams;
  const url = new URL(path, front);
  const params = { cid: session.get("cid") ?? "338", skey: session.get("skey") ?? "", ...query };
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url.href;
}

/** The transactions in a statement's CSV, or null if the text isn't one that can be read completely. */
export function parseStatementCsv(text) {
  const [header, ...lines] = text.replace(/^\ufeff/, "").trim().split(/\r?\n/);
  if (!/^"?date"?,"?description"?,"?amount"?,"?balance"?$/i.test(header)) return null;
  const transactions = lines.map((line) => {
    const cells = [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^",]*))(?=,|$)/g)].map(([, quoted, plain]) =>
      (quoted?.replaceAll('""', '"') ?? plain).replace(/\s+/g, " ").trim()
    );
    const [when, description, ...amounts] = cells;
    const [amount, balance_after] = amounts.map((value) => (/^-?\$?-?[\d,]+(\.\d+)?$/.test(value) ? Number(value.replace(/[$,]/g, "")) : NaN));
    const time = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2})?$/.exec(when);
    if (cells.length !== 4 || !time || Number.isNaN(amount) || Number.isNaN(balance_after)) return null;
    return { when: `${time[1]}T${time[2]}`, description, amount, balance_after };
  });
  return transactions.includes(null) ? null : transactions;
}

const isSame = (a, b) =>
  a.when === b.when && a.description === b.description && cents(a.amount) === cents(b.amount) && (b.balance_after === undefined || cents(a.balance_after) === cents(b.balance_after));

/**
 * How many transactions in `list` are newer than all of `checked`, or null if `checked` isn't
 * in there in one piece or a balance doesn't follow from the one before. Newest first.
 */
export function countNew(list, checked) {
  const adds = (t, i) => i === list.length - 1 || cents(list[i + 1].balance_after) + cents(t.amount) === cents(t.balance_after);
  if (!checked.length || !list.every(adds)) return null;
  for (let k = 0; k + checked.length <= list.length; k++) {
    if (checked.every((t, i) => isSame(list[k + i], t))) return k;
  }
  return null;
}

/** Requests the CSV of one account. Resolves to null if it can't be used. */
export async function readCsv(http, front, { acct, start, end }) {
  // One day more, in case the site leaves out the last day.
  const query = { format: "csv", startdate: start, enddate: addDays(end, 1), acct };
  const text = await getPage(http, "UNT Meal Plans", planAddress(front, "statementdetail.php", query)).catch(() => null);
  return text === null ? null : parseStatementCsv(text);
}

const MENU = "statement menu";

/**
 * The account numbers on the statement menu, which takes the site several seconds. It is read
 * once an hour for each sign-in, and reads at the same time share one request. Resolves to an
 * empty list if the menu can't be read, and then the next read asks again.
 */
export async function accountsOnMenu(memory, front, get) {
  const known = memory.get(MENU);
  if (known?.front === front && Date.now() - known.readAt < CHECKED_MS) {
    const ids = await known.ids;
    if (ids) return ids;
  }
  const ids = get(planAddress(front, "statementnew.php", {})).then(accountsIn, () => null);
  const entry = { front, ids, readAt: Date.now() };
  memory.set(MENU, entry);
  const found = await ids;
  if (!found && memory.get(MENU) === entry) memory.delete(MENU);
  return found ?? [];
}

/** Remembers a list that was read from the page. `memory` is emptied when the user signs out. */
export function remember(memory, key, value) {
  const checked = memory.get("checked statements") ?? new Map();
  memory.set("checked statements", checked);
  checked.delete(key);
  checked.set(key, { ...value, checkedAt: Date.now() });
  if (checked.size > MAX_CHECKED) checked.delete(checked.keys().next().value);
}

/** What was read from the page under this key within the last hour, or null. */
export function recall(memory, key) {
  const found = memory.get("checked statements")?.get(key);
  return found && Date.now() - found.checkedAt < CHECKED_MS ? found : null;
}

const FRONT = "front page";
// The front page shows this many. With fewer, there is no telling how many it would show next.
const SHOWN = 5;

/** Remembers the front page, if its only account is one the CSV can continue. */
export function rememberFront(memory, html, accounts) {
  memory.get("checked statements")?.delete(FRONT);
  const ids = accountsIn(html);
  // The real front page mentions none. A wrong guess can't match five purchases and the balance.
  if (!ids.length) ids.push(USUAL_ACCOUNT);
  const [account] = accounts;
  if (accounts.length !== 1 || ids.length !== 1 || typeof account.balance !== "number" || account.transactions.length < SHOWN) return;
  remember(memory, FRONT, { acct: ids[0], account });
}

/** The front page's accounts as of now, read from the CSV. Resolves to null if the page is needed. */
export async function continueFront(http, front, memory) {
  const { acct, account } = recall(memory, FRONT) ?? {};
  if (!account) return null;
  const { transactions } = account;
  const list = await readCsv(http, front, { acct, start: transactions.at(-1).when.slice(0, 10), end: today() });
  const added = list && countNew(list, transactions);
  if (!list || added === null || cents(list[added].balance_after) !== cents(account.balance)) {
    memory.get("checked statements")?.delete(FRONT);
    return null;
  }
  const latest = list.slice(0, transactions.length).map(({ balance_after, ...transaction }) => transaction);
  return [{ ...account, balance: list[0].balance_after, transactions: latest }];
}
