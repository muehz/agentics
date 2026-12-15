import path from "node:path";
import type { Sandbox } from "../fixture.ts";
import type { RegexMask } from "../normalize.ts";
import {
  fixtureDate,
  providerFixture,
  writeOldSkillSnapshot,
} from "../provider/fixture.ts";
import {
  shimServices,
  stageDirectoryMask,
  survivorsOnly,
  type ShimServicesOptions,
} from "../provider/shim-services.ts";
import type { Scenario, ScenarioContext } from "../scenario.ts";

/** The `--out` value of every scenario that names one, relative to the sandbox root. */
export const outputDir = "out";

// A distinct model per lane, so that a swapped lane cannot compare equal.
const claude = "claude-model-a";
const codex = "codex-model-b";
const copilot = "copilot-model-c";

const windows = process.platform === "win32";

// One lane of a cycle makes four provider calls, and on Windows every storage
// operation of the TypeScript engine starts a helper process of about half a
// second, so one handoff cycle takes about ten minutes there and one forge
// cycle, whose packets hold its whole reference tree, about an hour. The
// limits leave room for a loaded host. Elsewhere a cycle takes seconds, and
// the limit of a cycle that runs eight calls, or that copies the artifact
// skill's outputs, is kept well above the default.
const handoffLaneMs = windows ? 1_800_000 : undefined;
const handoffTwoLanesMs = windows ? 3_600_000 : 300_000;
const forgeCycleMs = windows ? 7_200_000 : undefined;
const artifactCycleMs = windows ? 7_200_000 : 300_000;

// The lane deadline starts before the packet is staged, which takes over a
// minute on Windows; a shim descendant ends itself 120 seconds after it
// starts, so the deadline stays below that.
const laneDeadline = windows ? "110s" : "2s";

// The sandbox root is masked by default, but the default evidence root lies
// beside it in the sandbox's random parent directory.
const sandboxBaseMask: RegexMask = {
  pattern: /agentics-eval-[A-Za-z0-9]+/g,
  replacement: "<BASE>",
};

interface Case {
  name: string;
  args: readonly string[];
  /** Runs after the committed fixture repository was written. */
  setup?(sandbox: Sandbox): void;
  env?: Scenario["env"];
  services?: ShimServicesOptions;
  /** Long-running by construction, so the short comparison leaves it out. */
  slow?: boolean;
  timeoutMs?: number;
  masks?: readonly RegexMask[];
  normalize?: Scenario["normalize"];
}

function entry(item: Case): Scenario {
  const { timeoutMs } = item;
  return {
    name: item.name,
    setup: (ctx: ScenarioContext) => {
      providerFixture(ctx);
      item.setup?.(ctx.sandbox);
    },
    args: () => ["cycle", ...item.args],
    services: shimServices({
      // Reader paths under the cycle's output read <OUT> in recorded argv.
      output: outputDir,
      ...item.services,
      ...(timeoutMs === undefined ? {} : { scenarioTimeoutMs: timeoutMs }),
    }),
    // A lane's failure record and retained streams can name the directory
    // the provider call was staged in, whose name is random.
    masks: [stageDirectoryMask, ...(item.masks ?? [])],
    ...(item.env === undefined ? {} : { env: item.env }),
    ...(item.slow ? { slow: true } : {}),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(item.normalize ? { normalize: item.normalize } : {}),
  };
}

const out = ["--out", outputDir];

export function scenarios(_options: { repoRoot: string }): Scenario[] {
  const cases: Case[] = [
    {
      // The probe records whether cycle.json existed at the first call.
      name: "cycle:current-claude",
      timeoutMs: handoffLaneMs,
      args: ["--skill", "handoff", "--claude", claude, ...out],
      env: (ctx) => ({
        AGENTICS_EVAL_PROBE_PATH: path.join(
          ctx.sandbox.root,
          outputDir,
          "cycle.json",
        ),
      }),
      services: { mode: "probe-cycle-record" },
    },
    {
      name: "cycle:current-two-lanes",
      timeoutMs: handoffTwoLanesMs,
      args: [
        "--skill",
        "handoff",
        "--claude",
        claude,
        "--codex",
        codex,
        ...out,
      ],
    },
    {
      name: "cycle:baseline-none",
      timeoutMs: handoffTwoLanesMs,
      args: [
        "--skill",
        "handoff",
        "--claude",
        claude,
        "--baseline",
        "none",
        ...out,
      ],
    },
    {
      name: "cycle:baseline-snapshot",
      timeoutMs: handoffTwoLanesMs,
      args: [
        "--skill",
        "handoff",
        "--claude",
        claude,
        "--baseline",
        "old-skill",
        ...out,
      ],
      setup: (sandbox) => {
        writeOldSkillSnapshot(sandbox, "handoff", "old-skill");
      },
    },
    {
      // The packets are built from an export of the committed fixture.
      name: "cycle:ref",
      timeoutMs: handoffLaneMs,
      args: ["--skill", "handoff", "--claude", claude, "--ref", "HEAD", ...out],
    },
    {
      name: "cycle:fail-process",
      timeoutMs: handoffLaneMs,
      args: ["--skill", "handoff", "--claude", claude, ...out],
      services: { mode: "exit" },
    },
    {
      name: "cycle:fail-timeout",
      // Four lane deadlines run out on each side.
      timeoutMs: windows ? 3_600_000 : undefined,
      slow: true,
      args: [
        "--skill",
        "handoff",
        "--claude",
        claude,
        "--timeout",
        laneDeadline,
        ...out,
      ],
      services: { mode: "hang" },
    },
    {
      name: "cycle:fail-transport",
      timeoutMs: handoffLaneMs,
      args: ["--skill", "handoff", "--claude", claude, ...out],
      services: { mode: "garbage" },
    },
    {
      // Only a skill whose bank declares assertions has them checked.
      name: "cycle:fail-grader",
      timeoutMs: forgeCycleMs,
      slow: true,
      args: ["--skill", "forge", "--claude", claude, ...out],
      services: { mode: "bad-assertions" },
    },
    {
      name: "cycle:fail-scorecard",
      timeoutMs: handoffLaneMs,
      args: ["--skill", "handoff", "--claude", claude, ...out],
      services: { mode: "bad-card" },
    },
    {
      name: "cycle:descendant",
      timeoutMs: handoffLaneMs,
      slow: true,
      args: ["--skill", "handoff", "--claude", claude, ...out],
      services: { mode: "descendant" },
      normalize: survivorsOnly,
    },
    {
      name: "cycle:artifact-codex",
      timeoutMs: artifactCycleMs,
      slow: true,
      args: ["--skill", "forge", "--codex", codex, ...out],
      services: { mode: "artifact" },
    },
    {
      // The refusal comes after preflight, which resolves the executable.
      name: "cycle:artifact-copilot-refused",
      args: ["--skill", "forge", "--copilot", copilot, ...out],
    },
    {
      // The bank is checked before the output directory.
      name: "cycle:preflight-bank",
      args: ["--skill", "handoff", "--claude", claude, ...out],
      setup: (sandbox) => {
        const bank = sandbox.read(".github/evals/skills/handoff.md").toString();
        if (!bank.includes("\n## edge\n"))
          throw new Error("cycle:preflight-bank: the handoff bank has no edge");
        sandbox.write(
          ".github/evals/skills/handoff.md",
          bank.replace("\n## edge\n", "\n## edgy\n"),
        );
        sandbox.commitAll("break the bank", fixtureDate);
      },
    },
    {
      name: "cycle:out-nonempty",
      args: ["--skill", "handoff", "--claude", claude, ...out],
      setup: (sandbox) => sandbox.write(`${outputDir}/earlier`, "earlier\n"),
    },
    {
      // The run directory lies beside the sandbox root, outside the snapshot,
      // and is removed with the sandbox.
      name: "cycle:default-out",
      timeoutMs: handoffLaneMs,
      args: ["--skill", "handoff", "--claude", claude],
      env: (ctx) => ({
        AGENTICS_EVALS_HOME: path.join(
          path.dirname(ctx.sandbox.root),
          "evals-home",
        ),
      }),
      masks: [sandboxBaseMask],
    },
    {
      name: "cycle:repeated-flag",
      args: [
        "--skill",
        "handoff",
        "--claude",
        claude,
        "--claude",
        claude,
        ...out,
      ],
    },
    {
      // A model flag is given, so the provider check passes first.
      name: "cycle:unsafe-skill",
      args: ["--skill", "../x", "--claude", claude, ...out],
    },
    {
      name: "cycle:no-provider",
      args: ["--skill", "handoff", ...out],
    },
    {
      // With --out given, no evidence root is consulted before the timeout.
      name: "cycle:bad-timeout",
      args: [
        "--skill",
        "handoff",
        "--claude",
        claude,
        "--timeout",
        "0s",
        ...out,
      ],
    },
  ];
  return cases.map(entry);
}
