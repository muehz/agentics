#!/usr/bin/env node
// Reports CI manifest checks and replays capability discovery for the reviewed Copilot CLI and Codex pins.
// Run `node .github/tools/src/scripts/ci-provider-native.ts qualify` on offline Ubuntu 24.04 x64
// with the native executables from the pinned packages on PATH. This script never installs providers.

import {
  spawnSync,
  type SpawnSyncOptionsWithStringEncoding,
} from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  appendFileSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

interface Validator {
  command: "validate";
  validManifest: Record<string, unknown>;
  rejectionStderr: string;
}

interface CapabilityReview {
  version: string;
  sha256: string;
  status: string;
  pluginCommands: readonly string[];
  validator?: Validator;
}

/** An exact provider package and its independently reviewed native executable. */
export interface CapabilityPin {
  provider: "copilot" | "codex";
  version: string;
  package: string;
  sha256: string;
  review?: CapabilityReview;
}

/** The terminal outcome and captured streams from one offline discovery command. */
export interface ProbeResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
  signal?: NodeJS.Signals | null;
}

/** Reviewed inventories from `plugin --help` on the exact npm Linux x64 binaries on Ubuntu 24.04. */
export const providerCapabilityPins = [
  {
    provider: "copilot",
    version: "1.0.124",
    package: "@github/copilot-linux-x64@1.0.124",
    sha256: "c445bf04404990b961730cd8ffad536d97c71b67aa446aa63425be4db2563596",
    review: {
      version: "1.0.124",
      sha256:
        "c445bf04404990b961730cd8ffad536d97c71b67aa446aa63425be4db2563596",
      status: "unsupported",
      pluginCommands: [
        "install",
        "uninstall",
        "update",
        "list",
        "enable",
        "disable",
        "marketplace",
      ],
    },
  },
  {
    provider: "codex",
    version: "0.167.0",
    package: "@openai/codex@0.167.0-linux-x64",
    sha256: "cdcb45aaa01d0f14e298985e09465aebccd47f64ecd298aea44814af7b62bbda",
    review: {
      version: "0.167.0",
      sha256:
        "cdcb45aaa01d0f14e298985e09465aebccd47f64ecd298aea44814af7b62bbda",
      status: "unsupported",
      pluginCommands: ["add", "list", "marketplace", "remove", "help"],
    },
  },
] as const satisfies readonly CapabilityPin[];

const copilotUpdateNotice = "Run 'copilot update' to check for updates.";

function checkedOutput(args: readonly string[], result: ProbeResult): string {
  if (result.error || result.signal || result.status !== 0) {
    const reason =
      result.error?.message ?? result.signal ?? `exit ${result.status}`;
    throw new Error(`${args.join(" ")} probe failed (${reason})`);
  }
  return result.stdout.trim();
}

function discoverPluginCommands(
  provider: CapabilityPin["provider"],
  help: string,
): string[] {
  const usage = {
    copilot: "Usage: copilot plugin <COMMAND>",
    codex: "Usage: codex plugin [OPTIONS] <COMMAND>",
  };
  const lines = help.split(/\r?\n/);
  const commandsStart = lines.indexOf("Commands:");
  const optionsStart = lines.indexOf("Options:");
  if (
    !lines.includes(usage[provider]) ||
    commandsStart < 0 ||
    optionsStart <= commandsStart + 1
  ) {
    throw new Error("inconclusive plugin --help output");
  }
  return lines
    .slice(commandsStart + 1, optionsStart)
    .filter((line) => line.trim())
    .map((line) => {
      const command = /^ {2}([a-z][a-z-]*) {2,}\S/.exec(line)?.[1];
      if (!command)
        throw new Error("inconclusive plugin --help command inventory");
      return command;
    });
}

function reviewedCapability(pin: CapabilityPin): CapabilityReview {
  const review = pin.review;
  if (!review?.version || !review.sha256 || !review.pluginCommands?.length) {
    throw new Error("missing capability review");
  }
  if (review.version !== pin.version || review.sha256 !== pin.sha256) {
    throw new Error("conflicting capability review");
  }
  if (review.status === "unsupported") {
    if (review.validator || review.pluginCommands.includes("validate"))
      throw new Error("conflicting capability review");
    return review;
  }
  if (
    review.status !== "enabled" ||
    review.validator?.command !== "validate" ||
    !review.pluginCommands.includes(review.validator.command) ||
    !review.validator.validManifest ||
    !review.validator.rejectionStderr?.trim()
  )
    throw new Error("capability status has no reviewed controls");
  return review;
}

type Probe = (args: readonly string[]) => ProbeResult;

function checkControls(
  provider: CapabilityPin["provider"],
  validator: Validator,
  run: Probe,
): void {
  const root = mkdtempSync(path.join(os.tmpdir(), "agentics-plugin-control-"));
  try {
    const dir = path.join(
      root,
      provider === "copilot" ? ".github/plugin" : ".codex-plugin",
    );
    mkdirSync(dir, { recursive: true });
    const manifest = path.join(dir, "plugin.json");
    const args = ["plugin", validator.command, root];
    writeFileSync(manifest, JSON.stringify(validator.validManifest));
    checkedOutput(["valid control"], run(args));
    writeFileSync(manifest, "{");
    const rejected = run(args);
    if (
      rejected.error ||
      rejected.signal ||
      rejected.status !== 1 ||
      rejected.stderr.trim() !== validator.rejectionStderr
    )
      throw new Error("expected malformed control rejection");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Replays discovery and any reviewed controls with a probe bound to the verified executable. */
export function qualifyProvider(
  pin: CapabilityPin,
  run: Probe,
): {
  status: "unsupported" | "qualified";
  version: string;
  pluginCommands: string[];
} {
  const review = reviewedCapability(pin);

  const versionArgs = ["--version"];
  const versionResult = run(versionArgs);
  const actualVersion = checkedOutput(versionArgs, versionResult);
  const versionLines = actualVersion.split(/\r?\n/);
  const stderr = versionResult.stderr.trim();
  const expected =
    pin.provider === "copilot"
      ? `GitHub Copilot CLI ${pin.version}.`
      : `codex-cli ${pin.version}`;
  const expectedNotice = pin.provider === "copilot" ? copilotUpdateNotice : "";
  const notice = [...versionLines.slice(1), stderr].filter(Boolean).join("\n");
  if (versionLines[0] !== expected || (notice && notice !== expectedNotice)) {
    throw new Error(`expected exact version ${pin.version} from --version`);
  }

  const helpArgs = ["plugin", "--help"];
  const helpResult = run(helpArgs);
  const help = checkedOutput(helpArgs, helpResult);
  if (helpResult.stderr.trim())
    throw new Error("inconclusive plugin --help output on stderr");
  const pluginCommands = discoverPluginCommands(pin.provider, help);
  if (!isDeepStrictEqual(pluginCommands, review.pluginCommands)) {
    throw new Error(
      `plugin --help command inventory differs from review (${pluginCommands.join(", ")})`,
    );
  }
  if (review.validator) {
    checkControls(pin.provider, review.validator, run);
    return { status: "qualified", version: pin.version, pluginCommands };
  }
  return { status: "unsupported", version: pin.version, pluginCommands };
}

function verifiedBinary(
  pin: CapabilityPin,
  searchPath: readonly string[],
): string {
  for (const directory of searchPath) {
    const file = path.join(directory, pin.provider);
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
    } catch (error) {
      if (
        ["ENOENT", "ENOTDIR", "EACCES"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        continue;
      throw error;
    }
    const binary = realpathSync(file);
    const sha256 = createHash("sha256")
      .update(readFileSync(binary))
      .digest("hex");
    if (sha256 !== pin.sha256)
      throw new Error(`executable checksum differs from ${pin.package}`);
    return binary;
  }
  throw new Error(`missing ${pin.package} executable on PATH`);
}

interface ProviderOptions {
  searchPath?: readonly string[];
  spawn?: (
    binary: string,
    args: readonly string[],
    options: SpawnSyncOptionsWithStringEncoding,
  ) => ProbeResult;
}

function withVerifiedProvider<T>(
  pin: CapabilityPin,
  options: ProviderOptions,
  check: (run: Probe) => T,
): T {
  const searchPath =
    options.searchPath ??
    (process.env.PATH ?? "").split(path.delimiter).filter(path.isAbsolute);
  const binary = verifiedBinary(pin, searchPath);
  const spawn = options.spawn ?? spawnSync;
  const home = mkdtempSync(
    path.join(os.tmpdir(), `agentics-${pin.provider}-qualify-`),
  );
  try {
    const env = {
      HOME: home,
      PATH: path.dirname(binary),
      XDG_CONFIG_HOME: path.join(home, "config"),
      XDG_CACHE_HOME: path.join(home, "cache"),
      XDG_DATA_HOME: path.join(home, "data"),
      XDG_STATE_HOME: path.join(home, "state"),
      CODEX_HOME: path.join(home, "codex"),
      COPILOT_HOME: path.join(home, "copilot"),
      COPILOT_CACHE_HOME: path.join(home, "copilot-cache"),
      TMPDIR: path.join(home, "tmp"),
      LANG: "C.UTF-8",
      NO_COLOR: "1",
      CI: "true",
    };
    for (const directory of [env.CODEX_HOME, env.COPILOT_HOME, env.TMPDIR]) {
      mkdirSync(directory);
    }
    return check((args) =>
      spawn(binary, args, {
        cwd: home,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 15_000,
      }),
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** Reports an unsupported review without installation. Enabled checks throw on any verification failure. */
export function checkProvider(
  pin: CapabilityPin,
  repoRoot: string,
  options: ProviderOptions = {},
): { status: "unsupported" | "passed"; version: string } {
  const { validator } = reviewedCapability(pin);
  if (!validator) return { status: "unsupported", version: pin.version };
  return withVerifiedProvider(pin, options, (run) => {
    qualifyProvider(pin, run);
    // Keep the provider's working directory in its disposable home. Resolve plugin references from the checkout.
    checkedOutput(
      ["checkout validation"],
      run(["plugin", validator.command, path.resolve(repoRoot)]),
    );
    return { status: "passed", version: pin.version };
  });
}

function report(): number {
  const outcome = process.env.AGX_CI_MANIFEST_OUTCOME ?? "";
  const repository = ["success", "failure", "skipped", "cancelled"].includes(
    outcome,
  )
    ? outcome
    : "unknown";
  const lines = [
    "## Manifest validation",
    "",
    `- Repository manifest rules: ${repository}`,
  ];
  let failed = repository !== "success";
  for (const pin of providerCapabilityPins) {
    const label = `${pin.provider} ${pin.version} native validation`;
    let status: "unsupported" | "passed" | "failed";
    try {
      status = checkProvider(pin, process.cwd()).status;
    } catch (error) {
      status = "failed";
      failed = true;
      console.error(`${label} failed: ${(error as Error).message}`);
    }
    lines.push(`- ${label} ${status}`);
  }
  const summary = lines.join("\n") + "\n";
  console.log(summary.trimEnd());
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary, "utf8");
  return failed ? 1 : 0;
}

function qualify(): number {
  const osRelease =
    process.platform === "linux" && process.arch === "x64"
      ? readFileSync("/etc/os-release", "utf8")
      : "";
  if (
    !/^ID=(?:ubuntu|"ubuntu")$/m.test(osRelease) ||
    !/^VERSION_ID=(?:24\.04|"24\.04")$/m.test(osRelease)
  ) {
    console.error("qualification requires Ubuntu 24.04 x64");
    return 1;
  }
  let exitCode = 0;
  for (const pin of providerCapabilityPins) {
    const label = `${pin.provider} ${pin.version}`;
    try {
      const result = withVerifiedProvider(pin, {}, (run) =>
        qualifyProvider(pin, run),
      );
      console.log(
        `${label} native validation ${result.status} (${pin.package}, Ubuntu 24.04 x64, plugin --help commands: ${result.pluginCommands.join(", ")})`,
      );
    } catch (error) {
      console.error(
        `${label} qualification failed: ${(error as Error).message}`,
      );
      exitCode = 1;
    }
  }
  return exitCode;
}

function main(argv: readonly string[]): number {
  if (argv.length === 1) {
    if (argv[0] === "check") return report();
    if (argv[0] === "qualify") return qualify();
  }
  console.error("usage: ci-provider-native.ts check | qualify");
  return 2;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
