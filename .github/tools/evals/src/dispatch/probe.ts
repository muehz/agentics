import { message } from "../platform/error-message.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { fields, quoteDiagnostic, trimSpace } from "../encoding/text.ts";
import {
  lookPath,
  runManaged,
  type ManagedResult,
  type ManagedSpec,
} from "../process/index.ts";
import {
  contextText,
  managedOutcomeFacts,
  waitFailureText,
} from "../process/outcome.ts";
import {
  providerEnv,
  providerSecrets,
  type ParentEnv,
} from "../provider/environment.ts";
import { redactSecrets } from "../provider/redaction.ts";

/** Default deadline of the Copilot version probe, in nanoseconds. */
export const versionProbeTimeout = 30_000_000_000n;

const captureLimit = 64 << 10;

/** The lookup and the managed runner a probe uses; tests replace both. */
export interface ProbeOperations {
  lookPath(name: string, context: Parameters<typeof lookPath>[1]): string;
  runManaged(spec: ManagedSpec): Promise<ManagedResult>;
  /** The platform whose wait-failure wording applies; the host's when absent. */
  platform?: NodeJS.Platform;
}

const managedOperations: ProbeOperations = { lookPath, runManaged };

// The error lists the reason the command ended, the leader's exit, and
// any cleanup failures in that order. A command deadline leads to distinguish
// it from caller cancellation, which includes the caller's reason.
function cause(
  result: ManagedResult,
  signal: AbortSignal,
  platform: NodeJS.Platform,
): string {
  const lines: string[] = [];
  const callerCancelled = result.cancelled && signal.aborted;
  const reason: unknown = callerCancelled ? signal.reason : undefined;
  const facts = managedOutcomeFacts(
    result,
    callerCancelled ? { reason } : undefined,
  );
  if (result.timedOut) lines.push("context deadline exceeded");
  else if (result.cancelled)
    lines.push(callerCancelled ? contextText(reason) : "context canceled");
  else if (result.outputLimit)
    lines.push("managed command output limit exceeded");
  if (facts.terminal) lines.push(waitFailureText(result, platform));
  lines.push(...facts.residualErrors);
  if (result.stopped) lines.push("managed command stopped");
  return lines.length ? lines.join("\n") : "managed command wait failed";
}

/**
 * probeCopilotVersion runs the `copilot` found on the caller's PATH with
 * `--version` under the managed process owner and resolves with the first
 * output line, trimmed. The deadline is in nanoseconds; when it expires, or
 * the caller's signal aborts, the whole process tree is killed and the probe
 * rejects. Output beyond 64 KiB on either stream is refused, not truncated.
 */
export async function probeCopilotVersion(
  env: ParentEnv,
  signal: AbortSignal,
  timeout: bigint = versionProbeTimeout,
  operations: ProbeOperations = managedOperations,
): Promise<string> {
  const cwd = process.cwd();
  let executable: string;
  try {
    executable = operations.lookPath("copilot", {
      env,
      platform: process.platform,
      cwd,
    });
  } catch (error) {
    throw new Error(`find copilot: ${message(error)}`, { cause: error });
  }
  const allowed: Record<string, string> = {};
  for (const entry of providerEnv("copilot", env)) {
    const separator = entry.indexOf("=");
    allowed[entry.slice(0, separator)] = entry.slice(separator + 1);
  }
  // The child holds the Copilot credentials and may echo them, and its output
  // reaches dispatch evidence and the terminal, so it is redacted with the
  // provider stream markers. The secrets come from
  // the environment the child received, since only those can be echoed.
  const { secrets } = providerSecrets("copilot", allowed);
  const output = (bytes: Uint8Array | undefined) =>
    decodeByteString(redactSecrets(bytes ?? new Uint8Array(), secrets).data);
  const failure = (result: ManagedResult) =>
    cause(result, signal, operations.platform ?? process.platform);
  let result: ManagedResult;
  try {
    result = await operations.runManaged({
      command: executable,
      args: ["--version"],
      cwd,
      env: allowed,
      stdout: { capture: captureLimit },
      stderr: { capture: captureLimit },
      // The owner's timer takes fractional milliseconds, so a deadline below
      // one millisecond stays a deadline instead of becoming zero.
      timeoutMs: Number(timeout) / 1e6,
      signal,
      cleanupTimeoutMs: 1000,
    });
  } catch (error) {
    throw new Error(`start copilot --version: ${message(error)}`, {
      cause: error,
    });
  }
  if (result.launcherPid === null)
    throw new Error(`start copilot --version: ${failure(result)}`);
  if (!managedOutcomeFacts(result).clean) {
    const stderr = output(result.captured.stderr);
    throw new Error(
      `copilot --version: ${failure(result)} (stderr: ${quoteDiagnostic(trimSpace(stderr))})`,
    );
  }
  const stdout = output(result.captured.stdout);
  const newline = stdout.indexOf("\n");
  const first = trimSpace(newline < 0 ? stdout : stdout.slice(0, newline));
  if (first === "") throw new Error("copilot --version printed nothing");
  return first;
}

/**
 * copilotVersionMatches reports whether a whitespace-separated token of the
 * observed version line equals the pin once one trailing dot is removed, so a
 * pin never matches a longer version it happens to prefix.
 */
export function copilotVersionMatches(observed: string, pin: string): boolean {
  for (const field of fields(observed))
    if ((field.endsWith(".") ? field.slice(0, -1) : field) === pin) return true;
  return false;
}
