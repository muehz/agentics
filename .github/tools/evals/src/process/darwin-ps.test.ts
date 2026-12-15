import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { createDarwinPsRunner, type PsRuntime } from "./darwin-ps.ts";
import type { DarwinPsRequest } from "./darwin-zombies.ts";

function fixture() {
  const child = Object.assign(new EventEmitter(), {
    pid: 101 as number | undefined,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill(_signal: "SIGKILL") {
      kills++;
      if (killError) throw killError;
      return killResult;
    },
  });
  let now = 1000,
    kills = 0,
    spawns = 0,
    killResult = true;
  let killError: Error | undefined;
  const timers: { due: number; cancelled: boolean; callback: () => void }[] =
    [];
  const stdout: Buffer[] = [],
    stderr: Buffer[] = [];
  const request: DarwinPsRequest = {
    command: "/bin/ps",
    args: ["-g", "101", "-o", "pid=,pgid=,stat="],
    env: ["LC_ALL=C"],
    deadlineMs: 1150,
    cleanupDeadlineMs: 1250,
    stdout: (chunk) => stdout.push(Buffer.from(chunk)),
    stderr: (chunk) => stderr.push(Buffer.from(chunk)),
  };
  const runtime: PsRuntime = {
    now: () => now,
    spawn(received) {
      assert.equal(received, request);
      spawns++;
      return child;
    },
    schedule(callback, milliseconds) {
      const timer = { due: now + milliseconds, cancelled: false, callback };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  };
  const run = createDarwinPsRunner(runtime);
  return {
    child,
    request,
    runtime,
    run,
    stdout,
    stderr,
    kills: () => kills,
    spawns: () => spawns,
    killResult(value: boolean) {
      killResult = value;
    },
    killError(error: Error) {
      killError = error;
    },
    advance(target: number) {
      while (true) {
        const timer = timers
          .filter((timer) => !timer.cancelled && timer.due <= target)
          .sort((a, b) => a.due - b.due)[0];
        if (!timer) break;
        now = timer.due;
        timer.cancelled = true;
        timer.callback();
      }
      now = target;
    },
  };
}

test("ps runner drains both pipes and confirms exit plus close without termination", async () => {
  const f = fixture();
  const pending = f.run(f.request);
  f.child.emit("spawn");
  f.child.stdout.write("101 101 Z\n");
  f.child.stderr.write("diagnostic");
  f.child.emit("exit", 0, null);
  let settled = false;
  void pending.then(() => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, false, "process exit did not prove capture closure");
  f.child.emit("close", 0, null);
  assert.deepEqual(await pending, {});
  assert.equal(Buffer.concat(f.stdout).toString(), "101 101 Z\n");
  assert.equal(Buffer.concat(f.stderr).toString(), "diagnostic");
  f.advance(2000);
  assert.equal(f.kills(), 0);
});
test("negative: ps deadline kills only its retained handle once and bounds all resource waiting", async () => {
  const f = fixture();
  const pending = f.run(f.request);
  f.child.emit("spawn");
  f.advance(1150);
  assert.equal(f.kills(), 1);
  let settled = false;
  void pending.then(() => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, false);
  f.advance(1250);
  const result = await pending;
  assert.match(
    result.error!.message,
    /deadline exceeded.*retained child handle/,
  );
  assert.equal(f.child.stdout.destroyed, true);
  assert.equal(f.child.stderr.destroyed, true);
  assert.equal(f.kills(), 1);
  assert.equal(f.spawns(), 1);
  f.child.emit("error", new Error("late error"));
  f.child.emit("exit", null, "SIGKILL");
  f.child.emit("close", null, "SIGKILL");
  f.advance(5000);
  assert.equal(f.kills(), 1);
});
test("negative: early ps exit with held pipes is bounded by the same cleanup deadline", async () => {
  const f = fixture();
  const pending = f.run(f.request);
  f.child.emit("spawn");
  f.child.emit("exit", 0, null);
  f.advance(1100);
  const result = await pending;
  assert.match(result.error!.message, /capture cleanup timed out/);
  assert.doesNotMatch(result.error!.message, /deadline exceeded/);
  assert.equal(
    f.kills(),
    0,
    "already exited handle must not signal its former PID",
  );
  f.child.emit("close", 0, null);
});
test("negative: primary ps process error precedes termination and cleanup failures", async () => {
  const f = fixture();
  const primary = new Error("primary operation sentinel"),
    kill = new Error("termination sentinel");
  f.killError(kill);
  const pending = f.run(f.request);
  f.child.emit("spawn");
  f.child.emit("error", primary);
  f.advance(1250);
  const result = await pending;
  assert.ok(result.error instanceof AggregateError);
  assert.equal(result.error.errors[0], primary);
  assert.equal(result.error.errors[1], kill);
  assert.match(String(result.error.errors[2]), /retained child handle/);
  assert.equal(f.kills(), 1);
  f.child.emit("exit", 1, null);
  f.child.emit("close", 1, null);
});
test("negative: failed ps spawn is not signaled or mistaken for successful exit", async () => {
  const f = fixture();
  f.child.pid = undefined;
  const primary = new Error("spawn ENOENT");
  const pending = f.run(f.request);
  f.child.emit("error", primary);
  f.child.emit("close", null, null);
  assert.equal((await pending).error, primary);
  f.advance(2000);
  assert.equal(f.kills(), 0);
});
test("negative: synchronous spawn failure and expired deadline acquire no child", async () => {
  const f = fixture();
  const primary = new Error("synchronous spawn failure");
  f.runtime.spawn = () => {
    throw primary;
  };
  assert.equal((await f.run(f.request)).error, primary);
  f.advance(1200);
  const expired = await f.run(f.request);
  assert.match(expired.error!.message, /deadline/);
  assert.equal(f.spawns(), 0);
});
test("negative: stream and callback errors terminate the owned handle without losing the cause", async () => {
  for (const callback of [false, true]) {
    const f = fixture();
    const primary = new Error("stream sentinel");
    if (callback)
      f.request.stdout = () => {
        throw primary;
      };
    const pending = f.run(f.request);
    f.child.emit("spawn");
    if (callback) f.child.stdout.write("x");
    else f.child.stdout.emit("error", primary);
    assert.equal(f.kills(), 1);
    f.child.emit("exit", null, "SIGKILL");
    f.child.emit("close", null, "SIGKILL");
    assert.equal((await pending).error, primary);
  }
});
test("negative: unsuccessful handle termination retains ownership through bounded return", async () => {
  const f = fixture();
  f.killResult(false);
  const pending = f.run(f.request);
  f.child.emit("spawn");
  f.advance(1250);
  assert.match(
    (await pending).error!.message,
    /termination unconfirmed.*retained child handle/,
  );
  assert.ok(f.child.listenerCount("exit") > 0);
  assert.ok(f.child.listenerCount("error") > 0);
  f.child.emit("exit", null, "SIGKILL");
  f.child.emit("close", null, "SIGKILL");
});
