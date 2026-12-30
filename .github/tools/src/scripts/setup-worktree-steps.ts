import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import path from "node:path";
import { parseRange, satisfies } from "./node-range.ts";
import { resolveHooksLayout, type HooksLayout } from "./install-hooks-core.ts";

const defaultRoot = path.resolve(import.meta.dirname, "../../../..");

export interface SetupWorktreeOptions {
  root?: string;
  env?: NodeJS.ProcessEnv;
  nodeVersion?: string;
  platform?: NodeJS.Platform;
  spawn?: (
    command: string,
    args: string[],
    options: { cwd: string; stdio: "pipe" | "inherit"; encoding: "utf8" },
  ) => Pick<
    SpawnSyncReturns<string>,
    "error" | "status" | "signal" | "stdout" | "stderr"
  >;
  resolveLayout?: (repoRoot: string, env?: NodeJS.ProcessEnv) => HooksLayout;
  access?: (file: string, mode: number) => void;
  log?: (message: string) => void;
  error?: (message: string) => void;
}

// The install command needs one concrete version, so engines.npm is limited
// to a single >=X.Y.Z floor.
function npmFloor(range: string): string {
  const parts = parseRange(range);
  const [only] = parts;
  if (parts.length !== 1 || only?.operator !== ">=")
    throw new Error(`Unsupported npm range "${range}": use >=X.Y.Z`);
  return only.minimum.join(".");
}

export function setupWorktree(options: SetupWorktreeOptions = {}): number {
  const root = options.root ?? defaultRoot;
  const env = options.env ?? process.env;
  const nodeVersion = options.nodeVersion ?? process.versions.node;
  const platform = options.platform ?? process.platform;
  const spawnCommand =
    options.spawn ??
    ((command, args, spawnOptions) =>
      spawnSync(command, args, { ...spawnOptions, env }));
  const resolveLayout = options.resolveLayout ?? resolveHooksLayout;
  const access = options.access ?? accessSync;
  const log = options.log ?? console.log;
  const logError = options.error ?? console.error;

  const run = (
    command: string,
    args: string[],
    cwd = root,
    capture = false,
  ): string | undefined => {
    const result = spawnCommand(command, args, {
      cwd,
      stdio: capture ? "pipe" : "inherit",
      encoding: "utf8",
    });
    if (result.error)
      throw new Error(`Cannot run ${command}: ${result.error.message}`);
    if (result.status !== 0)
      throw new Error(
        `${command} failed (${result.signal || result.status}). ${result.stderr || ""}`,
      );
    return result.stdout?.trim();
  };

  const npm = (args: string[], capture = false): string | undefined => {
    // npm.cmd needs cmd.exe on Windows. Only fixed commands enter the shell;
    // the checkout path is passed as cwd, so spaces need no shell quoting.
    if (platform === "win32")
      return run(
        "cmd.exe",
        ["/d", "/s", "/c", `npm.cmd ${args.join(" ")}`],
        root,
        capture,
      );
    return run("npm", args, root, capture);
  };

  try {
    // This is the checked-in manifest, whose engine field is validated by the
    // repository conformance suite; it is not an external payload.
    const manifest: { engines: { node: string; npm: string } } = JSON.parse(
      readFileSync(path.join(root, "package.json"), "utf8"),
    );
    const required = manifest.engines.node;
    if (!satisfies(required, nodeVersion))
      throw new Error(`Node ${required} required; found ${nodeVersion}`);
    run("git", ["--version"]);
    // Checked before any download or install so an old npm changes nothing.
    const npmVersion = npm(["--version"], true) ?? "";
    if (!/^\d+\.\d+\.\d+$/.test(npmVersion))
      throw new Error(`npm --version printed "${npmVersion}", not a version`);
    if (!satisfies(manifest.engines.npm, npmVersion))
      throw new Error(
        `npm ${manifest.engines.npm} required; found ${npmVersion}\n` +
          `Upgrade it with: npm install --global npm@${npmFloor(manifest.engines.npm)}`,
      );
    for (const module of ["hooks/go"]) {
      log(`Preparing ${module}`);
      // Run inside each module so Go selects its toolchain from go.mod.
      run("go", ["mod", "download"], path.join(root, module));
    }
    log("Installing pinned development tools and Git hooks");
    // Explicit installation prevents npm's ignore-scripts setting from silently
    // skipping hook activation and preserves configuration failures.
    npm(["ci", "--include=dev", "--ignore-scripts"]);
    run(process.execPath, [
      ".github/tools/src/scripts/install-hooks.ts",
      "--required",
    ]);
    const { hooksDir, hooksPath } = resolveLayout(root, env);
    access(
      path.join(hooksDir, "pre-commit"),
      platform === "win32" ? constants.F_OK : constants.X_OK,
    );
    if (
      run("git", ["config", "--get", "core.hooksPath"], root, true) !==
      hooksPath
    )
      throw new Error(
        "Git hooks were not activated. Check HUSKY and npm ignore-scripts settings.",
      );
    log("Agentics worktree dependencies and Git hooks are ready.");
    log("For full conformance, run: npm run plugin:validate");
    return 0;
  } catch (error) {
    logError(
      `Setup failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    logError("Check the prerequisites in CONTRIBUTING.md, then retry.");
    return 1;
  }
}
