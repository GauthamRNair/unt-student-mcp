const centralTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZoneName: "longOffset",
});

/**
 * Rewrites a UTC timestamp in UNT's time zone. Canvas reports a deadline of 11:59 PM
 * as early the next day in UTC, which is easy to read as the wrong date.
 */
export function toCentral(timestamp) {
  if (!timestamp) return null;
  const parts = Object.fromEntries(centralTime.formatToParts(new Date(timestamp)).map((p) => [p.type, p.value]));
  const offset = parts.timeZoneName.replace("GMT", "");
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`;
}

/** "2030-02-01T23:59" in US Central to a UTC timestamp. A date alone means 11:59 PM. Null if it isn't a date. */
export function centralToUtc(text) {
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?$/.exec(text);
  const wall = match && Date.parse(`${match[1]}T${match[2] ?? "23:59"}:00Z`);
  if (!wall || new Date(wall).toISOString().slice(0, 10) !== match[1]) return null;
  // Try the offset on each side of a clock change and keep the one that reads back as asked.
  const wanted = new Date(wall).toISOString().slice(0, 19);
  const options = [5, 6].map((hours) => new Date(wall + hours * 3_600_000).toISOString());
  return options.find((utc) => toCentral(utc).startsWith(wanted)) ?? options[1];
}

/** Today in US Central, such as "2030-02-01". */
export const today = (now = Date.now()) => toCentral(new Date(now).toISOString()).slice(0, 10);

/** Whether text is a real date in the form "2030-02-01". */
export const isDate = (text) => /^\d{4}-\d{2}-\d{2}$/.test(text) && centralToUtc(text) !== null;

export function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The same day some months earlier, or the last day of that month if it is shorter. */
export function monthsBefore(date, months) {
  const [year, month, day] = date.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month - months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 - months, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "1/12/2030 02:05PM" or "Jan 12, 2030 02:05PM" to "2030-01-12T14:05". Text in any other form is returned unchanged. */
export function toIso(text) {
  const named = /^([a-z]{3})[a-z]*\.? (\d{1,2}), (\d{4}.*)$/i.exec(text ?? "");
  const number = named ? MONTHS.indexOf(named[1].toLowerCase()) + 1 : 0;
  const numeric = number ? `${number}/${named[2]}/${named[3]}` : (text ?? "");
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*([AP])M)?$/i.exec(numeric);
  if (!match) return text || null;
  const [, month, day, year, hour, minute, half] = match;
  const date = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  if (!hour) return date;
  const hour24 = (Number(hour) % 12) + (half.toUpperCase() === "P" ? 12 : 0);
  return `${date}T${String(hour24).padStart(2, "0")}:${minute}`;
}
