import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { renderConfigurationPrompt } from "../packet/prompt.ts";
import { FailureKind } from "../runs/failure.ts";
import {
  CoverageError,
  checkCoverage,
  hiddenSubjectPaths,
  isTrackedForFullRead,
  mergeReaderReceipts,
  ownedTargetPrefix,
  parsePromptRoles,
  requiredSet,
  summarizeReaderReceipts,
} from "./coverage.ts";

const logPath = "/out/codex.reader.jsonl";
const shaA = "a".repeat(64);
const shaB = "b".repeat(64);

const start = JSON.stringify({
  ts: "2026-11-21T00:00:00Z",
  tool: "start",
  files: 4,
  pageBytes: 30000,
});

function page(
  path: string,
  k: number,
  n: number,
  sha256 = shaA,
  ok = true,
): string {
  return JSON.stringify({
    ts: "2026-11-21T00:00:01Z",
    tool: "read_packet_file",
    path,
    page: k,
    pages: n,
    bytes: 100,
    sha256,
    ok,
  });
}

function full(path: string, n: number, sha256 = shaA): string[] {
  return Array.from({ length: n }, (_, i) => page(path, i + 1, n, sha256));
}

const log = (...lines: string[]) => lines.join("\n") + "\n";

const target = "skills/forge/SKILL.md";
const bank = "_eval/bank.md";
const rubric = "_eval/rubric.md";
const required = [target, bank, rubric];

function fails(run: () => unknown, kind: FailureKind, message: string): void {
  assert.throws(run, (err: unknown) => {
    assert.ok(err instanceof CoverageError, String(err));
    assert.equal(err.kind, kind);
    assert.equal(err.message, message);
    return true;
  });
}

describe("checkCoverage", () => {
  test("a complete log passes", () => {
    const text = log(
      start,
      ...full(target, 2),
      ...full(bank, 3),
      ...full(rubric, 1),
    );
    assert.doesNotThrow(() => checkCoverage("codex", text, required, logPath));
  });

  test("summarizeReaderReceipts classifies required, owned, and optional reads", () => {
    const text = log(
      start,
      ...full(target, 2, shaA),
      ...full(bank, 1, shaA),
      ...full(rubric, 1, shaA),
      ...full("skills/forge/references/guide.md", 2, shaB),
      page("skills/routing/references/forwarding.md", 1, 3, shaB),
    );
    const summary = summarizeReaderReceipts(text, required);
    assert.equal(summary.available, true);
    assert.deepEqual(
      summary.files.map((f) => [f.path, f.role, f.pages_served, f.complete]),
      [
        [target, "required", [1, 2], true],
        [bank, "required", [1], true],
        [rubric, "required", [1], true],
        ["skills/forge/references/guide.md", "owned", [1, 2], true],
        ["skills/routing/references/forwarding.md", "optional", [1], false],
      ],
    );
    assert.deepEqual(summarizeReaderReceipts(null, required), {
      available: false,
      files: [],
    });
  });

  test("mergeReaderReceipts unions served files and pages across chunks in role order", () => {
    const chunk1 = summarizeReaderReceipts(
      log(
        start,
        ...full(target, 2, shaA),
        ...full(bank, 1, shaA),
        ...full(rubric, 1, shaA),
        ...full("skills/forge/references/a.md", 1, shaA),
        page("skills/routing/references/x.md", 1, 2, shaA),
      ),
      required,
    );
    const chunk2 = summarizeReaderReceipts(
      log(
        start,
        ...full(target, 2, shaA),
        ...full(bank, 2, shaB),
        ...full(rubric, 1, shaA),
        ...full("skills/forge/references/b.md", 1, shaB),
        page("skills/routing/references/x.md", 2, 2, shaA),
      ),
      required,
    );
    const merged = mergeReaderReceipts([
      { available: false, files: [] },
      chunk1,
      chunk2,
    ]);
    assert.equal(merged.available, true);
    assert.deepEqual(
      merged.files.map((f) => [
        f.path,
        f.role,
        f.pages_served,
        f.total_pages,
        f.complete,
      ]),
      [
        [target, "required", [1, 2], 2, true],
        [bank, "required", [1, 2], 2, true],
        [rubric, "required", [1], 1, true],
        ["skills/forge/references/a.md", "owned", [1], 1, true],
        ["skills/forge/references/b.md", "owned", [1], 1, true],
        ["skills/routing/references/x.md", "optional", [1, 2], 2, false],
      ],
    );
    assert.deepEqual(mergeReaderReceipts([{ available: false, files: [] }]), {
      available: false,
      files: [],
    });
  });

  test("order and repeats do not matter", () => {
    const text = log(
      start,
      page(bank, 2, 2),
      page(rubric, 1, 1),
      page(target, 1, 1),
      page(bank, 2, 2),
      page(bank, 1, 2),
    );
    assert.doesNotThrow(() => checkCoverage("codex", text, required, logPath));
  });

  test("without_skill with no target served passes", () => {
    const text = log(start, ...full(bank, 2), ...full(rubric, 1));
    assert.doesNotThrow(() =>
      checkCoverage("codex", text, [bank, rubric], logPath),
    );
  });

  test("an unrelated file served in full passes", () => {
    const text = log(
      start,
      ...full(target, 1),
      ...full(bank, 1),
      ...full(rubric, 1),
      ...full("skills/forge/references/extra.md", 3),
    );
    assert.doesNotThrow(() => checkCoverage("codex", text, required, logPath));
  });

  test("error entries never count as a served page", () => {
    const text = log(
      start,
      ...full(target, 1),
      page(bank, 1, 2),
      page(bank, 2, 2, shaA, false),
      ...full(rubric, 1),
    );
    fails(
      () => checkCoverage("codex", text, required, logPath),
      FailureKind.IncompleteRead,
      "codex did not read _eval/bank.md in full: served pages 1 of 2; missing 2",
    );
  });

  test("row 1: an unreadable log fails process", () => {
    fails(
      () => checkCoverage("codex", null, required, logPath),
      FailureKind.Process,
      "codex's packet reader never started (no start record in /out/codex.reader.jsonl)",
    );
  });

  test("row 1: an empty log fails process", () => {
    fails(
      () => checkCoverage("claude", "", required, logPath),
      FailureKind.Process,
      "claude's packet reader never started (no start record in /out/codex.reader.jsonl)",
    );
  });

  test("row 1: a log with no start record fails process", () => {
    fails(
      () =>
        checkCoverage(
          "codex",
          log(...full(target, 1), ...full(bank, 1), ...full(rubric, 1)),
          required,
          logPath,
        ),
      FailureKind.Process,
      "codex's packet reader never started (no start record in /out/codex.reader.jsonl)",
    );
  });

  test("row 2: a malformed line in the middle fails process", () => {
    const text = log(
      start,
      ...full(target, 1),
      '{"tool":"read_packet_file","pa',
      ...full(bank, 1),
      ...full(rubric, 1),
    );
    fails(
      () => checkCoverage("codex", text, required, logPath),
      FailureKind.Process,
      "codex's packet reader log is corrupt at line 3 (/out/codex.reader.jsonl)",
    );
  });

  test("row 2: an ok entry missing its fields is malformed", () => {
    const text = log(
      start,
      JSON.stringify({ tool: "read_packet_file", path: target, ok: true }),
      ...full(target, 1),
      ...full(bank, 1),
      ...full(rubric, 1),
    );
    fails(
      () => checkCoverage("codex", text, required, logPath),
      FailureKind.Process,
      "codex's packet reader log is corrupt at line 2 (/out/codex.reader.jsonl)",
    );
  });

  test("a malformed final line is skipped", () => {
    const complete = [
      start,
      ...full(target, 1),
      ...full(bank, 1),
      ...full(rubric, 1),
    ].join("\n");
    assert.doesNotThrow(() =>
      checkCoverage(
        "codex",
        complete + '\n{"ts":"x","tool":"read_pa',
        required,
        logPath,
      ),
    );
    assert.doesNotThrow(() =>
      checkCoverage(
        "codex",
        complete + '\n{"ts":"x","tool":"read_pa\n',
        required,
        logPath,
      ),
    );
  });

  test("a malformed final line does not supply the page it describes", () => {
    const text =
      [start, ...full(target, 1), ...full(rubric, 1), page(bank, 1, 2)].join(
        "\n",
      ) +
      "\n" +
      page(bank, 2, 2).slice(0, 30);
    fails(
      () => checkCoverage("codex", text, required, logPath),
      FailureKind.IncompleteRead,
      "codex did not read _eval/bank.md in full: served pages 1 of 2; missing 2",
    );
  });

  test("row 3: two sha256 values for one path fail incomplete_read", () => {
    const text = log(
      start,
      page(target, 1, 2, shaA),
      page(target, 2, 2, shaB),
      ...full(bank, 1),
      ...full(rubric, 1),
    );
    fails(
      () => checkCoverage("codex", text, required, logPath),
      FailureKind.IncompleteRead,
      `codex was served two versions of skills/forge/SKILL.md (sha256 ${shaA} and ${shaB})`,
    );
  });

  test("row 3: two versions are reported before short files", () => {
    const text = log(
      start,
      ...full("zzz/other.md", 1, shaB),
      ...full("zzz/other.md", 1, shaA),
    );
    fails(
      () => checkCoverage("codex", text, required, logPath),
      FailureKind.IncompleteRead,
      `codex was served two versions of zzz/other.md (sha256 ${shaB} and ${shaA})`,
    );
  });

  test("row 4: a required file with no page served fails incomplete_read", () => {
    const text = log(start, ...full(target, 1), ...full(rubric, 1));
    fails(
      () => checkCoverage("codex", text, required, logPath),
      FailureKind.IncompleteRead,
      "codex did not read _eval/bank.md: no page served",
    );
  });

  test("row 4: the suffix counts the other short files", () => {
    const text = log(start, page(target, 1, 2));
    fails(
      () => checkCoverage("codex", text, required, logPath),
      FailureKind.IncompleteRead,
      "codex did not read _eval/bank.md: no page served (and 2 other files short)",
    );
  });

  test("row 5: a required file missing pages fails incomplete_read", () => {
    const text = log(
      start,
      page(target, 1, 4),
      page(target, 3, 4),
      ...full(bank, 1),
      ...full(rubric, 1),
    );
    fails(
      () => checkCoverage("codex", text, required, logPath),
      FailureKind.IncompleteRead,
      "codex did not read skills/forge/SKILL.md in full: served pages 1, 3 of 4; missing 2, 4",
    );
  });

  test("row 5: an opened reference missing page 2 fails", () => {
    const ref = "skills/forge/references/guide.md";
    const text = log(
      start,
      ...full(target, 1),
      ...full(bank, 1),
      ...full(rubric, 1),
      page(ref, 1, 2),
    );
    fails(
      () => checkCoverage("codex", text, required, logPath),
      FailureKind.IncompleteRead,
      "codex did not read skills/forge/references/guide.md in full: served pages 1 of 2; missing 2",
    );
  });

  test("row 5: required-set order comes first, then owned target paths in path order, with the suffix", () => {
    const text = log(
      start,
      ...full(target, 1),
      page("skills/forge/references/a.md", 1, 2),
      page("skills/forge/references/b.md", 2, 2),
      page(rubric, 1, 3),
      ...full(bank, 1),
    );
    fails(
      () => checkCoverage("codex", text, required, logPath),
      FailureKind.IncompleteRead,
      "codex did not read _eval/rubric.md in full: served pages 1 of 3; missing 2, 3 (and 2 other files short)",
    );
  });

  test("row 5: opened owned target files are named in path order", () => {
    const text = log(
      start,
      ...full(target, 1),
      ...full(bank, 1),
      ...full(rubric, 1),
      page("skills/forge/references/b.md", 2, 2),
      page("skills/forge/references/a.md", 1, 2),
    );
    fails(
      () => checkCoverage("codex", text, required, logPath),
      FailureKind.IncompleteRead,
      "codex did not read skills/forge/references/a.md in full: served pages 1 of 2; missing 2 (and 1 other files short)",
    );
  });

  test("partial read of a cross-skill reference passes without incomplete_read", () => {
    const specRequired = ["skills/spec/SKILL.md", bank, rubric];
    const text = log(
      start,
      ...full("skills/spec/SKILL.md", 1),
      ...full(bank, 1),
      ...full(rubric, 1),
      page("skills/execute/references/flow-state.md", 1, 4),
      page("skills/execute/references/model-ladders.md", 1, 2),
    );
    assert.doesNotThrow(() =>
      checkCoverage("codex", text, specRequired, logPath),
    );
  });

  test("partial read of non-skill optional files and without_skill optional files passes", () => {
    const text = log(
      start,
      ...full(target, 1),
      ...full(bank, 1),
      ...full(rubric, 1),
      page("_eval/runner.md", 1, 2),
      page("docs/extra.md", 1, 3),
    );
    assert.doesNotThrow(() => checkCoverage("claude", text, required, logPath));

    const withoutSkill = log(
      start,
      ...full(bank, 1),
      ...full(rubric, 1),
      page("skills/execute/references/flow-state.md", 1, 3),
    );
    assert.doesNotThrow(() =>
      checkCoverage("claude", withoutSkill, [bank, rubric], logPath),
    );
  });

  test("negative: two versions of an optional cross-skill file still fail incomplete_read", () => {
    const specRequired = ["skills/spec/SKILL.md", bank, rubric];
    const cross = "skills/execute/references/flow-state.md";
    const text = log(
      start,
      ...full("skills/spec/SKILL.md", 1),
      ...full(bank, 1),
      ...full(rubric, 1),
      page(cross, 1, 3, shaA),
      page(cross, 2, 3, shaB),
    );
    fails(
      () => checkCoverage("codex", text, specRequired, logPath),
      FailureKind.IncompleteRead,
      `codex was served two versions of ${cross} (sha256 ${shaA} and ${shaB})`,
    );
  });
});

describe("parsePromptRoles and target ownership", () => {
  test("extracts target, bank, rubric, and scenario heading", () => {
    const prompt = [
      "Target: ./skills/spec/SKILL.md - read it in full first",
      "Pinned scenario bank: .\\_eval\\bank.md",
      "Scenario heading: happy",
      "Rubric: _eval/rubric.md",
    ].join("\n");
    assert.deepEqual(parsePromptRoles(prompt), {
      target: "skills/spec/SKILL.md",
      absent: false,
      bank: "_eval/bank.md",
      rubric: "_eval/rubric.md",
      scenario: "happy",
    });
  });

  test("ownedTargetPrefix derives skills/<name>/ only for skill targets", () => {
    assert.equal(
      ownedTargetPrefix(["skills/spec/SKILL.md", bank, rubric]),
      "skills/spec/",
    );
    assert.equal(ownedTargetPrefix([bank, rubric]), null);
    assert.equal(ownedTargetPrefix(["x/y.md", bank, rubric]), null);
    assert.equal(
      ownedTargetPrefix(["skills/a/b/SKILL.md", bank, rubric]),
      null,
    );
  });

  test("isTrackedForFullRead separates required and owned files from cross-skill references", () => {
    const req = new Set(["skills/spec/SKILL.md", bank, rubric]);
    const prefix = ownedTargetPrefix([...req]);
    assert.equal(
      isTrackedForFullRead("skills/spec/SKILL.md", req, prefix),
      true,
    );
    assert.equal(isTrackedForFullRead(bank, req, prefix), true);
    assert.equal(isTrackedForFullRead(rubric, req, prefix), true);
    assert.equal(
      isTrackedForFullRead(
        "skills/spec/references/rollup-template.md",
        req,
        prefix,
      ),
      true,
    );
    assert.equal(
      isTrackedForFullRead(
        "skills/execute/references/flow-state.md",
        req,
        prefix,
      ),
      false,
    );
    assert.equal(isTrackedForFullRead("_eval/runner.md", req, prefix), false);
    assert.equal(
      isTrackedForFullRead("skills/spec-extra/SKILL.md", req, prefix),
      false,
    );
  });
});

describe("requiredSet", () => {
  const cat = { key: "happy", desc: "the happy path" } as Parameters<
    typeof renderConfigurationPrompt
  >[6];

  test("a legacy prompt requires the target and bank (never the rubric)", () => {
    const prompt = [
      "You are a READ-ONLY evaluator for the Agentics `triage` skill. Do NOT modify any files.",
      "",
      "Target: skills/triage/SKILL.md - read it in full first, plus any referenced files it tells you to load",
      "Pinned scenario bank: evals/skills/triage.md",
      "Scenario heading: happy",
      "Rubric: skills/forge/references/rubric.md",
      "",
    ].join("\n");
    assert.deepEqual(requiredSet(prompt), [
      "skills/triage/SKILL.md",
      "evals/skills/triage.md",
    ]);
  });

  test("a configuration prompt requires the target and staged bank (not _eval/rubric.md)", () => {
    const prompt = renderConfigurationPrompt(
      "forge",
      "skills/forge/SKILL.md",
      "_eval/bank.md",
      "_eval/rubric.md",
      "claude",
      "with_skill",
      cat,
      "claude, codex",
      [],
    );
    assert.deepEqual(requiredSet(prompt), [
      "skills/forge/SKILL.md",
      "_eval/bank.md",
    ]);
  });

  test("a without_skill prompt requires only the bank", () => {
    const prompt = renderConfigurationPrompt(
      "forge",
      "skills/forge/SKILL.md",
      "_eval/bank.md",
      "_eval/rubric.md",
      "claude",
      "without_skill",
      cat,
      "claude, codex",
      [],
    );
    assert.match(prompt, /^Target guidance: absent/m);
    assert.deepEqual(requiredSet(prompt), ["_eval/bank.md"]);
  });

  test("a path spelled with ./ or backslashes is required as the reader canonicalizes it", () => {
    const prompt = [
      "Target: ./x/y.md - read it in full first",
      "Pinned scenario bank: .\\_eval\\bank.md",
      "Rubric: _eval\\rubric.md",
    ].join("\n");
    assert.deepEqual(requiredSet(prompt), ["x/y.md", "_eval/bank.md"]);
    const backslash = ["Target: x\\y.md - go", ...prompt.split("\n").slice(1)];
    assert.deepEqual(requiredSet(backslash.join("\n")), [
      "x/y.md",
      "_eval/bank.md",
    ]);
  });

  test("two spellings of one path are required once", () => {
    const prompt = [
      "Target: ./_eval/bank.md - go",
      "Pinned scenario bank: _eval/bank.md",
      "Rubric: _eval/rubric.md",
    ].join("\n");
    assert.deepEqual(requiredSet(prompt), ["_eval/bank.md"]);
  });

  test("a path the reader would refuse stays required as written", () => {
    const prompt = [
      "Target: ../x/y.md - go",
      "Pinned scenario bank: /abs/bank.md",
      "Rubric: outputs/rubric.md",
    ].join("\n");
    assert.deepEqual(requiredSet(prompt), ["../x/y.md", "/abs/bank.md"]);
  });

  test("a complete read of a ./ target is satisfied by the canonical log path", () => {
    const prompt = [
      "Target: ./x/y.md - go",
      "Pinned scenario bank: _eval/bank.md",
      "Rubric: _eval/rubric.md",
    ].join("\n");
    const set = requiredSet(prompt);
    const ok = log(start, ...full("x/y.md", 2), ...full(bank, 1));
    assert.doesNotThrow(() => checkCoverage("codex", ok, set, logPath));
    const short = log(start, ...full(bank, 1));
    fails(
      () => checkCoverage("codex", short, set, logPath),
      FailureKind.IncompleteRead,
      "codex did not read x/y.md: no page served",
    );
  });

  test("a target and bank path containing spaces are required as given", () => {
    const prompt = [
      "Target: skills/my skill/SKILL.md - read it in full first",
      "Pinned scenario bank: scenario banks/demo.md",
      "Rubric: _eval/my rubric.md",
    ].join("\n");
    assert.deepEqual(requiredSet(prompt), [
      "skills/my skill/SKILL.md",
      "scenario banks/demo.md",
    ]);
    const crlf = prompt.split("\n").join("\r\n") + "\r\n";
    assert.deepEqual(requiredSet(crlf), requiredSet(prompt));
  });

  test("a spaced target is cut at the first space-hyphen-space separator", () => {
    const prompt = [
      "Target: skills/a - b/SKILL.md - read it in full first - twice",
      "Pinned scenario bank: _eval/bank.md",
      "Rubric: _eval/rubric.md",
    ].join("\n");
    assert.deepEqual(requiredSet(prompt), ["skills/a", "_eval/bank.md"]);
  });

  test("a target path with a space still needs the separator after it", () => {
    const prompt = [
      "Target: skills/my skill/SKILL.md",
      "Pinned scenario bank: _eval/bank.md",
      "Rubric: _eval/rubric.md",
    ].join("\n");
    fails(
      () => requiredSet(prompt),
      FailureKind.Process,
      "reader: prompt names no target line",
    );
  });

  test("a log holding the spaced canonical paths satisfies them, and one missing a spaced file fails", () => {
    const prompt = [
      "Target: ./skills/my skill/SKILL.md - read it in full first",
      "Pinned scenario bank: scenario banks\\demo.md",
      "Rubric: _eval/my rubric.md",
    ].join("\n");
    const set = requiredSet(prompt);
    assert.deepEqual(set, [
      "skills/my skill/SKILL.md",
      "scenario banks/demo.md",
    ]);
    const ok = log(
      start,
      ...full("skills/my skill/SKILL.md", 2),
      ...full("scenario banks/demo.md", 1),
    );
    assert.doesNotThrow(() => checkCoverage("codex", ok, set, logPath));
    const short = log(start, ...full("skills/my skill/SKILL.md", 2));
    fails(
      () => checkCoverage("codex", short, set, logPath),
      FailureKind.IncompleteRead,
      "codex did not read scenario banks/demo.md: no page served",
    );
  });

  test("a prompt with the bank line missing fails process", () => {
    const prompt = [
      "Target: skills/triage/SKILL.md - read it in full first, plus any referenced files it tells you to load",
      "Rubric: skills/forge/references/rubric.md",
    ].join("\n");
    fails(
      () => requiredSet(prompt),
      FailureKind.Process,
      "reader: prompt names no bank line",
    );
  });

  test("a prompt with neither target line fails process", () => {
    const prompt = [
      "Pinned scenario bank: evals/skills/triage.md",
      "Rubric: skills/forge/references/rubric.md",
    ].join("\n");
    fails(
      () => requiredSet(prompt),
      FailureKind.Process,
      "reader: prompt names no target line",
    );
  });

  test("a blinded subject prompt without a Rubric line still succeeds", () => {
    const prompt = [
      "Target guidance: absent. Solve the scenario without the target skill; do not search for or load it.",
      "Pinned scenario bank: _eval/bank.md",
    ].join("\n");
    assert.deepEqual(requiredSet(prompt), ["_eval/bank.md"]);
  });
});

describe("hiddenSubjectPaths", () => {
  test("always hides the rubric and catalog context, and hides non-owned legacy rubric paths", () => {
    assert.deepEqual(
      [...hiddenSubjectPaths(null)],
      ["_eval/rubric.md", "_eval/context.json", "_eval/subject-input.md"],
    );
    assert.deepEqual(
      [
        ...hiddenSubjectPaths({
          target: "skills/triage/SKILL.md",
          absent: false,
          bank: "evals/skills/triage.md",
          rubric: "evals/rubric.md",
          scenario: "happy",
        }),
      ].sort(),
      [
        "_eval/context.json",
        "_eval/rubric.md",
        "_eval/subject-input.md",
        "evals/rubric.md",
      ],
    );
  });

  test("keeps a rubric file that lives inside the evaluated target skill's own directory", () => {
    assert.deepEqual(
      [
        ...hiddenSubjectPaths({
          target: "skills/forge/SKILL.md",
          absent: false,
          bank: "_eval/bank.md",
          rubric: "skills/forge/references/rubric.md",
          scenario: "happy",
        }),
      ],
      ["_eval/rubric.md", "_eval/context.json", "_eval/subject-input.md"],
    );
  });
});
