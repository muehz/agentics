import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type Cli = { command: string; args: string[] };
type Env = NodeJS.ProcessEnv;

const inherited = new Set([
  "PATH",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "SYSTEMDRIVE",
  "HOME",
  "USERPROFILE",
  "TEMP",
  "TMP",
  "TMPDIR",
  // CLI children's PowerShell helpers need the module analysis cache variable
  // to avoid a 12 to 32 second first cmdlet on the hosted runner.
  "PSMODULEANALYSISCACHEPATH",
]);

/** Build a process environment without inheriting credentials. */
export function cleanEnv(extra: Env = {}): Env {
  const result: Env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) => inherited.has(key.toUpperCase()) && value !== undefined,
    ),
  );
  return { ...result, ...extra };
}

const isScript = (spec: string): boolean => /\.(?:mjs|js|ts)$/i.test(spec);

/** Resolve CLI paths relative to the caller, preserving PATH executable names. */
export function resolveCliPath(spec: string, cwd: string): string {
  return isScript(spec) || spec.includes("/") || spec.includes("\\")
    ? path.resolve(cwd, spec)
    : spec;
}

/** Resolve scripts through Node and executables directly. */
export function resolveCli(
  spec = fileURLToPath(new URL("../cli/main.ts", import.meta.url)),
): Cli {
  if (isScript(spec)) {
    if (!existsSync(spec)) throw new Error(`cannot start: ${spec}`);
    return {
      command: process.execPath,
      args: ["--disable-warning=ExperimentalWarning", path.resolve(spec)],
    };
  }
  return { command: spec, args: [] };
}

export type RunResult = {
  exitCode: number;
  signal: NodeJS.Signals | null;
  stdout: Buffer;
  stderr: Buffer;
  timedOut: boolean;
};
export function runCli(
  cli: Cli,
  args: string[],
  options: { cwd: string; env?: Env; timeoutMs?: number },
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const child = spawn(cli.command, [...cli.args, ...args], {
      cwd: options.cwd,
      env: cleanEnv(options.env),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    let timedOut = false;
    let cleanup: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32" && child.pid !== undefined) {
        const killer = spawn(
          "taskkill",
          ["/pid", String(child.pid), "/t", "/f"],
          { stdio: "ignore", windowsHide: true },
        );
        killer.on("error", () => child.kill());
        killer.on("close", (code) => {
          if (code !== 0) child.kill();
        });
        cleanup = setTimeout(() => {
          killer.kill();
          child.kill();
          child.stdout.destroy();
          child.stderr.destroy();
        }, 2000);
      } else {
        try {
          if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
        cleanup = setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
        }, 2000);
      }
    }, options.timeoutMs ?? 120000);
    child.stdout.on("data", (data: Buffer) => stdout.push(data));
    child.stderr.on("data", (data: Buffer) => stderr.push(data));
    child.on("error", (error) => {
      clearTimeout(timer);
      clearTimeout(cleanup);
      reject(new Error(`cannot start: ${cli.command}: ${error.message}`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      clearTimeout(cleanup);
      resolve({
        exitCode: code ?? -1,
        signal,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        timedOut,
      });
    });
  });
}
