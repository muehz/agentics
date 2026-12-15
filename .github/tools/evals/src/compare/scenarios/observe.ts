import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { RegexMask } from "../normalize.ts";
import { writeObserveFixture } from "../observe/fixture.ts";
import {
  shimServices,
  stageDirectoryMask,
  survivorsOnly,
  type ShimServicesOptions,
} from "../provider/shim-services.ts";
import type { Scenario } from "../scenario.ts";

/** The `--output` value of every scenario, relative to the sandbox root. */
export const outputDir = "out";

/** The model every selected provider is given. */
const model = "claude-haiku-5-5";

const windows = process.platform === "win32";

const responder = fileURLToPath(
  new URL("../observe/responder.ts", import.meta.url),
);

// On Windows one provider launch of the TypeScript engine took 54 to 68
// seconds on a fast host, because every storage operation starts a helper
// process. Each subject turn and each grade is its own launch, so the limits
// grow with the launches the fixture's two-turn case makes in each mode, at
// about four times the measured time.
const oneLaunchMs = 300_000;
const threeLaunchesMs = 600_000;
const fourLaunchesMs = 800_000;

// The stage deadline covers staging the turn. On Windows the TypeScript
// engine needs about 30 seconds to stage before the provider starts, so a
// shorter deadline expires before any provider exists and the two engines no
// longer fail the same way. Elsewhere two seconds are enough.
const stageDeadline = windows ? "60s" : "2s";

// The card's transcript digest covers the transcript bytes, and those hold
// each turn's real duration. The default masks rewrite durations in the
// compared text only, so the digest of the same transcript still differs.
const transcriptDigestMask: RegexMask = {
  pattern: /("transcript_sha256"\s*:\s*")[0-9a-f]{64}"/g,
  replacement: '$1<SHA256>"',
};

// Each stage writes its inputs to a new temporary directory with a random
// suffix. The provider starts in the engine's staged copy of it,
// `agentics-evals-stage-<ID>/current/agentics-observe-<suffix>`, so the shim records
// carry the suffix in the leaf name of their working directory. Mask a
// recorded decimal suffix or a six-character alphanumeric suffix only when
// it reaches the end of the name.
const observeDirectoryMask: RegexMask = {
  pattern: /agentics-observe-(?:[0-9]+|[0-9A-Za-z]{6})(?![0-9A-Za-z])/g,
  replacement: "agentics-observe-<ID>",
};

const v1 = ["--packet", "packet", "--case", "case-v1.json"];
const v2 = ["--packet", "packet", "--case", "case-v2.json"];
const out = ["--output", outputDir];

interface Case {
  name: string;
  args: readonly string[];
  /** Runs after the repository marker and the fixture were written. */
  setup?(root: string): void;
  services?: Omit<ShimServicesOptions, "responder" | "scenarioTimeoutMs">;
  /** Long-running by construction, so the short comparison leaves it out. */
  slow?: boolean;
  /**
   * The limit of one side on Windows, for a scenario that starts a provider.
   * It is separate from `slow`, which would drop the scenario from the short
   * comparison on every platform.
   */
  windowsLimitMs?: number;
  normalize?: Scenario["normalize"];
}

function entry(item: Case): Scenario {
  const timeoutMs = windows ? item.windowsLimitMs : undefined;
  return {
    name: item.name,
    setup: ({ sandbox }) => {
      // Both engines resolve every path flag against the repository root
      // found from the working directory.
      sandbox.write(".claude-plugin/plugin.json", "{}\n");
      writeObserveFixture(sandbox.root);
      item.setup?.(sandbox.root);
    },
    args: () => ["observe", ...item.args],
    services: shimServices({
      ...item.services,
      responder,
      ...(timeoutMs === undefined ? {} : { scenarioTimeoutMs: timeoutMs }),
    }),
    // Failure texts and retained streams can name the randomly named
    // directory a stage was run in.
    masks: [stageDirectoryMask, observeDirectoryMask, transcriptDigestMask],
    ...(item.slow ? { slow: true } : {}),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(item.normalize ? { normalize: item.normalize } : {}),
  };
}

/** An output directory that already exists, so the exclusive create fails. */
function existingOutput(root: string): void {
  mkdirSync(path.join(root, outputDir));
}

export function scenarios(_options: { repoRoot: string }): Scenario[] {
  const cases: Case[] = [
    {
      name: "observe:claude-ok",
      windowsLimitMs: threeLaunchesMs,
      args: [...v1, ...out, "--claude", model],
    },
    {
      name: "observe:without-skill",
      windowsLimitMs: threeLaunchesMs,
      args: [
        ...v1,
        ...out,
        "--configuration",
        "without_skill",
        "--claude",
        model,
      ],
    },
    {
      // The first card quotes text no turn holds, so one regrade follows.
      name: "observe:regrade",
      windowsLimitMs: fourLaunchesMs,
      args: [...v1, ...out, "--claude", model],
      services: { mode: "bad-quote-once" },
    },
    {
      name: "observe:regrade-exhausted",
      windowsLimitMs: fourLaunchesMs,
      args: [...v1, ...out, "--claude", model],
      services: { mode: "bad-quote-always" },
    },
    {
      name: "observe:grader-bad-card",
      windowsLimitMs: threeLaunchesMs,
      args: [...v1, ...out, "--claude", model],
      services: { mode: "bad-card" },
    },
    {
      name: "observe:subject-exit",
      windowsLimitMs: oneLaunchMs,
      args: [...v1, ...out, "--claude", model],
      services: { mode: "subject-exit" },
    },
    {
      // Only the first subject turn starts before the deadline ends it.
      name: "observe:timeout",
      windowsLimitMs: oneLaunchMs,
      slow: true,
      args: [...v1, ...out, "--timeout", stageDeadline, "--claude", model],
      services: { mode: "hang" },
    },
    {
      // The seeded wrapper's descendant lane is claude, so this case is too.
      name: "observe:descendant",
      windowsLimitMs: threeLaunchesMs,
      slow: true,
      args: [...v1, ...out, "--claude", model],
      services: { mode: "descendant" },
      normalize: survivorsOnly,
    },
    {
      name: "observe:codex-v2-artifact",
      windowsLimitMs: threeLaunchesMs,
      args: [...v2, ...out, "--codex", model],
      services: { mode: "artifact" },
    },
    {
      // A provider that fails does not stop the providers after it.
      name: "observe:claude-fails-codex-ok",
      windowsLimitMs: fourLaunchesMs,
      args: [...v1, ...out, "--claude", model, "--codex", model],
      services: {
        lanes: ["claude", "codex"],
        modes: { claude: "subject-exit" },
      },
    },
    {
      name: "observe:existing-output",
      args: [...v1, ...out, "--claude", model],
      setup: existingOutput,
    },
    {
      name: "observe:missing-flags",
      args: ["--packet", "packet", ...out, "--claude", model],
    },
    {
      name: "observe:bad-configuration",
      args: [...v1, ...out, "--configuration", "bogus", "--claude", model],
    },
    {
      name: "observe:bad-timeout",
      args: [...v1, ...out, "--timeout", "0s", "--claude", model],
    },
    {
      name: "observe:v2-with-claude",
      args: [...v2, ...out, "--claude", model],
    },
    {
      // Only the claude shim is installed, so codex is missing on both sides.
      name: "observe:missing-executable",
      args: [...v1, ...out, "--codex", model],
      services: { lanes: ["claude"] },
    },
    {
      // The warning comes before the output directory is created, so an
      // existing directory stops the run before any provider starts.
      name: "observe:short-credential",
      args: [...v1, ...out, "--claude", model],
      setup: existingOutput,
      services: { env: { ANTHROPIC_API_KEY: "abcd" } },
    },
  ];
  return cases.map(entry);
}
