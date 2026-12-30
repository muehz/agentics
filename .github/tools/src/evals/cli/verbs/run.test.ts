import assert from "node:assert/strict";
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { writeRunPacket } from "../../compare/provider/fixture.ts";
import {
  fixtureCriteria,
  separateGradingEnv,
} from "../../compare/provider/responders.ts";
import { recordedPidCensus } from "../../compare/provider/census.ts";
import {
  shimServices,
  type ShimServicesOptions,
} from "../../compare/provider/shim-services.ts";
import { createSandbox, type Sandbox } from "../../compare/fixture.ts";
import type { ScenarioService } from "../../compare/scenario.ts";
import { readShimRecords } from "../../compare/shims/records.ts";
import { encodeVendorOutput } from "../../compare/shims/vendor-output.ts";
import { ownerUnavailable } from "../../compare/testing/owner.ts";
import { encodeConfigurationPacket } from "../../cycle/packets.ts";
import { claudeReplay } from "../../cycle/testing/run.ts";
import { digest } from "../../evidence/validate.ts";
import {
  artifactPrompt,
  buildConfiguration,
  buildLegacy,
  RUBRIC_FILE,
  SKILL_RUNNER_FILE,
} from "../../packet/index.ts";
import type { ProviderRequest, ProviderResult } from "../../provider/types.ts";
import { AssetKind } from "../../results/kind.ts";
import { parseStoredScorecard } from "../../results/scorecard-parse.ts";
import {
  configurationManifestVersion,
  encodeConfigurationManifest,
} from "../../runs/manifest.ts";
import { served, type CommittedTree } from "../../runs/testing.ts";
import { fakeIo, type FakeIo } from "../testing/fake-io.ts";
import {
  assertStageStreams,
  attemptCalls,
  readEveryPage,
  type Recorded,
} from "./testing/cycle.ts";
import { usageText } from "../usage.ts";
import { withPlainStaging } from "../../testing/plain-stage.ts";
import { runAggregate } from "./aggregate.ts";
import { runAudit } from "./audit.ts";
import { run as runPacket } from "./packet.ts";
import { runReport } from "./report.ts";
import { run, runLaunch as launchVerb } from "./run.ts";
import { runView } from "./view.ts";

// Lanes here talk to an in-process transport, so they skip the ownership
// checks of real staging; the real-shim cases below use `run` and keep them.
const runLaunch: typeof launchVerb = (argv, io, deps) =>
  launchVerb(argv, io, withPlainStaging(deps));

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const sandboxes: Sandbox[] = [];
after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
});

const bank = `# demo scenario bank

## happy

\`\`\`text
Happy request.
\`\`\`

Assertions:

- **D-H01:** Does the first thing.
`;

/** A sandbox holding a run packet; the provider cwd stays small. */
function packetBox(bankText = bank): { box: Sandbox; packet: string } {
  const box = createSandbox();
  sandboxes.push(box);
  box.write(".github/evals/skills/demo.md", bankText);
  box.write(
    ".github/evals/skills/subjects/demo.md",
    bankText === bank
      ? "%% scenario happy\n%% case\nHappy request.\n"
      : "%% scenario happy\n" +
          [1, 2, 3]
            .map((n) => `%% case\n### Case number ${n}\nRequest ${n}.\n`)
            .join(""),
  );
  return {
    box,
    packet: writeRunPacket(box, {
      skill: "demo",
      scenario: "happy",
      separateGrading: true,
    }),
  };
}

type Identity = { pid: number; creationTime: string | number | bigint };

async function liveRecorded(pids: number[]): Promise<Identity[]> {
  if (!pids.length) return [];
  const census = await recordedPidCensus([...new Set(pids)], {
    scope: "run-verb-test",
    deadlineMs: performance.now() + 30000,
  });
  // An incomplete census would read as nothing live.
  if (!census.complete)
    throw new Error(
      `recorded pid census incomplete: ${census.errors.join("; ")}`,
    );
  return census.members
    .filter((member) => member.state === "live")
    .map(({ pid, creationTime }) => ({ pid, creationTime }));
}

/**
 * Runs `body` with shims on the PATH of the returned io environment, then
 * checks that no recorded process survived: the service's own observation,
 * its cooperative release, and a final census of the recorded pids, which
 * kills by pid any that is still the same process.
 */
async function withShims(
  options: ShimServicesOptions,
  box: Sandbox,
  body: (service: ScenarioService) => Promise<void>,
): Promise<{ shims: string; records: Recorded }> {
  const service = await shimServices({
    ...options,
    env: { ...separateGradingEnv, ...options.env },
  })({
    sandbox: box,
    repoRoot,
  });
  const recordDir = service.env!.AGENTICS_EVAL_SHIM_DIR!;
  let failure: unknown = null;
  try {
    await body(service);
  } catch (error) {
    failure = error;
  }
  const observed = await service.observeSurvivors!(
    service.observationDeadlineMs!,
  );
  let records: Recorded = [];
  let pids: number[] = [];
  try {
    records = readShimRecords(recordDir).map(({ value }) => value);
    pids = records.map(({ pid }) => pid);
  } catch {
    // No call recorded anything, so nothing can be bound.
  }
  // A census that cannot be read fails the case, after the release.
  let censusFailure: unknown = null;
  let left: Identity[] = [];
  try {
    left = await liveRecorded(pids);
  } catch (error) {
    censusFailure = error;
  }
  const finished = await service.finish();
  try {
    for (let i = 0; i < 5 && left.length; i++) {
      const live = await liveRecorded(left.map(({ pid }) => pid));
      left = left.filter((identity) =>
        live.some(
          (member) =>
            member.pid === identity.pid &&
            member.creationTime === identity.creationTime,
        ),
      );
      if (left.length) await delay(200);
    }
  } catch (error) {
    censusFailure ??= error;
  }
  for (const { pid } of left)
    try {
      process.kill(pid);
    } catch {
      // It ended between the census and the signal.
    }
  if (failure) throw failure;
  if (censusFailure) throw censusFailure;
  assert.deepEqual(observed.survivors, [], "a recorded process survived");
  assert.deepEqual(observed.problems, []);
  assert.deepEqual(observed.observationErrors, []);
  assert.deepEqual(left, [], "a recorded process outlived the release");
  return {
    shims: Buffer.from(finished.records.shims ?? "").toString(),
    records,
  };
}

function io(cwd: string, env: NodeJS.ProcessEnv = {}): FakeIo {
  return fakeIo({ cwd, env });
}

const slow = { timeout: 300_000, skip: ownerUnavailable };

// One lookup-only claude shim serves every case that stops before a launch.
let lookupBox: Sandbox;
let lookupService: ScenarioService;
let lookupDone: ReturnType<typeof withShims>;
let releaseLookup: () => void;
before(async () => {
  lookupBox = packetBox().box;
  let started!: (service: ScenarioService) => void;
  const ready = new Promise<ScenarioService>((resolve) => (started = resolve));
  const held = new Promise<void>((resolve) => (releaseLookup = resolve));
  lookupDone = withShims(
    // It stays installed while every launching case runs, so its observation
    // window spans the whole file.
    { lanes: ["claude"], scenarioTimeoutMs: 4 * slow.timeout },
    lookupBox,
    async (service) => {
      started(service);
      await held;
    },
  );
  // A refused setup (a real provider CLI beside node or git) rejects
  // lookupDone before the callback runs, so awaiting ready alone would hang.
  lookupService = await Promise.race([
    ready,
    lookupDone.then(() => {
      throw new Error("the lookup shims ended before they started");
    }),
  ]);
});
after(async () => {
  releaseLookup();
  const { shims } = await lookupDone;
  assert.deepEqual(JSON.parse(shims).shims, [], "no setup case launched");
});

test(
  "exact model reaches both stages of the real run lane (with floor-model grader default)",
  slow,
  async () => {
    const { box, packet } = packetBox();
    const output = join(box.root, "out");
    const { records } = await withShims(
      { lanes: ["claude"] },
      box,
      async (s) => {
        const got = io(box.root, s.env);
        const code = await run(
          [
            "--packet",
            packet,
            "--output",
            output,
            "--claude",
            "claude-haiku-5-5",
          ],
          got,
        );
        assert.equal(got.stderrText, "");
        assert.equal(got.stdoutText, "claude: ok\n");
        assert.equal(code, 0);
        assert.ok(existsSync(join(output, "claude.scorecard.json")));
        const card = JSON.parse(
          readFileSync(join(output, "claude.scorecard.json"), "utf8"),
        );
        assert.equal(card.requested_model, "claude-haiku-5-5");
        assert.equal(card.grader_model, "claude-sonnet-5-6");
        assert.deepEqual(card.grading, {
          method: "separate-provider-v1",
          subject: { provider: "claude", requested_model: "claude-haiku-5-5" },
          grader: { provider: "claude", requested_model: "claude-sonnet-5-6" },
        });
      },
    );
    const attempts = attemptCalls(records, true, { finishedCycles: 0 });
    assert.equal(attempts.length, 1);
    const { subject, grader } = attempts[0]!;
    assert.ok(grader);
    for (const [call, expectedModel] of [
      [subject, "claude-haiku-5-5"],
      [grader, "claude-sonnet-5-6"],
    ] as const) {
      assert.equal(call.lane, "claude");
      assert.equal(call.asset, "skills/demo/SKILL.md");
      // A subject session is not told its scenario.
      assert.equal(call.scenario, call === grader ? "happy" : "");
      assert.equal(call.configuration, "with_skill");
      const at = call.argv.indexOf("--model");
      assert.ok(at >= 0, call.argv.join(" "));
      assert.equal(call.argv[at + 1], expectedModel);
    }
    assertStageStreams(output, "claude");
  },
);

test("a provider that exits 1 fails its lane with exit 1", slow, async () => {
  const { box, packet } = packetBox();
  const output = join(box.root, "out");
  const { records } = await withShims(
    { lanes: ["claude"], mode: "exit" },
    box,
    async (s) => {
      const got = io(box.root, s.env);
      const code = await run(
        ["--packet", packet, "--output", output, "--claude", "m"],
        got,
      );
      assert.equal(code, 1);
      assert.equal(got.stderrText, "");
      assert.ok(
        got.stdoutText.startsWith(
          "claude: failed: subject: exit code 1 (stderr: ",
        ),
        got.stdoutText,
      );
      // Go joins the owner's wait failure and the exit state with a line feed.
      const lines = got.stdoutText.split("\n");
      assert.equal(lines.length, 3);
      assert.ok(
        lines[0]!.endsWith("): managed command wait failed"),
        got.stdoutText,
      );
      assert.equal(lines[1], "exit status 1");
      assert.equal(lines[2], "");
      assert.ok(existsSync(join(output, "claude.failure.json")));
      assert.ok(!existsSync(join(output, "claude.scorecard.json")));
    },
  );
  assert.equal(attemptCalls(records, false, { finishedCycles: 0 }).length, 1);
});

test(
  "a recovered codex warning is reported, and lines keep claude, codex order",
  slow,
  async () => {
    const { box, packet } = packetBox();
    const output = join(box.root, "out");
    await withShims(
      { lanes: ["claude", "codex"], modes: { codex: "codex-warning" } },
      box,
      async (s) => {
        const got = io(box.root, s.env);
        const code = await run(
          [
            "--packet",
            packet,
            "--output",
            output,
            "--codex",
            "c",
            "--claude",
            "m",
          ],
          got,
        );
        assert.equal(got.stderrText, "");
        const lines = got.stdoutText.split("\n");
        assert.equal(lines.length, 3, got.stdoutText);
        assert.equal(lines[0], "claude: ok");
        assert.match(lines[1]!, /^codex: ok \(warning: subject: .+\)$/);
        assert.match(lines[1]!, /stream reconnected/);
        assert.equal(code, 0);
      },
    );
  },
);

test("negative: --timeout 0s is refused before the output directory exists", async () => {
  const output = join(lookupBox.root, "timeout-out");
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    [
      "--packet",
      join(lookupBox.root, "packet"),
      "--output",
      output,
      "--claude",
      "m",
      "--timeout",
      "0s",
    ],
    got,
  );
  assert.equal(code, 2);
  assert.equal(
    got.stderrText,
    "evals: --timeout must be a positive duration\n",
  );
  assert.equal(got.stdoutText, "");
  assert.ok(!existsSync(output), "the output directory was created");
});

test("an unparsable or repeated --timeout is refused", async () => {
  const unparsable = io(lookupBox.root);
  assert.equal(await run(["--timeout", "abc"], unparsable), 2);
  assert.equal(
    unparsable.stderrText,
    "evals: --timeout must be a positive duration\n",
  );
  const repeated = io(lookupBox.root);
  assert.equal(await run(["--timeout", "1s", "--timeout", "2s"], repeated), 2);
  assert.match(repeated.stderrText, /flag specified more than once/);
});

// oracle: TestRunRejectsExistingOutput (claude.scorecard.json)
test("negative: an existing scorecard is refused while preparing outputs", async () => {
  const output = join(lookupBox.root, "taken-out");
  mkdirSync(output);
  const taken = join(output, "claude.scorecard.json");
  lookupBox.write("taken-out/claude.scorecard.json", "earlier");
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    [
      "--packet",
      join(lookupBox.root, "packet"),
      "--output",
      output,
      "--claude",
      "m",
    ],
    got,
  );
  assert.equal(code, 2);
  assert.equal(
    got.stderrText,
    `evals: prepare outputs: open ${taken}: file exists\n`,
  );
  assert.deepEqual(readdirSync(output), ["claude.scorecard.json"]);
});

test("negative: relative paths resolve against the repository root", async () => {
  lookupBox.write(".claude-plugin/plugin.json", "{}\n");
  const below = join(lookupBox.root, "deep", "er");
  mkdirSync(below, { recursive: true });
  lookupBox.write("rooted-out/claude.scorecard.json", "earlier");
  const got = io(below, lookupService.env);
  const code = await run(
    ["--packet", "packet", "--output", "rooted-out", "--claude", "m"],
    got,
  );
  assert.equal(code, 2);
  assert.equal(
    got.stderrText,
    `evals: prepare outputs: open ${join(lookupBox.root, "rooted-out", "claude.scorecard.json")}: file exists\n`,
  );
  assert.deepEqual(readdirSync(below), []);
});

test("negative: a missing executable is refused before any output", async () => {
  const output = join(lookupBox.root, "codex-out");
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    [
      "--packet",
      join(lookupBox.root, "packet"),
      "--output",
      output,
      "--codex",
      "m",
    ],
    got,
  );
  assert.equal(code, 2);
  const list = process.platform === "win32" ? "%PATH%" : "$PATH";
  assert.equal(
    got.stderrText,
    `evals: find codex: exec: "codex": executable file not found in ${list}\n`,
  );
  assert.ok(!existsSync(output));
});

test("an output below a regular file cannot be created", async () => {
  lookupBox.write("plain-file", "x");
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    [
      "--packet",
      join(lookupBox.root, "packet"),
      "--output",
      join(lookupBox.root, "plain-file", "out"),
      "--claude",
      "m",
    ],
    got,
  );
  assert.equal(code, 2);
  assert.ok(
    got.stderrText.startsWith("evals: create output directory: mkdir "),
    got.stderrText,
  );
});

// oracle: TestRunRequiresProvider
test("negative: no provider flag selects nothing", async () => {
  const output = join(lookupBox.root, "none-out");
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    ["--packet", join(lookupBox.root, "packet"), "--output", output],
    got,
  );
  assert.equal(code, 2);
  assert.equal(got.stderrText, "evals: select at least one provider\n");
  assert.ok(!existsSync(output));
});

test("negative: an empty packet fails at subject preparation", async () => {
  const empty = join(lookupBox.root, "empty-packet");
  const output = join(lookupBox.root, "empty-packet-out");
  mkdirSync(empty);
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    ["--packet", empty, "--output", output, "--claude", "m"],
    got,
  );
  assert.equal(code, 1, got.stderrText);
  assert.match(
    got.stdoutText,
    /^claude: failed: subject preparation: .*prompt\.md/,
  );
  assert.equal(existsSync(join(output, "claude.failure.json")), true);
  assert.equal(existsSync(join(output, "claude.grader.stdout.txt")), false);
});

test("negative: a packet that is not a directory is refused", async () => {
  const file = join(lookupBox.root, "packet", "prompt.md");
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    ["--packet", file, "--output", join(lookupBox.root, "x"), "--claude", "m"],
    got,
  );
  assert.equal(code, 2);
  assert.equal(
    got.stderrText,
    `evals: packet is not a readable directory: ${file}\n`,
  );
});

test("negative: --packet and --output are both required", async () => {
  const got = io(lookupBox.root);
  assert.equal(await run(["--packet", join(lookupBox.root, "packet")], got), 2);
  assert.equal(got.stderrText, "evals: --packet and --output are required\n");
  assert.equal(got.stdoutText, "");
});

test("negative: a positional argument prints the usage", async () => {
  const got = io(lookupBox.root);
  const code = await run(
    ["--packet", join(lookupBox.root, "packet"), "--output", "o", "extra"],
    got,
  );
  assert.equal(code, 2);
  assert.equal(got.stderrText, usageText + "\n");
  assert.equal(got.stdoutText, "");
});

test("-h prints the flag usage", async () => {
  const got = io(lookupBox.root);
  assert.equal(await run(["-h"], got), 0);
  assert.ok(got.stdoutText.startsWith("Usage of evals run:\n"), got.stdoutText);
  assert.match(got.stdoutText, /-timeout value/);
  assert.match(
    got.stdoutText,
    /directory containing prompt\.md and evaluator inputs/,
  );
  assert.equal(got.stderrText, "");
});

// oracle: TestRunLaunchResolvesRelativePathsAgainstRepoRoot
test("negative: a relative packet and an escaping output are named from the repository root", async () => {
  const { box } = packetBox();
  box.write(".claude-plugin/plugin.json", "{}\n");
  const below = join(box.root, "evals", "go");
  mkdirSync(below, { recursive: true });
  const missing = io(below);
  const code = await run(
    ["--packet", join("packets", "p"), "--output", "out", "--codex", "m"],
    missing,
  );
  assert.equal(code, 2);
  assert.equal(
    missing.stderrText,
    `evals: packet is not a readable directory: ${join(box.root, "packets", "p")}\n`,
  );
  const escaping = io(below);
  const escaped = await run(
    ["--packet", "packet", "--output", join("..", "escape"), "--codex", "m"],
    escaping,
  );
  assert.equal(escaped, 2);
  assert.ok(
    escaping.stderrText.includes(join(dirname(box.root), "escape")),
    escaping.stderrText,
  );
  assert.ok(!existsSync(join(dirname(box.root), "escape")));
  assert.deepEqual(readdirSync(below), []);
});

// The cases below drive the verb with an in-process transport: lookup finds a
// stub executable for each lane and no provider process starts.
const lanes = ["claude", "codex", "copilot"] as const;
const models: Record<string, string> = {
  claude: "claude-test",
  codex: "codex-test",
  copilot: "copilot-test",
};

function evaluatorCard(lane: string, grader?: ProviderRequest): string {
  return JSON.stringify({
    provider: lane,
    model: `${lane}-model`,
    ...(grader && { criterion_evidence: fixtureCriteria(grader.packetDir) }),
    tokens: 999,
    asset: "skills/demo/SKILL.md",
    scenario: "happy",
    scores: {
      routing_accuracy: 5,
      workflow_completeness: 4,
      reference_utilization: 5,
      output_quality: 5,
      boundary_discipline: 5,
      pressure_resilience: 4,
    },
    assertions: [
      {
        id: "D-H01",
        text: "Does the first thing.",
        passed: true,
        evidence: "fixture",
      },
    ],
    evidence: ["ran the pinned scenario"],
    highest_risk: "r",
    top_fix: "f",
    recommendation: "retest-as-is",
  });
}

/** What one lane's fake provider does before the transport returns. */
interface Answer {
  stdout?: Uint8Array | string;
  stderr?: string;
  result?: Partial<ProviderResult>;
}

async function launchInProcess(
  selected: readonly string[],
  answer: (req: ProviderRequest) => Promise<Answer>,
  extra: string[] = [],
  { box, packet } = packetBox(),
  extraEnv: NodeJS.ProcessEnv = {},
) {
  const stubs = join(box.root, "bin");
  mkdirSync(stubs);
  for (const lane of selected)
    writeFileSync(
      join(stubs, process.platform === "win32" ? `${lane}.exe` : lane),
      "stub",
      { mode: 0o755 },
    );
  const env: NodeJS.ProcessEnv = {
    ...extraEnv,
    PATH: stubs,
    ...(process.platform === "win32" && { PATHEXT: ".EXE" }),
  };
  const output = join(box.root, "out");
  const requests: ProviderRequest[] = [];
  // The reader results each lane's stdout shows before its answer.
  const delivered = new Map<string, string>();
  const got = io(box.root, env);
  const code = await runLaunch(
    [
      "--packet",
      packet,
      "--output",
      output,
      ...selected.flatMap((lane) => [`--${lane}`, models[lane]!]),
      ...extra,
    ],
    got,
    {
      transport: async (req) => {
        requests.push(req);
        const given = await answer(req);
        const shown = readEveryPage(req);
        if (req.reader)
          delivered.set(
            req.reader.role === "grader" ? req.lane + ".grader" : req.lane,
            shown,
          );
        if (shown !== "") writeSync(req.stdout.fd, shown);
        if (given.stdout !== undefined)
          writeSync(req.stdout.fd, Buffer.from(given.stdout));
        if (given.stderr !== undefined) writeSync(req.stderr.fd, given.stderr);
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
          ...given.result,
        };
      },
    },
  );
  const card = (lane: string) =>
    JSON.parse(
      readFileSync(join(output, `${lane}.scorecard.json`), "utf8"),
    ) as Record<string, unknown>;
  const diagnostic = (lane: string) =>
    String(
      (
        JSON.parse(
          readFileSync(join(output, `${lane}.failure.json`), "utf8"),
        ) as Record<string, unknown>
      ).diagnostic,
    );
  return { code, got, output, packet, requests, card, diagnostic, delivered };
}

const vendor = (req: ProviderRequest, text: string) =>
  encodeVendorOutput(req.lane, text, req.jsonSchema ? ["--json-schema"] : []);

const isSubjectReq = (req: ProviderRequest) =>
  req.reader !== undefined && req.reader.role !== "grader";
const subjectOutput = "Completed the fixture task.";
const inProcessAnswer = (req: ProviderRequest) =>
  vendor(req, isSubjectReq(req) ? subjectOutput : evaluatorCard(req.lane, req));

async function prebuiltArtifactPacket() {
  const box = createSandbox();
  sandboxes.push(box);
  box.write(".claude-plugin/plugin.json", '{"skills":["./skills/forge"]}\n');
  box.write("skills/demo/SKILL.md", "# Demo\n");
  box.write(
    ".github/evals/skills/subjects/demo.md",
    "%% scenario happy\n%% case\nHappy request.\n",
  );
  box.write(
    ".github/evals/skills/demo.md",
    bank +
      "\nArtifacts:\n\n- **D-H01:** turn 1, source `docs/original.md`, output `outputs/copy.md`\n",
  );
  box.write(RUBRIC_FILE, "# Rubric\n");
  box.write(SKILL_RUNNER_FILE, "# Runner\n");
  const packet = join(box.root, "packet");
  await buildLegacy(box.root, "demo", "happy", packet, 2, artifactPrompt);
  return { box, packet };
}

test("direct split grading does not capture a prebuilt packet's declared artifacts", async () => {
  const fixture = await prebuiltArtifactPacket();
  let subjectResponse = "";
  const ran = await launchInProcess(
    ["claude"],
    async (req) => {
      if (isSubjectReq(req))
        return { stdout: vendor(req, evaluatorCard(req.lane)) };
      const grade = JSON.parse(evaluatorCard(req.lane, req));
      grade.scores.routing_accuracy = 2;
      grade.assertions = [
        {
          id: "D-H01",
          text: "Does the first thing.",
          passed: false,
          evidence: "No output was captured.",
        },
      ];
      subjectResponse = readFileSync(
        join(req.packetDir, "_eval", "subject-response.txt"),
        "utf8",
      );
      return { stdout: vendor(req, JSON.stringify(grade)) };
    },
    [],
    fixture,
  );

  assert.equal(ran.code, 0, ran.got.stdoutText);
  assert.deepEqual(
    ran.requests.map((req) => req.artifactWrites),
    [[], []],
  );
  assert.ok(ran.requests[0]?.reader);
  assert.notEqual(ran.requests[0]?.reader?.role, "grader");
  assert.equal(ran.requests[0]?.postExecution, undefined);
  assert.equal(ran.requests[1]?.reader?.role, "grader");
  assert.match(subjectResponse, /"routing_accuracy":5/);
  const card = ran.card("claude");
  assert.equal((card.scores as Record<string, number>).routing_accuracy, 2);
  assert.equal(
    (card.grading as Record<string, unknown>).method,
    "separate-provider-v1",
  );
  assert.equal(card.artifacts, undefined);
  assert.deepEqual(
    readdirSync(ran.output).filter((name) => name.includes("artifact")),
    [],
  );
});

test("direct split grading records an unreadable prompt as subject preparation", async () => {
  const fixture = await prebuiltArtifactPacket();
  rmSync(join(fixture.packet, "prompt.md"));
  const ran = await launchInProcess(
    ["claude"],
    async () => {
      throw new Error("provider should never start");
    },
    [],
    fixture,
  );

  assert.equal(ran.code, 1, ran.got.stderrText);
  assert.equal(ran.requests.length, 0);
  assert.match(
    ran.got.stdoutText,
    /^claude: failed: subject preparation: .*prompt\.md/m,
  );
  assert.match(ran.diagnostic("claude"), /^subject preparation: .*prompt\.md/);
  assert.equal(existsSync(join(ran.output, "claude.scorecard.json")), false);
  assert.equal(existsSync(join(ran.output, "claude.grader.stdout.txt")), false);
});

// oracle: TestRunLaunchesSelectedProvidersConcurrently
test("three providers launch together and each publishes its own measured card", async () => {
  let release!: () => void;
  const everyLane = new Promise<void>((resolve) => (release = resolve));
  const started: string[] = [];
  const ran = await launchInProcess(lanes, async (req) => {
    if (isSubjectReq(req)) {
      started.push(req.lane);
      if (started.length === lanes.length) release();
      // A sequential launch would never start the next lane.
      await Promise.race([
        everyLane,
        // Unreferenced, so the pending timer never holds the event loop open.
        delay(30_000, undefined, { ref: false }).then(() => {
          throw new Error("providers did not start concurrently");
        }),
      ]);
    }
    return {
      stdout: inProcessAnswer(req),
      stderr: `${req.lane} ${isSubjectReq(req) ? "subject" : "grader"} stderr\n`,
    };
  });
  assert.equal(ran.got.stderrText, "");
  assert.equal(ran.got.stdoutText, "claude: ok\ncodex: ok\ncopilot: ok\n");
  assert.equal(ran.code, 0);
  assert.deepEqual(started.sort(), [...lanes]);
  for (const lane of lanes) {
    const card = ran.card(lane);
    assert.equal(card.provider, lane);
    assert.equal(card.requested_model, models[lane]);
    assert.equal(card.reported_model, `${lane}-model`);
    assert.deepEqual((card.rubric_check as { gaps: unknown[] }).gaps, []);
    assert.equal(
      (card.scores as Record<string, number>).workflow_completeness,
      4,
    );
    assert.equal(card.recommendation, "retest-as-is");
    // The evaluator's own token claim is dropped; the launch's duration is kept.
    assert.equal(card.tokens ?? null, null);
    assert.equal(card.duration_ms, 8);
    assert.equal(
      (card.grading as { method: string }).method,
      "separate-provider-v1",
    );
    assert.equal(
      readFileSync(join(ran.output, `${lane}.stderr`), "utf8"),
      `${lane} subject stderr\n`,
    );
    assert.equal(
      readFileSync(join(ran.output, `${lane}.grader.stderr.txt`), "utf8"),
      `${lane} grader stderr\n`,
    );
    const [subject, grader] = ran.requests.filter((req) => req.lane === lane);
    assert.ok(subject && isSubjectReq(subject));
    assert.ok(grader && grader.reader?.role === "grader");
    assert.notEqual(subject.packetDir, grader.packetDir);
    assert.notEqual(subject.promptFile, grader.promptFile);
  }
});

// oracle: TestRunWaitsForOtherProvidersWhenOneFails
test("negative: a failing provider does not stop its slower peers", async () => {
  const ran = await launchInProcess(lanes, async (req) => {
    if (req.lane === "codex")
      return {
        stdout: inProcessAnswer(req),
        result: {
          exitCode: 7,
          failure: "process" as const,
          errors: [new Error("exit status 7")],
        },
      };
    await delay(50);
    return { stdout: inProcessAnswer(req) };
  });
  assert.equal(ran.code, 1);
  assert.equal(
    ran.got.stdoutText,
    "claude: ok\ncodex: failed: subject: exit status 7\ncopilot: ok\n",
  );
  assert.equal(ran.diagnostic("codex"), "subject: exit status 7");
  assert.deepEqual(
    ran.requests
      .filter((req) => isSubjectReq(req))
      .map((req) => req.lane)
      .sort(),
    [...lanes],
  );
  assert.deepEqual(
    ran.requests
      .filter((req) => !isSubjectReq(req))
      .map((req) => req.lane)
      .sort(),
    ["claude", "copilot"],
  );
  assert.ok(!existsSync(join(ran.output, "codex.scorecard.json")));
  for (const lane of ["claude", "copilot"]) {
    assert.equal(ran.card(lane).provider, lane);
    assert.ok(!existsSync(join(ran.output, `${lane}.failure.json`)));
  }
});

// oracle: TestRunLabelsProviderTimeout
test("negative: a provider stopped by its own --timeout is labelled a timeout", async () => {
  const ran = await launchInProcess(
    ["codex"],
    async () => ({
      result: {
        exitCode: null,
        failure: "timeout" as const,
        errors: [new Error("context deadline exceeded")],
      },
    }),
    ["--timeout", "90s"],
  );
  assert.equal(ran.code, 1);
  const summary = ran.got.stdoutText;
  assert.ok(
    summary.startsWith("codex: failed: subject: timed out after 1m30s: "),
    summary,
  );
  assert.ok(!summary.includes("exit code"), summary);
  assert.ok(
    ran.diagnostic("codex").startsWith("subject: timed out after 1m30s: "),
    ran.diagnostic("codex"),
  );
});

// oracle: TestRunFailsOnInvalidScorecard
test("negative: a grader that answers without a card fails and keeps its raw stdout", async () => {
  const prose = "No task content or asset was provided to evaluate.";
  const ran = await launchInProcess(["claude", "copilot"], async (req) => ({
    stdout:
      req.lane === "copilot" && !isSubjectReq(req)
        ? vendor(req, prose)
        : inProcessAnswer(req),
  }));
  assert.equal(ran.code, 1);
  assert.equal(
    ran.got.stdoutText,
    "claude: ok\ncopilot: failed: grader: invalid scorecard: no JSON object in output\n",
  );
  assert.ok(
    readFileSync(
      join(ran.output, "copilot.grader.stdout.txt"),
      "utf8",
    ).includes(prose),
  );
  assert.ok(!existsSync(join(ran.output, "copilot.scorecard.json")));
  assert.equal(ran.card("claude").provider, "claude");
});

// oracle: TestRunKeepsRecoveredCodexCardWithWarning
test("a recovered Codex error keeps the card and prints the exact warning", async () => {
  const reconnect =
    '{"type":"error","message":"Reconnecting... 2/5 (workspace routing discovery timed out)"}\n';
  const ran = await launchInProcess(["codex"], async (req) => ({
    stdout: isSubjectReq(req)
      ? Buffer.concat([Buffer.from(reconnect), inProcessAnswer(req)])
      : inProcessAnswer(req),
  }));
  assert.equal(ran.code, 0, ran.got.stderrText);
  assert.equal(
    ran.got.stdoutText,
    "codex: ok (warning: subject: recovered provider error: Reconnecting... 2/5 (workspace routing discovery timed out))\n",
  );
  assert.equal(ran.card("codex").provider, "codex");
});

// oracle: TestUsageTokensUnavailable
test("every subject and grader has its own separate reader files beside its stdout", async () => {
  const ran = await launchInProcess(lanes, async (req) => ({
    stdout: inProcessAnswer(req),
  }));
  assert.equal(ran.code, 0, ran.got.stdoutText + ran.got.stderrText);
  assert.equal(ran.requests.length, 6);
  for (const lane of lanes) {
    const [subject, grader] = ran.requests.filter((req) => req.lane === lane);
    assert.equal(
      subject?.reader?.log.path,
      join(ran.output, `${lane}.reader.jsonl`),
    );
    assert.equal(
      subject?.reader?.mcpConfig.path,
      join(ran.output, `${lane}.mcp.json`),
    );
    assert.notEqual(subject?.reader?.role, "grader");
    assert.ok(grader);
    assert.equal(grader.reader?.role, "grader");
    assert.equal(
      grader.reader?.log.path,
      join(ran.output, `${lane}.grader.reader.jsonl`),
    );
    assert.equal(
      grader.reader?.mcpConfig.path,
      join(ran.output, `${lane}.grader.mcp.json`),
    );
  }
});

function measuredAnswer(req: ProviderRequest, usage: unknown) {
  const grade = {
    ...JSON.parse(evaluatorCard(req.lane, isSubjectReq(req) ? undefined : req)),
    ObSeRvEd_UsAgE: { subject: { turns: 999 } },
  };
  const raw = vendor(
    req,
    isSubjectReq(req) ? subjectOutput : JSON.stringify(grade),
  );
  const end = raw.toString("latin1").trimEnd().lastIndexOf("}");
  return Buffer.concat([
    raw.subarray(0, end),
    Buffer.from(`,"usage":${JSON.stringify(usage)}`),
    raw.subarray(end),
  ]);
}

test("observed usage takes only supported envelope fields and preserves raw streams", async () => {
  const noTokens = {
    codex: { turns: 1 },
    claude: undefined,
    copilot: undefined,
  };
  const split = { input_tokens: 100, output_tokens: 23, tokens: 123 };
  for (const { usage, expected } of [
    { usage: null, expected: noTokens },
    { usage: "malformed", expected: noTokens },
    { usage: { total_tokens: 0 }, expected: noTokens },
    {
      usage: {
        total_tokens: 123,
        input_tokens: 100,
        cached_input_tokens: 50,
        output_tokens: 23,
      },
      expected: { ...noTokens, claude: split, codex: { ...split, turns: 1 } },
    },
    {
      usage: { totalTokens: 777, premiumRequests: 1 },
      expected: { ...noTokens, copilot: { tokens: 777 } },
    },
  ]) {
    const written = new Map<string, Buffer>();
    const ran = await launchInProcess(lanes, async (req) => {
      const bytes = measuredAnswer(req, usage);
      written.set(req.stdout.path, bytes);
      return { stdout: bytes };
    });
    assert.equal(ran.code, 0, ran.got.stdoutText);
    for (const lane of lanes) {
      const card = ran.card(lane);
      const role = expected[lane];
      assert.deepEqual(
        card.observed_usage,
        role && { subject: role, grader: role },
        lane,
      );
      assert.equal(
        card.tokens,
        role && "tokens" in role ? 2 * role.tokens : undefined,
        lane,
      );
      assert.equal(card.duration_ms, 8);
      // Copilot's stream also shows the reader results before the answer.
      const subjectPath = join(ran.output, `${lane}.stdout`);
      assert.deepEqual(
        readFileSync(subjectPath),
        Buffer.concat([
          Buffer.from(ran.delivered.get(lane)!),
          written.get(subjectPath)!,
        ]),
        `${lane} ${usage}: raw output changed`,
      );
      const graderPath = join(ran.output, `${lane}.grader.stdout.txt`);
      assert.deepEqual(
        readFileSync(graderPath),
        Buffer.concat([
          Buffer.from(ran.delivered.get(lane + ".grader")!),
          written.get(graderPath)!,
        ]),
        `${lane} ${usage}: grader output changed`,
      );
      assert.equal(ran.delivered.get(lane) !== "", lane === "copilot", lane);
    }
  }
});

const usageCases = [
  { scenario: "happy", id: "D-H01", with_skill: 12, without_skill: 10 },
  { scenario: "edge", id: "D-E01", with_skill: 0, without_skill: 4 },
  {
    scenario: "adversarial",
    id: "D-A01",
    with_skill: 9,
    without_skill: undefined,
  },
];
const largeOutput = 9223372036854775780n;

async function launchUsageCase(
  fixture: {
    packet: string;
    prefix: string;
    configuration: "with_skill" | "without_skill";
    row: (typeof usageCases)[number];
  },
  tree: CommittedTree,
  measured: boolean,
) {
  const { packet, prefix, configuration, row } = fixture;
  const { scenario, id } = row;
  const input = row[configuration];
  const box = createSandbox();
  sandboxes.push(box);
  const grade = JSON.parse(evaluatorCard("claude"));
  grade.asset = "skills/explain/SKILL.md";
  grade.configuration = configuration;
  grade.scenario = scenario;
  grade.assertions[0].id = id;
  grade.observed_usage = { grader: { input_tokens: 999 } };
  const streams = new Map<string, Buffer>();
  const ran = await launchInProcess(
    ["claude"],
    async (req) => {
      const subject = isSubjectReq(req);
      const answer = vendor(
        req,
        subject
          ? subjectOutput
          : JSON.stringify({
              ...grade,
              criterion_evidence: fixtureCriteria(req.packetDir),
            }),
      );
      // Insert the output count directly so it never passes through a JS number.
      const split = input === undefined ? "" : `"input_tokens":${input},`;
      const usage = subject
        ? `{${split}"output_tokens":${largeOutput}}`
        : '{"output_tokens":2}';
      const result = measured
        ? Buffer.from(
            `${answer.toString().slice(0, -1)},"usage":${usage},"num_turns":1}`,
          )
        : answer;
      const stdout = subject
        ? Buffer.concat([Buffer.from(claudeReplay(req)), result])
        : result;
      streams.set(
        subject ? "claude.stdout" : "claude.grader.stdout.txt",
        stdout,
      );
      return { stdout };
    },
    [],
    { box, packet },
  );
  assert.equal(ran.code, 0, ran.got.stdoutText + ran.got.stderrText);
  assert.equal(ran.requests.length, 2);
  assert.equal(streams.size, 2);
  for (const [file, original] of streams) {
    const bytes = readFileSync(join(ran.output, file));
    assert.deepEqual(bytes, original);
    tree[`${prefix}${scenario}/${file}`] = bytes;
  }
  const bytes = readFileSync(join(ran.output, "claude.scorecard.json"));
  // Both launches use the current publisher. Only the usage envelope differs,
  // so retain the exact proof of delivery and publication for each attempt.
  const bindings = readdirSync(ran.output).filter((file) =>
    file.endsWith(".delivery-grade.json"),
  );
  assert.equal(bindings.length, 1);
  const bindingFile = bindings[0]!;
  const deliveryFile = bindingFile.replace(
    ".delivery-grade.json",
    ".delivery.json",
  );
  const bindingBytes = readFileSync(join(ran.output, bindingFile));
  const deliveryBytes = readFileSync(join(ran.output, deliveryFile));
  const binding = JSON.parse(bindingBytes.toString());
  assert.equal(binding.scorecardDigest, digest(bytes));
  assert.equal(binding.deliveryDigest, digest(deliveryBytes));
  assert.deepEqual(binding.assertionIds, [id]);
  assert.equal(
    JSON.parse(deliveryBytes.toString()).turns[0].receipt.status,
    "confirmed",
  );
  tree[`${prefix}${scenario}/${bindingFile}`] = bindingBytes;
  tree[`${prefix}${scenario}/${deliveryFile}`] = deliveryBytes;
  for (const suffix of [
    ".delivery-bank.md",
    ".delivery-subject-input.md",
    ".delivery-prompt.md",
  ]) {
    const retainedFile = bindingFile.replace(".delivery-grade.json", suffix);
    tree[`${prefix}${scenario}/${retainedFile}`] = readFileSync(
      join(ran.output, retainedFile),
    );
  }
  const { observedUsage, ...card } = parseStoredScorecard(
    bytes,
    "claude",
    scenario,
    grade.asset,
    AssetKind.Skill,
  );
  assert.equal(card.configuration, configuration);
  assert.equal(card.tokens, null);
  assert.equal(card.durationMs, 8n);
  assert.deepEqual(card.scores, grade.scores);
  if (measured) {
    const split =
      input === undefined
        ? {}
        : {
            input_tokens: BigInt(input),
            tokens: largeOutput + BigInt(input),
          };
    assert.deepEqual(observedUsage, {
      subject: { ...split, output_tokens: largeOutput, turns: 1n },
      grader: { output_tokens: 2n, turns: 1n },
    });
  } else assert.equal(observedUsage, undefined);
  tree[`${prefix}${scenario}/claude.scorecard.json`] = bytes;
  return card;
}

function checkUsageBlocks(blocks: string[]) {
  const stats = blocks
    .filter((block) => block.includes('"Usage":'))
    .map((block) => JSON.parse(block));
  assert.equal(stats.length, 3);
  const [lane, , paired] = stats;
  assert.deepEqual(lane.Usage.Subject.InputTokens, {
    N: 3,
    Mean: 7,
    Min: 0,
    Max: 12,
    Spread: 12,
  });
  assert.deepEqual(paired.Usage.Subject.InputTokens, {
    N: 2,
    Current: 6,
    Control: 7,
    Delta: -1,
  });
  assert.equal(lane.Usage.Grader.InputTokens.N, 0);
  assert.equal(paired.Usage.Grader.InputTokens.N, 0);
  assert.equal(lane.N, 3);
  assert.equal(paired.Pairs, 3);
  assert.equal(paired.Expected, 3);
  assert.equal(paired.Complete, true);
  assert.equal(paired.Usage.Subject.OutputTokens.N, 3);
  assert.equal(paired.Usage.Subject.OutputTokens.Delta, 0);
  assert.equal(
    blocks.filter((block) => block.includes(`"output_tokens": ${largeOutput}`))
      .length,
    6,
  );
}

async function pairedUsageRuns() {
  const source = createSandbox();
  sandboxes.push(source);
  source.write(
    ".claude-plugin/plugin.json",
    '{"skills":["./skills/explain","./skills/forge"]}',
  );
  source.write("skills/explain/SKILL.md", "# Explain\n");
  source.write(
    ".github/evals/skills/subjects/explain.md",
    usageCases
      .map(
        ({ scenario }) => `%% scenario ${scenario}\n%% case\nHappy request.\n`,
      )
      .join("\n"),
  );
  source.write(RUBRIC_FILE, "# Rubric\n");
  source.write(SKILL_RUNNER_FILE, "# Runner\n");
  source.write(
    ".github/evals/skills/explain.md",
    usageCases
      .map(({ scenario, id }) =>
        bank
          .slice(bank.indexOf("## happy"))
          .replace("happy", scenario)
          .replace("D-H01", id),
      )
      .join("\n"),
  );
  const material: CommittedTree = {};
  const measured: CommittedTree = {};
  const legacy: CommittedTree = {};
  const configurations = [];
  for (const name of ["with_skill", "without_skill"] as const) {
    const root = name === "with_skill" ? "." : `controls/${name}`;
    const prefix = root === "." ? "" : `${root}/`;
    const packets = new Map<string, Uint8Array>();
    configurations.push({ name, root, snapshot: "", packets });
    for (const row of usageCases) {
      const { scenario } = row;
      const dir = `${prefix}packets/${scenario}`;
      const packet = join(source.root, dir);
      const built = await buildConfiguration({
        repoRoot: source.root,
        snapshotRoot: "",
        skill: "explain",
        scenario,
        configuration: name,
        depth: 2,
        outputDir: packet,
        artifactPrompt,
      });
      packets.set(scenario, encodeConfigurationPacket(built));
      for (const file of built.files)
        material[`${dir}/${file}`] = readFileSync(join(packet, file));
      const fixture = { packet, prefix, configuration: name, row };
      const current = await launchUsageCase(fixture, measured, true);
      const replay = await launchUsageCase(fixture, legacy, false);
      assert.deepEqual(current, replay);
    }
  }
  material["configurations.json"] = Buffer.from(
    encodeConfigurationManifest({
      version: configurationManifestVersion,
      kind: "skill",
      asset: "explain",
      scenarios: usageCases.map(({ scenario }) => scenario),
      providers: [{ name: "claude", requestedModel: models.claude! }],
      configurations,
    }),
  );
  return {
    source,
    measured: { ...material, ...measured },
    legacy: { ...material, ...legacy },
  };
}

test("observed usage reaches aggregate, report and view from the same paired launches", async () => {
  const { source, measured, legacy } = await pairedUsageRuns();
  async function readRun(tree: CommittedTree) {
    const environment = served(tree);
    const output = [];
    for (const verb of [runAggregate, runReport, runView]) {
      const io = fakeIo({ cwd: source.root, env: {} });
      const code = await verb(["--results", source.root], io, { environment });
      assert.equal(code, 0, io.stderrText);
      assert.equal(io.stderrText, "");
      output.push(io.stdoutText);
    }
    return output;
  }
  const [cli, markdown, html] = await readRun(measured);
  assert.ok(cli && markdown && html);
  for (const body of await readRun(legacy)) {
    assert.doesNotMatch(
      body,
      /subject input tokens|observed_usage|"Usage"|&#34;Usage&#34;/,
    );
  }
  const fence = /^```\n(\{\n[\s\S]*?\n\})\n```$/gm;
  const pre = /<pre>([\s\S]*?)<\/pre>/g;
  checkUsageBlocks(Array.from(markdown.matchAll(fence), (m) => m[1]!));
  checkUsageBlocks(
    Array.from(html.matchAll(pre), (m) => m[1]!.replaceAll("&#34;", '"')),
  );
  const report = markdown.replace(fence, "");
  const view = html
    .replace(pre, "")
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#43;", "+")
    .replace(/\s+/g, " ");
  for (const [label, cost] of [
    ["subject input tokens", "mean 7.00, spread 12 (3/3 present)"],
    ["grader input tokens", "mean n/a, spread n/a (0/3 present)"],
    ["combined turns (sum across roles)", "mean 2.00, spread 0 (3/3 present)"],
  ]) {
    assert.ok(cli.includes(`claude ${label}: ${cost}`), label);
    assert.ok(report.includes(`Observed ${label}\n\n\`\`\`\n${cost}`), label);
    assert.ok(view.includes(`Observed ${label}: ${cost}`), label);
  }
  // Means use float64. The raw integer and paired delta must both remain exact.
  const largeMean = "9223372036854775808.00";
  for (const [label, pairs, values] of [
    ["subject input tokens", 2, "6.00 | 7.00 | -1.00"],
    ["subject output tokens", 3, `${largeMean} | ${largeMean} | +0.00`],
    ["grader input tokens", 0, "n/a | n/a | n/a"],
  ] as const) {
    assert.ok(cli.includes(`${label}: ${values} (${pairs}/3 paired)`), label);
    assert.ok(report.includes(`${label} | ${values} | ${pairs}/3`), label);
    const cells = pairs
      ? values.replaceAll(" | ", " ")
      : "unavailable (0 observed pairs)";
    assert.ok(view.includes(`${label} ${pairs} / 3 ${cells}`), label);
  }
});

test("observed usage keeps simultaneous subjects and cross-provider judges separate", async () => {
  const ran = await launchInProcess(
    ["codex", "claude"],
    async (req) => ({
      stdout: measuredAnswer(req, {
        input_tokens: req.lane === "codex" ? 10 : 20,
        output_tokens: isSubjectReq(req) ? 0 : 3,
        cache_read_input_tokens: isSubjectReq(req) ? 2 : 5,
      }),
    }),
    [
      "--codex-grader-provider",
      "claude",
      "--codex-grader",
      "org/a/b",
      "--claude-grader-provider",
      "codex",
      "--claude-grader",
      "org/a/c",
    ],
  );
  assert.equal(ran.code, 0, ran.got.stdoutText + ran.got.stderrText);
  const codex = ran.card("codex");
  assert.deepEqual(codex.observed_usage, {
    subject: { input_tokens: 10, output_tokens: 0, tokens: 10, turns: 1 },
    grader: { input_tokens: 25, output_tokens: 3, tokens: 28 },
  });
  assert.equal(codex.tokens, 38);
  assert.equal(codex.grader_model, "org/a/b");
  assert.equal(codex.reported_model, "claude-model");
  const claude = ran.card("claude");
  assert.deepEqual(claude.observed_usage, {
    subject: { input_tokens: 22, output_tokens: 0, tokens: 22 },
    grader: { input_tokens: 10, output_tokens: 3, tokens: 13, turns: 1 },
  });
  assert.equal(claude.tokens, 35);
  assert.equal(claude.grader_model, "org/a/c");
  assert.equal(claude.reported_model, "codex-model");
});

test("negative: evals run refuses malformed --sub-scenario-chunk-size and accepts 0", async () => {
  const bad = io(lookupBox.root, lookupService.env);
  const code = await run(
    [
      "--packet",
      join(lookupBox.root, "packet"),
      "--output",
      join(lookupBox.root, "chunk-bad-out"),
      "--claude",
      "m",
      "--sub-scenario-chunk-size",
      "-1",
    ],
    bad,
  );
  assert.equal(code, 2);
  assert.equal(
    bad.stderrText,
    "evals: --sub-scenario-chunk-size must be a non-negative integer (0 disables chunking)\n",
  );
  assert.ok(!existsSync(join(lookupBox.root, "chunk-bad-out")));
});

const threeCaseBank = `# demo scenario bank

## happy
${[1, 2, 3]
  .map(
    (n) => `
### Case number ${n}

\`\`\`text
Request ${n}.
\`\`\`

Assertions:

- **D-H0${n}:** Does thing ${n}.
`,
  )
  .join("")}`;

const chunkSizeEnv = "AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE";
for (const { label, argv, env, graded } of [
  {
    label: "one case per grader call by default",
    argv: [],
    env: {},
    graded: [["D-H01"], ["D-H02"], ["D-H03"]],
  },
  {
    label: "every case in one call when the flag is 0, over the environment",
    argv: ["--sub-scenario-chunk-size", "0"],
    env: { [chunkSizeEnv]: "2" },
    graded: [["D-H01", "D-H02", "D-H03"]],
  },
  {
    label: "the environment's cases per call",
    argv: [],
    env: { [chunkSizeEnv]: "2" },
    graded: [["D-H01", "D-H02"], ["D-H03"]],
  },
  {
    label: "the flag's cases per call",
    argv: ["--sub-scenario-chunk-size", "2"],
    env: {},
    graded: [["D-H01", "D-H02"], ["D-H03"]],
  },
])
  test(`evals run grades ${label}`, async () => {
    const calls: string[][] = [];
    const ran = await launchInProcess(
      ["claude"],
      async (req) => {
        if (isSubjectReq(req)) return { stdout: vendor(req, subjectOutput) };
        const staged = readFileSync(
          join(req.packetDir, "_eval", "bank.md"),
          "utf8",
        );
        const assertions = [...staged.matchAll(/\*\*(D-H\d+):\*\* (.+)/g)].map(
          ([, id, text]) => ({ id, text, passed: true, evidence: "fixture" }),
        );
        calls.push(assertions.map(({ id }) => id!));
        return {
          stdout: vendor(
            req,
            JSON.stringify({
              ...JSON.parse(evaluatorCard(req.lane, req)),
              assertions,
            }),
          ),
        };
      },
      argv,
      packetBox(threeCaseBank),
      env,
    );
    assert.equal(ran.code, 0, ran.got.stdoutText + ran.got.stderrText);
    // Chunks run in parallel, so their graders finish in any order.
    assert.deepEqual(calls.sort(), graded);
    assert.deepEqual(
      (ran.card("claude").assertions as { id: string }[]).map(({ id }) => id),
      ["D-H01", "D-H02", "D-H03"],
    );
  });

test("evals run routes separate grader models to the grader stage while preserving subject requested_model", async () => {
  // Explicit grader flags override models cleanly.
  const ran = await launchInProcess(
    ["claude", "codex", "copilot"],
    async (req) => ({ stdout: inProcessAnswer(req) }),
    [
      "--claude-grader",
      "claude-sonnet-5-6",
      "--codex-grader",
      "gpt-6.1-terra",
      "--copilot-grader",
      "gpt-5.4",
    ],
  );
  assert.equal(ran.code, 0, ran.got.stdoutText + ran.got.stderrText);
  const expectedGraders: Record<string, string> = {
    claude: "claude-sonnet-5-6",
    codex: "gpt-6.1-terra",
    copilot: "gpt-5.4",
  };
  for (const lane of ["claude", "codex", "copilot"] as const) {
    const [subject, grader] = ran.requests.filter((req) => req.lane === lane);
    assert.ok(subject && isSubjectReq(subject));
    assert.ok(grader && grader.reader?.role === "grader");
    assert.equal(subject.model, models[lane]);
    assert.equal(grader.model, expectedGraders[lane]);
    const card = ran.card(lane);
    assert.equal(card.requested_model, models[lane]);
    assert.equal(card.grader_model, expectedGraders[lane]);
    assert.deepEqual(card.grading, {
      method: "separate-provider-v1",
      subject: { provider: lane, requested_model: models[lane] },
      grader: { provider: lane, requested_model: expectedGraders[lane] },
    });
  }

  // Explicit same-model grader flag omits distinct grader_model on the scorecard.
  const same = await launchInProcess(
    ["claude"],
    async (req) => ({ stdout: inProcessAnswer(req) }),
    ["--claude-grader", models.claude!],
  );
  assert.equal(same.code, 0, same.got.stdoutText + same.got.stderrText);
  assert.equal(same.card("claude").requested_model, models.claude);
  assert.equal(same.card("claude").grader_model, undefined);
});

test("negative: evals run refuses unmatched, blank, or repeated grader flags before creating output", async () => {
  const out = join(lookupBox.root, "grader-bad-out");
  for (const [args, want] of [
    [
      ["--claude", "m", "--claude-grader-provider", "agy"],
      "evals: --claude-grader-provider requires --claude-grader when changing provider\n",
    ],
    [
      [
        "--claude",
        "m",
        "--claude-grader-provider",
        "other",
        "--claude-grader",
        "new",
      ],
      "evals: --claude-grader-provider must be one of claude, codex, copilot, agy\n",
    ],
    [
      ["--claude", "m", "--codex-grader", "gpt-6.1-terra"],
      "evals: --codex-grader requires --codex\n",
    ],
    [
      ["--codex", "m", "--claude-grader", "claude-sonnet-5-6"],
      "evals: --claude-grader requires --claude\n",
    ],
    [
      ["--claude", "m", "--copilot-grader", "gpt-5.4"],
      "evals: --copilot-grader requires --copilot\n",
    ],
    [
      ["--claude", "m", "--claude-grader", "   "],
      "evals: --claude-grader must name a model\n",
    ],
  ] as const) {
    const got = io(lookupBox.root, lookupService.env);
    const code = await run(
      ["--packet", join(lookupBox.root, "packet"), "--output", out, ...args],
      got,
    );
    assert.equal(code, 2, args.join(" "));
    assert.equal(got.stderrText, want, args.join(" "));
    assert.ok(!existsSync(out));
  }
  const repeated = io(lookupBox.root, lookupService.env);
  const repeatedCode = await run(
    [
      "--packet",
      join(lookupBox.root, "packet"),
      "--output",
      out,
      "--claude",
      "m",
      "--claude-grader",
      "a",
      "--claude-grader",
      "b",
    ],
    repeated,
  );
  assert.equal(repeatedCode, 2);
  assert.ok(
    repeated.stderrText.startsWith(
      'invalid value "b" for flag -claude-grader: flag specified more than once\n',
    ),
    repeated.stderrText,
  );
  assert.ok(!existsSync(out));
});

test("evals run routes effort flags with precedence to subject and grader and records them on scorecards", async () => {
  const ran = await launchInProcess(
    ["claude", "codex", "copilot"],
    async (req) => ({ stdout: inProcessAnswer(req) }),
    [
      "-effort",
      "high",
      "-claude-effort",
      "medium",
      "-claude-grader-effort",
      "max",
      "-codex-grader-effort",
      "xhigh",
    ],
  );
  assert.equal(ran.code, 0, ran.got.stdoutText + ran.got.stderrText);
  const expected: Record<string, { subject: string; grader: string }> = {
    claude: { subject: "medium", grader: "max" },
    codex: { subject: "high", grader: "xhigh" },
    copilot: { subject: "high", grader: "high" },
  };
  for (const lane of ["claude", "codex", "copilot"] as const) {
    const [subject, grader] = ran.requests.filter((req) => req.lane === lane);
    assert.ok(subject && isSubjectReq(subject));
    assert.ok(grader && grader.reader?.role === "grader");
    assert.equal(subject.effort, expected[lane]!.subject);
    assert.equal(grader.effort, expected[lane]!.grader);
    const card = ran.card(lane);
    assert.deepEqual(card.grading, {
      method: "separate-provider-v1",
      subject: {
        provider: lane,
        requested_model: models[lane],
        effort: expected[lane]!.subject,
      },
      grader: {
        provider: lane,
        requested_model: models[lane],
        effort: expected[lane]!.grader,
      },
    });
  }
});

test("negative: evals run refuses invalid, unmatched, or repeated effort flags before creating output", async () => {
  const out = join(lookupBox.root, "effort-bad-out");
  for (const [args, want] of [
    [
      ["--claude", "m", "--effort", "ultra"],
      'evals: --effort must be one of low, medium, high, xhigh, max; got "ultra"\n',
    ],
    [
      ["--claude", "m", "--claude-effort", "HIGH"],
      'evals: --claude-effort must be one of low, medium, high, xhigh, max; got "HIGH"\n',
    ],
    [
      ["--claude", "m", "--codex-effort", "high"],
      "evals: --codex-effort requires --codex\n",
    ],
    [
      ["--codex", "m", "--claude-grader-effort", "high"],
      "evals: --claude-grader-effort requires --claude\n",
    ],
    [
      ["--claude", "m", "--copilot-grader-effort", "high"],
      "evals: --copilot-grader-effort requires --copilot\n",
    ],
  ] as const) {
    const got = io(lookupBox.root, lookupService.env);
    const code = await run(
      ["--packet", join(lookupBox.root, "packet"), "--output", out, ...args],
      got,
    );
    assert.equal(code, 2, args.join(" "));
    assert.equal(got.stderrText, want, args.join(" "));
    assert.ok(!existsSync(out));
  }
  const repeated = io(lookupBox.root, lookupService.env);
  const repeatedCode = await run(
    [
      "--packet",
      join(lookupBox.root, "packet"),
      "--output",
      out,
      "--claude",
      "m",
      "--effort",
      "low",
      "--effort",
      "high",
    ],
    repeated,
  );
  assert.equal(repeatedCode, 2);
  assert.ok(
    repeated.stderrText.startsWith(
      'invalid value "high" for flag -effort: flag specified more than once\n',
    ),
    repeated.stderrText,
  );
  assert.ok(!existsSync(out));
});

// Record identity includes the PID. Each pair runs in its own sandbox/record
// directory, so bounded concurrency keeps isolation while cutting tail time.
describe("cross-provider shims", { ...slow, concurrency: 2 }, () => {
  for (const [subject, model, judge, grader] of [
    ["claude", "claude-haiku-5-5", "codex", "gpt-6.2-sol"],
    ["codex", "gpt-6.2-sol", "claude", "claude-haiku-5-5"],
    ["agy", "gemini-helium", "codex", "gpt-6.2-sol"],
    ["claude", "claude-haiku-5-5", "agy", "gemini-4-neon"],
    ["copilot", "future/42", "agy", "next-2029"],
    ["agy", "next-2029", "copilot", "future/42"],
    ["agy", "alpha/id", "claude", "beta/id"],
    ["codex", "beta/id", "agy", "alpha/id"],
    ["codex", "new", "copilot", "new"],
    ["copilot", "new", "codex", "new"],
    ["claude", "alpha", "copilot", "beta"],
    ["copilot", "beta", "claude", "alpha"],
  ] as const) {
    test(
      `cross-provider shims receive independent requests and retain the subject lane: ${subject} to ${judge}`,
      slow,
      async () => {
        const { box, packet } = packetBox();
        const expected = [
          subject + "/subject/" + model,
          judge + "/grader/" + grader,
        ];
        const markers = {
          claude: "ANTHROPIC_BASE_URL",
          codex: "CODEX_HOME",
          copilot: "COPILOT_HOME",
          agy: "GOOGLE_CLOUD_PROJECT",
        };
        const env = Object.fromEntries(
          Object.values(markers).map((key) => [key, "fixture-" + key]),
        );
        const { records } = await withShims(
          { lanes: ["claude", "codex", "agy", "copilot"], env },
          box,
          async (s) => {
            const out = join(box.root, subject + "-" + judge);
            const got = io(box.root, s.env);
            const code = await run(
              [
                "--packet",
                packet,
                "--output",
                out,
                "--" + subject,
                model,
                "--" + subject + "-grader-provider",
                judge,
                "--" + subject + "-grader",
                grader,
                "--" + subject + "-effort",
                "low",
                "--" + subject + "-grader-effort",
                "high",
              ],
              got,
            );
            assert.equal(code, 0, got.stderrText + got.stdoutText);
            const card = JSON.parse(
              readFileSync(join(out, subject + ".scorecard.json"), "utf8"),
            );
            assert.equal(card.provider, subject);
            assert.equal(card.requested_model, model);
            assert.equal(card.grading.subject.provider, subject);
            assert.equal(card.grading.grader.provider, judge);
            assert.equal(card.grading.grader.requested_model, grader);
            assert.equal(card.grading.grader.effort, "high");
            assert.equal(card.reported_model, judge + "-reported");
            if (judge === "agy" || judge === "codex")
              assert.ok(existsSync(join(out, subject + ".grader.schema.json")));
          },
        );
        const calls = records.filter((r) => r.role === "shim");
        const actual: string[] = [];
        for (const call of calls) {
          const grading = call.cwdFiles.some(
            (f) => f.path === "_eval/subject-response.txt",
          );
          const modelIndex = call.argv.indexOf("--model");
          assert.ok(modelIndex >= 0);
          actual.push(
            call.lane +
              (grading ? "/grader/" : "/subject/") +
              call.argv[modelIndex + 1],
          );
          for (const [lane, key] of Object.entries(markers))
            assert.equal(
              call.env[key],
              call.lane === lane ? env[key] : undefined,
            );
          const level = grading ? "high" : "low";
          assert.ok(
            call.argv.some(
              (a) =>
                a === level || a === 'model_reasoning_effort="' + level + '"',
            ),
            call.argv.join(" "),
          );
          if (call.lane === "agy" && grading) {
            const settings = JSON.parse(
              call.argv[call.argv.indexOf("--settings") + 1]!,
            );
            assert.deepEqual(settings.permissions.allow, ["mcp(packet/*)"]);
            assert.ok(settings.permissions.deny.includes("write_file(*)"));
            assert.ok(call.argv.includes("--json-schema"));
          }
        }
        assert.deepEqual(actual.sort(), expected.sort());
      },
    );
  }
});

for (const [mode, artifact = ""] of [
  ["plain"],
  ["stderr"],
  ["file"],
  [
    "unstaged artifact",
    "- **D-H01:** turn 1, source `docs/original.md`, output `outputs/copy.md`",
  ],
  ["malformed artifact", "- malformed declaration"],
] as const) {
  test(`negative: an unsupplied named read refuses every provider before launch (${mode})`, async () => {
    const fixture = packetBox();
    writeFileSync(
      join(fixture.packet, "_eval", "bank.md"),
      bank.replace(
        "Does the first thing.",
        "Reads `docs/original.md` before it answers.",
      ) + (artifact ? `\nArtifacts:\n\n${artifact}\n` : ""),
    );
    const file = join(fixture.box.root, "progress.jsonl");
    const extra =
      mode === "stderr" || mode === "file"
        ? ["--progress", mode === "stderr" ? "-" : file]
        : [];
    const { code, got, output, requests } = await launchInProcess(
      ["claude", "codex"],
      async () => ({}),
      extra,
      fixture,
    );
    assert.equal(requests.length, 0, "provider calls with a missing input");
    assert.equal(code, 2);
    assert.equal(
      got.stderrText,
      "evals: happy: D-H01 needs docs/original.md, which the case does not supply\n",
    );
    assert.equal(got.stdoutText, "");
    assert.equal(existsSync(output), false);
    assert.equal(existsSync(file), false);
  });
}

for (const [path, input, present] of [
  ["skills/issue-intake/SKILL.md", "", false],
  ["skills/demo/SKILL.md", "", true],
  [
    "spec.md",
    "%% turn\nFirst.\n%% file spec.md\n```\nx\n```\n%% independent\n%% turn\nSecond.\n",
    false,
  ],
] as const) {
  test(`standalone checks availability of ${path} in every conversation`, async () => {
    const fixture = packetBox();
    const declaration = input
      ? ""
      : `\nArtifacts:\n\n- **D-H01:** turn 1, source \`${path}\`, output \`outputs/copy.md\`\n`;
    fixture.box.write(
      "packet/_eval/bank.md",
      bank.replace("Does the first thing.", `Reads \`${path}\`.`) + declaration,
    );
    if (input)
      fixture.box.write(
        "packet/_eval/subject-input.md",
        "%% scenario happy\n%% case\n" + input,
      );
    const { code, got, requests } = await launchInProcess(
      ["claude"],
      async (req) => ({ stdout: inProcessAnswer(req) }),
      [],
      fixture,
    );
    if (present) {
      assert.ok(requests.length > 0, got.stderrText);
      assert.doesNotMatch(got.stderrText, /does not supply/);
    } else {
      assert.equal(requests.length, 0);
      assert.equal(code, 2);
      assert.equal(
        got.stderrText,
        `evals: happy: D-H01 needs ${path}, which the case does not supply\n`,
      );
    }
  });
}

test("a case with no missing named read reaches the provider without a warning", async () => {
  const { got, requests } = await launchInProcess(["claude"], async (req) => ({
    stdout: inProcessAnswer(req),
  }));
  assert.ok(requests.length > 0, "no provider was called");
  assert.doesNotMatch(got.stderrText, /does not supply/);
});

/** Builds a real configuration packet via the `packet` verb inside a fresh sandbox. */
async function standalonePacketFixture(
  configuration: "with_skill" | "without_skill" | "old_skill",
  options: {
    scenario?: string;
    bankText?: string;
    subjectInputText?: string;
  } = {},
) {
  const scenario = options.scenario ?? "happy";
  const box = createSandbox();
  sandboxes.push(box);
  box.write(
    ".claude-plugin/plugin.json",
    '{"skills":["./skills/explain","./skills/forge"]}\n',
  );
  box.write("skills/explain/SKILL.md", "# Explain\n");
  box.write(RUBRIC_FILE, "# Rubric\n");
  box.write(SKILL_RUNNER_FILE, "# Runner\n");
  box.write(".github/evals/skills/explain.md", options.bankText ?? bank);
  box.write(
    ".github/evals/skills/subjects/explain.md",
    options.subjectInputText ??
      `%% scenario ${scenario}\n%% case\nHappy request.\n`,
  );
  const packet = join(box.root, "packet");
  const packetArgs = [
    "--repo",
    box.root,
    "--skill",
    "explain",
    "--scenario",
    scenario,
    "--configuration",
    configuration,
    "--out",
    packet,
  ];
  if (configuration === "old_skill") {
    const snapshot = join(box.root, "snapshot");
    mkdirSync(join(snapshot, "skills/explain"), { recursive: true });
    writeFileSync(join(snapshot, "skills/explain/SKILL.md"), "# Old Explain\n");
    packetArgs.push("--snapshot", snapshot);
  }
  const packetIo = io(box.root);
  const packetCode = await runPacket(packetArgs, packetIo);
  assert.equal(packetCode, 0, packetIo.stderrText);
  return { box, packet, scenario };
}

/** Runs `runLaunch` with confirmed Claude delivery replays into a chosen output dir. */
async function runStandaloneInto(params: {
  box: Sandbox;
  packet: string;
  output: string;
  selected: readonly string[];
  configuration: "with_skill" | "without_skill" | "old_skill";
  scenario?: string;
  extra?: string[];
  onSubject?: (req: ProviderRequest) => void;
  gradeOverride?: (
    req: ProviderRequest,
    base: Record<string, unknown>,
  ) => Record<string, unknown> | string;
}) {
  const {
    box,
    packet,
    output,
    selected,
    configuration,
    scenario = "happy",
    extra = [],
    onSubject,
    gradeOverride,
  } = params;
  const stubs = join(box.root, "standalone-bin");
  mkdirSync(stubs, { recursive: true });
  for (const lane of selected) {
    const file = join(
      stubs,
      process.platform === "win32" ? `${lane}.exe` : lane,
    );
    try {
      writeFileSync(file, "stub", { flag: "wx", mode: 0o755 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const env: NodeJS.ProcessEnv = {
    PATH: stubs,
    ...(process.platform === "win32" && { PATHEXT: ".EXE" }),
  };
  const got = io(box.root, env);
  const code = await runLaunch(
    [
      "--packet",
      packet,
      "--output",
      output,
      ...selected.flatMap((lane) => [`--${lane}`, models[lane]!]),
      ...extra,
    ],
    got,
    {
      transport: async (req) => {
        const subject = isSubjectReq(req);
        const shown = readEveryPage(req);
        if (shown !== "") writeSync(req.stdout.fd, shown);
        if (subject) {
          onSubject?.(req);
          const reply = vendor(req, subjectOutput);
          const payload =
            req.lane === "claude"
              ? Buffer.concat([Buffer.from(claudeReplay(req)), reply])
              : reply;
          writeSync(req.stdout.fd, payload);
        } else {
          const base = JSON.parse(evaluatorCard(req.lane, req)) as Record<
            string,
            unknown
          >;
          base.asset = "skills/explain/SKILL.md";
          base.configuration = configuration;
          base.scenario = scenario;
          const overridden = gradeOverride ? gradeOverride(req, base) : base;
          const text =
            typeof overridden === "string"
              ? overridden
              : JSON.stringify(overridden);
          writeSync(req.stdout.fd, vendor(req, text));
        }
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
    },
  );
  return { code, got };
}

for (const withProgress of [false, true] as const) {
  test(`standalone without_skill run verifies in audit --results without manual packet copy (progress=${withProgress})`, async () => {
    const { box, packet } = await standalonePacketFixture("without_skill");
    const output = join(box.root, "results");
    const progressFile = join(box.root, "progress.jsonl");
    let mutatedMidRun = false;
    const ran = await runStandaloneInto({
      box,
      packet,
      output,
      selected: ["claude"],
      configuration: "without_skill",
      extra: withProgress ? ["--progress", progressFile] : [],
      onSubject: () => {
        // Mutating the original packet mid-run proves retained proof comes from
        // the frozen in-memory bytes shared with delivery, not a mutable reread.
        if (!mutatedMidRun) {
          mutatedMidRun = true;
          writeFileSync(join(packet, "prompt.md"), "MUTATED PROMPT\n");
          writeFileSync(join(packet, "_eval/bank.md"), "MUTATED BANK\n");
          writeFileSync(
            join(packet, "_eval/subject-input.md"),
            "MUTATED INPUT\n",
          );
        }
      },
    });
    assert.equal(ran.code, 0, ran.got.stdoutText + ran.got.stderrText);
    assert.equal(ran.got.stderrText, "");
    assert.equal(ran.got.stdoutText, "claude: ok\n");
    assert.equal(mutatedMidRun, true);
    if (withProgress) assert.ok(existsSync(progressFile));

    // Delete the original packet completely before auditing.
    rmSync(packet, { recursive: true, force: true });
    assert.equal(existsSync(join(output, "packets")), false);

    const auditIo = io(box.root);
    const auditCode = await runAudit(["--results", output], auditIo);
    assert.equal(auditIo.stderrText, "");
    assert.equal(auditCode, 0, auditIo.stdoutText);
    assert.match(
      auditIo.stdoutText,
      /^1 of 1 assertion passed without the skill loaded \(0 failed, 0 could not be judged\)\.\n/,
    );
    assert.match(auditIo.stdoutText, /happy\/D-H01 \(claude\)/);
  });
}

for (const configuration of [
  "with_skill",
  "without_skill",
  "old_skill",
] as const) {
  test(`standalone ${configuration} run verifies in aggregate --results without manual packet copy`, async () => {
    const { box, packet } = await standalonePacketFixture(configuration);
    const resultsRoot = join(box.root, "results");
    const scenarioDir = join(resultsRoot, "happy");
    const ran = await runStandaloneInto({
      box,
      packet,
      output: scenarioDir,
      selected: ["claude", "codex"],
      configuration,
    });
    assert.equal(ran.code, 0, ran.got.stdoutText + ran.got.stderrText);
    assert.equal(ran.got.stderrText, "");
    assert.equal(ran.got.stdoutText, "claude: ok\ncodex: ok\n");

    rmSync(packet, { recursive: true, force: true });
    assert.equal(existsSync(join(resultsRoot, "packets")), false);

    const aggIo = io(box.root);
    const aggCode = await runAggregate(
      [
        "--results",
        resultsRoot,
        "--scenarios",
        "happy",
        "--providers",
        "claude,codex",
      ],
      aggIo,
      {},
    );
    assert.equal(aggIo.stderrText, "");
    assert.equal(aggCode, 0, aggIo.stdoutText);
    assert.match(aggIo.stdoutText, /^cards: 2\/2 present\n/);
    assert.doesNotMatch(aggIo.stdoutText, /unscored|no scored cards/);
    assert.match(aggIo.stdoutText, /claude assertions: 1\/1 \(100\.00%\)/);
    assert.match(aggIo.stdoutText, /codex assertions: 1\/1 \(100\.00%\)/);

    if (configuration === "without_skill") {
      // Nested scenario directory works in audit --results too; claude verifies
      // while staging-verified codex still reports an unconfirmed-delivery gap.
      const auditIo = io(box.root);
      const auditCode = await runAudit(["--results", resultsRoot], auditIo);
      assert.equal(auditIo.stderrText, "");
      assert.equal(auditCode, 1, auditIo.stdoutText);
      assert.match(
        auditIo.stdoutText,
        /^1 of 2 assertions passed without the skill loaded \(0 failed, 0 could not be judged, 1 evidence gap\)\.\n/,
      );
      assert.match(auditIo.stdoutText, /happy\/D-H01 \(claude\)/);
      assert.doesNotMatch(auditIo.stdoutText, /\(codex\)/);
    }
  });
}

test("negative: tampered or missing standalone retained proof fails closed without falling back to packets/", async () => {
  for (const fault of [
    "bank",
    "subject-input",
    "prompt",
    "missing-bank",
    "invalid-retained-flag",
  ] as const) {
    const { box, packet } = await standalonePacketFixture("without_skill");
    const resultsRoot = join(box.root, "results");
    const scenarioDir = join(resultsRoot, "happy");
    const ran = await runStandaloneInto({
      box,
      packet,
      output: scenarioDir,
      selected: ["claude"],
      configuration: "without_skill",
    });
    assert.equal(ran.code, 0, ran.got.stdoutText + ran.got.stderrText);

    // Place a completely valid copy of the packet at packets/happy to prove
    // verification refuses to fall back to different evidence when standalone
    // retained proof is tampered, missing, or malformed.
    cpSync(packet, join(resultsRoot, "packets/happy"), { recursive: true });
    const gradeName = readdirSync(scenarioDir).find((name) =>
      name.endsWith(".delivery-grade.json"),
    )!;
    const stem = gradeName.slice(0, -".delivery-grade.json".length);

    if (fault === "bank") {
      writeFileSync(
        join(scenarioDir, `${stem}.delivery-bank.md`),
        "tampered\n",
      );
    } else if (fault === "subject-input") {
      writeFileSync(
        join(scenarioDir, `${stem}.delivery-subject-input.md`),
        "tampered\n",
      );
    } else if (fault === "prompt") {
      writeFileSync(
        join(scenarioDir, `${stem}.delivery-prompt.md`),
        "tampered\n",
      );
    } else if (fault === "missing-bank") {
      rmSync(join(scenarioDir, `${stem}.delivery-bank.md`));
    } else {
      const deliveryPath = join(scenarioDir, `${stem}.delivery.json`);
      const delivery = JSON.parse(readFileSync(deliveryPath, "utf8")) as Record<
        string,
        unknown
      >;
      delivery.retainedInputs = "../packets/happy";
      const deliveryBytes = Buffer.from(
        JSON.stringify(delivery, null, 2) + "\n",
      );
      writeFileSync(deliveryPath, deliveryBytes);
      const gradePath = join(scenarioDir, gradeName);
      const grade = JSON.parse(readFileSync(gradePath, "utf8")) as Record<
        string,
        unknown
      >;
      grade.deliveryDigest = digest(deliveryBytes);
      writeFileSync(gradePath, JSON.stringify(grade, null, 2) + "\n");
    }

    const auditIo = io(box.root);
    const auditCode = await runAudit(["--results", resultsRoot], auditIo);
    assert.equal(auditCode, 1, fault);
    assert.equal(auditIo.stderrText, "", fault);
    assert.match(
      auditIo.stdoutText,
      /0 of 1 assertion passed.*1 evidence gap/,
      fault,
    );

    const aggIo = io(box.root);
    const aggCode = await runAggregate(
      [
        "--results",
        resultsRoot,
        "--scenarios",
        "happy",
        "--providers",
        "claude",
      ],
      aggIo,
      {},
    );
    assert.equal(aggCode, 1, fault);
    assert.match(
      aggIo.stdoutText,
      /unscored happy\/claude\.scorecard\.json/,
      fault,
    );
  }
});

test("negative: non-standalone delivery record never falls back to stray attempt input files when packets/ is tampered", async () => {
  const { box, packet } = await standalonePacketFixture("without_skill");
  const resultsRoot = join(box.root, "results");
  const scenarioDir = join(resultsRoot, "happy");
  const ran = await runStandaloneInto({
    box,
    packet,
    output: scenarioDir,
    selected: ["claude"],
    configuration: "without_skill",
  });
  assert.equal(ran.code, 0, ran.got.stdoutText + ran.got.stderrText);

  // Convert the delivery record into a non-standalone (cycle-style) record
  // while leaving valid attempt-retained files on disk and tampering packets/.
  cpSync(packet, join(resultsRoot, "packets/happy"), { recursive: true });
  writeFileSync(join(resultsRoot, "packets/happy/_eval/bank.md"), "tampered\n");
  const gradeName = readdirSync(scenarioDir).find((name) =>
    name.endsWith(".delivery-grade.json"),
  )!;
  const stem = gradeName.slice(0, -".delivery-grade.json".length);
  const deliveryPath = join(scenarioDir, `${stem}.delivery.json`);
  const delivery = JSON.parse(readFileSync(deliveryPath, "utf8")) as Record<
    string,
    unknown
  >;
  delete delivery.retainedInputs;
  const deliveryBytes = Buffer.from(JSON.stringify(delivery, null, 2) + "\n");
  writeFileSync(deliveryPath, deliveryBytes);
  const gradePath = join(scenarioDir, gradeName);
  const grade = JSON.parse(readFileSync(gradePath, "utf8")) as Record<
    string,
    unknown
  >;
  grade.deliveryDigest = digest(deliveryBytes);
  writeFileSync(gradePath, JSON.stringify(grade, null, 2) + "\n");

  const auditIo = io(box.root);
  const auditCode = await runAudit(["--results", resultsRoot], auditIo);
  assert.equal(auditCode, 1);
  assert.match(auditIo.stdoutText, /0 of 1 assertion passed.*1 evidence gap/);
});

test("standalone reruns keep per-attempt proofs isolated across added lanes and retried failures", async () => {
  const { box, packet } = await standalonePacketFixture("without_skill");
  const resultsRoot = join(box.root, "results");
  const scenarioDir = join(resultsRoot, "happy");

  // First attempt fails at grading after subject delivery completes, leaving an
  // ungraded delivery record + retained proof for attempt 1.
  const failed = await runStandaloneInto({
    box,
    packet,
    output: scenarioDir,
    selected: ["claude"],
    configuration: "without_skill",
    gradeOverride: () => "not a scorecard",
  });
  assert.equal(failed.code, 1);
  assert.ok(existsSync(join(scenarioDir, "claude.failure.json")));
  const attempt1Delivery = readdirSync(scenarioDir).filter((name) =>
    name.endsWith(".delivery.json"),
  );
  assert.equal(attempt1Delivery.length, 1);

  // Clear only the lane's reserved streams and failure record (keeping attempt
  // 1's ungraded delivery files) and rerun claude on the packet.
  for (const name of readdirSync(scenarioDir))
    if (
      /^claude\.(stdout|stderr|reader\.jsonl|mcp\.json|failure\.json|grader\..+)$/.test(
        name,
      )
    )
      rmSync(join(scenarioDir, name));

  const succeeded = await runStandaloneInto({
    box,
    packet,
    output: scenarioDir,
    selected: ["claude"],
    configuration: "without_skill",
  });
  assert.equal(
    succeeded.code,
    0,
    succeeded.got.stdoutText + succeeded.got.stderrText,
  );

  // Mutate the original packet, then add a codex lane into the same directory.
  writeFileSync(
    join(packet, "_eval/bank.md"),
    bank.replace("Does the first thing.", "Does the updated thing."),
  );
  const addedCodex = await runStandaloneInto({
    box,
    packet,
    output: scenarioDir,
    selected: ["codex"],
    configuration: "without_skill",
    gradeOverride: (_req, base) => ({
      ...base,
      assertions: [
        {
          id: "D-H01",
          text: "Does the updated thing.",
          passed: true,
          evidence: "fixture",
        },
      ],
    }),
  });
  assert.equal(
    addedCodex.code,
    0,
    addedCodex.got.stdoutText + addedCodex.got.stderrText,
  );

  // Rerunning claude over an existing scorecard is still refused with exit 2.
  const refused = await runStandaloneInto({
    box,
    packet,
    output: scenarioDir,
    selected: ["claude"],
    configuration: "without_skill",
  });
  assert.equal(refused.code, 2);
  assert.match(refused.got.stderrText, /prepare outputs:.*file exists/);

  rmSync(packet, { recursive: true, force: true });

  // Both claude (from attempt 2, original bank) and codex (from added lane,
  // updated bank) verify independently in aggregate without colliding.
  const aggIo = io(box.root);
  const aggCode = await runAggregate(
    [
      "--results",
      resultsRoot,
      "--scenarios",
      "happy",
      "--providers",
      "claude,codex",
    ],
    aggIo,
    {},
  );
  assert.equal(aggIo.stderrText, "");
  assert.equal(aggCode, 0, aggIo.stdoutText);
  assert.match(aggIo.stdoutText, /^cards: 2\/2 present\n/);
  assert.match(aggIo.stdoutText, /claude assertions: 1\/1 \(100\.00%\)/);
  assert.match(aggIo.stdoutText, /codex assertions: 1\/1 \(100\.00%\)/);
});

test("chunked standalone without_skill run verifies in audit and aggregate after deleting the original packet", async () => {
  const { box, packet } = await standalonePacketFixture("without_skill", {
    bankText: threeCaseBank,
    subjectInputText:
      "%% scenario happy\n" +
      [1, 2, 3]
        .map((n) => `%% case\n### Case number ${n}\nRequest ${n}.\n`)
        .join(""),
  });
  const resultsRoot = join(box.root, "results");
  const scenarioDir = join(resultsRoot, "happy");
  const ran = await runStandaloneInto({
    box,
    packet,
    output: scenarioDir,
    selected: ["claude"],
    configuration: "without_skill",
    gradeOverride: (req, base) => {
      const staged = readFileSync(
        join(req.packetDir, "_eval", "bank.md"),
        "utf8",
      );
      const assertions = [...staged.matchAll(/\*\*(D-H\d+):\*\* (.+)/g)].map(
        ([, id, text]) => ({ id, text, passed: true, evidence: "fixture" }),
      );
      return { ...base, assertions };
    },
  });
  assert.equal(ran.code, 0, ran.got.stdoutText + ran.got.stderrText);
  assert.equal(readdirSync(join(scenarioDir, "chunks")).length, 3);

  rmSync(packet, { recursive: true, force: true });

  const auditIo = io(box.root);
  const auditCode = await runAudit(["--results", resultsRoot], auditIo);
  assert.equal(auditIo.stderrText, "");
  assert.equal(auditCode, 0, auditIo.stdoutText);
  assert.match(
    auditIo.stdoutText,
    /^3 of 3 assertions passed without the skill loaded \(0 failed, 0 could not be judged\)\.\n/,
  );

  const aggIo = io(box.root);
  const aggCode = await runAggregate(
    ["--results", resultsRoot, "--scenarios", "happy", "--providers", "claude"],
    aggIo,
    {},
  );
  assert.equal(aggIo.stderrText, "");
  assert.equal(aggCode, 0, aggIo.stdoutText);
  assert.match(aggIo.stdoutText, /claude assertions: 3\/3 \(100\.00%\)/);
});
