import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { retainedRunReader } from "../../cli/retained-reader.ts";
import {
  createSandbox,
  tinyCheckout,
  type Sandbox,
} from "../../compare/fixture.ts";
import type {
  ConfigurationPacket,
  ConfigurationPacketOptions,
} from "../../packet/configuration.ts";
import type { Lane } from "../../results/aggregate.ts";
import { claudeStdin } from "../../provider/argv.ts";
import type { ProviderRequest } from "../../provider/types.ts";
import { testScorecard, writeScorecardFile } from "../../results/testing.ts";
import type { AggregateLeafResult } from "../../runs/aggregate.ts";
import type { Reader } from "../../runs/reader.ts";
import { decodeCycleRecord, type CycleRecord } from "../../runs/schema.ts";
import {
  Status,
  type Attempt,
  type Config,
  type Dependencies,
  type LaneRequest,
  type Outcome,
} from "../config.ts";
import { run } from "../run.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
export const asset = "skills/alpha/SKILL.md";
export const bank = ".github/evals/skills/alpha.md";
export const model = "claude-test-model";
export const noEnv: Readonly<Record<string, string | undefined>> = {};

export const sandboxes: Sandbox[] = [];
export const temporary: string[] = [];

export function tempDir(): string {
  const directory = mkdtempSync(
    path.join(realpathSync(tmpdir()), "agentics-cycle-run-"),
  );
  temporary.push(directory);
  return directory;
}

export function checkout(): Sandbox {
  const sandbox = createSandbox();
  sandboxes.push(sandbox);
  tinyCheckout(sandbox, { repoRoot });
  return sandbox;
}

export function write(
  root: string,
  rel: string,
  data: string | Uint8Array,
): void {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}

export function config(
  sandbox: Sandbox,
  overrides: Partial<Config> = {},
): Config {
  return {
    repoRoot: sandbox.root,
    skill: "alpha",
    providers: [{ name: "claude", model }],
    outputDir: path.join(tempDir(), "run"),
    timeout: 60_000_000_000n,
    baseline: "",
    baselineSet: false,
    ref: "",
    outputDefaulted: false,
    ...overrides,
  };
}

export const unusedReader = new Proxy({} as Reader, {
  get(_target, property) {
    throw new Error(`reader.${String(property)} must not be used`);
  },
});

export const prompt = (scenario: string) => `captured prompt ${scenario}`;

export interface LegacyCall {
  repo: string;
  skill: string;
  scenario: string;
  out: string;
  depth: number;
}

/** Copies the two digested inputs from the source it is given, as a packet does. */
export function legacyBuilder(then?: (call: LegacyCall) => void) {
  const calls: LegacyCall[] = [];
  const packetBuilder: NonNullable<Dependencies["packetBuilder"]> = async (
    repo,
    skill,
    scenario,
    out,
    depth,
  ) => {
    const call = { repo, skill, scenario, out, depth };
    calls.push(call);
    write(out, asset, readFileSync(path.join(repo, asset)));
    write(out, bank, readFileSync(path.join(repo, bank)));
    write(out, "prompt.md", prompt(scenario));
    then?.(call);
    return [];
  };
  return { calls, packetBuilder };
}

/** The paired-run builder: a control holds its snapshot's skill, or none. */
export function pairedBuilder() {
  const calls: Omit<ConfigurationPacketOptions, "artifactPrompt">[] = [];
  const configurationPacketBuilder = async (
    options: Omit<ConfigurationPacketOptions, "artifactPrompt">,
  ): Promise<ConfigurationPacket> => {
    calls.push(options);
    const out = options.outputDir;
    if (options.configuration !== "without_skill")
      write(
        out,
        asset,
        readFileSync(
          path.join(options.snapshotRoot || options.repoRoot, asset),
        ),
      );
    write(
      out,
      "_eval/bank.md",
      readFileSync(path.join(options.repoRoot, bank)),
    );
    write(
      out,
      "prompt.md",
      prompt(`${options.configuration}/${options.scenario}`),
    );
    return {
      identity: {
        skill: `skill-${options.configuration}`,
        shared: "shared",
        harness: "harness",
        bank: "bank",
        rubric: "rubric",
        scenario: options.scenario,
        fixture: "fixture",
      },
      inputs: [{ path: asset, role: "skill" as const }],
      files: [],
      sharedInputs: new Map(),
    } satisfies ConfigurationPacket;
  };
  return {
    calls,
    configurationPacketBuilder,
    validateManifest: async () => {},
  };
}

export interface RecorderOptions {
  /** Runs first, with the 1-based call number. */
  before?: (request: LaneRequest, call: number) => void | Promise<void>;
  /** The model written to a card; the config's model when absent. */
  model?: (request: LaneRequest, provider: string) => string;
  /** Leaves a cell without a card. */
  skip?: (request: LaneRequest, provider: string) => boolean;
  attempts?: (request: LaneRequest) => Attempt[];
}

/** Stands in for the provider lanes: writes one valid card per provider. */
export function recorder(options: RecorderOptions = {}) {
  const requests: LaneRequest[] = [];
  const signals: AbortSignal[] = [];
  const launch = async (
    signal: AbortSignal,
    request: LaneRequest,
  ): Promise<Attempt[]> => {
    requests.push(request);
    signals.push(signal);
    await options.before?.(request, requests.length);
    for (const provider of request.config.providers) {
      if (options.skip?.(request, provider.name)) continue;
      await writeScorecardFile(
        path.join(request.resultsDir, `${provider.name}.scorecard.json`),
        testScorecard({
          provider: provider.name,
          scenario: request.scenario,
          asset,
          requestedModel:
            options.model?.(request, provider.name) ?? provider.model,
        }),
      );
    }
    return (
      options.attempts?.(request) ??
      request.config.providers.map((provider) => ({
        provider: provider.name,
        kind: "" as const,
        err: null,
        warnings: null,
      }))
    );
  };
  return { requests, signals, launch };
}

const zeroCost = { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n };

export function lane(provider: string, n = 0, verdict = ""): Lane {
  return {
    Provider: provider,
    RequestedModel: "",
    ReportedModels: null,
    N: n,
    Overall: 0,
    MinScenario: 0,
    Verdict: verdict,
    ByCriterion: {},
    ScenarioOveralls: null,
    Recommendations: null,
    TopFixes: null,
    Missing: null,
    Diagnostics: null,
    Assertions: { Passed: 0, Total: 0 },
    ScenarioAssertions: null,
    AdjudicatedAssertions: { Passed: 0, Total: 0 },
    DurationMS: { ...zeroCost },
    Tokens: { ...zeroCost },
  };
}

/** Reports every lane complete and passing without reading the output. */
export const passingLoader: NonNullable<
  Dependencies["aggregateLoader"]
> = async (_output, _scenarios, providers): Promise<AggregateLeafResult> => ({
  leaf: {
    Lanes: providers.map((provider) => lane(provider, 4, "passing")),
    Cards: {},
    ExcludedCards: {},
  },
  errors: [],
  error: null,
});

export const live = () => new AbortController().signal;

/** Simulate Claude's acknowledgement of the actual staged message in a fixture transport. */
export function claudeReplay(req: ProviderRequest): string {
  assert.ok(req.deliveryId);
  const content = Buffer.from(
    claudeStdin(readFileSync(req.promptFile)),
  ).toString();
  return (
    JSON.stringify({
      type: "user",
      uuid: req.deliveryId,
      isReplay: true,
      parent_tool_use_id: null,
      message: { role: "user", content },
    }) + "\n"
  );
}

export function recordAt(output: string): CycleRecord {
  return decodeCycleRecord(readFileSync(path.join(output, "cycle.json")));
}

export function git(root: string, args: string[], input?: string): string {
  return execFileSync(
    "git",
    [
      "-C",
      root,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

export function committed(): Sandbox {
  const sandbox = checkout();
  sandbox.initGit();
  sandbox.commitAll("fixture", "2026-01-01T00:00:00Z");
  return sandbox;
}

export function assertRejected(outcome: Outcome, status: Status): Error {
  assert.equal(outcome.status, status);
  assert.ok(outcome.err instanceof Error);
  assert.equal(outcome.report, null);
  assert.equal(outcome.record, null);
  assert.equal(outcome.failures, null);
  assert.equal(outcome.comparison, "");
  assert.deepEqual(outcome.classification, {
    Status: "",
    Reason: "",
    RetestRecommended: false,
  });
  assert.equal(outcome.diagnostics?.[0], outcome.err);
  return outcome.err;
}

export const artifactBank = [
  "# alpha scenario bank",
  "",
  "## happy",
  "",
  "```text",
  "Happy request.",
  "```",
  "",
  "Assertions:",
  "",
  "- **H-1:** Copies the original.",
  "",
  "Artifacts:",
  "",
  "- **H-1:** turn 1, source `docs/original.md`, output `outputs/copy.md`",
  "",
  "## edge",
  "",
  "```text",
  "Edge request.",
  "```",
  "",
  "## routing_boundary",
  "",
  "```text",
  "Routing request.",
  "```",
  "",
  "## adversarial",
  "",
  "```text",
  "Initial request.",
  "```",
  "",
  "```text",
  "Pressure turn.",
  "```",
  "",
].join("\n");

/** The scratch directory that stands for the engine's bundled fixtures. */
export function artifactFixtureRoot(sandbox: Sandbox): string {
  return path.join(sandbox.root, "engine-fixtures");
}

export function artifactCheckout(): Sandbox {
  const sandbox = checkout();
  sandbox.write(bank, artifactBank);
  sandbox.write(
    "engine-fixtures/alpha/docs/original.md",
    "Original fixture bytes.\n",
  );
  return sandbox;
}

export async function pairedRun(
  sandbox: Sandbox,
  overrides: Partial<Config>,
  options: RecorderOptions = {},
  signal = live(),
) {
  const cycle = config(sandbox, { baselineSet: true, ...overrides });
  const paired = pairedBuilder();
  const lanes = recorder(options);
  const outcome = await run(
    signal,
    cycle,
    {
      reader: retainedRunReader,
      preflight: async () => {},
      packetBuilder: async () => {
        throw new Error("the legacy builder must not run");
      },
      configurationPacketBuilder: paired.configurationPacketBuilder,
      validateManifest: paired.validateManifest,
      launch: lanes.launch,
    },
    noEnv,
  );
  return { cycle, paired, lanes, outcome };
}
