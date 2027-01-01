import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { Failure } from "./check.ts";
import { seams, withSeams } from "./domains/skills/files.ts";
import {
  LEAN_CADENCE_PINS,
  leanCadenceRules,
} from "./domains/skills/lean-cadence.ts";
import {
  SPEC_PASS_PINS,
  UNREADABLE_PLACEHOLDER,
  specPassRules,
} from "./domains/skills/spec-pass.ts";
import {
  WORK_FOLDER_PINS,
  workFolderRules,
} from "./domains/skills/work-folder.ts";
import { RepoFileError } from "./repo-file-error.ts";
import { writeFile } from "./testing/files.ts";
import { removeTree } from "./testing/host.ts";

const families = [
  {
    name: "lean cadence",
    run: leanCadenceRules,
    firstPath: LEAN_CADENCE_PINS[0]!.rel,
    readError:
      "skills: reading skills/decompose/references/plan-template.md: skills/decompose/references/plan-template.md: EACCES",
  },
  {
    name: "spec pass",
    run: specPassRules,
    firstPath: SPEC_PASS_PINS[0]!.rel,
    readError:
      "cannot read skills/review/references/axes/spec-axis.md, which carries the spec-pass contract: skills/review/references/axes/spec-axis.md: EACCES",
  },
  {
    name: "work folder",
    run: workFolderRules,
    firstPath: WORK_FOLDER_PINS[0]!.rel,
    readError:
      "skills: reading skills/decompose/references/chain-artifacts.md: skills/decompose/references/chain-artifacts.md: EACCES",
  },
] as const;

function cleanSources(): Map<string, string> {
  const texts = new Map<string, string>();
  function append(rel: string, literal: string): void {
    texts.set(rel, `${texts.get(rel) ?? ""}${literal}\r\n`);
  }
  for (const pin of LEAN_CADENCE_PINS) {
    if (!pin.absent) append(pin.rel, pin.literal.replace(" ", "\t\r\n"));
    if (pin.absent && !pin.dir && !texts.has(pin.rel)) append(pin.rel, "");
  }

  for (const pin of SPEC_PASS_PINS)
    append(pin.rel, pin.literal.replace(" ", "\t\r\n"));
  for (const pin of WORK_FOLDER_PINS)
    append(pin.rel, pin.literal.replace(" ", "\t\r\n"));
  return texts;
}

function withSources(
  sources: ReadonlyMap<string, string>,
  check: (root: string) => void,
): void {
  const root = mkdtempSync(path.join(tmpdir(), "agentics-pinned-text-"));
  try {
    for (const [rel, text] of sources) writeFile(root, rel, text);
    check(root);
  } finally {
    removeTree(root);
  }
}

function expectFindings(
  sources: ReadonlyMap<string, string>,
  expected: Partial<Record<(typeof families)[number]["name"], Failure[]>>,
): void {
  withSources(sources, (root) => {
    for (const family of families)
      assert.deepEqual(
        family.run(root),
        expected[family.name] ?? [],
        family.name,
      );
  });
}

test("the three checks accept folded prose and CRLF lines", () => {
  expectFindings(cleanSources(), {});
});

test("the families retain their ordered findings and exact diagnostics", () => {
  const sources = cleanSources();
  sources.set(LEAN_CADENCE_PINS[0]!.rel, "The required marker is gone.\n");
  sources.set("skills/execute/nested/z.md", "runs at every wave boundary\n");
  sources.set("skills/execute/a.md", "runs at every wave boundary\n");
  sources.set("skills/execute/SKILL.md", "Marker removed.\n");
  sources.delete(SPEC_PASS_PINS.at(-1)!.rel);
  sources.delete(
    WORK_FOLDER_PINS.find((pin) => pin.rel.startsWith("skills/gate/"))!.rel,
  );
  sources.set(SPEC_PASS_PINS[0]!.rel, "No review pins here.\n");
  // This family reports its missing source before these missing pins, unlike the single-pass families.
  sources.set(WORK_FOLDER_PINS[0]!.rel, "No contract pins here.\n");
  expectFindings(sources, {
    "lean cadence": [
      {
        rule: "lean-cadence-pins",
        path: "skills/decompose/references/plan-template.md",
        message: "missing: **Packet review:**",
      },
      {
        rule: "lean-cadence-pins",
        path: "skills/execute/SKILL.md",
        message: "missing: review group",
      },
      {
        rule: "lean-cadence-pins",
        path: "skills/execute/a.md",
        message: "retired text present: runs at every wave boundary",
      },
      {
        rule: "lean-cadence-pins",
        path: "skills/execute/nested/z.md",
        message: "retired text present: runs at every wave boundary",
      },
    ],
    "spec pass": [
      {
        rule: "spec-pass-pinned",
        path: "skills/review/references/axes/spec-axis.md",
        message:
          'skills/review/references/axes/spec-axis.md no longer carries the pinned sentence "## Per-requirement table"',
      },
      {
        rule: "spec-pass-pinned",
        path: "skills/review/references/axes/spec-axis.md",
        message:
          'skills/review/references/axes/spec-axis.md no longer carries the pinned sentence "`unrequested` lists a scope addition and is never counted as a gap."',
      },
      {
        rule: "spec-pass-pinned",
        path: "skills/gate/references/branch/review-and-audit.md",
        message:
          "cannot read skills/gate/references/branch/review-and-audit.md, which carries the spec-pass contract: skills/gate: does not exist",
      },
    ],
    "work folder": [
      {
        rule: "work-folder-source-present",
        path: "skills/gate/references/branch/tidy.md",
        message: "not found: the work-folder contract pins cannot be checked",
      },
      {
        rule: "work-folder-pin",
        path: "skills/decompose/references/chain-artifacts.md",
        message:
          "chain-artifacts.md must require spec.md and plan.md for the full chain even with a retained brief",
      },
      {
        rule: "work-folder-pin",
        path: "skills/decompose/references/chain-artifacts.md",
        message:
          "chain-artifacts.md must require intent.md when present, snapshotted or named by spec.md or plan.md",
      },
      {
        rule: "work-folder-pin",
        path: "skills/decompose/references/chain-artifacts.md",
        message:
          "chain-artifacts.md must require brief.md alone on the middle path",
      },
      {
        rule: "work-folder-pin",
        path: "skills/decompose/references/chain-artifacts.md",
        message:
          "chain-artifacts.md must require plan.md alone with derived-from: none for a standalone plan",
      },
      {
        rule: "work-folder-pin",
        path: "skills/decompose/references/chain-artifacts.md",
        message:
          "chain-artifacts.md must include optional divergences.md in the work-folder root allowlist",
      },
      {
        rule: "work-folder-pin",
        path: "skills/decompose/references/chain-artifacts.md",
        message:
          "chain-artifacts.md must define temp/ as the optional, Git-ignored scratch directory with unrestricted contents",
      },
      {
        rule: "work-folder-pin",
        path: "skills/decompose/references/chain-artifacts.md",
        message:
          "chain-artifacts.md must exempt small fixes from the work folder, binding and planning artifacts",
      },
    ],
  });
});

test("the spec-pass check skips a file containing exactly its legacy placeholder", () => {
  const sources = cleanSources();
  sources.set(SPEC_PASS_PINS[0]!.rel, UNREADABLE_PLACEHOLDER);
  expectFindings(sources, {});
});

test("directory pins report one missing directory at its first use", () => {
  const sources = cleanSources();
  for (const rel of sources.keys())
    if (rel.startsWith("skills/execute/")) sources.delete(rel);
  withSources(sources, (root) => {
    assert.deepEqual(leanCadenceRules(root), [
      {
        rule: "lean-cadence-source-present",
        path: "skills/execute/references/stage-1-dispatch-rule.md",
        message: "not found: the lean-cadence pins cannot be checked",
      },
      {
        rule: "lean-cadence-source-present",
        path: "skills/execute/SKILL.md",
        message: "not found: the lean-cadence pins cannot be checked",
      },
      {
        rule: "lean-cadence-source-present",
        path: "skills/execute",
        message: "not found: the lean-cadence pins cannot be checked",
      },
    ]);
  });
});

function expectAuditError(
  run: () => Failure[],
  message: string,
  cause: RepoFileError,
): void {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, message);
    assert.strictEqual(error.cause, cause);
    return true;
  });
}

test("each check preserves its read audit error and typed cause", () => {
  withSources(cleanSources(), (root) => {
    const readFile = seams.readFile;
    for (const family of families) {
      const denied = path.join(root, ...family.firstPath.split("/"));
      const cause = new RepoFileError("unreadable", family.firstPath, {
        detail: "EACCES",
      });
      withSeams(
        {
          readFile(file) {
            if (file === denied) throw cause;
            return readFile(file);
          },
        },
        () => expectAuditError(() => family.run(root), family.readError, cause),
      );
    }
  });
});

test("a failed directory selection retains the scanning audit error", () => {
  withSources(cleanSources(), (root) => {
    const cause = new RepoFileError("unreadable", "skills/execute", {
      detail: "EACCES",
    });
    withSeams(
      {
        readDir() {
          throw cause;
        },
      },
      () =>
        expectAuditError(
          () => leanCadenceRules(root),
          "skills: scanning skills/execute: skills/execute: EACCES",
          cause,
        ),
    );
  });
});
