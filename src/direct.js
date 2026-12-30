import dns from "node:dns";
import { SignInRequired } from "./errors.js";

const REQUEST_MS = 15_000;

/** Opens an HTTP client with the session's cookies. */
export async function openHttp(storageState) {
  // Many networks have IPv6 addresses that lead nowhere. Playwright tries those first and waits
  // 5 seconds for each new connection before it tries IPv4. A site without IPv4 still works.
  dns.setDefaultResultOrder("ipv4first");
  // Loaded when it is first needed, so that the server starts sooner.
  const { request } = await import("playwright-core");
  return request.newContext({ storageState, userAgent: "unt-student-mcp" });
}

/**
 * Requests a page without a browser and resolves to its HTML. It follows up to `redirects`
 * redirects, but never to another site. Anything unusual is left to the browser, which can
 * follow it or explain it.
 */
export async function getPage(http, name, address, { redirects = 0 } = {}) {
  try {
    let url = new URL(address);
    for (let n = 0; n <= redirects; n++) {
      const response = await http.get(url.href, { headers: { Accept: "text/html" }, timeout: REQUEST_MS, maxRedirects: 0 });
      const html = await response.text();
      const status = response.status();
      const next = response.headers().location;
      await response.dispose();
      if (status === 200) return html;
      if (status < 300 || status > 399 || !next) break;
      url = new URL(next, url);
      if (url.origin !== new URL(address).origin) break;
    }
  } catch {
    // The original error can quote the session cookies.
  }
  throw new SignInRequired(`${name} has to be opened in the browser.`);
}
