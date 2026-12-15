/**
 * An instant parsed from RFC 3339 text: whole seconds since the Unix epoch
 * plus the nanoseconds within that second. Nanoseconds are kept apart because
 * a Date carries only milliseconds and can tie distinct instants.
 */
export interface Rfc3339Instant {
  readonly unixSeconds: number;
  readonly nanoseconds: number;
}

function isDigitAt(text: string, i: number): boolean {
  const c = text.charCodeAt(i);
  return c >= 48 && c <= 57;
}

function leap(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysIn(month: number, year: number): number {
  if (month === 2) return leap(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** Days from 1970-01-01 to the proleptic Gregorian civil date. */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = (month + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(days: number): [number, number, number] {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe -
      Math.floor(doe / 1460) +
      Math.floor(doe / 36524) -
      Math.floor(doe / 146096)) /
      365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (month <= 2 ? 1 : 0), month, day];
}

/**
 * Parses an RFC 3339 timestamp and returns null for invalid input. In addition
 * to strict RFC 3339, it accepts a one-digit hour, a comma before the
 * fraction, any number of fraction digits (truncated to nanoseconds), and zone
 * offsets up to 24 hours and 60 minutes.
 */
export function parseRfc3339(text: string): Rfc3339Instant | null {
  // Every character the layout accepts is ASCII, so any non-ASCII character
  // fails a digit or literal check before UTF-16 and byte indexes can diverge.
  let i = 0;
  const fixed = (width: number): number | null => {
    for (let k = 0; k < width; k++) if (!isDigitAt(text, i + k)) return null;
    const value = Number(text.slice(i, i + width));
    i += width;
    return value;
  };
  const literal = (c: string): boolean => {
    if (text[i] !== c) return false;
    i++;
    return true;
  };
  const year = fixed(4);
  if (year === null || !literal("-")) return null;
  const month = fixed(2);
  if (month === null || month < 1 || month > 12 || !literal("-")) return null;
  const day = fixed(2);
  if (day === null || !literal("T")) return null;
  if (!isDigitAt(text, i)) return null;
  const hour = fixed(isDigitAt(text, i + 1) ? 2 : 1)!;
  if (hour >= 24 || !literal(":")) return null;
  const minute = fixed(2);
  if (minute === null || minute >= 60 || !literal(":")) return null;
  const second = fixed(2);
  if (second === null || second >= 60) return null;
  let nanoseconds = 0;
  if ((text[i] === "." || text[i] === ",") && isDigitAt(text, i + 1)) {
    let end = i + 1;
    while (isDigitAt(text, end)) end++;
    nanoseconds = Number(
      text
        .slice(i + 1, end)
        .slice(0, 9)
        .padEnd(9, "0"),
    );
    i = end;
  }
  let offset = 0;
  if (text[i] === "Z") i++;
  else {
    const zone = text.slice(i, i + 6);
    if (zone.length < 6 || zone[3] !== ":") return null;
    const twoDigits = (at: number): number | null =>
      isDigitAt(zone, at) && isDigitAt(zone, at + 1)
        ? Number(zone.slice(at, at + 2))
        : null;
    const zoneHour = twoDigits(1);
    const zoneMinute = twoDigits(4);
    i += 6;
    if (zoneHour === null || zoneMinute === null) return null;
    if (zoneHour > 24 || zoneMinute > 60) return null;
    if (zone[0] !== "+" && zone[0] !== "-") return null;
    offset = (zoneHour * 60 + zoneMinute) * 60 * (zone[0] === "-" ? -1 : 1);
  }
  if (i !== text.length) return null;
  if (day < 1 || day > daysIn(month, year)) return null;
  const unixSeconds =
    daysFromCivil(year, month, day) * 86400 +
    hour * 3600 +
    minute * 60 +
    second -
    offset;
  return { unixSeconds, nanoseconds };
}

/** Reports whether a is strictly before b, to the nanosecond. */
export function instantBefore(a: Rfc3339Instant, b: Rfc3339Instant): boolean {
  return (
    a.unixSeconds < b.unixSeconds ||
    (a.unixSeconds === b.unixSeconds && a.nanoseconds < b.nanoseconds)
  );
}

/**
 * Formats the instant's UTC calendar date. A year below zero carries a minus
 * sign before four padded digits.
 */
export function utcDateOnly(instant: Rfc3339Instant): string {
  const [year, month, day] = civilFromDays(
    Math.floor(instant.unixSeconds / 86400),
  );
  const yearText =
    (year < 0 ? "-" : "") + String(Math.abs(year)).padStart(4, "0");
  return `${yearText}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
