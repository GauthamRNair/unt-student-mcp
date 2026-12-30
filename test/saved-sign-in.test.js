import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canvas, listCourses } from "../src/canvas.js";
import { mealPlan } from "../src/meal-plan.js";
import { SavedSignIn, windowsCipher } from "../src/saved-sign-in.js";
import { setup } from "./helpers/setup.js";

const HOST = "unt.instructure.com";
// Stands in for the encryption, which only Windows has.
const cipher = {
  encrypt: async (text) => Buffer.from(text).toString("hex"),
  decrypt: async (text) => Buffer.from(text, "hex").toString(),
};
const cookie = (name, domain = HOST) => ({ name, value: "secret", domain, path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" });

function saved(t, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), "unt-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const open = () => new SavedSignIn(HOST, { folder, cipher, ...options });
  return { open, file: join(folder, "canvas-sign-in.dat") };
}

test("a saved Canvas sign-in is used after a restart, and only for Canvas", async (t) => {
  const { open } = saved(t);
  const before = setup(t, { saved: open() });
  const { result } = await before.session.read(canvas(listCourses));
  assert.equal(before.windows.length, 1);
  const store = open();
  // Waits for the file, which is written in the background.
  while (!(await store.load())) await new Promise((resolve) => setTimeout(resolve, 20));
  // What happens when the app quits.
  await before.session.close();

  const after = setup(t, { saved: store });
  assert.deepEqual((await after.session.read(canvas(listCourses))).result, result);
  assert.equal(after.windows.length, 0);
  await after.session.read(mealPlan);
  assert.equal(after.windows.length, 1);
  assert.deepEqual([...new Set((await store.load()).map(({ domain }) => domain))], [HOST]);
});

test("a saved sign-in that Canvas has ended leads to one new sign-in", async (t) => {
  const { open } = saved(t);
  await open().save([cookie("old")], { now: true });
  const { session, windows } = setup(t, { saved: open() });
  assert.ok((await session.read(canvas(listCourses))).result.length);
  assert.equal(windows.length, 1);
});

test("signing out deletes the saved sign-in", async (t) => {
  const { open, file } = saved(t);
  await open().save([cookie("canvas")], { now: true });
  const { session, windows } = setup(t, { saved: open() });
  await session.signOut();
  assert.equal(existsSync(file), false);
  await session.read(canvas(async () => true));
  assert.equal(windows.length, 1);
});

test("only the site's own cookies are saved, at most every ten minutes", async (t) => {
  let now = 0;
  const { open, file } = saved(t, { now: () => now });
  const store = open();
  await store.save([cookie("a"), cookie("b", ".unt.edu"), cookie("c", "sso.unt.edu"), cookie("d", "instructure.com")]);
  assert.deepEqual((await store.load()).map(({ name }) => name), ["a"]);
  await store.save([cookie("later")]);
  assert.deepEqual((await store.load()).map(({ name }) => name), ["a"]);
  now += 11 * 60_000;
  await store.save([cookie("later")]);
  assert.deepEqual((await store.load()).map(({ name }) => name), ["later"]);
  writeFileSync(file, "damaged");
  assert.equal(await store.load(), null);
});

test("Windows encrypts the file for the current user", { skip: process.platform !== "win32" }, async (t) => {
  const { open, file } = saved(t, { cipher: windowsCipher });
  await open().save([cookie("canvas")], { now: true });
  const text = readFileSync(file, "utf8");
  for (const form of ["secret", Buffer.from("secret").toString("base64")]) assert.equal(text.includes(form), false);
  assert.deepEqual(await open().load(), [cookie("canvas")]);
});
