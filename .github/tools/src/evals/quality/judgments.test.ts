import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseStrict } from "../encoding/json-read.ts";
import { bindCohort } from "./cohort.ts";
import { sha256 } from "./input.ts";
import { resolveJudgments } from "./judgments.ts";
import { publicView } from "./preview.ts";
import { readSuite } from "./suite.ts";

const exampleSuite = fileURLToPath(
  new URL("../fixtures/quality/example", import.meta.url),
);
const suite = await readSuite(exampleSuite, ".");
const actor = { provider: "test", model: "demo", effort: null };
const response = 'réponse "📅"\r\n';
const ok = {
  status: "ok",
  response,
  response_sha256: sha256(response),
  judgments: [],
};

function resolve(payload: object) {
  const bytes = JSON.stringify({
    version: 1,
    suite_sha256: suite.sha256,
    skill: "schedule",
    subject: actor,
    grader: actor,
    engine: "unit",
    environment: "offline",
    method: "blind",
    configurations: { with_skill: sha256("current") },
    attempts: 1,
    readings: 3,
    rows: [
      {
        case_id: "A",
        configuration: "with_skill",
        attempt: 1,
        execution_id: "run_A",
        view_sha256: sha256(publicView(suite.cases.get("A")!)),
        ...payload,
      },
    ],
  });
  return resolveJudgments(
    bindCohort(suite, {
      value: parseStrict(bytes, { foldCase: false }),
      sha256: sha256(bytes),
    }),
  );
}

test("distinguishes a failed execution from a planned slot with no row", () => {
  const cohort = resolve({
    status: "error",
    reason: "private execution failure",
  });
  assert.deepEqual(cohort.slots.slice(0, 2), [
    {
      case_id: "A",
      group: suite.groups[0],
      configuration: "with_skill",
      attempt: 1,
      execution_id: "run_A",
      response_sha256: null,
      disposition: "execution_error",
      reading: null,
      judgments: [],
    },
    {
      case_id: "B",
      group: suite.groups[0],
      configuration: "with_skill",
      attempt: 1,
      execution_id: null,
      response_sha256: null,
      disposition: "missing_execution",
      reading: null,
      judgments: [],
    },
  ]);
});

const pass = {
  reading: 1,
  verdict: "pass",
  reason: "private reason",
  quote: '"📅"',
};
const fail = { ...pass, verdict: "fail" };
const withheld = { reading: 2, verdict: "withhold", reason: "not exercised" };
for (const [name, judgments, category] of [
  ["zero", [{ ...pass, reading: 0 }], /reading.*positive/],
  ["fraction", [{ ...pass, reading: 1.1 }], /reading.*positive/],
  [
    "unsafe",
    [{ ...pass, reading: Number.MAX_SAFE_INTEGER + 1 }],
    /reading.*safe integer/,
  ],
  ["above planned", [{ ...pass, reading: 4 }], /reading.*range/],
  ["duplicate", [pass, fail], /reading.*duplicate/],
  ["unknown verdict", [{ ...pass, verdict: "PASS" }], /verdict.*unknown/],
  ["absent reason", [{ ...pass, reason: undefined }], /reason.*missing/],
  ["blank reason", [{ ...pass, reason: "\u0085" }], /reason.*nonblank/],
  ["extra field", [{ ...pass, score: 1 }], /unknown field/],
  ["quote on nonbinary", [{ ...withheld, quote: null }], /unknown field/],
  ["missing quote", [{ ...fail, quote: undefined }], /quote.*missing/],
  ["empty quote", [{ ...pass, quote: "" }], /quote.*nonblank/],
  ["nonexact quote", [{ ...fail, quote: "re\u0301ponse" }], /quote.*substring/],
  ["null on pass", [{ ...pass, reason: "omission", quote: null }], /quote/],
  ["null without omission", [{ ...fail, quote: null }], /quote/],
  [
    "invalid repeat after hold",
    [withheld, { ...pass, reading: 3, quote: "not there" }],
    /quote.*substring/,
  ],
] as const) {
  test("rejects judgment " + name, () => {
    assert.throws(() => resolve({ ...ok, judgments }), category);
  });
}

test("retains only ordered reading indices and verdicts alongside the response hash", () => {
  const cohort = resolve({ ...ok, judgments: [{ ...fail, reading: 3 }, pass] });
  assert.deepEqual(cohort.slots[0]!.judgments, [
    { reading: 1, verdict: "pass" },
    { reading: 3, verdict: "fail" },
  ]);
  assert.doesNotMatch(JSON.stringify(cohort), /réponse|📅|private reason/);
});

for (const [name, payload, category] of [
  ["error without reason", { status: "error" }, /reason.*missing/],
  ["blank error reason", { status: "error", reason: " " }, /reason.*nonblank/],
  [
    "error with response",
    { status: "error", reason: "crash", response: "" },
    /unknown field/,
  ],
  ["ok with reason", { ...ok, reason: "extra" }, /unknown field/],
  ["missing judgments", { ...ok, judgments: undefined }, /judgments.*missing/],
  ["object judgments", { ...ok, judgments: {} }, /judgments.*array/],
  ["non-string response", { ...ok, response: 4 }, /response.*string/],
  [
    "changed newline",
    { ...ok, response: response.replace("\r\n", "\n") },
    /response_sha256.*mismatch/,
  ],
  [
    "JSON-framed hash",
    { ...ok, response_sha256: sha256(JSON.stringify(response)) },
    /response_sha256.*mismatch/,
  ],
] as const) {
  test("rejects payload " + name, () => {
    assert.throws(
      () => resolve(payload),
      (error: Error) => {
        assert.match(error.message, /run_A/);
        assert.match(error.message, category);
        return true;
      },
    );
  });
}

test("a successful response with no readings lacks a primary", () => {
  const row = resolve(ok).slots[0]!;
  assert.equal(row.disposition, "missing_primary");
  assert.equal(row.response_sha256, ok.response_sha256);
  assert.equal(row.reading, null);
});

test("an observed empty answer may fail for omission", () => {
  const row = resolve({
    ...ok,
    response: "",
    response_sha256: sha256(""),
    judgments: [{ ...fail, reason: "omission", quote: null }],
  }).slots[0]!;
  assert.equal(row.disposition, "fail");
  assert.equal(row.reading, 1);
  assert.equal(row.response_sha256, sha256(""));
});

const error = { reading: 1, verdict: "error", reason: "grading failed" };
const policy = { reading: 3, verdict: "policy", reason: "disputed" };
for (const [name, judgments, disposition, reading] of [
  ["policy over withhold and primary", [withheld, pass, policy], "policy", 3],
  ["earliest policy reading", [policy, { ...policy, reading: 1 }], "policy", 1],
  ["withhold without primary", [withheld], "withhold", 2],
  ["withhold over primary error", [error, withheld], "withhold", 2],
  [
    "primary grading error",
    [error, { ...pass, reading: 2 }],
    "grading_error",
    1,
  ],
  [
    "no opportunity",
    [{ ...error, verdict: "not_applicable" }],
    "not_applicable",
    1,
  ],
  ["primary with repeat error", [{ ...error, reading: 2 }, pass], "pass", 1],
  ["primary despite disagreement", [{ ...pass, reading: 2 }, fail], "fail", 1],
  [
    "absent primary with binary repeat",
    [{ ...pass, reading: 2 }],
    "missing_primary",
    null,
  ],
] as const) {
  test("resolves " + name, () => {
    const row = resolve({ ...ok, judgments }).slots[0]!;
    assert.equal(row.disposition, disposition);
    assert.equal(row.reading, reading);
    assert.equal(row.judgments.length, judgments.length);
  });
}
