import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { closeSync, fstatSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createDarwinLibcOps,
  type DarwinLibc,
  type DarwinMemory,
} from "./darwin-libc.ts";
import type { ManagedSpec } from "./types.ts";

const spec: ManagedSpec = {
  command: "/fake/exe",
  args: ["literal space"],
  cwd: "/fake/cwd",
  env: { ONLY: "a=b" },
  stdout: { capture: 100 },
  stderr: { capture: 100 },
  timeoutMs: 1000,
  cleanupTimeoutMs: 100,
};
let scratch: string;
let borrowedOutput: number;
beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "agentics-darwin-binding-fds-"));
  borrowedOutput = openSync(path.join(scratch, "output"), "w+");
  spec.stderr = { file: borrowedOutput };
});
afterEach(() => {
  closeSync(borrowedOutput);
  rmSync(scratch, { recursive: true });
});
function fixture(arch = "x64") {
  const calls: { name: string; args: any[] }[] = [];
  const declarations: string[] = [];
  const failures = new Map<string, number>();
  let next = 60;
  let currentErrno = 5;
  let failAllocation = false;
  let errnoReads = 0;
  const memory: DarwinMemory = {
    address() {
      if (failAllocation) throw new Error("allocation sentinel");
      return 8n;
    },
    errno() {
      errnoReads++;
      return currentErrno;
    },
    sizeof: (type) => (type === "void *" ? 8 : 4),
    alignof: (type) => (type === "void *" ? 8 : 4),
  };
  const libc: DarwinLibc = {
    func(signature) {
      declarations.push(signature);
      const name = signature.match(/\b([a-z_0-9]+)\(/)![1]!;
      return (...args: any[]) => {
        calls.push({ name, args });
        if (failures.has(name)) {
          const value = failures.get(name)!;
          if (name.startsWith("posix_spawn")) return value;
          currentErrno = value;
          return -1;
        }
        if (
          name === "posix_spawnattr_init" ||
          name === "posix_spawn_file_actions_init"
        ) {
          assert.equal(
            args[0].length,
            8,
            "opaque object must be a pointer-sized slot",
          );
          assert.equal(args[0].readBigUInt64LE(), 0n);
          args[0].writeBigUInt64LE(0x1234n);
        }
        if (
          name === "posix_spawnattr_destroy" ||
          name === "posix_spawn_file_actions_destroy"
        )
          assert.equal(args[0].readBigUInt64LE(), 0x1234n);
        if (name === "posix_spawn") {
          assert.equal(args[2].readBigUInt64LE(), 0x1234n);
          assert.equal(args[3].readBigUInt64LE(), 0x1234n);
          args[0].writeInt32LE(101);
        }
        if (name === "pipe") {
          args[0].writeInt32LE(next++);
          args[0].writeInt32LE(next++, 4);
        }
        if (name === "open") return next++;
        if (name === "fcntl" && args[1] === 67) return next++;
        if (name === "kqueue") return 41;
        if (name === "waitid") {
          args[2].writeInt32LE(101, 12);
          args[2].writeInt32LE(1, 8);
          args[2].writeInt32LE(23, 20);
        }
        if (name === "waitpid") {
          args[1].writeInt32LE(23 << 8);
          return 101;
        }
        return 0;
      };
    },
  };
  const ops = createDarwinLibcOps(libc, memory, arch);
  return {
    ops,
    calls,
    declarations,
    failures,
    memory,
    libc,
    errnoReads: () => errnoReads,
    failAllocation() {
      failAllocation = true;
    },
    spawn() {
      return ops.spawn(spec, { stdout: "pipe", stderr: borrowedOutput });
    },
  };
}

for (const arch of ["x64", "arm64"]) {
  test(`Darwin ${arch} validates all borrowed fds then duplicates stdin first with typed minimum three`, () => {
    const input = openSync(path.join(scratch, "input"), "w+");
    try {
      const f = fixture(arch);
      const started = f.ops.spawn(
        { ...spec, stdin: { file: input }, stdout: { file: borrowedOutput } },
        { stdout: borrowedOutput, stderr: borrowedOutput },
      );
      const descriptors = f.calls.filter((call) => call.name === "fcntl");
      assert.deepEqual(
        descriptors.slice(0, 3).map((call) => call.args),
        [input, borrowedOutput, borrowedOutput].map((fd) => [fd, 1, "int", 0]),
      );
      const duplicates = descriptors.filter((call) => call.args[1] === 67);
      assert.deepEqual(
        duplicates.map((call) => call.args),
        [input, borrowedOutput, borrowedOutput].map((fd) => [fd, 67, "int", 3]),
      );
      const firstAllocation = f.calls.findIndex(
        (call) =>
          call.name === "open" ||
          call.name === "pipe" ||
          (call.name === "fcntl" && call.args[1] === 67),
      );
      for (const validation of descriptors.slice(0, 3))
        assert.ok(f.calls.indexOf(validation) < firstAllocation);
      assert.ok(
        !f.calls.some((call) => call.name === "open" || call.name === "pipe"),
      );
      const closed = f.calls
        .filter((call) => call.name === "close")
        .map((call) => call.args[0]);
      assert.equal(closed.length, new Set(closed).size);
      assert.ok(!closed.includes(input) && !closed.includes(borrowedOutput));
      assert.equal(started.pid, 101);
      fstatSync(input);
      fstatSync(borrowedOutput);
    } finally {
      closeSync(input);
    }
  });
  test(`Darwin ${arch} closed borrowed fd fails before allocations or native calls`, () => {
    const input = openSync(path.join(scratch, "closed-input"), "w+");
    closeSync(input);
    const f = fixture(arch);
    f.failAllocation();
    assert.throws(
      () =>
        f.ops.spawn(
          { ...spec, stdin: { file: input } },
          { stdout: "pipe", stderr: borrowedOutput },
        ),
      /EBADF/,
    );
    assert.deepEqual(f.calls, []);
    fstatSync(borrowedOutput);
  });
  test(`Darwin ${arch} libc declarations use captured slots, spawn flags, stdio and blocking pipes`, () => {
    const f = fixture(arch);
    const started = f.spawn();
    assert.equal(started.pid, 101);
    assert.deepEqual(started.setupErrors, []);
    assert.ok(f.declarations.includes("int pipe(void *pair)"));
    assert.ok(!f.declarations.some((text) => /pipe2|closefrom/.test(text)));
    assert.ok(
      f.declarations.includes(
        "int posix_spawnattr_setflags(void *attributes, short flags)",
      ),
    );
    assert.ok(
      f.declarations.includes(
        "int kevent(int kq, const void *changes, int nchanges, void *events, int nevents, const void *timeout)",
      ),
    );
    assert.ok(
      f.declarations.includes(
        "int waitid(unsigned int type, unsigned int id, void *info, int options)",
      ),
    );
    const flags = f.calls.find(
      (call) => call.name === "posix_spawnattr_setflags",
    )!;
    assert.equal(flags.args[1], 16384 | 2 | 4 | 8);
    assert.deepEqual(
      f.calls
        .filter(
          (call) => call.name === "posix_spawn_file_actions_addinherit_np",
        )
        .map((call) => call.args[1]),
      [0, 1, 2],
    );
    assert.deepEqual(
      f.calls
        .filter((call) => call.name === "posix_spawn_file_actions_adddup2")
        .map((call) => call.args[2]),
      [0, 1, 2],
    );
    const closeCalls = f.calls
      .filter((call) => call.name === "close")
      .map((call) => call.args[0]);
    assert.equal(closeCalls.length, new Set(closeCalls).size);
    assert.ok(!closeCalls.includes(started.readFds!.stdout));
    assert.ok(
      !closeCalls.includes(borrowedOutput),
      "borrowed descriptor was closed",
    );
    fstatSync(borrowedOutput);
    const pipe = f.calls.find((call) => call.name === "pipe")!
      .args[0] as Buffer;
    const endpoints = [pipe.readInt32LE(0), pipe.readInt32LE(4)];
    const controls = f.calls.filter(
      (call) =>
        call.name === "fcntl" &&
        call.args[1] !== 67 &&
        endpoints.includes(call.args[0]),
    );
    const validations = f.calls.filter(
      (call) =>
        call.name === "fcntl" &&
        call.args[0] === borrowedOutput &&
        call.args[1] === 1,
    );
    assert.deepEqual(
      validations.map((call) => call.args),
      [[borrowedOutput, 1, "int", 0]],
    );
    const firstAllocation = f.calls.findIndex(
      (call) =>
        call.name === "open" ||
        call.name === "pipe" ||
        (call.name === "fcntl" && call.args[1] === 67),
    );
    assert.ok(f.calls.indexOf(validations[0]!) < firstAllocation);
    assert.deepEqual(
      controls.map((call) => call.args.slice(1)),
      [
        [1, "int", 0],
        [2, "int", 1],
        [1, "int", 0],
        [2, "int", 1],
      ],
    );
    const spawn = f.calls.find((call) => call.name === "posix_spawn")!;
    assert.deepEqual(
      spawn.args[4].map((item: Buffer | null) => item?.toString()),
      ["/fake/exe\0", "literal space\0", undefined],
    );
    assert.deepEqual(
      spawn.args[5].map((item: Buffer | null) => item?.toString()),
      ["ONLY=a=b\0", undefined],
    );
    assert.deepEqual(f.ops.waitid(101, 37), { pid: 101, code: 1, status: 23 });
    assert.deepEqual(f.ops.waitpid(101), { exitCode: 23, signal: null });
  });
}
for (const arch of ["x64", "arm64"]) {
  test(`negative: Darwin ${arch} fcntl preserves variadic argument types`, () => {
    const f = fixture(arch);
    f.ops.cloexec(41);
    f.spawn();
    assert.ok(
      f.declarations.includes("int fcntl(int fd, int command, ...)"),
      "fcntl must use its variadic C declaration",
    );
    for (const call of f.calls.filter((entry) => entry.name === "fcntl")) {
      const argument = call.args[1] === 67 ? 3 : call.args[1] === 1 ? 0 : 1;
      assert.deepEqual(call.args.slice(2), ["int", argument]);
    }
  });
}

for (const failure of [
  "posix_spawnattr_init",
  "posix_spawn_file_actions_init",
  "posix_spawnattr_setflags",
  "posix_spawn_file_actions_adddup2",
  "posix_spawn",
  "pipe",
  "fcntl",
  "open",
]) {
  test(`negative: ${failure} releases only initialized slots and every owned descriptor once`, () => {
    const f = fixture();
    f.failures.set(failure, 22);
    assert.throws(() => f.spawn());
    const names = f.calls.map((call) => call.name);
    assert.equal(
      names.filter((name) => name === "posix_spawnattr_destroy").length,
      names.includes("posix_spawnattr_init") &&
        failure !== "posix_spawnattr_init"
        ? 1
        : 0,
    );
    assert.equal(
      names.filter((name) => name === "posix_spawn_file_actions_destroy")
        .length,
      names.includes("posix_spawn_file_actions_init") &&
        failure !== "posix_spawn_file_actions_init"
        ? 1
        : 0,
    );
    const closed = f.calls
      .filter((call) => call.name === "close")
      .map((call) => call.args[0]);
    assert.equal(closed.length, new Set(closed).size);
    assert.ok(!closed.includes(borrowedOutput));
    if (names.includes("pipe") && failure !== "pipe")
      assert.ok(closed.length >= 3);
  });
}
test("negative: pipe CLOEXEC failure owns and closes both endpoints", () => {
  const f = fixture();
  const original = f.libc.func;
  f.libc.func = (signature) => {
    const fn = original(signature);
    return (...args: any[]) => {
      if (signature.startsWith("int fcntl(") && args[1] === 2) return -1;
      return fn(...args);
    };
  };
  const ops = createDarwinLibcOps(f.libc, f.memory, "x64");
  assert.throws(() =>
    ops.spawn(spec, { stdout: "pipe", stderr: borrowedOutput }),
  );
  const pipe = f.calls.find((call) => call.name === "pipe")!.args[0] as Buffer;
  const closed = f.calls
    .filter((call) => call.name === "close")
    .map((call) => call.args[0]);
  assert.ok(closed.includes(pipe.readInt32LE(0)));
  assert.ok(closed.includes(pipe.readInt32LE(4)));
});
test("negative: successful spawn returns destroy/close failures with live-child and reader ownership", () => {
  const f = fixture();
  f.failures.set("posix_spawnattr_destroy", 22);
  f.failures.set("close", 5);
  const started = f.spawn();
  assert.equal(started.pid, 101);
  assert.ok(started.setupErrors.length >= 2);
  assert.ok(started.readFds?.stdout);
  assert.equal(
    f.calls.filter((call) => call.name === "posix_spawnattr_destroy").length,
    1,
  );
  assert.ok(
    !f.calls
      .filter((call) => call.name === "close")
      .some((call) => call.args[0] === started.readFds?.stdout),
  );
});
test("negative: allocation failure precedes resource acquisition; unqualified profiles fail closed", () => {
  const f = fixture();
  f.failAllocation();
  assert.throws(() => f.spawn(), /allocation sentinel/);
  assert.deepEqual(f.calls, []);
  assert.throws(
    () => createDarwinLibcOps(f.libc, f.memory, "riscv64"),
    /uncaptured/,
  );
  assert.throws(
    () => createDarwinLibcOps(f.libc, { ...f.memory, sizeof: () => 4 }, "x64"),
    /ABI mismatch/,
  );
});
test("Darwin kevent fields use captured offsets and a zero timeout", () => {
  const f = fixture();
  f.ops.register(41, {
    ident: 101,
    filter: -5,
    flags: 21,
    fflags: -2080374784,
    data: 0,
  });
  const call = f.calls.find((call) => call.name === "kevent")!;
  const bytes = call.args[1] as Buffer;
  assert.equal(bytes.length, 32);
  assert.equal(bytes.readBigUInt64LE(), 101n);
  assert.equal(bytes.readInt16LE(8), -5);
  assert.equal(bytes.readUInt16LE(10), 21);
  assert.equal(bytes.readUInt32LE(12), (2147483648 | 67108864) >>> 0);
  assert.equal(call.args[3], null);
  assert.equal(call.args[4], 0);
  assert.deepEqual(call.args[5], Buffer.alloc(16));
});
test("negative: system errno is captured immediately; spawn returns its own code", () => {
  const f = fixture();
  f.failures.set("waitid", 10);
  assert.throws(
    () => f.ops.waitid(101, 37),
    (error: any) => error.errno === 10,
  );
  assert.equal(f.errnoReads(), 1);
  f.failures.clear();
  f.failures.set("posix_spawn", 22);
  assert.throws(
    () => f.spawn(),
    (error: any) => error.errno === 22,
  );
  assert.equal(f.errnoReads(), 1);
});
