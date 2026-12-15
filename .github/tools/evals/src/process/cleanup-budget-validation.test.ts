import assert from "node:assert/strict";
import { test } from "node:test";
import { startManaged } from "./managed.ts";
import { posixNative } from "./posix-native.ts";
import { createDarwinLibcOps } from "./darwin-libc.ts";
import type { ManagedSpec } from "./types.ts";

const specification = (cleanupTimeoutMs: number): ManagedSpec => ({
  command: "/injected-only",
  args: [],
  cwd: "/unused",
  env: {},
  stdout: { capture: 100 },
  stderr: { capture: 100 },
  cleanupTimeoutMs,
});

for (const budget of [NaN, Infinity, -Infinity, 0, -1]) {
  // oracle: TestStartRejectsUnsafeLifecycleAndStreams (nonpositive cleanup timeout case)
  test(`invalid cleanup budget ${budget} never allocates an adapter`, async () => {
    let launches = 0;
    const result = await startManaged(specification(budget), {
      launch: async () => {
        launches++;
        return {
          pid: 1,
          launcherPid: 1,
          targetPid: 1,
          exit: Promise.resolve({ exitCode: 0, signal: null }),
          stdout: null,
          stderr: null,
          killTree: async () => {},
        };
      },
    }).wait();
    assert.equal(
      launches,
      0,
      "invalid cleanup deadline must fail before adapter allocation",
    );
    assert.deepEqual(result.errors, [
      "cleanup deadline must be positive and finite",
    ]);
    assert.equal(result.exitCode, null);
  });
  test(`POSIX entry refuses cleanup budget ${budget} before native loading`, () => {
    assert.throws(
      () =>
        posixNative(specification(budget), { stdout: "pipe", stderr: "pipe" }),
      /^Error: cleanup deadline must be positive and finite$/,
    );
  });
  for (const arch of ["x64", "arm64"]) {
    test(`Darwin ${arch} direct spawn refuses cleanup budget ${budget} before native allocation`, () => {
      let calls = 0;
      const ops = createDarwinLibcOps(
        {
          func: () => () => {
            calls++;
            throw new Error("native allocation reached");
          },
        },
        {
          address: () => 8n,
          errno: () => 5,
          sizeof: (type) => (type === "void *" ? 8 : 4),
          alignof: (type) => (type === "void *" ? 8 : 4),
        },
        arch,
      );
      assert.throws(
        () =>
          ops.spawn(specification(budget), { stdout: "pipe", stderr: "pipe" }),
        /^Error: cleanup deadline must be positive and finite$/,
      );
      assert.equal(calls, 0);
    });
  }
}
