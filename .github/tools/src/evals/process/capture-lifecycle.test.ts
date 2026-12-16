import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { setImmediate as turn } from "node:timers/promises";
import { test } from "node:test";
import { startManaged } from "./managed.ts";
import type { ManagedExit, ManagedSpec, PlatformAdapter } from "./types.ts";

const spec: ManagedSpec = {
  command: "fake-command",
  args: [],
  cwd: "/fake-working-directory",
  env: {},
  stdout: { capture: 100 },
  stderr: { file: 18 },
  timeoutMs: 500,
  cleanupTimeoutMs: 60,
};

function adapter(stdout: PassThrough, exit: Promise<ManagedExit>) {
  let kills = 0;
  return {
    adapter: {
      async launch() {
        return {
          pid: 101,
          launcherPid: 102,
          targetPid: 103,
          exit,
          async killTree() {
            kills++;
          },
          stdout,
          stderr: null,
        };
      },
    } satisfies PlatformAdapter,
    kills: () => kills,
  };
}

test("negative: pre-destroyed capture pipe reports incomplete EOF", async () => {
  const stdout = new PassThrough();
  stdout.destroy();
  await turn();
  assert.equal(stdout.destroyed, true);
  assert.equal(stdout.readableEnded, false);
  assert.equal(stdout.errored, null);
  const f = adapter(stdout, Promise.resolve({ exitCode: 0, signal: null }));
  try {
    const result = await startManaged(spec, f.adapter).wait();
    assert.ok(
      result.errors.includes("capture stream closed before EOF"),
      "pre-destroyed incomplete capture pipe silently succeeded",
    );
    assert.equal(result.exitCode, 0);
    assert.equal(f.kills(), 1);
  } finally {
    stdout.destroy();
  }
});

test("negative: capture read failure destroys its pipe without waiting for close", async () => {
  const stdout = new PassThrough({
    autoDestroy: false,
    destroy(_error, _callback) {},
  });
  let resolveExit!: (value: ManagedExit) => void;
  const exit = new Promise<ManagedExit>((resolve) => {
    resolveExit = resolve;
  });
  const f = adapter(stdout, exit);
  const command = startManaged(spec, f.adapter);
  try {
    await turn();
    stdout.write("prefix");
    stdout.emit("error", new Error("original capture read error"));
    const started = performance.now();
    resolveExit({ exitCode: 0, signal: null });
    const result = await command.wait();
    assert.equal(
      stdout.destroyed,
      true,
      "failed capture pipe remained owned and undestroyed",
    );
    assert.deepEqual(result.errors, ["original capture read error"]);
    assert.deepEqual(result.captured.stdout, Buffer.from("prefix"));
    assert.equal(result.cleanupTimedOut, false);
    assert.ok(
      performance.now() - started < 400,
      "read-error close stalled result",
    );
    assert.equal(f.kills(), 1);
  } finally {
    resolveExit({ exitCode: 0, signal: null });
    stdout.destroy();
    await command.wait();
  }
});
