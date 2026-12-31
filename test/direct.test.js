import assert from "node:assert/strict";
import dns from "node:dns";
import { createServer } from "node:http";
import { test } from "node:test";
import { openHttp } from "../src/direct.js";

test("a new connection doesn't wait for an IPv6 address that leads nowhere", async (t) => {
  const { lookup } = dns;
  t.after(() => (dns.lookup = lookup));
  // 2001:db8:: is reserved for examples, so nothing ever answers there.
  const found = [{ address: "2001:db8::1", family: 6 }, { address: "127.0.0.1", family: 4 }];
  dns.lookup = (host, options, done) => host !== "both.example" ? lookup(host, options, done) : done(null, dns.getDefaultResultOrder() === "ipv4first" ? [...found].reverse() : found);
  const server = createServer((request, response) => response.end("ok"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const http = await openHttp();
  t.after(async () => {
    await http.dispose();
    server.close();
  });
  const start = Date.now();
  const response = await http.get(`http://both.example:${server.address().port}/`);
  assert.equal(await response.text(), "ok");
  assert.ok(Date.now() - start < 3000, "it waited for IPv6");
});
