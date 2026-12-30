import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canvas, listCourses } from "../src/canvas.js";
import { SavedLogin } from "../src/saved-login.js";
import { Store } from "../src/store.js";
import { setup } from "./helpers/setup.js";

const EMAIL = "student@example.edu";
const courses = canvas(listCourses);

// Counts the browsers that were started.
async function withLogin(t, { password = "secret-login", ...options } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "unt-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const vault = { ask: async () => true, read: async () => ({ user: EMAIL, password }) };
  const open = () => new SavedLogin({ vault, store: new Store("saved-canvas-login.json", folder), flag: "--save-canvas-login" });
  await open().save();
  let browsers = 0;
  const found = setup(t, { canvasLogin: open(), onStart: () => (browsers += 1), ...options });
  return { ...found, open, browsers: () => browsers };
}

for (const microsoft of [undefined, "stay"]) {
  test(`Canvas needs no browser for the sign-in${microsoft ? ", also when Microsoft asks to stay signed in" : ""}`, async (t) => {
    const { session, unt, browsers, open } = await withLogin(t, { site: { microsoft } });
    const { result } = await session.read(courses);
    assert.equal(browsers(), 0);
    assert.ok(!unt.direct.some((address) => /oauth2\/callback.*iss=|pass_through/.test(address)), "it went the slow way");
    assert.deepEqual(unt.logins, [{ host: "login.microsoftonline.com", password: "secret-login", email: EMAIL }]);
    assert.ok(await open().load(), "it can be used again");

    // A student who signs in by hand gets the same answer.
    const byHand = setup(t);
    assert.deepEqual(result, (await byHand.session.read(courses)).result);
  });
}

test("a session at Microsoft that is still good needs no password", async (t) => {
  const { session, unt, browsers } = await withLogin(t, { site: { remembered: true } });
  assert.ok((await session.read(courses)).result.length);
  assert.deepEqual(unt.logins, []);
  assert.equal(browsers(), 0);
});

test("a rejected Canvas login is sent once, and the browser doesn't try it either", async (t) => {
  const { session, unt, browsers } = await withLogin(t, { password: "wrong" });
  for (let i = 0; i < 2; i++) {
    await assert.rejects(session.read(courses), (error) => {
      assert.match(error.message, /won't be tried again.*--save-canvas-login.*sign_in/);
      assert.doesNotMatch(error.message, /wrong|student@/);
      return true;
    });
  }
  assert.equal(unt.logins.length, 1);
  assert.equal(browsers(), 0);
});

test("a verification is left to the hidden browser", async (t) => {
  const pages = [];
  const { session, windows } = await withLogin(t, { site: { microsoft: "verify" }, sayApproveAfter: 100, onHidden: (page) => pages.push(page) });
  await assert.rejects(session.read(courses), /approve the sign-in/);
  await pages.at(-1).getByRole("button", { name: "Approve" }).click();
  assert.ok((await session.read(courses)).result.length);
  assert.equal(windows.length, 0);
});

test("a new name for the login service's login is looked up", async (t) => {
  const { session, browsers } = await withLogin(t, { site: { journey: "inst-meta-login-v3_1" } });
  assert.ok((await session.read(courses)).result.length);
  assert.equal(browsers(), 0);
});

test("the login only goes to Microsoft", async (t) => {
  const { session, unt, browsers } = await withLogin(t, { site: { microsoftPost: "https://example.com/login" } });
  assert.ok((await session.read(courses)).result.length);
  // The hidden browser signed in instead, on the page it knows.
  assert.equal(browsers(), 1);
  assert.deepEqual(unt.logins.map(({ host }) => host), ["login.microsoftonline.com"]);
});

test("a sign-in that Canvas forgets is reported, not repeated", async (t) => {
  const { session, unt } = await withLogin(t, { site: { loop: true } });
  await assert.rejects(session.read(courses), /asked for the sign-in again/);
  assert.equal(unt.logins.length, 1);
});
