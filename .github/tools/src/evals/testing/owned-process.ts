import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import nativeFS from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { windowsOwnedJobSource } from "../platform/testing/fs-fixtures.ts";

export interface ProcessResult {
  stdout: Buffer;
  stderr: Buffer;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
}
export interface OwnedProcessResult extends ProcessResult {
  provenance: {
    pid: number;
    exited: true;
    timeoutMs: number;
    maxBytes: number;
  };
}

/** Bound a current owned process, retaining separate streams and checking its actual exit. */
async function runDirectProcess(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    timeoutMs: number;
    maxBytes?: number;
    uid?: number;
    gid?: number;
    input?: Buffer | string;
  },
): Promise<OwnedProcessResult> {
  const maxBytes = options.maxBytes ?? 4 * 1024 * 1024;
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    uid: options.uid,
    gid: options.gid,
    windowsHide: true,
    detached: process.platform !== "win32",
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stdout: Buffer[] = [],
    stderr: Buffer[] = [];
  let size = 0,
    failure = "",
    started = false;
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  let rejectRun: ((error: Error) => void) | undefined;
  let signalFailure: unknown;
  const stop = (reason: string) => {
    failure ||= reason;
    drainTimer ??= setTimeout(() => {
      child.stdout.destroy();
      child.stderr.destroy();
      child.stdin.destroy();
      rejectRun?.(
        new Error(
          `owned process ${child.pid} ${failure}; cleanup did not close its pipes`,
          { cause: signalFailure },
        ),
      );
    }, 2000);
    if (!started || !child.pid) return;
    if (process.platform === "win32") {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
    } else {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH")
          signalFailure ??= error;
      }
    }
  };
  child.once("spawn", () => {
    started = true;
    if (failure) stop(failure);
  });
  child.stdin.on("error", () => {});
  child.stdin.end(options.input);
  for (const [stream, chunks] of [
    [child.stdout, stdout],
    [child.stderr, stderr],
  ] as const)
    stream.on("data", (bytes: Buffer) => {
      size += bytes.length;
      if (size > maxBytes) stop("output limit");
      else chunks.push(bytes);
    });
  const timer = setTimeout(() => stop("timeout"), options.timeoutMs);
  let exitCode: number | null, signal: NodeJS.Signals | null;
  try {
    [exitCode, signal] = await new Promise<
      [number | null, NodeJS.Signals | null]
    >((resolve, reject) => {
      rejectRun = reject;
      child.once("error", (error) =>
        reject(
          new Error(`cannot start owned process ${command}: ${error.message}`, {
            cause: error,
          }),
        ),
      );
      child.once("close", (code, signal) => resolve([code, signal]));
    });
  } finally {
    clearTimeout(timer);
    clearTimeout(drainTimer);
  }
  assert.ok(child.pid && child.pid > 0);
  assert.throws(
    () => process.kill(child.pid!, 0),
    { code: "ESRCH" },
    `owned child ${child.pid} survived`,
  );
  if (signalFailure)
    throw new Error(
      `owned process ${child.pid} ${failure}; could not signal its process group`,
      { cause: signalFailure },
    );
  if (failure)
    throw new Error(
      `owned process ${child.pid} ${failure}; exited and checked`,
    );
  return {
    stdout: Buffer.concat(stdout),
    stderr: Buffer.concat(stderr),
    exitCode,
    signal,
    provenance: {
      pid: child.pid,
      exited: true,
      timeoutMs: options.timeoutMs,
      maxBytes,
    },
  };
}

/** Bound the entire current process group/job, including a descendant holding pipes after its leader exits. */
export async function runOwnedProcess(
  command: string,
  args: string[],
  options: Parameters<typeof runDirectProcess>[2],
): Promise<OwnedProcessResult> {
  if (
    !Number.isSafeInteger(options.timeoutMs) ||
    options.timeoutMs <= 0 ||
    !Number.isSafeInteger(options.maxBytes ?? 1) ||
    (options.maxBytes ?? 1) <= 0
  )
    throw new Error("invalid owned-process bounds");
  if (
    [command, ...args].some(
      (value) => typeof value !== "string" || value.includes("\0"),
    )
  )
    throw new Error("cannot start owned process with invalid arguments");
  if (process.platform !== "win32")
    return runDirectProcess(command, args, options);
  if (
    /[\\/]/.test(command) &&
    !nativeFS.existsSync(path.resolve(options.cwd ?? process.cwd(), command))
  )
    throw new Error(
      `cannot start owned process: executable not found: ${command}`,
    );
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!systemRoot || !path.win32.isAbsolute(systemRoot))
    throw new Error("owned Windows job requires SystemRoot");
  const environment = options.env ?? process.env;
  if (environment.AGENTICS_OWNED_JOB_REQUEST !== undefined)
    throw new Error("reserved owned-process control environment");
  const temporary = await fs.mkdtemp(
    path.join(tmpdir(), "agentics-owned-job-"),
  );
  const request = path.join(temporary, "request.json"),
    reportFile = path.join(temporary, "report.json");
  const units = (text: string) =>
    Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
  try {
    await fs.writeFile(
      request,
      JSON.stringify({
        command: units(command),
        arguments: args.map((argument) => ({ units: units(argument) })),
        cwd: units(path.resolve(options.cwd ?? process.cwd())),
        report: reportFile,
        timeoutMs: options.timeoutMs,
      }),
    );
    const result = await runDirectProcess(
      path.join(systemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(windowsOwnedJobSource, "utf16le").toString("base64"),
      ],
      {
        ...options,
        env: { ...environment, AGENTICS_OWNED_JOB_REQUEST: request },
      },
    );
    const report = JSON.parse(await fs.readFile(reportFile, "utf8")) as {
      pid: number;
      done: boolean;
      exitCode?: number;
      error?: string;
    };
    if (typeof report.error === "string")
      throw new Error(`owned Windows process ${report.pid}: ${report.error}`);
    if (
      report.done !== true ||
      !Number.isSafeInteger(report.pid) ||
      report.pid <= 0 ||
      !Number.isInteger(report.exitCode) ||
      result.exitCode !== 0 ||
      result.signal !== null
    )
      throw new Error("invalid owned Windows process report");
    assert.throws(
      () => process.kill(report.pid, 0),
      { code: "ESRCH" },
      "owned command survived its Windows job",
    );
    return {
      ...result,
      exitCode: report.exitCode!,
      signal: null,
      provenance: { ...result.provenance, pid: report.pid },
    };
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}
