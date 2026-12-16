import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseStrict } from "../encoding/json-read.ts";
import { bindCohort } from "./cohort.ts";
import { sha256 } from "./input.ts";
import { resolveJudgments } from "./judgments.ts";
import { bindLabels } from "./labels.ts";
import { publicView } from "./preview.ts";
import { readSuite } from "./suite.ts";

const exampleSuite = fileURLToPath(
  new URL("../fixtures/quality/example", import.meta.url),
);
const suite = await readSuite(exampleSuite, ".");
const actor = { provider: "test", model: "demo", effort: null };
const splits = { AB: "development", CD: "qualification" };

function input(data: object) {
  const bytes = JSON.stringify(data);
  return {
    value: parseStrict(bytes, { foldCase: false }),
    sha256: sha256(bytes),
  };
}

function example(secondResponse = "second") {
  function row(
    case_id: string,
    configuration: string,
    attempt: number,
    response: string | null,
  ) {
    const base = {
      case_id,
      configuration,
      attempt,
      execution_id: "run" + case_id,
      view_sha256: sha256(publicView(suite.cases.get(case_id)!)),
    };
    if (response === null) return { ...base, status: "error", reason: "crash" };
    return {
      ...base,
      status: "ok",
      response,
      response_sha256: sha256(response),
      judgments: [],
    };
  }
  const evidence = input({
    version: 1,
    suite_sha256: suite.sha256,
    skill: "schedule",
    subject: actor,
    grader: actor,
    engine: "unit",
    environment: "offline",
    method: "blind",
    configurations: { with_skill: sha256("current"), old_skill: sha256("old") },
    attempts: 2,
    readings: 1,
    rows: [
      row("A", "with_skill", 1, "first"),
      row("B", "old_skill", 2, "first"),
      row("C", "with_skill", 1, null),
      row("D", "old_skill", 2, secondResponse),
    ],
  });
  const cohort = resolveJudgments(bindCohort(suite, evidence));
  function labels(changes: object = {}) {
    return input({
      version: 1,
      suite_sha256: suite.sha256,
      evidence_sha256: evidence.sha256,
      splits,
      rows: [],
      ...changes,
    });
  }
  return { cohort, labels };
}

test("entirely unlabelled groups keep both cases, every configuration and attempt, and missing or failed slots", () => {
  const { cohort, labels } = example();
  const file = labels();
  const joined = bindLabels(cohort, file);
  assert.equal(joined.labels_sha256, file.sha256);
  assert.deepEqual(
    joined.slots,
    cohort.slots.map((slot) => ({
      slot,
      split: slot.group.group === "AB" ? "development" : "qualification",
      label: null,
    })),
  );
});

for (const [field, value, error] of [
  ["version", 2, /labels.version.*version 1/],
  ["suite_sha256", sha256("stale"), /labels.suite_sha256.*mismatch/],
  ["evidence_sha256", sha256("stale"), /labels.evidence_sha256.*mismatch/],
  ["unexpected", "extra", /labels: unknown field/],
  ["rows", {}, /labels.rows.*array/],
] as const) {
  test("rejects invalid labels file field " + field, () => {
    const { cohort, labels } = example();
    assert.throws(() => bindLabels(cohort, labels({ [field]: value })), error);
  });
}

for (const [name, assignments, error] of [
  ["missing", { AB: "development" }, /labels.splits.CD.*missing/],
  ["extra", { ...splits, EF: "development" }, /labels.splits.*unknown/],
  ["invalid", { ...splits, CD: "test" }, /labels.splits.CD.*unknown/],
] as const) {
  test("rejects " + name + " split assignment", () => {
    const { cohort, labels } = example();
    assert.throws(
      () => bindLabels(cohort, labels({ splits: assignments })),
      error,
    );
  });
}

test("an empty split map excludes local and unsupported groups when no group qualifies", () => {
  const { cohort, labels } = example();
  const local = {
    ...cohort.groups[0]!,
    stage: "local",
    disposition: "local",
  } as const;
  const unsupported = {
    ...cohort.groups[1]!,
    protocol: "tools",
    disposition: "unsupported",
  } as const;
  const slots = cohort.slots
    .filter((slot) => slot.group.group === local.group)
    .map((slot) => ({ ...slot, group: local }));
  const other = { ...cohort, groups: [local, unsupported], slots };
  assert.deepEqual(bindLabels(other, labels({ splits: {} })).slots, []);
});

test("rejects identical response bytes across splits without any labels", () => {
  const { cohort, labels } = example("first");
  assert.throws(
    () => bindLabels(cohort, labels()),
    /runD.*response_sha256.*split/,
  );
});

const label = {
  execution_id: "runA",
  response_sha256: sha256("first"),
  reviewer: "reviewer1",
  independent: true,
  verdict: "pass",
};

test("joins adjudications by execution ID, retaining unresolved and non-independent observations", () => {
  const { cohort, labels } = example();
  const rows = [
    { ...label, execution_id: "runB", verdict: "unresolved" },
    { ...label, independent: false },
    {
      ...label,
      execution_id: "runD",
      response_sha256: sha256("second"),
      verdict: "fail",
    },
  ];
  const joined = bindLabels(cohort, labels({ rows }));
  assert.deepEqual(
    joined.slots
      .filter((s) => s.label)
      .map((s) => [s.slot.execution_id, s.label]),
    [
      ["runA", { independent: false, verdict: "pass" }],
      ["runB", { independent: true, verdict: "unresolved" }],
      ["runD", { independent: true, verdict: "fail" }],
    ],
  );
});

for (const [field, value, error] of [
  ["reviewer", " ", /runA.reviewer.*identifier/],
  ["reviewer", "has space", /runA.reviewer.*identifier/],
  ["independent", "true", /runA.independent.*boolean/],
  ["verdict", "withhold", /runA.verdict.*unknown/],
  ["execution_id", "bad id", /execution_id.*identifier/],
  ["unexpected", "extra", /labels.rows\[0\].*unknown field/],
  ["reviewer", undefined, /reviewer.*missing/],
] as const) {
  test(
    "rejects malformed adjudication " + field + " = " + String(value),
    () => {
      const { cohort, labels } = example();
      const rows = [{ ...label, [field]: value }];
      assert.throws(() => bindLabels(cohort, labels({ rows })), error);
    },
  );
}

for (const [name, rows, error] of [
  [
    "duplicate ID",
    [label, { ...label, reviewer: "other" }],
    /runA.execution_id.*duplicate/,
  ],
  [
    "unknown execution",
    [{ ...label, execution_id: "unknown" }],
    /unknown.execution_id.*successful/,
  ],
  [
    "execution error",
    [{ ...label, execution_id: "runC" }],
    /runC.execution_id.*successful/,
  ],
  [
    "another response hash with valid file bindings",
    [{ ...label, response_sha256: sha256("second") }],
    /runA.response_sha256.*mismatch/,
  ],
] as const) {
  test("rejects label binding to " + name, () => {
    const { cohort, labels } = example();
    assert.throws(() => bindLabels(cohort, labels({ rows })), error);
  });
}

test("rejects label binding to a successful local case", () => {
  const { cohort, labels } = example();
  const local = {
    ...cohort.groups[0]!,
    stage: "local",
    disposition: "local",
  } as const;
  const groups = [local, ...cohort.groups.slice(1)];
  const slots = cohort.slots.map((slot) =>
    slot.group.group === local.group ? { ...slot, group: local } : slot,
  );
  const file = labels({ splits: { CD: "qualification" }, rows: [label] });
  assert.throws(
    () => bindLabels({ ...cohort, groups, slots }, file),
    /runA.execution_id.*successful/,
  );
});
