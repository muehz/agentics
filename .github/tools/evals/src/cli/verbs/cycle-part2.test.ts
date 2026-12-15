import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { after, before, test } from "node:test";
import {
  createSandbox,
  tinyCheckout,
  type Sandbox,
} from "../../compare/fixture.ts";
import type { ScenarioService } from "../../compare/scenario.ts";
import type { Config } from "../../cycle/config.ts";
import type { PreflightPlan } from "../../cycle/preflight.ts";
import { AssetKind } from "../../results/kind.ts";
import { parseScorecardForAsset } from "../../results/provider-output.ts";
import { marshalNormalizedScorecard } from "../../results/scorecard.ts";
import { testScorecard } from "../../results/testing.ts";
import { cycleArtifactEvidenceName } from "../../runs/artifacts.ts";
import { decodeCycleRecord } from "../../runs/schema.ts";
import { fakeIo, type FakeIo } from "../testing/fake-io.ts";
import { runCycleVerb, type CycleVerbDependencies } from "./cycle.ts";
import {
  attemptCalls,
  cycleInMode,
  fixtureBox,
  forgeBudgetMs,
  type Recorded,
  repoRoot,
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
let lookupService: ScenarioService;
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
  lookupService = await Promise.race([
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

for (const mode of ["garbage", "truncated"])
  test(`${mode} subject output is a transport failure`, slow, async () => {
    const { code, got, records } = await cycleInMode(mode);
    assert.equal(code, 1, got.stdoutText + got.stderrText);
    assert.equal(attemptCalls(records, false).length, 4);
    assert.match(
      got.stdoutText,
      /\n  happy: failed: transport: subject evidence:/,
    );
  });

// ---- cycles over a small committed checkout, without a provider ----

const alphaAsset = "skills/alpha/SKILL.md";

function alphaCheckout(): Sandbox {
  const box = createSandbox();
  sandboxes.push(box);
  tinyCheckout(box, { repoRoot });
  box.initGit();
  box.commitAll("fixture", "2026-01-01T00:00:00Z");
  return box;
}

const head = (root: string) =>
  execFileSync("git", ["-C", root, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();

const plan = (config: Config): PreflightPlan => ({
  config,
  runners: config.providers.map((p) => ({
    name: p.name,
    model: p.model,
    executable: `/bin/${p.name}`,
  })) as PreflightPlan["runners"],
});

type Cycle = NonNullable<CycleVerbDependencies["cycle"]>;
type Legacy = NonNullable<NonNullable<Cycle["packetBuilders"]>["legacy"]>;
type Launch = NonNullable<Cycle["launch"]>;

/**
 * A legacy packet holding the target, the bank and a prompt, which is all the
 * packet agreement check compares. `building` runs before each packet.
 */
const copyInputs =
  (building: () => void = () => {}): Legacy =>
  async (repo, skill, scenario, out) => {
    building();
    for (const rel of [
      `skills/${skill}/SKILL.md`,
      `.github/evals/skills/${skill}.md`,
    ]) {
      mkdirSync(dirname(join(out, rel)), { recursive: true });
      writeFileSync(join(out, rel), readFileSync(join(repo, rel)));
    }
    writeFileSync(join(out, "prompt.md"), `prompt ${skill} ${scenario}`);
    return [];
  };

/** A launch that runs no provider; `write` fills each lane's results directory. */
const standIn =
  (
    write: (dir: string, scenario: string, name: string, model: string) => void,
  ): Launch =>
  async (_signal, selections, packet) => {
    for (const selection of selections) {
      closeSync(selection.stdout!.fd);
      closeSync(selection.stderr!.fd);
      // The reader files openOutputs reserved; no reader runs here.
      closeSync(selection.readerLog!.fd);
      closeSync(selection.mcpConfig!.fd);
      write(
        dirname(selection.scorecard!),
        basename(packet),
        selection.name,
        selection.model,
      );
    }
    return selections.map((s) => ({
      name: s.name,
      err: null,
      warnings: null,
      durationMs: 0,
    })) as unknown as Awaited<ReturnType<Launch>>;
  };

async function cycleOver(
  box: Sandbox,
  cycle: Pick<Cycle, "packetBuilders" | "launch">,
): Promise<{ code: number; got: FakeIo; out: string }> {
  const out = join(tempDir(), "out");
  const got = fakeIo({ cwd: box.root, env: {} });
  const code = await runCycleVerb(
    ["--skill", "alpha", "--claude", "m1", "--repo", box.root, "--out", out],
    got,
    { cycle: { preflight: plan, ...cycle } },
  );
  return { code, got, out };
}

// oracle: TestCycleRecordWorktreeProvenanceAfterBuild
test("negative: a commit made while packets are built is the recorded worktree commit", async () => {
  const box = alphaCheckout();
  const before = head(box.root);
  let committed = false;
  const { got, out } = await cycleOver(box, {
    packetBuilders: {
      legacy: copyInputs(() => {
        if (committed) return;
        committed = true;
        box.write(alphaAsset, "# alpha, committed mid-cycle\n");
        box.commitAll("mid-cycle", "2026-01-02T00:00:00Z");
      }),
    },
    launch: standIn(() => {}),
  });
  const after = head(box.root);
  assert.ok(committed);
  assert.notEqual(after, before);
  const record = decodeCycleRecord(readFileSync(join(out, "cycle.json")));
  assert.deepEqual(
    record.source,
    { kind: "worktree", commit: after, dirty: false },
    got.stderrText,
  );
});

const sha = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest("hex");

/**
 * Writes a valid card for every scenario. The happy card also claims one
 * captured artifact with its retained inputs and proof, as a launch with an
 * artifact lane leaves them; `tamper` changes the captured bytes.
 */
const cards = (tamper: boolean) =>
  standIn((dir, scenario, name, model) => {
    const card = testScorecard({
      provider: name,
      requestedModel: model,
      reportedModel: `${model}-reported`,
      asset: alphaAsset,
      scenario,
    });
    if (scenario === "happy") {
      const output = Buffer.from("abc");
      const file = `${name}.artifact-001.bin`;
      const declaration = {
        turn: 1,
        source: "src",
        path: "outputs/a",
        assertion_id: "a",
      };
      card.assertions = [
        { id: "a", text: "exact", passed: true, evidence: '"e"' },
      ];
      card.artifacts = [
        {
          file,
          source: "src",
          path: "outputs/a",
          assertion_id: "a",
          present: true,
          bytes: 3,
          sha256: sha(output),
          matches: true,
        },
      ];
      writeFileSync(join(dir, file), tamper ? Buffer.from("abd") : output);
      writeFileSync(
        join(dir, cycleArtifactEvidenceName(name)),
        JSON.stringify({
          declarations: [declaration],
          inputs: { src: output.toString("base64") },
          proofs: [
            {
              declaration,
              source_sha256: sha(output),
              raw_output_sha256: sha(output),
              file,
              present: true,
              bytes: 3,
              sha256: sha(output),
            },
          ],
        }),
      );
    }
    writeFileSync(
      join(dir, `${name}.scorecard.json`),
      marshalNormalizedScorecard(card),
    );
  });

// oracle: TestLoadEvalRunRevalidatesStoredArtifacts
test("negative: a retained artifact capture that no longer matches its record makes the card missing", async () => {
  const kept = await cycleOver(alphaCheckout(), {
    packetBuilders: { legacy: copyInputs() },
    launch: cards(false),
  });
  assert.match(
    kept.got.stdoutText,
    /^cards: 4\/4 present$/m,
    kept.got.stdoutText + kept.got.stderrText,
  );
  assert.doesNotMatch(kept.got.stdoutText, /artifact/);

  const tampered = await cycleOver(alphaCheckout(), {
    packetBuilders: { legacy: copyInputs() },
    launch: cards(true),
  });
  assert.equal(tampered.code, 1);
  assert.match(tampered.got.stdoutText, /^cards: 3\/4 present$/m);
  assert.ok(
    tampered.got.stdoutText.includes(
      `${join(tampered.out, "happy", "claude.scorecard.json")}: observation artifact digest or size mismatch\n`,
    ),
    tampered.got.stdoutText,
  );
});

// oracle: TestParseScorecardArtifactRecordShape
test("negative: a provider card's artifact record needs every field and no other", () => {
  const card = (record: Record<string, unknown>) =>
    Buffer.from(
      JSON.stringify({
        provider: "copilot",
        model: "GPT-5.6 Luna",
        asset: "skills/review/SKILL.md",
        scenario: "happy",
        artifacts: [record],
        scores: {
          routing_accuracy: 5,
          workflow_completeness: 4,
          reference_utilization: 5,
          output_quality: 5,
          boundary_discipline: 5,
          pressure_resilience: 4,
        },
        evidence: "ran the pinned scenario",
        highest_risk: "risk",
        top_fix: "fix",
        recommendation: "retest-as-is",
      }),
    );
  const parse = (record: Record<string, unknown>) =>
    parseScorecardForAsset(
      "copilot",
      "gpt-5.6-luna",
      () => AssetKind.Skill,
      card(record),
    );
  const complete = () => ({
    file: "a.bin",
    source: "s",
    path: "outputs/o",
    assertion_id: "H-1",
    present: false,
    matches: false,
    bytes: 0,
    sha256: "",
  });
  assert.equal(parse(complete()).artifacts.length, 1);
  for (const field of [
    "present",
    "matches",
    "file",
    "source",
    "path",
    "assertion_id",
    "unknown",
  ]) {
    const record: Record<string, unknown> = complete();
    let want = "artifacts[0] requires";
    if (field === "unknown") {
      record[field] = true;
      want = "invalid artifact records";
    } else delete record[field];
    assert.throws(
      () => parse(record),
      (err: Error) => err.message.includes(want),
      field,
    );
  }
});
