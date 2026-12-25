import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Sandbox } from "../../compare/fixture.ts";
import type { ScenarioService } from "../../compare/scenario.ts";
import { cardCount } from "../../cycle/inventory.ts";
import type { Scorecard } from "../../results/scorecard.ts";
import { testScorecard, writeScorecardFile } from "../../results/testing.ts";
import { assetKind } from "../../run/run.ts";
import { complete, loadEvalRun } from "../../runs/evalrun.ts";
import { retainedRunReader } from "../retained-reader.ts";
import type { FakeIo } from "../testing/fake-io.ts";
import { run } from "./cycle.ts";
import {
  assertStageStreams,
  attemptCalls,
  bankChunks,
  cycleInMode,
  fixtureBox,
  forgeBudgetMs,
  io,
  type Recorded,
  sandboxes,
  shimCalls,
  slow,
  tempDir,
  temps,
  withShims,
} from "./testing/cycle.ts";

after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

// One lookup-only service serves every case that stops before a launch.
let lookupBox: Sandbox;
let lookupRecords: Promise<Recorded>;
let releaseLookup: () => void;
before(async () => {
  lookupBox = fixtureBox();
  let started!: (service: ScenarioService) => void;
  const ready = new Promise<ScenarioService>((resolve) => (started = resolve));
  const held = new Promise<void>((resolve) => (releaseLookup = resolve));
  lookupRecords = withShims(
    // It stays installed while this file's cases run, so its observation
    // window spans every test in this file.
    { lanes: ["claude", "copilot"], scenarioTimeoutMs: 6 * forgeBudgetMs },
    lookupBox,
    async (service) => {
      started(service);
      await held;
    },
  );
  // A refused setup (a real provider CLI beside node or git) rejects
  // lookupRecords before the callback runs, so awaiting ready alone would hang.
  await Promise.race([
    ready,
    lookupRecords.then(() => {
      throw new Error("the lookup shims ended before they started");
    }),
  ]);
});
after(async () => {
  releaseLookup();
  assert.deepEqual(
    shimCalls(await lookupRecords),
    [],
    "a case that stops before the launch called a provider",
  );
});

test("an invalid grader card is a scorecard failure", slow, async () => {
  const { code, got, records, root } = await cycleInMode("bad-card");
  assert.equal(code, 1, got.stdoutText + got.stderrText);
  assert.equal(
    attemptCalls(records, true, {
      expectedChunks: bankChunks(root),
      allowAbortedChunks: true,
    }).length,
    4,
  );
  assert.ok(
    got.stdoutText.includes("\n  happy: failed: scorecard: grader:"),
    got.stdoutText,
  );
});

// oracle: TestForgeHappyArtifactCycleRealCheckout
test(
  "a forge cycle captures both declared happy artifacts for claude and codex and reloads complete",
  { ...slow, timeout: forgeBudgetMs + 300_000 },
  async () => {
    // The fixture copies this checkout's forge skill, bank and fixture tree.
    const box = fixtureBox();
    const out = join(tempDir(), "out");
    let code = -1;
    let got!: FakeIo;
    const records = await withShims(
      {
        lanes: ["claude", "codex"],
        mode: "artifact",
        scenarioTimeoutMs: forgeBudgetMs,
      },
      box,
      async (s) => {
        got = io(box.root, s.env!);
        code = await run(
          [
            "--skill",
            "forge",
            "--claude",
            "claude-haiku-5-5",
            "--codex",
            "gpt-5.6-luna",
            "--repo",
            box.root,
            "--out",
            out,
          ],
          got,
        );
      },
    );
    const report = got.stdoutText + got.stderrText;
    assert.equal(code, 0, report);
    assert.match(got.stdoutText, /^claude\/claude-haiku-5-5: passing$/m);
    assert.match(got.stdoutText, /^codex\/gpt-5\.6-luna: passing$/m);
    const attempts = attemptCalls(records, true, {
      expectedChunks: bankChunks(box.root),
    });
    assert.equal(attempts.length, 8);
    const happy = attempts.filter(
      ({ subject }) => subject.scenario === "happy",
    );
    assert.deepEqual(happy.map(({ subject }) => subject.lane).sort(), [
      "claude",
      "codex",
    ]);
    for (const { subject, grader } of happy) {
      const provider = subject.lane;
      assert.ok(grader);
      assertStageStreams(join(out, "happy"), provider);
      const card = JSON.parse(
        readFileSync(join(out, "happy", `${provider}.scorecard.json`), "utf8"),
      ) as {
        grading: { method: string };
        assertions: { id: string; passed: boolean }[];
        artifacts?: {
          file: string;
          source: string;
          sha256: string;
          assertion_id: string;
          matches: boolean;
        }[];
      };
      assert.equal(card.grading.method, "separate-provider-v1");
      assert.equal(card.artifacts?.length, 2, `${provider}: ${report}`);
      assert.equal(
        card.assertions.find(({ id }) => id === "F6-H03")?.passed,
        true,
        provider,
      );
      const artifactSources = new Set(
        card.artifacts!.map(({ source }) => source),
      );
      assert.deepEqual(
        grader.cwdFiles.map(({ path }) => path),
        [
          "_eval/artifacts.json",
          ...card.artifacts!.map(({ file }) => `_eval/artifacts/${file}`),
          "_eval/bank.md",
          "_eval/identity.json",
          "_eval/reader-receipts.json",
          "_eval/rubric.md",
          "_eval/subject-response.txt",
          "_eval/subject-turns.json",
          ...subject.cwdFiles
            .filter(
              ({ path }) =>
                path.startsWith("skills/") && !artifactSources.has(path),
            )
            .map(({ path }) => path),
        ],
      );
      if (provider === "claude") {
        assert.ok(subject.argv.includes("Write(./outputs/**)"));
        assert.ok(!grader.argv.includes("Write(./outputs/**)"));
        const mcpIdx = grader.argv.indexOf("--mcp-config");
        assert.ok(mcpIdx >= 0, "claude grader should wire --mcp-config");
        assert.ok(
          grader.argv[mcpIdx + 1]?.endsWith("claude.grader.mcp.json"),
          grader.argv[mcpIdx + 1] ?? "",
        );
      } else {
        assert.ok(subject.argv.includes("workspace-write"));
        assert.ok(!grader.argv.includes("workspace-write"));
        assert.ok(
          grader.argv.some(
            (arg) =>
              arg.includes("mcp_servers.packet") &&
              arg.includes("codex.grader.reader.jsonl"),
          ),
          "codex grader should wire mcp_servers.packet with its own reader log",
        );
        const disableIdx = grader.argv.indexOf("--disable");
        assert.ok(
          disableIdx >= 0 && grader.argv[disableIdx + 1] === "shell_tool",
          "codex grader should disable shell_tool",
        );
      }
      for (const artifact of card.artifacts!) {
        assert.equal(artifact.assertion_id, "F6-H03", provider);
        assert.equal(artifact.matches, true, provider);
        const source = subject.cwdFiles.find(
          ({ path }) => path === artifact.source,
        );
        assert.ok(source, artifact.source);
        assert.equal(artifact.sha256, source.sha256);
        assert.deepEqual(
          grader.cwdFiles.find(
            ({ path }) => path === `_eval/artifacts/${artifact.file}`,
          ),
          {
            path: `_eval/artifacts/${artifact.file}`,
            sha256: artifact.sha256,
          },
        );
      }
    }
    const loaded = await loadEvalRun(retainedRunReader, out);
    assert.ok(
      complete(loaded),
      `${loaded.Classification.Status}: ${loaded.Current.flatMap((lane) => lane.Diagnostics ?? []).join("\n")}`,
    );
  },
);

test(
  "a grader's claim for a missing forge artifact is refused",
  { ...slow, timeout: forgeBudgetMs + 300_000 },
  async () => {
    const { code, got, records, out, root } = await cycleInMode(
      "ok",
      "forge",
      forgeBudgetMs,
    );
    assert.equal(code, 1, got.stdoutText + got.stderrText);
    const attempts = attemptCalls(records, true, {
      expectedChunks: bankChunks(root),
    });
    assert.equal(attempts.length, 4);
    const happy = attempts.find(({ subject }) => subject.scenario === "happy");
    assert.ok(happy?.grader);
    assert.ok(
      happy.grader.cwdFiles.some(({ path }) => path === "_eval/artifacts.json"),
    );
    assert.ok(
      !happy.grader.cwdFiles.some(({ path }) =>
        path.startsWith("_eval/artifacts/"),
      ),
    );
    assert.match(
      got.stdoutText,
      /\n  happy: failed: grader: grader: artifact assertion F6-H03 passed but .* is missing/,
    );
    assert.match(got.stdoutText, /^cards: 3\/4 present$/m);
    assert.equal(
      existsSync(join(out, "happy", "claude.scorecard.json")),
      false,
    );
  },
);

// oracle: TestCycleCardCountRequiresExactProviderScenarioAndAsset
test("negative: a card counts only when its provider, scenario and asset match its place", async () => {
  const results = tempDir();
  const expected = "skills/fixture/SKILL.md";
  const place = async (
    scenario: string,
    provider: string,
    card: Partial<Scorecard>,
  ) => {
    mkdirSync(join(results, scenario), { recursive: true });
    await writeScorecardFile(
      join(results, scenario, `${provider}.scorecard.json`),
      testScorecard({ asset: expected, scenario, ...card }),
    );
  };
  await place("happy", "claude", { provider: "claude", requestedModel: "c" });
  await place("edge", "codex", { provider: "claude", requestedModel: "d" });
  await place("routing_boundary", "claude", {
    provider: "claude",
    scenario: "other",
    requestedModel: "c",
  });
  await place("adversarial", "codex", {
    provider: "codex",
    asset: "skills/other/SKILL.md",
    requestedModel: "d",
  });
  assert.equal(
    await cardCount(results, expected, ["claude", "codex"], assetKind),
    1,
  );
});
