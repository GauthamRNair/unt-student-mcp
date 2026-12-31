import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { HttpClient, parseCookie } from "../src/http.js";

const cookie = (name, more) => ({ name, value: "1", domain: "127.0.0.1", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax", ...more });

async function start(t, respond, state) {
  const seen = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    seen.push({ method: request.method, headers: request.headers, body, port: request.socket.remotePort });
    respond(request, response, seen.length);
  });
  server.keepAliveTimeout = 60_000;
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const client = new HttpClient(state);
  t.after(async () => {
    await client.dispose();
    server.closeAllConnections();
    server.close();
  });
  return { client, seen, home: `http://127.0.0.1:${server.address().port}` };
}

test("a connection stays open for the next call, for longer than a few seconds", async (t) => {
  const { client, seen, home } = await start(t, (request, response) => response.end("ok"));
  assert.equal(await (await client.get(`${home}/`)).text(), "ok");
  await sleep(6_000);
  await client.get(`${home}/`);
  assert.equal(seen[0].port, seen[1].port);
});

test("a read is sent again if the site closed the connection, but a login never is", async (t) => {
  const drop = (request, response, n) => (n === 2 || request.method === "POST" ? request.socket.destroy() : response.end("ok"));
  const { client, seen, home } = await start(t, drop);
  await client.get(`${home}/`);
  assert.equal(await (await client.get(`${home}/`)).text(), "ok");
  assert.equal(seen.length, 3);
  await assert.rejects(client.post(`${home}/login`, { form: { password: "x" } }));
  assert.equal(seen.length, 4);
});

test("what follows a form stays on its connection, because a sign-in may be known to only one of a site's servers", async (t) => {
  let signedInOn;
  const { client, seen, home } = await start(t, (request, response) => {
    const { remotePort } = request.socket;
    if (request.method === "POST") signedInOn = remotePort;
    response.end(remotePort === signedInOn ? "signed in" : "log in");
  });
  const read = async () => (await client.get(`${home}/`)).text();
  assert.equal(await read(), "log in");
  await client.post(`${home}/`, { form: { password: "x" } });
  assert.deepEqual([await read(), await read()], ["signed in", "signed in"]);
  assert.notEqual(seen[0].port, seen[1].port);
});

test("a new connection that fails isn't tried again", async (t) => {
  const { client, seen, home } = await start(t, (request) => request.socket.destroy());
  await assert.rejects(client.get(`${home}/`));
  assert.equal(seen.length, 1);
});

test("a site that doesn't answer in time is given up on", async (t) => {
  const { client, home } = await start(t, () => {});
  const since = Date.now();
  await assert.rejects(client.get(`${home}/`, { timeout: 200 }));
  assert.ok(Date.now() - since < 2_000);
});

test("closing the client ends what is under way", async (t) => {
  const { client, home } = await start(t, () => {});
  const answers = [client.get(`${home}/`), client.post(`${home}/`, { form: {} })].map((answer) => assert.rejects(answer));
  await sleep(100);
  await client.dispose();
  await Promise.all(answers);
});

test("cookies go only where they belong, and follow what the site sets", async (t) => {
  const sets = ["added=2; Path=/", "old=; Max-Age=0; Path=/", "elsewhere=1; Domain=example.com", "hidden=1; Secure"];
  const cookies = [cookie("old"), cookie("deep", { path: "/app" }), cookie("other", { domain: "example.com" }), cookie("safe", { secure: true }), cookie("over", { expires: 1 })];
  const { client, seen, home } = await start(t, (request, response) => response.writeHead(302, { "set-cookie": sets, location: "/next" }).end(), { cookies });
  const response = await client.get(`${home}/app/page`);
  assert.deepEqual([response.status(), response.headers().location, seen.length], [302, "/next", 1]);
  assert.equal(response.headers()["set-cookie"], sets.join("\n"));
  await client.get(`${home}/application`);
  assert.deepEqual(seen.map(({ headers }) => headers.cookie), ["deep=1; old=1", "added=2"]);
  assert.deepEqual((await client.storageState()).cookies.map(({ name }) => name).sort(), ["added", "deep", "other", "safe"]);
});

test("cookies are read the way a browser reads them", () => {
  const read = (header, address = "https://a.example.com/dir/page") => parseCookie(header, new URL(address));
  assert.deepEqual(read("x=a=b; HttpOnly; Secure; SameSite=None"), { name: "x", value: "a=b", domain: "a.example.com", path: "/dir", expires: -1, httpOnly: true, secure: true, sameSite: "None" });
  assert.equal(read("x=1; Domain=example.com; Path=/").domain, ".example.com");
  assert.equal(read("x=1; Expires=Wed, 01 Jan 2031 00:00:00 GMT").expires, 1924992000);
  for (const header of ["x=1; Domain=com", "x=1; Domain=ample.com", "x=1; Domain=b.example.com", "nothing"]) assert.equal(read(header), null, header);
  assert.equal(read("x=1; Secure", "http://a.example.com/"), null);
});

test("forms and compressed answers", async (t) => {
  const { client, seen, home } = await start(t, (request, response) => response.writeHead(200, { "content-encoding": "gzip" }).end(gzipSync("é fine")));
  const response = await client.post(`${home}/`, { form: { user: "a b", password: "p&=é" }, headers: { Accept: "text/html" } });
  assert.equal(await response.text(), "é fine");
  assert.deepEqual([seen[0].headers["content-type"], seen[0].body], ["application/x-www-form-urlencoded", "user=a+b&password=p%26%3D%C3%A9"]);
});
