import { setTimeout as sleep } from "node:timers/promises";
import { SignInRequired, UntError } from "./errors.js";

const HOME = "https://unt.instructure.com";
const API = "/api/v1/";
const MAX_PAGES = 20;
const PARALLEL = 6;
const REQUEST_MS = 10_000;
const RETRY_AFTER_MS = [1_000, 3_000];

/** Resolves an API path, refusing anything that would leave the Canvas API. */
export function apiUrl(path) {
  const url = new URL(path, HOME);
  if (url.origin !== HOME || !url.pathname.startsWith(API)) {
    throw new UntError(`Only Canvas paths that start with ${API} are allowed.`);
  }
  // Reading a conversation marks it as read unless told not to.
  if (url.pathname.startsWith(`${API}conversations/`)) url.searchParams.set("auto_mark_as_read", "false");
  return url.href;
}

// Runs in the page, so the request carries the student's session. Status 0 means no answer.
async function fetchInPage({ url, timeout }) {
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeout),
    });
    return { status: response.status, link: response.headers.get("link") ?? "", text: await response.text() };
  } catch {
    return { status: 0, link: "", text: "" };
  }
}

// The same request without a browser, once the student has signed in.
const fetchDirectly = (http) => async ({ url, timeout }) => {
  let answer;
  let type;
  try {
    const response = await http.get(url, { headers: { Accept: "application/json" }, timeout, maxRedirects: 0 });
    const headers = response.headers();
    type = headers["content-type"] ?? "";
    answer = { status: response.status(), link: headers.link ?? "", text: await response.text() };
    await response.dispose();
  } catch {
    // The original error can quote the session cookies.
    return { status: 0, link: "", text: "" };
  }
  // A redirect or a web page instead of data needs the browser, which can follow it.
  if (!isTemporary(answer) && !/json/.test(type)) throw new SignInRequired("Canvas needs a sign-in.");
  return answer;
};

const isRateLimit = ({ status, text }) => status === 429 || (status === 403 && /rate limit/i.test(text));
const isTemporary = (response) => response.status === 0 || response.status >= 500 || isRateLimit(response);

async function request(send, url) {
  let response;
  for (const wait of [0, ...RETRY_AFTER_MS]) {
    if (wait) await sleep(wait);
    response = await send({ url, timeout: REQUEST_MS });
    if (!isTemporary(response)) break;
  }
  let body = null;
  try {
    body = JSON.parse(response.text.replace(/^while\(1\);/, ""));
  } catch {
    // Not JSON. Reported as a failure below.
  }
  return { ...response, body };
}

export class CanvasRefused extends UntError {}

function checkResponse(response, path) {
  const { status, body } = response;
  const [address] = path.split("?");
  if (status === 0) throw new UntError("Could not reach Canvas. Check the internet connection and try again.");
  if (isRateLimit(response)) throw new UntError("Canvas is limiting requests. Wait a minute and try again.");
  if (status >= 500) throw new UntError(`Canvas is having problems (HTTP ${status}). Try again later.`);
  // Canvas answers 401 both when signed out and when signed in without permission.
  if (status === 401 && body?.status !== "unauthorized") throw new SignInRequired("Canvas needs a sign-in.");
  if (status === 401 || status === 403) throw new CanvasRefused(`Canvas doesn't let this account see ${address}.`);
  if (status === 404) throw new CanvasRefused(`Canvas has nothing at ${address}. Check the id.`);
  if (status >= 400) {
    const reason = body?.errors?.[0]?.message ?? body?.message;
    throw new UntError(`Canvas rejected ${address} (HTTP ${status})${reason ? `: ${reason}` : "."}`);
  }
  if (body === null) throw new UntError(`Canvas sent an unexpected answer for ${address}.`);
}

function nextPage(link) {
  const match = /<([^>]+)>;\s*rel="next"/.exec(link);
  return match && apiUrl(match[1]);
}

function createApi(send) {
  const getAll = async (path) => {
    let url = apiUrl(path);
    const items = [];
    for (let n = 0; url && n < MAX_PAGES; n++) {
      const response = await request(send, url);
      checkResponse(response, path);
      if (!Array.isArray(response.body)) return { data: response.body, truncated: false };
      items.push(...response.body);
      url = nextPage(response.link);
    }
    return { data: items, truncated: Boolean(url) };
  };
  const get = async (path) => {
    const { data, truncated } = await getAll(path);
    if (truncated) throw new UntError("Canvas has more results than this tool can read.");
    return data;
  };
  return { getAll, get };
}

/** A session source that signs in to Canvas and then runs `query` with the API. */
export const canvas = (query) => ({
  name: "Canvas",
  query,
  url: `${HOME}${API}users/self`,
  readDirectly: async (http) => {
    const api = createApi(fetchDirectly(http));
    // Canvas shows some courses to anyone, so an answer alone doesn't prove the session is still good.
    const [session, result] = await Promise.allSettled([api.get(`${API}users/self`), query(api)]);
    if (session.status === "rejected") throw session.reason;
    if (result.status === "rejected") throw result.reason;
    return { result: result.value };
  },
  createReader: () => {
    let openedLogin = false;
    return async (page) => {
      const { origin, pathname } = new URL(page.url());
      if (origin !== HOME || pathname.startsWith("/login")) return null;
      const api = createApi((request) => page.evaluate(fetchInPage, request));
      try {
        await api.get(`${API}users/self`);
      } catch (error) {
        if (!(error instanceof SignInRequired)) throw error;
        if (!openedLogin) {
          openedLogin = true;
          await page.goto(`${HOME}/login`, { waitUntil: "domcontentloaded" });
        }
        return null;
      }
      return { result: await query(api) };
    };
  },
});

/** Runs `work` for each item, a few at a time, so Canvas isn't flooded. Keeps the order. */
export async function inBatches(items, work) {
  const results = [];
  for (let i = 0; i < items.length; i += PARALLEL) {
    results.push(...(await Promise.all(items.slice(i, i + PARALLEL).map(work))));
  }
  return results;
}

/**
 * Lists courses with term and scores. Once a term ends, Canvas lists most courses
 * by id only, but still describes them when asked for one at a time.
 */
export async function listCourses(api) {
  const include = "include[]=term&include[]=total_scores";
  const courses = await api.get(`${API}courses?${include}&state[]=available&state[]=completed&per_page=100`);
  const unnamed = courses.filter((course) => !course.name);
  const details = new Map();
  await inBatches(unnamed, async ({ id }) => {
    try {
      details.set(id, await api.get(`${API}courses/${id}?${include}`));
    } catch (error) {
      if (!(error instanceof CanvasRefused)) throw error;
    }
  });
  return courses.map((course) => details.get(course.id) ?? course);
}

/** The name of the term that ended last, or null. */
export function lastTerm(courses, now = Date.now()) {
  const ended = courses.map(({ term }) => term).filter((term) => term?.name && Date.parse(term.end_at) < now);
  return ended.sort((a, b) => Date.parse(b.end_at) - Date.parse(a.end_at))[0]?.name ?? null;
}

export function inTerm(term, wanted, now = Date.now()) {
  const name = wanted.trim().toLowerCase();
  if (name === "all") return true;
  if (name !== "current") return (term?.name ?? "").toLowerCase().includes(name);
  // Courses without term dates are ongoing shells, not classes.
  return Boolean(term?.start_at && term?.end_at) && Date.parse(term.start_at) <= now && now <= Date.parse(term.end_at);
}
