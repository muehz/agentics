import assert from "node:assert/strict";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { retainedRunReader } from "../cli/retained-reader.ts";
import { fakeIo } from "../cli/testing/fake-io.ts";
import { runReport } from "../cli/verbs/report.ts";
import { prepareWorkspace } from "../cli/workspace-preparation.ts";
import { cycleRecordText } from "../compare/results-fixtures/runs.ts";
import { minimal, put } from "../packet/testing/configuration.ts";
import { testScorecard, writeScorecardFile } from "../results/testing.ts";
import { loadAggregateRunForReport } from "../runs/configuration-reader.ts";
import { committedTree, served } from "../runs/testing.ts";
import { WorkspaceSmokeFile } from "../runs/workspace-smoke.ts";
import { prepare, type RunLoader } from "./prepare.ts";

async function partialRun(t: TestContext) {
  const { repo } = minimal(t);
  put(
    repo,
    ".github/evals/workspace/docs.md",
    "## smoke\n### case\nWorkspace:\n- **fixture:** `empty`\n",
  );
  const io = fakeIo({ cwd: repo, env: {} });
  const ready = await prepareWorkspace(
    [
      "--skill",
      "docs",
      "--scenario",
      "smoke",
      "--out",
      "run",
      "--codex",
      "codex-model",
      "--claude",
      "claude-model",
    ],
    io,
    { platform: "linux", resolve: (name) => "fake-" + name },
  );
  assert.ok(typeof ready !== "number", io.stderrText);
  await writeScorecardFile(
    join(ready.laneDir, "codex.scorecard.json"),
    testScorecard({
      asset: "skills/docs/SKILL.md",
      scenario: "smoke",
      configuration: "with_skill",
    }),
  );
  return ready;
}

async function inspect(
  results: string,
  scenarios: string[] | null = null,
  providers: string[] | null = null,
) {
  const selections: unknown[] = [];
  const recording: RunLoader = (...args) => {
    selections.push(args.slice(2, 6));
    return loadAggregateRunForReport(...args);
  };
  const data = await prepare(
    retainedRunReader,
    results,
    scenarios,
    providers,
    scenarios !== null,
    providers !== null,
    undefined,
    recording,
  );
  return { selections, data };
}

test("workspace smoke coverage retains a missing subject and the exact captured source", async (t) => {
  const { outputRoot, smoke } = await partialRun(t);
  const { selections, data } = await inspect(outputRoot);
  assert.deepEqual(selections, [[["smoke"], ["claude", "codex"], true, true]]);
  assert.deepEqual(data.WorkspaceSmoke, smoke);
  assert.match(data.Coverage, /workspace smoke/i);
  assert.ok(data.Coverage.includes(".github/evals/workspace/docs.md"));
  assert.ok(data.Coverage.includes(smoke.bank_sha256));
  assert.equal(data.Complete, false);
  assert.deepEqual(
    data.Configurations?.[0]?.Observations?.map((o) => [
      o.Provider,
      o.Card?.provider,
    ]),
    [
      ["claude", undefined],
      ["codex", "codex"],
    ],
  );
});

test("explicit filters narrow smoke coverage even when both flags are set", async (t) => {
  const { outputRoot, smoke } = await partialRun(t);
  for (const scenarios of [["smoke"], null]) {
    const { data, selections } = await inspect(outputRoot, scenarios, [
      "claude",
    ]);
    assert.deepEqual(selections, [[["smoke"], ["claude"], true, true]]);
    assert.deepEqual(data.WorkspaceSmoke, smoke);
    assert.equal(data.Complete, false);
  }
});

test("standalone smoke evidence never uses historical coverage or bank materials", async (t) => {
  const { outputRoot, packetDir } = await partialRun(t);
  const path = join(packetDir, "prompt.md");
  const prompt = await readFile(path, "utf8");
  const decoy = ".github/evals/skills/docs.md";
  put(packetDir, decoy, "historical bank");
  await writeFile(path, prompt.replace("_eval/bank.md", decoy));
  const { data } = await inspect(outputRoot, ["smoke"], ["codex"]);
  const config = data.Configurations?.[0];
  assert.equal(config?.SubScenarioCoverage, null);
  assert.ok(
    config?.Observations?.[0]?.Materials?.every((m) => !m.Path.endsWith(decoy)),
  );
  assert.equal(data.Complete, false);
});

test("with both flags explicit the loader still handles a malformed current-only cycle", async (t) => {
  const { outputRoot } = await partialRun(t);
  await writeFile(join(outputRoot, "cycle.json"), "{");
  const { data, selections } = await inspect(outputRoot, ["other"], ["codex"]);
  assert.deepEqual(selections, [[["other"], ["codex"], true, true]]);
  assert.equal(data.WorkspaceSmoke, undefined);
  assert.equal(data.Complete, false);
  assert.match(data.Diagnostics?.join("\n") ?? "", /cycle record/);
});

test("an absent smoke marker preserves historical discovery", async (t) => {
  const { outputRoot } = await partialRun(t);
  await unlink(join(outputRoot, WorkspaceSmokeFile));
  const { selections, data } = await inspect(outputRoot);
  assert.deepEqual(selections, [[["smoke"], ["codex"], false, false]]);
  assert.match(data.Coverage, /inferred observed coverage/);
  assert.equal(data.WorkspaceSmoke, undefined);
  assert.equal(data.Complete, false);
});

test("a current-only cycle takes precedence over an invalid smoke marker", async (t) => {
  const { outputRoot } = await partialRun(t);
  await writeFile(join(outputRoot, WorkspaceSmokeFile), "{}");
  await writeFile(
    join(outputRoot, "cycle.json"),
    cycleRecordText({
      scenarios: ["happy"],
      providers: [{ name: "codex", requestedModel: "codex-model" }],
    }),
  );
  for (const explicit of [false, true]) {
    const { selections, data } = await inspect(
      outputRoot,
      explicit ? ["happy"] : null,
      explicit ? ["codex"] : null,
    );
    assert.deepEqual(selections, [[["happy"], ["codex"], true, true]]);
    assert.equal(data.Coverage, "selected matrix");
    assert.equal(data.WorkspaceSmoke, undefined);
  }
});

test("a paired manifest takes precedence over an invalid smoke marker", async () => {
  const tree = committedTree("pinned-manifest");
  tree[WorkspaceSmokeFile] = Buffer.from("{}");
  const data = await prepare(
    retainedRunReader,
    "paired",
    null,
    null,
    false,
    false,
    served(tree),
  );
  assert.equal(data.Coverage, "manifest-selected matrix");
  assert.equal(data.Complete, true);
  assert.equal(data.WorkspaceSmoke, undefined);
});

test("invalid or unreadable smoke evidence exits 1 with diagnostics even for explicit selectors", async (t) => {
  const { outputRoot, smoke } = await partialRun(t);
  const file = join(outputRoot, WorkspaceSmokeFile);
  async function expectIncomplete(diagnostic: RegExp) {
    const io = fakeIo({ cwd: outputRoot, env: {} });
    assert.equal(
      await runReport(
        [
          "--results",
          outputRoot,
          "--scenarios",
          "smoke",
          "--providers",
          "codex",
        ],
        io,
      ),
      1,
    );
    assert.match(io.stdoutText, /workspace-smoke\.json/);
    assert.match(io.stdoutText, diagnostic);
    const { data, selections } = await inspect(outputRoot);
    assert.deepEqual(selections, []);
    assert.equal(data.Complete, false);
    assert.match(data.Diagnostics?.join("\n") ?? "", diagnostic);
  }
  await writeFile(file, JSON.stringify({ ...smoke, version: 2 }));
  await expectIncomplete(/invalid version or kind/);
  await unlink(file);
  await mkdir(file);
  await expectIncomplete(/not a regular file/);
});

test("unknown smoke selectors exit 2 before card loading or rendering", async (t) => {
  const { outputRoot } = await partialRun(t);
  for (const [key, provider, unknown] of [
    ["smoke,other", "codex", "other"],
    ["smoke", "codex,agy", "agy"],
  ] as const) {
    const io = fakeIo({ cwd: outputRoot, env: {} });
    const result = await runReport(
      ["--results", outputRoot, "--scenarios", key, "--providers", provider],
      io,
      { render: () => Buffer.from("unexpected render") },
    );
    assert.equal(result, 2);
    assert.equal(io.stdoutText, "");
    assert.match(io.stderrText, /unknown aggregate selection/);
    assert.ok(io.stderrText.includes(unknown));
    const { selections } = await inspect(
      outputRoot,
      key.split(","),
      provider.split(","),
    );
    assert.deepEqual(selections, []);
  }
});
