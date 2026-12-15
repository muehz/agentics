import assert from "node:assert/strict";
import { test } from "node:test";
import type { ManagedResult } from "../process/types.ts";
import {
  probeCopilotVersion,
  versionProbeTimeout,
  type ProbeOperations,
} from "./probe.ts";

const versionLine = "GitHub Copilot CLI 1.2.3";
const live = new AbortController().signal;

function managedResult(overrides: Partial<ManagedResult>): ManagedResult {
  return {
    exitCode: 0,
    signal: null,
    timedOut: false,
    cancelled: false,
    stopped: false,
    outputLimit: false,
    pipeTimeout: false,
    cleanupTimedOut: false,
    errors: [],
    captured: {
      stdout: Buffer.from(`${versionLine}\n`),
      stderr: Buffer.alloc(0),
    },
    launcherPid: 4242,
    targetPid: 4243,
    ...overrides,
  };
}

function operations(
  result: ManagedResult,
  platform: NodeJS.Platform,
): ProbeOperations {
  return {
    platform,
    lookPath: () => "/opt/fixture/copilot",
    runManaged: async () => result,
  };
}

function probe(
  overrides: Partial<ManagedResult>,
  signal = live,
  platform: NodeJS.Platform = "linux",
): Promise<string> {
  return probeCopilotVersion(
    {},
    signal,
    versionProbeTimeout,
    operations(managedResult(overrides), platform),
  );
}

function diagnostic(text: string): { message: string } {
  return { message: `copilot --version: ${text} (stderr: "")` };
}

test("stopped has its own line and otherwise unexplained outcomes use the fallback", async () => {
  await assert.rejects(
    probe({ stopped: true }),
    diagnostic("managed command stopped"),
  );
  for (const result of [
    { pipeTimeout: true },
    { cleanupTimedOut: true },
    { exitCode: null },
  ]) {
    await assert.rejects(
      probe(result),
      diagnostic("managed command wait failed"),
    );
  }
});

test("deadline and cancellation take precedence over the output limit", async () => {
  await assert.rejects(
    probe({ timedOut: true, outputLimit: true }),
    diagnostic("context deadline exceeded"),
  );
  await assert.rejects(
    probe({ cancelled: true, outputLimit: true }),
    diagnostic("context canceled"),
  );
});

test("a terminal observation precedes rendered errors and the stopped line", async () => {
  await assert.rejects(
    probe({ exitCode: 7, errors: ["x"], stopped: true }),
    diagnostic(
      "managed command wait failed\nexit status 7\nx\nmanaged command stopped",
    ),
  );
});

test("the caller's reason applies only when both the cancelled flag and aborted signal are present", async () => {
  const ended = AbortSignal.abort(new Error("caller ended"));
  await assert.rejects(
    probe({ exitCode: 7 }, ended),
    diagnostic("managed command wait failed\nexit status 7"),
  );
  assert.equal(await probe({}, ended), versionLine);
  await assert.rejects(
    probe({ cancelled: true, errors: ["a"], errorCauses: [undefined] }),
    diagnostic("context canceled\na"),
  );
});

test("only the first rendered entry with the caller's recorded reason is removed", async () => {
  const reason = new Error("caller ended");
  const other = new Error("other");
  const ended = AbortSignal.abort(reason);
  const result = { cancelled: true, exitCode: 7, errors: ["a", "b"] };
  const prefix =
    "context canceled\ncaller ended\nmanaged command wait failed\nexit status 7";
  await assert.rejects(probe(result, ended), diagnostic(`${prefix}\na\nb`));
  await assert.rejects(
    probe({ ...result, errorCauses: [other] }, ended),
    diagnostic(`${prefix}\na\nb`),
  );
  await assert.rejects(
    probe(
      {
        ...result,
        errorCauses: [reason, reason, other],
        errors: ["rr", "rr", "z"],
      },
      ended,
    ),
    diagnostic(`${prefix}\nrr\nz`),
  );
});

test("a rendered error fails the probe even with an empty cause list and exit zero", async () => {
  await assert.rejects(
    probe({ errors: ["x"], errorCauses: [] }),
    diagnostic("x"),
  );
});

test("a negative exit code uses decimal on Windows and Linux", async () => {
  for (const platform of ["win32", "linux"] as const) {
    await assert.rejects(
      probe({ exitCode: -1 }, live, platform),
      diagnostic("managed command wait failed\nexit status -1"),
    );
  }
});
