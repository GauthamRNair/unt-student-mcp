import { setTimeout as sleep } from "node:timers/promises";
import { parseHtml } from "./html.js";

const REQUEST_MS = 15_000;
const MAX_REDIRECTS = 8;
const MAX_STEPS = 20;
const WALK_MS = 60_000;

/** The form that has a field with this name, or null. */
export const formWith = (page, name) => page.root.first((e) => e.tag === "form" && e.first((field) => field.attributes.name === name));

/** Where a form is sent to. */
export const targetOf = (page, form) => new URL(form.attributes.action ?? "", page.url);

const inputsOf = (form) =>
  form.all((e) => (e.tag === "input" && !["checkbox", "submit", "button"].includes(e.attributes.type)) || (e.tag === "button" && e.attributes.name));
const fieldsOf = (form) =>
  Object.fromEntries(inputsOf(form).filter((e) => e.attributes.name).map((e) => [e.attributes.name, e.attributes.value ?? ""]));

/**
 * Follows a site's sign-in without a browser, as far as it consists of plain pages and forms.
 * `next` looks at each page and says what to do: { form, extra } to send a form, { send, fields }
 * for one that a script would put together, { open } to open an address, after `wait` milliseconds
 * if it says so, or { result }. With anything else the walk
 * ends, and resolves to null. It throws if the site can't be reached. Only `origins` are ever
 * contacted, so nothing that is filled in can end up elsewhere. `instead` can replace where a
 * redirect leads, and `leaves` is told about one to any other site.
 */
export async function walk(http, address, { origins, next, instead = () => null, leaves = () => {} }) {
  const request = async (url, form) => {
    for (let n = 0; n <= MAX_REDIRECTS; n++) {
      if (!origins.includes(url.origin)) {
        await leaves(url);
        return null;
      }
      const options = { headers: { Accept: "text/html" }, timeout: REQUEST_MS, maxRedirects: 0 };
      const response = form ? await http.post(url.href, { ...options, form }) : await http.get(url.href, options);
      const html = await response.text();
      const status = response.status();
      const to = response.headers().location;
      await response.dispose();
      if (status === 200) return { url, html, root: parseHtml(html) };
      // 307 and 308 would send the form again.
      if (![301, 302, 303].includes(status) || !to) return null;
      url = new URL(to, url);
      url = new URL((await instead(url)) ?? url);
      form = undefined;
    }
    return null;
  };

  const end = Date.now() + WALK_MS;
  let page = await request(new URL(address));
  for (let n = 0; page && n < MAX_STEPS; n++) {
    if (Date.now() > end) throw new Error("The sign-in is taking too long.");
    const step = await next(page);
    if (!step) return null;
    if ("result" in step) return step.result;
    if (step.wait) await sleep(step.wait);
    if (step.open) page = await request(new URL(step.open, page.url));
    else if (step.send) page = await request(new URL(step.send), step.fields);
    else page = await request(targetOf(page, step.form), { ...fieldsOf(step.form), ...step.extra });
  }
  return null;
}
