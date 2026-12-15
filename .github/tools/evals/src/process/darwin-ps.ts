import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import type { Readable } from "node:stream";
import { childEnvironment } from "../platform/child-environment.ts";
import type { DarwinPsDeps, DarwinPsRequest } from "./darwin-zombies.ts";

export interface PsChild {
  pid?: number;
  stdout: Pick<Readable, "on" | "destroy"> | null;
  stderr: Pick<Readable, "on" | "destroy"> | null;
  on(event: string, listener: (...args: any[]) => void): unknown;
  kill(signal: "SIGKILL"): boolean;
}
export interface PsRuntime {
  now(): number;
  spawn(request: DarwinPsRequest): PsChild;
  schedule(callback: () => void, milliseconds: number): () => void;
}
interface OwnedPs {
  child: PsChild;
  exited: boolean;
  closed: boolean;
}
// A failed bounded cleanup retains the actual handle until close, never a PID ticket.
const deferred = new Set<OwnedPs>();

/** Own one ps ChildProcess through bounded execution and bounded resource cleanup. */
export function createDarwinPsRunner(runtime: PsRuntime) {
  return (request: DarwinPsRequest): Promise<{ error?: Error }> =>
    new Promise((resolve) => {
      if (
        !Number.isFinite(request.deadlineMs) ||
        !Number.isFinite(request.cleanupDeadlineMs) ||
        request.cleanupDeadlineMs < request.deadlineMs ||
        runtime.now() >= request.deadlineMs
      ) {
        resolve({
          error: new Error("ps deadline exceeded or invalid reservation"),
        });
        return;
      }
      let child: PsChild;
      try {
        child = runtime.spawn(request);
      } catch (cause) {
        resolve({ error: asError(cause) });
        return;
      }
      const owner: OwnedPs = { child, exited: false, closed: false };
      let settled = false,
        spawned = false,
        terminating = false;
      let primary: Error | undefined;
      const cleanupErrors: Error[] = [];
      let cancelExecution = () => {},
        cancelCleanup = () => {};
      const recordCleanup = (action: () => void) => {
        try {
          action();
        } catch (error) {
          cleanupErrors.push(asError(error));
        }
      };
      function result() {
        const errors = [...(primary ? [primary] : []), ...cleanupErrors];
        if (errors.length === 0) return {};
        return {
          error:
            errors.length === 1
              ? errors[0]!
              : new AggregateError(
                  errors,
                  errors.map((error) => error.message).join("; "),
                ),
        };
      }
      function finish() {
        if (settled) return;
        settled = true;
        cancelExecution();
        cancelCleanup();
        if (!owner.closed || !owner.exited) deferred.add(owner);
        resolve(result());
      }
      function terminate() {
        if (terminating) return;
        terminating = true;
        if (!owner.exited)
          recordCleanup(() => {
            if (!child.kill("SIGKILL"))
              throw new Error("ps handle termination unconfirmed");
          });
      }
      function finishCleanup() {
        terminate();
        recordCleanup(() => {
          child.stdout?.destroy();
        });
        recordCleanup(() => {
          child.stderr?.destroy();
        });
        if (!owner.closed)
          cleanupErrors.push(
            new Error(
              owner.exited
                ? "ps capture cleanup timed out"
                : "ps process cleanup timed out; retained child handle",
            ),
          );
        finish();
      }
      function reserveAfterExit() {
        cancelCleanup();
        cancelCleanup = runtime.schedule(
          finishCleanup,
          Math.max(
            0,
            Math.min(request.cleanupDeadlineMs, runtime.now() + 100) -
              runtime.now(),
          ),
        );
      }
      child.on("spawn", () => {
        spawned = true;
      });
      child.on("error", (error: Error) => {
        if (settled) return;
        primary ??= error;
        // A failed spawn has no process to kill; asynchronous operation errors do.
        if (!spawned && child.pid === undefined) {
          owner.exited = true;
          reserveAfterExit();
        } else terminate();
      });
      child.on("exit", (code: number | null, signal: string | null) => {
        owner.exited = true;
        if (!settled) reserveAfterExit();
        if (owner.closed) deferred.delete(owner);
        if (code !== 0 || signal !== null)
          primary ??= new Error(`ps exited code=${code} signal=${signal}`);
      });
      child.on("close", () => {
        owner.closed = true;
        if (owner.exited) deferred.delete(owner);
        if (!owner.exited)
          primary ??= new Error("ps closed without confirmed process exit");
        finish();
      });
      for (const [stream, consume] of [
        [child.stdout, request.stdout],
        [child.stderr, request.stderr],
      ] as const) {
        if (!stream) {
          primary ??= new Error("ps capture pipe unavailable");
          continue;
        }
        stream.on("data", (data: Buffer) => {
          if (settled) return; // Keep draining deferred streams without retaining more output.
          try {
            consume(data);
          } catch (cause) {
            primary ??= asError(cause);
            terminate();
          }
        });
        stream.on("error", (error: Error) => {
          if (!settled) {
            primary ??= error;
            terminate();
          }
        });
      }
      if (primary) terminate();
      cancelExecution = runtime.schedule(
        () => {
          primary ??= new Error("ps deadline exceeded");
          terminate();
        },
        Math.max(0, request.deadlineMs - runtime.now()),
      );
      cancelCleanup = runtime.schedule(
        finishCleanup,
        Math.max(0, request.cleanupDeadlineMs - runtime.now()),
      );
    });
}

function asError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

/** Production ps uses its own Node child handle; native target children never enter libuv. */
export function darwinPsDeps(): DarwinPsDeps {
  return {
    now: () => performance.now(),
    env: Object.entries(process.env)
      .filter((entry): entry is [string, string] => entry[1] !== undefined)
      .map(([key, value]) => `${key}=${value}`),
    run: createDarwinPsRunner({
      now: () => performance.now(),
      spawn(request) {
        const env = Object.fromEntries(
          request.env.map((entry) => {
            const equal = entry.indexOf("=");
            return [entry.slice(0, equal), entry.slice(equal + 1)];
          }),
        );
        return spawn(request.command, request.args, {
          env: childEnvironment(env, "darwin"),
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
      },
      schedule(callback, milliseconds) {
        const timer = setTimeout(callback, milliseconds);
        return () => clearTimeout(timer);
      },
    }),
  };
}
