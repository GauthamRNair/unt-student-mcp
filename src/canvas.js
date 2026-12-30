import { setTimeout as sleep } from "node:timers/promises";
import { SignInRequired, UntError } from "./errors.js";
import { openPage } from "./open.js";

const HOME = "https://unt.instructure.com";
const API = "/api/v1/";
const MAX_PAGES = 20;
// Canvas starts refusing requests when many are open at once, so the rest wait their turn.
const PARALLEL = 10;
const MAX_PLANNED = 40;
// How long to go without asking again about a course that Canvas doesn't describe.
const HIDDEN_MS = 60 * 60_000;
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

// Canvas only answers a POST with the token from its own cookie.
async function postHeaders(http) {
  const { cookies } = await http.storageState();
  const token = cookies.find(({ name, domain }) => name === "_csrf_token" && HOME.endsWith(domain.replace(/^\./, "")))?.value;
  if (!token) throw new Error("There is no token.");
  return { "Content-Type": "application/json", "X-CSRF-Token": decodeURIComponent(token) };
}

// The same request without a browser, once the student has signed in.
const fetchDirectly = (http) => async ({ url, timeout, body }) => {
  let answer;
  let type;
  try {
    const options = { headers: { Accept: "application/json" }, timeout, maxRedirects: 0 };
    const response = await (body ? http.post(url, { ...options, data: body, headers: { ...options.headers, ...(await postHeaders(http)) } }) : http.get(url, options));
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

const queues = new WeakMap();

// Calls that share a connection share its limit too.
function limited(connection, send) {
  if (!queues.has(connection)) queues.set(connection, { open: 0, waiting: [] });
  const queue = queues.get(connection);
  return async (request) => {
    if (queue.open >= PARALLEL) await new Promise((resolve) => queue.waiting.push(resolve));
    else queue.open += 1;
    try {
      return await send(request);
    } finally {
      const next = queue.waiting.shift();
      if (next) next();
      else queue.open -= 1;
    }
  };
}

const checks = new WeakMap();

// Calls made together need only one check that the session is still good.
function checkSession(connection, send) {
  let check = checks.get(connection);
  if (!check) {
    check = createApi(send).get(`${API}users/self`);
    checks.set(connection, check);
    const done = () => checks.delete(connection);
    check.then(done, done);
  }
  return check;
}

/**
 * Starts the requests that the same call needed last time all at once, because each trip to
 * Canvas can take longer than the answer. Every answer is still new. One that turns out not
 * to be needed is dropped, and anything that wasn't expected is requested as usual.
 */
function planned(send, requests = []) {
  const keyOf = ({ url, body = "" }) => `${url} ${body}`;
  const asked = new Map();
  const early = new Map(
    requests.map((request) => {
      const answer = send(request);
      answer.catch(() => {});
      return [keyOf(request), answer];
    })
  );
  return {
    asked,
    send: (request) => {
      const key = keyOf(request);
      asked.set(key, request);
      const answer = early.get(key);
      early.delete(key);
      return answer ?? send(request);
    },
  };
}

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

function createApi(send, { hidden = new Map(), compared } = {}) {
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
  const getList = async (path) => {
    const items = await get(path);
    if (!Array.isArray(items)) throw new UntError(`Canvas sent an unexpected answer for ${path.split("?")[0]}.`);
    return items;
  };
  // Runs a read-only query with Canvas's GraphQL API. Resolves to null if there is no complete answer,
  // and then the caller uses the API above, which also explains what is wrong.
  const query = async (text) => {
    try {
      const { status, text: answer } = await send({ url: `${HOME}/api/graphql`, timeout: REQUEST_MS, body: JSON.stringify({ query: text }) });
      const { data, errors } = status === 200 ? JSON.parse(answer.replace(/^while\(1\);/, "")) : {};
      return errors ? null : (data ?? null);
    } catch {
      return null;
    }
  };
  return { getAll, get, getList, query, hidden, compared };
}

/**
 * A session source that signs in to Canvas and then runs `query` with the API.
 * Calls with the same `key` are expected to need the same requests.
 */
export const canvas = (query, key) => ({
  name: "Canvas",
  query,
  url: `${HOME}${API}users/self`,
  readDirectly: async (http, { plans }) => {
    const send = limited(http, fetchDirectly(http));
    // Canvas shows some courses to anyone, so an answer alone doesn't prove the session is still good.
    const check = checkSession(http, send);
    if (!plans.has("hidden courses")) plans.set("hidden courses", new Map());
    const hidden = plans.get("hidden courses");
    if (!plans.has("compared courses")) plans.set("compared courses", new Map());
    const compared = plans.get("compared courses");
    const plan = planned(send, plans.get(key));
    const [session, result] = await Promise.allSettled([check, query(createApi(plan.send, { hidden, compared }))]);
    if (session.status === "rejected") throw session.reason;
    if (result.status === "rejected") throw result.reason;
    if (key) plans.set(key, [...plan.asked.values()].slice(0, MAX_PLANNED));
    return { result: result.value };
  },
  createReader: () => {
    let openedLogin = false;
    return async (page) => {
      const { origin, pathname } = new URL(page.url());
      if (origin !== HOME || pathname.startsWith("/login")) return null;
      const api = createApi(limited(page, (request) => page.evaluate(fetchInPage, request)));
      try {
        await api.get(`${API}users/self`);
      } catch (error) {
        if (!(error instanceof SignInRequired)) throw error;
        if (!openedLogin) {
          openedLogin = true;
          await openPage(page, `${HOME}/login`);
        }
        return null;
      }
      return { result: await query(api) };
    };
  },
});

/**
 * Lists courses with term and scores. Once a term ends, Canvas lists most courses
 * by id only, but still describes some of them when asked for one at a time. The others
 * aren't asked about again for an hour. If one opens up, the list itself has its name.
 */
export async function listCourses(api) {
  const include = "include[]=term&include[]=total_scores";
  const courses = await api.getList(`${API}courses?${include}&state[]=available&state[]=completed&per_page=100`);
  const isHidden = ({ id }) => Date.now() - (api.hidden?.get(id) ?? -Infinity) < HIDDEN_MS;
  const unnamed = courses.filter((course) => !course.name && !isHidden(course));
  const details = new Map();
  await Promise.all(
    unnamed.map(async ({ id }) => {
      try {
        const course = await api.get(`${API}courses/${id}?${include}`);
        details.set(id, course);
        if (!course.name) api.hidden?.set(id, Date.now());
      } catch (error) {
        if (!(error instanceof CanvasRefused)) throw error;
        api.hidden?.set(id, Date.now());
      }
    })
  );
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
