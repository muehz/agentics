import type { ManagedResult, ManagedSpec } from "../process/types.ts";
import { close as closeFd, write as writeFd } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { nodeFsPath } from "../platform/fs-path.ts";
import { childEnvironment } from "../platform/child-environment.ts";
import { fromNodeError } from "../platform/fs-error.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { terminalLiteral } from "../encoding/text.ts";
import { lookPath, resolveExecutable } from "../process/resolve.ts";
import { startManaged } from "../process/index.ts";
import {
  asError,
  contextText,
  errorMessage,
  managedOutcomeFacts,
  waitFailureText,
} from "../process/outcome.ts";
import { buildArgv, claudeStdin, readerMcpConfig } from "./argv.ts";
import { hookEnvironment } from "./hook-environment.ts";
import { offlineHookExecutable, unqualifiedHooks } from "./hook-policy.ts";
import {
  GRADER_READER_PARAGRAPH,
  READER_PARAGRAPH,
  readerArtifactParagraph,
  readerWorkspaceParagraph,
} from "../reader/paragraph.ts";
import { stagePacket } from "./stage.ts";
import { promptInput } from "./stdin.ts";
import { redactFile, redactSecrets } from "./redaction.ts";
import { readRetainedStdout } from "./response.ts";
import { resolvedModel } from "./resolved-model.ts";
import {
  inventorySecrets,
  providerEnv,
  providerSecrets,
  type EnvSecret,
  type ParentEnv,
} from "./environment.ts";
import type { PromptInput } from "./stdin.ts";
import {
  ArtifactInventoryError,
  artifactInventoryFailureMessage,
  classifyFailure,
  type ProviderRequest,
  type ProviderResult,
} from "./types.ts";

function claudeInput(request: ProviderRequest, prompt: Uint8Array): Uint8Array {
  const text = claudeStdin(prompt);
  if (request.deliveryId === undefined) return text;
  const conversation = request.conversation;
  return Buffer.from(
    JSON.stringify({
      type: "user",
      uuid: request.deliveryId,
      session_id:
        conversation && conversation.kind !== "single"
          ? conversation.id
          : undefined,
      message: { role: "user", content: Buffer.from(text).toString("utf8") },
      parent_tool_use_id: null,
    }) + "\n",
  );
}

/** Provider transport always supplies a borrowed prompt descriptor. */
export type ProviderManagedSpec = Omit<ManagedSpec, "stdin" | "timeoutMs"> & {
  stdin: { readonly file: number };
  timeoutMs?: number;
};
export type ProviderManagedResult = ManagedResult & {
  readonly errorCauses?: readonly unknown[];
};

/** Per-call operation seam; not exported by a provider module facade. */
export interface ProviderOperations {
  /** A reader request also passes the staged packet root. */
  buildArgv(request: ProviderRequest, stagedRoot?: string): string[];
  lookup(request: ProviderRequest, env: ParentEnv, cwd: string): string;
  parentEnv(): ParentEnv;
  parentCwd(): string;
  readPrompt(path: string): Promise<Uint8Array>;
  readRetainedStdout?(path: string): Promise<Uint8Array>;
  preparePrompt(bytes: Uint8Array): Promise<PromptInput>;
  startManaged(spec: ProviderManagedSpec): {
    wait(): Promise<ProviderManagedResult>;
  };
  close(fd: number): Promise<void>;
  /** Writes a reader request's MCP config; a real descriptor write when absent. */
  writeReaderConfig?(
    fd: number,
    path: string,
    bytes: Uint8Array,
  ): Promise<void>;
  /** Writes `<dir>/.agents/mcp_config.json` for Antigravity (`agy`) reader runs. */
  writeWorkspaceMcpConfig?(dir: string, bytes: Uint8Array): Promise<void>;
  redactFile(
    path: string,
    secrets: readonly EnvSecret[],
  ): Promise<ProviderResult["redactions"]>;
  now(): number;
  scheduleDeadline(delayMs: number, expire: () => void): () => void;
  /** Platform for environment names and wait failures. Defaults to the host. */
  platform?: NodeJS.Platform;
}

function scheduleDeadline(delayMs: number, expire: () => void): () => void {
  const deadline = performance.now() + delayMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  const schedule = () => {
    if (cancelled) return;
    const remaining = deadline - performance.now();
    if (remaining <= 0) expire();
    // Node clamps oversized delays to one millisecond; retain one monotonic deadline.
    else
      timer = setTimeout(schedule, Math.min(Math.ceil(remaining), 0x7fffffff));
  };
  schedule();
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}

/** Writes every byte at the descriptor's offset, naming `path` on failure. */
function writeReaderConfig(
  fd: number,
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const next = (offset: number) => {
      if (offset >= bytes.byteLength) return resolve();
      writeFd(
        fd,
        bytes,
        offset,
        bytes.byteLength - offset,
        null,
        (error, n) => {
          if (error) reject(fromNodeError("write", path, error));
          else if (n === 0) reject(new Error(`write ${path}: short write`));
          else next(offset + n);
        },
      );
    };
    next(0);
  });
}

async function writeWorkspaceMcpConfig(
  dir: string,
  bytes: Uint8Array,
): Promise<void> {
  const agentsDir = join(dir, ".agents");
  await mkdir(nodeFsPath(agentsDir), { recursive: true, mode: 0o700 });
  await writeFile(nodeFsPath(join(agentsDir, "mcp_config.json")), bytes, {
    mode: 0o600,
  });
}

export function defaultOperations(
  request: ProviderRequest,
): ProviderOperations {
  // Reader descriptors are closed under their own paths, so a failure names its file.
  const readerPaths = new Map<number, string>();
  if (request.reader) {
    readerPaths.set(request.reader.log.fd, request.reader.log.path);
    readerPaths.set(request.reader.mcpConfig.fd, request.reader.mcpConfig.path);
  }
  return {
    buildArgv: (selected, stagedRoot) =>
      buildArgv(selected, process.platform, stagedRoot),
    lookup(selected, env, cwd) {
      const context = { env, cwd, platform: process.platform };
      if (selected.executable === undefined)
        return lookPath(selected.lane, context);
      // The managed POSIX layer resolves a bare command against the ambient environment,
      // which would ignore the parent environment this request supplied.
      return process.platform !== "win32" && !selected.executable.includes("/")
        ? lookPath(selected.executable, context)
        : resolveExecutable(selected.executable, "", context);
    },
    parentEnv: () => process.env,
    parentCwd: () => process.cwd(),
    async readPrompt(path) {
      try {
        return await readFile(nodeFsPath(path));
      } catch (cause) {
        const error = cause as NodeJS.ErrnoException;
        throw fromNodeError(
          error.syscall === "read" ? "read" : "open",
          path,
          error,
        );
      }
    },
    preparePrompt: promptInput,
    startManaged,
    close(fd) {
      const path =
        readerPaths.get(fd) ??
        (fd === request.stdout.fd ? request.stdout.path : request.stderr.path);
      return new Promise<void>((resolve, reject) =>
        closeFd(fd, (error) => {
          if (error) reject(fromNodeError("close", path, error));
          else resolve();
        }),
      );
    },
    redactFile,
    readRetainedStdout,
    now: () => performance.now(),
    scheduleDeadline,
  };
}

// An aggregate's own message is a summary; its constituents carry the diagnosis.
function renderCause(value: unknown, visiting: Set<AggregateError>): string {
  const message = errorMessage(value);
  try {
    if (!(value instanceof AggregateError) || visiting.has(value))
      return message;
    visiting.add(value);
    const parts = Array.from(value.errors, (cause) =>
      renderCause(cause, visiting),
    );
    visiting.delete(value);
    return parts.length ? `${message}: ${parts.join("; ")}` : message;
  } catch {
    return message;
  }
}

function recordedError(cause: unknown): Error {
  try {
    if (cause instanceof AggregateError)
      return new Error(renderCause(cause, new Set()), { cause });
  } catch {
    // An unreadable aggregate keeps the plain conversion and its identity.
  }
  return asError(cause);
}

function joinErrors(errors: readonly Error[]): Error {
  return errors.length === 1
    ? errors[0]!
    : new AggregateError(errors, errors.map(errorMessage).join("\n"));
}

function containInventoryError(
  error: Error,
  forwardedEnv: ParentEnv,
  finalParent: ParentEnv,
): Error {
  try {
    if (!(error instanceof ArtifactInventoryError)) return error;
  } catch {
    // Keep an ordinary error intact if its prototype cannot be inspected.
    return error;
  }
  try {
    const secrets = inventorySecrets(forwardedEnv, finalParent);
    if (secrets !== undefined) {
      const render = (text: string) =>
        terminalLiteral(
          decodeByteString(redactSecrets(encodeByteString(text), secrets).data),
        );
      const path = render(error.path);
      const detail = error.inspectionDetail;
      const message =
        detail === undefined
          ? `${artifactInventoryFailureMessage}: ${path}`
          : `${artifactInventoryFailureMessage}: ${path}: ${render(detail)}`;
      // A replacement marker or an escape can itself contain a credential.
      const rendered = Buffer.from(encodeByteString(message));
      if (
        !secrets.some(({ value }) => rendered.includes(encodeByteString(value)))
      )
        return new Error(message);
    }
  } catch {
    // Unrenderable paths and inspection details use the same generic failure.
  }
  return new Error(artifactInventoryFailureMessage);
}

/** Only an actual terminal observation can create this error. */
class ProviderTerminalError extends Error {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;

  constructor(result: ProviderManagedResult, platform: NodeJS.Platform) {
    super(waitFailureText(result, platform));
    this.name = "ProviderTerminalError";
    this.exitCode = result.exitCode;
    this.signal = result.signal;
  }
}

/** True only for a standalone managed exit, without shutdown or cleanup errors. */
export function isProviderExit(error: unknown, code: number): boolean {
  return (
    error instanceof Error &&
    error.cause instanceof ProviderTerminalError &&
    error.cause.signal === null &&
    error.cause.exitCode === code
  );
}

/** Runs one provider turn and finalizes caller streams on every outcome. */
export async function runProvider(
  request: ProviderRequest,
  operations?: ProviderOperations,
): Promise<ProviderResult> {
  const result: ProviderResult = {
    stdoutPath: request.stdout.path,
    stderrPath: request.stderr.path,
    exitCode: null,
    cancelled: false,
    durationMs: 0,
    redactions: [],
    errors: [],
  };
  const ops = operations ?? defaultOperations(request);
  const platform = ops.platform ?? process.platform;
  const errors = result.errors;
  let capturedModel: string | undefined;
  let releaseInput: (() => Promise<void>) | undefined;
  let releaseStage: (() => Promise<void>) | undefined;
  let cancelDeadline = () => {};
  let detachParent = () => {};
  const parentSignal = request.signal;
  const timeoutMs = request.timeoutMs;
  let signal = parentSignal;
  let ownExpired = false;
  let ownDeadline = Infinity;
  let expireScope = () => {};
  // A deadline error has no cause to append.
  const deadlineReason = new Error("context deadline exceeded");
  const checkElapsed = () => {
    // Synchronous lookup and microtask-only finalization can prevent timer delivery.
    if (!ownExpired && ownDeadline !== Infinity && ops.now() >= ownDeadline)
      expireScope();
  };
  let launchSecrets: EnvSecret[] = [];
  let forwardedEnv: ParentEnv = {};
  let finalParent: ParentEnv = {};
  const sampleParent = (): ParentEnv => ({
    ...(request.env ?? ops.parentEnv()),
  });
  const attempt = async (action: () => void | Promise<void>) => {
    try {
      await action();
    } catch (error) {
      errors.push(asError(error));
    }
  };
  const reader = request.reader;
  // Reader handles still owned by this run; each is closed once.
  const readerOpen = reader ? [reader.mcpConfig.fd, reader.log.fd] : [];
  const closeReader = async () => {
    const failures: Error[] = [];
    for (const fd of readerOpen.splice(0)) {
      try {
        await ops.close(fd);
      } catch (error) {
        failures.push(asError(error));
      }
    }
    if (failures.length) throw joinErrors(failures);
  };

  try {
    if (!Number.isFinite(timeoutMs))
      throw new Error("provider timeout must be finite");
    if (timeoutMs > 0) {
      ownDeadline = ops.now() + timeoutMs;
      const scope = new AbortController();
      signal = scope.signal;
      const parentAbort = () => scope.abort(parentSignal?.reason);
      if (parentSignal?.aborted) parentAbort();
      else if (parentSignal) {
        parentSignal.addEventListener("abort", parentAbort, { once: true });
        detachParent = () =>
          parentSignal.removeEventListener("abort", parentAbort);
      }
      expireScope = () => {
        ownExpired = true;
        scope.abort(deadlineReason);
      };
      cancelDeadline = ops.scheduleDeadline(timeoutMs, expireScope);
    }

    // The offline identity has no executable path in production.
    const hooks = request.workspaceHooks;
    if (
      hooks !== undefined &&
      (!operations || request.executable !== offlineHookExecutable)
    )
      throw new Error(unqualifiedHooks);
    // A reader request's argv names the staged root, so it is built after staging.
    let args = reader ? [] : ops.buildArgv(request);
    const command = ops.lookup(request, sampleParent(), ops.parentCwd());
    if (hooks !== undefined && command !== process.execPath)
      throw new Error(unqualifiedHooks);
    checkElapsed();
    let staged: Awaited<ReturnType<NonNullable<ProviderRequest["stage"]>>>;
    try {
      staged = await (request.stage ?? stagePacket)(request.packetDir);
    } catch (error) {
      throw new Error(`stage provider packet: ${errorMessage(error)}`, {
        cause: error,
      });
    }
    releaseStage = () => staged.release();
    checkElapsed();

    const workingDir = request.workingDirectory ?? staged.dir;
    const readerConfigBytes = reader
      ? Buffer.from(readerMcpConfig(request, staged.dir))
      : undefined;
    // Stage Antigravity's workspace MCP config before preExecution so
    // artifactPacketSnapshot hashes it and verifyArtifactPacket guards it.
    if (request.lane === "agy" && readerConfigBytes !== undefined) {
      await (ops.writeWorkspaceMcpConfig ?? writeWorkspaceMcpConfig).call(
        ops,
        workingDir,
        readerConfigBytes,
      );
      checkElapsed();
    }

    await request.preExecution?.(staged.dir);
    checkElapsed();

    if (reader && readerConfigBytes !== undefined) {
      await (ops.writeReaderConfig ?? writeReaderConfig).call(
        ops,
        reader.mcpConfig.fd,
        reader.mcpConfig.path,
        readerConfigBytes,
      );
      // The reader opens its log by path, so neither handle outlives this point.
      await closeReader();
      checkElapsed();
    }

    let input: PromptInput;
    try {
      const prompt = await ops.readPrompt(request.promptFile);
      const readerParagraph =
        reader?.role === "grader" ? GRADER_READER_PARAGRAPH : READER_PARAGRAPH;
      const assembled =
        reader && reader.role !== "session"
          ? Buffer.concat([
              prompt,
              Buffer.from(readerParagraph),
              Buffer.from(readerArtifactParagraph(request.artifactWrites)),
              Buffer.from(
                readerWorkspaceParagraph(request.workspaceExecution === true),
              ),
            ])
          : prompt;
      const framed =
        request.lane === "agy"
          ? Buffer.from(
              `${JSON.stringify({
                event: "user",
                message: { content: decodeByteString(assembled) },
              })}\n`,
              "utf8",
            )
          : request.lane === "claude"
            ? claudeInput(request, assembled)
            : assembled;
      input = await ops.preparePrompt(framed);
    } catch (error) {
      throw new Error(`prepare provider prompt: ${errorMessage(error)}`, {
        cause: error,
      });
    }
    releaseInput = () => input.release();
    checkElapsed();

    // On Windows, `process/resolve.ts` refuses batch metacharacters in these
    // arguments when the resolved executable is a `.cmd` or `.bat` shim.
    if (reader) args = ops.buildArgv(request, staged.dir);

    const launchParent = sampleParent();
    launchSecrets = providerSecrets(
      request.lane,
      launchParent,
      platform,
    ).secrets;
    const allowed: Record<string, string> = {};
    for (const entry of providerEnv(request.lane, launchParent, platform)) {
      const separator = entry.indexOf("=");
      allowed[entry.slice(0, separator)] = entry.slice(separator + 1);
    }
    allowed.PWD = workingDir;
    const env = childEnvironment(
      hooks === undefined
        ? { ...allowed, ...request.extraEnv }
        : hookEnvironment(hooks, args, allowed, request.extraEnv, platform),
      platform,
    ) as Record<string, string>;
    // Retain both spellings when the Windows launcher folds case variants.
    forwardedEnv = env;
    // Windows also waits for launcher exit and status file removal in this budget,
    // so a shorter request, including the CLI's one second, uses the minimum.
    const requestedMs = request.cleanupTimeoutMs ?? 1000;
    if (!Number.isFinite(requestedMs) || requestedMs <= 0)
      throw new Error("cleanup timeout must be positive and finite");
    const cleanupTimeoutMs = Math.max(
      requestedMs,
      process.platform === "win32" ? 5000 : 0,
    );
    const spec: ProviderManagedSpec = {
      command,
      args,
      cwd: workingDir,
      env,
      stdin: { file: input.fd },
      stdout: { file: request.stdout.fd },
      stderr: { file: request.stderr.fd },
      signal,
      cleanupTimeoutMs,
    };
    let observed: ProviderManagedResult;
    checkElapsed();
    const started = ops.now();
    try {
      observed = await ops.startManaged(spec).wait();
    } finally {
      result.durationMs = Math.floor(ops.now() - started);
    }
    result.exitCode = observed.exitCode;
    checkElapsed();
    const runErrors: Error[] = [];
    const ended = signal?.aborted ?? false;
    const reason: unknown = ended ? signal?.reason : undefined;
    const facts = managedOutcomeFacts(observed, ended ? { reason } : undefined);
    const { flags, terminal } = facts;
    // A supplied empty cause list is authoritative; rendered strings are legacy only.
    const recordedErrors =
      facts.residualCauses !== undefined
        ? facts.residualCauses.map(recordedError)
        : facts.residualErrors.map((message) => new Error(message));
    // Report why the runner ended the command before reporting the leader's exit.
    if (
      ended &&
      (terminal ||
        facts.cancellationIndex >= 0 ||
        recordedErrors.length ||
        flags.length ||
        observed.exitCode === null)
    ) {
      runErrors.push(
        reason === deadlineReason
          ? deadlineReason
          : new Error(contextText(reason), { cause: reason }),
      );
    }
    if (terminal) runErrors.push(new ProviderTerminalError(observed, platform));
    runErrors.push(...recordedErrors);
    // The context line already says why an ended scope was cancelled.
    const unexplained = flags.filter((name) => !ended || name !== "cancelled");
    if (
      recordedErrors.length === 0 &&
      (unexplained.length ||
        (!ended && !terminal && observed.exitCode === null))
    )
      runErrors.push(
        new Error(
          unexplained.length
            ? `managed execution failed: ${unexplained.join(", ")}`
            : "managed execution has no terminal observation",
        ),
      );
    if (runErrors.length) {
      if (terminal && !signal?.aborted) {
        const joined = joinErrors(runErrors);
        errors.push(
          new Error(
            `exit code ${observed.signal !== null ? -1 : observed.exitCode} (stderr: ${request.stderr.path}): ${errorMessage(joined)}`,
            { cause: joined },
          ),
        );
      } else errors.push(...runErrors);
    } else {
      await request.postExecution?.(staged.dir);
      await request.verify?.(staged.dir);
    }
  } catch (error) {
    errors.push(asError(error));
  } finally {
    await attempt(closeReader);
    if (releaseInput) await attempt(releaseInput);
    await attempt(() => ops.close(request.stdout.fd));
    await attempt(() => ops.close(request.stderr.fd));
    if (releaseStage) await attempt(releaseStage);
    // Successful final sampling stays authoritative; a failed sample cannot disable known redactions.
    let secrets: EnvSecret[] = launchSecrets;
    await attempt(() => {
      if (["claude", "codex", "copilot", "agy"].includes(request.lane)) {
        finalParent = sampleParent();
        secrets = providerSecrets(request.lane, finalParent, platform).secrets;
      }
    });
    await attempt(async () => {
      result.redactions = await ops.redactFile(request.stdout.path, secrets);
    });
    await attempt(async () => {
      await ops.redactFile(request.stderr.path, secrets);
    });
    const readRetained = ops.readRetainedStdout;
    if (errors.length === 0 && readRetained) {
      await attempt(async () => {
        const raw = await readRetained.call(ops, request.stdout.path);
        capturedModel = resolvedModel(request.lane, raw);
      });
    }
    await attempt(checkElapsed);
    await attempt(cancelDeadline);
    await attempt(detachParent);
  }

  // Classify the context state only when a final error exists.
  if (errors.length) {
    for (const [index, error] of errors.entries())
      errors[index] = containInventoryError(error, forwardedEnv, finalParent);
    const classification = classifyFailure({
      timedOut: ownExpired,
      cancelled: parentSignal?.aborted ?? false,
      launchError: errors[0],
    });
    result.failure = classification.failure;
    result.cancelled = classification.cancelled;
    // The expiry is reported as one error rendered here, so a cause whose
    // message cannot be read never reaches the caller's rendering. The
    // caller that owns the budget adds the `timed out after` label.
    if (classification.failure === "timeout") {
      const joined = joinErrors(errors);
      result.errors = [new Error(errorMessage(joined), { cause: joined })];
    }
  } else if (capturedModel !== undefined) result.resolvedModel = capturedModel;
  return result;
}
