import { quoteDiagnostic } from "../encoding/text.ts";
import type { Redaction } from "../evidence/bindings.ts";
import type { HookCapability } from "./hook-policy.ts";
import type { Conversation } from "./session.ts";

/** Provider lanes and outcomes shared by the evaluation runner. */
export const providerLanes = ["claude", "codex", "copilot", "agy"] as const;
export type Lane = (typeof providerLanes)[number];
export function isProviderLane(value: string): value is Lane {
  return providerLanes.some((lane) => lane === value);
}

/** Allowed provider reasoning/effort levels, validated fail-closed. */
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

export type EffortLevel = (typeof EFFORT_LEVELS)[number];

const allowedEffortLevels: ReadonlySet<string> = new Set(EFFORT_LEVELS);

/**
 * Validates a provider reasoning/effort level against the strict allowlist.
 * Rejects blank, whitespace-padded, mixed-case, metacharacter, and unknown values.
 */
export function validateEffort(value: string, source = "effort"): EffortLevel {
  if (!allowedEffortLevels.has(value)) {
    throw new Error(
      `${source} must be one of ${EFFORT_LEVELS.join(", ")}; got ${quoteDiagnostic(value)}`,
    );
  }
  return value as EffortLevel;
}

export type FailureClass = "process" | "timeout" | "transport" | "grader";

/** Progress events from the runner must remain assignable to this provider view. */
export interface ProviderProgressEvent {
  event: string;
  lane: Lane;
  model: string;
  resolvedModel?: string;
  outcome?: string;
  durationMs?: number;
}

/** Inputs needed to stage and run one provider. */
export interface ProviderRequest {
  lane: Lane;
  model: string;
  /** Optional validated reasoning/effort level (`low | medium | high | xhigh | max`). */
  effort?: string;
  /** Source packet to stage; this is not the staged working directory. */
  packetDir: string;
  promptFile: string;
  artifactWrites: string[];
  schema?: unknown;
  /**
   * The subject conversation this process serves. Omitted for graders and for
   * runs that are not subject turns, which are never resumed.
   */
  conversation?: Conversation;
  /** Per-turn UUID for Claude's stream-json user acknowledgement. Never sent to the grader. */
  deliveryId?: string;
  timeoutMs: number;
  progress?: (event: ProviderProgressEvent) => void;
  stdout: { path: string; fd: number };
  stderr: { path: string; fd: number };
  executable?: string;
  cleanupTimeoutMs?: number;
  jsonSchema?: string;
  outputSchemaPath?: string;
  /** Opt-in for observations that pass the subject and grader inputs inline. */
  codexToolFree?: boolean;
  /** Enables Codex's update_plan todo-list tool, which Codex hides by default. */
  codexPlanTool?: boolean;
  /**
   * Gives Claude only its read and task tools, which print mode otherwise
   * omits, and records stream-json events so the task calls are retained.
   */
  claudeTaskTools?: boolean;
  /**
   * Opt-in disposable temp-repo workspace execution mode for tool-heavy skills.
   * Enables workspace-scoped file and command tools inside `workingDirectory`
   * while keeping packet guidance served via the read-only MCP packet reader.
   */
  workspaceExecution?: boolean;
  /**
   * Gives a Claude reader session one more MCP tool, which runs commands in an
   * already started workspace container. Excludes `workspaceExecution`: the CLI
   * keeps no file or shell tools of its own on the host.
   */
  workspaceShell?: {
    /** Absolute path of the shell server's entry point. */
    script: string;
    container: string;
    /** Absolute path the server appends one JSON line per command to. */
    log: string;
  };
  /**
   * Gives a Claude reader session the dispatch stand-in: two MCP tools shaped
   * like the host's `Agent` and `ScheduleWakeup`, which run nothing and
   * answer from the case's script. Works beside `workspaceExecution` or
   * `workspaceShell`, and alone on a read-only subject.
   */
  dispatch?: {
    /** Absolute path of the stand-in server's entry point. */
    script: string;
    /** Absolute path of the script file the server reads. */
    scriptFile: string;
    /** Absolute path the server appends one JSON line per call to. */
    log: string;
  };
  /** Only an admitted disposable subject carries a fresh turn capability.
   * A declaration alone requests hooks but does not establish qualification. */
  workspaceHooks?: true | HookCapability;
  /**
   * Optional working directory override for the spawned provider process
   * (used by disposable temp-repo workspace execution; `reader` still serves
   * from the staged packet root).
   */
  workingDirectory?: string;
  /**
   * Additional environment overrides applied after `providerEnv` filtering
   * (used for git config/ceiling isolation and subprocess secret scrubbing in
   * disposable workspace runs).
   */
  extraEnv?: Readonly<Record<string, string>>;
  /**
   * Persistent host paths (such as the evaluated checkout root, original
   * packet directory, and run/cycle output directories) to deny reads on
   * inside process-scoped OS sandboxes (e.g. Claude on Linux/macOS) without
   * mutating host filesystem ACLs.
   */
  workspaceDenyReadPaths?: readonly string[];
  /**
   * Temp parent directories (such as `/tmp`, parent `$TMPDIR`, and the parent
   * of `stagedWorkspace.rootDir`) denied in Claude's `sandbox.filesystem.denyRead`
   * so concurrent sibling stages (`agentics-evals-stage-*`), ref exports, stdin
   * prompts, captures, and sibling workspaces remain unreadable from Bash while
   * `.` and `workspaceTmpDir` stay carved open via `allowRead`/`allowWrite`.
   */
  workspaceTempDenyReadPaths?: readonly string[];
  /**
   * Engine-owned temporary paths (such as the disposable workspace's sibling
   * `home/` directory) safe to deny reads on in both process-scoped sandboxes
   * and Windows ACL-based sandboxes (deleted cleanly when the run finishes).
   */
  workspaceEphemeralDenyReadPaths?: readonly string[];
  /**
   * Per-workspace isolated temporary directory (e.g. sibling `tmp/` under the
   * disposable workspace root) granted read/write access inside Claude's OS
   * sandbox while shared host/user temp directories are write-denied.
   */
  workspaceTmpDir?: string;
  /**
   * Shared temporary directories (e.g. `/tmp/claude-<uid>`, parent `$TMPDIR`)
   * explicitly write-denied inside Claude's OS sandbox so subjects cannot write
   * outside the disposable workspace tree.
   */
  workspaceDenyWritePaths?: readonly string[];
  /**
   * Narrow read-only runtime/toolchain paths under `$HOME` (such as an nvm/fnm/
   * volta Node installation) reopened via `sandbox.filesystem.allowRead` inside
   * Claude's OS sandbox while keeping credentials and evaluation inputs denied.
   */
  workspaceAllowReadPaths?: readonly string[];
  /**
   * Explicit opt-in allowing Windows Codex disposable workspace execution under
   * the elevated sandbox's `:root` read model (`AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE=1`).
   */
  allowWindowsCodexWorkspace?: boolean;
  /**
   * Opt-in packet reader. The engine stages the packet, writes the MCP config
   * to `mcpConfig.fd`, closes both handles, appends the reader paragraph to
   * the prompt input and exposes the reader in place of native file reading.
   * Both handles are closed on every outcome.
   */
  reader?: {
    /** Absolute path of the reader entry point. */
    script: string;
    pageBytes: number;
    log: { path: string; fd: number };
    mcpConfig: { path: string; fd: number };
    /**
     * Selects the reader prompt paragraph; defaults to `"subject"`. A
     * `"session"` prompt is sent as written, with no paragraph appended.
     */
    role?: "subject" | "grader" | "session";
  };
  /** Parent environment to filter; defaults to process.env in the provider implementation. */
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  stage?: (
    packetDir: string,
  ) => Promise<{ dir: string; release: () => Promise<void> }>;
  preExecution?: (dir: string) => Promise<void>;
  postExecution?: (dir: string) => Promise<void>;
  verify?: (dir: string) => Promise<void>;
}

export interface ProviderResult {
  stdoutPath: string;
  stderrPath: string;
  exitCode: number | null;
  failure?: FailureClass;
  resolvedModel?: string;
  cancelled: boolean;
  durationMs: number;
  redactions: Redaction[];
  errors: Error[];
}

export interface FailureClassificationInput {
  timedOut: boolean;
  cancelled: boolean;
  launchError?: unknown;
  exitCode?: number | null;
}

export interface FailureClassification {
  failure?: FailureClass;
  cancelled: boolean;
}

/** Parent cancellation takes precedence over a provider timeout. */
export function classifyFailure({
  timedOut,
  cancelled,
  launchError,
  exitCode,
}: FailureClassificationInput): FailureClassification {
  if (cancelled) return { failure: undefined, cancelled: true };
  if (timedOut) return { failure: "timeout", cancelled: false };
  if (
    (launchError !== undefined && launchError !== null) ||
    (exitCode !== undefined && exitCode !== null && exitCode !== 0)
  ) {
    return { failure: "process", cancelled: false };
  }
  return { failure: undefined, cancelled: false };
}

/** Marks provider output that could not be decoded as a transport failure. */
export class ProviderTransportError extends Error {
  readonly failure = "transport" as const;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ProviderTransportError";
  }
}

export const artifactInventoryFailureMessage =
  "artifact output verification failed";

/** Marks an output inventory refusal. Its path, inspection detail and cause are internal. */
export class ArtifactInventoryError extends Error {
  readonly path: string;
  readonly inspectionDetail?: string;

  constructor(
    path: string,
    options?: ErrorOptions & { inspectionDetail?: string },
  ) {
    super(artifactInventoryFailureMessage, options);
    this.name = "ArtifactInventoryError";
    this.path = path;
    this.inspectionDetail = options?.inspectionDetail;
  }
}
