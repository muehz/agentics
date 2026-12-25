import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fchmodSync,
  fstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { release, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SnapshotError,
  snapshotLimits,
  snapshotResponse,
  type SnapshotEntry,
  type SnapshotLimits,
} from "./snapshot-contract.ts";

const helperSource = fileURLToPath(
  new URL("./native/snapshot-darwin.c", import.meta.url),
);
const defaultCompiler = "/usr/bin/clang";
const baseCompilerFlags = [
  "-std=c11",
  "-O2",
  "-Wall",
  "-Wextra",
  "-fstack-protector-strong",
  "-D_FORTIFY_SOURCE=2",
] as const;
// A fixed compile budget keeps a stuck toolchain from consuming the whole deadline.
const buildBudgetMs = 60_000;

/** A compiled helper and the private directory that holds it. */
export interface SnapshotHelper {
  readonly path: string;
  dispose(): void;
}

interface DarwinToolchainState {
  readonly developer: string;
  readonly available: boolean;
}

// Memoized per DEVELOPER_DIR so repeated capability checks and cache-key builds
// do not spawn xcode-select on every call.
const toolchainByDeveloperDir = new Map<string, DarwinToolchainState>();

function resolveDarwinToolchain(): DarwinToolchainState {
  if (process.platform !== "darwin" || !["arm64", "x64"].includes(process.arch))
    return { developer: "", available: false };
  const key = process.env.DEVELOPER_DIR ?? "";
  const cached = toolchainByDeveloperDir.get(key);
  if (cached !== undefined) return cached;
  const selected = spawnSync("/usr/bin/xcode-select", ["-p"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const developer = selected.status === 0 ? selected.stdout.trim() : "";
  const available =
    existsSync(defaultCompiler) &&
    developer !== "" &&
    existsSync(path.join(developer, "usr", "bin", "clang"));
  const state: DarwinToolchainState = { developer, available };
  toolchainByDeveloperDir.set(key, state);
  return state;
}

/** Whether this host can build the helper: macOS on a supported architecture with developer tools. */
export function darwinToolchain(): boolean {
  return resolveDarwinToolchain().available;
}

function compileSnapshotHelper(
  dir: string,
  options: {
    compiler: string;
    hooks: boolean;
    budget: number;
  },
): string {
  const output = path.join(dir, "snapshot-darwin");
  const build = spawnSync(
    options.compiler,
    [
      ...baseCompilerFlags,
      ...(options.hooks ? ["-DAGENTICS_SNAPSHOT_TEST_HOOKS"] : []),
      "-o",
      output,
      helperSource,
    ],
    {
      env: {
        PATH: "/usr/bin:/bin",
        TMPDIR: dir,
        ...(process.env.DEVELOPER_DIR
          ? { DEVELOPER_DIR: process.env.DEVELOPER_DIR }
          : {}),
      },
      stdio: "ignore",
      timeout: options.budget,
      killSignal: "SIGKILL",
    },
  );
  if (build.error || build.status !== 0) {
    throw new SnapshotError("SNAPSHOT_CAPABILITY_UNAVAILABLE");
  }
  let fd: number;
  try {
    fd = openSync(
      output,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
    );
  } catch {
    throw new SnapshotError("SNAPSHOT_CAPABILITY_UNAVAILABLE");
  }
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.size === 0 ||
      (typeof process.geteuid === "function" && stat.uid !== process.geteuid())
    ) {
      throw new SnapshotError("SNAPSHOT_CAPABILITY_UNAVAILABLE");
    }
    fchmodSync(fd, 0o700);
  } finally {
    closeSync(fd);
  }
  return output;
}

/**
 * Compile the helper into a new private directory.
 *
 * The compiler runs with a cleared environment, and the compiler and source are
 * fixed. Every failure is reported as an unavailable capability, because a missing
 * native helper means no qualified backend exists. `hooks` adds test pause points
 * and must never be used for a comparison.
 */
export function buildSnapshotHelper(
  options: {
    hooks?: boolean;
    compiler?: string;
    parent?: string;
    deadline?: number;
  } = {},
): SnapshotHelper {
  if (process.platform !== "darwin" || !["arm64", "x64"].includes(process.arch))
    throw new SnapshotError("SNAPSHOT_CAPABILITY_UNAVAILABLE");
  const compiler = options.compiler ?? defaultCompiler;
  if (!path.isAbsolute(compiler) || !existsSync(compiler))
    throw new SnapshotError("SNAPSHOT_CAPABILITY_UNAVAILABLE");
  const budget = Math.min(
    buildBudgetMs,
    (options.deadline ?? Infinity) - Date.now(),
  );
  if (budget <= 0) throw new SnapshotError("SNAPSHOT_TIMEOUT");
  // Canonical so the directory, like every snapshot root, has no link ancestors.
  const dir = mkdtempSync(
    path.join(
      options.parent ?? realpathSync(tmpdir()),
      "agentics-snapshot-helper-",
    ),
  );
  const dispose = () => rmSync(dir, { recursive: true, force: true });
  try {
    const output = compileSnapshotHelper(dir, {
      compiler,
      hooks: Boolean(options.hooks),
      budget,
    });
    return { path: output, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

function fileIdentity(filePath: string): string {
  const resolved = realpathSync(filePath);
  const stat = statSync(resolved);
  return `${resolved}\0${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
}

function optionalSdkIdentity(developer: string): string {
  for (const candidate of [
    path.join(developer, "SDKs", "MacOSX.sdk"),
    path.join(
      developer,
      "Platforms",
      "MacOSX.platform",
      "Developer",
      "SDKs",
      "MacOSX.sdk",
    ),
  ]) {
    try {
      const resolved = realpathSync(candidate);
      const stat = statSync(resolved);
      return `${resolved}\0${stat.dev}:${stat.ino}:${stat.mtimeMs}`;
    } catch {
      // Try the next standard SDK location.
    }
  }
  return "";
}

function snapshotHelperCacheKey(developer: string): string | null {
  try {
    const source = readFileSync(helperSource);
    const compilerIdentity = fileIdentity(defaultCompiler);
    const developerResolved = realpathSync(developer);
    const toolchainCompilerIdentity = fileIdentity(
      path.join(developerResolved, "usr", "bin", "clang"),
    );
    const sdkIdentity = optionalSdkIdentity(developerResolved);
    const hash = createHash("sha256");
    for (const part of [
      "agentics-snapshot-darwin-v1",
      process.platform,
      process.arch,
      release(),
      defaultCompiler,
      compilerIdentity,
      developer,
      developerResolved,
      toolchainCompilerIdentity,
      sdkIdentity,
      ...baseCompilerFlags,
    ]) {
      hash.update(part);
      hash.update("\0");
    }
    hash.update(source);
    return hash.digest("hex");
  } catch {
    return null;
  }
}

const cacheSubpath = [
  "Library",
  "Caches",
  "agentics",
  "snapshot-darwin",
] as const;

function openVerifiedDirectory(dir: string) {
  let fd: number;
  try {
    fd = openSync(
      dir,
      fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW,
    );
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    return stat.isDirectory() ? stat : null;
  } finally {
    closeSync(fd);
  }
}

function directoryPrefixes(canonicalDir: string): string[] {
  const prefixes: string[] = [];
  let current = canonicalDir;
  for (;;) {
    prefixes.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  prefixes.reverse();
  return prefixes;
}

/**
 * Verify that `homeRoot` and every ancestor back to `/` are real directories
 * that no other unprivileged user can replace. Ancestors above `homeRoot` must
 * be owned by root or `uid` and either non-group/world-writable or sticky;
 * `homeRoot` itself must be owned by `uid` and not group/world-writable.
 */
function verifyTrustedHome(homeRoot: string, uid: number): boolean {
  if (!path.isAbsolute(homeRoot) || homeRoot.includes("\0")) return false;
  const prefixes = directoryPrefixes(homeRoot);
  for (let i = 0; i < prefixes.length; i++) {
    const stat = openVerifiedDirectory(prefixes[i]!);
    if (!stat) return false;
    const isHome = i === prefixes.length - 1;
    if (isHome) {
      if (stat.uid !== uid || (stat.mode & 0o022) !== 0) return false;
    } else {
      const trustedOwner = stat.uid === 0 || stat.uid === uid;
      const nonReplaceable =
        (stat.mode & 0o022) === 0 || (stat.mode & 0o1000) !== 0;
      if (!trustedOwner || !nonReplaceable) return false;
    }
  }
  return true;
}

function verifyCacheNamespace(
  homeRoot: string,
  cacheDir: string,
  uid: number,
): boolean {
  if (!verifyTrustedHome(homeRoot, uid)) return false;
  let current = homeRoot;
  for (let i = 0; i < cacheSubpath.length; i++) {
    current = path.join(current, cacheSubpath[i]!);
    const stat = openVerifiedDirectory(current);
    const isLeaf = i === cacheSubpath.length - 1;
    if (
      !stat ||
      stat.uid !== uid ||
      (isLeaf ? (stat.mode & 0o7777) !== 0o700 : (stat.mode & 0o022) !== 0)
    ) {
      return false;
    }
  }
  return current === cacheDir;
}

/**
 * Create (if absent) and verify the per-user cache directory under
 * `$HOME/Library/Caches/agentics/snapshot-darwin`. Every ancestor from `/`
 * through the leaf cache directory is checked with O_DIRECTORY | O_NOFOLLOW +
 * fstat so symlinks, non-directories, wrong owners, loose modes, and writable
 * non-sticky ancestors are refused without a TOCTOU race.
 */
function resolveCacheDirectory(): {
  homeRoot: string;
  dir: string;
  uid: number;
} | null {
  if (typeof process.geteuid !== "function") return null;
  const uid = process.geteuid();
  const home = process.env.HOME;
  if (!home || !path.isAbsolute(home) || home.includes("\0")) return null;
  let homeRoot: string;
  try {
    homeRoot = realpathSync(home);
  } catch {
    return null;
  }
  if (!verifyTrustedHome(homeRoot, uid)) return null;
  let current = homeRoot;
  for (let i = 0; i < cacheSubpath.length; i++) {
    current = path.join(current, cacheSubpath[i]!);
    try {
      mkdirSync(current, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return null;
    }
    const stat = openVerifiedDirectory(current);
    const isLeaf = i === cacheSubpath.length - 1;
    if (
      !stat ||
      stat.uid !== uid ||
      (isLeaf ? (stat.mode & 0o7777) !== 0o700 : (stat.mode & 0o022) !== 0)
    ) {
      return null;
    }
  }
  return { homeRoot, dir: current, uid };
}

type CachedBinaryState = "valid" | "missing" | "invalid";

/**
 * Inspect a cached helper binary through a single O_NOFOLLOW | O_NONBLOCK handle
 * so symlinks, FIFOs, directories, wrong owners, loose modes, and empty files are
 * rejected without following links or blocking.
 */
function inspectCachedBinary(
  binaryPath: string,
  uid: number,
): CachedBinaryState {
  let fd: number;
  try {
    fd = openSync(
      binaryPath,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
    );
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? "missing"
      : "invalid";
  }
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.uid !== uid ||
      (stat.mode & 0o7777) !== 0o700 ||
      stat.size === 0
    ) {
      return "invalid";
    }
    return "valid";
  } finally {
    closeSync(fd);
  }
}

function resolveCachedSnapshotHelper(deadline?: number): {
  helper: SnapshotHelper;
  homeRoot: string;
  uid: number;
} | null {
  const toolchain = resolveDarwinToolchain();
  if (!toolchain.available) return null;
  const cacheKey = snapshotHelperCacheKey(toolchain.developer);
  if (!cacheKey) return null;
  const cache = resolveCacheDirectory();
  if (!cache) return null;

  const cachedPath = path.join(cache.dir, `snapshot-darwin-${cacheKey}`);
  const initialState = inspectCachedBinary(cachedPath, cache.uid);
  if (initialState === "valid") {
    return {
      helper: { path: cachedPath, dispose: () => {} },
      homeRoot: cache.homeRoot,
      uid: cache.uid,
    };
  }
  if (initialState === "invalid") {
    // Refuse tampered entries and let the caller fall back to a private build.
    return null;
  }

  const budget = Math.min(buildBudgetMs, (deadline ?? Infinity) - Date.now());
  if (budget <= 0) throw new SnapshotError("SNAPSHOT_TIMEOUT");

  const buildDir = mkdtempSync(path.join(cache.dir, "build-"));
  let publishedOrRaced = false;
  try {
    const built = compileSnapshotHelper(buildDir, {
      compiler: defaultCompiler,
      hooks: false,
      budget,
    });
    try {
      // linkSync publishes atomically without replacing an existing entry, so
      // concurrent cold starts converge on the first published inode.
      linkSync(built, cachedPath);
      publishedOrRaced = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        publishedOrRaced = true;
      }
    }
  } finally {
    rmSync(buildDir, { recursive: true, force: true });
  }

  if (
    publishedOrRaced &&
    verifyCacheNamespace(cache.homeRoot, cache.dir, cache.uid) &&
    inspectCachedBinary(cachedPath, cache.uid) === "valid"
  ) {
    return {
      helper: { path: cachedPath, dispose: () => {} },
      homeRoot: cache.homeRoot,
      uid: cache.uid,
    };
  }
  return null;
}

interface SharedHelper {
  readonly helper: SnapshotHelper;
  readonly cached: boolean;
  readonly homeEnv: string;
  readonly homeRoot: string;
  readonly developerDirEnv: string;
  readonly uid: number;
}

let shared: SharedHelper | undefined;

/**
 * The helper every comparison in this process shares.
 *
 * Uses a verified per-user content-addressed cache under
 * `$HOME/Library/Caches/agentics/snapshot-darwin` so separate processes reuse
 * the compiled binary without recompiling or re-verifying it, falling back to a
 * private temporary build removed at exit whenever any ancestor, cache
 * directory, or entry fails trust, ownership, mode, or link checks.
 */
export function snapshotHelper(deadline?: number): SnapshotHelper {
  if (process.platform !== "darwin" || !["arm64", "x64"].includes(process.arch))
    throw new SnapshotError("SNAPSHOT_CAPABILITY_UNAVAILABLE");
  const homeEnv = process.env.HOME ?? "";
  const developerDirEnv = process.env.DEVELOPER_DIR ?? "";
  if (shared) {
    const sameEnv =
      shared.homeEnv === homeEnv && shared.developerDirEnv === developerDirEnv;
    const stillValid =
      sameEnv &&
      (!shared.cached ||
        verifyCacheNamespace(
          shared.homeRoot,
          path.dirname(shared.helper.path),
          shared.uid,
        )) &&
      inspectCachedBinary(shared.helper.path, shared.uid) === "valid";
    if (stillValid) return shared.helper;
    disposeSnapshotHelper();
  }

  const cached = resolveCachedSnapshotHelper(deadline);
  if (cached) {
    shared = {
      helper: cached.helper,
      cached: true,
      homeEnv,
      homeRoot: cached.homeRoot,
      developerDirEnv,
      uid: cached.uid,
    };
    return shared.helper;
  }

  const fallback = buildSnapshotHelper({ deadline });
  shared = {
    helper: fallback,
    cached: false,
    homeEnv,
    homeRoot: "",
    developerDirEnv,
    uid: typeof process.geteuid === "function" ? process.geteuid() : -1,
  };
  process.once("exit", disposeSnapshotHelper);
  return shared.helper;
}

/** Release this process's shared helper reference and clean up any private fallback build. */
export function disposeSnapshotHelper(): void {
  process.off("exit", disposeSnapshotHelper);
  shared?.helper.dispose();
  shared = undefined;
}

/** Frame a request as the NUL-terminated fields the helper reads from stdin. */
export function snapshotRequest(
  root: string,
  cloneDirectory: string,
  exclude: readonly string[],
  limits: SnapshotLimits,
  deadline: number,
): Buffer {
  const resolved = path.resolve(root);
  const fields = [
    deadline,
    limits.entries,
    limits.depth,
    limits.fileBytes,
    limits.totalBytes,
    cloneDirectory,
    resolved,
    ...exclude,
  ].map(String);
  // A NUL would end a field early and let request data alter another field.
  if (
    !path.isAbsolute(resolved) ||
    !path.isAbsolute(cloneDirectory) ||
    fields.some((field) => field.includes("\0")) ||
    exclude.some((entry) => !entry || path.isAbsolute(entry))
  )
    throw new SnapshotError("SNAPSHOT_PROTOCOL");
  return Buffer.from(fields.map((field) => `${field}\0`).join(""));
}

/** Remove a clone directory even when a substituted directory tree left unreadable modes in it. */
function removeCloneDirectory(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    spawnSync("/bin/chmod", ["-R", "u+rwx", dir], { stdio: "ignore" });
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Capture a macOS tree through the native helper.
 *
 * The root must already be canonical: a link in any ancestor is refused rather
 * than followed. The tree must be on the same APFS volume as the temporary
 * directory, because the helper clones each file there instead of opening it by
 * name. The helper is spawned with an empty environment and killed when the
 * shared deadline passes. The clone directory is removed on every exit path.
 */
export function snapshotDarwin(
  root: string,
  exclude: readonly string[],
  options: {
    limits?: SnapshotLimits;
    deadline?: number;
    helper?: SnapshotHelper;
    env?: NodeJS.ProcessEnv;
    cloneParent?: string;
  } = {},
): Map<string, SnapshotEntry> {
  const limits = options.limits ?? snapshotLimits;
  const deadline = options.deadline ?? Date.now() + limits.deadlineMs;
  const helper = options.helper ?? snapshotHelper(deadline);
  const clones = mkdtempSync(
    path.join(
      options.cloneParent ?? realpathSync(tmpdir()),
      "agentics-snapshot-clones-",
    ),
  );
  try {
    const request = snapshotRequest(root, clones, exclude, limits, deadline);
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new SnapshotError("SNAPSHOT_TIMEOUT");
    const result = spawnSync(helper.path, [], {
      input: request,
      encoding: "utf8",
      timeout: remaining,
      killSignal: "SIGKILL",
      maxBuffer: 360 * 1024 * 1024,
      env: options.env ?? {},
      cwd: "/",
    });
    // A failed helper writes its fixed diagnostic to stderr; its stdout is discarded.
    return snapshotResponse({
      error: result.error,
      status: result.status,
      stdout: result.status === 0 ? result.stdout : result.stderr,
    });
  } finally {
    removeCloneDirectory(clones);
  }
}
