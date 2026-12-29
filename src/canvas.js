const HOME = "https://unt.instructure.com";
const API = "/api/v1/";
const MAX_PAGES = 20;
const PARALLEL = 6;

/** Resolves an API path, refusing anything that would leave the Canvas API. */
export function apiUrl(path) {
  const url = new URL(path, HOME);
  if (url.origin !== HOME || !url.pathname.startsWith(API)) {
    throw new Error(`Only Canvas paths that start with ${API} are allowed.`);
  }
  // Reading a conversation marks it as read unless told not to.
  if (url.pathname.startsWith(`${API}conversations/`)) url.searchParams.set("auto_mark_as_read", "false");
  return url.href;
}

// Requests are made from the Canvas page, so they carry the student's session.
async function request(page, url) {
  const response = await page.evaluate(async (target) => {
    const r = await fetch(target, { headers: { Accept: "application/json" } });
    return { ok: r.ok, status: r.status, link: r.headers.get("link") ?? "", text: await r.text() };
  }, url);
  let body = null;
  try {
    body = JSON.parse(response.text.replace(/^while\(1\);/, ""));
  } catch {
    // Not JSON. Callers check the status first.
  }
  return { ...response, body };
}

function nextPage(link) {
  const match = /<([^>]+)>;\s*rel="next"/.exec(link);
  return match && apiUrl(match[1]);
}

function createApi(page) {
  const getAll = async (path) => {
    let url = apiUrl(path);
    const items = [];
    for (let n = 0; url && n < MAX_PAGES; n++) {
      const { ok, status, link, body } = await request(page, url);
      if (!ok || body === null) {
        const reason = body?.errors?.[0]?.message ?? (ok ? "unexpected response" : "request refused");
        throw new Error(`Canvas returned ${status} for ${path}: ${reason}`);
      }
      if (!Array.isArray(body)) return { data: body, truncated: false };
      items.push(...body);
      url = nextPage(link);
    }
    return { data: items, truncated: Boolean(url) };
  };
  return { getAll, get: async (path) => (await getAll(path)).data };
}

/** A session source that signs in to Canvas and then runs `query` with the API. */
export const canvas = (query) => ({
  name: "Canvas",
  query,
  url: `${HOME}${API}users/self`,
  createReader: () => {
    let openedLogin = false;
    return async (page) => {
      const { origin, pathname } = new URL(page.url());
      if (origin !== HOME || pathname.startsWith("/login")) return null;
      if (!(await request(page, apiUrl(`${API}users/self`))).ok) {
        if (!openedLogin) {
          openedLogin = true;
          await page.goto(`${HOME}/login`, { waitUntil: "domcontentloaded" });
        }
        return null;
      }
      return { result: await query(createApi(page)) };
    };
  },
});

/**
 * Lists courses with term and scores. Once a term ends, Canvas lists most courses
 * by id only, but still describes them when asked for one at a time.
 */
export async function listCourses(api) {
  const include = "include[]=term&include[]=total_scores";
  const courses = await api.get(`${API}courses?${include}&state[]=available&state[]=completed&per_page=100`);
  const unnamed = courses.filter((course) => !course.name);
  const details = new Map();
  for (let i = 0; i < unnamed.length; i += PARALLEL) {
    await Promise.all(
      unnamed.slice(i, i + PARALLEL).map(async ({ id }) => {
        const course = await api.get(`${API}courses/${id}?${include}`).catch(() => null);
        if (course) details.set(id, course);
      })
    );
  }
  return courses.map((course) => details.get(course.id) ?? course);
}

export function inTerm(term, wanted, now = Date.now()) {
  const name = wanted.trim().toLowerCase();
  if (name === "all") return true;
  if (name !== "current") return (term?.name ?? "").toLowerCase().includes(name);
  // Courses without term dates are ongoing shells, not classes.
  return Boolean(term?.start_at && term?.end_at) && Date.parse(term.start_at) <= now && now <= Date.parse(term.end_at);
}
