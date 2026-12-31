import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { mealPlan } from "../src/meal-plan.js";
import { mealPlanHistory } from "../src/meal-plan-history.js";
import { SavedLogin } from "../src/saved-login.js";
import { classSchedule } from "../src/schedule.js";
import { Store } from "../src/store.js";
import { setup } from "./helpers/setup.js";

const HISTORY = mealPlanHistory({ start: "2030-01-01", end: "2030-03-31" });

// Counts the browsers that were started.
async function withLogin(t, { password = "secret-login", loading = async () => {}, ...options } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "unt-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const vault = { ask: async () => true, read: async () => (await loading(), { user: "student", password }) };
  const open = () => new SavedLogin({ vault, store: new Store("saved-login.json", folder) });
  await open().save();
  let browsers = 0;
  const found = setup(t, { login: open(), onStart: () => (browsers += 1), ...options });
  return { ...found, open, browsers: () => browsers };
}

for (const [name, source, host] of [["balance", mealPlan, "sso.unt.edu"], ["history", HISTORY, "sso.unt.edu"], ["schedule", classSchedule, "my.unt.edu"]]) {
  test(`the ${name} needs no browser at all, not even for the sign-in`, async (t) => {
    const { session, unt, browsers, open } = await withLogin(t, { site: { preparing: 2 } });
    const plain = await session.read(source);
    assert.deepEqual(await session.read(source), plain);
    assert.equal(browsers(), 0);
    assert.deepEqual(unt.logins, [{ host, password: "secret-login" }]);
    assert.ok(await open().load(), "it can be used again");

    // A student who signs in by hand gets the same answer.
    const byHand = setup(t);
    assert.deepEqual(await byHand.session.read(source), plain);
  });
}

test("the first read uses the connections of the sign-in, and signing in to the next site still works", async (t) => {
  const { connect } = (await withLogin(t)).unt;
  let opened = 0;
  const { session, browsers } = await withLogin(t, { connect: (state) => ((opened += 1), connect(state)) });
  await session.read(mealPlan);
  assert.equal(opened, 1);
  await session.read(classSchedule);
  await session.read(mealPlan);
  assert.deepEqual([opened, browsers()], [2, 0]);
});

test("the way to the login page doesn't wait until the saved login has been read", async (t) => {
  let give;
  const { session, unt, browsers } = await withLogin(t, { loading: () => new Promise((resolve) => (give = resolve)) });
  const answer = session.read(mealPlan);
  while (!unt.visited.includes("sso.unt.edu/idp/profile/SAML2/Redirect/SSO")) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(unt.logins, []);
  give();
  assert.equal((await answer).length, 2);
  assert.equal(browsers(), 0);
});

test("a saved login that can't be read is left to the student, without a browser", async (t) => {
  const { session, unt, browsers } = await withLogin(t, { loading: () => Promise.reject(new Error("locked")) });
  for (const source of [mealPlan, classSchedule]) await assert.rejects(session.read(source), /couldn't be read.*sign_in/);
  assert.deepEqual(unt.logins, []);
  assert.equal(browsers(), 0);
});

test("a session that ended is renewed without a browser", async (t) => {
  const { session, unt, browsers } = await withLogin(t);
  await session.read(mealPlan);
  unt.site.expired = true;
  assert.equal((await session.read(mealPlan)).length, 2);
  assert.equal(unt.logins.length, 2);
  // The hidden browser had a look first, to be sure that the session had ended.
  assert.ok(browsers() <= 1);
});

for (const source of [mealPlan, classSchedule]) test(`${source.name}: a rejected login is sent once, and the browser doesn't try it either`, async (t) => {
  const { session, unt, browsers } = await withLogin(t, { password: "wrong" });
  for (let i = 0; i < 2; i++) {
    await assert.rejects(session.read(source), (error) => {
      assert.match(error.message, /won't be tried again.*sign_in/);
      assert.doesNotMatch(error.message, /wrong|student/);
      return true;
    });
  }
  assert.equal(unt.logins.length, 1);
  assert.equal(browsers(), 0);
});

test("a connection lost while the login is sent doesn't lead to a second try", async (t) => {
  const { connect } = (await withLogin(t)).unt;
  const broken = await withLogin(t, {
    connect: async (state) => {
      const http = await connect(state);
      return { ...http, post: async (address, options) => (options.form.j_password ? Promise.reject(new Error(`lost ${options.form.j_password}`)) : http.post(address, options)) };
    },
  });
  await assert.rejects(broken.session.read(mealPlan), (error) => {
    assert.match(error.message, /didn't answer as expected/);
    assert.doesNotMatch(error.message, /secret-login/);
    return true;
  });
  await assert.rejects(broken.session.read(mealPlan), /isn't used for an hour/);
  assert.equal(broken.browsers(), 0);
  assert.equal(await broken.open().load(), null);
});

test("a page that isn't known before the login is left to the hidden browser", async (t) => {
  const { connect } = (await withLogin(t)).unt;
  let asked = 0;
  const other = await withLogin(t, {
    connect: async (state) => {
      const http = await connect(state);
      return { ...http, post: async () => (asked++, Promise.reject(new Error("unknown"))) };
    },
  });
  assert.equal((await other.session.read(mealPlan)).length, 2);
  assert.equal(other.unt.logins.length, 1);
  assert.equal(other.windows.length, 0);
  assert.equal(asked, 1);
});

test("the site never being ready is left to the hidden browser, which doesn't need the login page", async (t) => {
  const { session, unt, browsers, windows } = await withLogin(t, { site: { preparing: -1 } });
  const answer = session.read(mealPlan);
  while (!browsers()) await new Promise((resolve) => setTimeout(resolve, 20));
  unt.site.preparing = 0;
  assert.equal((await answer).length, 2);
  assert.equal(windows.length, 0);
});

test("signing out before the login is sent keeps it from being sent", async (t) => {
  let opened, signedOut;
  const { session, unt } = await withLogin(t, {
    // Signs out while Windows is still being asked for the login.
    loading: async () => {
      signedOut ??= opened?.signOut();
      await new Promise((resolve) => setTimeout(resolve, 50));
    },
  });
  opened = session;
  await assert.rejects(session.read(mealPlan), /stopped/);
  assert.ok(signedOut);
  await signedOut;
  assert.deepEqual(unt.logins, []);
});

test("a lost connection before the login is sent doesn't rule out trying without a browser again", async (t) => {
  const { connect } = (await withLogin(t)).unt;
  let broken = true;
  const found = await withLogin(t, {
    connect: async (state) => {
      const http = await connect(state);
      return broken ? { ...http, get: async () => Promise.reject(new Error("lost")) } : http;
    },
  });
  await found.session.read(mealPlan);
  assert.equal(found.browsers(), 1);
  broken = false;
  await found.session.read(classSchedule);
  assert.equal(found.browsers(), 1);
});

test("signing out while the login is being sent says so, and doesn't blame the login", async (t) => {
  const { connect } = (await withLogin(t)).unt;
  let signedOut;
  const found = await withLogin(t, {
    connect: async (state) => {
      const http = await connect(state);
      const post = async (address, options) => {
        if (options.form.j_password) signedOut ??= found.session.signOut();
        return http.post(address, options);
      };
      return { ...http, post };
    },
  });
  await assert.rejects(found.session.read(mealPlan), /The sign-in was stopped/);
  await signedOut;
  assert.equal(found.browsers(), 0);
});

test("signing out during a sign-in stops it", async (t) => {
  const { session, unt, browsers } = await withLogin(t, { site: { preparing: 1000 } });
  const answer = assert.rejects(session.read(mealPlan), /stopped/);
  while (!unt.logins.length) await new Promise((resolve) => setTimeout(resolve, 20));
  const start = Date.now();
  await session.signOut();
  await answer;
  assert.ok(Date.now() - start < 3000, "it went on waiting");
  assert.equal(browsers(), 0);
});

test("the login only goes to UNT's sign-in page", async (t) => {
  const form = (action) => `<form method="post" action="${action}"><input name="j_username"><input type="password" name="j_password"><button name="_eventId_proceed">Sign in</button></form>`;
  const { session, unt, browsers } = await withLogin(t, { site: { ssoForm: form("https://example.com/") } });
  await assert.rejects(session.read(mealPlan), /sign_in/);
  assert.deepEqual(unt.logins, []);
  assert.equal([...unt.visited, ...unt.direct].some((address) => address.includes("example.com")), false);
  assert.ok(browsers() <= 1);
});

test("a class list that can't be read directly is left to the hidden browser, without a second login", async (t) => {
  // Without classes, only the browser can tell whether the list is still filling in.
  const { session, unt, browsers } = await withLogin(t, { site: { schedule: '<span id="TERM_VAL_TBL_DESCR">2030 Spring</span>' } });
  assert.deepEqual((await session.read(classSchedule)).classes, []);
  assert.equal(unt.logins.length, 1);
  assert.equal(browsers(), 1);
});
