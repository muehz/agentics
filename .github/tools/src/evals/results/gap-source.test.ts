/** Exercise private gap source validation independently of packet membership. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeRubricCheck } from "./scorecard-parse.ts";
import { Criteria } from "./scorecard.ts";

function decode(source: string | undefined, code = "reader_unread") {
  const check = {
    version: 1,
    unit: "scenario",
    reads: "observed",
    records: {},
    gaps: [
      { criterion: Criteria[0], code, source },
      ...Criteria.slice(1).map((criterion) => ({
        criterion,
        code: "missing_criterion",
      })),
    ],
  };
  return decodeRubricCheck(Buffer.from(JSON.stringify(check)));
}

test("retained gaps preserve each packet namespace", () => {
  for (const source of [
    "skills/demo/SKILL.md",
    "_eval/rubric.md",
    "_files/s1/input.txt",
  ]) {
    const check = decode(source);
    assert.ok("gaps" in check);
    assert.equal(check.gaps[0]?.source, source);
  }
});

for (const [defect, source] of [
  ["unknown namespace", "other/demo/SKILL.md"],
  ["empty segment", "skills/demo//SKILL.md"],
  ["dot segment", "skills/demo/./SKILL.md"],
  ["parent segment", "skills/demo/../SKILL.md"],
  ["backslash", "skills/demo\\SKILL.md"],
  ["control character", "skills/demo/\nSKILL.md"],
] as const) {
  test(`retained gap source rejected (${defect})`, () => {
    assert.throws(() => decode(source), /^Error: invalid rubric_check$/);
  });
}

test("retained gap sources allow 4096 UTF-8 bytes and reject 4097", () => {
  const source = "_eval/" + "é".repeat(2045);
  assert.equal(Buffer.byteLength(source), 4096);
  const check = decode(source);
  assert.ok("gaps" in check);
  assert.equal(check.gaps[0]?.source, source);
  assert.throws(() => decode(source + "x"), /^Error: invalid rubric_check$/);
});

test("invalid_reason remains valid only without a source", () => {
  assert.doesNotThrow(() => decode(undefined, "invalid_reason"));
  assert.throws(
    () => decode("_eval/rubric.md", "invalid_reason"),
    /^Error: invalid rubric_check$/,
  );
});
