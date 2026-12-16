import { test } from "node:test";
import assert from "node:assert/strict";
import {
  instantBefore,
  parseRfc3339,
  utcDateOnly,
  type Rfc3339Instant,
} from "./rfc3339.ts";

type Vector =
  | readonly [input: string, unix: number, nanos: number, utcDate: string]
  | readonly [input: string, refused: null];

// Go 1.27.3 results for time.Parse(time.RFC3339, input): the instant's Unix
// seconds and nanoseconds and t.UTC().Format(time.DateOnly), or null where
// Go returns an error.
const vectors: readonly Vector[] = [
  ["2026-11-06T18:50:12Z", 1793991012, 0, "2026-11-06"],
  ["2026-11-06T18:50:12.5+05:30", 1793971212, 500000000, "2026-11-06"],
  ["2026-11-06 18:50:12Z", null],
  ["2026-02-30T00:00:00Z", null],
  ["2026-11-06T24:00:00Z", null],
  ["2026-11-06T18:50:60Z", null],
  ["2026-11-06t18:50:12Z", null],
  ["2026-11-06T18:50:12z", null],
  ["2026-11-06T1:50:12Z", 1793929812, 0, "2026-11-06"],
  ["2026-11-06T01:5:12Z", null],
  ["2026-11-06T01:50:1Z", null],
  ["2026-11-06T18:50:12,5Z", 1793991012, 500000000, "2026-11-06"],
  ["2026-11-06T18:50:12.Z", null],
  ["2026-11-06T18:50:12.", null],
  ["2026-11-06T18:50:12,Z", null],
  ["2026-11-06T18:50:12+0530", null],
  ["2026-11-06T18:50:12", null],
  ["2026-11-06T18:50:12+24:00", 1793904612, 0, "2026-11-05"],
  ["2026-11-06T18:50:12+00:60", 1793987412, 0, "2026-11-06"],
  ["2026-11-06T18:50:12+25:00", null],
  ["2026-11-06T18:50:12+00:61", null],
  ["2026-11-06T18:50:12-00:00", 1793991012, 0, "2026-11-06"],
  ["2026-11-06T18:50:12-24:00", 1794077412, 0, "2026-11-07"],
  ["2026-11-06T00:00:00+24:00", 1793836800, 0, "2026-11-05"],
  ["2026-11-06T18:50:12.123456789Z", 1793991012, 123456789, "2026-11-06"],
  ["2026-11-06T18:50:12.1234567891Z", 1793991012, 123456789, "2026-11-06"],
  ["2026-11-06T18:50:12.12345678999999Z", 1793991012, 123456789, "2026-11-06"],
  ["2026-11-06T18:50:12.0000001Z", 1793991012, 100, "2026-11-06"],
  ["2026-11-06T18:50:12.0000002Z", 1793991012, 200, "2026-11-06"],
  ["2026-11-06T18:50:12.000000000Z", 1793991012, 0, "2026-11-06"],
  ["0000-01-01T00:00:00+01:00", -62167222800, 0, "-0001-12-31"],
  ["0000-01-01T00:00:00Z", -62167219200, 0, "0000-01-01"],
  ["9999-12-31T23:59:59-24:00", 253402387199, 0, "10000-01-01"],
  ["9999-12-31T23:59:59Z", 253402300799, 0, "9999-12-31"],
  ["2024-02-29T00:00:00Z", 1709164800, 0, "2024-02-29"],
  ["2023-02-29T00:00:00Z", null],
  ["2000-02-29T00:00:00Z", 951782400, 0, "2000-02-29"],
  ["1900-02-29T00:00:00Z", null],
  ["2026-04-31T00:00:00Z", null],
  ["2026-00-10T00:00:00Z", null],
  ["2026-13-10T00:00:00Z", null],
  ["2026-11-00T00:00:00Z", null],
  ["2026-1-06T00:00:00Z", null],
  ["2026-11-6T00:00:00Z", null],
  ["226-11-06T00:00:00Z", null],
  ["+2026-11-06T00:00:00Z", null],
  ["-2026-11-06T00:00:00Z", null],
  ["20261-11-06T00:00:00Z", null],
  ["2026-11-06T18:50:12+05:30 ", null],
  [" 2026-11-06T18:50:12Z", null],
  ["2026-11-06T18:50:12ZZ", null],
  ["2026-11-06T18:50:12Z ", null],
  ["2026-11-06T18:50:12+5:30", null],
  ["2026-11-06T18:50:12+05:3", null],
  ["2026-11-06T18:50:12+05-30", null],
  ["2026-11-06T18:50:12*05:30", null],
  ["2026-11-06T18:50:12+05:30:00", null],
  ["2026-11-06T18:50:12.5", null],
  ["2026-11-06T18:50:12.5.5Z", null],
  ["2026-11-06T18:50:12.-5Z", null],
  ["2026-11-06T18:50:12.+5Z", null],
  ["2026-11-06T9:00:00+02:00", 1793948400, 0, "2026-11-06"],
  ["2026-11-06T123:00:00Z", null],
  ["2026-11-06T18:50:12.5,5Z", null],
  ["2026-11-06T18:50:12.５Z", null],
  ["２026-11-06T18:50:12Z", null],
  ["2026-11-06T18:5０:12Z", null],
  ["2026-11-06T18:50:12+0５:30", null],
  ["", null],
  ["not-a-time", null],
  ["2026-11-06T18:50:12+05:30Z", null],
  ["2026-11-06T18:50:12-05:30", 1794010812, 0, "2026-11-07"],
  ["2026-11-06T23:59:59-23:59", 1794095939, 0, "2026-11-07"],
  ["2026-11-06T00:00:00+23:59", 1793836860, 0, "2026-11-05"],
  ["2026-11-06T18:50:12.999999999999Z", 1793991012, 999999999, "2026-11-06"],
  ["2026-11-06T18:50:12,123456789Z", 1793991012, 123456789, "2026-11-06"],
  ["2026_11-06T18:50:12Z", null],
  ["2026-11_06T18:50:12Z", null],
  ["2026-11-06T18_50:12Z", null],
  ["2026-11-06T18:50_12Z", null],
  ["2026-11-06T18:50:12+05_30", null],
  ["2O26-11-06T18:50:12Z", null],
  ["2026-11-06T:50:12Z", null],
  ["2026-11-06T18:60:12Z", null],
  ["2026-11-06T18:50:11.9Z", 1793991011, 900000000, "2026-11-06"],
  ["2026-11-06T18:50:12.1Z", 1793991012, 100000000, "2026-11-06"],
  ["+202-11-06T00:00:00Z", null],
  [" 202-11-06T00:00:00Z", null],
  ["2026-11-06T18:50:12+0a:30", null],
  ["2026-11-06T18:50:12+05:3a", null],
];

function parsed(text: string): Rfc3339Instant {
  const instant = parseRfc3339(text);
  assert.notEqual(instant, null, `${text} should parse`);
  return instant!;
}

test("matches Go's RFC 3339 parse, instant, and UTC date vectors", () => {
  for (const vector of vectors) {
    const [input] = vector;
    const instant = parseRfc3339(input);
    if (vector[1] === null) {
      assert.equal(instant, null, `${JSON.stringify(input)} should be refused`);
      continue;
    }
    assert.deepEqual(
      instant,
      { unixSeconds: vector[1], nanoseconds: vector[2] },
      input,
    );
    assert.equal(utcDateOnly(instant!), vector[3], input);
  }
});

test("accepts the lenient forms Go's general layout parser takes", () => {
  assert.equal(parsed("2026-11-06T1:50:12Z").unixSeconds, 1793929812);
  assert.equal(parsed("2026-11-06T18:50:12,5Z").nanoseconds, 500000000);
  assert.equal(
    parsed("2026-11-06T18:50:12.12345678999999Z").nanoseconds,
    123456789,
  );
  assert.equal(parsed("2026-11-06T18:50:12+24:00").unixSeconds, 1793904612);
  assert.equal(parsed("2026-11-06T18:50:12+00:60").unixSeconds, 1793987412);
  assert.equal(
    parsed("2026-11-06T18:50:12-00:00").unixSeconds,
    parsed("2026-11-06T18:50:12Z").unixSeconds,
  );
});

// Each case is refused by one check; removing that check accepts the input.
const refusals: readonly (readonly [rule: string, input: string])[] = [
  ["a non-digit year", "2O26-11-06T18:50:12Z"],
  ["a signed year", "+202-11-06T00:00:00Z"],
  ["a space-padded year", " 202-11-06T00:00:00Z"],
  ["a missing date dash", "2026_11-06T18:50:12Z"],
  ["month zero", "2026-00-10T00:00:00Z"],
  ["month thirteen", "2026-13-10T00:00:00Z"],
  ["a one-digit month", "2026-1-06T00:00:00Z"],
  ["a second missing date dash", "2026-11_06T18:50:12Z"],
  ["a one-digit day", "2026-11-6T00:00:00Z"],
  ["day zero", "2026-11-00T00:00:00Z"],
  ["a day past the month's end", "2026-02-30T00:00:00Z"],
  ["a leap day outside a leap year", "1900-02-29T00:00:00Z"],
  ["a thirty-first in a thirty-day month", "2026-04-31T00:00:00Z"],
  ["a space for the T", "2026-11-06 18:50:12Z"],
  ["a lowercase t", "2026-11-06t18:50:12Z"],
  ["a missing hour", "2026-11-06T:50:12Z"],
  ["hour 24", "2026-11-06T24:00:00Z"],
  ["a missing hour colon", "2026-11-06T18_50:12Z"],
  ["a one-digit minute", "2026-11-06T01:5:12Z"],
  ["minute 60", "2026-11-06T18:60:12Z"],
  ["a missing minute colon", "2026-11-06T18:50_12Z"],
  ["a one-digit second", "2026-11-06T01:50:1Z"],
  ["second 60", "2026-11-06T18:50:60Z"],
  ["a bare period before the zone", "2026-11-06T18:50:12.Z"],
  ["a lowercase z", "2026-11-06T18:50:12z"],
  ["a missing zone", "2026-11-06T18:50:12"],
  ["an offset without a colon", "2026-11-06T18:50:12+0530"],
  ["a one-digit offset hour", "2026-11-06T18:50:12+5:30"],
  ["an offset with a dash for its colon", "2026-11-06T18:50:12+05-30"],
  ["a one-digit offset minute", "2026-11-06T18:50:12+05:3"],
  ["a non-digit offset hour", "2026-11-06T18:50:12+0a:30"],
  ["a non-digit offset minute", "2026-11-06T18:50:12+05:3a"],
  ["an offset hour above 24", "2026-11-06T18:50:12+25:00"],
  ["an offset minute above 60", "2026-11-06T18:50:12+00:61"],
  ["an offset without a sign", "2026-11-06T18:50:12*05:30"],
  ["text after the zone", "2026-11-06T18:50:12Z "],
  ["text after an offset", "2026-11-06T18:50:12+05:30Z"],
];

for (const [rule, input] of refusals)
  test(`negative: refuses ${rule}`, () => {
    assert.equal(parseRfc3339(input), null, JSON.stringify(input));
  });

test("negative: orders instants to the nanosecond, below Date's milliseconds", () => {
  const a = parsed("2026-11-06T18:50:12.0000001Z");
  const b = parsed("2026-11-06T18:50:12.0000002Z");
  assert.equal(instantBefore(a, b), true);
  assert.equal(instantBefore(b, a), false);
  assert.equal(instantBefore(a, a), false);
});

test("negative: orders instants by seconds before nanoseconds", () => {
  const early = parsed("2026-11-06T18:50:11.9Z");
  const late = parsed("2026-11-06T18:50:12.1Z");
  assert.equal(instantBefore(early, late), true);
  assert.equal(instantBefore(late, early), false);
});

test("negative: the UTC date follows the instant, not the written date", () => {
  assert.equal(utcDateOnly(parsed("2026-11-06T00:00:00+24:00")), "2026-11-05");
  assert.equal(utcDateOnly(parsed("2026-11-06T18:50:12-05:30")), "2026-11-07");
  assert.equal(utcDateOnly(parsed("0000-01-01T00:00:00+01:00")), "-0001-12-31");
});
