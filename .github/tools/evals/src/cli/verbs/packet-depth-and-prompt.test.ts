import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { canonicalTmpdir } from "../../compare/testing/tmp.ts";
import test from "node:test";
import { run } from "./packet.ts";
import { fakeIo } from "../testing/fake-io.ts";
import { createSandbox } from "../../testing/fixture.ts";
import { artifactPrompt, buildConfiguration } from "../../packet/index.ts";
import {
  fixtureCases,
  prepareFixtureCase,
  normalizeRoots,
} from "../../packet/fixtures/fixture-repo.ts";
import {
  child,
  depthConfigurations,
  golden,
  goldenTree,
  tree,
} from "./testing/packet.ts";

for (const configuration of depthConfigurations.slice(2))
  test(`child positive depth bridge and depth one reach real ${configuration || "legacy"} builder`, async (t) => {
    const base = fs.mkdtempSync(
      path.join(canonicalTmpdir(), "agentics-cli-depth-"),
    );
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const row = fixtureCases.find(
      (row) =>
        row.name ===
        (configuration
          ? `controlled-${configuration}`
          : "legacy-docs-happy-d2"),
    )!;
    const roots = prepareFixtureCase(base, row);
    const result = await child([
      ...roots.argv,
      "--depth",
      "9223372036854775807",
    ]);
    assert.equal(result.exitCode, 0, result.stderr.toString());
    assert.equal(result.stderr.length, 0);
    assert.deepEqual(
      normalizeRoots(result.stdout, roots),
      fs.readFileSync(path.join(golden, row.name, "stdout.txt")),
    );
    assert.deepEqual(tree(roots.out), goldenTree(row.name));
    const shallow = path.join(base, "shallow");
    const depthOne = await child([
      ...roots.argv,
      "--out",
      shallow,
      "--depth",
      "1",
    ]);
    assert.equal(depthOne.exitCode, 0, depthOne.stderr.toString());
    assert.equal(depthOne.stderr.length, 0);
    assert.equal(
      fs.existsSync(path.join(shallow, "skills/docs/references/second.md")),
      false,
    );
    if (configuration !== "without_skill")
      assert.equal(
        fs.existsSync(path.join(shallow, "skills/docs/references/first.md")),
        true,
      );
  });

const workflowFreeInputs = {
  ".claude-plugin/plugin.json":
    '{"skills":["./skills/explain","./skills/challenge"]}',
  "skills/explain/SKILL.md": "EXPLAIN GUIDANCE\n",
  "skills/challenge/SKILL.md": "CHALLENGE GUIDANCE\n",
  ".github/evals/skills/explain.md": "## happy\nExercise explain\n",
  "skills/forge/references/evals/skill-eval-criteria.md": "SKILL RUBRIC\n",
  "skills/forge/references/evals/skill-eval-runner-prompt.md": "SKILL RUNNER\n",
};
const workflowFreeFiles = [
  "prompt.md",
  "_eval/bank.md",
  "_eval/context.json",
  "_eval/rubric.md",
  "_eval/runner.md",
  "skills/explain/SKILL.md",
];
const workflowFreeRoster =
  "- challenge: adversarial pressure on a plan/design — cross-examines in frontier rounds, each question carrying a recommended answer; /agentics:challenge discern mode = structured reasoning over alternatives";
const workflowFreeCategory =
  "Scenario category: HAPPY - a request the skill should handle cleanly, no ambiguity";
const workflowFreeRunner =
  "skills/forge/references/evals/skill-eval-runner-prompt.md";

function workflowFreeFixture() {
  const sandbox = createSandbox();
  for (const [rel, data] of Object.entries(workflowFreeInputs))
    sandbox.write(rel, data);
  return sandbox;
}

function assertWorkflowFreePacket(out: string): void {
  const bytes = tree(out);
  assert.deepEqual(Object.keys(bytes).sort(), [...workflowFreeFiles].sort());
  for (const [rel, expected] of Object.entries({
    "_eval/bank.md": "## happy\nExercise explain\n",
    "_eval/rubric.md": "SKILL RUBRIC\n",
    "_eval/runner.md": "SKILL RUNNER\n",
    "skills/explain/SKILL.md": "EXPLAIN GUIDANCE\n",
  }))
    assert.deepEqual(bytes[rel], Buffer.from(expected), rel);
  const prompt = bytes["prompt.md"]!.toString();
  for (const expected of [
    workflowFreeRoster,
    workflowFreeCategory,
    "Target: skills/explain/SKILL.md",
    "Pinned scenario bank: _eval/bank.md",
    "Keep the six rubric scores",
  ])
    assert.ok(prompt.includes(expected), expected);
  assert.equal(prompt.includes("- explain:"), false);
}

test(
  "workflow-free actual packet CLI retains canonical roster selected bytes and inventory",
  { timeout: 240000 },
  async () => {
    const source = workflowFreeFixture();
    const output = createSandbox();
    try {
      const out = path.join(output.root, "packet");
      const result = await child([
        "packet",
        "--repo",
        source.root,
        "--scenario",
        "happy",
        "--out",
        out,
        "--configuration",
        "with_skill",
        "--skill",
        "explain",
      ]);
      assert.equal(result.signal, null);
      assert.equal(result.exitCode, 0, result.stderr.toString());
      assert.equal(result.stderr.toString(), "");
      assert.equal(
        result.stdout.toString(),
        workflowFreeFiles.join("\n") + `\npacket: ${out} (6 files)\n`,
      );
      assertWorkflowFreePacket(out);
    } finally {
      output.dispose();
      source.dispose();
    }
  },
);

test(
  "workflow-free packet run entrypoint selects the embedded catalog",
  { timeout: 240000 },
  async () => {
    const source = workflowFreeFixture();
    const output = createSandbox();
    try {
      const out = path.join(output.root, "packet");
      const io = fakeIo({ cwd: source.root, env: {} });
      assert.equal(
        await run(
          [
            "--repo",
            source.root,
            "--scenario",
            "happy",
            "--out",
            out,
            "--configuration",
            "with_skill",
            "--skill",
            "explain",
          ],
          io,
        ),
        0,
        io.stderrText,
      );
      assert.equal(io.stderrText, "");
      assert.equal(
        io.stdoutText,
        workflowFreeFiles.join("\n") + `\npacket: ${out} (6 files)\n`,
      );
      assertWorkflowFreePacket(out);
    } finally {
      output.dispose();
      source.dispose();
    }
  },
);

test(
  "workflow-free public builder repeats a canonical seven-field identity",
  { timeout: 360000 },
  async () => {
    const source = workflowFreeFixture();
    const output = createSandbox();
    try {
      const options = {
        repoRoot: source.root,
        snapshotRoot: "",
        skill: "explain",
        scenario: "happy",
        configuration: "with_skill",
        depth: 2,
        artifactPrompt,
      };
      const firstOut = path.join(output.root, "first");
      const first = await buildConfiguration({
        ...options,
        outputDir: firstOut,
      });
      const secondOut = path.join(output.root, "second");
      const second = await buildConfiguration({
        ...options,
        outputDir: secondOut,
      });
      assertWorkflowFreePacket(firstOut);
      assertWorkflowFreePacket(secondOut);
      assert.deepEqual(first.files, workflowFreeFiles);
      assert.deepEqual(second.files, workflowFreeFiles);
      assert.deepEqual(first.inputs, [
        { path: "_eval/bank.md", role: "bank" },
        { path: "_eval/context.json", role: "fixture" },
        { path: "_eval/rubric.md", role: "rubric" },
        { path: "_eval/runner.md", role: "harness" },
        { path: "skills/explain/SKILL.md", role: "skill" },
      ]);
      assert.deepEqual(first.identity, second.identity);
      assert.deepEqual(Object.keys(first.identity).sort(), [
        "bank",
        "fixture",
        "harness",
        "rubric",
        "scenario",
        "shared",
        "skill",
      ]);
      for (const value of Object.values(first.identity))
        assert.match(value, /^sha256:[0-9a-f]{64}$/);
      assert.deepEqual(
        {
          skill: first.identity.skill,
          shared: first.identity.shared,
          bank: first.identity.bank,
          rubric: first.identity.rubric,
          scenario: first.identity.scenario,
        },
        {
          skill:
            "sha256:c314af987da936552dae635264834f82bec3fb2d02b928a4f40c8637587383a4",
          shared:
            "sha256:1fc716000fa491c9810849f787db54e6677c56d897050341f12382483128754b",
          bank: "sha256:3721b93f9c5cd449716ff69a62ef50d2e5ad5f62ddf3827b9ed4c9e96cf104ed",
          rubric:
            "sha256:0c310e2f63d53742c5ae336e42fe13f42e57326dba2acb7030c92dc7fb7ecc36",
          scenario:
            "sha256:c546d859a66b19c3e11fbbb316be53fd1b9a565dd7862efabe3c01262cab746d",
        },
      );
    } finally {
      output.dispose();
      source.dispose();
    }
  },
);

test(
  "workflow-free actual packet CLI refuses a missing runner exactly",
  { timeout: 60000 },
  async () => {
    const source = workflowFreeFixture();
    const output = createSandbox();
    try {
      source.remove(workflowFreeRunner);
      const result = await child([
        "packet",
        "--repo",
        source.root,
        "--scenario",
        "happy",
        "--out",
        path.join(output.root, "packet"),
        "--configuration",
        "with_skill",
        "--skill",
        "explain",
      ]);
      assert.equal(result.signal, null);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout.toString(), "");
      assert.equal(
        result.stderr.toString(),
        `evals packet: ${workflowFreeRunner}: file does not exist\n`,
      );
    } finally {
      output.dispose();
      source.dispose();
    }
  },
);
