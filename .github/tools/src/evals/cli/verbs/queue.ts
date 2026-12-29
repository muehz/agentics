import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { sep } from "node:path";
import { defaultScenarios, type Provider } from "../../cycle/config.ts";
import { FlagSet } from "../../flags/flagset.ts";
import { parseVerbFlags } from "../../flags/usage.ts";
import { message } from "../../platform/error-message.ts";
import { fromNodeError } from "../../platform/fs-error.ts";
import { nodeFsPath } from "../../platform/fs-path.ts";
import { encodeByteString } from "../../encoding/byte-string.ts";
import {
  quoteDiagnostic,
  terminalLiteral,
  trimSpace,
} from "../../encoding/text.ts";
import { formatDuration } from "../../encoding/time.ts";
import { createWindowsFullPathResolver } from "../../platform/windows-full-path.ts";
import { resolveProviderExecutable } from "../../provider/executable.ts";
import {
  classFromKind,
  executionOutcome,
  queueEntryEnd,
  queueEntryStart,
  retry,
  type ProgressEvent,
  type ProgressLane,
} from "../../progress/events.ts";
import { addProgressFlag } from "../../progress/flag.ts";
import { startProgressSession } from "../../progress/session.ts";
import { openProgress as openSink } from "../../progress/sink.ts";
import { readOutput, runProvider } from "../../provider/index.ts";
import { tempDirectory } from "../../provider/temp-directory.ts";
import type { Lane } from "../../provider/types.ts";
import { parseFile } from "../../queue/file.ts";
import { probePrompt, probeTail } from "../../queue/probe.ts";
import { retryableKind } from "../../queue/retry.ts";
import { run as runQueueEntries } from "../../queue/run.ts";
import {
  Status,
  type Dependencies,
  type Entry,
  type Event,
  type Options,
  type ProbeFunction,
  type ProbeResult,
  type Result,
} from "../../queue/types.ts";
import { clean, isAbsolute, resolveRepoPaths } from "../../repo/paths.ts";
import { marker, repoRoot } from "../../repo/root.ts";
import { parseCycleFlags } from "../cycle-flags.ts";
import {
  cycleDependencies,
  cycleDirectories,
  runPresentedCycle,
} from "../cycle-run.ts";
import type { Io, Writer } from "../io.ts";
import {
  preparePrivateInvocation,
  type PrivateInvocation,
} from "../../run/private-invocation.ts";
import { request, type Transport } from "../../run/run.ts";
import { retainedRunReader } from "../retained-reader.ts";

// The process cleanup budget of each provider, one second in nanoseconds.
const cleanupTimeout = 1_000_000_000n;
let windowsFullPath: ((name: string, cwd?: string) => string) | undefined;

// Windows resolves through `GetFullPathName`, which honors the working
// directory of each drive.
function absolute(name: string, cwd: string): string {
  if (process.platform === "win32") {
    windowsFullPath ??= createWindowsFullPathResolver();
    return windowsFullPath(name, cwd);
  }
  return clean(isAbsolute(name) ? name : `${cwd}/${name}`);
}

/** The validated queue arguments and the entries parsed from the queue file. */
export interface QueueArgs {
  file: string;
  out: string;
  repo: string;
  jobs: number;
  retries: number;
  probe: boolean;
  /** The progress target; empty means no stream. */
  progress: string;
  entries: Entry[];
}

/**
 * What argument parsing produced. A help request and a flag parse error have
 * already been printed, so the caller only chooses the exit value.
 */
export type QueueParse =
  | { kind: "args"; args: QueueArgs }
  | { kind: "help" }
  | { kind: "flag-error" }
  | { kind: "error"; error: Error };

/** The collaborators a test replaces; production callers pass none. */
export interface QueueVerbDependencies {
  /** Runs the parsed entries under the queue root. */
  run: (
    signal: AbortSignal,
    entries: readonly Entry[],
    options: Options,
    deps: Dependencies,
  ) => Promise<Result>;
  /** Asks one provider and model the login probe. */
  probe: ProbeFunction;
  /**
   * Replaces how each cycle is built and presented. Production leaves it
   * unset; a test uses it to see every per-cycle dependency construction.
   */
  cycle?: {
    dependencies: typeof cycleDependencies;
    present: typeof runPresentedCycle;
  };
  /** Replaces the progress sink opener. Production leaves it unset. */
  openProgress?: typeof openSink;
}

/** What one provider probe needs from its caller. */
export interface ProbeDependencies {
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** Process cleanup budget of the provider in nanoseconds. */
  cleanupTimeout: bigint;
  /** Replaces the provider launcher in tests. */
  transport?: Transport;
  /** Replaces the lookup of the temporary directory in tests. */
  tempRoot?: () => Promise<string>;
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

// Preserve a single error and join multiple messages one per line.
function joinErrors(errors: readonly Error[]): Error {
  if (errors.length === 1) return errors[0]!;
  return new AggregateError(errors, errors.map((e) => e.message).join("\n"));
}

// What the transport's own error becomes. A deadline of the probe alone is a
// timeout, and a provider's exit status replaces the wait lines; an ended run
// reports the underlying error untouched.
function probeFailure(
  signal: AbortSignal,
  timeout: bigint,
  stderrPath: string,
  failure: string | undefined,
  errors: readonly Error[],
): Error {
  const joined = joinErrors(errors);
  if (signal.aborted) return joined;
  if (failure === "timeout")
    return new Error(
      `timed out after ${formatDuration(timeout)}: ${joined.message}`,
    );
  for (const error of errors) {
    const found = /^exit code (-?\d+) \(stderr: /.exec(error.message);
    if (
      found &&
      error.message.startsWith(
        `exit code ${found[1]} (stderr: ${stderrPath}): `,
      )
    )
      return new Error(`exit code ${found[1]}`);
  }
  return joined;
}

/**
 * Asks one provider and model to reply ok, through the launcher a routing
 * attempt uses. The provider runs in an empty directory under a private
 * temporary one that always goes away, and the last lines of its streams come
 * back with the answer or the error. A failure before the provider starts has
 * no tail.
 */
export async function probeQueueProvider(
  signal: AbortSignal,
  target: Provider,
  timeout: bigint,
  deps: ProbeDependencies,
): Promise<ProbeResult> {
  let executable: string;
  try {
    executable = resolveProviderExecutable(target.name, {
      env: deps.env,
      platform: process.platform,
      cwd: deps.cwd,
    });
  } catch (cause) {
    return {
      answer: "",
      tail: "",
      error: new Error(`find ${target.name} executable: ${message(cause)}`),
    };
  }
  // Every failure here is returned, because the probe never rejects.
  let prefix = "";
  let dir: string;
  try {
    const parent = await (deps.tempRoot ?? tempDirectory)();
    prefix =
      parent + (/[\\/]$/.test(parent) ? "" : sep) + "agentics-evals-probe-";
    dir = await mkdtemp(prefix);
  } catch (cause) {
    return {
      answer: "",
      tail: "",
      error:
        prefix === ""
          ? asError(cause)
          : fromNodeError("mkdir", prefix, cause as NodeJS.ErrnoException),
    };
  }
  try {
    return await probeIn(dir, signal, target, timeout, executable, deps);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function probeIn(
  dir: string,
  signal: AbortSignal,
  target: Provider,
  timeout: bigint,
  executable: string,
  deps: ProbeDependencies,
): Promise<ProbeResult> {
  // The prompt sits beside the streams, never in the packet directory the
  // provider is staged from, which stays empty.
  let invocation: PrivateInvocation;
  try {
    invocation = preparePrivateInvocation({
      dir,
      stdoutName: "stdout",
      stderrName: "stderr",
      promptName: "prompt.txt",
      prompt: probePrompt,
    });
  } catch (cause) {
    return { answer: "", tail: "", error: asError(cause) };
  }
  const { work, promptFile, stdout, stderr } = invocation;
  const stdoutPath = stdout.path;
  const stderrPath = stderr.path;

  // The provider run owns both streams from here and closes them.
  const selection = request({
    name: target.name,
    model: target.model,
    ...(target.effort !== undefined && { effort: target.effort }),
    executable,
    cleanupTimeout: deps.cleanupTimeout,
    env: deps.env,
  });
  const errors: Error[] = [];
  let failure: string | undefined;
  try {
    const ran = await (deps.transport ?? runProvider)({
      ...selection,
      lane: target.name as Lane,
      model: target.model,
      packetDir: work,
      promptFile,
      timeoutMs: Number(timeout) / 1e6,
      signal,
      stdout,
      stderr,
    });
    errors.push(...ran.errors);
    failure = ran.failure;
  } catch (cause) {
    errors.push(asError(cause));
  }
  // The streams are read before the directory goes away.
  const tail = await probeTail(terminalLiteral, stdoutPath, stderrPath);
  if (errors.length > 0)
    return {
      answer: "",
      tail,
      error: probeFailure(signal, timeout, stderrPath, failure, errors),
    };
  try {
    const { final } = await readOutput({
      lane: target.name,
      stdoutPath,
      claudeSingleDocument: true,
    });
    return { answer: trimSpace(final.toString("utf8")), tail, error: null };
  } catch (cause) {
    return { answer: "", tail, error: asError(cause) };
  }
}

/**
 * Runs the entries of a queue file under one output root, with bounded
 * parallelism and whole-attempt retries. Exits 0 when every entry completed,
 * 2 for a refused argument or queue file, 3 for a refused root or probe, and
 * 1 otherwise.
 */
export async function run(argv: string[], io: Io): Promise<number> {
  return runQueue(argv, io, {
    run: runQueueEntries,
    probe: (signal, target, timeout) =>
      probeQueueProvider(signal, target, timeout, {
        env: io.env,
        cwd: io.cwd,
        cleanupTimeout,
      }),
  });
}

/** Parses queue flags, resolves paths, and loads the typed queue entries. */
export function parseQueueArgs(argv: string[], io: Io): QueueParse {
  const flags = new FlagSet("evals queue");
  const file = flags.string(
    "file",
    "",
    "queue file: one line of cycle flags per cycle",
  );
  const jobs = flags.int("jobs", 0, "cycles to run at once (at least 1)");
  const out = flags.string(
    "out",
    "",
    "queue root for entry attempts, queue.lock, and queue.jsonl",
  );
  const retries = flags.int(
    "retries",
    1,
    "new whole attempts after a process, timeout, or transport failure",
  );
  const probe = flags.bool(
    "probe",
    false,
    "ask each provider and model to reply ok before the first cycle",
  );
  const repo = flags.string(
    "repo",
    "",
    "repository root (default: the enclosing agentics checkout)",
  );
  const progress = addProgressFlag(flags);
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status === "help") return { kind: "help" };
  if (parsed.status === "error") return { kind: "flag-error" };
  const refuse = (text: string): QueueParse => ({
    kind: "error",
    error: new Error(text),
  });
  if (flags.args().length !== 0)
    return refuse("unexpected positional arguments");
  if (file.value === "" || out.value === "")
    return refuse("--file and --out are required");
  if (jobs.value < 1n) return refuse("--jobs must be at least 1");
  if (retries.value < 0n) return refuse("--retries must be 0 or more");
  let root = repo.value;
  if (root === "") {
    root = repoRoot(io.cwd);
    if (root === "")
      return refuse(
        `no agentics checkout found above the working directory (missing ${marker}); pass --repo`,
      );
  }
  try {
    root = absolute(root, io.cwd);
    resolveRepoPaths(
      root,
      [
        { name: "file", value: file },
        { name: "out", value: out },
      ],
      io.cwd,
    );
  } catch (cause) {
    return refuse(message(cause));
  }
  let data: Buffer;
  try {
    data = readFileSync(nodeFsPath(file.value));
  } catch (cause) {
    const error = cause as NodeJS.ErrnoException;
    return refuse(
      `read --file: ${fromNodeError(error.syscall === "read" ? "read" : "open", file.value, error).message}`,
    );
  }
  let entries: Entry[];
  try {
    entries = parseFile(data, root, out.value, (name, args) =>
      parseCycleFlags(name, args, io.env, io.cwd),
    );
  } catch (cause) {
    return { kind: "error", error: cause as Error };
  }
  return {
    kind: "args",
    args: {
      file: file.value,
      out: out.value,
      repo: root,
      jobs: Number(jobs.value),
      retries: Number(retries.value),
      probe: probe.value,
      progress: progress(),
      entries,
    },
  };
}

/** Maps a queue operation status to the process exit value. */
export function queueExitCode(status: Status): number {
  switch (status) {
    case Status.Complete:
      return 0;
    case Status.InvalidEntries:
      return 2;
    case Status.RootRejected:
    case Status.ProbeRejected:
      return 3;
    default:
      return 1;
  }
}

/** Writes one queue event the way the command presents it. */
export function presentQueueEvent(
  stdout: Writer,
  stderr: Writer,
  event: Event,
): void {
  const out = (text: string) => void stdout.write(encodeByteString(text));
  const err = (text: string) => void stderr.write(encodeByteString(text));
  switch (event.event) {
    case "start":
      out(`start ${event.entry} attempt ${event.attempt}\n`);
      break;
    case "skip":
      out(`skip ${event.entry}: complete at attempt ${event.attempt}\n`);
      break;
    case "end":
      out(
        `end ${event.entry} attempt ${event.attempt}: ${event.classification ?? "none"}${event.retry ? " retry" : ""}\n`,
      );
      break;
    case "probe": {
      const effortSuffix =
        event.effort !== undefined ? ` (effort: ${event.effort})` : "";
      out(
        `probe ${event.provider}/${terminalLiteral(event.model)}${effortSuffix}: ${event.ok ? "ok" : "failed"}\n`,
      );
      break;
    }
    case "summary":
      out(
        `queue: ${event.complete} complete, ${event.incomplete} incomplete, ${event.skipped} skipped\n`,
      );
      break;
    case "diagnostic":
      err(`evals queue: ${message(event.error)}\n`);
      break;
    case "panic":
      err(
        `evals queue: ${event.entry} attempt-${event.attempt}: failed: unknown: ${terminalLiteral(event.message)}\n`,
      );
      break;
    case "probe-failure": {
      const reason =
        event.error === null
          ? `answered ${quoteDiagnostic(event.answer)}`
          : message(event.error);
      const effortSuffix =
        event.target.effort !== undefined
          ? ` (effort: ${event.target.effort})`
          : "";
      err(
        `evals queue: probe failed: ${event.target.name}/${terminalLiteral(event.target.model)}${effortSuffix}: ${reason}; last output:\n${event.tail}\n`,
      );
      break;
    }
  }
}

/**
 * Translates one queue event into the progress events it implies. A start
 * opens an entry attempt; an end closes it and, when the log records a retry,
 * names the first failure class a new attempt can clear. Every other event has
 * no stream form.
 */
export function queueProgressEvents(event: Event): ProgressEvent[] {
  if (event.event === "start")
    return [queueEntryStart({ entry: event.entry, attempt: event.attempt })];
  if (event.event !== "end") return [];
  const kinds = event.failures.map((f) => f.kind);
  const events: ProgressEvent[] = [
    queueEntryEnd({
      entry: event.entry,
      attempt: event.attempt,
      outcome: executionOutcome(kinds, "", event.exit),
      ...(kinds[0] !== undefined && { failureKind: kinds[0] }),
    }),
  ];
  if (event.retry) {
    const decisive = kinds.find((kind) =>
      retryableKind(kind as Parameters<typeof retryableKind>[0]),
    );
    events.push(
      retry({
        entry: event.entry,
        attempt: event.attempt,
        reason: classFromKind(decisive ?? kinds[0] ?? ""),
      }),
    );
  }
  return events;
}

// The configurations the entries run, in order of first appearance.
function progressConfigurations(entries: readonly Entry[]): string[] {
  const found = ["with_skill"];
  for (const { config } of entries) {
    if (!config.baselineSet || trimSpace(config.baseline) === "") continue;
    const control = config.baseline === "none" ? "without_skill" : "old_skill";
    if (!found.includes(control)) found.push(control);
  }
  return found;
}

// The distinct provider and model pairs, in order of first appearance.
function progressLanes(
  entries: readonly Entry[],
): { lane: ProgressLane; model: string }[] {
  const lanes: { lane: ProgressLane; model: string }[] = [];
  for (const { config } of entries)
    for (const { name, model } of config.providers)
      if (!lanes.some((l) => l.lane === name && l.model === model))
        lanes.push({ lane: name as ProgressLane, model });
  return lanes;
}

// Attempt stream writes are best-effort. A failed write does not trigger
// attempt recovery.
function bestEffort(writer: Writer): Writer {
  return {
    write(chunk) {
      try {
        return writer.write(chunk);
      } catch {
        return undefined;
      }
    },
  };
}

/** `run` with its collaborators supplied by the caller. */
export async function runQueue(
  argv: string[],
  io: Io,
  deps: QueueVerbDependencies,
): Promise<number> {
  const parsed = parseQueueArgs(argv, io);
  if (parsed.kind === "help") return 0;
  if (parsed.kind === "flag-error") return 2;
  if (parsed.kind === "error") {
    io.stderr.write(
      encodeByteString(`evals queue: ${message(parsed.error)}\n`),
    );
    return 2;
  }
  const { args } = parsed;
  // The root holds the lock, the log, and every entry's attempts, and the
  // queue creates and reads it only after this point, so a target that
  // shares its path, or that of a directory an entry's cycle digests, is
  // never opened.
  const session = startProgressSession({
    target: args.progress,
    context: { verb: "queue", cwd: io.cwd, stderr: io.stderr },
    directories: [
      args.out,
      ...args.entries.flatMap(({ config }) => cycleDirectories(config)),
    ],
    start: {
      scenarios: [...defaultScenarios],
      configurations: progressConfigurations(args.entries),
      lanes: progressLanes(args.entries),
    },
    open: deps.openProgress ?? openSink,
  });
  // Each entry's latest attempt decides the run's outcome.
  const latest = new Map<string, string[]>();
  let exit = 1;
  let rejected = true;
  try {
    const result = await deps.run(
      io.signal,
      args.entries,
      {
        root: args.out,
        jobs: args.jobs,
        retries: args.retries,
        probe: args.probe,
      },
      {
        reader: retainedRunReader,
        // The command's own output comes first and the stream is guarded, so
        // a failure in the stream can never become a queue panic.
        observe: session.streaming
          ? (event) => {
              presentQueueEvent(io.stdout, io.stderr, event);
              try {
                for (const progress of queueProgressEvents(event))
                  session.emit(progress);
                if (event.event === "end")
                  latest.set(
                    event.entry,
                    event.failures.map((f) => f.kind),
                  );
              } catch {
                // The stream only observes the run.
              }
            }
          : (event) => presentQueueEvent(io.stdout, io.stderr, event),
        probe: deps.probe,
        // Each cycle gets its own dependencies: they hold the last preflight plan.
        run: (signal, config, out, err) =>
          (deps.cycle?.present ?? runPresentedCycle)(
            signal,
            config,
            bestEffort(out),
            bestEffort(err),
            (deps.cycle?.dependencies ?? cycleDependencies)({
              cleanupTimeout,
              env: io.env,
              ...(session.streaming && { progress: session.emit }),
            }),
            io.env,
          ),
      },
    );
    if (result.error !== null)
      io.stderr.write(
        encodeByteString(`evals queue: ${message(result.error)}\n`),
      );
    exit = queueExitCode(result.status);
    rejected = false;
    return exit;
  } finally {
    const final = args.entries.flatMap((entry) => latest.get(entry.id) ?? []);
    session.end({
      outcome: rejected ? "process" : executionOutcome(final, "", exit),
      ...(!rejected && final[0] !== undefined && { failureKind: final[0] }),
      exit,
    });
  }
}
