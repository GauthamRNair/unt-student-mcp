import { SignInRequired } from "./errors.js";

const REQUEST_MS = 15_000;

/**
 * Requests a page without a browser and resolves to its HTML. Anything unusual is left
 * to the browser, which can follow it or explain it.
 */
export async function getPage(http, name, address) {
  try {
    const response = await http.get(address, { headers: { Accept: "text/html" }, timeout: REQUEST_MS, maxRedirects: 0 });
    const html = await response.text();
    const status = response.status();
    await response.dispose();
    if (status === 200) return html;
  } catch {
    // The original error can quote the session cookies.
  }
  throw new SignInRequired(`${name} has to be opened in the browser.`);
}
