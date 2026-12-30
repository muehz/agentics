import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { gradedCompanion } from "../bank/obligations.ts";
import { fixtureCriteria } from "../compare/provider/responders.ts";
import { buildConfiguration } from "../packet/configuration.ts";
import { minimal, put } from "../packet/testing/configuration.ts";
import { readWorkspaceBank } from "../packet/workspace-bank.ts";
import { windowsCodexWorkspaceOptInEnv } from "../provider/argv.ts";
import {
  decodeWorkspaceSmoke,
  encodeWorkspaceSmoke,
  workspaceSha256,
} from "../runs/workspace-smoke.ts";
import { openRoot } from "../storage/root.ts";
import { plainStaging } from "../testing/plain-stage.ts";
import { loadWorkspaceFixture } from "../workspace/stage.ts";
import {
  failing,
  fake,
  lane,
  live,
  passedClaim,
  realPublisher,
} from "./run-harness.ts";
import { within } from "./run.ts";

const declaration = "Workspace:\n- **fixture:** `empty`";
const bank = [
  "## smoke",
  "```text",
  "Describe the repository.",
  "```",
  "Assertions:",
  "- **CHECK-1:** First requirement",
  declaration,
  "## other",
  declaration,
].join("\n");

const decided = [
  "- **decide:** `CHECK-1` command `@subject edit plan.md`",
  "- **decide:** `CHECK-1` file-exists `plan.md`",
];

/** The same single case with these workspace entries. */
const withEntries = (...entries: string[]) =>
  bank.replace(declaration, [declaration, ...entries].join("\n"));

async function prepare(t: TestContext, text = bank) {
  const { repo, options, scratch } = minimal(t);
  const skill = options.skill;
  const scenario = "smoke";
  put(repo, ".github/evals/workspace/docs.md", text);
  const root = await openRoot(repo);
  const workspaceBank = await readWorkspaceBank(root, skill, scenario).finally(
    () => root.close(),
  );
  const packet = await buildConfiguration({
    ...options,
    workspaceBank,
    scenario,
  });
  assert.ok(packet.smokeHashes);
  const workspaceSmoke = decodeWorkspaceSmoke(
    encodeWorkspaceSmoke({
      skill,
      scenario,
      providers: ["codex"],
      ...packet.smokeHashes,
    }),
  );
  const { selection } = lane(t, "codex", {
    workspaceSmoke,
    workspace: await loadWorkspaceFixture(workspaceBank.declaration, scratch),
    hostRepoRoot: repo,
    configuration: "with_skill",
    env: { ...process.env, [windowsCodexWorkspaceOptInEnv]: "1" },
    publishGradedCard: realPublisher,
  });
  const dir = options.outputDir;
  const prompt = readFileSync(join(dir, "prompt.md"));
  return { selection, workspaceSmoke, dir, prompt };
}

test("a workspace declaration alone cannot replace development subject input", async (t) => {
  const { selection, dir, prompt } = await prepare(t);
  delete selection.workspaceSmoke;
  const provider = failing();
  const result = await within(live(), selection, dir, prompt, 0n, {
    transport: provider.transport,
    staging: plainStaging,
  });
  assert.match(
    result.err?.message ?? "",
    /subject input has no scenario smoke/,
  );
  assert.deepEqual(provider.requests, []);
  assert.equal(existsSync(selection.scorecard!), false);
});

test("matching smoke inputs give the subject a blind turn and the grader the full assertions", async (t) => {
  const { selection, dir, prompt } = await prepare(t);
  const views: string[] = [];
  const provider = fake((request, index) => {
    views.push(
      readFileSync(
        index === 0
          ? request.promptFile
          : join(request.packetDir, "_eval/bank.md"),
        "utf8",
      ),
    );
    if (index === 0) {
      assert.equal(request.workspaceExecution, true);
      assert.equal(existsSync(join(request.packetDir, "_eval")), false);
      return { text: "The repository is empty." };
    }
    return {
      text: passedClaim("codex", {
        asset: "skills/docs/SKILL.md",
        scenario: "smoke",
        criterion_evidence: fixtureCriteria(request.packetDir),
      }),
    };
  });
  const result = await within(live(), selection, dir, prompt, 0n, {
    staging: plainStaging,
    async transport(request) {
      const response = await provider.transport(request);
      await request.postExecution?.(request.packetDir);
      return response;
    },
  });
  assert.ifError(result.err);
  assert.equal(views.length, 2);
  assert.match(views[0]!, /Describe the repository\./);
  assert.doesNotMatch(
    views[0]!,
    /Assertions:|CHECK-1|First requirement|Workspace:|## other/,
  );
  assert.match(views[1]!, /Assertions:\n- \*\*CHECK-1:\*\* First requirement/);
  assert.equal(existsSync(selection.scorecard!), true);
  const card = JSON.parse(readFileSync(selection.scorecard!, "utf8"));
  assert.deepEqual(card.rubric_check.gaps, []);
  assert.equal(card.delivery_version, undefined);
});

for (const [name, file, from, to, matchHash] of [
  ["changed bank bytes", "_eval/bank.md", "First", "Second", false],
  [
    "changed prompt bytes",
    "prompt.md",
    "Workspace smoke",
    "Different label",
    false,
  ],
  [
    "missing declaration despite loaded fixture",
    "_eval/bank.md",
    declaration,
    "",
    true,
  ],
  [
    "wrong asset",
    "prompt.md",
    "skills/docs/SKILL.md",
    "skills/git/SKILL.md",
    true,
  ],
  [
    "wrong heading",
    "prompt.md",
    "Scenario heading: smoke",
    "Scenario heading: other",
    true,
  ],
  [
    "wrong configuration",
    "prompt.md",
    "Configuration: with_skill",
    "Configuration: old_skill",
    true,
  ],
] as const) {
  test(`workspace smoke rejects ${name} before transport and releases the packet stage`, async (t) => {
    const { selection, workspaceSmoke, dir, prompt } = await prepare(t);
    const original = file === "prompt.md" ? prompt.toString() : bank;
    const changed = Buffer.from(original.replaceAll(from, to));
    assert.notEqual(changed.toString(), original);
    // Exercise the semantic checks independently of the byte checks.
    if (matchHash) {
      workspaceSmoke[file === "prompt.md" ? "prompt_sha256" : "bank_sha256"] =
        workspaceSha256(changed);
    }
    const stages: string[] = [];
    const provider = failing();
    const result = await within(live(), selection, dir, prompt, 0n, {
      transport: provider.transport,
      staging: {
        ...plainStaging,
        fileOverrides: new Map([[file, changed]]),
        async openParent(path) {
          const parent = await plainStaging.openParent!(path);
          return {
            ...parent,
            async createDirectoryExclusive(name) {
              const stage = await parent.createDirectoryExclusive(name);
              stages.push(join(path, name));
              return stage;
            },
          };
        },
      },
    });
    assert.equal(provider.requests.length, 0, result.err?.message);
    assert.match(
      result.err?.message ?? "",
      /subject preparation.*workspace smoke/i,
    );
    assert.equal(existsSync(selection.scorecard!), false);
    assert.equal(stages.length, 1);
    for (const stage of stages) assert.equal(existsSync(stage), false, stage);
  });
}

for (const [name, text, graded] of [
  ["a decided subject action", withEntries(...decided), true],
  ["a decided file alone", withEntries(decided[1]!), false],
  [
    "a check alone",
    withEntries("- **check:** `CHECK-1` file-exists `plan.md`"),
    false,
  ],
  [
    "one of two decided assertions without a subject action",
    withEntries(
      ...decided,
      "- **decide:** `CHECK-2` file-exists `plan.md`",
    ).replace(
      "First requirement",
      "First requirement\n- **CHECK-2:** Second requirement",
    ),
    false,
  ],
  [
    "two cases",
    withEntries(...decided).replace(
      "```text",
      "### One\n```text\nDescribe it.\n```\n### Two\n```text",
    ),
    false,
  ],
] as const)
  test(`${graded ? "a graded companion" : "negative: a smoke run"} follows from ${name}`, async (t) => {
    const { selection, dir, prompt } = await prepare(t, text);
    const provider = fake((request) => {
      if (!request.workingDirectory)
        return {
          text: passedClaim("codex", {
            asset: "skills/docs/SKILL.md",
            scenario: "smoke",
            criterion_evidence: fixtureCriteria(request.packetDir),
            assertions: [...text.matchAll(/\*\*(CHECK-\d):\*\* (.*)/g)].map(
              (match) => ({
                id: match[1],
                text: match[2],
                passed: true,
                evidence: "quote",
              }),
            ),
          }),
        };
      put(request.workingDirectory, "plan.md", "Plan\n");
      return { text: "I wrote plan.md." };
    });
    const result = await within(live(), selection, dir, prompt, 0n, {
      platform: "linux",
      staging: plainStaging,
      async transport(request) {
        const response = await provider.transport(request);
        await request.postExecution?.(request.packetDir);
        return response;
      },
    });
    assert.ifError(result.err);
    const directory = dirname(selection.scorecard!);
    const read = (file: string) =>
      JSON.parse(readFileSync(join(directory, file), "utf8"));
    const delivery = read(`codex.${result.attempt}.delivery.json`);
    const { observation } = read("codex.workspace.json");
    assert.equal(delivery.run, result.run);
    assert.equal(observation.attempt, result.attempt);
    assert.equal(observation.kind, graded ? "graded" : "smoke");
    assert.equal(delivery.kind, graded ? "subject" : "workspace-smoke");
    assert.equal(delivery.workspaceDigest !== undefined, graded);
    const card = read("codex.scorecard.json");
    assert.equal(card.delivery_version, graded ? 1 : undefined);
    assert.deepEqual(card.rubric_check.gaps, []);
  });

test("negative: a heading that needs the offline hook simulator is never graded", () => {
  const classify = (...entries: string[]) =>
    gradedCompanion(
      Buffer.from(withEntries(...entries, ...decided)),
      "smoke",
      "docs",
    );
  assert.equal(classify(), true);
  assert.equal(classify("- **hooks:** `agentics-pre-tool`"), false);
});

test("negative: a graded companion is refused where its materials cannot be isolated", async (t) => {
  const { selection, dir, prompt } = await prepare(t, withEntries(...decided));
  const provider = failing();
  const result = await within(live(), selection, dir, prompt, 0n, {
    platform: "win32",
    transport: provider.transport,
    staging: plainStaging,
  });
  assert.match(
    result.err?.message ?? "",
    /cannot isolate workspace grading materials on this host/,
  );
  assert.deepEqual(provider.requests, []);
  assert.match(result.run!, /^run-/);
  assert.match(result.attempt!, /^attempt-/);
  assert.equal(existsSync(selection.scorecard!), false);
});
