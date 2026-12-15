import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { canSymlink, createSandbox } from "../testing/fixture.ts";
import { recordRules } from "./record.ts";

function record(names: string[]): string {
  return `model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3\nskills:\n${names.map((name) => `  ${name}:\n    last-evaluated: never\n    eval-status: not-run\n`).join("")}`;
}

test("missing record reports the one authoritative record-valid failure", () => {
  const s = createSandbox();
  try {
    assert.deepEqual(recordRules(s.root), [
      {
        rule: "eval-record-valid",
        path: ".github/evals/skills.yaml",
        message: "missing; every skill's eval result is recorded here",
      },
    ]);
  } finally {
    s.dispose();
  }
});

test("negative: invalid record reports once without repeating its path", () => {
  const s = createSandbox();
  try {
    s.write("skills/alpha/SKILL.md", "skill");
    s.write(
      ".github/evals/skills.yaml",
      `owner: maintainers\n${record(["beta"])}`,
    );
    const failures = recordRules(s.root);
    assert.deepEqual(
      failures,
      [
        {
          rule: "eval-record-valid",
          path: ".github/evals/skills.yaml",
          message:
            "yaml: unmarshal errors: line 1: field owner not found in type evalrecord.Record",
        },
      ],
      "message repeats the path or invalid record gained entry failures",
    );
  } finally {
    s.dispose();
  }
});

test("reports missing skill entries then orphan entries in byte order", () => {
  const s = createSandbox();
  try {
    s.write("skills/alpha/SKILL.md", "skill");
    s.write("skills/incomplete/references/guide.md", "reference");
    s.write(".github/evals/skills.yaml", record(["zeta", "beta"]));
    assert.deepEqual(recordRules(s.root), [
      {
        rule: "eval-record-entry",
        path: ".github/evals/skills.yaml",
        message:
          'no entry for skill "alpha" (skills/alpha/SKILL.md); a new skill starts at last-evaluated: never and eval-status: not-run',
      },
      {
        rule: "eval-record-entry",
        path: ".github/evals/skills.yaml",
        message:
          'entry "beta" names no skill: skills/beta/SKILL.md does not exist',
      },
      {
        rule: "eval-record-entry",
        path: ".github/evals/skills.yaml",
        message:
          'entry "zeta" names no skill: skills/zeta/SKILL.md does not exist',
      },
    ]);
    s.write(".github/evals/skills.yaml", record(["alpha"]));
    assert.deepEqual(recordRules(s.root), []);
  } finally {
    s.dispose();
  }
});

test("non-missing read failures are audit errors", () => {
  const s = createSandbox();
  try {
    mkdirSync(path.join(s.root, ".github/evals/skills.yaml"), {
      recursive: true,
    });
    assert.throws(() => recordRules(s.root), {
      message: `skills: reading .github/evals/skills.yaml: read ${path.join(s.root, ".github/evals/skills.yaml")}: ${process.platform === "win32" ? "Incorrect function." : "is a directory"}`,
    });
  } finally {
    s.dispose();
  }
});

test("a regular-file evals parent retains the host Go read classification", () => {
  const s = createSandbox();
  try {
    s.write(".github/evals", "file");
    if (process.platform === "win32") {
      assert.deepEqual(recordRules(s.root), [
        {
          rule: "eval-record-valid",
          path: ".github/evals/skills.yaml",
          message: "missing; every skill's eval result is recorded here",
        },
      ]);
    } else {
      assert.throws(() => recordRules(s.root), {
        message: `skills: reading .github/evals/skills.yaml: open ${path.join(s.root, ".github/evals/skills.yaml")}: not a directory`,
      });
    }
  } finally {
    s.dispose();
  }
});

test("the record read follows a symlink", { skip: !canSymlink() }, () => {
  const s = createSandbox();
  try {
    s.write("skills/alpha/SKILL.md", "skill");
    s.write("record.yaml", record(["alpha"]));
    s.symlink(".github/evals/skills.yaml", path.join(s.root, "record.yaml"));
    assert.deepEqual(recordRules(s.root), []);
  } finally {
    s.dispose();
  }
});
