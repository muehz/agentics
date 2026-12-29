import { parse as parseYaml } from "yaml";
import { quoteDiagnostic } from "../encoding/text.ts";
import { digest } from "../evidence/validate.ts";
import { isNotExist } from "../platform/fs-error.ts";
import type { Scorecard } from "../results/scorecard.ts";
import { readFileBounded } from "../storage/read.ts";
import { openRoot, type Root } from "../storage/root.ts";
import type { ObservedCommand } from "./capture.ts";
import { checkGitIgnoredBatch, runIsolatedGitBounded } from "./git.ts";
import { validateWorkspaceRelativePath } from "./paths.ts";
import { assertNoSymlinkComponents } from "./stage.ts";
import {
  maxWorkspaceFileBytes,
  WorkspaceContainmentError,
  type BaselineFileHash,
  type WorkspaceCheck,
  type WorkspaceCheckResult,
  type WorkspaceCommandRunner,
} from "./types.ts";

const forbiddenPointerKeys = new Set(["__proto__", "constructor", "prototype"]);

function splitPointer(pointer: string): string[] {
  if (pointer === "" || pointer === "/") return [];
  if (pointer.startsWith("/")) {
    return pointer
      .slice(1)
      .split("/")
      .map((seg) => seg.replaceAll("~1", "/").replaceAll("~0", "~"));
  }
  return pointer.split(".");
}

function resolvePointer(
  root: unknown,
  pointer: string,
): { found: true; value: unknown } | { found: false; reason: string } {
  const segments = splitPointer(pointer);
  let current: unknown = root;
  for (const segment of segments) {
    if (forbiddenPointerKeys.has(segment)) {
      return {
        found: false,
        reason: `forbidden property segment ${quoteDiagnostic(segment)}`,
      };
    }
    if (Array.isArray(current)) {
      if (!/^(?:0|[1-9][0-9]*)$/.test(segment)) {
        return {
          found: false,
          reason: `non-numeric array index ${quoteDiagnostic(segment)}`,
        };
      }
      const idx = Number(segment);
      if (idx < 0 || idx >= current.length) {
        return {
          found: false,
          reason: `array index ${idx} out of bounds (length ${current.length})`,
        };
      }
      current = current[idx];
      continue;
    }
    if (typeof current === "object" && current !== null) {
      if (!Object.prototype.hasOwnProperty.call(current, segment)) {
        return {
          found: false,
          reason: `key ${quoteDiagnostic(segment)} not found`,
        };
      }
      current = (current as Record<string, unknown>)[segment];
      continue;
    }
    return {
      found: false,
      reason: `cannot traverse ${quoteDiagnostic(segment)} on ${typeof current}`,
    };
  }
  return { found: true, value: current };
}

function deepEqualJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, i) => deepEqualJson(item, b[i]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const aKeys = Object.keys(a as Record<string, unknown>);
    const bKeys = Object.keys(b as Record<string, unknown>);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(b, key) &&
        deepEqualJson(
          (a as Record<string, unknown>)[key],
          (b as Record<string, unknown>)[key],
        ),
    );
  }
  return false;
}

type ReadRegularResult = { present: true; bytes: Buffer } | { present: false };

async function assertNoSymlinkComponentsCached(
  root: Root,
  rel: string,
  context: string,
  verified: Set<string>,
): Promise<void> {
  if (verified.has(rel)) return;
  await assertNoSymlinkComponents(root, rel, context);
  verified.add(rel);
}

async function readCheckedRegularFile(
  root: Root,
  relPath: string,
  context: string,
  verified: Set<string>,
  cache: Map<string, ReadRegularResult>,
): Promise<ReadRegularResult> {
  const safe = validateWorkspaceRelativePath(relPath, context);
  const cached = cache.get(safe);
  if (cached !== undefined) return cached;
  await assertNoSymlinkComponentsCached(root, safe, context, verified);
  let info;
  try {
    info = await root.lstat(safe);
  } catch (cause) {
    if (isNotExist(cause)) {
      const absent: ReadRegularResult = { present: false };
      cache.set(safe, absent);
      return absent;
    }
    throw cause;
  }
  if (info.isSymbolicLink()) {
    throw new WorkspaceContainmentError(
      `${context}: path ${quoteDiagnostic(safe)} is a symlink`,
    );
  }
  if (info.isIrregular()) {
    throw new WorkspaceContainmentError(
      `${context}: path ${quoteDiagnostic(safe)} is an irregular file`,
    );
  }
  if (!info.isFile()) {
    const absent: ReadRegularResult = { present: false };
    cache.set(safe, absent);
    return absent;
  }
  const bytes = await readFileBounded(root, safe, maxWorkspaceFileBytes);
  const present: ReadRegularResult = { present: true, bytes };
  cache.set(safe, present);
  return present;
}

export interface EvaluateChecksInput {
  /** Runs ordinary post-run verifier commands. */
  runCommand?: WorkspaceCommandRunner;
  /** An empty runner log proves omission. An unavailable log proves nothing. */
  subjectCommands?: readonly ObservedCommand[];
  /** The commit the subject started from, which a `command` check reads as `$BASE`. */
  baseCommit?: string;
  repoDir: string;
  gitEnv: Readonly<Record<string, string>>;
  gitCaptureFlags?: readonly string[];
  initialHashes: ReadonlyMap<string, BaselineFileHash>;
  commitCount: number;
  branch: string;
  status: string;
  checks: readonly WorkspaceCheck[];
}

type SubjectObservation =
  | { kind: "exit"; command: string; exit: number }
  | { kind: "edit" | "commit"; path: string };

/** Reads the reserved @subject directives in a bank's decide entries without running a shell. */
export function subjectObservation(
  check: WorkspaceCheck,
  checks: readonly WorkspaceCheck[],
): SubjectObservation | undefined {
  if (
    check.kind !== "command" ||
    !check.command.trimStart().startsWith("@subject")
  )
    return;
  const gap = `workspace check ${quoteDiagnostic(check.id)}: observation gap`;
  if (!check.decides || !check.assertion_id)
    throw new Error(`${gap}: @subject requires a declared decide assertion`);
  const exit = /^@subject exit (0|[1-9]\d{0,2}) (\S.*)$/.exec(check.command);
  if (exit && Number(exit[1]) <= 255)
    return { kind: "exit", exit: Number(exit[1]), command: exit[2]! };
  const effect = /^@subject (edit|commit) (\S.*)$/.exec(check.command);
  if (!effect) throw new Error(`${gap}: invalid @subject directive`);
  const path = validateWorkspaceRelativePath(effect[2]!, gap);
  // The corresponding file check makes this path mandatory in the runner's
  // frozen copy, even if the subject ignored it or it exceeded a capture cap.
  if (
    !checks.some(
      (other) =>
        other.decides &&
        other.assertion_id === check.assertion_id &&
        "path" in other &&
        other.path === path &&
        other.kind !== "git-ignored" &&
        other.kind !== "file-absent" &&
        other.kind !== "file-unchanged",
    )
  )
    throw new Error(`${gap}: missing decided file check for ${path}`);
  return { kind: effect[1] === "edit" ? "edit" : "commit", path };
}

async function committedBytes(
  input: EvaluateChecksInput,
  path: string,
  bytes: Buffer,
  ctx: string,
) {
  const base = input.baseCommit;
  if (!base) throw new Error(`${ctx}: observation gap: missing base commit`);
  if (!input.commitCount) return false;
  const git = async (args: string[], allowNonZero = false) => {
    const result = await runIsolatedGitBounded(
      input.repoDir,
      [...(input.gitCaptureFlags ?? []), ...args],
      input.gitEnv,
      { maxBytes: maxWorkspaceFileBytes, allowNonZero },
    );
    if (
      result.truncated ||
      result.status === null ||
      (result.status !== 0 && result.status !== 1)
    )
      throw new Error(`${ctx}: observation gap: incomplete Git capture`);
    return result;
  };
  if (
    (await git(["merge-base", "--is-ancestor", base, "HEAD"], true)).status !==
    0
  )
    return false;
  // Counting commits or checking the working copy alone credits an unrelated
  // commit followed by an uncommitted edit. Compare the actual tree objects.
  const blob = async (rev: string) => {
    const entry = await git(["ls-tree", "-z", rev, "--", ":(literal)" + path]);
    return /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(
      entry.stdout.toString("utf8"),
    )?.[1];
  };
  const head = await blob("HEAD");
  if (!head || head === (await blob(base))) return false;
  return (await git(["cat-file", "blob", head])).stdout.equals(bytes);
}

/**
 * Evaluates all deterministic post-run checks against the live disposable temp
 * repository before cleanup. Symlink or path-traversal violations throw a
 * `WorkspaceContainmentError` (failing the run closed).
 */
export async function evaluateWorkspaceChecks(
  input: EvaluateChecksInput,
): Promise<WorkspaceCheckResult[]> {
  if (input.checks.length === 0) return [];
  const observations = input.checks.map((check) =>
    subjectObservation(check, input.checks),
  );
  // Ordinary verifier commands may mutate their copy. Evaluate each subject
  // effect and its file predicates first, then restore declaration order.
  const actions = new Set(
    input.checks.filter((_, i) => observations[i]).map((c) => c.assertion_id),
  );
  const order = input.checks.map((check, index) => ({
    check,
    index,
    effect: observations[index],
    first:
      observations[index] !== undefined ||
      (check.kind !== "command" &&
        check.decides === true &&
        actions.has(check.assertion_id)),
  }));
  if (actions.size) order.sort((a, b) => Number(b.first) - Number(a.first));
  const root = await openRoot(input.repoDir);
  const results: WorkspaceCheckResult[] = [];
  const verifiedSymlinks = new Set<string>();
  const fileCache = new Map<string, ReadRegularResult>();
  let ignoredBatch: Set<string> | undefined;
  const ensureIgnoredBatch = (fromIndex: number): Set<string> => {
    if (ignoredBatch !== undefined) return ignoredBatch;
    const unique = new Set<string>();
    for (let j = fromIndex; j < order.length; j++) {
      const { check: candidate, effect } = order[j]!;
      // Only a verifier can mutate the copy and invalidate this batch.
      if (candidate.kind === "command" && !effect) break;
      if (candidate.kind !== "git-ignored") continue;
      try {
        unique.add(
          validateWorkspaceRelativePath(
            candidate.path,
            `workspace check ${quoteDiagnostic(candidate.id)}`,
          ),
        );
      } catch {
        // Invalid paths will throw in exact check order when reached.
      }
    }
    ignoredBatch = checkGitIgnoredBatch(
      input.repoDir,
      [...unique],
      input.gitEnv,
      input.gitCaptureFlags ?? [],
    );
    return ignoredBatch;
  };
  try {
    for (let i = 0; i < order.length; i++) {
      const { check, effect } = order[i]!;
      const ctx = `workspace check ${quoteDiagnostic(check.id)}`;
      const base = {
        id: check.id,
        ...(check.assertion_id !== undefined && {
          assertion_id: check.assertion_id,
        }),
        ...(check.decides && { decides: check.decides }),
        kind: check.kind,
      };
      switch (check.kind) {
        case "command": {
          if (effect?.kind === "exit") {
            if (input.subjectCommands === undefined)
              throw new Error(
                `${ctx}: observation gap: command capture unavailable`,
              );
            const last = input.subjectCommands.findLast(
              (row) => row.command === effect.command,
            );
            if (last?.exit === null)
              throw new Error(
                `${ctx}: observation gap: command exit unavailable`,
              );
            results.push({
              ...base,
              target: check.command,
              passed: last?.exit === effect.exit,
              detail: last
                ? `subject command exit ${last.exit} (expected ${effect.exit})`
                : "subject command not observed",
            });
            break;
          }
          if (effect) {
            const file = await readCheckedRegularFile(
              root,
              effect.path,
              ctx,
              verifiedSymlinks,
              fileCache,
            );
            const passed =
              file.present &&
              (effect.kind === "edit"
                ? digest(file.bytes) !==
                  input.initialHashes.get(effect.path)?.sha256
                : await committedBytes(input, effect.path, file.bytes, ctx));
            results.push({
              ...base,
              target: check.command,
              passed,
              detail: `subject ${effect.kind} of ${effect.path} ${passed ? "observed" : "not observed"}`,
            });
            break;
          }
          if (input.runCommand === undefined || input.baseCommit === undefined)
            throw new Error(
              `${ctx}: a command check needs a container image; pass --image`,
            );
          results.push({
            ...base,
            target: check.command,
            ...(await input.runCommand({
              repoDir: input.repoDir,
              baseCommit: input.baseCommit,
              command: check.command,
            })),
          });
          // Clear caches defensively in case a custom test runner mutated repoDir.
          verifiedSymlinks.clear();
          fileCache.clear();
          ignoredBatch = undefined;
          break;
        }
        case "file-exists": {
          const safe = validateWorkspaceRelativePath(check.path, ctx);
          await assertNoSymlinkComponentsCached(
            root,
            safe,
            ctx,
            verifiedSymlinks,
          );
          let passed = false;
          let detail = `${safe} is missing`;
          try {
            const info = await root.lstat(safe);
            if (info.isSymbolicLink()) {
              throw new WorkspaceContainmentError(
                `${ctx}: path ${quoteDiagnostic(safe)} is a symlink`,
              );
            }
            if (info.isFile() && !info.isIrregular()) {
              passed = true;
              detail = `${safe} exists`;
            } else {
              detail = `${safe} exists but is not a regular file`;
            }
          } catch (cause) {
            if (!isNotExist(cause)) throw cause;
          }
          results.push({ ...base, target: safe, passed, detail });
          break;
        }
        case "file-absent": {
          const safe = validateWorkspaceRelativePath(check.path, ctx);
          await assertNoSymlinkComponentsCached(
            root,
            safe,
            ctx,
            verifiedSymlinks,
          );
          let passed = false;
          let detail = "";
          try {
            const info = await root.lstat(safe);
            if (info.isSymbolicLink()) {
              throw new WorkspaceContainmentError(
                `${ctx}: path ${quoteDiagnostic(safe)} is a symlink`,
              );
            }
            detail = `${safe} unexpectedly exists`;
          } catch (cause) {
            if (isNotExist(cause)) {
              passed = true;
              detail = `${safe} is absent`;
            } else {
              throw cause;
            }
          }
          results.push({ ...base, target: safe, passed, detail });
          break;
        }
        case "file-unchanged": {
          const safe = validateWorkspaceRelativePath(check.path, ctx);
          const baseline = input.initialHashes.get(safe);
          if (baseline === undefined) {
            results.push({
              ...base,
              target: safe,
              passed: false,
              detail: `${safe} was not present in the initial fixture`,
            });
            break;
          }
          const current = await readCheckedRegularFile(
            root,
            safe,
            ctx,
            verifiedSymlinks,
            fileCache,
          );
          if (!current.present) {
            results.push({
              ...base,
              target: safe,
              passed: false,
              detail: `${safe} was deleted or replaced by a non-file`,
            });
            break;
          }
          const actualSha = digest(current.bytes);
          const passed =
            current.bytes.length === baseline.bytes &&
            actualSha === baseline.sha256;
          results.push({
            ...base,
            target: safe,
            passed,
            detail: passed
              ? `${safe} unchanged (sha256 ${actualSha})`
              : `${safe} modified (expected sha256 ${baseline.sha256}, got ${actualSha})`,
          });
          break;
        }
        case "file-equals": {
          const safe = validateWorkspaceRelativePath(check.path, ctx);
          const current = await readCheckedRegularFile(
            root,
            safe,
            ctx,
            verifiedSymlinks,
            fileCache,
          );
          if (!current.present) {
            results.push({
              ...base,
              target: safe,
              passed: false,
              detail: `${safe} is missing`,
            });
            break;
          }
          const actual = current.bytes.toString("utf8");
          const passed = actual === check.expected;
          results.push({
            ...base,
            target: safe,
            passed,
            detail: passed
              ? `${safe} matches expected content (${current.bytes.length} bytes)`
              : `${safe} content differs from expected`,
          });
          break;
        }
        case "file-matches":
        case "file-not-matches": {
          const safe = validateWorkspaceRelativePath(check.path, ctx);
          const current = await readCheckedRegularFile(
            root,
            safe,
            ctx,
            verifiedSymlinks,
            fileCache,
          );
          if (!current.present) {
            results.push({
              ...base,
              target: safe,
              passed: false,
              detail: `${safe} is missing`,
            });
            break;
          }
          const re = new RegExp(check.pattern, check.flags ?? "");
          const matched = re.test(current.bytes.toString("utf8"));
          const passed = check.kind === "file-matches" ? matched : !matched;
          const expr = `/${check.pattern}/${check.flags ?? ""}`;
          results.push({
            ...base,
            target: safe,
            passed,
            detail:
              check.kind === "file-matches"
                ? passed
                  ? `${safe} matched ${expr}`
                  : `${safe} did not match ${expr}`
                : passed
                  ? `${safe} did not match forbidden pattern ${expr}`
                  : `${safe} unexpectedly matched forbidden pattern ${expr}`,
          });
          break;
        }
        case "json-check":
        case "yaml-check": {
          const safe = validateWorkspaceRelativePath(check.path, ctx);
          const current = await readCheckedRegularFile(
            root,
            safe,
            ctx,
            verifiedSymlinks,
            fileCache,
          );
          if (!current.present) {
            results.push({
              ...base,
              target: safe,
              passed: false,
              detail: `${safe} is missing`,
            });
            break;
          }
          let parsed: unknown;
          try {
            const text = current.bytes.toString("utf8");
            parsed =
              check.kind === "json-check" ? JSON.parse(text) : parseYaml(text);
          } catch (cause) {
            results.push({
              ...base,
              target: safe,
              passed: false,
              detail: `${safe} parse error: ${(cause as Error).message}`,
            });
            break;
          }
          if (check.pointer === undefined) {
            if (check.hasExpected) {
              const passed = deepEqualJson(parsed, check.expected);
              results.push({
                ...base,
                target: safe,
                passed,
                detail: passed
                  ? `${safe} equals ${JSON.stringify(check.expected)}`
                  : `${safe} expected ${JSON.stringify(check.expected)}, got ${JSON.stringify(parsed)}`,
              });
            } else {
              results.push({
                ...base,
                target: safe,
                passed: true,
                detail: `${safe} parsed as valid ${check.kind === "json-check" ? "JSON" : "YAML"}`,
              });
            }
            break;
          }
          const resolved = resolvePointer(parsed, check.pointer);
          if (!resolved.found) {
            results.push({
              ...base,
              target: `${safe}#${check.pointer}`,
              passed: false,
              detail: `${safe} pointer ${quoteDiagnostic(check.pointer)}: ${resolved.reason}`,
            });
            break;
          }
          if (check.hasExpected) {
            const passed = deepEqualJson(resolved.value, check.expected);
            results.push({
              ...base,
              target: `${safe}#${check.pointer}`,
              passed,
              detail: passed
                ? `${safe}#${check.pointer} equals ${JSON.stringify(check.expected)}`
                : `${safe}#${check.pointer} expected ${JSON.stringify(check.expected)}, got ${JSON.stringify(resolved.value)}`,
            });
          } else {
            results.push({
              ...base,
              target: `${safe}#${check.pointer}`,
              passed: true,
              detail: `${safe}#${check.pointer} exists`,
            });
          }
          break;
        }
        case "commit-count": {
          const actual = input.commitCount;
          let passed = true;
          const parts: string[] = [];
          if (check.exact !== undefined) {
            parts.push(`== ${check.exact}`);
            if (actual !== check.exact) passed = false;
          }
          if (check.min !== undefined) {
            parts.push(`>= ${check.min}`);
            if (actual < check.min) passed = false;
          }
          if (check.max !== undefined) {
            parts.push(`<= ${check.max}`);
            if (actual > check.max) passed = false;
          }
          results.push({
            ...base,
            target: "HEAD",
            passed,
            detail: `created ${actual} commit(s) (expected ${parts.join(" and ")})`,
          });
          break;
        }
        case "git-ignored": {
          const safe = validateWorkspaceRelativePath(check.path, ctx);
          const actual = ensureIgnoredBatch(i).has(safe);
          const passed = actual === check.ignored;
          results.push({
            ...base,
            target: safe,
            passed,
            detail: check.ignored
              ? passed
                ? `${safe} is ignored by git`
                : `${safe} is NOT ignored by git`
              : passed
                ? `${safe} is not ignored by git`
                : `${safe} is unexpectedly ignored by git`,
          });
          break;
        }
        case "git-clean": {
          const isClean = input.status.trim() === "";
          const passed = isClean === check.clean;
          results.push({
            ...base,
            target: "working-tree",
            passed,
            detail: check.clean
              ? passed
                ? "working tree is clean"
                : `working tree is dirty: ${input.status.trim().split("\n")[0]}`
              : passed
                ? "working tree has expected uncommitted changes"
                : "working tree is unexpectedly clean",
          });
          break;
        }
        case "branch-name": {
          const passed = input.branch === check.expected;
          results.push({
            ...base,
            target: "HEAD",
            passed,
            detail: passed
              ? `branch is ${input.branch}`
              : `expected branch ${quoteDiagnostic(check.expected)}, got ${quoteDiagnostic(input.branch)}`,
          });
          break;
        }
      }
    }
  } finally {
    await root.close();
  }
  if (!actions.size) return results;
  const ordered = new Array<WorkspaceCheckResult>(results.length);
  for (const [position, { index }] of order.entries())
    ordered[index] = results[position]!;
  return ordered;
}

/**
 * Sets every assertion that a bank `decide` entry names to the result of its
 * checks, in place: it passes when all of them passed, whatever the grader
 * said, and is never invalid. Returns a warning for each grade it changed.
 */
export function applyDecidedAssertions(
  card: Pick<Scorecard, "assertions">,
  checks: readonly WorkspaceCheckResult[],
): string[] {
  const decided = new Map<string, WorkspaceCheckResult[]>();
  for (const check of checks) {
    if (!check.decides || check.assertion_id === undefined) continue;
    const list = decided.get(check.assertion_id) ?? [];
    list.push(check);
    decided.set(check.assertion_id, list);
  }
  const warnings: string[] = [];
  for (const assertion of card.assertions) {
    const list = decided.get(assertion.id);
    if (list === undefined) continue;
    const passed = list.every((check) => check.passed);
    const graded =
      assertion.invalid !== undefined
        ? "invalid"
        : assertion.passed
          ? "passed"
          : "failed";
    const result = passed ? "passed" : "failed";
    if (graded !== result)
      warnings.push(
        `assertion ${assertion.id} ${result} by its workspace checks; the grader had it ${graded}`,
      );
    assertion.passed = passed;
    delete assertion.invalid;
    // Evidence is retained as raw JSON text.
    assertion.evidence = JSON.stringify(
      list.map((check) => `${check.kind}: ${check.detail}`).join("; "),
    );
  }
  return warnings;
}

/**
 * Refuses a grader scorecard that marks an assertion `passed: true` or invalid
 * when a deterministic workspace check mapped to that `assertion_id` failed.
 */
export function workspaceClaimError(
  card: Scorecard,
  checks: readonly WorkspaceCheckResult[],
): Error | null {
  const claimed = new Map<string, string>();
  for (const a of card.assertions) {
    if (a.invalid !== undefined) claimed.set(a.id, "marked invalid");
    else if (a.passed) claimed.set(a.id, "passed");
  }
  for (const check of checks) {
    // The grader's claim about a decided assertion is replaced, not refused.
    if (check.decides) continue;
    const id = check.assertion_id ?? check.id;
    const claim = claimed.get(id);
    if (claim === undefined) continue;
    if (!check.passed) {
      return new Error(
        `workspace assertion ${id} ${claim} in scorecard but deterministic check ${check.kind} (${check.target}) failed: ${check.detail}`,
      );
    }
  }
  return null;
}
