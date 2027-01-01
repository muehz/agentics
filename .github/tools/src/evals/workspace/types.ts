/**
 * Types, bounds, and errors for real disposable temp-repo workspace execution.
 */
import type { DispatchScript } from "../standin/script.ts";

export const maxWorkspaceFileBytes = 1 << 20; // 1 MiB per file
export const maxWorkspaceTotalBytes = 8 << 20; // 8 MiB total staged fixture
export const maxWorkspaceFiles = 256;
export const maxWorkspaceSnapshots = 64;
export const maxWorkspaceChecks = 64;
export const maxWorkspaceDiffBytes = 512 * 1024; // 512 KiB
export const maxWorkspaceStatusBytes = 256 * 1024; // 256 KiB
export const maxWorkspaceLogBytes = 256 * 1024; // 256 KiB
export const maxWorkspaceUntrackedFileBytes = 256 * 1024; // 256 KiB
export const maxWorkspaceUntrackedTotalBytes = 1 << 20; // 1 MiB
export const maxWorkspaceUntrackedFiles = 64;
export const maxWorkspaceInitialCommits = 16;
export const maxWorkspaceExcludeLines = 32;
export const maxWorkspaceExcludeLineChars = 200;
/** The most of `.git/info/exclude` the evidence keeps. */
export const maxWorkspaceExcludeBytes = 64 * 1024;

/**
 * Where a container sees the workspace's bare `origin`. The directory lives in
 * the disposable workspace and is mounted here, so the remote URL the subject
 * reads is a path inside its sandbox and never a host path or a network name.
 */
export const workspaceOriginPath = "/srv/origin.git";
/** Where a container finds the staged `agx` binary. `/usr/local/bin` is on every common image's PATH. */
export const workspaceAgxPath = "/usr/local/bin/agx";

export const defaultWorkspaceBranch = "main";
export const defaultInitialCommitMessage = "chore: initial fixture commit";
export const deterministicAuthorName = "Agentics Eval Fixture";
export const deterministicAuthorEmail = "fixture@example.invalid";
export const deterministicAuthorDate = "2026-01-01T00:00:00Z";
export const subjectAuthorName = "Agentics Eval Subject";
export const subjectAuthorEmail = "subject@example.invalid";

/** Raised when a workspace fixture, path, or capture violates containment rules. */
export class WorkspaceContainmentError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "WorkspaceContainmentError";
  }
}

/** Identifies the initial fixture tree for a disposable workspace repository. */
export type WorkspaceFixtureRef =
  | { kind: "empty"; identity: "empty" }
  | {
      kind: "bundled";
      skill: string;
      casePath: string;
      identity: string;
    };

/** Runs one `command` check against a captured repository. Throws when the command could not run at all. */
export type WorkspaceCommandRunner = (input: {
  repoDir: string;
  baseCommit: string;
  command: string;
}) => Promise<{ passed: boolean; detail: string }>;

/**
 * One deterministic post-run check evaluated against the disposable temp repo.
 * A check with `decides` sets its assertion's result by itself; any other
 * check only stops a grader from passing the assertion it names.
 */
export type WorkspaceCheck = { decides?: true } & WorkspaceCheckBody;

type WorkspaceCheckBody =
  | {
      id: string;
      assertion_id?: string;
      kind: "command";
      command: string;
    }
  | {
      id: string;
      assertion_id?: string;
      kind: "file-exists";
      path: string;
    }
  | {
      id: string;
      assertion_id?: string;
      kind: "file-absent";
      path: string;
    }
  | {
      id: string;
      assertion_id?: string;
      kind: "file-unchanged";
      path: string;
    }
  | {
      id: string;
      assertion_id?: string;
      kind: "file-equals";
      path: string;
      expected: string;
    }
  | {
      id: string;
      assertion_id?: string;
      kind: "file-matches";
      path: string;
      pattern: string;
      flags?: string;
    }
  | {
      id: string;
      assertion_id?: string;
      kind: "file-not-matches";
      path: string;
      pattern: string;
      flags?: string;
    }
  | {
      id: string;
      assertion_id?: string;
      kind: "json-check";
      path: string;
      pointer?: string;
      hasExpected?: boolean;
      expected?: unknown;
    }
  | {
      id: string;
      assertion_id?: string;
      kind: "yaml-check";
      path: string;
      pointer?: string;
      hasExpected?: boolean;
      expected?: unknown;
    }
  | {
      id: string;
      assertion_id?: string;
      kind: "commit-count";
      min?: number;
      max?: number;
      exact?: number;
    }
  | {
      id: string;
      assertion_id?: string;
      kind: "git-ignored";
      path: string;
      ignored: boolean;
    }
  | {
      id: string;
      assertion_id?: string;
      kind: "git-clean";
      clean: boolean;
    }
  | {
      id: string;
      assertion_id?: string;
      kind: "branch-name";
      expected: string;
    };

/** Additional deterministic fixture commit applied after the initial commit. */
export interface WorkspaceInitialCommit {
  message: string;
  files: ReadonlyMap<string, Uint8Array>;
}

/** Clone-local branch binding and approvals seeded by a fixture manifest. */
export interface WorkspaceFlowSeed {
  folder: string;
  slices?: readonly string[];
  approved: readonly ("intent" | "spec" | "plan" | "brief")[];
}

/** Parsed workspace execution specification for one scenario. */
export interface WorkspaceSpec {
  fixture: WorkspaceFixtureRef;
  /** Bank-only request. Provider admission is checked separately. */
  hooks?: "agentics-pre-tool";
  /** The branch checked out when the subject starts. */
  branch: string;
  /**
   * A base branch that holds the fixture's first commit. `branch` is then
   * created from it and carries the manifest's `initialCommits`.
   */
  base?: string;
  /** Manifest-only flow for the checked-out feature branch. */
  flow?: WorkspaceFlowSeed;
  /** Name of a local bare remote inside the workspace. Needs a container. */
  remote?: string;
  /** Branches pushed to `remote` with upstream tracking. The base branch is always pushed. */
  pushed?: string[];
  /** Fixture files staged in the working tree but left out of every commit. */
  untracked?: string[];
  /** Lines the engine writes to `.git/info/exclude` before the subject starts. */
  exclude?: string[];
  /**
   * `absent` keeps `agx` out of the container, for a case that asserts the
   * helper is unavailable. Without it every container run gets `agx`.
   */
  agx?: "absent";
  /**
   * Opts the subject into the dispatch stand-in: `Agent` and `ScheduleWakeup`
   * tools that run nothing and answer from these results. Absent: the subject
   * has neither tool.
   */
  dispatch?: DispatchScript;
  initialCommitMessage: string;
  snapshots: string[];
  checks: WorkspaceCheck[];
  maxDiffBytes: number;
  /** Tracks which options were explicitly supplied in the bank so fixture manifest defaults apply when omitted. */
  explicit?: {
    branch?: boolean;
    initialCommitMessage?: boolean;
    maxDiffBytes?: boolean;
  };
}

/** Verified in-memory fixture payload ready to stage into a disposable temp git repo. */
export interface LoadedWorkspaceFixture {
  spec: WorkspaceSpec;
  files: Map<string, Uint8Array>;
  /** Repo-relative paths from `files` that had POSIX executable permission bits set. */
  executableFiles?: ReadonlySet<string>;
  initialCommits: WorkspaceInitialCommit[];
}

/** Baseline file identity captured before the subject starts. */
export interface BaselineFileHash {
  sha256: string;
  bytes: number;
}

/** A live disposable temporary git repository isolated outside the host checkout. */
export interface StagedWorkspace {
  /** Private temp parent holding sibling `home/`, `repo/`, and `tmp/`. */
  readonly rootDir: string;
  /** Disposable git repository working directory passed as subject `cwd`. */
  readonly repoDir: string;
  /** Isolated `HOME` / git-config directory outside `repoDir`. */
  readonly homeDir: string;
  /** Isolated per-run writable temp directory (`CLAUDE_CODE_TMPDIR`/`TMPDIR`) outside `repoDir`. */
  readonly tmpDir: string;
  /** Isolated `GIT_CONFIG_GLOBAL` file path. */
  readonly gitConfigPath: string;
  /** Initial checked-out branch name. */
  readonly branch: string;
  /** Host directory of the bare `origin` repository, present when the spec declares a remote. */
  readonly originDir?: string;
  /** Engine-initialized `core.fileMode` setting captured before subject execution. */
  readonly fileMode: boolean;
  /** Deterministic HEAD commit SHA recorded before subject execution. */
  readonly baseCommitSha: string;
  /** Baseline file hashes recorded before subject execution. */
  readonly initialHashes: ReadonlyMap<string, BaselineFileHash>;
  /** Strictly isolated environment for engine-invoked `git` commands. */
  readonly gitEnv: Readonly<Record<string, string>>;
  /** Git-isolation environment overrides injected into the subject provider process. */
  readonly subjectEnv: Readonly<Record<string, string>>;
  /** Removes the entire private temporary workspace tree idempotently. */
  release(): Promise<void>;
}

/** Captured post-run snapshot of one declared file path. */
export interface CapturedSnapshot {
  path: string;
  evidence_path?: string;
  present: boolean;
  bytes: number;
  sha256: string;
  unchanged: boolean;
  binary: boolean;
  truncated: boolean;
  content: Buffer | null;
}

/** Captured post-run content of one untracked file. */
export interface CapturedUntrackedFile {
  path: string;
  evidence_path: string;
  bytes: number;
  sha256: string;
  binary: boolean;
  truncated: boolean;
  content: Buffer;
}

/** Result of evaluating one deterministic post-run workspace check. */
export interface WorkspaceCheckResult {
  id: string;
  assertion_id?: string;
  decides?: true;
  kind: WorkspaceCheck["kind"];
  target: string;
  passed: boolean;
  detail: string;
}

/** Redaction count recorded while sanitizing captured workspace evidence. */
export interface WorkspaceRedaction {
  name: string;
  count: number;
}

/** Tracked working-tree file whose uncommitted diff payload exceeded the capture copy cap. */
export interface TruncatedTrackedFile {
  path: string;
  bytes: number;
}

/** Full post-run evidence captured from a disposable workspace before cleanup. */
export interface WorkspaceEvidence {
  fixture: string;
  branch: string;
  base_commit: string;
  head_commit: string;
  commit_count: number;
  remotes: string[];
  /** Final content of `.git/info/exclude`, empty when the file is absent. */
  exclude: string;
  exclude_truncated: boolean;
  status: string;
  status_truncated: boolean;
  diff: string;
  diff_truncated: boolean;
  working_tree_diff: string;
  working_tree_diff_truncated: boolean;
  staged_diff: string;
  staged_diff_truncated: boolean;
  truncated_tracked_files?: TruncatedTrackedFile[];
  log: string;
  log_truncated: boolean;
  untracked_files: CapturedUntrackedFile[];
  untracked_omitted: number;
  untracked_list_truncated: boolean;
  snapshots: CapturedSnapshot[];
  checks: WorkspaceCheckResult[];
  all_checks_passed: boolean;
  redactions: WorkspaceRedaction[];
  /** JSON lines of the commands the subject ran, present only for a container run. */
  commands?: string;
}
