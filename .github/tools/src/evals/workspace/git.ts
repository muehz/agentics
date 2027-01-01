import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  constants,
  readFileSync,
  statSync,
  type Stats,
} from "node:fs";
import { mkdir, open, writeFile } from "node:fs/promises";
import path from "node:path";
import { compareBytes, quoteDiagnostic, toLower } from "../encoding/text.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { tempDirectory } from "../provider/temp-directory.ts";
import { readFileBounded } from "../storage/read.ts";
import { openRoot, type Root, type RootedFile } from "../storage/root.ts";
import { removeWorkspaceTree } from "./cleanup.ts";
import {
  canonicalForComparison,
  pathWithin,
  validateBranchName,
} from "./paths.ts";
import { parseFlowBinding } from "./schema.ts";
import {
  deterministicAuthorDate,
  deterministicAuthorEmail,
  deterministicAuthorName,
  maxWorkspaceFileBytes,
  maxWorkspaceUntrackedFileBytes,
  subjectAuthorEmail,
  subjectAuthorName,
  WorkspaceContainmentError,
  type TruncatedTrackedFile,
} from "./types.ts";

export interface GitCommandResult {
  status: number;
  stdout: Buffer;
  stderr: Buffer;
}

export interface BoundedGitResult {
  status: number | null;
  stdout: Buffer;
  stderr: Buffer;
  truncated: boolean;
}

const defaultCaptureTimeoutMs = 30_000;
const maxCaptureStderrBytes = 64 * 1024;

/** Encodes a string as a safely quoted Git configuration value. */
function escapeGitConfigValue(value: string): string {
  return (
    '"' +
    value
      .replaceAll("\\", "\\\\")
      .replaceAll('"', '\\"')
      .replaceAll("\n", "\\n")
      .replaceAll("\t", "\\t")
      .replaceAll("\b", "\\b") +
    '"'
  );
}

/**
 * Builds the isolated gitconfig text written into the workspace's private
 * `home/gitconfig`. Disables remotes/network protocols, host credential
 * helpers, host hooks, and CRLF rewriting.
 */
export function buildIsolatedGitConfig(
  branch: string,
  emptyHooksDir: string,
): string {
  // Git accepts forward slashes on all platforms including Windows.
  const hooks = emptyHooksDir.replaceAll("\\", "/");
  return (
    "[user]\n" +
    `\tname = ${subjectAuthorName}\n` +
    `\temail = ${subjectAuthorEmail}\n` +
    "[init]\n" +
    `\tdefaultBranch = ${escapeGitConfigValue(branch)}\n` +
    "[core]\n" +
    "\tautocrlf = false\n" +
    "\tquotepath = false\n" +
    `\thooksPath = ${escapeGitConfigValue(hooks)}\n` +
    "[protocol]\n" +
    "\tallow = never\n" +
    "[credential]\n" +
    "\thelper =\n"
  );
}

/**
 * Creates the private `home/` directory, empty hooks directory, empty system
 * gitconfig, and isolated global gitconfig for a disposable workspace.
 */
export async function createIsolatedGitHome(
  homeDir: string,
  branch: string,
): Promise<{ gitConfigPath: string; systemConfigPath: string }> {
  const hooksDir = path.join(homeDir, "hooks");
  const gitConfigPath = path.join(homeDir, "gitconfig");
  const systemConfigPath = path.join(homeDir, "system-gitconfig");
  await mkdir(nodeFsPath(hooksDir), { recursive: true, mode: 0o700 });
  await writeFile(
    nodeFsPath(gitConfigPath),
    buildIsolatedGitConfig(branch, hooksDir),
    { mode: 0o600 },
  );
  await writeFile(nodeFsPath(systemConfigPath), "", { mode: 0o600 });
  return { gitConfigPath, systemConfigPath };
}

function isAbsoluteSearchDir(
  entry: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (entry === "") return false;
  if (platform === "win32") {
    return /^[A-Za-z]:[\\/]/.test(entry);
  }
  return entry.startsWith("/");
}

/**
 * Removes empty and relative entries (such as `.`, `""`, `./bin`) from a `PATH`
 * value so engine-invoked Git commands can never resolve a subject-controlled
 * executable from the repository working directory.
 */
export function sanitizeAbsolutePathEnv(
  rawPath: string | undefined,
  platform: NodeJS.Platform = process.platform,
  excludeDirs: readonly string[] = [],
): string {
  if (rawPath === undefined || rawPath === "") return "";
  const delim = platform === "win32" ? ";" : ":";
  const excluded = excludeDirs.map((d) => canonicalForComparison(d));
  const kept: string[] = [];
  for (const segment of rawPath.split(delim)) {
    const cleaned =
      platform === "win32" ? segment.trim().replace(/^"+|"+$/g, "") : segment;
    if (!isAbsoluteSearchDir(cleaned, platform)) continue;
    if (excluded.length > 0) {
      const canon = canonicalForComparison(cleaned);
      if (excluded.some((dir) => pathWithin(canon, dir))) continue;
    }
    kept.push(cleaned);
  }
  return kept.join(delim);
}

function sanitizeEnvPath(
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform,
): { sanitizedEnv: Record<string, string>; pathValue: string } {
  const sanitizedEnv: Record<string, string> = { ...env };
  const pathKey =
    platform === "win32"
      ? (Object.keys(sanitizedEnv).find((k) => k.toUpperCase() === "PATH") ??
        "PATH")
      : "PATH";
  const pathValue = sanitizeAbsolutePathEnv(sanitizedEnv[pathKey], platform);
  sanitizedEnv[pathKey] = pathValue;
  return { sanitizedEnv, pathValue };
}

const trustedGitCache = new Map<string, string>();
const maxTrustedGitCacheEntries = 64;

function isUsableGitExecutable(
  full: string,
  platform: NodeJS.Platform,
): boolean {
  try {
    const st = statSync(nodeFsPath(full));
    if (!st.isFile()) return false;
    if (platform !== "win32") {
      accessSync(nodeFsPath(full), constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves `git` strictly from absolute `PATH` entries (never searching `cwd`
 * or relative `PATH` entries) and refuses any executable located inside
 * `repoDir`.
 */
export function resolveTrustedGitExecutable(
  env: Readonly<Record<string, string>>,
  repoDir?: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const { pathValue } = sanitizeEnvPath(env, platform);
  const repoCanonical =
    repoDir !== undefined ? canonicalForComparison(repoDir) : undefined;
  const cacheKey = `${platform}\0${pathValue}`;
  const cachedFull = trustedGitCache.get(cacheKey);
  if (cachedFull !== undefined) {
    if (isUsableGitExecutable(cachedFull, platform)) {
      if (
        repoCanonical === undefined ||
        !pathWithin(canonicalForComparison(cachedFull), repoCanonical)
      ) {
        trustedGitCache.delete(cacheKey);
        trustedGitCache.set(cacheKey, cachedFull);
        return cachedFull;
      }
    } else {
      trustedGitCache.delete(cacheKey);
    }
  }

  const delim = platform === "win32" ? ";" : ":";
  const dirs = pathValue === "" ? [] : pathValue.split(delim);
  const candidates =
    platform === "win32"
      ? ["git.exe", "git.com", "git.cmd", "git.bat"]
      : ["git"];
  let skippedInRepo = false;

  for (const dir of dirs) {
    if (!isAbsoluteSearchDir(dir, platform)) continue;
    for (const name of candidates) {
      const full = path.join(dir, name);
      if (!isUsableGitExecutable(full, platform)) continue;
      const canon = canonicalForComparison(full);
      if (repoCanonical !== undefined && pathWithin(canon, repoCanonical)) {
        skippedInRepo = true;
        continue;
      }
      if (!skippedInRepo) {
        if (trustedGitCache.size >= maxTrustedGitCacheEntries) {
          trustedGitCache.delete(trustedGitCache.keys().next().value!);
        }
        trustedGitCache.set(cacheKey, full);
      }
      return full;
    }
  }
  throw new WorkspaceContainmentError(
    "could not resolve git executable from absolute PATH entries",
  );
}

/**
 * Returns a strictly isolated environment for engine-invoked `git` commands.
 * Strips host `GIT_*` overrides (such as `GIT_DIR`, `GIT_WORK_TREE`,
 * `GIT_INDEX_FILE`), removes relative/empty `PATH` entries, sets isolated
 * `HOME`/`USERPROFILE`/`XDG_CONFIG_HOME`, isolates global and system gitconfig,
 * and sets `GIT_CEILING_DIRECTORIES` so git never discovers or mutates any
 * host repository.
 */
export function isolatedGitEnv(params: {
  rootDir: string;
  homeDir: string;
  gitConfigPath: string;
  systemConfigPath: string;
  parentEnv?: Readonly<Record<string, string | undefined>>;
  excludePathDirs?: readonly string[];
  commitIdentity?: {
    name: string;
    email: string;
    date: string;
  };
}): Record<string, string> {
  const parent = params.parentEnv ?? process.env;
  const env: Record<string, string> = {};
  const pathKey =
    process.platform === "win32"
      ? (Object.keys(parent).find((k) => k.toUpperCase() === "PATH") ?? "PATH")
      : "PATH";
  let rawPath = parent[pathKey];
  if (rawPath === undefined) {
    const hostPathKey =
      process.platform === "win32"
        ? (Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ??
          "PATH")
        : "PATH";
    rawPath = process.env[hostPathKey];
  }
  if (rawPath !== undefined) {
    env[pathKey] = sanitizeAbsolutePathEnv(rawPath, process.platform, [
      params.rootDir,
      ...(params.excludePathDirs ?? []),
    ]);
  }
  if (process.platform === "win32") {
    const sysRootKey = Object.keys(parent).find(
      (k) => k.toUpperCase() === "SYSTEMROOT",
    );
    env["SYSTEMROOT"] =
      (sysRootKey !== undefined ? parent[sysRootKey] : undefined) ?? "";
    const comspecKey = Object.keys(parent).find(
      (k) => k.toUpperCase() === "COMSPEC",
    );
    if (comspecKey !== undefined && parent[comspecKey] !== undefined) {
      env["COMSPEC"] = parent[comspecKey]!;
    }
  }
  env["HOME"] = params.homeDir;
  env["USERPROFILE"] = params.homeDir;
  env["XDG_CONFIG_HOME"] = params.homeDir;
  env["TMPDIR"] = params.homeDir;
  env["TEMP"] = params.homeDir;
  env["TMP"] = params.homeDir;
  env["LC_ALL"] = "C";
  env["GIT_CONFIG_GLOBAL"] = params.gitConfigPath;
  env["GIT_CONFIG_SYSTEM"] = params.systemConfigPath;
  env["GIT_CONFIG_NOSYSTEM"] = "1";
  env["GIT_ATTR_NOSYSTEM"] = "1";
  env["GIT_CEILING_DIRECTORIES"] = params.rootDir;
  env["GIT_TERMINAL_PROMPT"] = "0";
  const identity = params.commitIdentity ?? {
    name: deterministicAuthorName,
    email: deterministicAuthorEmail,
    date: deterministicAuthorDate,
  };
  env["GIT_AUTHOR_NAME"] = identity.name;
  env["GIT_AUTHOR_EMAIL"] = identity.email;
  env["GIT_AUTHOR_DATE"] = identity.date;
  env["GIT_COMMITTER_NAME"] = identity.name;
  env["GIT_COMMITTER_EMAIL"] = identity.email;
  env["GIT_COMMITTER_DATE"] = identity.date;
  return env;
}

/** Encodes a single `key=value` entry for `GIT_CONFIG_PARAMETERS` (`sq_dequote_to_argv`). */
export function escapeGitConfigParameter(entry: string): string {
  return `'${entry.replaceAll("'", "'\\''")}'`;
}

/**
 * Git-isolation environment overrides injected into the subject provider
 * process so git commands run by the subject cannot read or mutate host
 * `~/.gitconfig`, require no writable global gitconfig file in temp storage,
 * use only variable names free of credential patterns (`*KEY*`, `*SECRET*`,
 * `*TOKEN*`) so Codex's `shell_environment_policy` preserves them, and cannot
 * traverse up to a host `.git` directory.
 *
 * On Windows, `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_SYSTEM` are set to `""`
 * rather than `"/dev/null"` because Git for Windows maps `/dev/null` to `NUL`,
 * which fails `stat` (`unable to access 'NUL': Invalid argument`) inside the
 * elevated Windows sandbox. When `repoDir` is supplied, `safe.directory` is
 * scoped strictly to that disposable repository so restricted sandbox SIDs
 * never hit dubious-ownership refusals.
 */
export function subjectGitEnv(params: {
  rootDir: string;
  repoDir?: string;
  platform?: NodeJS.Platform;
}): Record<string, string> {
  const platform = params.platform ?? process.platform;
  const nullConfig = platform === "win32" ? "" : "/dev/null";
  const configEntries = [
    `user.name=${subjectAuthorName}`,
    `user.email=${subjectAuthorEmail}`,
    "core.autocrlf=false",
    "core.quotepath=false",
    "core.excludesFile=",
    "core.attributesFile=",
    "protocol.allow=never",
    "credential.helper=",
  ];
  if (params.repoDir !== undefined && params.repoDir !== "") {
    configEntries.push(
      `safe.directory=${params.repoDir.replaceAll("\\", "/")}`,
    );
  }
  return {
    GIT_CONFIG_GLOBAL: nullConfig,
    GIT_CONFIG_SYSTEM: nullConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_CONFIG_PARAMETERS: configEntries
      .map(escapeGitConfigParameter)
      .join(" "),
    GIT_CEILING_DIRECTORIES: params.rootDir,
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: subjectAuthorName,
    GIT_AUTHOR_EMAIL: subjectAuthorEmail,
    GIT_COMMITTER_NAME: subjectAuthorName,
    GIT_COMMITTER_EMAIL: subjectAuthorEmail,
  };
}

function parseCoreFileMode(configText: string): boolean | undefined {
  let inCore = false;
  let result: boolean | undefined;
  for (const raw of configText.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith(";")) {
      continue;
    }
    if (trimmed.startsWith("[")) {
      inCore = /^\[\s*core\s*\]\s*(?:[#;].*)?$/i.test(trimmed);
      continue;
    }
    if (!inCore) continue;
    const match = /^filemode\s*=\s*([^\s#;]+)\s*(?:[#;].*)?$/i.exec(trimmed);
    if (match) {
      const val = match[1]!.toLowerCase();
      if (val === "true") result = true;
      else if (val === "false") result = false;
      else return undefined;
    }
  }
  return result;
}

/** Reads the engine-initialized `core.fileMode` boolean from a freshly staged repository. */
export function detectRepoFileMode(
  repoDir: string,
  env: Readonly<Record<string, string>>,
): boolean {
  try {
    const text = readFileSync(
      nodeFsPath(path.join(repoDir, ".git", "config")),
      "utf8",
    );
    const parsed = parseCoreFileMode(text);
    if (parsed !== undefined) return parsed;
  } catch {
    // Fall back to `git config` if `.git/config` cannot be read directly.
  }
  const res = runIsolatedGit(
    repoDir,
    ["config", "--local", "--bool", "--get", "core.filemode"],
    env,
    { allowNonZero: true },
  );
  if (res.status === 0) {
    const val = res.stdout.toString("utf8").trim().toLowerCase();
    if (val === "true") return true;
    if (val === "false") return false;
  }
  return process.platform !== "win32";
}

export interface CaptureGitContext {
  readonly captureRootDir: string;
  readonly repoDir: string;
  readonly homeDir: string;
  readonly gitConfigPath: string;
  readonly systemConfigPath: string;
  readonly gitEnv: Readonly<Record<string, string>>;
  release(): Promise<void>;
}

const captureNameAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function randomCaptureName(): string {
  return (
    "agentics-evals-capture-" +
    Array.from(randomBytes(26), (byte) => captureNameAlphabet[byte & 31]!).join(
      "",
    )
  );
}

/**
 * Builds a brand-new, engine-only capture directory (holding both private
 * `home/` gitconfig and private `repo/` snapshot target) AFTER the subject has
 * exited so no subject-writable file — and no surviving detached subject
 * process racing `workspace.repoDir` — can ever tamper with the config or tree
 * inspected by post-run capture commands.
 */
export async function createCaptureGitContext(params: {
  branch: string;
  parentEnv?: Readonly<Record<string, string | undefined>>;
  excludePathDirs?: readonly string[];
  tempDir?: () => Promise<string>;
}): Promise<CaptureGitContext> {
  const baseTemp = await (params.tempDir ?? tempDirectory)();
  const captureRootDir = path.join(baseTemp, randomCaptureName());
  const homeDir = path.join(captureRootDir, "home");
  const repoDir = path.join(captureRootDir, "repo");

  let released: Promise<void> | undefined;
  const release = (): Promise<void> =>
    (released ??= removeWorkspaceTree(captureRootDir));

  try {
    await mkdir(nodeFsPath(captureRootDir), { recursive: false, mode: 0o700 });
    await mkdir(nodeFsPath(repoDir), { recursive: false, mode: 0o700 });
    const { gitConfigPath, systemConfigPath } = await createIsolatedGitHome(
      homeDir,
      params.branch,
    );
    const gitEnv = isolatedGitEnv({
      rootDir: captureRootDir,
      homeDir,
      gitConfigPath,
      systemConfigPath,
      parentEnv: params.parentEnv,
      ...(params.excludePathDirs !== undefined && {
        excludePathDirs: params.excludePathDirs,
      }),
    });
    const dotGitDir = path.join(repoDir, ".git");
    gitEnv["GIT_DIR"] = dotGitDir;
    gitEnv["GIT_COMMON_DIR"] = dotGitDir;
    gitEnv["GIT_WORK_TREE"] = repoDir;
    // Grade the objects named by the commit even when the snapshot contains local replacements.
    gitEnv["GIT_NO_REPLACE_OBJECTS"] = "1";
    return {
      captureRootDir,
      repoDir,
      homeDir,
      gitConfigPath,
      systemConfigPath,
      gitEnv,
      release,
    };
  } catch (cause) {
    try {
      await release();
    } catch {
      // Preserve primary setup error.
    }
    throw cause;
  }
}

/**
 * Runs a trusted absolute `git` executable against `repoDir` with `shell: false`,
 * a relative-free `PATH`, and `cwd` set to `path.dirname(repoDir)` so no
 * subject-controlled executable inside `repoDir` can ever be resolved or run.
 */
export function runIsolatedGit(
  repoDir: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  options: { allowNonZero?: boolean } = {},
): GitCommandResult {
  const { sanitizedEnv } = sanitizeEnvPath(env);
  const gitExe = resolveTrustedGitExecutable(sanitizedEnv, repoDir);
  const result = spawnSync(gitExe, ["-C", repoDir, ...args], {
    cwd: path.dirname(repoDir),
    env: sanitizedEnv,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    shell: false,
  });
  if (result.error) {
    throw new Error(`git ${args.join(" ")}: ${result.error.message}`, {
      cause: result.error,
    });
  }
  const status = result.status ?? -1;
  const stdout = Buffer.isBuffer(result.stdout)
    ? result.stdout
    : Buffer.from(result.stdout ?? "");
  const stderr = Buffer.isBuffer(result.stderr)
    ? result.stderr
    : Buffer.from(result.stderr ?? "");
  if (!options.allowNonZero && status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (exit ${status}): ${stderr.toString("utf8").trim()}`,
    );
  }
  return { status, stdout, stderr };
}

/**
 * Initializes `repoDir` as a standalone git repository on `branch`, verifies
 * zero remotes, and creates the deterministic initial commit.
 */
export function initGitRepo(
  repoDir: string,
  branch: string,
  commitMessage: string,
  env: Readonly<Record<string, string>>,
  hasInitialFiles: boolean,
): string {
  const init = runIsolatedGit(repoDir, ["init", "-b", branch], env, {
    allowNonZero: true,
  });
  if (init.status !== 0) {
    runIsolatedGit(repoDir, ["init"], env);
    runIsolatedGit(
      repoDir,
      ["symbolic-ref", "HEAD", `refs/heads/${branch}`],
      env,
    );
  }
  // Ensure no remotes exist.
  const remotes = runIsolatedGit(repoDir, ["remote"], env)
    .stdout.toString("utf8")
    .trim();
  if (remotes !== "") {
    throw new Error(
      `disposable workspace unexpectedly contains remotes: ${quoteDiagnostic(remotes)}`,
    );
  }
  if (hasInitialFiles) {
    runIsolatedGit(repoDir, ["add", "--all"], env);
  }
  runIsolatedGit(
    repoDir,
    ["commit", "--allow-empty", "-m", commitMessage, "--no-verify"],
    env,
  );
  return runIsolatedGit(repoDir, ["rev-parse", "HEAD"], env)
    .stdout.toString("utf8")
    .trim();
}

/**
 * Writes `lines` as the whole of `.git/info/exclude`. This is the only place the
 * engine writes a subject-visible `.git` file on a fixture's behalf, and it
 * takes lines, never a path: the target is fixed here, so a bank cannot aim it
 * anywhere else, and `validateWorkspaceRelativePath` still refuses every `.git`
 * path a fixture, snapshot or check names.
 */
export async function seedGitExclude(
  repoDir: string,
  lines: readonly string[],
): Promise<void> {
  const infoDir = path.join(repoDir, ".git", "info");
  await mkdir(nodeFsPath(infoDir), { recursive: true, mode: 0o700 });
  await writeFile(
    nodeFsPath(path.join(infoDir, "exclude")),
    lines.map((line) => `${line}\n`).join(""),
    { mode: 0o644 },
  );
}

/**
 * Creates the workspace's bare remote and publishes `branches` to it with
 * upstream tracking. The push runs on the host against the bare repository's
 * host path, then the remote's URL is rewritten to `containerUrl`, the path the
 * container mounts it at, so the subject only ever sees a path in its sandbox.
 * `head` names the remote's default branch and becomes `<remote>/HEAD`.
 */
export async function createLocalOrigin(params: {
  repoDir: string;
  originDir: string;
  remote: string;
  containerUrl: string;
  branches: readonly string[];
  head: string | undefined;
  env: Readonly<Record<string, string>>;
}): Promise<void> {
  const { repoDir, originDir, remote, branches, head, env } = params;
  await mkdir(nodeFsPath(originDir), { recursive: false, mode: 0o700 });
  runIsolatedGit(originDir, ["init", "--bare"], env);
  if (head !== undefined) {
    runIsolatedGit(
      originDir,
      ["symbolic-ref", "HEAD", `refs/heads/${head}`],
      env,
    );
  }
  runIsolatedGit(
    repoDir,
    ["remote", "add", remote, originDir.replaceAll("\\", "/")],
    env,
  );
  // The isolated config forbids every transport. A local path is the file
  // transport, so allow only that one, and only for these pushes.
  for (const branch of branches) {
    runIsolatedGit(
      repoDir,
      [
        "-c",
        "protocol.file.allow=always",
        "push",
        "--set-upstream",
        remote,
        branch,
      ],
      env,
    );
  }
  if (head !== undefined && branches.includes(head)) {
    runIsolatedGit(repoDir, ["remote", "set-head", remote, head], env);
  }
  runIsolatedGit(
    repoDir,
    ["remote", "set-url", remote, params.containerUrl],
    env,
  );
}

/** Truncates UTF-8 output cleanly at a code-point boundary within `maxBytes`. */
export function boundUtf8(
  raw: Buffer,
  maxBytes: number,
): { text: string; truncated: boolean } {
  if (raw.length <= maxBytes) {
    return { text: raw.toString("utf8"), truncated: false };
  }
  let cut = maxBytes;
  while (cut > 0 && (raw[cut]! & 0xc0) === 0x80) cut--;
  return {
    text: raw.subarray(0, cut).toString("utf8"),
    truncated: true,
  };
}

/** Returns safe `-c` arguments that disable subject-controlled hooks, fsmonitor, attributes/excludes files, pager, ext-diff, submodules, and network protocols. */
export function safeCaptureGitFlags(homeDir: string): string[] {
  const hooks = path.join(homeDir, "hooks").replaceAll("\\", "/");
  return [
    "-c",
    "core.commitGraph=false",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.untrackedCache=false",
    "-c",
    `core.hooksPath=${hooks}`,
    "-c",
    "core.pager=cat",
    "-c",
    "core.quotepath=false",
    "-c",
    "core.autocrlf=false",
    "-c",
    "core.attributesFile=",
    "-c",
    "core.excludesFile=",
    "-c",
    "diff.external=",
    "-c",
    "submodule.recurse=false",
    "-c",
    "protocol.allow=never",
    "-c",
    "credential.helper=",
  ];
}

/**
 * Extracts `[remote "<name>"]` section names from raw `.git/config` bytes
 * without invoking `git`.
 */
function parseGitConfigRemotes(configText: string): string[] {
  const remotes: string[] = [];
  const seen = new Set<string>();
  const remoteHeader = /^\s*\[\s*remote\s+"([^"]+)"\s*\]\s*(?:[#;].*)?$/i;
  for (const raw of configText.split(/\r?\n/)) {
    const match = remoteHeader.exec(raw);
    if (match) {
      const name = match[1]!;
      if (!seen.has(name)) {
        seen.add(name);
        remotes.push(name);
      }
    }
  }
  return remotes;
}

function flowBranch(header: string): string | undefined {
  const match =
    /^\[branch[ \t]+"((?:[^"\\]|\\["\\])+)"\][ \t]*(?:[#;].*)?$/i.exec(header);
  if (!match) return;
  const name = match[1]!.replace(/\\(["\\])/g, "$1");
  if (/["\\\p{Cc}]/u.test(name)) return;
  try {
    return validateBranchName(name);
  } catch {
    return;
  }
}

// Git quotes values containing a slice suffix because an unquoted # begins a comment.
function flowConfigValue(raw: string): string | undefined {
  let value = "",
    quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (!quoted && (c === "#" || c === ";")) break;
    if (c === '"') {
      quoted = !quoted;
      continue;
    }
    if (c === "\\") {
      const escaped = raw[++i];
      if (!quoted || (escaped !== '"' && escaped !== "\\")) return;
      value += escaped;
    } else if (!quoted && (c === " " || c === "\t")) {
      if (!/^[ \t]*(?:[#;].*)?$/.test(raw.slice(i))) return;
      break;
    } else value += c;
  }
  if (quoted) return;
  try {
    parseFlowBinding(value);
    return value;
  } catch {
    return;
  }
}

// A continued value can contain text that looks like another assignment or header.
// Keep its first line (the trailing backslash invalidates a binding), skip the rest.
function* configStarts(config: string): Generator<string> {
  let continued = false;
  let quoted = false;
  for (const raw of config.split(/\r?\n/)) {
    if (!continued) yield raw.replace(/^[ \t]+/, "");
    continued = false;
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i];
      if (c === "\\") {
        if (++i === raw.length) continued = true;
      } else if (c === '"') quoted = !quoted;
      else if (!quoted && (c === "#" || c === ";")) break;
    }
    if (!continued) quoted = false;
  }
}

type FlowBinding = readonly [branch: string, value: string];

function parseFlowConfig(config: string): FlowBinding[] {
  // The CLI rejects repeated bindings on live branches, even identical ones.
  // Replaying only the final value would make a failed flow look valid.
  const bindings: FlowBinding[] = [];
  const invalid = new Set<string>();
  let branch: string | undefined;
  for (const line of configStarts(config)) {
    if (line.startsWith("[")) {
      branch = flowBranch(line);
      continue;
    }
    if (branch === undefined || !/^agentics-flow(?:[ \t=;#]|$)/i.test(line))
      continue;
    const assignment = /^agentics-flow[ \t]*=[ \t]*/i.exec(line);
    const value =
      assignment && flowConfigValue(line.slice(assignment[0].length));
    if (value) bindings.push([branch, value]);
    else invalid.add(branch);
  }
  // A malformed assignment must never leave a usable partial binding.
  return bindings.filter(([name]) => !invalid.has(name));
}

function isNodeNotExist(cause: unknown): boolean {
  const code = (cause as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR" || isNotExist(cause);
}

function buildSafeLocalGitConfig(
  hooks: string,
  fileMode: boolean,
  bindings: readonly FlowBinding[],
): string {
  const branches = Array.from(
    bindings,
    ([name, value]) =>
      `[branch "${name}"]\n\tagentics-flow = ${escapeGitConfigValue(value)}\n`,
  ).join("");
  return (
    "[core]\n" +
    "\trepositoryformatversion = 0\n" +
    `\tfilemode = ${fileMode ? "true" : "false"}\n` +
    "\tbare = false\n" +
    "\tlogallrefupdates = false\n" +
    "\tautocrlf = false\n" +
    "\tquotepath = false\n" +
    "\tfsmonitor = false\n" +
    "\tuntrackedCache = false\n" +
    `\thooksPath = ${escapeGitConfigValue(hooks)}\n` +
    "\tpager = cat\n" +
    "[diff]\n" +
    "\texternal =\n" +
    "[protocol]\n" +
    "\tallow = never\n" +
    "[credential]\n" +
    "\thelper =\n" +
    branches
  );
}

const maxCaptureCopyFiles = 8192;
const maxCaptureCopyFileBytes = 32 * 1024 * 1024; // 32 MiB per file
const maxCaptureCopyTotalBytes = 128 * 1024 * 1024; // 128 MiB total
const maxNestedRootDepth = 16;

async function copyOpenedRegularFile(
  src: RootedFile,
  st: Stats,
  rel: string,
  destPath: string,
  budget: { files: number; totalBytes: number },
  preserveExecBit: boolean,
  buf: Buffer,
  ensureDir: (dir: string) => Promise<void>,
  maxPrefixBytes?: number,
  maxFileBytes = maxCaptureCopyFileBytes,
): Promise<void> {
  budget.files++;
  if (budget.files > maxCaptureCopyFiles) {
    throw new WorkspaceContainmentError(
      `capture snapshot exceeds ${maxCaptureCopyFiles}-file limit`,
    );
  }
  if (!st.isFile()) {
    throw new WorkspaceContainmentError(
      `capture snapshot: ${quoteDiagnostic(rel)} is not a regular file`,
    );
  }
  const perm =
    preserveExecBit && process.platform !== "win32" && (st.mode & 0o111) !== 0
      ? 0o700
      : 0o600;
  await ensureDir(path.dirname(destPath));
  const dest = await open(nodeFsPath(destPath), "w", perm);
  try {
    let fileBytes = 0;
    for (;;) {
      const remainingPrefix =
        maxPrefixBytes !== undefined ? maxPrefixBytes - fileBytes : buf.length;
      if (remainingPrefix <= 0) break;
      const remainingTotal =
        maxPrefixBytes !== undefined
          ? maxCaptureCopyTotalBytes - budget.totalBytes
          : buf.length;
      if (maxPrefixBytes !== undefined && remainingTotal <= 0) break;
      const want = Math.min(buf.length, remainingPrefix, remainingTotal);
      const { bytesRead } = await src.read(buf, 0, want, null);
      if (bytesRead === 0) break;
      fileBytes += bytesRead;
      budget.totalBytes += bytesRead;
      if (maxPrefixBytes === undefined && fileBytes > maxFileBytes) {
        throw new WorkspaceContainmentError(
          `capture snapshot: ${quoteDiagnostic(rel)} exceeds ${maxFileBytes}-byte file limit`,
        );
      }
      if (
        maxPrefixBytes === undefined &&
        budget.totalBytes > maxCaptureCopyTotalBytes
      ) {
        throw new WorkspaceContainmentError(
          `capture snapshot exceeds ${maxCaptureCopyTotalBytes}-byte total limit`,
        );
      }
      await dest.write(buf, 0, bytesRead);
    }
    if (process.platform !== "win32" && perm === 0o700) {
      await dest.chmod(0o700);
    }
  } finally {
    await dest.close();
  }
}

async function copyRegularRootFile(
  root: Root,
  openRel: string,
  logicalRel: string,
  destPath: string,
  budget: { files: number; totalBytes: number },
  preserveExecBit: boolean,
  buf: Buffer,
  ensureDir: (dir: string) => Promise<void>,
  maxPrefixBytes?: number,
  maxFileBytes = maxCaptureCopyFileBytes,
): Promise<void> {
  const src = await root.open(openRel);
  try {
    const st = await src.stat();
    await copyOpenedRegularFile(
      src,
      st,
      logicalRel,
      destPath,
      budget,
      preserveExecBit,
      buf,
      ensureDir,
      maxPrefixBytes,
      maxFileBytes,
    );
  } finally {
    await src.close();
  }
}

/**
 * Looks up stage-0 index entry metadata (mode, object id, and exact blob byte
 * size) from `destRepoDir` without decompressing the blob payload.
 */
function lookupStage0IndexBlobMeta(
  destRepoDir: string,
  relPath: string,
  env: Readonly<Record<string, string>>,
  safeFlags: readonly string[],
): { mode: string; oid: string; bytes: number } | null {
  const stageRes = runIsolatedGit(
    destRepoDir,
    [...safeFlags, "ls-files", "-s", "-z", "--", relPath],
    env,
    { allowNonZero: true },
  );
  if (stageRes.status !== 0) return null;
  const firstEntry = stageRes.stdout.toString("utf8").split("\0")[0] ?? "";
  const match = /^([0-7]{6}) ([0-9a-f]{40,64}) 0\t/.exec(firstEntry);
  if (!match) return null;
  const mode = match[1]!;
  const oid = match[2]!;
  const sizeRes = runIsolatedGit(
    destRepoDir,
    [...safeFlags, "cat-file", "-s", oid],
    env,
    { allowNonZero: true },
  );
  if (sizeRes.status !== 0) return null;
  const bytes = Number.parseInt(sizeRes.stdout.toString("utf8").trim(), 10);
  if (!Number.isSafeInteger(bytes) || bytes < 0) return null;
  return { mode, oid, bytes };
}

/**
 * Streams a Git object blob (`oid`) from `destRepoDir` directly into a SHA-256
 * hash without buffering its full contents in memory.
 */
function streamGitBlobDigest(
  destRepoDir: string,
  oid: string,
  env: Readonly<Record<string, string>>,
  safeFlags: readonly string[],
): Promise<{ sha256: string; bytes: number } | null> {
  const { sanitizedEnv } = sanitizeEnvPath(env);
  const gitExe = resolveTrustedGitExecutable(sanitizedEnv, destRepoDir);
  return new Promise((resolve) => {
    const child = spawn(
      gitExe,
      ["-C", destRepoDir, ...safeFlags, "cat-file", "blob", oid],
      {
        cwd: path.dirname(destRepoDir),
        env: sanitizedEnv,
        windowsHide: true,
        shell: false,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const hash = createHash("sha256");
    let bytes = 0;
    let settled = false;
    const done = (value: { sha256: string; bytes: number } | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore.
      }
      done(null);
    }, defaultCaptureTimeoutMs);
    timer.unref();
    child.stdout!.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      hash.update(chunk);
    });
    child.on("error", () => {
      clearTimeout(timer);
      done(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        done(null);
        return;
      }
      done({ sha256: hash.digest("hex"), bytes });
    });
  });
}

async function streamOpenedFileDigest(
  src: RootedFile,
  st: Stats,
  relPath: string,
  buf: Buffer,
): Promise<{ sha256: string; bytes: number; executable: boolean }> {
  if (!st.isFile()) {
    throw new WorkspaceContainmentError(
      `capture snapshot: ${quoteDiagnostic(relPath)} is not a regular file`,
    );
  }
  const executable = process.platform !== "win32" && (st.mode & 0o111) !== 0;
  const hash = createHash("sha256");
  let bytes = 0;
  for (;;) {
    const { bytesRead } = await src.read(buf, 0, buf.length, null);
    if (bytesRead === 0) break;
    bytes += bytesRead;
    hash.update(buf.subarray(0, bytesRead));
  }
  return { sha256: hash.digest("hex"), bytes, executable };
}

function hasIgnoreRuleLines(filePath: string): boolean {
  try {
    const text = readFileSync(nodeFsPath(filePath), "utf8");
    for (const line of text.split(/\r?\n/)) {
      // Git treats `#` as a comment only at column 0 of the untrimmed line;
      // conservatively treating whitespace-only lines as potential rules is safe.
      if (line !== "" && !line.startsWith("#")) return true;
    }
    return false;
  } catch (cause) {
    return !isNodeNotExist(cause);
  }
}

function addParentPrefixes(relPath: string, target: Set<string>): void {
  let idx = relPath.indexOf("/");
  while (idx !== -1) {
    target.add(relPath.slice(0, idx));
    idx = relPath.indexOf("/", idx + 1);
  }
}

/**
 * Snapshots `sourceRepoDir` into an engine-only `destRepoDir` (never exposed to
 * the subject or any detached subject process) using atomic rooted I/O
 * (`openRoot`), strictly rejecting symlinks, irregular files, `.git` pointer
 * files, `.git/commondir`, and `.git/objects/info/*alternates`.
 *
 * `.git/config`, `.git/config.worktree`, `.git/hooks`, `.git/info/attributes`,
 * `.git/info/grafts`, `.git/shallow`, and `.git/objects/info/commit-graph*`
 * are never copied into `destRepoDir`. Parse remote names and flow bindings
 * in memory. Rebuild local config using only validated bindings and the
 * engine-initialized `core.fileMode` alongside the fixed isolation settings.
 *
 * Ignored untracked files and ignored directories that hold no tracked index
 * entries or declared snapshot/check paths are skipped using the already-copied
 * safe `.git/` and `.gitignore` rules so large ignored build artifacts never
 * abort capture.
 */
export async function snapshotRepoForCapture(
  sourceRepoDir: string,
  destRepoDir: string,
  captureHomeDir: string,
  fileMode = process.platform !== "win32",
  options: {
    captureEnv?: Readonly<Record<string, string>>;
    safeFlags?: readonly string[];
    requiredPaths?: ReadonlySet<string>;
    ignoreCheckPaths?: ReadonlySet<string>;
    maxDiffBytes?: number;
  } = {},
): Promise<{
  remotes: string[];
  truncatedTrackedFiles: TruncatedTrackedFile[];
}> {
  const root = await openRoot(sourceRepoDir);
  try {
    let dotGitInfo;
    try {
      dotGitInfo = await root.lstat(".git");
    } catch (cause) {
      throw new WorkspaceContainmentError(
        "capture: disposable repository missing .git directory",
        { cause },
      );
    }
    if (dotGitInfo.isSymbolicLink() || !dotGitInfo.isDirectory()) {
      throw new WorkspaceContainmentError(
        "capture: .git is not a real directory (possible gitdir escape or symlink)",
      );
    }

    for (const [forbiddenRel, reason] of [
      [".git/commondir", ".git/commondir redirection is forbidden"],
      [
        ".git/objects/info/alternates",
        ".git/objects/info/alternates redirection is forbidden",
      ],
      [
        ".git/objects/info/http-alternates",
        ".git/objects/info/http-alternates redirection is forbidden",
      ],
    ] as const) {
      try {
        await root.lstat(forbiddenRel);
        throw new WorkspaceContainmentError(`capture: ${reason}`);
      } catch (cause) {
        if (cause instanceof WorkspaceContainmentError) throw cause;
        if (!isNodeNotExist(cause)) throw cause;
      }
    }

    // Read one bounded input. A truncated config could hide a later binding override.
    let config = "";
    try {
      const cfgInfo = await root.lstat(".git/config");
      if (cfgInfo.isSymbolicLink() || !cfgInfo.isFile()) {
        throw new WorkspaceContainmentError(
          "capture: .git/config is not a regular file",
        );
      }
      config = (
        await readFileBounded(root, ".git/config", 256 * 1024)
      ).toString("utf8");
    } catch (cause) {
      if (cause instanceof WorkspaceContainmentError) throw cause;
      if (!isNodeNotExist(cause))
        throw new WorkspaceContainmentError(
          "capture: " + (cause as Error).message,
          { cause },
        );
    }
    const remotes = parseGitConfigRemotes(config);

    const budget = { files: 0, totalBytes: 0 };
    const copyBuf = Buffer.allocUnsafe(64 * 1024);
    const createdDirs = new Set<string>([destRepoDir]);
    const ensureDir = async (dirPath: string): Promise<void> => {
      if (createdDirs.has(dirPath)) return;
      await mkdir(nodeFsPath(dirPath), { recursive: true, mode: 0o700 });
      createdDirs.add(dirPath);
    };

    // Pass 1: copy `.git/` first (excluding config/worktree-config/hooks/info-attributes)
    // and write our engine-owned minimal safe `.git/config`.
    const walkDotGit = async (
      dirRoot: Root,
      relPrefix: string,
      relInRoot: string,
      depth: number,
    ): Promise<void> => {
      const entries = [...(await dirRoot.readDir(relInRoot))].sort((a, b) =>
        compareBytes(a.name, b.name),
      );
      for (const entry of entries) {
        const full = `${relPrefix}/${entry.name}`;
        const folded = toLower(full);
        const entryRel =
          relInRoot === "." ? entry.name : `${relInRoot}/${entry.name}`;
        if (folded === ".git/commondir") {
          throw new WorkspaceContainmentError(
            "capture: .git/commondir redirection is forbidden",
          );
        }
        if (
          folded === ".git/objects/info/alternates" ||
          folded === ".git/objects/info/http-alternates"
        ) {
          throw new WorkspaceContainmentError(
            `capture: ${full} redirection is forbidden`,
          );
        }
        if (
          folded === ".git/config" ||
          folded === ".git/config.worktree" ||
          folded === ".git/hooks" ||
          folded === ".git/agentics/locks" ||
          folded === ".git/info/attributes" ||
          folded === ".git/info/grafts" ||
          folded === ".git/shallow" ||
          folded === ".git/objects/info/commit-graph" ||
          folded === ".git/objects/info/commit-graphs"
        ) {
          continue;
        }
        let info;
        try {
          info = await dirRoot.lstat(entryRel);
        } catch (cause) {
          if (isNodeNotExist(cause)) continue;
          throw cause;
        }
        if (info.isSymbolicLink()) {
          throw new WorkspaceContainmentError(
            `capture: symlink ${quoteDiagnostic(full)} is forbidden`,
          );
        }
        if (info.isIrregular()) {
          throw new WorkspaceContainmentError(
            `capture: irregular file ${quoteDiagnostic(full)} is forbidden`,
          );
        }
        const nativeRel =
          process.platform === "win32" ? full.replaceAll("/", "\\") : full;
        const destFull = path.join(destRepoDir, nativeRel);
        if (info.isDirectory()) {
          await ensureDir(destFull);
          if (dirRoot.openRoot && depth < maxNestedRootDepth) {
            const subRoot = await dirRoot.openRoot(entryRel);
            try {
              await walkDotGit(subRoot, full, ".", depth + 1);
            } finally {
              await subRoot.close();
            }
          } else {
            await walkDotGit(dirRoot, full, entryRel, depth + 1);
          }
          continue;
        }
        if (!info.isFile()) {
          throw new WorkspaceContainmentError(
            `capture: non-regular file ${quoteDiagnostic(full)} is forbidden`,
          );
        }
        const maxGitFileBytes = folded.startsWith(".git/agentics/approved/")
          ? maxWorkspaceFileBytes
          : folded.startsWith(".git/objects/")
            ? maxCaptureCopyTotalBytes
            : maxCaptureCopyFileBytes;
        await copyRegularRootFile(
          dirRoot,
          entryRel,
          full,
          destFull,
          budget,
          false,
          copyBuf,
          ensureDir,
          undefined,
          maxGitFileBytes,
        );
      }
    };
    await ensureDir(path.join(destRepoDir, ".git"));
    if (root.openRoot) {
      const dotGitRoot = await root.openRoot(".git");
      try {
        await walkDotGit(dotGitRoot, ".git", ".", 1);
      } finally {
        await dotGitRoot.close();
      }
    } else {
      await walkDotGit(root, ".git", ".git", 1);
    }

    const hooks = path.join(captureHomeDir, "hooks").replaceAll("\\", "/");
    await writeFile(
      nodeFsPath(path.join(destRepoDir, ".git", "config")),
      buildSafeLocalGitConfig(hooks, fileMode, parseFlowConfig(config)),
      { mode: 0o600 },
    );

    // Query tracked index paths from the safe engine-only `.git` copy so we can
    // skip untracked ignored build artifacts without ever running Git on `sourceRepoDir`.
    const trackedPaths = new Set<string>();
    const trackedPrefixes = new Set<string>();
    const canCheckIgnore = options.captureEnv !== undefined;
    const captureEnv = options.captureEnv;
    const safeFlags = options.safeFlags ?? [];
    if (captureEnv !== undefined) {
      const trackedRes = runIsolatedGit(
        destRepoDir,
        [...safeFlags, "ls-files", "-z"],
        captureEnv,
        { allowNonZero: true },
      );
      if (trackedRes.status === 0) {
        for (const rel of trackedRes.stdout.toString("utf8").split("\0")) {
          if (rel === "") continue;
          trackedPaths.add(rel);
          addParentPrefixes(rel, trackedPrefixes);
        }
      }
    }
    const requiredPaths = options.requiredPaths ?? new Set<string>();
    const requiredPrefixes = new Set<string>();
    for (const req of requiredPaths) {
      addParentPrefixes(req, requiredPrefixes);
    }

    const truncatedTrackedFiles: TruncatedTrackedFile[] = [];
    const trackedPrefixCap = Math.min(
      Math.max((options.maxDiffBytes ?? 512 * 1024) + 64 * 1024, 512 * 1024),
      1024 * 1024,
    );
    const excludesDisabled = safeFlags.includes("core.excludesFile=");
    const baseHasIgnoreRules =
      !excludesDisabled ||
      hasIgnoreRuleLines(path.join(destRepoDir, ".git", "info", "exclude"));

    const copyWorkTreeFile = async (
      dirRoot: Root,
      entryRel: string,
      full: string,
      destFull: string,
      isUntrackedNonRequired: boolean,
    ): Promise<"copied" | "skipped-worktree" | "truncated"> => {
      // Open regular files once for both size probing and copying.
      const src = await dirRoot.open(entryRel);
      let srcClosed = false;
      const closeSrc = async () => {
        if (srcClosed) return;
        srcClosed = true;
        await src.close();
      };
      try {
        const st = await src.stat();
        if (!st.isFile()) {
          throw new WorkspaceContainmentError(
            `capture snapshot: ${quoteDiagnostic(full)} is not a regular file`,
          );
        }
        if (
          canCheckIgnore &&
          trackedPaths.has(full) &&
          !requiredPaths.has(full)
        ) {
          const fileSize = Number(st.size);
          const srcExecutable =
            process.platform !== "win32" && (st.mode & 0o111) !== 0;
          if (
            fileSize > maxCaptureCopyFileBytes ||
            budget.totalBytes + fileSize > maxCaptureCopyTotalBytes
          ) {
            const indexMeta = lookupStage0IndexBlobMeta(
              destRepoDir,
              full,
              captureEnv!,
              safeFlags,
            );
            const metaMatches =
              indexMeta !== null &&
              indexMeta.bytes === fileSize &&
              (!fileMode || (indexMeta.mode === "100755") === srcExecutable);
            if (metaMatches) {
              const [srcDigest, indexDigest] = await Promise.all([
                streamOpenedFileDigest(src, st, full, copyBuf),
                streamGitBlobDigest(
                  destRepoDir,
                  indexMeta.oid,
                  captureEnv!,
                  safeFlags,
                ),
              ]);
              const modeMatches =
                !fileMode ||
                (indexMeta.mode === "100755") === srcDigest.executable;
              if (
                indexDigest !== null &&
                indexDigest.bytes === srcDigest.bytes &&
                indexDigest.sha256 === srcDigest.sha256 &&
                modeMatches
              ) {
                runIsolatedGit(
                  destRepoDir,
                  [...safeFlags, "update-index", "--skip-worktree", "--", full],
                  captureEnv!,
                );
                return "skipped-worktree";
              }
              // File handle was consumed by digest streaming; reopen to copy bounded prefix.
              await closeSrc();
              await copyRegularRootFile(
                dirRoot,
                entryRel,
                full,
                destFull,
                budget,
                true,
                copyBuf,
                ensureDir,
                trackedPrefixCap,
              );
              truncatedTrackedFiles.push({ path: full, bytes: fileSize });
              return "truncated";
            }
            await copyOpenedRegularFile(
              src,
              st,
              full,
              destFull,
              budget,
              true,
              copyBuf,
              ensureDir,
              trackedPrefixCap,
            );
            truncatedTrackedFiles.push({ path: full, bytes: fileSize });
            return "truncated";
          }
        }
        // For non-ignored untracked files not referenced by a snapshot/check,
        // copy only the bounded prefix needed by untracked capture (+1 sentinel
        // byte so `truncated: true` is recorded identically without aborting on
        // oversized untracked outputs).
        const maxPrefixBytes = isUntrackedNonRequired
          ? maxWorkspaceUntrackedFileBytes + 1
          : undefined;
        await copyOpenedRegularFile(
          src,
          st,
          full,
          destFull,
          budget,
          true,
          copyBuf,
          ensureDir,
          maxPrefixBytes,
        );
        return "copied";
      } finally {
        await closeSrc();
      }
    };

    // Pass 2: walk working tree top-down, copying `.gitignore` before siblings in
    // each directory so batched `checkGitIgnoredBatch` against `destRepoDir` sees
    // all active ignore rules and skips irrelevant ignored files/directories.
    const walkWorkTree = async (
      dirRoot: Root,
      relPrefix: string,
      relInRoot: string,
      hasIgnoreRules: boolean,
      depth: number,
    ): Promise<void> => {
      const entries = [...(await dirRoot.readDir(relInRoot))].sort((a, b) => {
        if (a.name === ".gitignore" && b.name !== ".gitignore") return -1;
        if (b.name === ".gitignore" && a.name !== ".gitignore") return 1;
        return compareBytes(a.name, b.name);
      });

      let activeIgnoreRules = hasIgnoreRules;
      let startIndex = 0;

      // Process a regular `.gitignore` first with the same tracked-file budget
      // policy so sibling checks in this directory see its active rules.
      if (entries.length > 0 && entries[0]!.name === ".gitignore") {
        const entry = entries[0]!;
        const full =
          relPrefix === "." ? entry.name : `${relPrefix}/${entry.name}`;
        const entryRel =
          relInRoot === "." ? entry.name : `${relInRoot}/${entry.name}`;
        let info;
        try {
          info = await dirRoot.lstat(entryRel);
        } catch (cause) {
          if (!isNodeNotExist(cause)) throw cause;
        }
        if (info === undefined) {
          startIndex = 1;
        } else if (
          !info.isSymbolicLink() &&
          !info.isIrregular() &&
          info.isFile()
        ) {
          startIndex = 1;
          const nativeRel =
            process.platform === "win32" ? full.replaceAll("/", "\\") : full;
          const destFull = path.join(destRepoDir, nativeRel);
          const outcome = await copyWorkTreeFile(
            dirRoot,
            entryRel,
            full,
            destFull,
            false,
          );
          if (
            !activeIgnoreRules &&
            (outcome !== "copied" || hasIgnoreRuleLines(destFull))
          ) {
            activeIgnoreRules = true;
          }
        }
      }

      const inspected: {
        entry: { name: string; isDirectory: boolean };
        full: string;
        entryRel: string;
        info: Awaited<ReturnType<Root["lstat"]>>;
      }[] = [];
      for (let i = startIndex; i < entries.length; i++) {
        const entry = entries[i]!;
        const full =
          relPrefix === "." ? entry.name : `${relPrefix}/${entry.name}`;
        if (full === ".git") continue;
        const entryRel =
          relInRoot === "." ? entry.name : `${relInRoot}/${entry.name}`;
        let info;
        try {
          info = await dirRoot.lstat(entryRel);
        } catch (cause) {
          if (isNodeNotExist(cause)) continue;
          throw cause;
        }
        inspected.push({ entry, full, entryRel, info });
      }

      let ignoredSet: Set<string> | undefined;
      if (canCheckIgnore && activeIgnoreRules) {
        const candidates: string[] = [];
        for (const { entry, full, info } of inspected) {
          if (info.isSymbolicLink() || info.isIrregular()) continue;
          if (info.isDirectory()) {
            if (!trackedPrefixes.has(full) && !requiredPrefixes.has(full)) {
              candidates.push(`${full}/`);
            }
          } else if (info.isFile()) {
            if (
              entry.name !== ".gitignore" &&
              !trackedPaths.has(full) &&
              !requiredPaths.has(full)
            ) {
              candidates.push(full);
            }
          }
        }
        if (candidates.length > 0) {
          ignoredSet = checkGitIgnoredBatch(
            destRepoDir,
            candidates,
            captureEnv!,
            safeFlags,
          );
        }
      }

      for (const { entry, full, entryRel, info } of inspected) {
        if (info.isSymbolicLink()) {
          throw new WorkspaceContainmentError(
            `capture: symlink ${quoteDiagnostic(full)} is forbidden`,
          );
        }
        if (info.isIrregular()) {
          throw new WorkspaceContainmentError(
            `capture: irregular file ${quoteDiagnostic(full)} is forbidden`,
          );
        }
        const nativeRel =
          process.platform === "win32" ? full.replaceAll("/", "\\") : full;
        const destFull = path.join(destRepoDir, nativeRel);
        if (info.isDirectory()) {
          const isIgnoredDir =
            canCheckIgnore &&
            activeIgnoreRules &&
            !trackedPrefixes.has(full) &&
            !requiredPrefixes.has(full) &&
            ignoredSet?.has(`${full}/`) === true;
          if (isIgnoredDir) {
            // Preserve the directory itself when a declared check/snapshot targets
            // it directly (for example `file-absent build`), while still skipping
            // ignored payloads inside it.
            if (requiredPaths.has(full)) {
              await ensureDir(destFull);
            }
            continue;
          }
          await ensureDir(destFull);
          if (dirRoot.openRoot && depth < maxNestedRootDepth) {
            const subRoot = await dirRoot.openRoot(entryRel);
            try {
              await walkWorkTree(
                subRoot,
                full,
                ".",
                activeIgnoreRules,
                depth + 1,
              );
            } finally {
              await subRoot.close();
            }
          } else {
            await walkWorkTree(
              dirRoot,
              full,
              entryRel,
              activeIgnoreRules,
              depth + 1,
            );
          }
          continue;
        }
        if (!info.isFile()) {
          throw new WorkspaceContainmentError(
            `capture: non-regular file ${quoteDiagnostic(full)} is forbidden`,
          );
        }
        const isUntrackedNonRequired =
          entry.name !== ".gitignore" &&
          !trackedPaths.has(full) &&
          !requiredPaths.has(full);
        if (
          canCheckIgnore &&
          activeIgnoreRules &&
          isUntrackedNonRequired &&
          ignoredSet?.has(full) === true
        ) {
          continue;
        }
        await copyWorkTreeFile(
          dirRoot,
          entryRel,
          full,
          destFull,
          isUntrackedNonRequired,
        );
      }
    };
    await walkWorkTree(root, ".", ".", baseHasIgnoreRules, 0);

    // Preserve empty directory nodes for existing directory targets of `git-ignored`
    // checks so directory-only `.gitignore` rules (e.g. `build/`) match identically
    // in `destRepoDir` without copying ignored file payloads inside them.
    if (options.ignoreCheckPaths !== undefined) {
      for (const target of options.ignoreCheckPaths) {
        const parts = target.split("/");
        let current = "";
        let lastInfo: Awaited<ReturnType<Root["lstat"]>> | null = null;
        for (const part of parts) {
          current = current === "" ? part : `${current}/${part}`;
          let compInfo;
          try {
            compInfo = await root.lstat(current);
          } catch (cause) {
            if (isNodeNotExist(cause)) {
              lastInfo = null;
              break;
            }
            throw cause;
          }
          if (compInfo.isSymbolicLink()) {
            throw new WorkspaceContainmentError(
              `capture: symlink ${quoteDiagnostic(current)} is forbidden`,
            );
          }
          if (compInfo.isIrregular()) {
            throw new WorkspaceContainmentError(
              `capture: irregular file ${quoteDiagnostic(current)} is forbidden`,
            );
          }
          lastInfo = compInfo;
        }
        if (lastInfo !== null && lastInfo.isDirectory()) {
          const nativeRel =
            process.platform === "win32"
              ? target.replaceAll("/", "\\")
              : target;
          await mkdir(nodeFsPath(path.join(destRepoDir, nativeRel)), {
            recursive: true,
            mode: 0o700,
          });
        }
      }
    }

    return { remotes, truncatedTrackedFiles };
  } finally {
    await root.close();
  }
}

/**
 * Runs git inside `repoDir` streaming stdout up to `maxBytes` so arbitrarily
 * large diffs or status output report `truncated: true` instead of throwing
 * `ENOBUFS`. Also enforces a bounded timeout so capture cannot hang.
 */
export function runIsolatedGitBounded(
  repoDir: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  options: {
    maxBytes: number;
    allowNonZero?: boolean;
    timeoutMs?: number;
  },
): Promise<BoundedGitResult> {
  const { maxBytes, allowNonZero = false } = options;
  const timeoutMs = options.timeoutMs ?? defaultCaptureTimeoutMs;
  const { sanitizedEnv } = sanitizeEnvPath(env);
  const gitExe = resolveTrustedGitExecutable(sanitizedEnv, repoDir);
  return new Promise((resolve, reject) => {
    const child = spawn(gitExe, ["-C", repoDir, ...args], {
      cwd: path.dirname(repoDir),
      env: sanitizedEnv,
      windowsHide: true,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const outChunks: Buffer[] = [];
    let outBytes = 0;
    let truncated = false;
    const errChunks: Buffer[] = [];
    let errBytes = 0;
    let timedOut = false;
    let settled = false;

    const killChild = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore if already exited.
      }
      const force = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Ignore if already exited.
        }
      }, 1000);
      force.unref();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, timeoutMs);
    timer.unref();

    const finish = (err: Error | null, result?: BoundedGitResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(result!);
    };

    child.stdout!.on("data", (chunk: Buffer) => {
      if (truncated) return;
      const remaining = maxBytes - outBytes;
      if (chunk.length > remaining) {
        if (remaining > 0) {
          outChunks.push(chunk.subarray(0, remaining));
          outBytes += remaining;
        }
        truncated = true;
        child.stdout!.destroy();
        killChild();
        return;
      }
      outChunks.push(chunk);
      outBytes += chunk.length;
    });

    child.stderr!.on("data", (chunk: Buffer) => {
      const remaining = maxCaptureStderrBytes - errBytes;
      if (remaining <= 0) return;
      const slice =
        chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      errChunks.push(slice);
      errBytes += slice.length;
    });

    child.on("error", (error) => {
      finish(
        new Error(`git ${args.join(" ")}: ${error.message}`, { cause: error }),
      );
    });

    child.on("close", (code) => {
      const stdout = Buffer.concat(outChunks);
      const stderr = Buffer.concat(errChunks);
      if (timedOut) {
        finish(
          new Error(`git ${args.join(" ")} timed out after ${timeoutMs}ms`),
        );
        return;
      }
      if (truncated) {
        finish(null, { status: code, stdout, stderr, truncated: true });
        return;
      }
      if (!allowNonZero && code !== 0) {
        finish(
          new Error(
            `git ${args.join(" ")} failed (exit ${code}): ${stderr.toString("utf8").trim()}`,
          ),
        );
        return;
      }
      finish(null, { status: code, stdout, stderr, truncated: false });
    });
  });
}

/** Returns the subset of `relPaths` ignored according to the temp repo's `.gitignore` rules. */
export function checkGitIgnoredBatch(
  repoDir: string,
  relPaths: readonly string[],
  env: Readonly<Record<string, string>>,
  extraFlags: readonly string[] = [],
): Set<string> {
  if (relPaths.length === 0) return new Set();
  const { sanitizedEnv } = sanitizeEnvPath(env);
  const gitExe = resolveTrustedGitExecutable(sanitizedEnv, repoDir);
  const input = Buffer.from(relPaths.join("\0") + "\0", "utf8");
  const result = spawnSync(
    gitExe,
    ["-C", repoDir, ...extraFlags, "check-ignore", "--stdin", "-z"],
    {
      cwd: path.dirname(repoDir),
      env: sanitizedEnv,
      input,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      shell: false,
    },
  );
  if (result.error) {
    throw new Error(`git check-ignore --stdin -z: ${result.error.message}`, {
      cause: result.error,
    });
  }
  const status = result.status ?? -1;
  if (status === 1) return new Set();
  const stdout = Buffer.isBuffer(result.stdout)
    ? result.stdout
    : Buffer.from(result.stdout ?? "");
  if (status === 0) {
    const ignored = new Set<string>();
    for (const item of stdout.toString("utf8").split("\0")) {
      if (item !== "") ignored.add(item);
    }
    return ignored;
  }
  const stderr = Buffer.isBuffer(result.stderr)
    ? result.stderr
    : Buffer.from(result.stderr ?? "");
  throw new Error(
    `git check-ignore --stdin -z failed (exit ${status}): ${stderr.toString("utf8").trim()}`,
  );
}
