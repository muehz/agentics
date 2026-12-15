import assert from "node:assert/strict";
import { test } from "node:test";
import { startManaged } from "../process/managed.ts";
import { runProvider, type ProviderOperations } from "./run.ts";
import type { ProviderRequest } from "./types.ts";

function causes(value: unknown): unknown[] {
  if (value instanceof AggregateError)
    return [value, ...value.errors.flatMap(causes)];
  if (value instanceof Error && value.cause !== undefined)
    return [value, ...causes(value.cause)];
  return [value];
}

for (const [label, other, reason] of [
  [
    "distinct errors with matching messages",
    new Error("interrupted"),
    new Error("interrupted"),
  ],
  ["NaN", 0, NaN],
  ["signed zero", 0, -0],
] as const) {
  test(`provider places the managed cancellation cause first for ${label}`, async () => {
    const caller = new AbortController();
    const request: ProviderRequest = {
      lane: "claude",
      model: "fixture",
      packetDir: "/packet",
      promptFile: "/prompt",
      artifactWrites: [],
      timeoutMs: 100,
      signal: caller.signal,
      stdout: { fd: 101, path: "/stdout" },
      stderr: { fd: 102, path: "/stderr" },
      stage: async () => ({ dir: "/stage", release: async () => {} }),
    };
    const ops: ProviderOperations = {
      buildArgv: () => [],
      lookup: () => "/fixture",
      parentEnv: () => ({}),
      parentCwd: () => "/",
      readPrompt: async () => new Uint8Array(),
      preparePrompt: async () => ({
        fd: 103,
        path: "/unopened",
        release: async () => {},
      }),
      startManaged: (spec) => ({
        wait: async () => {
          caller.abort(reason);
          assert.ok(Object.is(spec.signal?.reason, reason));
          return {
            exitCode: 7,
            signal: null,
            timedOut: false,
            cancelled: true,
            stopped: false,
            outputLimit: false,
            pipeTimeout: false,
            cleanupTimedOut: false,
            errors: [String(other), String(reason)],
            errorCauses: [other, reason],
            captured: {},
            launcherPid: 1,
            targetPid: 1,
          };
        },
      }),
      close: async () => {},
      redactFile: async () => [],
      now: () => 0,
      scheduleDeadline: () => () => {},
    };
    const result = await runProvider(request, ops);
    assert.equal(result.cancelled, true);
    assert.equal(result.errors.length, 3);
    const [context, terminal, remaining] = result.errors;
    assert.equal(
      context!.message,
      `context canceled\n${reason instanceof Error ? reason.message : reason}`,
    );
    assert.ok(Object.is(context!.cause, reason));
    assert.equal(terminal!.name, "ProviderTerminalError");
    assert.ok(
      Object.is(other instanceof Error ? remaining : remaining!.cause, other),
    );
    assert.equal(
      result.errors.flatMap(causes).filter((value) => Object.is(value, reason))
        .length,
      1,
    );
  });
}

for (const boundary of ["terminal", "timeout", "stage", "prompt"] as const) {
  test(`provider retains throwing-message causes through ${boundary} wrapping`, async () => {
    const original = new Error("original cleanup failure");
    Object.defineProperty(original, "message", {
      get() {
        throw new Error("message getter trap");
      },
    });
    const finalized: string[] = [];
    let expire = () => {};
    let managedCalls = 0;
    const request: ProviderRequest = {
      lane: "claude",
      model: "fixture",
      packetDir: "/packet",
      promptFile: "/prompt",
      artifactWrites: [],
      timeoutMs: 100,
      cleanupTimeoutMs: 100,
      stdout: { fd: 101, path: "/stdout" },
      stderr: { fd: 102, path: "/stderr" },
      stage: async () => {
        if (boundary === "stage") throw original;
        return {
          dir: "/stage",
          release: async () => {
            finalized.push("stage");
          },
        };
      },
    };
    const ops: ProviderOperations = {
      buildArgv: () => [],
      lookup: () => "/fixture",
      parentEnv: () => ({}),
      parentCwd: () => "/",
      readPrompt: async () => new Uint8Array(),
      preparePrompt: async () => {
        if (boundary === "prompt") throw original;
        return {
          fd: 103,
          path: "/unopened",
          release: async () => {
            finalized.push("input");
          },
        };
      },
      startManaged: (spec) => {
        managedCalls++;
        return startManaged(spec, {
          launch: async () => ({
            pid: 1,
            launcherPid: 1,
            targetPid: 1,
            exit: Promise.resolve({ exitCode: 7, signal: null }),
            stdout: null,
            stderr: null,
            killTree: async () => {
              if (boundary === "timeout") expire();
              throw original;
            },
          }),
        });
      },
      close: async (fd) => {
        finalized.push(fd === 101 ? "stdout" : "stderr");
      },
      redactFile: async (path) => {
        finalized.push(`redact:${path}`);
        return [];
      },
      now: () => 0,
      scheduleDeadline: (_delay, callback) => {
        expire = callback;
        return () => {
          finalized.push("timer");
        };
      },
    };
    const result = await runProvider(request, ops);
    const tree = result.errors.flatMap(causes);
    assert.ok(
      tree.includes(original),
      "original cause identity survives diagnostic rendering",
    );
    assert.equal(
      result.failure,
      boundary === "timeout" ? "timeout" : "process",
    );
    assert.deepEqual(finalized, [
      ...(boundary === "stage" || boundary === "prompt" ? [] : ["input"]),
      "stdout",
      "stderr",
      ...(boundary === "stage" ? [] : ["stage"]),
      "redact:/stdout",
      "redact:/stderr",
      "timer",
    ]);
    if (boundary === "terminal" || boundary === "timeout") {
      assert.equal(managedCalls, 1);
      assert.equal(result.exitCode, 7);
      assert.ok(
        tree.some(
          (node) =>
            node instanceof Error && node.name === "ProviderTerminalError",
        ),
      );
      assert.equal(tree.filter((node) => node === original).length, 1);
    }
    assert.match(result.errors[0]!.message, /provider operation failed/);
  });
}

for (const exitCode of [0, 7] as const) {
  test(`provider renders aggregated cleanup causes after exit ${exitCode}`, async () => {
    const kill = Object.assign(new Error("kill: operation not permitted"), {
      code: "EPERM",
    });
    const wait = Object.assign(new Error("wait: input/output error"), {
      code: "EIO",
    });
    const aggregate = new AggregateError(
      [kill, wait],
      "native process cleanup failed",
    );
    const request: ProviderRequest = {
      lane: "claude",
      model: "fixture",
      packetDir: "/packet",
      promptFile: "/prompt",
      artifactWrites: [],
      timeoutMs: 100,
      cleanupTimeoutMs: 100,
      stdout: { fd: 101, path: "/stdout" },
      stderr: { fd: 102, path: "/stderr" },
      stage: async () => ({ dir: "/stage", release: async () => {} }),
    };
    const ops: ProviderOperations = {
      buildArgv: () => [],
      lookup: () => "/fixture",
      parentEnv: () => ({}),
      parentCwd: () => "/",
      readPrompt: async () => new Uint8Array(),
      preparePrompt: async () => ({
        fd: 103,
        path: "/unopened",
        release: async () => {},
      }),
      startManaged: (spec) =>
        startManaged(spec, {
          launch: async () => ({
            pid: 1,
            launcherPid: 1,
            targetPid: 1,
            exit: Promise.resolve({ exitCode, signal: null }),
            stdout: null,
            stderr: null,
            killTree: async () => {
              throw aggregate;
            },
          }),
        }),
      close: async () => {},
      redactFile: async () => [],
      now: () => 0,
      scheduleDeadline: () => () => {},
    };
    const result = await runProvider(request, ops);
    const rendered = result.errors.map((error) => error.message).join("\n");
    assert.match(rendered, /native process cleanup failed/);
    assert.match(rendered, /kill: operation not permitted/);
    assert.match(rendered, /wait: input\/output error/);
    const tree = result.errors.flatMap(causes);
    assert.equal(tree.filter((node) => node === aggregate).length, 1);
    assert.ok(tree.includes(kill) && tree.includes(wait));
  });
}
