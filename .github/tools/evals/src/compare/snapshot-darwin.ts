import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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
// A fixed compile budget keeps a stuck toolchain from consuming the whole deadline.
const buildBudgetMs = 60_000;

/** A compiled helper and the private directory that holds it. */
export interface SnapshotHelper {
  readonly path: string;
  dispose(): void;
}

/** Whether this host can build the helper: macOS on a supported architecture with developer tools. */
export function darwinToolchain(): boolean {
  if (process.platform !== "darwin" || !["arm64", "x64"].includes(process.arch))
    return false;
  const selected = spawnSync("/usr/bin/xcode-select", ["-p"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const developer = selected.status === 0 ? selected.stdout.trim() : "";
  return (
    existsSync(defaultCompiler) &&
    developer !== "" &&
    existsSync(path.join(developer, "usr", "bin", "clang"))
  );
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
  const output = path.join(dir, "snapshot-darwin");
  const build = spawnSync(
    compiler,
    [
      "-std=c11",
      "-O2",
      "-Wall",
      "-Wextra",
      "-fstack-protector-strong",
      "-D_FORTIFY_SOURCE=2",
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
      timeout: budget,
      killSignal: "SIGKILL",
    },
  );
  const dispose = () => rmSync(dir, { recursive: true, force: true });
  if (build.error || build.status !== 0 || !existsSync(output)) {
    dispose();
    throw new SnapshotError("SNAPSHOT_CAPABILITY_UNAVAILABLE");
  }
  return { path: output, dispose };
}

let shared: SnapshotHelper | undefined;
/** The helper every comparison in this process shares; built once, removed at exit. */
export function snapshotHelper(deadline?: number): SnapshotHelper {
  if (!shared) {
    shared = buildSnapshotHelper({ deadline });
    process.once("exit", disposeSnapshotHelper);
  }
  return shared;
}
export function disposeSnapshotHelper(): void {
  shared?.dispose();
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
