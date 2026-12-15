import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseDuration,
  formatDuration,
  isDateOnly,
  DurationParseError,
} from "./time.ts";

const vectors = JSON.parse(
  readFileSync(new URL("./vectors/time.json", import.meta.url), "utf8"),
) as Record<string, any>[];

test("matches Go duration and date vectors", () => {
  for (const v of vectors) {
    if (v.kind === "parse") {
      if (v.error)
        assert.throws(
          () => parseDuration(v.input),
          (e: unknown) =>
            e instanceof DurationParseError && e.message === v.error,
        );
      else assert.equal(parseDuration(v.input), BigInt(v.nanoseconds), v.input);
    } else if (v.kind === "format")
      assert.equal(formatDuration(BigInt(v.nanoseconds)), v.expected);
    else if (v.kind === "date")
      assert.equal(isDateOnly(v.input), v.valid, v.input);
  }
});

test("duration units, overflow, and signed bounds", () => {
  assert.equal(parseDuration("+0"), 0n);
  assert.equal(parseDuration("1h2m3.004005006s"), 3723004005006n);
  assert.equal(parseDuration("-9223372036854775808ns"), -9223372036854775808n);
  assert.throws(() => parseDuration("5"), {
    message: 'time: missing unit in duration "5"',
  });
  assert.throws(() => parseDuration("9223372036854775808ns"), {
    message: 'time: invalid duration "9223372036854775808ns"',
  });
  assert.throws(() => parseDuration("1xs"), {
    message: 'time: unknown unit "xs" in duration "1xs"',
  });
  assert.throws(() => parseDuration("1constructor"), {
    message: 'time: unknown unit "constructor" in duration "1constructor"',
  });
  assert.throws(() => parseDuration("5é"), {
    message: 'time: unknown unit "\\xc3\\xa9" in duration "5\\xc3\\xa9"',
  });
  assert.equal(
    formatDuration(-9223372036854775808n),
    "-2562047h47m16.854775808s",
  );
  assert.equal(formatDuration(1001n), "1.001µs");
});

test("calendar validation handles leap years and exact syntax", () => {
  assert.equal(isDateOnly("2026-02-29"), false);
  assert.equal(isDateOnly("2028-02-29"), true);
  assert.equal(isDateOnly("1900-02-29"), false);
  assert.equal(isDateOnly("2000-02-29"), true);
  assert.equal(isDateOnly("2026-2-3"), false);
});
