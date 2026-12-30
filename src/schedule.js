import { toIso } from "./dates.js";
import { getPage } from "./direct.js";
import { SignInRequired, UntError } from "./errors.js";
import { parseHtml } from "./html.js";
import { openPage } from "./open.js";
import { formWith, targetOf, walk } from "./plain-sign-in.js";

const HOME = "https://my.unt.edu";
const LOGIN = `${HOME}/psp/ps/?cmd=login&languageCd=ENG`;
// Where a login leads.
const HOME_PAGE = "/psc/ps/EMPLOYEE/SA/c/NUI_FRAMEWORK.PT_LANDINGPAGE.GBL";
// The page behind the "Classes & Enrollment" tile.
const CLASSES =
  `${HOME}/psc/ps/EMPLOYEE/SA/c/SSR_STUDENT_FL.SSR_START_PAGE_FL.GBL` +
  "?GMenu=SSR_STUDENT_FL&GComp=SSR_START_PAGE_FL&GPage=SSR_START_PAGE_FL&scname=CS_SSR_MANAGE_CLASSES_NAV";

const EMPTY_AFTER_MS = 10_000;
// How long the list must stay the same to count as complete.
const SETTLED_MS = 500;
// A list that matches the last complete one only needs a second look.
const SAME_AS_LAST_MS = 90;

const isRow = (prefix) => (element) => element.tag === "tr" && element.id.startsWith(prefix);
const text = (element) => element?.text() ?? "";

function readSection(row) {
  const field = (id) => {
    const span = row.first((e) => e.tag === "span" && e.id.startsWith(`DERIVED_SSR_FL_${id}$`));
    const value = text(span).replace(/^(Days|Times):\s*/, "");
    return value && value !== "None" ? value : null;
  };
  const [, number, classNumber] = /Section (\S+) - Class Nbr (\d+)/.exec(text(row.first("td"))) ?? [];
  const [start, end] = (field("SSR_ST_END_DT1") ?? "").split(" - ");
  return {
    section: number ?? null,
    class_number: classNumber ?? null,
    days: field("SSR_DAYS1"),
    times: field("SSR_DAYSTIMES1"),
    room: field("SSR_DRV_ROOM1"),
    start: start || null,
    end: end || null,
  };
}

/** What the class page shows. `user` is "GUEST" on the public version of the page. */
export function readClasses(html) {
  // Asked for by itself, the list comes as HTML inside XML.
  const page = parseHtml(html.replace(/<!\[CDATA\[|\]\]>/g, ""));
  const byId = (id) => page.first((element) => element.id === id);

  const links = page.all((e) => e.tag === "a" && e.id.startsWith("DERIVED_SSR_FL_SSR_SCRTAB_DTLS$"));
  const classes = links.map((link) => {
    const index = link.id.split("$").pop();
    const label = text(link);
    const [, course, title] = /^(\S+ \S+)\s*(.*)$/.exec(label) ?? [null, label, ""];
    const [status, units, , grade] = byId(`STDNT_ENRL_SSV1$${index}_row_0`)?.all("td").map(text) ?? [];
    return {
      course,
      title,
      status: status || null,
      units: units ? Number(units) : null,
      grade: grade || null,
      sections: page.all(isRow(`STDNT_ENRL_SSVW$${index}_row_`)).map(readSection),
    };
  });

  const notices = page.all((e) => e.hasClass("GBSA_class-change-dz")).map((notice) => ({
    class_number: notice.first((e) => "data-class-nbr" in e.attributes)?.attributes["data-class-nbr"] ?? null,
    text: [(e) => e.hasClass("GBSA_class-change-heading"), "p"].map((test) => text(notice.first(test))).filter(Boolean).join(": "),
  }));

  return {
    user: byId("pt_sp_ss")?.attributes.user ?? null,
    term: text(byId("TERM_VAL_TBL_DESCR")) || null,
    classes,
    notices,
  };
}

// A class always has a section with a number, and a status such as Enrolled.
const isComplete = ({ status, sections }) => Boolean(status && sections.length && sections.every((s) => s.class_number));

function checked({ term, classes, notices }) {
  if (!term && !classes.length) {
    throw new UntError(
      "myUNT opened, but it didn't show a class list. It may be asking the user to choose a term, or the page may have changed."
    );
  }
  if (classes.length && classes.every((c) => !c.sections.length)) {
    throw new UntError("myUNT listed classes, but their sections could not be read. The page may have changed.");
  }
  const withDates = (section) => ({ ...section, start: toIso(section.start), end: toIso(section.end) });
  const unread = classes.filter((c) => !isComplete(c)).map((c) => c.course);
  return {
    term,
    classes: classes.map((c) => ({ ...c, sections: c.sections.map(withDates) })),
    notices,
    ...(unread.length && { problem: `Some details of ${unread.join(", ")} could not be read, so this may be incomplete. The page may have changed.` }),
  };
}

/**
 * Where the class list itself comes from. The page only loads it into place, and its form
 * holds the address. Resolves to null if the page has none.
 */
export function findListAddress(html) {
  const forms = parseHtml(html).all("form").map((form) => form.attributes.action ?? "");
  const action = forms.find((address) => address.includes("/SSR_STUDENT_FL.SSR_COMPONENT_FL.GBL?"));
  if (!action) return null;
  const url = new URL(action, HOME);
  if (url.origin !== HOME) return null;
  // The number belongs to the browser window. The IC values ask for the list without the page around it.
  url.pathname = url.pathname.replace(/^\/psc\/ps_\w+\//, "/psc/ps/");
  return url.href;
}

function createReader(last) {
  let openedLogin = false;
  let reopened = 0;
  let arrivedAt = null;
  let previous = null;
  let unchangedSince = null;

  return async (page) => {
    const url = new URL(page.url());
    if (url.origin !== HOME || (await page.locator("#userid").count())) return null;

    const { user, ...schedule } = readClasses(await page.content());
    if (!user) return null;
    if (user === "GUEST") {
      // Signed-out visitors get a public version of the page, not a login form.
      if (!openedLogin) {
        openedLogin = true;
        await openPage(page, LOGIN);
      }
      return null;
    }
    if (!url.pathname.includes("SSR_STUDENT_FL")) {
      if (reopened++ < 2) await openPage(page, CLASSES);
      return null;
    }

    // The list fills in after the page loads, so wait until it stops changing.
    arrivedAt ??= Date.now();
    const current = JSON.stringify(schedule);
    if (current !== previous) unchangedSince = Date.now();
    previous = current;
    if (schedule.classes.length) {
      const unchangedFor = Date.now() - unchangedSince;
      if (unchangedFor < SAME_AS_LAST_MS) return null;
      const result = checked(schedule);
      const same = JSON.stringify(result) === JSON.stringify(last);
      return same || unchangedFor >= SETTLED_MS ? result : null;
    }
    return Date.now() - arrivedAt > EMPTY_AFTER_MS ? checked(schedule) : null;
  };
}

// The list for the term that myUNT opens by default, without the page around it.
const LIST = `${HOME}/psc/ps/EMPLOYEE/SA/c/SSR_STUDENT_FL.SSR_COMPONENT_FL.GBL?Page=SSR_VW_CLASS_FL&ICAJAX=1&ICMDTarget=start`;

/**
 * Signs in with plain requests. The login page has one ordinary form. Resolves to the address of
 * the class list, or to null as soon as anything is different.
 */
function signInDirectly(http, { login: savedLogin, sending, accepted, rejected }) {
  let sent = false;
  const next = async (page) => {
    const login = formWith(page, "userid");
    if (login) {
      if (sent) return void (await rejected());
      if (login !== formWith(page, "pwd") || targetOf(page, login).origin !== HOME) return null;
      const { user, password } = await savedLogin();
      sent = true;
      await sending();
      // The page's own script fills in the time zone.
      return { form: login, extra: { userid: user, pwd: password, timezoneOffset: String(new Date().getTimezoneOffset()) } };
    }
    if (!sent || page.url.pathname !== new URL(LIST).pathname) return null;
    if (readClasses(page.html).user === "GUEST") return null;
    await accepted();
    return { result: LIST };
  };
  // Only a login that was right leads to the home page, which isn't needed itself.
  const instead = async ({ pathname }) => {
    if (!sent || pathname !== HOME_PAGE) return null;
    await accepted();
    return LIST;
  };
  return walk(http, LOGIN, { origins: [HOME], next, instead });
}

export const classSchedule = {
  name: "myUNT",
  site: "myunt",
  url: CLASSES,
  // Signed-out visitors get a public version of the class page, which takes long and has no login form.
  signInUrl: LOGIN,
  signInDirectly,
  // The home page after the login keeps the browser busy for seconds, and nothing on it is needed.
  passOver: { path: HOME_PAGE, to: CLASSES },
  login: { origin: "https://my.unt.edu", user: "userid", password: "pwd", button: 'input[type="submit"]' },
  createReader,
  checkDirect: true,
  findAddress: async (page) => findListAddress(await page.content()) ?? CLASSES,
  readDirectly: async (http, { address }) => {
    const { user, ...schedule } = readClasses(await getPage(http, classSchedule.name, address, { redirects: 2 }));
    // An empty list may still be filling in, and problems are explained by the browser.
    if (user === "GUEST" || !schedule.classes.length || !schedule.classes.every(isComplete)) {
      throw new SignInRequired("myUNT has to be opened in the browser.");
    }
    return checked(schedule);
  },
};
