import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  createDarwinNative,
  type DarwinEvent,
  type DarwinProcessOps,
} from "./posix-darwin-native.ts";
import { PosixProcessIdentityError } from "./posix-native.ts";
import type { ManagedExit, ManagedSpec } from "./types.ts";

const abi = JSON.parse(
  readFileSync(new URL("./vectors/darwin-x64.json", import.meta.url), "utf8"),
);
const c = abi.constants;
const spec: ManagedSpec = {
  command: "/fake/target",
  args: [],
  cwd: "/fake",
  env: {},
  stdout: { file: 17 },
  stderr: { file: 18 },
  timeoutMs: 100,
  cleanupTimeoutMs: 30,
};
const terminal: ManagedExit = { exitCode: 23, signal: null };
const errno = (code: string, n: number) =>
  Object.assign(new Error(code), { code, errno: n });

function fixture() {
  const calls: unknown[][] = [];
  const exitEvent: DarwinEvent = {
    ident: 101,
    filter: c.eventProcessFilter,
    flags: 0,
    fflags: c.noteExit | c.noteExitStatus,
    data: 0,
  };
  const state = {
    events: [exitEvent],
    info: { pid: 101, code: c.childExited, status: 23 },
    registerError: undefined as Error | undefined,
    pollError: undefined as Error | undefined,
    waitError: undefined as Error | undefined,
    spawnError: undefined as Error | undefined,
  };
  const ops: DarwinProcessOps = {
    kqueue() {
      calls.push(["kqueue"]);
      return 41;
    },
    cloexec(fd) {
      calls.push(["cloexec", fd]);
    },
    close(fd) {
      calls.push(["close", fd]);
    },
    spawn(s, io) {
      calls.push(["spawn", s, io]);
      if (state.spawnError) throw state.spawnError;
      return { pid: 101, setupErrors: [], readFds: { stdout: 51 } };
    },
    register(fd, event) {
      calls.push(["register", fd, event]);
      if (state.registerError) throw state.registerError;
      return 0;
    },
    poll(fd) {
      calls.push(["poll", fd]);
      if (state.pollError) throw state.pollError;
      return state.events;
    },
    waitid(pid, options) {
      calls.push(["waitid", pid, options]);
      if (state.waitError) throw state.waitError;
      return state.info;
    },
    waitpid(pid) {
      calls.push(["waitpid", pid]);
      return terminal;
    },
    killGroup(pid) {
      calls.push(["killGroup", pid]);
    },
  };
  return {
    state,
    calls,
    ops,
    start() {
      const native = createDarwinNative(ops);
      const started = native.spawnFiles(spec, { stdout: "pipe", stderr: 18 });
      return { native, started };
    },
  };
}

test("Darwin kqueue is CLOEXEC before spawn; registration uses Go flags and parent owns reader", () => {
  const f = fixture();
  const { started } = f.start();
  assert.deepEqual(f.calls.slice(0, 2), [["kqueue"], ["cloexec", 41]]);
  assert.equal(f.calls[2]?.[0], "spawn");
  assert.deepEqual(f.calls[3], [
    "register",
    41,
    {
      ident: 101,
      filter: c.eventProcessFilter,
      flags: c.eventAdd | c.eventEnable | c.eventOneShot,
      fflags: c.noteExit | c.noteExitStatus,
      data: 0,
    },
  ]);
  assert.deepEqual(started.readFds, { stdout: 51 });
  assert.ok(!f.calls.some((x) => x[0] === "close" && x[1] === 51));
});

for (const hint of ["event", "ESRCH"] as const) {
  // oracle: TestDarwinExitObservedBeforeWait (event scenario)
  // oracle: TestDarwinRapidExitRegistrationESRCH (ESRCH scenario)
  test(`${hint} is a hint; waitid supplies real nonzero status and remains non-reaping`, () => {
    const f = fixture();
    if (hint === "ESRCH")
      f.state.registerError = errno("ESRCH", c.errnoNoProcess);
    const { native } = f.start();
    assert.deepEqual(native.observe(101), terminal);
    assert.deepEqual(
      f.calls.filter((x) => x[0] === "waitid"),
      [["waitid", 101, c.waitExited | c.waitNoHang | c.waitNoWait]],
    );
    assert.ok(!f.calls.some((x) => x[0] === "waitpid"));
    f.state.events = [];
    assert.deepEqual(
      native.observe(101),
      terminal,
      "one-shot readiness was forgotten",
    );
  });
  test(`negative: ${hint} and si_pid zero stay pending without fabricated success`, () => {
    const f = fixture();
    if (hint === "ESRCH")
      f.state.registerError = errno("ESRCH", c.errnoNoProcess);
    f.state.info.pid = 0;
    const { native } = f.start();
    assert.equal(native.observe(101), undefined);
    f.state.events = [];
    f.state.info.pid = 101;
    assert.deepEqual(
      native.observe(101),
      terminal,
      "hint must survive pending waitid",
    );
  });
}

// oracle: TestDarwinStoppedChildDoesNotReportExit
test("negative: absent event does not query waitid", () => {
  const f = fixture();
  f.state.events = [];
  const { native } = f.start();
  assert.equal(native.observe(101), undefined);
  assert.ok(!f.calls.some((x) => x[0] === "waitid"));
});
for (const boundary of ["pollError", "waitError"] as const) {
  test(`negative: EINTR at ${boundary} preserves readiness and exact ownership`, () => {
    const f = fixture();
    f.state[boundary] = errno("EINTR", c.errnoInterrupted);
    const { native } = f.start();
    try {
      assert.equal(native.observe(101), undefined);
    } catch (error) {
      assert.equal((error as { errno: number }).errno, c.errnoInterrupted);
    }
    f.state[boundary] = undefined;
    assert.deepEqual(native.observe(101), terminal);
    native.signalGroup(101);
    assert.deepEqual(native.reap(101), terminal);
    assert.deepEqual(
      f.calls.filter((x) =>
        ["killGroup", "waitpid", "close"].includes(String(x[0])),
      ),
      [
        ["killGroup", 101],
        ["waitpid", 101],
        ["close", 41],
      ],
    );
  });
}
for (const info of [
  { pid: 102, code: 1, status: 23 },
  { pid: 101, code: 99, status: 23 },
]) {
  test(`negative: invalid waitid identity or terminal code ${JSON.stringify(info)}`, () => {
    const f = fixture();
    f.state.info = info;
    const { native } = f.start();
    assert.throws(
      () => native.observe(101),
      info.pid !== 101 ? PosixProcessIdentityError : /terminal|code|status/i,
    );
    if (info.pid === 101) {
      native.signalGroup(101);
      native.reap(101);
      assert.ok(
        f.calls.some((x) => x[0] === "killGroup"),
        "presentation failure surrendered authority",
      );
    }
  });
}
for (const change of [
  { ident: 102 },
  { filter: 0 },
  { fflags: 0 },
  { flags: c.eventError, data: 1 },
]) {
  test(`negative: invalid event never becomes a status ${JSON.stringify(change)}`, () => {
    const f = fixture();
    Object.assign(f.state.events[0]!, change);
    const { native } = f.start();
    assert.throws(() => native.observe(101), /kqueue|event/i);
    assert.ok(!f.calls.some((x) => x[0] === "waitid"));
    native.signalGroup(101);
    native.reap(101);
    assert.ok(f.calls.some((x) => x[0] === "killGroup"));
  });
}
test("negative: ECHILD closes observer once and permanently revokes signaling", () => {
  const f = fixture();
  f.state.waitError = errno("ECHILD", c.errnoNoChild);
  const { native } = f.start();
  assert.throws(() => native.observe(101), PosixProcessIdentityError);
  assert.throws(() => native.signalGroup(101), PosixProcessIdentityError);
  assert.throws(() => native.reap(101), PosixProcessIdentityError);
  assert.deepEqual(
    f.calls.filter((x) => x[0] === "close"),
    [["close", 41]],
  );
  assert.ok(!f.calls.some((x) => x[0] === "killGroup" || x[0] === "waitpid"));
});
test("signal precedes exact-child reap; observer closes once and reaped PID cannot signal", () => {
  const f = fixture();
  const { native } = f.start();
  assert.deepEqual(native.observe(101), terminal);
  native.signalGroup(101);
  assert.deepEqual(native.reap(101), terminal);
  assert.throws(() => native.signalGroup(101), PosixProcessIdentityError);
  assert.deepEqual(
    f.calls.filter((x) =>
      ["killGroup", "waitpid", "close"].includes(String(x[0])),
    ),
    [
      ["killGroup", 101],
      ["waitpid", 101],
      ["close", 41],
    ],
  );
});
test("negative: failed spawn closes kqueue once and never signals a cached PID", () => {
  const f = fixture();
  const failure = new Error("spawn sentinel");
  f.state.spawnError = failure;
  assert.throws(
    () => f.start(),
    (error) => error === failure,
  );
  assert.deepEqual(
    f.calls.filter((x) => x[0] === "close"),
    [["close", 41]],
  );
  assert.ok(!f.calls.some((x) => x[0] === "killGroup"));
});

for (const [code, status, expected] of [
  [c.childExited, 255, { exitCode: 255, signal: null }],
  [c.childKilled, 15, { exitCode: null, signal: "SIGTERM" }],
  [c.childDumped, 11, { exitCode: null, signal: "SIGSEGV" }],
] as const) {
  test(`waitid terminal decoding code=${code} status=${status} ignores event data`, () => {
    const f = fixture();
    f.state.info = { pid: 101, code, status };
    f.state.events[0]!.data = 999;
    const { native } = f.start();
    assert.deepEqual(native.observe(101), expected);
  });
}
// oracle: TestObservationRegistrationFailure
test("negative: failed registration retains owned group cleanup before exact-child reap", () => {
  const f = fixture();
  const failure = errno("registration failure", 22);
  f.state.registerError = failure;
  const { native, started } = f.start();
  assert.ok(
    started.setupErrors.includes(failure),
    "spawned child must remain available for cleanup",
  );
  native.signalGroup(101);
  native.reap(101);
  assert.deepEqual(
    f.calls.filter((x) =>
      ["killGroup", "waitpid", "close"].includes(String(x[0])),
    ),
    [
      ["killGroup", 101],
      ["waitpid", 101],
      ["close", 41],
    ],
  );
});
test("negative: CLOEXEC failure closes kqueue without starting child", () => {
  const f = fixture();
  const failure = new Error("fcntl sentinel");
  f.ops.cloexec = () => {
    throw failure;
  };
  assert.throws(
    () => f.start(),
    (error) => error === failure,
  );
  assert.deepEqual(f.calls, [["kqueue"], ["close", 41]]);
});
test("negative: reap EINTR retains observer and ownership until successful exact reap", () => {
  const f = fixture();
  const { native } = f.start();
  native.observe(101);
  native.signalGroup(101);
  f.ops.waitpid = () => {
    throw errno("EINTR", c.errnoInterrupted);
  };
  try {
    assert.equal(native.reap(101), undefined);
  } catch (error) {
    assert.equal((error as { errno: number }).errno, c.errnoInterrupted);
  }
  assert.ok(!f.calls.some((x) => x[0] === "close"));
  f.ops.waitpid = (pid) => {
    f.calls.push(["waitpid", pid]);
    return terminal;
  };
  assert.deepEqual(native.reap(101), terminal);
  assert.deepEqual(
    f.calls.filter((x) => x[0] === "close"),
    [["close", 41]],
  );
});
