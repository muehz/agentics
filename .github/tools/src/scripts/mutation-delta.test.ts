import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { classifyWeeklySurvivors, readWeeklyLedger } from "./mutation-delta.ts";
import {
  createWeeklyRecord,
  type SurvivorGroup,
  type WeeklyRecord,
} from "./mutation-record.ts";
import { evalsRoster } from "./mutation-weekly.ts";

const identity = {
  tool: "stryker",
  file: ".github/tools/src/scripts/sample.ts",
  mutator: "UpdateOperator",
  source: "count++",
} as const;

const entry = { ...identity, reason: "Both outcomes are identical." };

function group(lines: number[], changes: Partial<SurvivorGroup> = {}) {
  return { ...identity, lines, count: lines.length, ...changes };
}

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-delta-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "equivalent.json");
  const record = createWeeklyRecord(dir, {
    GITHUB_RUN_ID: "417",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_RUN_NUMBER: "115",
    GITHUB_REPOSITORY: "owner/repo",
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "schedule",
    GITHUB_SHA: "a".repeat(40),
    GITHUB_WORKFLOW_REF:
      "owner/repo/.github/workflows/validate.yml@refs/heads/main",
    GREMLINS_VERSION: "v0.6.0",
  });
  const before = (survivors: SurvivorGroup[]): WeeklyRecord => ({
    ...record,
    complete: true,
    issues: [],
    counts: {
      ...record.counts,
      survived: survivors.reduce((n, row) => n + row.count, 0),
    },
    survivors,
  });
  const after = (survivors: SurvivorGroup[]): WeeklyRecord => ({
    ...before(survivors),
    run: "418",
    runNumber: 116,
    sha: "b".repeat(40),
  });
  const ledger = (raw: string) => {
    fs.writeFileSync(file, raw);
    return readWeeklyLedger(file);
  };
  return { file, before, after, ledger };
}

test("a line move adds zero and one extra identical occurrence adds exactly one", (t) => {
  const { before, after, ledger } = fixture(t);
  const empty = ledger("[]");
  const prior = before([group([2, 2])]);
  const moved = group([8, 8]);
  const repeated = group([8, 8, 8]);
  assert.deepEqual(classifyWeeklySurvivors(after([moved]), empty, prior), {
    status: "compared",
    groups: [{ ...moved, newCount: 0, existingCount: 2 }],
    equivalent: 0,
    stale: [],
  });
  assert.deepEqual(classifyWeeklySurvivors(after([repeated]), empty, prior), {
    status: "compared",
    groups: [{ ...repeated, newCount: 1, existingCount: 2 }],
    equivalent: 0,
    stale: [],
  });
  assert.deepEqual(
    classifyWeeklySurvivors(after([moved]), empty, before([repeated])),
    {
      status: "compared",
      groups: [{ ...moved, newCount: 0, existingCount: 2 }],
      equivalent: 0,
      stale: [],
    },
  );
});

test("the current ledger filters both weeks and removing equivalence reveals an existing group", (t) => {
  const { before, after, ledger } = fixture(t);
  const previousOnly = { ...entry, source: "oldCount++" };
  const current = group([5, 5]);
  const prior = before([
    group([1, 1]),
    group([2], { source: previousOnly.source }),
  ]);
  const raw = JSON.stringify([
    { ...entry, source: "  count++ " },
    { ...entry, reason: "A second reason records the same match." },
    previousOnly,
  ]);
  assert.deepEqual(
    classifyWeeklySurvivors(after([current]), ledger(raw), prior),
    {
      status: "compared",
      groups: [],
      equivalent: 2,
      stale: [previousOnly],
    },
  );
  assert.deepEqual(
    classifyWeeklySurvivors(after([current]), ledger("[]"), prior),
    {
      status: "compared",
      groups: [{ ...current, newCount: 0, existingCount: 2 }],
      equivalent: 0,
      stale: [],
    },
  );
});

test("file, tool, mutator and trimmed source all contribute to identity", (t) => {
  const { before, after, ledger } = fixture(t);
  const distinct = [
    group([2], { file: ".github/tools/src/scripts/other.ts" }),
    group([3], { tool: "gremlins" }),
    group([4], { mutator: "OtherMutator" }),
    group([5], { source: "count--" }),
  ];
  const result = classifyWeeklySurvivors(
    after([group([1]), ...distinct]),
    ledger(JSON.stringify([entry])),
    before([group([1])]),
  );
  assert.deepEqual(result, {
    status: "compared",
    groups: distinct.map((row) => ({ ...row, newCount: 1, existingCount: 0 })),
    equivalent: 1,
    stale: [],
  });
});

test("an explicit empty ledger and a blank source line are valid", (t) => {
  const { ledger } = fixture(t);
  assert.deepEqual(ledger("[]"), { status: "valid", entries: [] });
  assert.deepEqual(ledger(JSON.stringify([{ ...entry, source: "" }])), {
    status: "valid",
    entries: [{ ...entry, source: "" }],
  });
});

test("first, incomplete and incompatible comparisons keep visible groups unclassified", (t) => {
  const { before, after, ledger } = fixture(t);
  const known = group([1]);
  const visible = group([6], { source: "count--" });
  const current = after([known, visible]);
  const prior = before([known]);
  const stale = { ...entry, source: "gone" };
  const valid = ledger(JSON.stringify([entry, stale]));
  const unclassified = {
    status: "unclassified",
    groups: [visible],
    equivalent: 1,
  };
  assert.deepEqual(classifyWeeklySurvivors(current, valid), {
    ...unclassified,
    stale: [stale],
  });
  assert.deepEqual(
    classifyWeeklySurvivors({ ...current, complete: false }, valid, prior),
    unclassified,
  );
  assert.deepEqual(
    classifyWeeklySurvivors(current, valid, { ...prior, complete: false }),
    { ...unclassified, stale: [stale] },
  );
  assert.deepEqual(
    classifyWeeklySurvivors(current, valid, {
      ...prior,
      exclusions: ["one.test.ts"],
    }),
    { ...unclassified, stale: [stale] },
  );
});

test("a missing or unreadable ledger withholds equivalence, stale claims and classification", (t) => {
  const { file, before, after } = fixture(t);
  const observed = group([1]);
  const check = (error: RegExp) => {
    const invalid = readWeeklyLedger(file);
    assert.equal(invalid.status, "invalid");
    assert.match(invalid.issue, error);
    for (const prior of [undefined, before([observed])]) {
      assert.deepEqual(
        classifyWeeklySurvivors(after([observed]), invalid, prior),
        {
          status: "invalid-ledger",
          issue: invalid.issue,
          groups: [observed],
        },
      );
    }
  };
  check(/equivalence ledger: missing file/);
  fs.mkdirSync(file);
  check(/equivalence ledger: unreadable file/);
});

for (const [label, raw, error] of [
  ["malformed JSON", "[{", /equivalence ledger: malformed JSON/],
  ["non-array", "{}", /equivalence ledger: expected an array/],
  [
    "invalid entry",
    JSON.stringify([entry, null]),
    /ledger entry 2: expected a record/,
  ],
  [
    "unknown tool",
    JSON.stringify([entry, { ...entry, tool: "other" }]),
    /ledger entry 2: invalid tool/,
  ],
  [
    "blank file",
    JSON.stringify([entry, { ...entry, file: "  " }]),
    /ledger entry 2: invalid file/,
  ],
  [
    "missing mutator",
    JSON.stringify([entry, { ...entry, mutator: undefined }]),
    /ledger entry 2: invalid mutator/,
  ],
  [
    "non-string source",
    JSON.stringify([entry, { ...entry, source: 1 }]),
    /ledger entry 2: invalid source/,
  ],
  [
    "blank reason",
    JSON.stringify([entry, { ...entry, reason: "\t " }]),
    /ledger entry 2: invalid reason/,
  ],
] as const) {
  test(`a ledger with ${label} makes the first and subsequent runs ineligible`, (t) => {
    const { before, after, ledger } = fixture(t);
    const invalid = ledger(raw);
    assert.equal(invalid.status, "invalid");
    assert.match(invalid.issue, error);
    const observed = group([1]);
    for (const prior of [undefined, before([observed])]) {
      assert.deepEqual(
        classifyWeeklySurvivors(after([observed]), invalid, prior),
        {
          status: "invalid-ledger",
          issue: invalid.issue,
          groups: [observed],
        },
      );
    }
  });
}

test("the engine ledger accepts only Stryker entries, and the committed engine ledger is valid", (t) => {
  const { file } = fixture(t);
  const gremlins = { ...entry, tool: "gremlins", file: "hooks/go/a.go" };
  fs.writeFileSync(file, JSON.stringify([entry, gremlins]));
  assert.deepEqual(readWeeklyLedger(file, evalsRoster), {
    status: "invalid",
    issue: "weekly equivalence ledger entry 2: invalid tool",
  });
  assert.equal(readWeeklyLedger(file).status, "valid");
  fs.writeFileSync(file, JSON.stringify([entry]));
  assert.deepEqual(readWeeklyLedger(file, evalsRoster), {
    status: "valid",
    entries: [entry],
  });
  const root = path.resolve(import.meta.dirname, "../../../..");
  assert.deepEqual(
    readWeeklyLedger(path.join(root, evalsRoster.ledger), evalsRoster),
    { status: "valid", entries: [] },
  );
});
