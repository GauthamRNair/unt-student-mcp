import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { launchBrowser } from "../src/browser.js";
import { recordPages } from "./helpers/trace.js";

test("the live check's page list holds no private data", async (t) => {
  // A real server, because the browser doesn't report cookies set by faked responses.
  const server = createServer((request, response) => {
    if (request.url.startsWith("/done")) return response.end("ok");
    response.writeHead(302, {
      location: "/done?token=SECRET",
      "set-cookie": ["_shibsession_0123456789abcdef=SECRET; HttpOnly", "plain=SECRET"],
    });
    response.end();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const browser = await launchBrowser({ headless: true });
  t.after(async () => {
    await browser.close();
    server.close();
  });

  const context = await browser.newContext();
  const lines = [];
  recordPages(context, lines);
  const page = await context.newPage();
  const host = `111a296d-3e92-44b1-9d7e-e70456b79a40.localhost:${server.address().port}`;
  await page.goto(`http://${host}/users/11223344/login?skey=SECRET#SECRET`);
  await page.waitForTimeout(300);

  assert.equal(lines.length, 2);
  assert.match(lines[0], /^GET <id>\.\S+\/users\/<id>\/login 302 sets _shibsession_<id>, plain$/);
  assert.match(lines[1], /^GET <id>\.\S+\/done 200$/);
  assert.doesNotMatch(lines.join(), /SECRET/);
});
