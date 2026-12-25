/** Runs bounded skill dispatch and publishes its evidence as it goes. */
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  Config as CycleConfig,
  Outcome as CycleOutcome,
  Status as CycleStatus,
} from "../cycle/config.ts";
import { childEnvironment } from "../platform/child-environment.ts";
import { message } from "../platform/error-message.ts";
import { fromNodeError } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { EVALS_RECORD_PATH } from "../repo/eval-paths.ts";
import { indentJson } from "../encoding/json-indent.ts";
import { fields, marshal, sortedMap } from "../encoding/json-write.ts";
import { quoteDiagnostic, trimSpace } from "../encoding/text.ts";
import { formatDuration } from "../encoding/time.ts";
import { processStateText } from "../process/outcome.ts";
import { getenv, type EvalEnv } from "../repo/evalroot.ts";
import { mkdirAll } from "../storage/directories.ts";
import { publishMetadata } from "../storage/publication.ts";
import {
  copilotVersionMatches,
  probeCopilotVersion,
  versionProbeTimeout,
} from "./probe.ts";
import { dispatchSkillLimit, type Selection } from "./select.ts";

/** One complete skill cycle's default bound (61 minutes), in nanoseconds. */
export const cycleTimeout = 61n * 60n * 1_000_000_000n;

/** A byte sink the cycle writes its own stdout and stderr to. */
export interface StreamWriter {
  write(chunk: string | Uint8Array): unknown;
}

/** Supplies the cycle adapter and the environment dispatch reads. */
export interface Dependencies {
  runCycle(
    signal: AbortSignal,
    config: CycleConfig,
    stdout: StreamWriter,
    stderr: StreamWriter,
  ): Promise<CycleOutcome>;
  env: EvalEnv;
  /** The platform whose variable lookup rule applies; absent means this host's. */
  platform?: NodeJS.Platform;
}

/** Bounded dispatch inputs. Durations are nanoseconds. */
export interface Config {
  mode: string;
  repoRoot: string;
  model: string;
  /** Optional separate Copilot grader model when distinct from `model`. */
  graderModel?: string;
  graderProvider?: import("../provider/types.ts").Lane;
  graderEffort?: import("../provider/types.ts").EffortLevel;
  outputDir: string;
  selection: Selection;
  providerTimeout: bigint;
  cycleTimeout: bigint;
  /** Replaces the real Copilot version probe; absent means the real one. */
  versionProbe?: (signal: AbortSignal) => Promise<string>;
  /**
   * The Copilot CLI version a run requires. Empty records "unknown" and
   * accepts whatever copilot --version reports.
   */
  copilotVersion: string;
}

/** One skill's disposition; a null exit means the skill is still running. */
interface Outcome {
  exit: number | null;
  outcome: string;
  error: string;
}

/** The dispatch disposition, independent of command exit values. */
export const Status = {
  /** Every selected skill completed successfully. */
  Complete: "complete",
  /** Dispatch ended with one or more failed skill outcomes. */
  Incomplete: "incomplete",
  /** Dispatch refused the request before running a skill. */
  PreflightRejected: "preflight-rejected",
  /** The operation exceeded its deadline. */
  TimedOut: "timed-out",
} as const;
export type Status = (typeof Status)[keyof typeof Status];

/**
 * The disposition together with the error that ended dispatch, if any; a
 * failed setup still carries the status the caller maps to an exit code.
 */
export interface Result {
  status: Status;
  error: Error | null;
}

interface DispatchRecord {
  selection: Selection;
  commit: string;
  harnessCommit: string;
  requestedRevision: string;
  runId: string;
  runAttempt: string;
  model: string;
  graderModel?: string;
  graderProvider?: import("../provider/types.ts").Lane;
  graderEffort?: import("../provider/types.ts").EffortLevel;
  copilotVersion: string;
  copilotVersionObserved: string;
  providerTimeout: string;
  cycleTimeoutSeconds: number;
  results: Map<string, Outcome>;
  error: string;
}

const credentialsBlocked =
  "Credentials blocked: pass an authorized token through COPILOT_GITHUB_TOKEN; in Actions, use github.token with copilot-requests: write.";

// setTimeout fires after 1 ms for any delay above this.
const maxTimerDelay = 2_147_483_647;

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

// The abort reason's name distinguishes a deadline from cancellation.
function isDeadline(signal: AbortSignal): boolean {
  const reason: unknown = signal.reason;
  return (
    typeof reason === "object" &&
    reason !== null &&
    (reason as { name?: unknown }).name === "TimeoutError"
  );
}

function envOr(
  env: EvalEnv,
  platform: NodeJS.Platform,
  name: string,
  fallback: string,
): string {
  const value = getenv(env, name, platform);
  return value === "" ? fallback : value;
}

// Convert whole seconds and the remainder separately to preserve precision
// when converting a large bigint duration.
function seconds(nanoseconds: bigint): number {
  return (
    Number(nanoseconds / 1_000_000_000n) +
    Number(nanoseconds % 1_000_000_000n) / 1e9
  );
}

function resolveCommit(root: string): string {
  const result = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], {
    env: childEnvironment(process.env),
    shell: false,
    windowsHide: true,
  });
  const error = result.error as NodeJS.ErrnoException | undefined;
  let failure = "";
  if (error?.code === "ENOENT")
    failure = `exec: "git": executable file not found in ${process.platform === "win32" ? "%PATH%" : "$PATH"}`;
  else if (error) failure = error.message;
  else if (result.signal !== null || result.status !== 0)
    failure = processStateText(
      { exitCode: result.status, signal: result.signal },
      process.platform,
    );
  if (failure !== "") throw new Error(`resolve candidate commit: ${failure}`);
  return trimSpace(decodeByteString(result.stdout));
}

/**
 * Runs each selected skill in order and republishes run.json and summary.md
 * after every change. A failed skill resolves with its status and error.
 */
export async function execute(
  signal: AbortSignal,
  config: Config,
  deps: Dependencies,
): Promise<Result> {
  let commit: string;
  try {
    commit = resolveCommit(config.repoRoot);
    await mkdirAll(dirname(config.outputDir), 0o755);
    try {
      mkdirSync(nodeFsPath(config.outputDir), { mode: 0o755 });
    } catch (cause) {
      throw fromNodeError(
        "mkdir",
        config.outputDir,
        cause as NodeJS.ErrnoException,
      );
    }
  } catch (error) {
    return { status: Status.PreflightRejected, error: toError(error) };
  }
  const env = deps.env;
  const platform = deps.platform ?? process.platform;
  const record: DispatchRecord = {
    selection: config.selection,
    commit,
    harnessCommit: envOr(env, platform, "GITHUB_SHA", "local"),
    requestedRevision: envOr(env, platform, "EVAL_REVISION", "local"),
    runId: envOr(env, platform, "GITHUB_RUN_ID", "local"),
    runAttempt: envOr(env, platform, "GITHUB_RUN_ATTEMPT", "local"),
    model: config.model,
    ...(config.graderProvider && { graderProvider: config.graderProvider }),
    ...(config.graderEffort && { graderEffort: config.graderEffort }),
    ...(config.graderModel !== undefined &&
      config.graderModel !== "" &&
      config.graderModel !== config.model && {
        graderModel: config.graderModel,
      }),
    copilotVersion:
      config.copilotVersion === "" ? "unknown" : config.copilotVersion,
    copilotVersionObserved: "",
    providerTimeout: formatDuration(config.providerTimeout),
    cycleTimeoutSeconds: seconds(config.cycleTimeout),
    results: new Map(),
    error: "",
  };
  const finish = async (status: Status): Promise<Result> => {
    try {
      await saveDispatch(config.outputDir, record);
    } catch (error) {
      return { status, error: toError(error) };
    }
    return { status, error: null };
  };
  const recordAll = (exit: number, outcome: string): void => {
    for (const name of config.selection.selected)
      record.results.set(name, { exit, outcome, error: "" });
  };

  if (getenv(env, "COPILOT_GITHUB_TOKEN", platform) === "") {
    record.error = credentialsBlocked;
    recordAll(3, "credentials-blocked");
    return finish(Status.PreflightRejected);
  }
  const probe =
    config.versionProbe ??
    ((probeSignal: AbortSignal) =>
      probeCopilotVersion(env, probeSignal, versionProbeTimeout));
  let observed = "";
  let probeError: string | null = null;
  try {
    observed = await probe(signal);
  } catch (error) {
    probeError = message(error);
  }
  record.copilotVersionObserved =
    probeError === null ? observed : "unavailable";
  // An abort can end the probe before copilot runs, with the same shape as a
  // real mismatch; naming the abort keeps a diagnosis off the pin.
  if (signal.aborted) {
    const deadline = isDeadline(signal);
    const outcome = deadline ? "execution-timeout" : "execution-canceled";
    record.error = `${outcome} during the Copilot version probe: ${deadline ? "context deadline exceeded" : "context canceled"}`;
    recordAll(deadline ? 124 : 1, outcome);
    return finish(deadline ? Status.TimedOut : Status.Incomplete);
  }
  const pin = config.copilotVersion;
  if (
    pin !== "" &&
    (probeError !== null || !copilotVersionMatches(observed, pin))
  ) {
    record.error = `Copilot version blocked: the pinned version (EVAL_COPILOT_VERSION, else settings.copilot-version in ${EVALS_RECORD_PATH}) is ${pin} but copilot --version reported ${quoteDiagnostic(record.copilotVersionObserved)}`;
    if (probeError !== null) record.error += `: ${probeError}`;
    recordAll(3, "preflight-blocked");
    return finish(Status.PreflightRejected);
  }

  let status: Status = Status.Complete;
  for (const name of config.selection.selected) {
    record.results.set(name, { exit: null, outcome: "running", error: "" });
    try {
      await saveDispatch(config.outputDir, record);
    } catch (error) {
      return { status: Status.Incomplete, error: toError(error) };
    }
    const outcome = await dispatchSkill(signal, config, name, deps);
    record.results.set(name, outcome);
    if (outcome.outcome !== "passing" && outcome.outcome !== "needs-revision")
      status = Status.Incomplete;
    try {
      await saveDispatch(config.outputDir, record);
    } catch (error) {
      return { status: Status.Incomplete, error: toError(error) };
    }
  }
  return { status, error: null };
}

// Mirrors os.Create: create or truncate, read-write, mode 0666 before umask.
function createStream(path: string): number {
  try {
    return openSync(nodeFsPath(path), "w+", 0o666);
  } catch (cause) {
    throw fromNodeError("open", path, cause as NodeJS.ErrnoException);
  }
}

function closeStream(path: string, fd: number): Error | null {
  try {
    closeSync(fd);
    return null;
  } catch (cause) {
    return fromNodeError("close", path, cause as NodeJS.ErrnoException);
  }
}

// Writes reach the descriptor before write returns, so the bytes are on disk
// when the runner settles.
function streamWriter(fd: number): StreamWriter {
  return {
    write(chunk) {
      const bytes =
        typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      for (let offset = 0; offset < bytes.length;)
        offset += writeSync(fd, bytes, offset, bytes.length - offset);
      return bytes.length;
    },
  };
}

// errors.Join's text: the non-nil messages, one per line.
function joined(errors: (Error | null)[]): Error | null {
  const present = errors.filter((error): error is Error => error !== null);
  if (present.length === 0) return null;
  if (present.length === 1) return present[0]!;
  return new AggregateError(
    present,
    present.map((error) => error.message).join("\n"),
  );
}

// Aborts with the parent's reason, or with a TimeoutError once the deadline
// passes. The timer stays referenced so a runner that only waits for the
// abort keeps the process alive until it fires.
function deadlineSignal(
  parent: AbortSignal,
  timeout: bigint,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const expire = () =>
    controller.abort(
      new DOMException("context deadline exceeded", "TimeoutError"),
    );
  const follow = () => controller.abort(parent.reason);
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (parent.aborted) follow();
  else {
    parent.addEventListener("abort", follow, { once: true });
    if (timeout <= 0n) expire();
    else {
      // Rounding up keeps a sub-millisecond deadline from becoming zero.
      let remaining = (timeout + 999_999n) / 1_000_000n;
      const arm = () => {
        const delay =
          remaining > BigInt(maxTimerDelay) ? maxTimerDelay : Number(remaining);
        remaining -= BigInt(delay);
        timer = setTimeout(() => (remaining > 0n ? arm() : expire()), delay);
      };
      arm();
    }
  }
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      parent.removeEventListener("abort", follow);
    },
  };
}

async function dispatchSkill(
  parent: AbortSignal,
  config: Config,
  name: string,
  deps: Dependencies,
): Promise<Outcome> {
  const failed = (error: Error): Outcome => ({
    exit: 1,
    outcome: "provider-or-execution-failure",
    error: error.message,
  });
  const stdoutPath = join(config.outputDir, `${name}.stdout`);
  const stderrPath = join(config.outputDir, `${name}.stderr`);
  let stdout: number;
  try {
    stdout = createStream(stdoutPath);
  } catch (error) {
    return failed(toError(error));
  }
  let stderr: number;
  try {
    stderr = createStream(stderrPath);
  } catch (error) {
    return failed(joined([toError(error), closeStream(stdoutPath, stdout)])!);
  }
  const deadline = deadlineSignal(parent, config.cycleTimeout);
  let result: CycleOutcome;
  try {
    result = await deps.runCycle(
      deadline.signal,
      {
        repoRoot: config.repoRoot,
        skill: name,
        outputDir: join(config.outputDir, name),
        providers: [
          {
            name: "copilot",
            model: config.model,
            ...(config.graderProvider && {
              graderProvider: config.graderProvider,
            }),
            ...(config.graderEffort && { graderEffort: config.graderEffort }),
            ...(config.graderModel !== undefined &&
              config.graderModel !== "" &&
              config.graderModel !== config.model && {
                graderModel: config.graderModel,
              }),
          },
        ],
        timeout: config.providerTimeout,
        baseline: "",
        baselineSet: false,
        ref: "",
        outputDefaulted: false,
      },
      streamWriter(stdout),
      streamWriter(stderr),
    );
  } catch (error) {
    deadline.dispose();
    closeStream(stdoutPath, stdout);
    closeStream(stderrPath, stderr);
    throw error;
  }
  deadline.dispose();
  let exit = retainedCycleExit(result.status);
  const closeError = joined([
    closeStream(stdoutPath, stdout),
    closeStream(stderrPath, stderr),
  ]);
  if (closeError !== null) return failed(closeError);
  let outcome = result.classification.Status;
  if (deadline.signal.aborted && isDeadline(deadline.signal)) {
    exit = 124;
    outcome = "execution-timeout";
  } else if (deadline.signal.aborted) {
    exit = 1;
    outcome = "execution-canceled";
  } else if (result.status === "preflight-rejected")
    outcome = "preflight-blocked";
  else if (result.status !== "complete")
    outcome = "provider-or-execution-failure";
  return { exit, outcome, error: "" };
}

async function saveDispatch(
  root: string,
  record: DispatchRecord,
): Promise<void> {
  const results: Record<string, unknown> = {};
  for (const [name, outcome] of record.results) {
    const entries: [string, unknown][] = [
      ["exit", outcome.exit],
      ["outcome", outcome.outcome],
    ];
    if (outcome.error !== "") entries.push(["error", outcome.error]);
    results[name] = fields(entries);
  }
  const entries: [string, unknown][] = [
    ["selected", record.selection.selected],
    ["omitted", record.selection.omitted],
    ["commit", record.commit],
    ["harness_commit", record.harnessCommit],
    ["requested_revision", record.requestedRevision],
    ["run_id", record.runId],
    ["run_attempt", record.runAttempt],
    ["model", record.model],
    ...(record.graderProvider
      ? [["grader_provider", record.graderProvider] as [string, string]]
      : []),
    ...(record.graderEffort
      ? [["grader_effort", record.graderEffort] as [string, string]]
      : []),
    ...(record.graderModel !== undefined && record.graderModel !== ""
      ? ([["grader_model", record.graderModel]] as [string, unknown][])
      : []),
    ["copilot_version", record.copilotVersion],
    ["copilot_version_observed", record.copilotVersionObserved],
    ["provider_timeout", record.providerTimeout],
    ["cycle_timeout_seconds", record.cycleTimeoutSeconds],
    ["results", sortedMap(results)],
  ];
  if (record.error !== "") entries.push(["error", record.error]);
  const json = `${indentJson(marshal(fields(entries)))}\n`;
  // Publish run.json strictly before summary.md: if run.json fails, summary.md
  // must retain its prior state; if summary.md fails, the new run.json stays committed.
  await publishMetadata(root, "run.json", Buffer.from(json, "utf8"));
  await publishMetadata(
    root,
    "summary.md",
    Buffer.from(renderSummary(record), "utf8"),
  );
}

// Escape the five HTML syntax characters consistently in summary text.
function escapeHtml(text: string): string {
  return text.replace(
    /[&'<>"]/g,
    (c) =>
      ({ "&": "&amp;", "'": "&#39;", "<": "&lt;", ">": "&gt;", '"': "&#34;" })[
        c
      ]!,
  );
}

function renderSummary(record: DispatchRecord): string {
  const omitted = record.selection.omitted.join(", ") || "none";
  let summary =
    "# Manual skill evaluation\n\n" +
    `Evaluated commit: \`${record.commit}\`\n` +
    `Harness commit: \`${record.harnessCommit}\`\n` +
    `Model: \`${record.model}\`${record.graderProvider ? "; Grader: " + record.graderProvider + "/" + (record.graderModel ?? record.model) : record.graderModel ? `; Grader model: \`${record.graderModel}\`` : ""}${record.graderEffort ? "; Grader effort: " + record.graderEffort : ""}; Copilot CLI: \`${record.copilotVersion}\` (observed: \`${record.copilotVersionObserved}\`)\n` +
    `Per-scenario timeout: ${record.providerTimeout}; skill cap: ${dispatchSkillLimit}\n\n` +
    `Omitted by cap: ${omitted}\n\n| Skill | Outcome | Exit |\n| --- | --- | --- |\n`;
  for (const name of record.selection.selected) {
    const result = record.results.get(name);
    const outcome = result?.outcome ?? "not-started";
    const exit = result?.exit == null ? "" : String(result.exit);
    summary += `| ${name} | ${outcome} | ${exit} |\n`;
  }
  if (record.error !== "") summary += `\n${escapeHtml(record.error)}\n`;
  return `${summary}\nResults are evidence for review; no eval-status stamp was written.\n`;
}

// Dispatch evidence keeps its first exit values rather than the cycle verb's
// process policy.
function retainedCycleExit(status: CycleStatus): number {
  switch (status) {
    case "complete":
      return 0;
    case "argument-rejected":
      return 2;
    case "preflight-rejected":
      return 3;
    default:
      return 1;
  }
}
