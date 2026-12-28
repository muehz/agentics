import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, join } from "node:path";
import { after, before, test } from "node:test";
import type { Sandbox } from "../../compare/fixture.ts";
import {
  formatSubjectInput,
  subjectInputPath,
} from "../../bank/subject-input.ts";
import { deriveSubjectInput } from "../../bank/subject-migration.ts";
import { ok, separateGradingEnv } from "../../compare/provider/responders.ts";
import type { ScenarioService } from "../../compare/scenario.ts";
import { encodeVendorOutput } from "../../compare/shims/vendor-output.ts";
import type { Config } from "../../cycle/config.ts";
import type { PreflightPlan } from "../../cycle/preflight.ts";
import {
  asset,
  bank,
  checkout,
  claudeReplay,
  committed,
  legacyBuilder,
  pairedBuilder,
  sandboxes as engineSandboxes,
  tempDir as engineTempDir,
  temporary as engineTemps,
  write,
} from "../../cycle/testing/run.ts";
import { marshalNormalizedScorecard } from "../../results/scorecard.ts";
import { testScorecard } from "../../results/testing.ts";
import { RUBRIC_FILE, SKILL_RUNNER_FILE } from "../../packet/index.ts";
import { launchWithPlainStaging as runLanes } from "../../testing/plain-stage.ts";
import { fakeIo } from "../testing/fake-io.ts";
import { runCycleVerb, type CycleVerbDependencies } from "./cycle.ts";
import {
  attemptCalls,
  bankChunks,
  cycleInMode,
  fixtureBox,
  forgeBudgetMs,
  packetFiles,
  readEveryPage,
  type Recorded,
  sandboxes,
  shimCalls,
  slow,
  temps,
  withShims,
} from "./testing/cycle.ts";

after(() => {
  for (const sandbox of [...sandboxes, ...engineSandboxes]) sandbox.dispose();
  for (const dir of [...temps, ...engineTemps])
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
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

test(
  "assertion ids outside the bank are a grader failure",
  { ...slow, timeout: forgeBudgetMs + 300_000 },
  async () => {
    const { code, got, records, root } = await cycleInMode(
      "bad-assertions",
      "forge",
      forgeBudgetMs,
    );
    assert.equal(code, 1, got.stdoutText + got.stderrText);
    // Grader retries assertion-ID mismatches up to 2 times (3 grader attempts
    // total) in each chunk that is graded before a failed sibling cancels it.
    const attempts = attemptCalls(records, true, {
      expectedChunks: bankChunks(root),
      graderAttempts: 3,
      allowAbortedChunks: true,
    });
    assert.equal(attempts.length, 4);
    for (const {
      subject: { scenario },
    } of attempts)
      assert.match(
        got.stdoutText,
        new RegExp(
          `\\n  ${scenario}: failed: grader: grader: (?:chunk-\\d+ \\([^)]+\\): grader: )?scorecard assertion ids`,
        ),
        got.stdoutText,
      );
  },
);

// ---- cycles over the engine's small checkout, without a provider ----

const plan = (config: Config): PreflightPlan => ({
  config,
  runners: config.providers.map((p) => ({
    name: p.name,
    model: p.model,
    executable: `/bin/${p.name}`,
  })) as PreflightPlan["runners"],
});

type Cycle = NonNullable<CycleVerbDependencies["cycle"]>;
type Launch = NonNullable<Cycle["launch"]>;
type Selection = Parameters<Launch>[1][number];

/**
 * A launch that runs no provider. `each` sees every lane with its scenario;
 * a lane it accepts leaves a valid card.
 */
const lanes =
  (each: (selection: Selection, scenario: string) => boolean): Launch =>
  async (_signal, selections, packet) => {
    const scenario = basename(packet);
    for (const selection of selections) {
      closeSync(selection.stdout!.fd);
      closeSync(selection.stderr!.fd);
      // The reader files openOutputs reserved; no reader runs here.
      closeSync(selection.readerLog!.fd);
      closeSync(selection.mcpConfig!.fd);
      if (!each(selection, scenario)) continue;
      writeFileSync(
        selection.scorecard!,
        marshalNormalizedScorecard(
          testScorecard({
            provider: selection.name,
            requestedModel: selection.model,
            reportedModel: `${selection.model}-reported`,
            asset,
            scenario,
          }),
        ),
      );
    }
    return selections.map((s) => ({
      name: s.name,
      err: null,
      warnings: null,
      durationMs: 0,
    })) as unknown as Awaited<ReturnType<Launch>>;
  };

/** Runs the shared lane and records the assertions the grader sees in the frozen bank. */
const inventories =
  (seen: string[]): Launch =>
  (signal, selections, packet, prompt, timeout) =>
    runLanes(signal, selections, packet, prompt, timeout, {
      async transport(req) {
        const answer = ok({
          lane: req.lane,
          argv: [],
          cwd: req.packetDir,
          cwdFiles: packetFiles(req.packetDir).map(({ path }) => path),
          stdin: readFileSync(req.promptFile, "utf8"),
          env: separateGradingEnv,
          pid: process.pid,
          callIndex: 0,
        }).text!;
        if (!req.reader || req.reader.role === "grader") {
          const grade = JSON.parse(answer) as {
            configuration: string;
            scenario: string;
            assertions?: { id: string }[];
          };
          const ids = grade.assertions?.map(({ id }) => id).join(",") ?? "none";
          seen.push(
            `${grade.configuration}/${grade.scenario}/${req.lane}: ${ids}`,
          );
        }
        const delivered = readEveryPage(req);
        if (delivered) writeSync(req.stdout.fd, delivered);
        if (req.lane === "claude" && req.deliveryId !== undefined)
          writeSync(req.stdout.fd, claudeReplay(req));
        writeSync(
          req.stdout.fd,
          encodeVendorOutput(
            req.lane,
            answer,
            req.jsonSchema ? ["--json-schema"] : [],
          ),
        );
        closeSync(req.stdout.fd);
        closeSync(req.stderr.fd);
        return {
          stdoutPath: req.stdout.path,
          stderrPath: req.stderr.path,
          exitCode: 0,
          cancelled: false,
          durationMs: 4,
          redactions: [],
          errors: [],
        };
      },
    });

async function cycleVerb(
  box: Sandbox,
  argv: string[],
  deps: CycleVerbDependencies,
  out = join(engineTempDir(), "out"),
) {
  const got = fakeIo({ cwd: box.root, env: {} });
  const code = await runCycleVerb(
    ["--skill", "alpha", "--repo", box.root, "--out", out, ...argv],
    got,
    deps,
  );
  return { code, got, out };
}

const declared = "Assertions:\n\n- **H-1:** Happy assertion.\n\n";

/** Declares one assertion for the happy scenario of the alpha bank. */
function declareHappy(box: Sandbox): void {
  const text = box.read(bank).toString();
  assert.ok(text.includes("\n## edge\n"));
  box.write(bank, text.replace("\n## edge\n", `\n${declared}## edge\n`));
}

function evaluatorInputs(box: Sandbox): void {
  box.write(
    subjectInputPath(bank),
    formatSubjectInput(deriveSubjectInput(box.read(bank).toString())),
  );
  box.write(".claude-plugin/plugin.json", '{"skills":["./skills/forge"]}\n');
  box.write(RUBRIC_FILE, "# Fixture rubric\n");
  box.write(SKILL_RUNNER_FILE, "# Fixture runner\n");
}

const undeclared = (configuration: string, providers: string[]) =>
  ["edge", "routing_boundary", "adversarial"].flatMap((scenario) =>
    providers.map((p) => `${configuration}/${scenario}/${p}: none`),
  );

// oracle: TestRunCycleInventoryFromRetainedRefPacket
test("under --ref each lane is checked against the bank of the ref packet, not the working tree", async () => {
  const box = committed();
  declareHappy(box);
  evaluatorInputs(box);
  box.commitAll("declare H-1", "2026-01-02T00:00:00Z");
  box.write(bank, box.read(bank).toString().replace(declared, ""));
  assert.ok(!box.read(bank).toString().includes("H-1"));
  const seen: string[] = [];
  const { code, got } = await cycleVerb(
    box,
    ["--ref", "HEAD", "--claude", "m1"],
    {
      cycle: {
        preflight: plan,
        launch: inventories(seen),
      },
    },
  );
  assert.equal(code, 0, got.stderrText);
  assert.deepEqual(
    seen.sort(),
    [
      "with_skill/happy/claude: H-1",
      ...undeclared("with_skill", ["claude"]),
    ].sort(),
  );
});

// oracle: TestRunCycleInventoryChecksEveryControl
test("every control lane is checked against the bank's assertion ids", async () => {
  const box = checkout();
  declareHappy(box);
  evaluatorInputs(box);
  const snapshot = engineTempDir();
  write(snapshot, asset, "old body\n");
  for (const [baseline, control] of [
    ["none", "without_skill"],
    [snapshot, "old_skill"],
  ] as const) {
    const seen: string[] = [];
    const { code, got } = await cycleVerb(
      box,
      ["--claude", "m1", "--codex", "m2", "--baseline", baseline],
      {
        cycle: {
          preflight: plan,
          launch: inventories(seen),
        },
      },
    );
    assert.equal(code, 0, got.stdoutText + got.stderrText);
    assert.deepEqual(
      seen.sort(),
      [
        "with_skill/happy/claude: H-1",
        "with_skill/happy/codex: H-1",
        `${control}/happy/claude: H-1`,
        `${control}/happy/codex: H-1`,
        ...undeclared("with_skill", ["claude", "codex"]),
        ...undeclared(control, ["claude", "codex"]),
      ].sort(),
      got.stderrText,
    );
  }
});

// oracle: TestRunCycleAcceptsOneCopilotProvider
test("a cycle with copilot as its only provider completes", async () => {
  const { code, got } = await cycleVerb(
    checkout(),
    ["--copilot", "gpt-5.6-luna"],
    {
      cycle: {
        preflight: plan,
        packetBuilders: { legacy: legacyBuilder().packetBuilder },
        launch: lanes(() => true),
      },
    },
  );
  assert.equal(code, 0, got.stderrText);
  assert.equal(
    got.stdoutText,
    "bank: alpha structurally valid\ncards: 4/4 present\ncopilot/gpt-5.6-luna: passing\nclassification: passing\nretest: not-needed\n",
  );
});

// oracle: TestRunCycleCleansLatePacketFailureAndAllowsRetry
test("negative: a late packet failure launches nothing and leaves an output a retry accepts", async () => {
  const box = checkout();
  const out = join(engineTempDir(), "out");
  const argv = ["--claude", "c", "--codex", "d"];
  let launched = 0;
  const failing = legacyBuilder((call) => {
    if (call.scenario === "edge")
      throw new Error("synthetic late packet failure");
  });
  const refused = await cycleVerb(
    box,
    argv,
    {
      cycle: {
        preflight: plan,
        packetBuilders: { legacy: failing.packetBuilder },
        launch: lanes(() => (launched++, true)),
      },
    },
    out,
  );
  assert.equal(refused.code, 3, refused.got.stderrText);
  assert.ok(
    refused.got.stderrText.includes(
      "build edge packet: synthetic late packet failure",
    ),
    refused.got.stderrText,
  );
  assert.equal(refused.got.stdoutText, "");
  assert.equal(launched, 0);
  assert.deepEqual(existsSync(out) ? readdirSync(out) : [], []);

  const retried = await cycleVerb(
    box,
    argv,
    {
      cycle: {
        preflight: plan,
        packetBuilders: { legacy: legacyBuilder().packetBuilder },
        launch: lanes(() => true),
      },
    },
    out,
  );
  assert.equal(retried.code, 0, retried.got.stderrText);
  assert.match(retried.got.stdoutText, /^cards: 8\/8 present$/m);
});

// oracle: TestCyclePairedLatePreflightLaunchesNothing
test("negative: a late control packet failure launches nothing and leaves no partial evidence", async () => {
  const box = checkout();
  const snapshot = engineTempDir();
  write(snapshot, asset, "old body\n");
  const paired = pairedBuilder();
  let launched = 0;
  const { code, got, out } = await cycleVerb(
    box,
    ["--claude", "c", "--codex", "d", "--baseline", snapshot],
    {
      cycle: {
        preflight: plan,
        packetBuilders: {
          controlled: async (options) => {
            if (
              options.scenario === "adversarial" &&
              options.configuration === "old_skill"
            )
              throw new Error("late control failure");
            return paired.configurationPacketBuilder(options);
          },
        },
        launch: lanes(() => (launched++, true)),
      },
    },
  );
  assert.equal(code, 3, got.stderrText);
  assert.ok(got.stderrText.includes("late control failure"), got.stderrText);
  assert.equal(launched, 0);
  for (const rel of [
    "packets",
    join("controls", "old_skill", "packets"),
    "configurations.json",
  ])
    assert.ok(!existsSync(join(out, rel)), rel);
  assert.deepEqual(existsSync(out) ? readdirSync(out) : [], []);
});
