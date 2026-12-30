import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { isDate, monthsBefore, toIso, today } from "../src/dates.js";
import { accountsIn, countNew, parseStatementCsv } from "../src/meal-plan-csv.js";
import { mealPlanHistory, toHistory } from "../src/meal-plan-history.js";
import { createServer } from "../src/server.js";
import { flexRows, statement } from "./helpers/fake-unt.js";
import { setup } from "./helpers/setup.js";

const period = { start: "2030-01-01", end: "2030-03-31" };
const cells = (rows) => rows.map(([when, description, amount, balance]) => [when, description, `${amount}Transaction Balance${balance}`, balance]);
const flex = { name: "Flex MP", from: "January 01, 2030", opening: "0.00", closing: "383.05", rows: cells(flexRows) };
const check = (changes) => toHistory([{ ...flex, ...changes }], period)[0];

test("reads every account's transactions, with the balance after each", async (t) => {
  const { session, windows } = setup(t);
  const { accounts, note } = await session.read(mealPlanHistory(period));
  assert.deepEqual(accounts.map((account) => [account.name, account.complete, account.transactions.length]), [
    ["Flex MP", true, 3],
    ["Meal Swipes", true, 1],
  ]);
  assert.deepEqual(accounts[0].transactions[0], {
    when: "2030-03-02T07:47",
    description: "Example Cafe 02",
    amount: -4.95,
    balance_after: 383.05,
  });
  assert.equal(note, undefined);
  assert.equal(windows.length, 1);
});

test("a statement that doesn't add up is never called complete", () => {
  assert.equal(check({}).complete, true);
  const missingRow = check({ rows: flex.rows.toSpliced(1, 1) });
  assert.equal(missingRow.complete, false);
  assert.match(missingRow.problem, /don't add up at 2030-03-02T07:47/);
  assert.match(check({ rows: flex.rows.slice(1) }).problem, /closing balance/);
  assert.match(check({ rows: flex.rows.slice(0, 2) }).problem, /don't add up/);
  assert.match(check({ from: "February 01, 2030" }).problem, /period/);
  assert.match(check({ rows: [["Pending", "Example", "-1.00", ""], ...flex.rows] }).problem, /could not be read/);
  assert.match(check({ opening: null }).problem, /opening and closing/);
});

test("a period without transactions is complete and empty", () => {
  assert.deepEqual(check({ opening: "5.00", closing: "5.00", rows: [] }), {
    name: "Flex MP",
    opening_balance: 5,
    closing_balance: 5,
    complete: true,
    transactions: [],
  });
});

test("transactions after the last day asked for are left out", () => {
  const [account] = toHistory([flex], { ...period, end: "2030-03-01" });
  assert.deepEqual(account.transactions.map((t) => t.when), ["2030-03-01T12:05", "2030-02-26T18:48"]);
});

test("an account without a statement and an unknown page are reported", async (t) => {
  const { session, unt } = setup(t);
  const empty = { contentType: "text/html", body: "<p>Nothing here</p>" };
  unt.site.statementMenu = empty;
  const { accounts, note } = await session.read(mealPlanHistory(period));
  assert.equal(accounts.length, 1);
  assert.match(note, /2 balances, but only 1/);
  unt.site.statement = () => ({ ...empty, status: 500 });
  await assert.rejects(session.read(mealPlanHistory(period)), /HTTP 500/);
});

test("later reads need no browser and request only the CSV", async (t) => {
  const { session, unt } = setup(t);
  const read = () => session.read(mealPlanHistory(period));
  const first = await read();
  assert.deepEqual(await read(), first);
  unt.site.slow = 400;
  const start = Date.now();
  const direct = unt.direct.length;
  assert.deepEqual(await read(), first);
  assert.ok(Date.now() - start < 750, "steps of 400 ms ran one after another");
  assert.equal(unt.direct.length - direct, 2);
  assert.ok(unt.direct.slice(direct).every((path) => /^\/statementdetail\.php.*format=csv/.test(path)));
});

// Newest first, with the balance worked out from the oldest up.
const withBalances = (rows) => {
  let balance = 0;
  return rows
    .toReversed()
    .map(([when, what, amount]) => [when, what, amount.toFixed(2), (balance += amount).toFixed(2)])
    .toReversed();
};

test("the CSV brings in new transactions, but never replaces what the page showed", async (t) => {
  const { session, unt } = setup(t);
  let page = withBalances([["Mar 1, 2030 12:05PM", 'Example "Grill", North', -12], ["Feb 26, 2030 06:48PM", "Deposit", 400]]);
  let csv = null;
  unt.site.statement = (dates) => {
    const answer = statement({ ...dates, closing: page[0][3], rows: page });
    return csv ? { ...answer, csv: statement({ ...dates, closing: "", rows: csv }).csv } : answer;
  };
  const read = async () => (await session.read(mealPlanHistory(period))).accounts[0];
  const usedCsv = async () => {
    const before = unt.visited.filter((path) => path.endsWith("/statementdetail.php")).length;
    const account = await read();
    // Two accounts, so two requests when the CSV is enough.
    return [account, unt.visited.filter((path) => path.endsWith("/statementdetail.php")).length - before === 2];
  };
  assert.equal((await read()).transactions[0].description, 'Example "Grill", North');
  page = withBalances([["Mar 2, 2030 07:47AM", "Example Cafe", -5], ...page.map(([when, what, amount]) => [when, what, Number(amount)])]);
  const [account, fast] = await usedCsv();
  assert.equal(fast, true);
  assert.deepEqual(account.transactions.map((x) => x.balance_after), [383, 388, 400]);
  assert.deepEqual([account.complete, account.opening_balance, account.closing_balance], [true, 0, 383]);

  // A CSV with a gap, with less than the page had, or that isn't a CSV at all sends the reader back to the page.
  for (const bad of [page.toSpliced(1, 1), page.slice(0, 1), page.slice(0, 2)]) {
    csv = bad;
    const [again, wasFast] = await usedCsv();
    assert.equal(wasFast, false);
    assert.equal(again.transactions.length, 3);
    csv = null;
    await read();
  }
});

test("the CSV is read completely or not at all", () => {
  const header = "Date,Description,Amount,Balance";
  assert.deepEqual(parseStatementCsv(`\ufeff${header}\r\n2030-03-01 12:05:09,"Grill ""A"", North","-1,012.00",388.00\r\n`), [
    { when: "2030-03-01T12:05", description: 'Grill "A", North', amount: -1012, balance_after: 388 },
  ]);
  assert.deepEqual(parseStatementCsv(header), []);
  for (const line of ["2030-03-01,A,-1.00,5.00", "2030-03-01 12:05:09,A,-1.00", "2030-03-01 12:05:09,A,x,5.00", "2030-03-01 12:05:09,A,B,-1.00,5.00", '2030-03-01 12:05:09,"A,-1.00,5.00']) {
    assert.equal(parseStatementCsv(`${header}\n${line}`), null, line);
  }
  assert.equal(parseStatementCsv("<html>Log in</html>"), null);
  assert.equal(parseStatementCsv(""), null);
});

test("new transactions are counted only when the old ones are all there and the balances add up", () => {
  const list = withBalances([["c", "C", -1], ["b", "B", -2], ["a", "A", 10]]).map(([when, description, amount, balance]) => ({
    when, description, amount: Number(amount), balance_after: Number(balance),
  }));
  assert.equal(countNew(list, list), 0);
  assert.equal(countNew(list, list.slice(1)), 1);
  assert.equal(countNew(list, list.slice(1, 2)), 1);
  assert.equal(countNew(list.slice(1), list), null);
  assert.equal(countNew([list[0], list[2]], list.slice(2)), null);
  assert.equal(countNew(list, []), null);
});

test("a statement that doesn't add up without a browser is read again in the browser", async (t) => {
  const { session, unt } = setup(t);
  await session.read(mealPlanHistory(period));
  unt.site.statement = ({ start, end }) => statement({ start, end, closing: "383.05", rows: flexRows.slice(1) });
  const pages = unt.visited.filter((path) => path.endsWith("/statementdetail.php")).length;
  // Two accounts, each tried as a CSV, then as a page, then in the browser.
  const { accounts } = await session.read(mealPlanHistory(period));
  assert.equal(accounts[0].complete, false);
  assert.equal(unt.visited.filter((path) => path.endsWith("/statementdetail.php")).length - pages, 6);
});

test("account numbers are found in links, forms and scripts", () => {
  assert.deepEqual(accountsIn('<a href="x.php?cid=338&amp;acct=4">a</a> <a onclick="go(\'y.php?acct=7\')">b</a>'), ["4", "7"]);
  assert.deepEqual(accountsIn('<select name="acct"><option value="">All</option><option value="4">Flex</option></select>'), ["4"]);
  assert.deepEqual(accountsIn('<input type="hidden" name="acct" value="9">'), ["9"]);
  assert.deepEqual(accountsIn("<script>show({ acct: '12' })</script>"), ["12"]);
  assert.deepEqual(accountsIn("<p>Account 4, contact 7</p>"), []);
});

test("without any account number, the usual one is used only if its balance is on the front page", async (t) => {
  const { session, unt } = setup(t);
  const front = (balance) =>
    `<h3 class="table-heading">Flex</h3><table><tr><td class="jsa_desc">Current Balance</td><td class="jsa_amount">$${balance}</td></tr></table>`;
  unt.site.statementMenu = { contentType: "text/html", body: "<p>Choose an account</p>" };
  unt.site.mealPlan = front("383.05");
  const { accounts } = await session.read(mealPlanHistory(period));
  assert.deepEqual(accounts.map((account) => [account.name, account.complete]), [["Flex MP", true]]);
  unt.site.mealPlan = front("20.00");
  await assert.rejects(session.read(mealPlanHistory({ ...period, start: "2030-01-02" })), /no accounts could be found/);
});

test("the tool covers six months by default and can pick one account", async (t) => {
  const asked = [];
  const { session, unt } = setup(t);
  unt.site.statement = ({ start, end }) => {
    asked.push(start, end);
    return statement({ start, end, closing: "383.05", rows: flexRows });
  };
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  await createServer(session).connect(theirs);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(ours);
  t.after(() => client.close());
  const call = async (args) => (await client.callTool({ name: "get_meal_plan_history", arguments: args })).content[0].text;
  const all = JSON.parse(await call({}));
  assert.deepEqual([all.start, all.end], [monthsBefore(today(), 6), today()]);
  assert.ok(asked.includes(all.start));
  assert.equal(JSON.parse(await call({ account: "FLEX" })).accounts.length, 2);
  assert.deepEqual(JSON.parse(await call({ account: "swipes" })).account_names, ["Flex MP", "Flex MP"]);
  assert.match(await call({ start: "last week" }), /must look like/);
  assert.match(await call({ start: "2030-02-02", end: "2030-02-01" }), /must not be after/);
});

test("dates: long month names, month ends and invalid days", () => {
  assert.equal(toIso("Dec 7, 2030 07:47AM"), "2030-12-07T07:47");
  assert.equal(toIso("June 01, 2030"), "2030-06-01");
  assert.equal(toIso("Pending"), "Pending");
  assert.equal(monthsBefore("2030-08-31", 6), "2030-02-28");
  assert.equal(monthsBefore("2030-03-15", 6), "2029-09-15");
  assert.equal(isDate("2030-02-30"), false);
});
