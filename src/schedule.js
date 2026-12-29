import { toIso } from "./dates.js";
import { UntError } from "./errors.js";

const HOME = "https://my.unt.edu";
const LOGIN = `${HOME}/psp/ps/?cmd=login&languageCd=ENG`;
// The page behind the "Classes & Enrollment" tile.
const CLASSES =
  `${HOME}/psc/ps/EMPLOYEE/SA/c/SSR_STUDENT_FL.SSR_START_PAGE_FL.GBL` +
  "?GMenu=SSR_STUDENT_FL&GComp=SSR_START_PAGE_FL&GPage=SSR_START_PAGE_FL&scname=CS_SSR_MANAGE_CLASSES_NAV";

const EMPTY_AFTER_MS = 10_000;
// How long the list must stay the same to count as complete.
const SETTLED_MS = 500;
// A list that matches the last complete one only needs a second look.
const SAME_AS_LAST_MS = 100;

// Runs in the page.
function readClasses() {
  const text = (element) => (element?.textContent ?? "").replace(/\s+/g, " ").trim();
  const field = (row, id) => {
    const value = text(row.querySelector(`span[id^="DERIVED_SSR_FL_${id}$"]`)).replace(/^(Days|Times):\s*/, "");
    return value && value !== "None" ? value : null;
  };

  const section = (row) => {
    const [, number, classNumber] = /Section (\S+) - Class Nbr (\d+)/.exec(text(row.cells[0])) ?? [];
    const [start, end] = (field(row, "SSR_ST_END_DT1") ?? "").split(" - ");
    return {
      section: number ?? null,
      class_number: classNumber ?? null,
      days: field(row, "SSR_DAYS1"),
      times: field(row, "SSR_DAYSTIMES1"),
      room: field(row, "SSR_DRV_ROOM1"),
      start: start || null,
      end: end || null,
    };
  };

  const classes = [...document.querySelectorAll('a[id^="DERIVED_SSR_FL_SSR_SCRTAB_DTLS$"]')].map((link) => {
    const index = link.id.split("$").pop();
    const label = text(link);
    const [, course, title] = /^(\S+ \S+)\s*(.*)$/.exec(label) ?? [null, label, ""];
    const summary = document.getElementById(`STDNT_ENRL_SSV1$${index}_row_0`);
    const [status, units, , grade] = summary ? [...summary.cells].map(text) : [];
    return {
      course,
      title,
      status: status || null,
      units: units ? Number(units) : null,
      grade: grade || null,
      sections: [...document.querySelectorAll(`tr[id^="STDNT_ENRL_SSVW$${index}_row_"]`)].map(section),
    };
  });

  const notices = [...document.querySelectorAll(".GBSA_class-change-dz")].map((notice) => ({
    class_number: notice.querySelector("[data-class-nbr]")?.dataset.classNbr ?? null,
    text: [".GBSA_class-change-heading", "p"].map((s) => text(notice.querySelector(s))).filter(Boolean).join(": "),
  }));

  return {
    user: document.getElementById("pt_sp_ss")?.getAttribute("user") ?? null,
    term: text(document.getElementById("TERM_VAL_TBL_DESCR")) || null,
    classes,
    notices,
  };
}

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
  return { term, classes: classes.map((c) => ({ ...c, sections: c.sections.map(withDates) })), notices };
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

    const { user, ...schedule } = await page.evaluate(readClasses);
    if (!user) return null;
    if (user === "GUEST") {
      // Signed-out visitors get a public version of the page, not a login form.
      if (!openedLogin) {
        openedLogin = true;
        await page.goto(LOGIN, { waitUntil: "domcontentloaded" });
      }
      return null;
    }
    if (!url.pathname.includes("SSR_STUDENT_FL")) {
      if (reopened++ < 2) await page.goto(CLASSES, { waitUntil: "domcontentloaded" });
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

export const classSchedule = { name: "myUNT", url: CLASSES, createReader };
