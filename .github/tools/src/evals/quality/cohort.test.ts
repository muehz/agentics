import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseStrict } from "../encoding/json-read.ts";
import { bindCohort } from "./cohort.ts";
import { sha256 } from "./input.ts";
import { readSuite } from "./suite.ts";

const exampleSuite = fileURLToPath(
  new URL("../fixtures/quality/example", import.meta.url),
);
const suite = await readSuite(exampleSuite, ".");
const current = sha256("current");
const manifest = {
  version: 1,
  suite_sha256: suite.sha256,
  skill: "schedule",
  engine: "revision/1",
  environment: "local build",
  method: "blind v1",
  subject: { provider: "a", model: "org/subject:1.2", effort: null },
  grader: { provider: "b", model: "other:grade+2", effort: "high" },
  configurations: { with_skill: current },
  attempts: 1,
  readings: 2,
  rows: [],
};

function evidence(changes: object = {}) {
  const bytes = JSON.stringify({ ...manifest, ...changes });
  return {
    value: parseStrict(bytes, { foldCase: false }),
    sha256: sha256(bytes),
  };
}

test("retains a current-only cohort and every empty eligible slot", () => {
  const file = evidence();
  const cohort = bindCohort(suite, file);
  assert.equal(cohort.evidence_sha256, file.sha256);
  const { groups, slots, ...identity } = cohort;
  const { version: _version, rows: _rows, ...expected } = manifest;
  assert.deepEqual(identity, { ...expected, evidence_sha256: file.sha256 });
  assert.deepEqual(groups, suite.groups);
  assert.deepEqual(
    slots.map((s) => [
      s.case_id,
      s.group.group,
      s.configuration,
      s.attempt,
      s.execution,
    ]),
    [
      ["A", "AB", "with_skill", 1, null],
      ["B", "AB", "with_skill", 1, null],
      ["C", "CD", "with_skill", 1, null],
      ["D", "CD", "with_skill", 1, null],
    ],
  );
});

for (const [changes, category] of [
  [{ version: 2 }, /version.*expected version 1/],
  [{ suite_sha256: current }, /suite_sha256.*mismatch/],
  [{ skill: "Schedule" }, /skill.*unknown/],
  [{ rows: {} }, /rows.*array/],
  [{ extra: "private" }, /evidence: unknown field$/],
  [{ subject: { ...manifest.subject, extra: true } }, /subject: unknown field/],
  [
    { grader: { ...manifest.grader, effort: undefined } },
    /grader.effort.*missing/,
  ],
  [
    { subject: { ...manifest.subject, effort: "" } },
    /subject.effort.*nonblank/,
  ],
  [{ grader: { ...manifest.grader, model: " " } }, /grader.model.*nonblank/],
  [
    { subject: { ...manifest.subject, provider: 42 } },
    /subject.provider.*nonblank/,
  ],
  [{ engine: "" }, /engine.*nonblank/],
  [{ environment: null }, /environment.*nonblank/],
  [{ method: 2 }, /method.*nonblank/],
] as const) {
  test("rejects invalid manifest " + category, () => {
    assert.throws(() => bindCohort(suite, evidence(changes)), category);
  });
}

const old = sha256("old");
for (const control of [{ old_skill: old }, { without_skill: null }]) {
  test("accepts paired configuration " + Object.keys(control)[0], () => {
    const configurations = { ...control, with_skill: current };
    const cohort = bindCohort(suite, evidence({ configurations }));
    assert.deepEqual(cohort.configurations, configurations);
    assert.equal(cohort.slots.length, 8);
    assert.deepEqual(
      cohort.slots.filter((s) => s.case_id === "A").map((s) => s.configuration),
      Object.keys(configurations).sort(),
    );
  });
}

for (const [problem, configurations] of [
  ["missing current", {}],
  [
    "two controls",
    { with_skill: current, old_skill: old, without_skill: null },
  ],
  ["unknown control", { with_skill: current, another: old }],
  ["absent current", { with_skill: null }],
  ["uppercase digest", { with_skill: current.toUpperCase() }],
  ["absent old", { with_skill: current, old_skill: null }],
  ["short digest", { with_skill: current, old_skill: "abc" }],
  ["digest for absence", { with_skill: current, without_skill: old }],
] as const) {
  test("rejects malformed configurations with " + problem, () => {
    assert.throws(
      () => bindCohort(suite, evidence({ configurations })),
      /configurations/,
    );
  });
}

const max = Number.MAX_SAFE_INTEGER;
const mixedGroups = suite.groups.map((group) =>
  group.group === "AB"
    ? { ...group, stage: "local" as const, disposition: "local" as const }
    : group.group === "CD"
      ? { ...group, skill: "other" }
      : { ...group, skill: "blocked" },
);
const mixed = {
  ...suite,
  groups: mixedGroups,
  cases: new Map(
    [...suite.cases].map(([id, c]) => [
      id,
      { ...c, group: mixedGroups.find((g) => g.group === c.group.group)! },
    ]),
  ),
};

test("counts only eligible cases for this skill at exactly 100000 cells", () => {
  const cohort = bindCohort(mixed, evidence({ attempts: 50000, readings: 1 }));
  assert.equal(cohort.slots.length, 100000);
  assert.equal(cohort.slots.at(-1)?.attempt, 50000);
  assert.equal(cohort.slots.at(-1)?.case_id, "B");
  assert.equal(cohort.slots.at(-1)?.group.disposition, "local");
});

test("rejects the next reachable product of 100002 cells", () => {
  assert.throws(
    () => bindCohort(mixed, evidence({ attempts: 50001, readings: 1 })),
    /100000/,
  );
});

test("includes control and readings in cap before expanding attempts", () => {
  const configurations = { with_skill: current, old_skill: old };
  assert.throws(
    () => bindCohort(suite, evidence({ attempts: 6251, configurations })),
    /100000/,
  );
  assert.throws(
    () => bindCohort(suite, evidence({ attempts: max, readings: max })),
    /100000/,
  );
});

test("zero eligible cases terminate at maximum safe counts", () => {
  const cohort = bindCohort(
    mixed,
    evidence({ skill: "blocked", attempts: max, readings: max }),
  );
  assert.equal(cohort.attempts, max);
  assert.equal(cohort.readings, max);
  assert.deepEqual(cohort.slots, []);
  assert.deepEqual(
    cohort.groups.map((g) => g.group),
    ["EF"],
  );
});

for (const field of ["attempts", "readings"]) {
  for (const count of [0, -1, 1.5, max + 1, "1"]) {
    test(
      "rejects invalid count " + field + " " + typeof count + " " + count,
      () => {
        assert.throws(
          () =>
            bindCohort(mixed, evidence({ skill: "blocked", [field]: count })),
          new RegExp(field + ".*positive safe integer"),
        );
      },
    );
  }
}

function observation(case_id: string) {
  const { request, facts } = suite.cases.get(case_id)!;
  return {
    case_id,
    execution_id: case_id,
    attempt: 1,
    configuration: "with_skill",
    view_sha256: sha256(JSON.stringify({ request, facts }) + "\n"),
    status: "ok",
    response: "answer",
    response_sha256: sha256("answer"),
    judgments: [],
  };
}
const a = observation("A");
const b = observation("B");

test("binds unordered rows to planned case, configuration and attempt, isolating the status payload", () => {
  const configurations = { with_skill: current, old_skill: old };
  const error = {
    ...a,
    attempt: 2,
    configuration: "old_skill",
    status: "error",
    reason: "failed",
    response: undefined,
    response_sha256: undefined,
    judgments: undefined,
  };
  const cohort = bindCohort(
    suite,
    evidence({ configurations, attempts: 2, rows: [b, error] }),
  );
  assert.deepEqual(
    cohort.slots
      .filter((s) => s.execution)
      .map((s) => [s.case_id, s.configuration, s.attempt, s.execution]),
    [
      [
        "A",
        "old_skill",
        2,
        { execution_id: "A", status: "error", payload: { reason: "failed" } },
      ],
      [
        "B",
        "with_skill",
        1,
        {
          execution_id: "B",
          status: "ok",
          payload: {
            response: "answer",
            response_sha256: sha256("answer"),
            judgments: [],
          },
        },
      ],
    ],
  );
});

test("exchanging only two valid case IDs fails on the original view hash", () => {
  const rows = [a, b];
  assert.doesNotThrow(() => bindCohort(suite, evidence({ rows })));
  const swapped = [
    { ...a, case_id: "B" },
    { ...b, case_id: "A" },
  ];
  assert.throws(
    () => bindCohort(suite, evidence({ rows: swapped })),
    /B.*view_sha256.*mismatch/,
  );
});

for (const [changes, category] of [
  [{ case_id: "unknown" }, /case_id.*unknown/],
  [{ case_id: "E" }, /case_id.*ineligible/],
  [{ execution_id: "private text" }, /execution_id: invalid identifier$/],
  [{ configuration: "old_skill" }, /configuration.*unknown/],
  [{ view_sha256: current }, /view_sha256.*mismatch/],
  [{ attempt: 0 }, /attempt.*positive safe integer/],
  [{ attempt: max + 1 }, /attempt.*positive safe integer/],
  [{ attempt: max }, /attempt.*range/],
  [{ attempt: 2 }, /attempt.*range/],
  [{ status: "unknown" }, /status.*unknown/],
] as const) {
  test("rejects row " + JSON.stringify(changes), () => {
    assert.throws(
      () => bindCohort(suite, evidence({ rows: [{ ...a, ...changes }] })),
      category,
    );
  });
}

test("rejects row for a different skill", () => {
  assert.throws(
    () => bindCohort(mixed, evidence({ rows: [observation("C")] })),
    /case_id.*skill/,
  );
});

test("rejects a duplicate slot even with a fresh execution ID", () => {
  const rows = [a, { ...a, execution_id: "fresh" }];
  assert.throws(
    () => bindCohort(suite, evidence({ rows })),
    /A.*duplicate slot/,
  );
});

test("rejects a duplicate execution ID across distinct slots", () => {
  const rows = [a, { ...b, execution_id: a.execution_id }];
  assert.throws(
    () => bindCohort(suite, evidence({ rows })),
    /execution_id.*duplicate/,
  );
});
