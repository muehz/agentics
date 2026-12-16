import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createSandbox, tinyCheckout } from "../testing/fixture.ts";
import { runRules } from "./run.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

test("record failures precede bank failures", () => {
  const s = createSandbox();
  try {
    s.write("skills/sample/SKILL.md", "skill");
    s.write(".github/evals/skills/README.md", "banks");
    const result = runRules(s.root);
    assert.equal(result.error, null);
    assert.deepEqual(
      result.failures.map((f) => f.rule),
      ["eval-record-valid", "eval-bank-present"],
    );
  } finally {
    s.dispose();
  }
});

test("an audit error retains failures from completed groups", () => {
  const s = createSandbox();
  try {
    const result = runRules(s.root);
    assert.deepEqual(
      result.failures.map((f) => f.rule),
      ["eval-record-valid"],
      "failures lost on audit error",
    );
    assert.match(String(result.error), /skills: reading skills:/);
  } finally {
    s.dispose();
  }
});

test("an audit error stops before later groups", () => {
  const s = createSandbox();
  try {
    mkdirSync(path.join(s.root, ".github/evals/skills.yaml"), {
      recursive: true,
    });
    const result = runRules(s.root);
    assert.deepEqual(result.failures, []);
    assert.match(
      String(result.error),
      /skills: reading \.github\/evals\/skills\.yaml:/,
    );
  } finally {
    s.dispose();
  }
});

// Go TestRunReportsDigestFailures.
test("runRules reports actual unbound passing digest failures", () => {
  const s = createSandbox();
  try {
    tinyCheckout(s, { repoRoot });
    s.write(
      ".github/evals/skills.yaml",
      s
        .read(".github/evals/skills.yaml")
        .toString()
        .replaceAll("last-evaluated: never", "last-evaluated: 2026-08-09")
        .replaceAll(
          "eval-status: not-run",
          "eval-status: passing\n    grading-method: separate-provider-v1",
        ),
    );
    const result = runRules(s.root);
    assert.equal(result.error, null);
    assert.deepEqual(
      result.failures,
      ["alpha", "beta"].map((name) => ({
        rule: "eval-digest",
        path: ".github/evals/skills.yaml",
        message: `skills.${name}: passing requires eval-digest: <64 lowercase hex>; re-evaluate or set not-run`,
      })),
    );
  } finally {
    s.dispose();
  }
});

// Go TestRunListsRecordThenDigestThenBankFailures.
test("runRules orders actual record digest and bank failure groups", () => {
  const s = createSandbox();
  try {
    tinyCheckout(s, { repoRoot });
    s.write(
      ".github/evals/skills.yaml",
      s
        .read(".github/evals/skills.yaml")
        .toString()
        .replaceAll("last-evaluated: never", "last-evaluated: 2026-08-09")
        .replaceAll(
          "eval-status: not-run",
          "eval-status: passing\n    grading-method: separate-provider-v1",
        ),
    );
    s.write("skills/tdd/SKILL.md", "---\nname: tdd\n---\nSkill\n");
    const result = runRules(s.root);
    assert.equal(result.error, null);
    const order = result.failures
      .map((failure) => failure.rule)
      .filter((rule, index, rules) => index === 0 || rule !== rules[index - 1]);
    assert.deepEqual(order, [
      "eval-record-entry",
      "eval-digest",
      "eval-bank-present",
    ]);
  } finally {
    s.dispose();
  }
});
