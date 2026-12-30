import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "../../../..");
const LEGACY_HOOKS_PATH = ".github/husky/_";
const trackedHooksDir = ".github/husky";
// Only reviewed hooks join this roster; install copies each tracked source from
// `.github/husky/<hook>` into the shared Git directory so checkout files cannot
// supply or alter an active hook between trusted bootstrap runs.
const hookNames = ["pre-commit"];
const launcher = '#!/usr/bin/env sh\n. "$(dirname "$0")/h"';

export interface HooksLayout {
  commonDir: string;
  huskyDir: string;
  hooksDir: string;
  hooksPath: string;
}

export interface InstallHooksOptions {
  env?: NodeJS.ProcessEnv;
  log?: (message: string) => void;
  error?: (message: string) => void;
}

export function resolveHooksLayout(
  repoRoot = root,
  env: NodeJS.ProcessEnv = process.env,
): HooksLayout {
  const result = spawnSync("git", ["rev-parse", "--git-common-dir"], {
    cwd: repoRoot,
    env,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `Cannot locate Git common directory: ${result.stderr.trim()}`,
    );
  }
  const raw = result.stdout.trim();
  if (!raw) {
    throw new Error("Cannot locate Git common directory: empty output.");
  }
  // The main checkout gets a relative path back and a linked worktree an
  // absolute one, and both must yield the same hooksPath. Only the native
  // realpath expands Windows 8.3 short names and restores on-disk casing.
  const commonDir = fs.realpathSync.native(path.resolve(repoRoot, raw));
  const huskyDir = path.join(commonDir, "hooks", "husky");
  const hooksDir = path.join(huskyDir, "_");
  const hooksPath = hooksDir.replaceAll("\\", "/");
  return { commonDir, huskyDir, hooksDir, hooksPath };
}

interface RegularFile {
  bytes: Buffer;
  mode: number;
}

// Reads a regular file through one descriptor so a swap between the type check
// and the read cannot make another file's content count. Windows has no
// O_NOFOLLOW, so a path lstat taken after the open must still name the opened
// file and not be a symbolic link. O_NONBLOCK keeps the open of a named pipe
// with no writer from waiting forever; the type check then rejects it.
function readRegularFile(file: string): RegularFile | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(
      file,
      fs.constants.O_RDONLY |
        (fs.constants.O_NOFOLLOW ?? 0) |
        (fs.constants.O_NONBLOCK ?? 0),
    );
    const opened = fs.fstatSync(fd);
    if (!opened.isFile()) return undefined;
    const bytes = fs.readFileSync(fd);
    const named = fs.lstatSync(file);
    if (
      named.isSymbolicLink() ||
      named.dev !== opened.dev ||
      named.ino !== opened.ino
    )
      return undefined;
    return { bytes, mode: opened.mode };
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// Only the exact launcher text marks a file as ours; anything else in the
// directory may belong to another tool and must survive reinstalls.
function isLauncher(file: string): boolean {
  const existing = readRegularFile(file);
  if (!existing) return false;
  const text = existing.bytes.toString("utf8");
  return text === launcher || text === `${launcher}\n`;
}

function isLegacyGitignore(file: string): boolean {
  const existing = readRegularFile(file);
  if (!existing) return false;
  const text = existing.bytes.toString("utf8");
  return text === "*" || text === "*\n";
}

function isExecutableMode(mode: number): boolean {
  return process.platform === "win32" || (mode & 0o100) !== 0;
}

function isMissing(file: string): boolean {
  try {
    fs.lstatSync(file);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

function isPermissionError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "EACCES" || code === "EPERM" || code === "EROFS";
}

function ensureRealDirectory(dir: string): void {
  try {
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory()) {
      throw new Error(
        `Refusing to install Git hooks through non-directory path: ${dir}`,
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      fs.mkdirSync(dir);
      return;
    }
    throw error;
  }
}

function syncManagedFile(file: string, expected: Buffer, mode: number): void {
  const existing = readRegularFile(file);
  if (
    existing &&
    existing.bytes.equals(expected) &&
    isExecutableMode(existing.mode)
  ) {
    return;
  }
  if (!isMissing(file)) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) {
      throw new Error(`Refusing to overwrite non-regular file at ${file}`);
    }
  }
  fs.writeFileSync(file, expected);
  fs.chmodSync(file, mode);
}

function cleanupLegacyShims(
  repoRoot: string,
  runtimeBytes: Buffer,
  migratedFromLegacy: boolean,
  hooksPath: string,
  warn: (message: string) => void,
): void {
  const legacyDir = path.join(repoRoot, LEGACY_HOOKS_PATH);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(legacyDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (!stat.isDirectory()) {
    if (migratedFromLegacy) {
      warn(
        `${LEGACY_HOOKS_PATH} is not a directory and was left in place; Git hooks now run from ${hooksPath}.`,
      );
    }
    return;
  }
  for (const entry of fs.readdirSync(legacyDir)) {
    const file = path.join(legacyDir, entry);
    if (isLauncher(file)) {
      fs.unlinkSync(file);
    } else if (
      entry === "h" &&
      readRegularFile(file)?.bytes.equals(runtimeBytes)
    ) {
      fs.unlinkSync(file);
    } else if (entry === ".gitignore" && isLegacyGitignore(file)) {
      fs.unlinkSync(file);
    }
  }
  const remaining = fs.readdirSync(legacyDir);
  if (remaining.length === 0) {
    fs.rmdirSync(legacyDir);
  } else if (migratedFromLegacy) {
    warn(
      `${LEGACY_HOOKS_PATH} still contains files from another tool (${remaining.sort().join(", ")}) and was left in place; Git hooks now run from ${hooksPath}.`,
    );
  }
}

export function installHooks(
  required = false,
  repoRoot = root,
  options: InstallHooksOptions = {},
): void {
  const env = options.env ?? process.env;
  const log = options.log ?? console.log;
  const warn = options.error ?? console.error;
  if (env.HUSKY === "0") {
    if (required)
      throw new Error(
        "HUSKY=0 disables Git hooks; unset it before worktree setup.",
      );
    log("HUSKY=0 skip install");
    return;
  }
  const { commonDir, huskyDir, hooksDir, hooksPath } = resolveHooksLayout(
    repoRoot,
    env,
  );
  // Active hook shims and scripts live under the shared Git common directory so
  // tracked checkout files cannot supply or modify them, and linked worktrees
  // share the same trusted installation.
  const current = spawnSync("git", ["config", "--get", "core.hooksPath"], {
    cwd: repoRoot,
    env,
    encoding: "utf8",
  });
  if (current.error) throw current.error;
  if (current.status !== 0 && current.status !== 1)
    throw new Error(`Cannot read Git hook configuration: ${current.stderr}`);
  const previousHooksPath = current.status === 0 ? current.stdout.trim() : "";
  const migratedFromLegacy = previousHooksPath === LEGACY_HOOKS_PATH;
  // Resolve Husky only after skip and configuration checks; bootstrap may have
  // no installed dependencies yet when HUSKY=0 is set.
  const runtime = path.join(
    path.dirname(
      createRequire(path.join(repoRoot, "package.json")).resolve("husky"),
    ),
    "husky",
  );
  const runtimeBytes = fs.readFileSync(runtime);
  const hookSources = new Map<string, Buffer>();
  for (const name of hookNames) {
    const sourceFile = path.join(repoRoot, trackedHooksDir, name);
    const source = readRegularFile(sourceFile);
    if (!source) {
      throw new Error(
        `Cannot read tracked hook source ${trackedHooksDir}/${name}.`,
      );
    }
    hookSources.set(name, source.bytes);
  }
  try {
    ensureRealDirectory(path.join(commonDir, "hooks"));
    ensureRealDirectory(huskyDir);
    ensureRealDirectory(hooksDir);
    syncManagedFile(path.join(hooksDir, "h"), runtimeBytes, 0o755);
    for (const [name, sourceBytes] of hookSources) {
      syncManagedFile(path.join(huskyDir, name), sourceBytes, 0o755);
    }
    // Launchers left by earlier rosters would keep running unreviewed hooks.
    for (const entry of fs.readdirSync(hooksDir)) {
      const file = path.join(hooksDir, entry);
      if (!hookNames.includes(entry) && isLauncher(file)) fs.unlinkSync(file);
    }
    const expectedLauncher = Buffer.from(`${launcher}\n`);
    for (const name of hookNames) {
      const file = path.join(hooksDir, name);
      const existing = readRegularFile(file);
      if (
        existing &&
        existing.bytes.equals(expectedLauncher) &&
        isExecutableMode(existing.mode)
      ) {
        continue;
      }
      if (isMissing(file) || isLauncher(file)) {
        fs.writeFileSync(file, expectedLauncher);
        fs.chmodSync(file, 0o755);
      } else {
        // Another tool owns this hook, so it is kept; setup still succeeds
        // because commits work, only without the repository's checks. The path
        // is built with forward slashes so Windows prints it as Git shows it.
        warn(
          `${hooksPath}/${name} belongs to another tool and was left in place; lint-staged may not run through Husky.`,
        );
      }
    }
  } catch (error) {
    if (isPermissionError(error)) {
      throw new Error(
        `Cannot install Git hooks in ${hooksPath}: ${(error as Error).message}\nRun npm run prepare from a terminal with write access to the repository's shared Git directory, then retry worktree setup.`,
        { cause: error },
      );
    }
    throw error;
  }
  if (previousHooksPath !== hooksPath) {
    const activated = spawnSync(
      "git",
      ["config", "core.hooksPath", hooksPath],
      { cwd: repoRoot, env, encoding: "utf8" },
    );
    if (activated.error) throw activated.error;
    if (activated.status !== 0)
      throw new Error(
        `Cannot activate Git hooks: ${activated.stderr.trim()}\nRun npm run prepare from a terminal with write access to the repository's shared Git configuration, then retry worktree setup.`,
      );
  }
  cleanupLegacyShims(
    repoRoot,
    runtimeBytes,
    migratedFromLegacy,
    hooksPath,
    warn,
  );
}
