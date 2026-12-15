import type { ManagedCleanupContext } from "./types.ts";
import { fields, quoteDiagnostic, trimSpace } from "../encoding/text.ts";

export interface DarwinPsRequest {
  command: string;
  args: string[];
  env: string[];
  deadlineMs: number;
  cleanupDeadlineMs: number;
  stdout(chunk: Buffer): void;
  stderr(chunk: Buffer): void;
}

/** The runner owns a separate bounded ChildProcess handle, never an adapter child. */
export interface DarwinPsDeps {
  now(): number;
  env: string[];
  run(request: DarwinPsRequest): Promise<{ error?: Error }>;
}

function processID(text: string): number {
  if (
    !/^[0-9]+$/.test(text) ||
    !Number.isSafeInteger(Number(text)) ||
    Number(text) <= 0 ||
    Number(text) > 0x7fffffff
  )
    throw new Error(`invalid process ID ${quoteDiagnostic(text)}`);
  return Number(text);
}

/** Accept only a complete all-zombie listing containing the retained leader. */
export function parseDarwinZombieGroup(raw: string, pgid: number): void {
  if (!trimSpace(raw)) throw new Error("ps returned no rows");
  const seen = new Set<number>();
  let leader = false;
  for (const [index, line] of trimSpace(raw).split("\n").entries()) {
    const row = fields(line);
    if (row.length !== 3)
      throw new Error(`ps row ${index + 1} has ${row.length} fields`);
    const pid = processID(row[0]!);
    let group: number;
    try {
      group = processID(row[1]!);
    } catch {
      throw new Error(`ps row ${index + 1} has foreign PGID`);
    }
    if (group !== pgid) throw new Error(`ps row ${index + 1} has foreign PGID`);
    if (seen.has(pid))
      throw new Error(`ps row ${index + 1} repeats PID ${pid}`);
    seen.add(pid);
    if (!/^Z[+<>AELNSsVWX]*$/.test(row[2]!))
      throw new Error(`ps row ${index + 1} is live`);
    leader ||= pid === pgid;
  }
  if (!leader) throw new Error("ps result is missing leader");
}

export async function classifyDarwinGroupSignal(
  signalError: Error,
  pgid: number,
  unreaped: boolean,
  context: ManagedCleanupContext | undefined,
  deps: DarwinPsDeps,
): Promise<boolean> {
  if (
    !context?.naturalExit ||
    !unreaped ||
    (signalError as NodeJS.ErrnoException).code !== "EPERM"
  )
    return false;
  try {
    if (!Number.isInteger(pgid) || pgid <= 0 || pgid > 0x7fffffff)
      throw new Error(`invalid PGID ${pgid}`);
    const now = deps.now();
    const allowance = Math.min(250, context.deadlineMs - now);
    if (!(allowance > 100) || !Number.isFinite(allowance))
      throw new Error("insufficient cleanup budget: deadline exceeded");
    const deadlineMs = now + allowance - 100;
    const cleanupDeadlineMs = now + allowance;
    let total = 0;
    let truncated = false;
    let stderrSeen = false;
    const stdout: Buffer[] = [];
    const accept = (chunk: Buffer, stderr: boolean) => {
      const retained = Math.min(chunk.length, Math.max(0, 65536 - total));
      if (stderr && retained) stderrSeen = true;
      if (!stderr && retained)
        stdout.push(Buffer.from(chunk.subarray(0, retained)));
      if (chunk.length > retained) truncated = true;
      total = Math.min(65537, total + chunk.length);
    };
    let error: Error | undefined;
    try {
      ({ error } = await deps.run({
        command: "/bin/ps",
        args: ["-g", String(pgid), "-o", "pid=,pgid=,stat="],
        env: [
          ...deps.env.filter(
            (entry) =>
              !entry.startsWith("LC_ALL=") &&
              !entry.startsWith("COMMAND_MODE="),
          ),
          "LC_ALL=C",
          "COMMAND_MODE=unix2003",
        ],
        deadlineMs,
        cleanupDeadlineMs,
        stdout: (chunk) => accept(chunk, false),
        stderr: (chunk) => accept(chunk, true),
      }));
    } catch (cause) {
      error = cause instanceof Error ? cause : new Error(String(cause));
    }
    if (deps.now() >= deadlineMs) throw new Error("ps deadline exceeded");
    if (error) throw new Error(`ps failed: ${error.message}`, { cause: error });
    if (stderrSeen) throw new Error("ps wrote stderr");
    if (truncated) throw new Error("ps output exceeded 65536 bytes");
    parseDarwinZombieGroup(Buffer.concat(stdout).toString(), pgid);
    if (deps.now() >= deadlineMs) throw new Error("ps deadline exceeded");
    return true;
  } catch (error) {
    throw new AggregateError(
      [signalError, error],
      `${signalError.message}; ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
