import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseStrict } from "../encoding/json-read.ts";
import { calibrate } from "./calibration.ts";
import { sha256 } from "./input.ts";
import { bindLabels, type LabelJoin } from "./labels.ts";
import { readSuite } from "./suite.ts";

const exampleSuite = fileURLToPath(
  new URL("../fixtures/quality/example", import.meta.url),
);
const suite = await readSuite(exampleSuite, ".");
type Observation = LabelJoin["slots"][number];
type Judge = "pass" | "fail" | "withhold";

function observation(
  index: number,
  human: "pass" | "fail",
  judge: Judge,
): Observation {
  const case_id = index < 50 ? "A" : "B";
  return {
    split: "qualification",
    label: { independent: true, verdict: human },
    slot: {
      case_id,
      group: suite.cases.get(case_id)!.group,
      configuration: "with_skill",
      attempt: (index % 50) + 1,
      execution_id: "run" + index,
      response_sha256: sha256("answer" + index),
      disposition: judge,
      reading: 1,
      judgments: [{ reading: 1, verdict: judge }],
    },
  };
}

function sample(judge: (index: number) => Judge) {
  const slots = Array.from({ length: 100 }, (_, i) =>
    observation(i, i < 95 ? "pass" : "fail", judge(i)),
  );
  return calibrate({ labels_sha256: sha256("labels"), slots });
}

test("an always-pass judge matches 95 labels but misses all five defects", () => {
  assert.deepEqual(
    sample(() => "pass"),
    [
      {
        split: "qualification",
        mode: "Deadline",
        configuration: "with_skill",
        planned: 100,
        missing_execution: 0,
        execution_error: 0,
        exclusions: {
          unlabelled: 0,
          non_independent: 0,
          unresolved: 0,
          ungradeable: 0,
        },
        eligible: { pass: 95, fail: 5 },
        excluded: { pass: 0, fail: 0 },
        confusion: {
          correct_passes: 95,
          false_passes: 5,
          correct_failures: 0,
          false_failures: 0,
        },
        failure_detection: { numerator: 0, denominator: 5 },
        pass_recognition: { numerator: 95, denominator: 95 },
        agreement: { numerator: 95, denominator: 100 },
      },
    ],
  );
});

test("a second judge catches every defect with the same agreement", () => {
  const [row] = sample((i) => (i < 90 ? "pass" : "fail"));
  assert.deepEqual(row!.confusion, {
    correct_passes: 90,
    false_passes: 0,
    correct_failures: 5,
    false_failures: 5,
  });
  assert.deepEqual(row!.failure_detection, { numerator: 5, denominator: 5 });
  assert.deepEqual(row!.pass_recognition, { numerator: 90, denominator: 95 });
  assert.deepEqual(row!.agreement, { numerator: 95, denominator: 100 });
});

test("withholding all five defects leaves failure detection undefined", () => {
  const [row] = sample((i) => (i < 95 ? "pass" : "withhold"));
  assert.deepEqual(row!.eligible, { pass: 95, fail: 0 });
  assert.deepEqual(row!.excluded, { pass: 0, fail: 5 });
  assert.equal(row!.exclusions.ungradeable, 5);
  assert.equal(row!.failure_detection, null);
  assert.deepEqual(row!.agreement, { numerator: 95, denominator: 95 });
});

test("execution gaps precede label exclusions and each observation counts once", () => {
  const slots = Array.from({ length: 8 }, (_, i) =>
    observation(i, "pass", "withhold"),
  );
  const [row] = calibrate({
    labels_sha256: sha256("labels"),
    slots: [
      {
        ...slots[0]!,
        label: null,
        slot: {
          ...slots[0]!.slot,
          disposition: "missing_execution",
          execution_id: null,
          response_sha256: null,
          reading: null,
          judgments: [],
        },
      },
      {
        ...slots[1]!,
        label: null,
        slot: {
          ...slots[1]!.slot,
          disposition: "execution_error",
          response_sha256: null,
          reading: null,
          judgments: [],
        },
      },
      { ...slots[2]!, label: null },
      { ...slots[3]!, label: { independent: false, verdict: "unresolved" } },
      { ...slots[4]!, label: { independent: false, verdict: "fail" } },
      { ...slots[5]!, label: { independent: true, verdict: "unresolved" } },
      slots[6]!,
      {
        ...slots[7]!,
        slot: {
          ...slots[7]!.slot,
          reading: 2,
          judgments: [
            { reading: 1, verdict: "pass" },
            { reading: 2, verdict: "withhold" },
          ],
        },
      },
    ],
  });
  assert.equal(row!.missing_execution, 1);
  assert.equal(row!.execution_error, 1);
  assert.deepEqual(row!.exclusions, {
    unlabelled: 1,
    non_independent: 2,
    unresolved: 1,
    ungradeable: 2,
  });
  assert.deepEqual(row!.eligible, { pass: 0, fail: 0 });
  assert.deepEqual(row!.excluded, { pass: 2, fail: 0 });
  assert.equal(row!.pass_recognition, null);
  assert.equal(row!.failure_detection, null);
  assert.equal(row!.agreement, null);
});

test("an unlabelled split and distinct modes and configurations stay separate in byte order", () => {
  const a = observation(0, "fail", "fail");
  const b = observation(1, "pass", "fail");
  const c = observation(2, "pass", "pass");
  const d = observation(3, "pass", "pass");
  const rows = calibrate({
    labels_sha256: sha256("labels"),
    slots: [
      {
        ...a,
        slot: {
          ...a.slot,
          judgments: [...a.slot.judgments, { reading: 2, verdict: "pass" }],
        },
      },
      { ...b, slot: { ...b.slot, configuration: "old_skill" } },
      {
        ...c,
        slot: { ...c.slot, case_id: "C", group: suite.cases.get("C")!.group },
      },
      {
        ...d,
        split: "development",
        label: null,
        slot: {
          ...d.slot,
          case_id: "G",
          group: { ...d.slot.group, group: "GH", case_ids: ["G", "H"] },
        },
      },
    ],
  });
  assert.deepEqual(
    rows.map((row) => [row.split, row.mode, row.configuration, row.planned]),
    [
      ["development", "Deadline", "with_skill", 1],
      ["qualification", "Capacity", "with_skill", 1],
      ["qualification", "Deadline", "old_skill", 1],
      ["qualification", "Deadline", "with_skill", 1],
    ],
  );
  assert.equal(rows[0]!.exclusions.unlabelled, 1);
  assert.equal(rows[0]!.agreement, null);
  assert.equal(rows[1]!.failure_detection, null);
  assert.equal(rows[2]!.confusion.false_failures, 1);
  assert.equal(rows[3]!.pass_recognition, null);
  assert.deepEqual(rows[3]!.failure_detection, {
    numerator: 1,
    denominator: 1,
  });
});

test("local and policy groups alone contribute no calibration rows", () => {
  const local = {
    ...suite.cases.get("A")!.group,
    stage: "local",
    disposition: "local",
  } as const;
  const actor = { provider: "offline", model: "demo", effort: null };
  const identity = {
    suite_sha256: suite.sha256,
    evidence_sha256: sha256("evidence"),
  };
  const labels = JSON.stringify({
    version: 1,
    ...identity,
    splits: {},
    rows: [],
  });
  const joined = bindLabels(
    {
      ...identity,
      skill: "schedule",
      engine: "unit",
      environment: "offline",
      method: "blind",
      subject: actor,
      grader: actor,
      configurations: { with_skill: sha256("current") },
      attempts: 1,
      readings: 1,
      groups: [local, suite.cases.get("E")!.group],
      slots: [0, 50].map((i) => ({
        ...observation(i, "pass", "pass").slot,
        group: local,
      })),
    },
    { value: parseStrict(labels, { foldCase: false }), sha256: sha256(labels) },
  );
  assert.deepEqual(calibrate(joined), []);
});
