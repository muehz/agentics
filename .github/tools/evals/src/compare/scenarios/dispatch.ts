import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { canSymlink, type Sandbox } from "../fixture.ts";
import { fixtureDate, providerFixture } from "../provider/fixture.ts";
import {
  shimServices,
  stageDirectoryMask,
  type ShimServicesOptions,
} from "../provider/shim-services.ts";
import type { Scenario, ScenarioContext } from "../scenario.ts";

/**
 * The working directory of every `run` scenario, relative to the sandbox
 * root. The version probe starts `copilot` there and the shim records a hash
 * of every file under its working directory, so it must not be the
 * checkout, whose Git index differs between the two sides.
 */
export const workDir = "work";

/**
 * The `--out` value of every `run` scenario. It lies under the working
 * directory so that a seeded wrapper, which resolves files there, reaches it.
 */
export const outputDir = `${workDir}/evidence`;

const windows = process.platform === "win32";

// On Windows every storage operation of the TypeScript engine starts a helper
// process of about half a second, so one handoff cycle with its four provider
// calls takes about ten minutes there. Elsewhere it takes seconds.
const cycleLimitMs = windows ? 1_800_000 : undefined;

// The fixture record pins Copilot 1.0.0, and the probe accepts a pin that is
// a whole token of the first line the CLI prints.
const pinnedVersion = "GitHub Copilot CLI 1.0.0";
// Plainly fake values on either side of the 8-byte redaction limit.
const shortFake = "abc1234";
const longFake = "abcdefghijkl";

interface Case {
  name: string;
  args: readonly string[];
  /** Runs after the committed fixture repository was written. */
  setup?(sandbox: Sandbox): void;
  env?: NodeJS.ProcessEnv;
  /** Present on `run` cases only; a `select` case starts no provider. */
  services?: ShimServicesOptions;
  /** Runs a whole cycle on each side, so the short comparison leaves it out. */
  slow?: boolean;
  timeoutMs?: number;
}

function entry(item: Case): Scenario {
  const { timeoutMs, services } = item;
  return {
    name: item.name,
    setup: (ctx: ScenarioContext) => {
      providerFixture(ctx);
      if (services) mkdirSync(path.join(ctx.sandbox.root, workDir));
      item.setup?.(ctx.sandbox);
    },
    args: (ctx) => ["dispatch", ...item.args, "--repo", ctx.sandbox.root],
    ...(item.env === undefined ? {} : { env: item.env }),
    ...(services
      ? {
          cwd: workDir,
          services: shimServices({
            // Reader paths under the evidence read <OUT> in recorded argv.
            output: outputDir,
            ...services,
            ...(timeoutMs === undefined
              ? {}
              : { scenarioTimeoutMs: timeoutMs }),
          }),
          // A failed cycle's retained streams can name the directory the
          // provider call was staged in, whose name is random.
          masks: [stageDirectoryMask],
        }
      : {}),
    ...(item.slow ? { slow: true } : {}),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}

const select = (...args: string[]) => ["select", ...args];
const run = (...args: string[]) => [
  "run",
  "--out",
  outputDir,
  "--skills",
  "handoff",
  ...args,
];

/** The provider environment of a `run` case that passes every preflight. */
function provider(
  extra: NodeJS.ProcessEnv = {},
  credential = longFake,
): ShimServicesOptions {
  return {
    env: {
      COPILOT_GITHUB_TOKEN: credential,
      AGENTICS_EVAL_SHIM_COPILOT_VERSION: pinnedVersion,
      ...extra,
    },
  };
}

export function scenarios(options: {
  repoRoot: string;
  canSymlink?: () => boolean;
}): Scenario[] {
  const cases: Case[] = [
    {
      name: "dispatch:select",
      args: select("--skills", "alpha,beta,handoff", "--model", "m"),
    },
    {
      // The cap keeps the first three names.
      name: "dispatch:select-cap",
      args: select("--skills", "alpha,beta,handoff,forge", "--model", "m"),
    },
    {
      name: "dispatch:select-env-skills",
      args: select("--model", "m"),
      env: { EVAL_SKILLS: "beta handoff" },
    },
    {
      name: "dispatch:select-unknown",
      args: select("--skills", "nope", "--model", "m"),
    },
    {
      name: "dispatch:select-bad-model",
      args: select("--skills", "alpha", "--model", "bad model"),
    },
    {
      // The model comes from the record's settings.
      name: "dispatch:select-settings-model",
      args: select("--skills", "alpha"),
    },
    {
      // Without --model the record supplies the model the cycle passes on.
      name: "dispatch:run-complete",
      args: run(),
      services: provider(),
      slow: true,
      timeoutMs: cycleLimitMs,
    },
    {
      name: "dispatch:run-no-token",
      args: run(),
      services: { env: { AGENTICS_EVAL_SHIM_COPILOT_VERSION: pinnedVersion } },
    },
    {
      // The pin comes from the environment, not the record. A side that
      // skipped the check would run the cycle, so on Windows the limit is a
      // cycle's.
      name: "dispatch:run-version-mismatch",
      args: run(),
      services: provider({
        EVAL_COPILOT_VERSION: "2.0.0",
        AGENTICS_EVAL_SHIM_COPILOT_VERSION: "GitHub Copilot CLI 9.9.9",
      }),
      timeoutMs: cycleLimitMs,
    },
    {
      // Only a checkout without the record is unpinned; a record must pin.
      name: "dispatch:run-version-unpinned",
      args: run("--model", "gpt-test"),
      setup: (sandbox) => {
        sandbox.remove(".github/evals/skills.yaml");
        sandbox.commitAll("remove the eval record", fixtureDate);
      },
      services: provider(),
      slow: true,
      timeoutMs: cycleLimitMs,
    },
    {
      name: "dispatch:run-cycle-failure",
      args: run(),
      services: { ...provider(), mode: "exit" },
      slow: true,
      timeoutMs: cycleLimitMs,
    },
    {
      // The output directory exists with a file in it, so the run stops
      // before the record and leaves the directory as it was.
      name: "dispatch:run-out-exists",
      args: run(),
      setup: (sandbox) => sandbox.write(`${outputDir}/existing.txt`, "kept\n"),
      services: provider(),
    },
    {
      name: "dispatch:run-ci-env",
      args: run(),
      services: provider({
        GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
        EVAL_REVISION: "refs/pull/7/head",
        GITHUB_RUN_ID: "424242",
        GITHUB_RUN_ATTEMPT: "3",
      }),
      slow: true,
      timeoutMs: cycleLimitMs,
    },
    {
      // A value under the limit is forwarded and left in retained streams.
      name: "dispatch:run-short-token",
      args: run(),
      services: { ...provider({}, shortFake), mode: "token-echo" },
      slow: true,
      timeoutMs: cycleLimitMs,
    },
    {
      // The responder echoes the value on stderr, which is retained redacted.
      name: "dispatch:run-long-token",
      args: run(),
      services: { ...provider({}, longFake), mode: "token-echo" },
      slow: true,
      timeoutMs: cycleLimitMs,
    },
  ];
  if ((options.canSymlink ?? canSymlink)())
    cases.splice(5, 0, {
      // A relative target keeps the link's bytes equal on both sides; the
      // target lies in the sandbox's parent, which disposal removes.
      name: "dispatch:select-symlink-escape",
      args: select("--skills", "alpha", "--model", "m"),
      setup: (sandbox) => {
        writeFileSync(
          path.join(sandbox.root, "..", "outside.txt"),
          "outside\n",
        );
        sandbox.symlink("escape.txt", "../outside.txt");
        sandbox.commitAll("add an escaping link", fixtureDate);
      },
    });
  return cases.map(entry);
}
