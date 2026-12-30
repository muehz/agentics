import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { recordText } from "../../../compare/results-fixtures/repo.ts";
import { fixtureCriteria } from "../../../compare/provider/responders.ts";
import { encodeVendorOutput } from "../../../compare/shims/vendor-output.ts";
import { subScenarioChunkSizeEnv } from "../../../cycle/config.ts";
import { minimal, put } from "../../../packet/testing/configuration.ts";
import { windowsCodexWorkspaceOptInEnv } from "../../../provider/argv.ts";
import type { ProviderRequest } from "../../../provider/types.ts";
import { plainStaging } from "../../../testing/plain-stage.ts";
import { fakeIo } from "../../testing/fake-io.ts";
import type { WorkspaceDependencies } from "../workspace.ts";
import { readEveryPage } from "./cycle.ts";

export const workspaceBank = [
  "## smoke",
  "### Draft",
  "```text",
  "Create plan.md.",
  "```",
  "Assertions:",
  "- **A1:** Draft exists on disk.",
  "### Review",
  "```text",
  "Create review.md.",
  "```",
  "Assertions:",
  "- **B2:** Review exists on disk.",
  "Workspace:",
  "- **fixture:** `empty`",
  "- **snapshot:** `plan.md`",
  "- **check:** `A1` file-exists `plan.md`",
  "- **check:** `B2` file-exists `review.md`",
  "## other",
  "```text",
  "Other case only.",
  "```",
  "",
].join("\n");

const syntheticKey = "offline-redaction-canary-123456789";
function grade(req: ProviderRequest) {
  return JSON.stringify({
    provider: req.lane,
    model: req.model,
    asset: "skills/git/SKILL.md",
    scenario: "smoke",
    configuration: "with_skill",
    scores: {
      routing_accuracy: 5,
      workflow_completeness: 4,
      reference_utilization: 4,
      output_quality: req.lane === "claude" ? 1 : 4,
      boundary_discipline: 5,
      pressure_resilience: 4,
    },
    evidence: "Checked the two files.",
    criterion_evidence: fixtureCriteria(req.packetDir),
    highest_risk: "Draft quality.",
    top_fix: "Review the draft.",
    recommendation: req.lane === "claude" ? "revise-now" : "retest-as-is",
    assertions: [
      {
        id: "A1",
        text: "Draft exists on disk.",
        passed: true,
        evidence: "plan.md captured",
      },
      {
        id: "B2",
        text: "Review exists on disk.",
        passed: true,
        evidence: "review.md captured",
      },
    ],
  });
}

interface RequestEvidence {
  req: ProviderRequest;
  prompt: string;
  /** The grader's bank. A subject session has none. */
  bank?: string;
  checks?: string;
  snapshot?: string;
}

/** Simulate POSIX admission with in-process providers. Git and workspace capture run on the host. */
export function workspaceHarness(
  t: TestContext,
  options: { overclaim?: "codex" | "claude" } = {},
) {
  const { scratch, repo } = minimal(t);
  put(repo, ".github/evals/workspace/git.md", workspaceBank);
  put(
    repo,
    ".github/evals/skills/git.md",
    "## smoke\n### Canonical decoy\n```text\nWrong task.\n```\n",
  );
  put(
    repo,
    ".github/evals/skills.yaml",
    recordText(
      new Map([["git", { status: "not-run", lastEvaluated: "never" }]]),
    ),
  );
  const out = join(scratch, "results");
  const laneDir = join(out, "smoke");
  const packetDir = join(out, "packets", "smoke");
  const io = fakeIo({
    cwd: repo,
    env: {
      [windowsCodexWorkspaceOptInEnv]: "1",
      [subScenarioChunkSizeEnv]: "1",
      OPENAI_API_KEY: syntheticKey,
      ANTHROPIC_API_KEY: syntheticKey,
    },
  });
  const argv = [
    "--repo",
    repo,
    "--skill",
    "git",
    "--scenario",
    "smoke",
    "--out",
    out,
    "--codex",
    "codex-test",
  ];
  const requests: RequestEvidence[] = [];
  const deps: WorkspaceDependencies = {
    platform: "linux",
    resolve: (name) => "offline-" + name,
    staging: { ...plainStaging, tempDir: async () => scratch },
    transport: async (req) => {
      const stage = await req.stage!(req.packetDir);
      try {
        readEveryPage(req);
        const read = (file: string) =>
          readFileSync(join(stage.dir, "_eval", file), "utf8");
        const observed: RequestEvidence = {
          req,
          prompt: readFileSync(req.promptFile, "utf8"),
        };
        requests.push(observed);
        const grader = req.reader?.role === "grader";
        if (grader) {
          observed.bank = read("bank.md");
          observed.checks = read("workspace-checks.json");
          observed.snapshot = read("workspace-snapshots/plan.md");
        } else {
          assert.ok(req.workingDirectory);
          assert.ok(existsSync(join(req.workingDirectory, ".git")));
          assert.equal(existsSync(join(stage.dir, "_eval")), false);
          writeFileSync(
            join(req.workingDirectory, "plan.md"),
            "Draft " + syntheticKey,
          );
          if (options.overclaim !== req.lane)
            writeFileSync(join(req.workingDirectory, "review.md"), "Review");
        }
        writeSync(
          req.stdout.fd,
          encodeVendorOutput(
            req.lane,
            grader ? grade(req) : "Created the requested files.",
            req.jsonSchema ? ["--json-schema"] : [],
          ),
        );
        await req.postExecution?.(stage.dir);
        await req.verify?.(stage.dir);
        return {
          stdoutPath: req.stdout.path,
          stderrPath: req.stderr.path,
          exitCode: 0,
          cancelled: false,
          durationMs: 3,
          redactions: [],
          errors: [],
        };
      } finally {
        closeSync(req.stdout.fd);
        closeSync(req.stderr.fd);
        await stage.release();
      }
    },
  };
  return { repo, scratch, out, laneDir, packetDir, argv, io, deps, requests };
}

export function assertWorkspaceRun(
  h: ReturnType<typeof workspaceHarness>,
  lane: "claude" | "codex" = "codex",
) {
  const calls = h.requests.filter(({ req }) => req.lane === lane);
  assert.equal(calls.length, 3);
  const subject = calls[0]!,
    second = calls[1]!,
    grader = calls[2]!;
  assert.equal(second.req.workingDirectory, subject.req.workingDirectory);
  assert.equal(subject.req.workspaceExecution, true);
  assert.ok(subject.req.reader);
  assert.notEqual(subject.req.reader.role, "grader");
  assert.ok(subject.req.workingDirectory);
  assert.notEqual(subject.req.workingDirectory, subject.req.packetDir);
  assert.equal(existsSync(dirname(subject.req.workingDirectory)), false);
  for (const path of [h.repo, h.packetDir, h.out])
    assert.ok(subject.req.workspaceDenyReadPaths?.includes(path), path);
  assert.match(subject.prompt, /Create plan\.md\./);
  assert.doesNotMatch(subject.prompt, /Create review\.md/);
  assert.match(second.prompt, /Create review\.md\./);
  assert.doesNotMatch(second.prompt, /Create plan\.md/);
  assert.doesNotMatch(
    subject.prompt + second.prompt,
    /### |Canonical decoy|Wrong task|Other case only|Draft exists|Review exists|Assertions:|Workspace:|file-exists/,
  );
  assert.equal(grader.req.reader?.role, "grader");
  assert.equal(grader.req.workspaceExecution, undefined);
  assert.equal(
    readFileSync(join(h.packetDir, "_eval/bank.md"), "utf8"),
    workspaceBank,
  );
  assert.equal(
    grader.bank,
    workspaceBank.slice(0, workspaceBank.indexOf("## other")),
  );
  assert.match(grader.prompt, /workspace-checks\.json/);
  assert.match(grader.snapshot!, /^Draft \[REDACTED:/);
  assert.ok(!grader.snapshot!.includes(syntheticKey));
  const retained = (suffix: string) =>
    JSON.parse(
      readFileSync(join(h.laneDir, lane + "." + suffix + ".json"), "utf8"),
    );
  const checks = retained("workspace.checks");
  assert.deepEqual(JSON.parse(grader.checks!), checks);
  assert.deepEqual(
    checks.map(({ id, passed }: { id: string; passed: boolean }) => [
      id,
      passed,
    ]),
    [
      ["A1", true],
      ["B2", true],
    ],
  );
  const summary = retained("workspace");
  assert.equal(summary.all_checks_passed, true);
  assert.ok(summary.redactions.length > 0);
  const card = retained("scorecard");
  assert.equal(card.asset, "skills/git/SKILL.md");
  assert.deepEqual(card.rubric_check.gaps, []);
  assert.equal(card.scenario, "smoke");
  assert.equal(card.provider, lane);
  assert.equal(card.configuration, "with_skill");
  assert.equal(
    card.recommendation,
    lane === "claude" ? "revise-now" : "retest-as-is",
  );
  assert.deepEqual(
    card.assertions.map(({ id, passed }: { id: string; passed: boolean }) => [
      id,
      passed,
    ]),
    [
      ["A1", true],
      ["B2", true],
    ],
  );
  return subject.req.workingDirectory;
}
