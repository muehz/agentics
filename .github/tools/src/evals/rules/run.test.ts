import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { canSymlink, createSandbox, tinyCheckout } from "../testing/fixture.ts";
import { computeRootDigest } from "../digest/digest.ts";
import { RepoLinkError } from "./rules.ts";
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

test("runRules verifies multiple passing skills via shared digest cache and catches stale content", () => {
  const s = createSandbox();
  try {
    tinyCheckout(s, { repoRoot });
    const alphaDigest = computeRootDigest(s.root, "alpha");
    const betaDigest = computeRootDigest(s.root, "beta");
    const yaml = [
      "model-ladders-reviewed: 2026-01-01",
      "settings:",
      "  copilot-model: gpt-test",
      "  copilot-version: 1.0.0",
      "skills:",
      "  alpha:",
      "    last-evaluated: 2026-08-09",
      "    eval-status: passing",
      `    eval-digest: ${alphaDigest}`,
      "    grading-method: separate-provider-v1",
      "  beta:",
      "    last-evaluated: 2026-08-09",
      "    eval-status: passing",
      `    eval-digest: ${betaDigest}`,
      "    grading-method: separate-provider-v1",
      "",
    ].join("\n");
    s.write(".github/evals/skills.yaml", yaml);
    assert.deepEqual(runRules(s.root), { failures: [], error: null });

    s.write(
      "skills/beta/SKILL.md",
      s.read("skills/beta/SKILL.md").toString() + "\n<!-- drift -->\n",
    );
    const drifted = runRules(s.root);
    assert.equal(drifted.error, null);
    assert.deepEqual(drifted.failures, [
      {
        rule: "eval-digest",
        path: ".github/evals/skills.yaml",
        message:
          "skills.beta: passing evaluation does not match current content; re-evaluate or set not-run",
      },
    ]);
  } finally {
    s.dispose();
  }
});

test(
  "negative: runRules still aborts with RepoLinkError on a symlinked required bank",
  { skip: !canSymlink() },
  () => {
    const s = createSandbox();
    try {
      tinyCheckout(s, { repoRoot });
      const alphaDigest = computeRootDigest(s.root, "alpha");
      s.write(
        ".github/evals/skills.yaml",
        s
          .read(".github/evals/skills.yaml")
          .toString()
          .replace(
            "  alpha:\n    last-evaluated: never\n    eval-status: not-run",
            `  alpha:\n    last-evaluated: 2026-08-09\n    eval-status: passing\n    eval-digest: ${alphaDigest}\n    grading-method: separate-provider-v1`,
          ),
      );
      s.write("bank-target.md", s.read(".github/evals/skills/alpha.md"));
      s.remove(".github/evals/skills/alpha.md");
      s.symlink(
        ".github/evals/skills/alpha.md",
        path.join(s.root, "bank-target.md"),
      );
      const res = runRules(s.root);
      assert.ok(res.error instanceof RepoLinkError);
      assert.equal(
        res.error.message,
        ".github/evals/skills/alpha.md: symlinks are not supported",
      );
    } finally {
      s.dispose();
    }
  },
);
