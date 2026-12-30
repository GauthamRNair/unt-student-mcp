import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { isDate, monthsBefore, toIso, today } from "../src/dates.js";
import { accountsIn, mealPlanHistory, toHistory } from "../src/meal-plan-history.js";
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

test("later reads need no browser and request only the statements", async (t) => {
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
  assert.ok(unt.direct.slice(direct).every((path) => path.startsWith("/statementdetail.php")));
});

test("a statement that doesn't add up without a browser is read again in the browser", async (t) => {
  const { session, unt } = setup(t);
  await session.read(mealPlanHistory(period));
  unt.site.statement = ({ start, end }) => statement({ start, end, closing: "383.05", rows: flexRows.slice(1) });
  const pages = unt.visited.filter((path) => path.endsWith("/statementdetail.php")).length;
  const { accounts } = await session.read(mealPlanHistory(period));
  assert.equal(accounts[0].complete, false);
  assert.equal(unt.visited.filter((path) => path.endsWith("/statementdetail.php")).length - pages, 4);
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
  await assert.rejects(session.read(mealPlanHistory(period)), /no accounts could be found/);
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
