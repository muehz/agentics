import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createDarwinNative,
  type DarwinProcessOps,
} from "./posix-darwin-native.ts";
import type { ManagedSpec } from "./types.ts";

const spec: ManagedSpec = {
  command: "/fake",
  args: [],
  cwd: "/fake",
  env: {},
  stdout: { file: 17 },
  stderr: { file: 18 },
  timeoutMs: 1000,
  cleanupTimeoutMs: 50,
};
function fixture() {
  const calls: string[] = [];
  const ops: DarwinProcessOps = {
    kqueue: () => 41,
    cloexec() {},
    close() {
      calls.push("close");
    },
    spawn: () => ({ pid: 101, setupErrors: [] }),
    register: () => 0,
    poll: () => [
      { ident: 101, filter: -5, flags: 0, fflags: 2147483648, data: 0 },
    ],
    waitid: () => ({ pid: 101, code: 1, status: 23 }),
    waitpid: () => {
      calls.push("reap");
      return { exitCode: 23, signal: null };
    },
    killGroup() {
      calls.push("signal");
    },
  };
  return { ops, calls };
}
// oracle: TestObserverRegistrationFailureOwnsCleanup
test("negative: registration failure remains an observation error so adapter cleanup can reap without a hint", () => {
  const f = fixture();
  const failure = new Error("register sentinel");
  f.ops.register = () => {
    throw failure;
  };
  f.ops.poll = () => {
    throw new Error("unregistered queue was polled");
  };
  const native = createDarwinNative(f.ops);
  const started = native.spawnFiles(spec, { stdout: 17, stderr: 18 });
  assert.deepEqual(started.setupErrors, [failure]);
  assert.throws(
    () => native.observe(101),
    (error) => error === failure,
  );
  native.signalGroup(101);
  assert.deepEqual(native.reap(101), { exitCode: 23, signal: null });
  assert.deepEqual(f.calls, ["signal", "reap", "close"]);
});
test("negative: ECHILD at exact reap closes observer and forbids any later group signal", () => {
  const f = fixture();
  f.ops.waitpid = () => {
    throw Object.assign(new Error("ECHILD"), { errno: 10 });
  };
  const native = createDarwinNative(f.ops);
  native.spawnFiles(spec, { stdout: 17, stderr: 18 });
  native.signalGroup(101);
  assert.throws(() => native.reap(101), /identity lost/);
  assert.throws(() => native.signalGroup(101), /ownership/);
  assert.deepEqual(f.calls, ["signal", "close"]);
});
test("negative: zombie classification cannot use reaped native authority", async () => {
  const f = fixture();
  let psCalls = 0;
  const native = createDarwinNative(f.ops, {
    now: () => 1000,
    env: [],
    async run(request) {
      psCalls++;
      request.stdout(Buffer.from("101 101 Z"));
      return {};
    },
  });
  native.spawnFiles(spec, { stdout: 17, stderr: 18 });
  const error = Object.assign(new Error("EPERM"), { code: "EPERM", errno: 1 });
  assert.equal(
    await native.classifyGroupSignal!(error, 101, {
      naturalExit: true,
      deadlineMs: 1500,
    }),
    true,
  );
  native.signalGroup(101);
  native.reap(101);
  assert.equal(
    await native.classifyGroupSignal!(error, 101, {
      naturalExit: true,
      deadlineMs: 1500,
    }),
    false,
  );
  assert.equal(psCalls, 1);
});
