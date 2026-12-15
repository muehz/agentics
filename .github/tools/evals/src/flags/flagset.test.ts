import assert from "node:assert/strict";
import test from "node:test";
import { FlagSet, repeatRejecting } from "./flagset.ts";

test("Go argument forms, bools and positional stopping", () => {
  for (const argv of [["--skill", "x"], ["-skill=x"], ["--skill=x"]]) {
    const fs = new FlagSet("test");
    const skill = fs.string("skill", "default", "skill");
    assert.deepEqual(fs.parse(argv), { status: "ok" });
    assert.equal(skill.value, "x");
  }
  const fs = new FlagSet("test");
  const json = fs.bool("json", false, "json");
  fs.string("repo", "", "repo");
  fs.parse(["--json", "x", "--repo", "r"]);
  assert.equal(json.value, true);
  assert.deepEqual(fs.args(), ["x", "--repo", "r"]);
  assert.equal(fs.isSet("repo"), false);
  fs.parse(["--json=false", "--", "--repo"]);
  assert.equal(json.value, false);
  assert.deepEqual(fs.args(), ["--repo"]);
  fs.parse(["-"]);
  assert.deepEqual(fs.args(), ["-"]);
});

test("exact diagnostics and help behavior", () => {
  const fs = new FlagSet("test");
  fs.string("skill", "", "skill");
  fs.bool("json", false, "json");
  fs.duration("timeout", 0n, "timeout");
  for (const [argv, message] of [
    [["--bogus"], "flag provided but not defined: -bogus"],
    [["--skill"], "flag needs an argument: -skill"],
    [["--timeout", "5"], 'invalid value "5" for flag -timeout: parse error'],
    [["--json=x"], 'invalid boolean value "x" for -json: parse error'],
    [["---x"], "bad flag syntax: ---x"],
    [["-=x"], "bad flag syntax: -=x"],
  ] as const) {
    assert.deepEqual(fs.parse([...argv]), { status: "error", message });
  }
  for (const arg of ["-h", "--h", "-help", "--help"])
    assert.deepEqual(fs.parse([arg]), { status: "help" });
  const h = fs.bool("h", false, "h");
  assert.deepEqual(fs.parse(["-h"]), { status: "ok" });
  assert.equal(h.value, true);
});

test("ordinary repeats, explicit defaults, and repeat rejection", () => {
  const fs = new FlagSet("test");
  const skill = fs.string("skill", "default", "skill");
  assert.equal(fs.isSet("skill"), false);
  fs.parse(["--skill", "default"]);
  assert.equal(fs.isSet("skill"), true, "explicit default not counted as set");
  fs.parse(["--skill=a", "--skill=b"]);
  assert.equal(skill.value, "b");
  fs.parse(["--skill="]);
  assert.equal(skill.value, "");
  const once = repeatRejecting();
  fs.value("once", once, "once");
  assert.deepEqual(
    fs.parse(["--once=a", "--once=b"]),
    {
      status: "error",
      message:
        'invalid value "b" for flag -once: flag specified more than once',
    },
    "repeat accepted",
  );
  assert.equal(once.wasSet, true);
  assert.equal(once.string(), "a");
});

test("integer base zero syntax, native bounds and duration values", () => {
  const fs = new FlagSet("test");
  const count = fs.int("n", 0, "count");
  const timeout = fs.duration("timeout", 0n, "timeout");
  for (const [text, value] of [
    ["0x10", 16n],
    ["075", 61n],
    ["0o17", 15n],
    ["0b11", 3n],
    ["+1_000", 1000n],
    ["0x_FF", 255n],
    ["-9223372036854775808", -(1n << 63n)],
  ] as const) {
    assert.deepEqual(fs.parse([`--n=${text}`]), { status: "ok" });
    assert.equal(count.value, value);
  }
  for (const text of ["08", "1__2", "_1", "1_", "1.0", "", " 1"])
    assert.deepEqual(fs.parse([`--n=${text}`]), {
      status: "error",
      message: `invalid value "${text}" for flag -n: parse error`,
    });
  assert.deepEqual(fs.parse(["--n=9223372036854775808"]), {
    status: "error",
    message:
      'invalid value "9223372036854775808" for flag -n: value out of range',
  });
  fs.parse(["--timeout=1h30m"]);
  assert.equal(timeout.value, 5400000000000n);
});

test("unsigned overflow precedes later syntax and underscore errors", () => {
  const fs = new FlagSet("test");
  fs.int("n", 0, "count");
  for (const text of [
    "18446744073709551616x",
    "18446744073709551616_",
    "_18446744073709551616",
  ])
    assert.deepEqual(fs.parse([`--n=${text}`]), {
      status: "error",
      message: `invalid value "${text}" for flag -n: value out of range`,
    });
  for (const text of ["9223372036854775808x", "9223372036854775808_"])
    assert.deepEqual(fs.parse([`--n=${text}`]), {
      status: "error",
      message: `invalid value "${text}" for flag -n: parse error`,
    });
});
