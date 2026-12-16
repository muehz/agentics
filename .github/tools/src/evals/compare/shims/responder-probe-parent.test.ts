import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { compileFunction } from "node:vm";

// The probe is executable; load only its observation factory with inert bindings.
const source = readFileSync(
  new URL("./responder-probe.ts", import.meta.url),
  "utf8",
);
const start = source.indexOf("const observation = () => ({");
const end = source.indexOf("\nsend(observation());", start);
assert.ok(start >= 0 && end > start);
const factory = compileFunction(
  stripTypeScriptTypes(source.slice(start, end)) + "\nreturn observation;",
  [
    "first",
    "readyMs",
    "existsSync",
    "marker",
    "watch",
    "readFileSync",
    "descendants",
    "atOutput",
    "variants",
    "readdirSync",
    "records",
    "join",
  ],
);
const matching = { pid: 404, parentPid: 101, complete: true };
const other = { pid: 303, parentPid: 202, complete: true };

for (const [name, rows, expected] of [
  ["another variant sorts first", [other, matching], matching],
  ["reported variant sorts first", [matching, other], matching],
  ["no child matches the reported variant", [other], null],
] as const) {
  test(`responder witness parent correlation: ${name}`, () => {
    const observation = factory(
      { state: { shimPid: 101, status: 70 } },
      0,
      () => false,
      "marker",
      "watch",
      () => assert.fail("unexpected filesystem read"),
      () => rows,
      null,
      [],
      () => [],
      "records",
      join,
    )();
    assert.equal(observation.shimPid, 101, "the reported shim must stay fixed");
    assert.equal(observation.descendant, expected);
  });
}
