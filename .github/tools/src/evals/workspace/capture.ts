import { join } from "node:path";
import { compareBytes, quoteDiagnostic } from "../encoding/text.ts";
import { digest } from "../evidence/validate.ts";
import { isNotExist } from "../platform/fs-error.ts";
import {
  providerSecrets,
  type EnvSecret,
  type ParentEnv,
} from "../provider/environment.ts";
import { redactSecrets } from "../provider/redaction.ts";
import type { Lane } from "../provider/types.ts";
import { publishNoReplace } from "../storage/publication.ts";
import { readFileBounded } from "../storage/read.ts";
import { openRoot } from "../storage/root.ts";
import { evaluateWorkspaceChecks } from "./checks.ts";
import {
  boundUtf8,
  createCaptureGitContext,
  runIsolatedGitBounded,
  safeCaptureGitFlags,
  snapshotRepoForCapture,
} from "./git.ts";
import { validateWorkspaceRelativePath } from "./paths.ts";
import { assertNoSymlinkComponents } from "./stage.ts";
import {
  maxWorkspaceExcludeBytes,
  maxWorkspaceFileBytes,
  maxWorkspaceLogBytes,
  maxWorkspaceStatusBytes,
  maxWorkspaceUntrackedFileBytes,
  maxWorkspaceUntrackedFiles,
  maxWorkspaceUntrackedTotalBytes,
  WorkspaceContainmentError,
  type CapturedSnapshot,
  type CapturedUntrackedFile,
  type StagedWorkspace,
  type WorkspaceCommandRunner,
  type WorkspaceEvidence,
  type WorkspaceRedaction,
  type WorkspaceSpec,
} from "./types.ts";

const supportedLanes: readonly string[] = ["claude", "codex", "copilot", "agy"];

function looksBinary(bytes: Buffer): boolean {
  const limit = Math.min(bytes.length, 8192);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function mergeRedactions(
  target: Map<string, number>,
  redactions: readonly { name: string; count: number | bigint }[],
): void {
  for (const r of redactions) {
    target.set(r.name, (target.get(r.name) ?? 0) + Number(r.count));
  }
}

function applyRedaction(
  raw: Buffer,
  secrets: readonly EnvSecret[],
  tally: Map<string, number>,
): Buffer {
  if (secrets.length === 0) return raw;
  const { data, redactions } = redactSecrets(raw, secrets);
  mergeRedactions(tally, redactions);
  return data;
}

function applyRedactionString(
  text: string,
  secrets: readonly EnvSecret[],
  tally: Map<string, number>,
): string {
  if (secrets.length === 0 || text === "") return text;
  return applyRedaction(Buffer.from(text, "utf8"), secrets, tally).toString(
    "utf8",
  );
}

/**
 * Parses `git ls-files -z` output, discarding any unterminated trailing path
 * produced when streaming capture truncates the output midway through a name.
 */
export function parseUntrackedListZ(
  raw: Buffer,
  truncated: boolean,
): { names: string[]; listTruncated: boolean } {
  let slice = raw;
  let droppedTail = false;
  if (slice.length > 0 && slice[slice.length - 1] !== 0) {
    const lastNul = slice.lastIndexOf(0);
    slice = lastNul === -1 ? Buffer.alloc(0) : slice.subarray(0, lastNul);
    droppedTail = true;
  }
  const names = slice
    .toString("utf8")
    .split("\0")
    .filter((name) => name !== "")
    .sort(compareBytes);
  return { names, listTruncated: truncated || droppedTail };
}

/** One completed shell-server record, independent of post-run verifier commands. */
export interface ObservedCommand {
  command: string;
  exit: number | null;
  output: string;
}

/** The shell runs serially. Only adjacent, uniquely paired events prove a complete history. */
export function observedCommands(log: string): ObservedCommand[] {
  if (log === "") return [];
  const incomplete = "observation gap: incomplete workspace shell observation";
  const invalid = "observation gap: invalid workspace shell observation";
  if (!log.endsWith("\n")) throw new Error(incomplete);
  const seen = new Set<string>();
  const commands: ObservedCommand[] = [];
  let pending: { id: string; command: string } | undefined;
  for (const line of log.slice(0, -1).split("\n")) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      // A parser diagnostic could include unredacted command text.
      throw new Error(invalid);
    }
    if (!pending) {
      if (
        row?.event !== "start" ||
        typeof row.id !== "string" ||
        !row.id ||
        seen.has(row.id) ||
        typeof row.command !== "string"
      )
        throw new Error(invalid);
      seen.add(row.id);
      pending = { id: row.id, command: row.command };
      continue;
    }
    if (
      row?.event !== "finish" ||
      row.id !== pending.id ||
      (row.exit !== null && !Number.isInteger(row.exit)) ||
      typeof row.output !== "string"
    )
      throw new Error(invalid);
    commands.push({
      command: pending.command,
      exit: row.exit,
      output: row.output,
    });
    pending = undefined;
  }
  if (pending) throw new Error(incomplete);
  return commands;
}

/**
 * Captures all post-run evidence from the live disposable workspace repository
 * before cleanup:
 * - `git status --porcelain=v1 -uall`
 * - `git diff <base_commit>` (net tracked changes) + `git diff HEAD` (uncommitted tracked changes)
 * - `git log --oneline <base_commit>..HEAD` + commit count
 * - untracked file contents (bounded, symlink-rejected)
 * - declared file snapshots (bounded, symlink-rejected, unchanged-verified)
 * - deterministic post-run checks
 * - provider secret redaction
 */
export async function captureWorkspaceEvidence(params: {
  workspace: StagedWorkspace;
  spec: WorkspaceSpec;
  lane?: string;
  parentEnv?: ParentEnv;
  /** Optional override for untracked filename listing byte budget (used in tests). */
  maxUntrackedListBytes?: number;
  /** Runs the spec's `command` checks against the captured copy. */
  runCommand?: WorkspaceCommandRunner;
  /** The shell tool's private start/finish journal. */
  commandLog?: string;
}): Promise<WorkspaceEvidence> {
  const { workspace, spec } = params;
  const subjectCommands =
    params.commandLog === undefined
      ? undefined
      : observedCommands(params.commandLog);
  const secrets: EnvSecret[] =
    params.lane !== undefined && supportedLanes.includes(params.lane)
      ? providerSecrets(params.lane as Lane, params.parentEnv).secrets
      : [];
  const redactionTally = new Map<string, number>();

  // 1. Create a brand-new, engine-only capture directory AFTER the subject has
  //    exited and snapshot the disposable repo into it using atomic rooted I/O
  //    (never copying subject `.git/config`, `.git/config.worktree`, `.git/hooks`,
  //    or `.git/info/attributes`, and rejecting symlinks/`.git/commondir`/
  //    alternates). The engine rebuilds local config with validated flow bindings
  //    so command checks see approvals without inheriting subject Git settings.
  //    Because capture Git, file snapshots, and checks run strictly
  //    against this private copy, even a detached `setsid` subject process racing
  //    `workspace.repoDir` can never restore malicious config or tamper with
  //    post-run capture.
  const captureCtx = await createCaptureGitContext({
    branch: workspace.branch,
    parentEnv: params.parentEnv,
    excludePathDirs: [workspace.rootDir],
  });
  try {
    const captureRepoDir = captureCtx.repoDir;
    const safeFlags = safeCaptureGitFlags(captureCtx.homeDir);
    const captureEnv = captureCtx.gitEnv;
    const requiredPaths = new Set<string>();
    const ignoreCheckPaths = new Set<string>();
    for (const rawSnap of spec.snapshots) {
      requiredPaths.add(
        validateWorkspaceRelativePath(rawSnap, "snapshot capture"),
      );
    }
    for (const check of spec.checks) {
      if (
        check.kind === "file-exists" ||
        check.kind === "file-absent" ||
        check.kind === "file-unchanged" ||
        check.kind === "file-equals" ||
        check.kind === "file-matches" ||
        check.kind === "file-not-matches" ||
        check.kind === "json-check" ||
        check.kind === "yaml-check"
      ) {
        requiredPaths.add(
          validateWorkspaceRelativePath(check.path, "workspace check"),
        );
      } else if (check.kind === "git-ignored") {
        ignoreCheckPaths.add(
          validateWorkspaceRelativePath(check.path, "workspace check"),
        );
      }
    }
    const { remotes, truncatedTrackedFiles } = await snapshotRepoForCapture(
      workspace.repoDir,
      captureRepoDir,
      captureCtx.homeDir,
      workspace.fileMode,
      {
        captureEnv,
        safeFlags,
        requiredPaths,
        ignoreCheckPaths,
        maxDiffBytes: spec.maxDiffBytes,
      },
    );

    // 2. Capture git branch, head commit, status, diffs, log, and untracked
    //    names concurrently against the frozen engine-only snapshot copy with
    //    GIT_OPTIONAL_LOCKS=0 so parallel read-only git processes never contend
    //    on `.git/index.lock`.
    const captureReadEnv: Record<string, string> = {
      ...captureEnv,
      GIT_OPTIONAL_LOCKS: "0",
    };
    const [
      branchRes,
      headRes,
      statusCapture,
      workingDiffCapture,
      stagedDiffCapture,
      untrackedListCapture,
    ] = await Promise.all([
      runIsolatedGitBounded(
        captureRepoDir,
        [...safeFlags, "symbolic-ref", "--short", "HEAD"],
        captureReadEnv,
        { maxBytes: 4096, allowNonZero: true },
      ),
      runIsolatedGitBounded(
        captureRepoDir,
        [...safeFlags, "rev-parse", "HEAD"],
        captureReadEnv,
        { maxBytes: 4096 },
      ),
      runIsolatedGitBounded(
        captureRepoDir,
        [...safeFlags, "status", "--porcelain=v1", "-uall"],
        captureReadEnv,
        { maxBytes: maxWorkspaceStatusBytes },
      ),
      runIsolatedGitBounded(
        captureRepoDir,
        [...safeFlags, "diff", "--no-ext-diff", "--no-textconv", "HEAD"],
        captureReadEnv,
        { maxBytes: spec.maxDiffBytes },
      ),
      runIsolatedGitBounded(
        captureRepoDir,
        [
          ...safeFlags,
          "diff",
          "--cached",
          "--no-ext-diff",
          "--no-textconv",
          "HEAD",
        ],
        captureReadEnv,
        { maxBytes: spec.maxDiffBytes },
      ),
      runIsolatedGitBounded(
        captureRepoDir,
        [...safeFlags, "ls-files", "--others", "--exclude-standard", "-z"],
        captureReadEnv,
        { maxBytes: params.maxUntrackedListBytes ?? maxWorkspaceStatusBytes },
      ),
    ]);

    const branch =
      branchRes.status === 0
        ? branchRes.stdout.toString("utf8").trim()
        : "HEAD";
    const headCommit = headRes.stdout.toString("utf8").trim();

    let commitCount: number;
    let diffCapture: typeof workingDiffCapture;
    let logCapture: typeof workingDiffCapture;
    if (headCommit === workspace.baseCommitSha) {
      commitCount = 0;
      diffCapture = workingDiffCapture;
      logCapture = {
        status: 0,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        truncated: false,
      };
    } else {
      const [countRes, baseDiffRes, baseLogRes] = await Promise.all([
        runIsolatedGitBounded(
          captureRepoDir,
          [
            ...safeFlags,
            "rev-list",
            "--count",
            `${workspace.baseCommitSha}..HEAD`,
          ],
          captureReadEnv,
          { maxBytes: 4096 },
        ),
        runIsolatedGitBounded(
          captureRepoDir,
          [
            ...safeFlags,
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            workspace.baseCommitSha,
          ],
          captureReadEnv,
          { maxBytes: spec.maxDiffBytes },
        ),
        runIsolatedGitBounded(
          captureRepoDir,
          [
            ...safeFlags,
            "log",
            "--oneline",
            `${workspace.baseCommitSha}..HEAD`,
          ],
          captureReadEnv,
          { maxBytes: maxWorkspaceLogBytes },
        ),
      ]);
      commitCount =
        Number.parseInt(countRes.stdout.toString("utf8").trim(), 10) || 0;
      diffCapture = baseDiffRes;
      logCapture = baseLogRes;
    }

    const statusRaw = applyRedaction(
      statusCapture.stdout,
      secrets,
      redactionTally,
    );
    const statusBounded = boundUtf8(statusRaw, maxWorkspaceStatusBytes);
    const statusTruncated = statusCapture.truncated || statusBounded.truncated;

    // Run applyRedaction on both diff and workingDiff even when reused so exact
    // redactionTally counts remain identical.
    const diffRaw = applyRedaction(diffCapture.stdout, secrets, redactionTally);
    const diffBounded = boundUtf8(diffRaw, spec.maxDiffBytes);
    const diffTruncated =
      diffCapture.truncated ||
      diffBounded.truncated ||
      truncatedTrackedFiles.length > 0;

    const workingDiffRaw = applyRedaction(
      workingDiffCapture.stdout,
      secrets,
      redactionTally,
    );
    const workingDiffBounded = boundUtf8(workingDiffRaw, spec.maxDiffBytes);
    const workingDiffTruncated =
      workingDiffCapture.truncated ||
      workingDiffBounded.truncated ||
      truncatedTrackedFiles.length > 0;

    const stagedDiffRaw = applyRedaction(
      stagedDiffCapture.stdout,
      secrets,
      redactionTally,
    );
    const stagedDiffBounded = boundUtf8(stagedDiffRaw, spec.maxDiffBytes);
    const stagedDiffTruncated =
      stagedDiffCapture.truncated || stagedDiffBounded.truncated;

    const logRaw = applyRedaction(logCapture.stdout, secrets, redactionTally);
    const logBounded = boundUtf8(logRaw, maxWorkspaceLogBytes);
    const logTruncated = logCapture.truncated || logBounded.truncated;

    // 3. Capture untracked non-ignored files safely through openRoot (rejecting symlinks/traversal).
    const { names: untrackedNames, listTruncated: untrackedListTruncated } =
      parseUntrackedListZ(
        untrackedListCapture.stdout,
        untrackedListCapture.truncated,
      );

    const untrackedFiles: CapturedUntrackedFile[] = [];
    let untrackedOmitted = untrackedListTruncated ? 1 : 0;
    let untrackedTotalBytes = 0;
    const snapshots: CapturedSnapshot[] = [];

    const root = await openRoot(captureRepoDir);
    let excludeText = "";
    let excludeTruncated = false;
    try {
      // The grader sees the exclude file as the subject left it. Capture has
      // already refused a symlink here, and the copy is the engine's own.
      try {
        const excludeFile = await root.open(".git/info/exclude");
        try {
          const chunks: Buffer[] = [];
          let total = 0;
          const limit = maxWorkspaceExcludeBytes + 1;
          while (total < limit) {
            const buf = Buffer.allocUnsafe(Math.min(32 * 1024, limit - total));
            const { bytesRead } = await excludeFile.read(
              buf,
              0,
              buf.length,
              null,
            );
            if (bytesRead === 0) break;
            chunks.push(buf.subarray(0, bytesRead));
            total += bytesRead;
          }
          const whole = Buffer.concat(chunks);
          excludeTruncated = whole.length > maxWorkspaceExcludeBytes;
          const kept = boundUtf8(whole, maxWorkspaceExcludeBytes);
          excludeText = applyRedactionString(
            kept.text,
            secrets,
            redactionTally,
          );
          excludeTruncated ||= kept.truncated;
        } finally {
          await excludeFile.close();
        }
      } catch (cause) {
        if (!isNotExist(cause)) throw cause;
      }
      for (const rawName of untrackedNames) {
        const safe = validateWorkspaceRelativePath(
          rawName,
          "untracked capture",
        );
        await assertNoSymlinkComponents(root, safe, "untracked capture");
        let info;
        try {
          info = await root.lstat(safe);
        } catch (cause) {
          if (isNotExist(cause)) continue;
          throw cause;
        }
        if (info.isSymbolicLink()) {
          throw new WorkspaceContainmentError(
            `untracked capture: symlink ${quoteDiagnostic(safe)} is forbidden`,
          );
        }
        if (info.isIrregular()) {
          throw new WorkspaceContainmentError(
            `untracked capture: irregular file ${quoteDiagnostic(safe)} is forbidden`,
          );
        }
        if (!info.isFile()) continue;
        if (untrackedFiles.length >= maxWorkspaceUntrackedFiles) {
          untrackedOmitted++;
          continue;
        }
        const remaining = maxWorkspaceUntrackedTotalBytes - untrackedTotalBytes;
        if (remaining <= 0) {
          untrackedOmitted++;
          continue;
        }
        const readCap = Math.min(maxWorkspaceUntrackedFileBytes, remaining);
        const file = await root.open(safe);
        let rawBytes: Buffer;
        let truncated = false;
        try {
          const chunks: Buffer[] = [];
          let totalRead = 0;
          const limit = readCap + 1;
          while (totalRead < limit) {
            const want = Math.min(32 * 1024, limit - totalRead);
            const buf = Buffer.allocUnsafe(want);
            const { bytesRead } = await file.read(buf, 0, want, null);
            if (bytesRead === 0) break;
            chunks.push(buf.subarray(0, bytesRead));
            totalRead += bytesRead;
          }
          const combined = Buffer.concat(chunks);
          if (combined.length > readCap) {
            rawBytes = combined.subarray(0, readCap);
            truncated = true;
          } else {
            rawBytes = combined;
          }
        } finally {
          await file.close();
        }
        const redacted = applyRedaction(rawBytes, secrets, redactionTally);
        const binary = looksBinary(redacted);
        const displayPath = applyRedactionString(safe, secrets, redactionTally);
        const evidencePath =
          displayPath === safe
            ? `_eval/workspace-untracked/${safe}`
            : `_eval/workspace-untracked/__redacted__/file-${String(untrackedFiles.length + 1).padStart(4, "0")}${binary ? ".bin" : ".txt"}`;
        untrackedTotalBytes += redacted.length;
        untrackedFiles.push({
          path: displayPath,
          evidence_path: evidencePath,
          bytes: redacted.length,
          sha256: digest(redacted),
          binary,
          truncated,
          content: redacted,
        });
      }

      // 4. Capture declared file snapshots safely (strictly rejecting symlinks/traversal).
      for (const rawPath of spec.snapshots) {
        const safe = validateWorkspaceRelativePath(rawPath, "snapshot capture");
        await assertNoSymlinkComponents(root, safe, "snapshot capture");
        const displayPath = applyRedactionString(safe, secrets, redactionTally);
        let info;
        try {
          info = await root.lstat(safe);
        } catch (cause) {
          if (isNotExist(cause)) {
            snapshots.push({
              path: displayPath,
              present: false,
              bytes: 0,
              sha256: "",
              unchanged: false,
              binary: false,
              truncated: false,
              content: null,
            });
            continue;
          }
          throw cause;
        }
        if (info.isSymbolicLink()) {
          throw new WorkspaceContainmentError(
            `snapshot capture: symlink ${quoteDiagnostic(safe)} is forbidden`,
          );
        }
        if (info.isIrregular() || !info.isFile()) {
          throw new WorkspaceContainmentError(
            `snapshot capture: ${quoteDiagnostic(safe)} is not a regular file`,
          );
        }
        const rawBytes = await readFileBounded(
          root,
          safe,
          maxWorkspaceFileBytes,
        );
        const baseline = workspace.initialHashes.get(safe);
        const rawSha = digest(rawBytes);
        const unchanged =
          baseline !== undefined &&
          baseline.bytes === rawBytes.length &&
          baseline.sha256 === rawSha;
        const redacted = applyRedaction(rawBytes, secrets, redactionTally);
        const binary = looksBinary(redacted);
        const evidencePath =
          displayPath === safe
            ? `_eval/workspace-snapshots/${safe}`
            : `_eval/workspace-snapshots/__redacted__/snap-${String(snapshots.length + 1).padStart(4, "0")}${binary ? ".bin" : ".txt"}`;
        snapshots.push({
          path: displayPath,
          evidence_path: evidencePath,
          present: true,
          bytes: redacted.length,
          sha256: digest(redacted),
          unchanged,
          binary,
          truncated: false,
          content: redacted,
        });
      }
    } finally {
      await root.close();
    }

    // 5. Evaluate all deterministic post-run checks while the temp repo is still live,
    //    using the freshly rebuilt engine-only captureEnv, then redact any forwarded
    //    provider secrets from check details before retaining or forwarding to the
    //    grader (preserving exact pass/fail comparison results).
    const rawChecks = await evaluateWorkspaceChecks({
      repoDir: captureRepoDir,
      gitEnv: captureEnv,
      gitCaptureFlags: safeFlags,
      initialHashes: workspace.initialHashes,
      commitCount,
      branch,
      status: statusBounded.text,
      checks: spec.checks,
      baseCommit: workspace.baseCommitSha,
      ...(subjectCommands !== undefined && { subjectCommands }),
      ...(params.runCommand && { runCommand: params.runCommand }),
    });
    const checks = rawChecks.map((check) => ({
      ...check,
      target: applyRedactionString(check.target, secrets, redactionTally),
      detail: applyRedactionString(check.detail, secrets, redactionTally),
    }));

    // Redact subject-controlled metadata identifiers (branch and remote names)
    // AFTER deterministic checks have evaluated against the raw values.
    const redactedBranch = applyRedactionString(
      branch,
      secrets,
      redactionTally,
    );
    const redactedRemotes = remotes.map((name) =>
      applyRedactionString(name, secrets, redactionTally),
    );
    const redactedTruncatedTracked = truncatedTrackedFiles.map((entry) => ({
      path: applyRedactionString(entry.path, secrets, redactionTally),
      bytes: entry.bytes,
    }));
    // Keep the historical one-row-per-command format for retention and grading.
    const commands =
      subjectCommands === undefined
        ? undefined
        : applyRedactionString(
            subjectCommands.map((row) => JSON.stringify(row) + "\n").join(""),
            secrets,
            redactionTally,
          );

    const redactions: WorkspaceRedaction[] = [...redactionTally.entries()]
      .sort(([a], [b]) => compareBytes(a, b))
      .map(([name, count]) => ({ name, count }));

    return {
      fixture: spec.fixture.identity,
      branch: redactedBranch,
      base_commit: workspace.baseCommitSha,
      head_commit: headCommit,
      commit_count: commitCount,
      remotes: redactedRemotes,
      exclude: excludeText,
      exclude_truncated: excludeTruncated,
      status: statusBounded.text,
      status_truncated: statusTruncated,
      diff: diffBounded.text,
      diff_truncated: diffTruncated,
      working_tree_diff: workingDiffBounded.text,
      working_tree_diff_truncated: workingDiffTruncated,
      staged_diff: stagedDiffBounded.text,
      staged_diff_truncated: stagedDiffTruncated,
      ...(redactedTruncatedTracked.length > 0 && {
        truncated_tracked_files: redactedTruncatedTracked,
      }),
      log: logBounded.text,
      log_truncated: logTruncated,
      untracked_files: untrackedFiles,
      untracked_omitted: untrackedOmitted,
      untracked_list_truncated: untrackedListTruncated,
      snapshots,
      checks,
      all_checks_passed: checks.every((c) => c.passed),
      redactions,
      ...(commands !== undefined && { commands }),
    };
  } finally {
    await captureCtx.release();
  }
}

/** Builds the JSON-serializable summary object written to `_eval/workspace.json` and `<lane>.workspace.json`. */
export function workspaceSummaryObject(
  evidence: WorkspaceEvidence,
): Record<string, unknown> {
  return {
    fixture: evidence.fixture,
    branch: evidence.branch,
    base_commit: evidence.base_commit,
    head_commit: evidence.head_commit,
    commit_count: evidence.commit_count,
    remotes: evidence.remotes,
    exclude_truncated: evidence.exclude_truncated,
    status_truncated: evidence.status_truncated,
    diff_truncated: evidence.diff_truncated,
    working_tree_diff_truncated: evidence.working_tree_diff_truncated,
    staged_diff_truncated: evidence.staged_diff_truncated,
    ...(evidence.truncated_tracked_files !== undefined &&
      evidence.truncated_tracked_files.length > 0 && {
        truncated_tracked_files: evidence.truncated_tracked_files,
      }),
    log_truncated: evidence.log_truncated,
    untracked_omitted: evidence.untracked_omitted,
    untracked_list_truncated: evidence.untracked_list_truncated,
    untracked_files: evidence.untracked_files.map((u) => ({
      path: u.path,
      bytes: u.bytes,
      sha256: u.sha256,
      binary: u.binary,
      truncated: u.truncated,
      evidence_path: u.evidence_path,
    })),
    snapshots: evidence.snapshots.map((s) => ({
      path: s.path,
      present: s.present,
      bytes: s.bytes,
      sha256: s.sha256,
      unchanged: s.unchanged,
      binary: s.binary,
      truncated: s.truncated,
      ...(s.present && {
        evidence_path: s.evidence_path ?? `_eval/workspace-snapshots/${s.path}`,
      }),
    })),
    checks_passed: evidence.checks.filter((c) => c.passed).length,
    checks_total: evidence.checks.length,
    all_checks_passed: evidence.all_checks_passed,
    redactions: evidence.redactions,
  };
}

/** Matches the runner's private delivery identity. Smoke and offline runs never prove graded actions. */
export interface WorkspaceObservation {
  kind: "graded" | "smoke" | "offline-hooks";
  run: string;
  attempt: string;
  lane: string;
  asset: string;
  scenario: string;
  configuration: string;
  bankDigest: string;
  caseId?: string;
}

/** Retains the observation and returns an independent check against the captured bytes. */
export async function persistWorkspaceEvidence(
  resultsDir: string,
  lane: string,
  evidence: WorkspaceEvidence,
  observation?: WorkspaceObservation,
) {
  const parts = new Map([
    [
      "checks.json",
      Buffer.from(JSON.stringify(evidence.checks, null, 2) + "\n"),
    ],
    ["diff", Buffer.from(evidence.diff)],
    ["working-tree.diff", Buffer.from(evidence.working_tree_diff)],
    ["staged.diff", Buffer.from(evidence.staged_diff)],
  ]);
  if (evidence.commands !== undefined)
    parts.set("commands.jsonl", Buffer.from(evidence.commands));
  const files = Object.fromEntries(
    [...parts].map(([key, bytes]) => [key, digest(bytes)]),
  );
  const summary = Buffer.from(
    JSON.stringify(
      {
        ...workspaceSummaryObject(evidence),
        ...(observation && { observation: { ...observation, files } }),
      },
      null,
      2,
    ) + "\n",
  );
  // Publish the summary last, so it can never attest to a partially written set.
  parts.set("json", summary);
  for (const [key, bytes] of parts) {
    await publishNoReplace(
      join(resultsDir, `${lane}.workspace.${key}`),
      bytes,
      "workspace observation",
    );
  }
  return {
    digest: digest(summary),
    async verify() {
      const root = await openRoot(resultsDir);
      try {
        for (const [key, bytes] of parts) {
          const name = `${lane}.workspace.${key}`;
          const retained = await readFileBounded(root, name, bytes.length);
          if (!bytes.equals(retained))
            throw new Error(`workspace observation mismatch: ${name}`);
        }
      } finally {
        await root.close();
      }
    },
  };
}
