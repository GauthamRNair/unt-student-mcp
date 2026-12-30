import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canvas, listCourses } from "../src/canvas.js";
import { mealPlan } from "../src/meal-plan.js";
import { powershell } from "../src/powershell.js";
import { SavedLogin, windowsVault } from "../src/saved-login.js";
import { classSchedule } from "../src/schedule.js";
import { Store } from "../src/store.js";
import { setup } from "./helpers/setup.js";

const nobody = async () => {};

async function saved(t, password = "secret-login", options = {}) {
  const folder = mkdtempSync(join(tmpdir(), "unt-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  let kept = null;
  const vault = {
    ask: async () => Boolean((kept = { user: "student", password })),
    read: async () => kept,
    remove: async () => (kept = null),
  };
  const open = () => new SavedLogin({ vault, store: new Store("saved-login.json", folder), ...options });
  await open().save();
  return { open, folder, vault };
}

test("a saved login signs in to both sites, and is sent once to each", async (t) => {
  const { open, folder } = await saved(t);
  const { session, unt, windows } = setup(t, { login: open(), onWindow: nobody });
  assert.equal((await session.read(mealPlan)).length, 2);
  assert.equal((await session.read(classSchedule)).classes.length, 2);
  assert.equal(windows.length, 0);
  assert.deepEqual(unt.logins.map(({ host }) => host), ["sso.unt.edu", "my.unt.edu"]);
  for (const file of readdirSync(folder)) assert.doesNotMatch(readFileSync(join(folder, file), "utf8"), /secret-login|student/);
});

for (const source of [mealPlan, classSchedule]) {
  test(`${source.name}: a rejected login is tried once, even after a restart`, async (t) => {
    const { open } = await saved(t, "wrong");
    const first = setup(t, { login: open(), onWindow: nobody });
    await assert.rejects(first.session.read(source), (error) => {
      assert.match(error.message, /isn't signed in.*won't be tried again.*--save-login.*sign_in/);
      assert.doesNotMatch(error.message, /wrong|student/);
      return true;
    });
    await assert.rejects(first.session.read(source), /won't be tried again/);
    assert.equal(first.unt.logins.length, 1);
    assert.equal(first.windows.length, 0);

    const second = setup(t, { login: open() });
    await assert.rejects(second.session.read(source), /won't be tried again/);
    await second.session.signIn(source);
    assert.ok(await second.session.read(source));
    assert.equal(second.windows.length, 1);
    assert.deepEqual(second.unt.logins.map(({ password }) => password), ["secret"]);
    // Signing in by hand says nothing about the saved login.
    assert.equal(await open().load(), null);
    await open().save();
    assert.ok(await open().load());
  });
}

test("a site that asks again after signing in doesn't get the login twice", async (t) => {
  const { open } = await saved(t);
  const { session, unt } = setup(t, { site: { loop: true }, login: open(), onWindow: nobody });
  await assert.rejects(session.read(mealPlan), /asked for the sign-in again/);
  assert.equal(unt.logins.length, 1);
  assert.equal(await open().load(), null);
});

test("Duo is approved on the phone, without a window", async (t) => {
  const { open } = await saved(t);
  const pages = [];
  const { session, unt, windows } = setup(t, { site: { duo: true }, login: open(), sayApproveAfter: 100, onHidden: (page) => pages.push(page) });
  await assert.rejects(session.read(mealPlan), /approve the sign-in, usually with a Duo request on their phone.*call this tool again/);
  await pages.at(-1).getByText("Approve").click();
  assert.equal((await session.read(mealPlan)).length, 2);
  // Once without a browser, where Duo shows that the login was right, and then in the hidden one.
  assert.equal(unt.logins.length, 2);
  assert.equal(windows.length, 0);
  assert.ok(await open().load());
});

test("the login isn't sent from a page that isn't the usual one", async (t) => {
  const { open } = await saved(t);
  const elsewhere = '<form method="post" action="https://example.com/"><input name="j_username"><input type="password" name="j_password"><button name="_eventId_proceed">Sign in</button></form>';
  const { session, unt } = setup(t, { site: { ssoForm: elsewhere }, login: open(), onWindow: nobody });
  await assert.rejects(session.read(mealPlan), /a page this server doesn't know.*sign_in/);
  assert.deepEqual(unt.logins, []);
  assert.equal(unt.visited.some((address) => address.startsWith("example.com")), false);
});

test("Canvas never gets the login of the other sites", async (t) => {
  const { open } = await saved(t);
  const { session, unt } = setup(t, { login: open(), asks: true });
  assert.ok((await session.read(canvas(listCourses))).result.length);
  assert.ok(unt.logins.every(({ password }) => password === "secret"));
});

test("a sign-in that didn't finish is tried again after an hour", async (t) => {
  let now = 1e12;
  const { open, vault } = await saved(t, "secret-login", { now: () => now });
  await open().trying();
  const login = open();
  assert.equal(await login.load(), null);
  assert.match(login.note, /isn't used for an hour/);
  now += 61 * 60_000;
  assert.ok(await open().load());
  await open().forget();
  assert.equal(await vault.read(), null);
  assert.equal(await open().load(), null);
});

test("without a saved login, a window opens only when it is asked for, and the vault isn't opened", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "unt-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const vault = { read: () => assert.fail("opened the vault") };
  const { session, windows } = setup(t, { login: new SavedLogin({ vault, store: new Store("saved-login.json", folder) }) });
  await assert.rejects(session.read(mealPlan), /isn't signed in.*call sign_in with site "meal_plan".*--save-login/);
  assert.equal(windows.length, 0);
  await session.signIn(mealPlan);
  assert.equal((await session.read(mealPlan)).length, 2);
  assert.equal(windows.length, 1);
});

test("Windows Credential Manager keeps the login", { skip: process.platform !== "win32" }, async (t) => {
  const vault = windowsVault("unt-student-mcp-test");
  t.after(() => vault.remove());
  await vault.remove();
  assert.equal(await vault.read(), null);
  // The same call as after the dialog, with a made-up login.
  await vault.write("student", "pass wörd'$1");
  assert.deepEqual(await vault.read(), { user: "student", password: "pass wörd'$1" });
  await assert.rejects(powershell("throw 'secret'"), (error) => !error.message.includes("secret"));
});

test("other systems say that a login can't be saved, and start as usual", { skip: process.platform === "win32" }, () => {
  const run = (flag) => spawnSync(process.execPath, ["src/index.js", flag], { encoding: "utf8" });
  const { status, stderr } = run("--save-login");
  assert.equal(status, 1);
  assert.match(stderr, /only works on Windows/);
  assert.equal(run("--version").status, 0);
});
