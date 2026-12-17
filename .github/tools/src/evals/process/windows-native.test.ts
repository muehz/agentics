import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pinnedKoffiVersion } from "./koffi-pin.ts";
import { loadWindowsNative } from "./windows-native.ts";

type NativeOptions = NonNullable<Parameters<typeof loadWindowsNative>[0]>;
type Load = NonNullable<NativeOptions["load"]>;

const dllRoot = String.raw`C:\Windows\System32`;
const maxHandle = 0x123456789abcdef0n;

function fake({
  version = pinnedKoffiVersion(),
  badSize = false,
  missing = "",
  implementations = {},
}: {
  version?: string;
  badSize?: boolean;
  missing?: string;
  implementations?: Record<string, (...args: unknown[]) => number | bigint>;
} = {}) {
  const libraries: string[] = [];
  const calls: string[] = [];
  const sizes = [8, badSize ? 44 : 48, 16];
  const load: Load = () => ({
    version,
    struct: () => ({ size: sizes.shift() ?? 0 }),
    sizeof: () => 8,
    alignof: () => 8,
    load(name) {
      libraries.push(name);
      return {
        func(name) {
          if (name === missing) throw new Error("hidden loader diagnostics");
          return (...args) => {
            calls.push(name);
            return implementations[name]?.(...args) ?? 0;
          };
        },
      };
    },
  });
  const options = {
    platform: "win32",
    arch: "x64",
    env: { SyStEmRoOt: String.raw`C:\Windows` },
    load,
  } satisfies NativeOptions;
  return { options, calls, libraries };
}

test("Windows native capabilities fail before any handle calls", () => {
  for (const [input, reason] of [
    [{ env: {} }, "absolute SYSTEMROOT"],
    [{ env: { SYSTEMROOT: "relative-secret-root" } }, "absolute SYSTEMROOT"],
    [{ arch: "ia32" as const }, "Windows x64 or arm64"],
    [{ platform: "linux" as const }, "Windows x64 or arm64"],
    [{}, `pinned koffi ${pinnedKoffiVersion()}`],
    [{}, "native ABI"],
    [{}, "CompareObjectHandles"],
  ] as const) {
    const fixture = fake({
      ...(reason === `pinned koffi ${pinnedKoffiVersion()}`
        ? { version: "0.0.0" }
        : {}),
      ...(reason === "native ABI" ? { badSize: true } : {}),
      ...(reason === "CompareObjectHandles" ? { missing: reason } : {}),
    });
    assert.throws(() => loadWindowsNative({ ...fixture.options, ...input }), {
      name: "WindowsNativeCapabilityError",
      message: `Windows Job native operations unavailable: ${reason}`,
    });
    assert.deepEqual(fixture.calls, []);
    if (reason !== "CompareObjectHandles")
      assert.deepEqual(fixture.libraries, []);
  }
});

test("Windows Job PID query decodes pointer-width values and classifies failed buffers", () => {
  let winError = 0;
  const f = fake({
    implementations: {
      QueryInformationJobObject(job, kind, output, bytes, written) {
        assert.equal(job, maxHandle);
        assert.equal(kind, 3);
        assert.equal(bytes, 24);
        assert.ok(Buffer.isBuffer(output) && Buffer.isBuffer(written));
        output.writeUInt32LE(winError ? 0xffffffff : 2);
        output.writeUInt32LE(winError ? 0xffffffff : 2, 4);
        output.writeBigUInt64LE(17n, 8);
        output.writeBigUInt64LE(0x1234567890n, 16);
        written.writeUInt32LE(24);
        return winError === 0 ? 1 : 0;
      },
      GetLastError: () => winError,
    },
  });
  const native = loadWindowsNative(f.options);
  assert.deepEqual(f.libraries, [
    path.win32.join(dllRoot, "kernel32.dll"),
    path.win32.join(dllRoot, "kernelbase.dll"),
  ]);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(native.queryPidList(maxHandle, 2), {
    kind: "list",
    byteLength: 24,
    assigned: 2,
    listed: 2,
    pids: [17n, 0x1234567890n],
  });
  for (const code of [234, 122]) {
    winError = code;
    assert.deepEqual(native.queryPidList(maxHandle, 2), { kind: "resize" });
  }
  winError = 5;
  assert.throws(() => native.queryPidList(maxHandle, 2), { code: 5 });
  assert.deepEqual(f.calls.slice(1), [
    "QueryInformationJobObject",
    "GetLastError",
    "QueryInformationJobObject",
    "GetLastError",
    "QueryInformationJobObject",
    "GetLastError",
  ]);
});

test("Windows native access and zero-timeout errors preserve exact capabilities", () => {
  let winError = 1656;
  const accessMasks: unknown[] = [];
  const f = fake({
    implementations: {
      OpenProcess(access, inherit, pid) {
        assert.equal(inherit, 0);
        assert.equal(pid, 0xffffffff);
        accessMasks.push(access);
        return maxHandle;
      },
      CompareObjectHandles: () => 0,
      GetLastError: () => winError,
      GetProcessId: () => 0,
      GetQueuedCompletionStatus(_port, _message, _key, _pid, timeout) {
        assert.equal(timeout, 0);
        return 0;
      },
      WaitForSingleObject(_handle, timeout) {
        assert.equal(timeout, 0);
        return 0xffffffff;
      },
    },
  });
  const native = loadWindowsNative(f.options);
  assert.equal(native.openLauncher(0xffffffffn), maxHandle);
  assert.equal(native.openMember(0xffffffffn), maxHandle);
  assert.deepEqual(accessMasks, [0x00101040, 0x00101000]);
  assert.equal(native.compareObjects(maxHandle, 10n), false);
  winError = 6;
  assert.throws(() => native.compareObjects(maxHandle, 10n), { code: 6 });
  assert.throws(() => native.processId(maxHandle), { code: 6 });
  assert.throws(() => native.waitZero(maxHandle), { code: 6 });
  assert.throws(() => native.drainPort(maxHandle, 2), { code: 6 });
  winError = 258;
  assert.deepEqual(native.drainPort(maxHandle, 2), []);
});

const windows =
  process.platform === "win32" ? false : "requires native Windows";

test(
  "windows native ABI: sizes and current-process handle round trip",
  { skip: windows },
  () => {
    const native = loadWindowsNative();
    // winnt.h: JOBOBJECT_BASIC_PROCESS_ID_LIST's two DWORDs precede ProcessIdList;
    // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION is 4 LARGE_INTEGERs and 4 DWORDs;
    // JOBOBJECT_ASSOCIATE_COMPLETION_PORT is 2 pointers on both x64 and arm64.
    assert.deepEqual(native.layouts, {
      pidListHeader: 8,
      basicAccounting: 48,
      completionPortAssociation: 16,
    });
    const pid = BigInt(process.pid);
    const handle = native.openLauncher(pid);
    try {
      assert.equal(native.processId(handle), pid);
      const time = native.creationTime(handle);
      assert.equal(typeof time, "bigint");
      assert.ok(time > 0n);
      assert.equal(native.waitZero(handle), false);
      const duplicate = native.duplicateFrom(handle, handle);
      try {
        assert.equal(native.processId(duplicate), pid);
        assert.equal(native.creationTime(duplicate), time);
        assert.equal(native.compareObjects(handle, duplicate), true);
        assert.equal(native.isInheritable(duplicate), false);
        const port = native.createCompletionPort();
        try {
          assert.deepEqual(native.drainPort(port, 8), []);
        } finally {
          native.close(port);
        }
      } finally {
        native.close(duplicate);
      }
    } finally {
      native.close(handle);
    }
  },
);

test(
  "windows native ABI: real Job accounts for and terminates its child",
  { skip: windows, timeout: 10_000 },
  async () => {
    const native = loadWindowsNative();
    const koffi = await import("koffi");
    const kernel32 = koffi.load(
      path.win32.join(process.env.SYSTEMROOT!, "System32", "kernel32.dll"),
    );
    const createJob = kernel32.func(
      "uintptr_t CreateJobObjectW(void *attributes, void *name)",
    );
    const openProcess = kernel32.func(
      "uintptr_t OpenProcess(uint32_t rights, int32_t inherit, uint32_t pid)",
    );
    const assign = kernel32.func(
      "int32_t AssignProcessToJobObject(uintptr_t job, uintptr_t process)",
    );
    const job = BigInt(createJob(null, null));
    assert.ok(job > 0n);
    try {
      const port = native.createCompletionPort();
      try {
        native.associateCompletionPort(job, port, maxHandle);
        const child = spawn(
          process.execPath,
          ["-e", "setInterval(()=>{},1000)"],
          { stdio: "ignore" },
        );
        const exit = once(child, "exit");
        try {
          await once(child, "spawn");
          const assignmentHandle = BigInt(openProcess(0x0101, 0, child.pid));
          assert.ok(assignmentHandle > 0n);
          try {
            assert.equal(assign(job, assignmentHandle), 1);
          } finally {
            native.close(assignmentHandle);
          }
          const pid = BigInt(child.pid!);
          const member = native.openMember(pid);
          try {
            assert.equal(native.isProcessInJob(member, job), true);
            assert.deepEqual(native.queryAccounting(job), {
              active: 1,
              total: 1,
            });
            const list = native.queryPidList(job, 64);
            assert.equal(list.kind, "list");
            assert.deepEqual(list.pids, [pid]);
            let observed = false;
            const deadline = performance.now() + 2000;
            while (!observed && performance.now() < deadline) {
              observed = native
                .drainPort(port, 8)
                .some((event) => event.message === 6 && event.pid === pid);
              if (!observed) await delay(10);
            }
            assert.ok(observed, "Job emitted no new-process completion event");
            native.terminateJob(job, 19);
            assert.deepEqual(await exit, [19, null]);
            assert.equal(native.waitZero(member), true);
            assert.deepEqual(native.queryAccounting(job), {
              active: 0,
              total: 1,
            });
          } finally {
            native.close(member);
          }
        } finally {
          if (child.exitCode === null && child.signalCode === null)
            child.kill();
          await exit;
        }
      } finally {
        native.close(port);
      }
    } finally {
      native.close(job);
    }
  },
);
