import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Sandbox } from "../fixture.ts";
import type { RegexMask } from "../normalize.ts";
import {
  shimServices,
  stageDirectoryMask,
  survivorsOnly,
  type ShimServicesOptions,
} from "../provider/shim-services.ts";
import {
  writeRoutingFixture,
  type RoutingFixtureOptions,
} from "../routing/fixture.ts";
import type { Scenario, ScenarioContext } from "../scenario.ts";

/** The `--out` value of every scenario that names one, relative to the sandbox root. */
export const outputDir = "out";

/** The model every selected provider is given. */
const model = "claude-haiku-5-5";

const windows = process.platform === "win32";

const responder = fileURLToPath(
  new URL("../routing/responder.ts", import.meta.url),
);

// The query bank holds exactly 20 queries and each is tried 3 times, so one
// provider makes 60 sequential launches per side. On Windows one launch of
// the TypeScript engine took 54 to 68 seconds on a fast host, because every
// storage operation starts a helper process, which makes a side about an hour
// there. The limit is twice that. Elsewhere a launch takes well under a
// second, but a two-CPU runner can still pass the default limit.
const sixtyLaunchesMs = windows ? 7_200_000 : 600_000;

// The deadline of an attempt starts before its input is staged, which takes
// about 30 seconds on Windows, and every one of the 60 attempts has it, so a
// short deadline would end ordinary attempts at random. The hung attempt
// outlasts any deadline. Elsewhere the shim needs a few seconds to start.
const attemptDeadline = windows ? "110s" : "10s";

// The default evidence root lies beside the sandbox root, in the sandbox's
// random parent directory.
const sandboxBaseMask: RegexMask = {
  pattern: /agentics-eval-[A-Za-z0-9]+/g,
  replacement: "<BASE>",
};

interface Case {
  name: string;
  args: readonly string[];
  fixture?: RoutingFixtureOptions;
  /** Runs after the repository marker and the fixture were written. */
  setup?(sandbox: Sandbox): void;
  env?: Scenario["env"];
  services?: Omit<ShimServicesOptions, "responder" | "scenarioTimeoutMs">;
  /** The scenario runs attempts, so a side needs the long limit. */
  launches?: boolean;
  masks?: readonly RegexMask[];
  normalize?: Scenario["normalize"];
}

function entry(item: Case): Scenario {
  const timeoutMs = item.launches ? sixtyLaunchesMs : undefined;
  return {
    name: item.name,
    setup: ({ sandbox }: ScenarioContext) => {
      // Both engines find the repository root from the working directory.
      sandbox.write(".claude-plugin/plugin.json", "{}\n");
      writeRoutingFixture(sandbox.root, item.fixture);
      item.setup?.(sandbox);
    },
    args: () => ["trigger", ...item.args],
    services: shimServices({
      ...item.services,
      responder,
      ...(timeoutMs === undefined ? {} : { scenarioTimeoutMs: timeoutMs }),
    }),
    // Failure texts and retained streams can name the randomly named
    // directory an attempt was staged in.
    masks: [stageDirectoryMask, ...(item.masks ?? [])],
    ...(item.env === undefined ? {} : { env: item.env }),
    // The short comparison runs in hosted CI and leaves these out.
    ...(item.launches ? { slow: true } : {}),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(item.normalize ? { normalize: item.normalize } : {}),
  };
}

const base = ["--skill", "gate"];
const out = ["--out", outputDir];
const claude = ["--claude", model];

export function scenarios(_options: { repoRoot: string }): Scenario[] {
  const cases: Case[] = [
    {
      name: "trigger:claude",
      launches: true,
      args: [...base, ...claude, ...out],
    },
    {
      // Hits, misses, false positives and correct negatives.
      name: "trigger:mixed-outcomes",
      launches: true,
      fixture: { bank: "mixed" },
      args: [...base, ...claude, ...out],
    },
    {
      name: "trigger:failures",
      launches: true,
      fixture: { marker: "failures" },
      args: [...base, ...claude, ...out],
    },
    {
      name: "trigger:timeout",
      launches: true,
      fixture: { marker: "hang" },
      args: [...base, ...claude, "--timeout", attemptDeadline, ...out],
    },
    {
      name: "trigger:descendant",
      launches: true,
      fixture: { marker: "descendant" },
      args: [...base, ...claude, ...out],
      normalize: survivorsOnly,
    },
    {
      // The run directory lies beside the sandbox root, outside the snapshot.
      // Only the claude shim is installed, so codex is missing on both sides,
      // after the directory was reserved and the preflight passed: nothing
      // launches.
      name: "trigger:default-out",
      args: [...base, "--codex", model],
      services: { lanes: ["claude"] },
      env: (ctx) => ({
        AGENTICS_EVALS_HOME: path.join(
          path.dirname(ctx.sandbox.root),
          "evals-home",
        ),
      }),
      masks: [sandboxBaseMask],
    },
    {
      name: "trigger:ref-refused",
      args: [...base, ...claude, "--ref", "HEAD", ...out],
    },
    {
      name: "trigger:baseline-refused",
      args: [...base, ...claude, "--baseline", "none", ...out],
    },
    {
      name: "trigger:out-nonempty",
      args: [...base, ...claude, ...out],
      setup: (sandbox) => sandbox.write(`${outputDir}/earlier`, "earlier\n"),
    },
    {
      name: "trigger:missing-bank",
      fixture: { bank: "none" },
      args: [...base, ...claude, ...out],
    },
    {
      name: "trigger:skill-not-in-roster",
      fixture: { ghostBank: true },
      args: ["--skill", "ghost", ...claude, ...out],
    },
    {
      // Only the claude shim is installed, so codex is missing on both sides.
      name: "trigger:missing-executable",
      args: [...base, "--codex", model, ...out],
      services: { lanes: ["claude"] },
    },
    {
      name: "trigger:missing-skill",
      args: [...claude, ...out],
    },
    {
      name: "trigger:no-provider",
      args: [...base, ...out],
    },
    {
      name: "trigger:bad-timeout",
      args: [...base, ...claude, "--timeout", "0s", ...out],
    },
    {
      name: "trigger:repeated-flag",
      args: [...base, ...claude, ...claude, ...out],
    },
  ];
  return cases.map(entry);
}
