import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { networkInterfaces } from "node:os";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

// A new connection to myUNT takes about 0.75 seconds from far away, so an unused one stays open for
// the next call. The sites close theirs after about a minute. Nothing is sent in the meantime.
const KEEP_MS = 55_000;
// A server that is only slow to connect isn't given up on. Node's own limit is a quarter of a second.
const FAMILY_MS = 5_000;
const DECODE = { gzip: gunzipSync, br: brotliDecompressSync, deflate: inflateSync };
const LOST = new Set(["ECONNRESET", "EPIPE"]);

const addresses = () => JSON.stringify(Object.values(networkInterfaces()).map((list) => list.map(({ address }) => address)));
const hostMatches = (host, domain) => (domain.startsWith(".") ? host === domain.slice(1) || host.endsWith(domain) : host === domain);
const pathMatches = (path, prefix) => path === prefix || (path.startsWith(prefix) && (prefix.endsWith("/") || path[prefix.length] === "/"));
const isOver = ({ expires }) => expires !== -1 && expires * 1000 <= Date.now();

/** Reads one Set-Cookie header. Resolves to null for a cookie that this address may not set. */
export function parseCookie(header, url) {
  const [pair, ...rest] = header.split(";").map((part) => part.trim());
  const at = pair.indexOf("=");
  if (at < 1) return null;
  const attributes = Object.fromEntries(
    rest.map((part) => {
      const [name, ...value] = part.split("=");
      return [name.trim().toLowerCase(), value.join("=").trim()];
    })
  );
  const wanted = attributes.domain?.replace(/^\./, "").toLowerCase();
  if (wanted && (!wanted.includes(".") || !hostMatches(url.hostname, `.${wanted}`))) return null;
  const secure = "secure" in attributes;
  if (secure && url.protocol !== "https:") return null;
  const age = /^-?\d+$/.test(attributes["max-age"] ?? "") ? Date.now() + Number(attributes["max-age"]) * 1000 : Date.parse(attributes.expires ?? "");
  const sameSite = { strict: "Strict", none: "None" }[attributes.samesite?.toLowerCase()] ?? "Lax";
  return {
    name: pair.slice(0, at).trim(),
    value: pair.slice(at + 1).trim(),
    domain: wanted ? `.${wanted}` : url.hostname,
    path: attributes.path?.startsWith("/") ? attributes.path : url.pathname.slice(0, url.pathname.lastIndexOf("/")) || "/",
    expires: Number.isNaN(age) ? -1 : Math.max(0, Math.floor(age / 1000)),
    httpOnly: "httponly" in attributes,
    secure,
    sameSite,
  };
}

/**
 * A small HTTP client with a browser's cookies, for the sites that can be read without one. It
 * never follows a redirect. `storageState` has the format that Playwright uses.
 */
export class HttpClient {
  #cookies = new Map();
  #origins;
  #userAgent;
  #agents = [];
  #usedAt = 0;
  #network = null;
  #stopped = new AbortController();

  constructor({ cookies = [], origins = [] } = {}, { userAgent = "unt-student-mcp" } = {}) {
    // Many networks have IPv6 addresses that lead nowhere. A site without IPv4 still works.
    dns.setDefaultResultOrder("ipv4first");
    this.#origins = origins;
    this.#userAgent = userAgent;
    for (const cookie of cookies) this.#keep(cookie);
  }

  get(address, options) {
    return this.#request("GET", address, options);
  }

  /** Sends `form` as a form, or `data` as it is (JSON if it isn't text). */
  post(address, { form, data = "", headers, ...options } = {}) {
    const body = form ? new URLSearchParams(form).toString() : typeof data === "string" ? data : JSON.stringify(data);
    const type = form ? { "Content-Type": "application/x-www-form-urlencoded" } : {};
    return this.#request("POST", address, { ...options, headers: { ...type, ...headers }, body });
  }

  async storageState() {
    return { cookies: [...this.#cookies.values()].filter((cookie) => !isOver(cookie)).map((cookie) => ({ ...cookie })), origins: this.#origins };
  }

  /** Also ends requests that are under way. */
  async dispose() {
    this.#stopped.abort();
    for (const agent of this.#agents) agent.destroy();
    this.#agents = [];
  }

  async #request(method, address, { headers = {}, timeout = 15_000, body } = {}) {
    const url = new URL(address);
    const signal = AbortSignal.any([AbortSignal.timeout(timeout), this.#stopped.signal]);
    const send = (agent) => this.#send(url, { method, headers, body, signal, agent });
    // A connection that the site has just closed can't be told apart from an open one. Only a read
    // is sent again, so anything else gets a new connection. What follows has to use that one too:
    // the meal plan site has several servers, each connection stays with one of them, and a sign-in
    // is known only to the server that got it.
    if (method !== "GET") return send(this.#agentFor(url, { renew: true }));
    try {
      return await send(this.#agentFor(url));
    } catch (error) {
      if (!error.reused || !LOST.has(error.code)) throw error;
      return send(this.#agentFor(url, { renew: true }));
    }
  }

  // Connections don't survive a change of network, such as a VPN or sleep, and the site can't say so.
  #agentFor({ protocol, origin }, { renew = false } = {}) {
    const now = Date.now();
    // Looking takes about 15 ms, so requests sent together look once.
    const isBurst = this.#network && now >= this.#usedAt && now - this.#usedAt < 1_000;
    const network = isBurst ? this.#network : addresses();
    if (network !== this.#network || now - this.#usedAt > KEEP_MS || now < this.#usedAt) {
      this.#retire(() => true);
      this.#network = network;
    }
    this.#usedAt = now;
    if (renew) this.#retire((agent) => agent.origin === origin);
    const known = this.#agents.find((agent) => agent.origin === origin && !agent.retired);
    if (known) return known;
    const { Agent } = protocol === "https:" ? https : http;
    const agent = new Agent({ keepAlive: true, timeout: KEEP_MS, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: FAMILY_MS });
    agent.origin = origin;
    this.#agents.push(agent);
    return agent;
  }

  // Requests that are still under way finish on their connections. The rest are closed.
  #retire(which) {
    for (const agent of this.#agents.filter(which)) {
      agent.retired = true;
      for (const socket of Object.values(agent.freeSockets).flat()) socket.destroy();
    }
    this.#agents = this.#agents.filter((agent) => !agent.retired || Object.keys(agent.sockets).length);
  }

  #send(url, { method, headers, body, signal, agent }) {
    const cookie = this.#cookieFor(url);
    return new Promise((resolve, reject) => {
      const request = (url.protocol === "https:" ? https : http).request(
        url,
        {
          method,
          agent,
          signal,
          autoSelectFamily: true,
          autoSelectFamilyAttemptTimeout: FAMILY_MS,
          headers: {
            "User-Agent": this.#userAgent,
            Accept: "*/*",
            "Accept-Encoding": "gzip, deflate, br",
            ...(body !== undefined && { "Content-Length": Buffer.byteLength(body) }),
            ...headers,
            ...(cookie && { Cookie: cookie }),
          },
        },
        (response) => {
          for (const header of response.headers["set-cookie"] ?? []) this.#keep(parseCookie(header, url));
          const parts = [];
          response.on("data", (part) => parts.push(part));
          response.on("error", reject);
          response.on("end", () => {
            try {
              const raw = Buffer.concat(parts);
              const decode = raw.length ? DECODE[response.headers["content-encoding"]] : null;
              const headers = Object.fromEntries(Object.entries(response.headers).map(([name, value]) => [name, [value].flat().join("\n")]));
              const text = (decode ? decode(raw) : raw).toString("utf8");
              resolve({ status: () => response.statusCode, headers: () => headers, text: async () => text, dispose: async () => {} });
            } catch (error) {
              reject(error);
            }
          });
        }
      );
      request.on("error", (error) => reject(Object.assign(error, { reused: request.reusedSocket })));
      request.end(body);
    });
  }

  #keep(cookie) {
    if (!cookie) return;
    const key = [cookie.name, cookie.domain, cookie.path].join("\n");
    if (isOver(cookie)) this.#cookies.delete(key);
    else this.#cookies.set(key, cookie);
  }

  #cookieFor({ protocol, hostname, pathname }) {
    return [...this.#cookies.values()]
      .filter((c) => hostMatches(hostname, c.domain) && pathMatches(pathname, c.path) && (!c.secure || protocol === "https:") && !isOver(c))
      .sort((a, b) => b.path.length - a.path.length)
      .map(({ name, value }) => `${name}=${value}`)
      .join("; ");
  }
}
