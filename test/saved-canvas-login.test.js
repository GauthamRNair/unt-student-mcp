import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canvas, listCourses } from "../src/canvas.js";
import { mealPlan } from "../src/meal-plan.js";
import { SavedLogin } from "../src/saved-login.js";
import { Store } from "../src/store.js";
import { setup } from "./helpers/setup.js";

const EMAIL = "student@example.edu";
const nobody = async () => {};
const courses = canvas(listCourses);

// Leaves the sign-in to the hidden browser, as when a page isn't known.
const inBrowser = { ...courses, signInDirectly: async () => null };

async function saved(t, password = "secret-login") {
  const folder = mkdtempSync(join(tmpdir(), "unt-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const vault = { ask: async () => true, read: async () => ({ user: EMAIL, password }) };
  const open = () => new SavedLogin({ vault, store: new Store("saved-canvas-login.json", folder), flag: "--save-canvas-login" });
  await open().save();
  return open;
}

test("a saved login signs in to Canvas, and is sent once", async (t) => {
  const open = await saved(t);
  const { session, unt } = setup(t, { canvasLogin: open(), onWindow: nobody });
  assert.ok((await session.read(inBrowser)).result.length);
  assert.deepEqual(unt.logins, [{ host: "login.microsoftonline.com", password: "secret-login", email: EMAIL }]);
  assert.ok(await open().load(), "it can be used again");
});

test("it is used only once the session has ended", async (t) => {
  const open = await saved(t);
  const { session, unt, windows } = setup(t, { canvasLogin: open(), onWindow: nobody });
  for (let i = 0; i < 3; i++) await session.read(inBrowser, {});
  assert.equal(unt.logins.length, 1);
  unt.site.expired = true;
  assert.ok((await session.read(inBrowser)).result.length);
  assert.equal(unt.logins.length, 2);
  assert.equal(windows.length, 0);
  // A read in the background never signs in.
  unt.site.expired = true;
  await assert.rejects(session.read(inBrowser, { background: true }), /needs a sign-in/);
  assert.equal(unt.logins.length, 2);
});

for (const extra of ["stay", "accounts"]) {
  test(`the extra "${extra}" step at Microsoft is taken`, async (t) => {
    const open = await saved(t);
    const { session, unt } = setup(t, { site: { microsoft: extra, account: EMAIL.toUpperCase() }, canvasLogin: open(), onWindow: nobody });
    assert.ok((await session.read(inBrowser)).result.length);
    assert.equal(unt.logins.length, 1);
  });
}

test("a rejected Canvas login is tried once, even after a restart", async (t) => {
  const open = await saved(t, "wrong");
  const first = setup(t, { canvasLogin: open(), onWindow: nobody });
  await assert.rejects(first.session.read(inBrowser), (error) => {
    assert.match(error.message, /isn't signed in.*won't be tried again.*--save-canvas-login.*sign_in/);
    assert.doesNotMatch(error.message, /wrong|student/);
    return true;
  });
  assert.equal(first.unt.logins.length, 1);
  const second = setup(t, { canvasLogin: open() });
  await second.session.signIn(inBrowser);
  assert.ok((await second.session.read(inBrowser)).result.length);
  assert.deepEqual(second.unt.logins.map(({ password }) => password), ["secret"]);
  assert.equal(await open().load(), null);
});

test("a verification at Microsoft is left to the student", async (t) => {
  const open = await saved(t);
  const pages = [];
  const { session, unt, windows } = setup(t, { site: { microsoft: "verify" }, canvasLogin: open(), sayApproveAfter: 100, onHidden: (page) => pages.push(page) });
  await assert.rejects(session.read(inBrowser), /approve the sign-in/);
  assert.equal(windows.length, 0);
  await pages.at(-1).getByRole("button", { name: "Approve" }).click();
  assert.ok((await session.read(inBrowser)).result.length);
  assert.equal(unt.logins.length, 1);
  assert.ok(await open().load());
});

test("an unknown page, or one that sends to another site, gets nothing", async (t) => {
  const open = await saved(t);
  const field = '<input name="loginfmt" id="i0116"><input type="password" name="passwd" id="i0118"><button id="idSIButton9">Sign in</button>';
  for (const microsoftForm of [`<form method="post" action="https://example.com/">${field}</form>`, '<form method="post"><input type="password" name="other"><button>Go</button></form>']) {
    const { session, unt } = setup(t, { site: { microsoftForm }, canvasLogin: open(), onWindow: nobody, stuckAfter: 3000 });
    await assert.rejects(session.read(inBrowser), /a page this server doesn't know/);
    assert.deepEqual(unt.logins, []);
    assert.equal(unt.visited.some((address) => address.startsWith("example.com")), false);
    await open().save();
  }
});

test("without a saved Canvas login nothing changes, also when the other sites have one", async (t) => {
  const open = await saved(t);
  const { session, unt, windows } = setup(t, { login: open() });
  await assert.rejects(session.read(inBrowser), /call sign_in with site "canvas"/);
  await session.signIn(inBrowser);
  assert.ok((await session.read(inBrowser)).result.length);
  assert.deepEqual(unt.logins.map(({ password }) => password), ["secret"]);
  assert.equal(windows.length, 1);
  assert.ok(mealPlan.login.origin);
});
