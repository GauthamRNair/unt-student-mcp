import assert from "node:assert/strict";
import { test } from "node:test";
import { toCentral, toIso } from "../src/dates.js";
import { UntError } from "../src/errors.js";
import { reply } from "../src/reply.js";

const textOf = async (error) => {
  const { isError, content } = await reply(async () => {
    throw error;
  });
  assert.equal(isError, true);
  return content[0].text;
};

test("unexpected errors don't reveal session keys", async () => {
  const text = await textOf(
    new Error('interrupted by "https://mealplans.unt.edu/index.php?skey=SECRET&cid=338"\nCall log:\n - SAMLResponse=SECRET')
  );
  assert.doesNotMatch(text, /SECRET|Call log/);
  assert.match(text, /https:\/\/mealplans\.unt\.edu\/index\.php/);
});

test("errors written for the user are passed on unchanged", async () => {
  assert.equal(await textOf(new UntError("Turn off the VPN.")), "Turn off the VPN.");
});

test("Canvas times are shown in Central time, with daylight saving", () => {
  assert.equal(toCentral("2030-02-02T05:59:59Z"), "2030-02-01T23:59:59-06:00");
  assert.equal(toCentral("2030-07-02T04:59:59Z"), "2030-07-01T23:59:59-05:00");
  assert.equal(toCentral(null), null);
});

test("UNT dates become ISO dates", () => {
  assert.equal(toIso("01/14/2030"), "2030-01-14");
  assert.equal(toIso("1/2/2030 12:05AM"), "2030-01-02T00:05");
  assert.equal(toIso("1/2/2030 12:05PM"), "2030-01-02T12:05");
  assert.equal(toIso("Pending"), "Pending");
  assert.equal(toIso(""), null);
});
