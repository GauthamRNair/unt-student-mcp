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

/** "1/12/2030 02:05PM" to "2030-01-12T14:05". Text in any other form is returned unchanged. */
export function toIso(text) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*([AP])M)?$/i.exec(text ?? "");
  if (!match) return text || null;
  const [, month, day, year, hour, minute, half] = match;
  const date = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  if (!hour) return date;
  const hour24 = (Number(hour) % 12) + (half.toUpperCase() === "P" ? 12 : 0);
  return `${date}T${String(hour24).padStart(2, "0")}:${minute}`;
}
