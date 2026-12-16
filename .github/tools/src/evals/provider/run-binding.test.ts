import assert from "node:assert/strict";
import { test } from "node:test";
import * as provider from "./index.ts";
import {
  runProvider,
  type ProviderOperations,
  type ProviderManagedResult,
} from "./run.ts";
import type { ProviderRequest } from "./types.ts";

test("provider facade exposes the planned real consumer functions", () => {
  const functions = {
    runProvider: provider.runProvider,
    providerEnv: provider.providerEnv,
    providerSecrets: provider.providerSecrets,
    renderSecrets: provider.renderSecrets,
    buildArgv: provider.buildArgv,
    applyRunSchema: provider.applyRunSchema,
    batchShim: provider.batchShim,
    extractProviderOutput: provider.extractProviderOutput,
    readOutput: provider.readOutput,
    redactSecrets: provider.redactSecrets,
    stagePacket: provider.stagePacket,
    promptInput: provider.promptInput,
  };
  for (const [name, value] of Object.entries(functions))
    assert.equal(typeof value, "function", `provider export ${name}`);
  assert.equal(provider.maxRawOutputBytes, 16 << 20);
});

function elapsedControl(boundary: "lookup" | "redact" | "nil") {
  let now = 0;
  let pending = false;
  let starts = 0;
  const finalized: string[] = [];
  const original = new Error(`synchronous elapsed ${boundary}`);
  const request: ProviderRequest = {
    lane: "claude",
    model: "fixture",
    packetDir: "/packet",
    promptFile: "/prompt",
    artifactWrites: [],
    env: {},
    timeoutMs: 10,
    stdout: { path: "/stdout", fd: 101 },
    stderr: { path: "/stderr", fd: 102 },
    stage: async () => ({
      dir: "/stage",
      release: async () => {
        finalized.push("stage");
      },
    }),
  };
  const terminal: ProviderManagedResult = {
    exitCode: 0,
    signal: null,
    timedOut: false,
    cancelled: false,
    stopped: false,
    outputLimit: false,
    pipeTimeout: false,
    cleanupTimedOut: false,
    errors: [],
    errorCauses: [],
    captured: {},
    launcherPid: null,
    targetPid: null,
  };
  const ops: ProviderOperations = {
    buildArgv: () => [],
    parentEnv: () => ({}),
    parentCwd: () => "/parent",
    lookup: () => {
      if (boundary === "lookup") {
        now = 25;
        throw original;
      }
      return "/local-fixture";
    },
    readPrompt: async () => new Uint8Array(),
    preparePrompt: async () => ({
      path: "/owned",
      fd: 103,
      release: async () => {
        finalized.push("input");
      },
    }),
    startManaged: () => {
      starts++;
      return { wait: async () => terminal };
    },
    close: async (fd) => {
      finalized.push(`close ${fd}`);
    },
    redactFile: async (path) => {
      finalized.push(path);
      if (path === "/stdout" && boundary !== "lookup") {
        now = 25;
        if (boundary === "redact") throw original;
      }
      return [];
    },
    now: () => now,
    // Models a blocked timer callback followed only by microtasks: no real clock or handle.
    scheduleDeadline: () => {
      pending = true;
      return () => {
        pending = false;
      };
    },
  };
  return {
    request,
    ops,
    original,
    finalized,
    get pending() {
      return pending;
    },
    get starts() {
      return starts;
    },
  };
}
function contains(value: unknown, wanted: unknown): boolean {
  if (value === wanted) return true;
  if (value instanceof AggregateError)
    return value.errors.some((e) => contains(e, wanted));
  return (
    value instanceof Error &&
    Object.hasOwn(value, "cause") &&
    contains(value.cause, wanted)
  );
}
for (const boundary of ["lookup", "redact"] as const)
  test(`elapsed own monotonic deadline is retained when ${boundary} fails before its timer callback runs`, async () => {
    const h = elapsedControl(boundary);
    const result = await runProvider(h.request, h.ops);
    assert.ok(result.errors.some((e) => contains(e, h.original)));
    assert.deepEqual(h.finalized.slice(-2), ["/stdout", "/stderr"]);
    assert.equal(h.pending, false);
    assert.equal(h.starts, boundary === "lookup" ? 0 : 1);
    assert.equal(
      result.failure,
      "timeout",
      "elapsed time, not callback delivery, owns this genuine error",
    );
  });
test("elapsed monotonic time during nil-error finalization preserves success", async () => {
  const h = elapsedControl("nil");
  const result = await runProvider(h.request, h.ops);
  assert.deepEqual(result.errors, []);
  assert.equal(result.failure, undefined);
  assert.equal(result.cancelled, false);
  assert.equal(h.pending, false);
  assert.equal(h.starts, 1);
});
