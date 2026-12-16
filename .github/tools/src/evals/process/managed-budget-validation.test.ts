import assert from "node:assert/strict";
import { test } from "node:test";
import { startManaged } from "./managed.ts";
import type { ManagedSpec } from "./types.ts";

const specification = (timeoutMs: number): ManagedSpec => ({
  command: "injected-only",
  args: [],
  cwd: "/unused",
  env: {},
  stdout: { file: 17 },
  stderr: { file: 18 },
  timeoutMs,
  cleanupTimeoutMs: 30,
});
for (const timeout of [NaN, Infinity, -Infinity, 0, -1]) {
  test(`defined execution budget ${timeout} preserves direct semantics`, async () => {
    let launches = 0;
    let launchAborted = false;
    const result = await startManaged(specification(timeout), {
      launch: async (_spec, _stdio, signal) => {
        launches++;
        launchAborted = signal!.aborted;
        return {
          pid: 101,
          launcherPid: 102,
          targetPid: 103,
          exit: Promise.resolve({ exitCode: 0, signal: null }),
          killTree: async () => {},
          stdout: null,
          stderr: null,
        };
      },
    }).wait();
    if (Number.isFinite(timeout)) {
      assert.equal(result.timedOut, true);
      assert.equal(launches, 1);
      assert.equal(launchAborted, true);
      assert.deepEqual(result.errors, []);
    } else {
      assert.equal(
        launches,
        0,
        "nonfinite budgets must fail before adapter allocation",
      );
      assert.deepEqual(result.errors, ["execution deadline must be finite"]);
      assert.ok(result.errorCauses?.[0] instanceof Error);
    }
  });
}
