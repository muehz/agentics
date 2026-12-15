import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { withWindowsContainment } from "../process/testing/windows-containment.ts";
import { runProvider, type ProviderOperations } from "./run.ts";

test("provider preserves a distinct cleanup failure beside the caller cancellation", async () => {
  const caller = new AbortController();
  const reason = new DOMException(
    "controlled descendant cancellation",
    "AbortError",
  );
  const cleanup = new Error("descendant cleanup remains unconfirmed");
  const operations: ProviderOperations = {
    buildArgv: () => [],
    lookup: () => "shim",
    parentEnv: () => ({}),
    parentCwd: () => "parent",
    readPrompt: async () => new Uint8Array(),
    preparePrompt: async () => ({
      path: "private-prompt",
      fd: 12,
      async release() {},
    }),
    startManaged(spec) {
      return {
        async wait() {
          caller.abort(reason);
          assert.equal(spec.signal?.reason, reason);
          return {
            exitCode: null,
            signal: null,
            timedOut: false,
            cancelled: true,
            stopped: false,
            outputLimit: false,
            pipeTimeout: false,
            cleanupTimedOut: true,
            errors: [reason.message, cleanup.message],
            errorCauses: [reason, cleanup],
            captured: {},
            launcherPid: null,
            targetPid: null,
          };
        },
      };
    },
    close: async () => {},
    redactFile: async () => [],
    now: () => 0,
    scheduleDeadline: () => () => {},
  };
  const result = await runProvider(
    {
      lane: "claude",
      model: "test",
      packetDir: "packet",
      promptFile: "prompt",
      artifactWrites: [],
      stdout: { path: "retained.stdout", fd: 13 },
      stderr: { path: "retained.stderr", fd: 14 },
      timeoutMs: 0,
      signal: caller.signal,
      stage: async () => ({ dir: "private-stage", async release() {} }),
    },
    operations,
  );
  assert.equal(result.cancelled, true);
  assert.equal(result.failure, undefined);
  assert.equal(result.errors.length, 2);
  assert.equal(result.errors[0]?.message, "context canceled");
  assert.equal(result.errors[0]?.cause, caller.signal.reason);
  assert.equal(result.errors[1], cleanup);
});

interface Frame {
  phase: string;
  pid?: number;
  message?: string;
  diagnostics?: string[];
}

test(
  "provider cancel descendant: releases an exact Windows process and its held file at return",
  {
    skip:
      process.platform !== "win32" &&
      "Windows Job and deny-delete file witness require Windows",
    timeout: 60_000,
  },
  async (t) => {
    const searchPath = process.env.PATH;
    assert.ok(searchPath, "Windows PATH required");
    const directory = await mkdtemp(
      join(tmpdir(), "agentics-provider-descendant-"),
    );
    const worker = fileURLToPath(
      new URL(
        "../process/testing/provider-cancel-descendant-worker.ts",
        import.meta.url,
      ),
    );
    const approved = new Set([
      "SYSTEMROOT",
      "WINDIR",
      "PSMODULEANALYSISCACHEPATH",
      "PATHEXT",
      "COMSPEC",
      "HOME",
      "USERPROFILE",
    ]);
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] =>
          approved.has(entry[0].toUpperCase()) && entry[1] !== undefined,
      ),
    );
    let frame: Frame | undefined;
    const result = await withWindowsContainment(
      {
        command: process.execPath,
        args: [worker, directory],
        cwd: directory,
        env: { ...env, Path: searchPath, TEMP: directory, TMP: directory },
        timeoutMs: 55_000,
        observationTimeoutMs: 52_000,
      },
      async (control) => {
        const hello = (await control.nextFrame()) as Frame;
        assert.equal(hello.phase, "worker");
        const baseline = await control.snapshot();
        assert.ok(baseline.some((member) => member.pid === hello.pid));
        await control.send('{"op":"run"}');
        frame = (await control.nextFrame()) as Frame;
        const identity = (member: (typeof baseline)[number]) =>
          `${member.pid}:${member.creationTime}`;
        const original = new Set(baseline.map(identity));
        // Preserve the pre-teardown census. An assertion in this callback
        // would be reduced to OBSERVATION_FAILED and hide the member identity.
        return JSON.stringify(
          (await control.snapshot()).filter(
            (member) => !original.has(identity(member)),
          ),
        );
      },
    );
    try {
      for (const detail of frame?.diagnostics ?? []) t.diagnostic(detail);
      assert.equal(
        frame?.phase,
        "done",
        frame?.message ?? "Windows descendant worker did not complete",
      );
      assert.deepEqual(result.startupError, undefined);
      assert.deepEqual(result.observationError, undefined);
      assert.deepEqual(
        result.observation,
        [],
        "provider left new outer Job members before teardown",
      );
      assert.deepEqual(result.snapshotError, undefined);
      assert.deepEqual(result.checkpointError, undefined);
      assert.equal(result.cleanup.confirmedEmpty, true);
      assert.deepEqual(result.cleanup.errors, []);
    } finally {
      if (result.cleanup.confirmedEmpty)
        await rm(directory, { recursive: true, force: true });
    }
  },
);
