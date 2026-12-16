import assert from "node:assert/strict";
import fs from "node:fs";
import { constants, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Module, { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mock, test } from "node:test";
import {
  effectiveExecutableAccess,
  openLookupDirectory,
  PosixAccessCapabilityError,
  statExecutablePath,
} from "./posix-access.ts";

const linux =
  process.platform === "linux" &&
  (process.arch === "x64" || process.arch === "arm64");
const supported =
  linux ||
  (process.platform === "darwin" &&
    (process.arch === "x64" || process.arch === "arm64"));
const nativeSkip = linux
  ? false
  : "native access tests require Linux amd64 or arm64";
const E = constants.errno;
const modulePath = fileURLToPath(new URL("./posix-access.ts", import.meta.url));
const observedPids: number[] = [];

function child(args: string[]) {
  const result = spawnSync(process.execPath, args, {
    encoding: "utf8",
    timeout: 8_000,
    killSignal: "SIGKILL",
    maxBuffer: 1024 * 1024,
  });
  if (result.pid) observedPids.push(result.pid);
  try {
    assert.ifError(result.error);
    assert.equal(result.signal, null, result.stderr);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    return result.stdout;
  } finally {
    if (result.pid && process.platform !== "win32") {
      assert.throws(() => process.kill(result.pid, 0), { code: "ESRCH" });
    }
  }
}

function fixture() {
  const root = fs.mkdtempSync(join(tmpdir(), "agentics-posix-access-"));
  fs.chmodSync(root, 0o755);
  const path = (...parts: string[]) => Buffer.from(join(root, ...parts));
  function file(name: string | Buffer, mode = 0o755) {
    const nameBytes = Buffer.isBuffer(name) ? name : Buffer.from(name);
    const absolute = Buffer.concat([Buffer.from(root + "/"), nameBytes]);
    fs.writeFileSync(absolute, "fixture never executed\n", { mode });
    fs.chmodSync(absolute, mode);
    return absolute;
  }
  return {
    root,
    path,
    file,
    close() {
      // Restore search/read permission before removing the execute-only fixture.
      try {
        fs.chmodSync(path("search-only"), 0o755);
      } catch {}
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function fixtureMetadata(target: Buffer) {
  const known = fs.statSync(target);
  return {
    mode: known.mode,
    uid: known.uid,
    gid: known.gid,
    isDirectory: known.isDirectory(),
  };
}

function metadataFixture() {
  const f = fixture();
  const rootFd = fs.openSync(
    f.root,
    fs.constants.O_RDONLY | fs.constants.O_DIRECTORY,
  );
  const directories: { parent: number; child: number; name: string }[] = [];
  const leaves: Buffer[] = [];
  const cases: ({
    label: string;
    path: Buffer;
    invalidDirectory?: boolean;
    currentDirectory?: boolean;
  } & ({ target: Buffer; accessErrno: number } | { errno: number }))[] = [];
  const at = (fd: number, name: string) =>
    Buffer.from(`/proc/self/fd/${fd}/${name}`);
  function close() {
    for (const leaf of leaves) fs.unlinkSync(leaf);
    for (const directory of directories.toReversed()) {
      fs.closeSync(directory.child);
      fs.rmdirSync(at(directory.parent, directory.name));
    }
    fs.closeSync(rootFd);
    f.close();
  }
  try {
    const tool = f.file("tool");
    const raw = f.file(Buffer.from([0x72, 0xff]), 0o711);
    const replacement = f.file("r\ufffd", 0o644);
    const directory = f.path("directory");
    fs.mkdirSync(directory);
    fs.chmodSync(directory, 0o755);
    for (let n = 1; n <= 41; n++) {
      fs.symlinkSync(n === 1 ? "tool" : `link${n - 1}`, f.path(`link${n}`));
    }
    for (const links of [38, 39, 40]) {
      cases.push({
        label: `links-${links}`,
        path: Buffer.from(`link${links}`),
        accessErrno: 0,
        target: tool,
      });
    }
    cases.push({
      label: "links-41",
      path: Buffer.from("link41"),
      errno: E.ELOOP,
    });
    let fd = rootFd;
    const parts: string[] = [];
    for (let n = 0; n < 16; n++) {
      const name = `d${n}`.padEnd(240, "x");
      fs.mkdirSync(at(fd, name));
      const child = fs.openSync(
        at(fd, name),
        fs.constants.O_RDONLY | fs.constants.O_DIRECTORY,
      );
      directories.push({ parent: fd, child, name });
      parts.push(name);
      fd = child;
    }
    const prefix = parts.join("/") + "/";
    for (const length of [4070, 4080, 4090, 4095, 4096]) {
      const leaf = `f${length}`.padEnd(length - prefix.length, "y");
      const physical = at(fd, leaf);
      fs.writeFileSync(physical, "fixture never executed\n", { mode: 0o755 });
      leaves.push(physical);
      fs.chmodSync(physical, 0o755);
      const path = Buffer.from(prefix + leaf);
      assert.equal(path.length, length);
      const testCase = { label: `path-${length}`, path };
      // Stat the known leaf via its parent fd, without traversing the test path.
      cases.push(
        length === 4096
          ? { ...testCase, errno: E.ENAMETOOLONG }
          : { ...testCase, accessErrno: 0, target: physical },
      );
    }
    cases.push(
      {
        label: "missing",
        path: Buffer.from("missing"),
        errno: E.ENOENT,
      },
      {
        label: "file-parent",
        path: Buffer.from("tool/child"),
        errno: E.ENOTDIR,
      },
      {
        label: "empty",
        path: Buffer.alloc(0),
        errno: E.ENOENT,
      },
      {
        label: "nul",
        path: Buffer.from("tool\0tail"),
        errno: E.EINVAL,
      },
      {
        label: "directory",
        path: Buffer.from("directory"),
        accessErrno: 0,
        target: directory,
      },
      {
        label: "raw-ff",
        path: Buffer.from([0x72, 0xff]),
        accessErrno: 0,
        target: raw,
      },
      {
        label: "replacement",
        path: Buffer.from("r\ufffd"),
        accessErrno: E.EACCES,
        target: replacement,
      },
      {
        label: "absolute-invalid-fd",
        path: tool,
        invalidDirectory: true,
        accessErrno: 0,
        target: tool,
      },
      {
        label: "relative-invalid-fd",
        path: Buffer.from("tool"),
        invalidDirectory: true,
        errno: E.EBADF,
      },
      {
        label: "actual-current-cwd",
        path: Buffer.from("."),
        currentDirectory: true,
        accessErrno: 0,
        target: Buffer.from(process.cwd()),
      },
    );
    return { ...f, cases, close };
  } catch (error) {
    close();
    throw error;
  }
}

test("import keeps the optional native prebuild unloaded", () => {
  const require = createRequire(import.meta.url);
  assert.equal(require.cache[require.resolve("koffi")], undefined);
});

test("Darwin source contract calls libSystem faccessat with effective flags and original bytes", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const arch = Object.getOwnPropertyDescriptor(process, "arch")!;
  const originalRequire = Module.prototype.require;
  const trace: unknown[] = [];
  let result = -1;
  let errno = 13;
  const fake = {
    load(name: unknown) {
      assert.equal(name, "/usr/lib/libSystem.B.dylib");
      return {
        func(definition: string) {
          if (
            definition ===
            "int fstatat64(int dirfd, const void *path, void *stat, int flags)"
          ) {
            return () => {
              throw new Error("access does not require metadata");
            };
          }
          assert.equal(
            definition,
            "int faccessat(int dirfd, const void *path, int mode, int flags)",
          );
          return (...args: unknown[]) => {
            trace.push(args);
            return result;
          };
        },
      };
    },
    errno() {
      trace.push("errno");
      return errno;
    },
  };
  try {
    Object.defineProperty(process, "platform", { value: "darwin" });
    Object.defineProperty(process, "arch", { value: "x64" });
    mock.method(
      Module.prototype,
      "require",
      function (this: NodeJS.Module, name: string) {
        return name === "koffi" ? fake : originalRequire.call(this, name);
      },
    );
    const path = Buffer.from([0x2e, 0x2f, 0xff]);
    assert.equal(effectiveExecutableAccess(path), 13);
    assert.deepEqual(trace, [
      [-2, Buffer.from([0x2e, 0x2f, 0xff, 0]), 1, 0x10],
      "errno",
    ]);
    trace.length = 0;
    result = 0;
    errno = 40;
    assert.equal(effectiveExecutableAccess(path, 99), 0);
    assert.deepEqual(trace, [
      [99, Buffer.from([0x2e, 0x2f, 0xff, 0]), 1, 0x10],
      "errno",
    ]);
    trace.length = 0;
    assert.equal(effectiveExecutableAccess(Buffer.from([0])), E.EINVAL);
    assert.deepEqual(trace, []);
    let closes = 0;
    mock.method(fs, "openSync", ((_path: fs.PathLike, flags: number) => {
      assert.equal(flags, 0x41100000);
      return 99;
    }) as typeof fs.openSync);
    mock.method(fs, "closeSync", (fd: number) => {
      assert.equal(fd, 99);
      closes++;
    });
    const context = openLookupDirectory(Buffer.from("/fixture"));
    context.close();
    context.close();
    assert.equal(closes, 1);
  } finally {
    mock.restoreAll();
    Object.defineProperty(process, "platform", platform);
    Object.defineProperty(process, "arch", arch);
  }
});

test("Darwin metadata keeps original paths for current, absolute and borrowed-dirfd lookup", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const arch = Object.getOwnPropertyDescriptor(process, "arch")!;
  const paths: fs.PathLike[] = [];
  const originalRequire = Module.prototype.require;
  let fail = false;
  try {
    Object.defineProperty(process, "platform", { value: "darwin" });
    Object.defineProperty(process, "arch", { value: "arm64" });
    const fake = {
      load(name: unknown) {
        assert.equal(name, "/usr/lib/libSystem.B.dylib");
        return {
          func(definition: string) {
            if (
              definition ===
              "int faccessat(int dirfd, const void *path, int mode, int flags)"
            )
              return () => 0;
            assert.equal(
              definition,
              "int fstatat(int dirfd, const void *path, void *stat, int flags)",
            );
            return (_fd: number, path: Buffer, data: Buffer, flags: number) => {
              paths.push(Buffer.from(path.subarray(0, -1)));
              assert.equal(flags, 0);
              if (fail) return -1;
              data.writeUInt16LE(0o100755, 4);
              data.writeUInt32LE(1002, 16);
              data.writeUInt32LE(1003, 20);
              return 0;
            };
          },
        };
      },
      errno() {
        return fail ? E.ENOENT : 0;
      },
    };
    mock.method(
      Module.prototype,
      "require",
      function (this: NodeJS.Module, name: string) {
        return name === "koffi" ? fake : originalRequire.call(this, name);
      },
    );
    const relative = Buffer.from([0x2e, 0x2f, 0xff]);
    assert.deepEqual(statExecutablePath(relative), {
      mode: 0o100755,
      uid: 1002,
      gid: 1003,
      isDirectory: false,
    });
    assert.deepEqual(paths.pop(), relative);
    assert.equal(statExecutablePath(relative, 99).uid, 1002);
    assert.deepEqual(paths.pop(), relative);
    const absolute = Buffer.from([0x2f, 0xff]);
    assert.equal(statExecutablePath(absolute, -1).mode, 0o100755);
    assert.deepEqual(paths.pop(), absolute);
    fail = true;
    assert.throws(
      () => statExecutablePath(relative, -2),
      (error) => {
        assert.equal((error as NodeJS.ErrnoException).errno, -E.ENOENT);
        assert.deepEqual((error as { path: Buffer }).path, relative);
        return true;
      },
    );
  } finally {
    mock.restoreAll();
    Object.defineProperty(process, "platform", platform);
    Object.defineProperty(process, "arch", arch);
  }
});

test("Linux arm64 source ABI selects faccessat2 and capget constants", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const arch = Object.getOwnPropertyDescriptor(process, "arch")!;
  const euid = Object.getOwnPropertyDescriptor(process, "geteuid");
  const originalRequire = Module.prototype.require;
  const trace: unknown[] = [];
  let forced = 0;
  let last = 0;
  const fake = {
    load(name: unknown) {
      assert.equal(name, null);
      return {
        func(definition: string) {
          assert.equal(definition, "long syscall(long number, ...)");
          return (...args: unknown[]) => {
            last = args[0] as number;
            if (last === 79) {
              trace.push("stat");
              const data = args[6] as Buffer;
              data.writeUInt32LE(0o010, 16);
              data.writeUInt32LE(0, 24);
              data.writeUInt32LE(0, 28);
              return 0;
            }
            trace.push(args);
            if (last === 90) {
              const header = args[2] as Buffer;
              const data = args[4] as Buffer;
              assert.equal(header.length, 8);
              assert.equal(header.readUInt32LE(0), 0x20080522);
              assert.equal(data.length, 24);
              data.writeUInt32LE(2, 0);
              return 0;
            }
            assert.equal(last, 439);
            return forced ? -1 : 0;
          };
        },
      };
    },
    errno() {
      if (last === 79) return 0;
      trace.push("errno");
      return last === 90 ? 0 : forced;
    },
  };
  try {
    Object.defineProperty(process, "platform", { value: "linux" });
    Object.defineProperty(process, "arch", { value: "arm64" });
    Object.defineProperty(process, "geteuid", {
      configurable: true,
      value: () => 1002,
    });
    mock.method(
      Module.prototype,
      "require",
      function (this: NodeJS.Module, name: string) {
        return name === "koffi" ? fake : originalRequire.call(this, name);
      },
    );
    const path = Buffer.from("/fixture");
    assert.equal(effectiveExecutableAccess(path), 0);
    assert.deepEqual(trace, [
      [
        439,
        "long",
        -100,
        "void *",
        Buffer.from("/fixture\0"),
        "long",
        1,
        "long",
        0x200,
      ],
      "errno",
    ]);
    trace.length = 0;
    forced = E.ENOSYS;
    assert.equal(
      effectiveExecutableAccess(path),
      0,
      "arm64 capget grants the Go root-like execute override",
    );
    assert.deepEqual(trace.slice(0, 3), [
      [
        439,
        "long",
        -100,
        "void *",
        Buffer.from("/fixture\0"),
        "long",
        1,
        "long",
        0x200,
      ],
      "errno",
      "stat",
    ]);
    assert.equal((trace[3] as unknown[])[0], 90);
    assert.equal(trace[4], "errno");
    trace.length = 0;
    assert.equal(effectiveExecutableAccess(Buffer.from([0])), E.EINVAL);
    assert.deepEqual(trace, []);
  } finally {
    mock.restoreAll();
    Object.defineProperty(process, "platform", platform);
    Object.defineProperty(process, "arch", arch);
    if (euid) Object.defineProperty(process, "geteuid", euid);
    else Reflect.deleteProperty(process, "geteuid");
  }
});

test("Linux direct-stat ABIs preserve unsigned fields, byte paths and immediate errno", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const arch = Object.getOwnPropertyDescriptor(process, "arch")!;
  const originalRequire = Module.prototype.require;
  let current: "x64" | "arm64" = "x64";
  let failure = false;
  const trace: string[] = [];
  const path = Buffer.from([0x2f, 0xff]);
  const fake = {
    load(name: unknown) {
      assert.equal(name, null);
      return {
        func(definition: string) {
          assert.equal(definition, "long syscall(long number, ...)");
          return (...args: unknown[]) => {
            trace.push("stat");
            assert.equal(args[0], current === "x64" ? 262 : 79);
            assert.deepEqual(args.slice(1, 6), [
              "long",
              71,
              "void *",
              Buffer.from([0x2f, 0xff, 0]),
              "void *",
            ]);
            assert.deepEqual(args.slice(7), ["long", 0]);
            const data = args[6] as Buffer;
            assert.ok(data.length >= (current === "x64" ? 144 : 128));
            data.writeUInt32LE(0o040777, current === "x64" ? 24 : 16);
            data.writeUInt32LE(0xfffffffe, current === "x64" ? 28 : 24);
            data.writeUInt32LE(0x80000001, current === "x64" ? 32 : 28);
            return failure ? -1 : 0;
          };
        },
      };
    },
    errno() {
      trace.push("errno");
      return E.EIO;
    },
  };
  try {
    Object.defineProperty(process, "platform", { value: "linux" });
    mock.method(
      Module.prototype,
      "require",
      function (this: NodeJS.Module, name: string) {
        return name === "koffi" ? fake : originalRequire.call(this, name);
      },
    );
    for (current of ["x64", "arm64"] as const) {
      Object.defineProperty(process, "arch", { value: current });
      failure = false;
      trace.length = 0;
      assert.deepEqual(statExecutablePath(path, 71), {
        mode: 0o040777,
        uid: 0xfffffffe,
        gid: 0x80000001,
        isDirectory: true,
      });
      assert.deepEqual(trace, ["stat", "errno"]);
      failure = true;
      trace.length = 0;
      assert.throws(
        () => statExecutablePath(path, 71),
        (error) => {
          assert.equal((error as NodeJS.ErrnoException).errno, -E.EIO);
          assert.deepEqual((error as { path: Buffer }).path, path);
          return true;
        },
      );
      assert.deepEqual(trace, ["stat", "errno"]);
      trace.length = 0;
      assert.throws(() => statExecutablePath(Buffer.from([0]), 71), {
        errno: -E.EINVAL,
      });
      assert.deepEqual(trace, []);
    }
  } finally {
    mock.restoreAll();
    Object.defineProperty(process, "platform", platform);
    Object.defineProperty(process, "arch", arch);
  }
});

test(
  "Linux arm64 search-only cwd uses selected-source open flags",
  { skip: nativeSkip },
  () => {
    const arch = Object.getOwnPropertyDescriptor(process, "arch")!;
    const originalOpen = fs.openSync;
    const f = fixture();
    const flags: number[] = [];
    let context: ReturnType<typeof openLookupDirectory> | undefined;
    try {
      Object.defineProperty(process, "arch", { value: "arm64" });
      mock.method(fs, "openSync", ((path: fs.PathLike, value: number) => {
        flags.push(value);
        return originalOpen(
          path,
          0x200000 | (arch.value === "arm64" ? 0x4000 : 0x10000) | 0x80000,
        );
      }) as typeof fs.openSync);
      context = openLookupDirectory(Buffer.from(f.root));
      assert.deepEqual(flags, [0x200000 | 0x4000 | 0x80000]);
      assert.equal(fs.fstatSync(context.fd).isDirectory(), true);
    } finally {
      context?.close();
      mock.restoreAll();
      Object.defineProperty(process, "arch", arch);
      f.close();
    }
  },
);

test(
  "unsupported native platforms fail as an explicit capability",
  {
    skip: supported
      ? "this host has a selected-source native access capability"
      : false,
  },
  () => {
    assert.throws(
      () => effectiveExecutableAccess(Buffer.from("/fixture")),
      PosixAccessCapabilityError,
    );
  },
);

test(
  "effective X_OK keeps native errno and raw filename bytes",
  {
    skip: nativeSkip,
  },
  () => {
    const f = fixture();
    try {
      const executable = f.file("executable");
      const denied = f.file("denied", 0o644);
      const raw = f.file(Buffer.from([0x72, 0x61, 0x77, 0x2d, 0xff]));
      const replacement = f.file("raw-\ufffd", 0o644);
      fs.symlinkSync("executable", f.path("alias"));
      fs.symlinkSync("missing", f.path("dangling"));
      fs.mkdirSync(f.path("directory"));
      const cases: [Uint8Array, number][] = [
        [executable, 0],
        [denied, E.EACCES],
        [raw, 0],
        [replacement, E.EACCES],
        [f.path("alias"), 0],
        [f.path("dangling"), E.ENOENT],
        [f.path("missing"), E.ENOENT],
        [Buffer.concat([executable, Buffer.from("/child")]), E.ENOTDIR],
        [
          Buffer.concat([executable, Buffer.from([0]), Buffer.from("tail")]),
          E.EINVAL,
        ],
        [Buffer.alloc(0), E.ENOENT],
        [f.path("directory"), 0],
      ];
      for (const [path, expected] of cases) {
        assert.equal(
          effectiveExecutableAccess(path),
          expected,
          Buffer.from(path).toString("hex"),
        );
      }
      fs.chmodSync(executable, 0o644);
      assert.equal(
        effectiveExecutableAccess(executable),
        E.EACCES,
        "metadata is observed afresh",
      );
    } finally {
      f.close();
    }
  },
);

test(
  "negative: lookup cwd needs search permission without read permission or global chdir",
  {
    skip: nativeSkip,
  },
  () => {
    const f = fixture();
    const before = process.cwd();
    let context: ReturnType<typeof openLookupDirectory> | undefined;
    try {
      fs.mkdirSync(f.path("search-only"));
      f.file("search-only/tool");
      fs.chmodSync(f.path("search-only"), 0o111);
      context = openLookupDirectory(f.path("search-only"));
      assert.equal(
        effectiveExecutableAccess(Buffer.from("tool"), context.fd),
        0,
      );
      assert.equal(
        statExecutablePath(Buffer.from("tool"), context.fd).mode & 0o170000,
        0o100000,
      );
      assert.equal(process.cwd(), before);
      assert.equal(fs.fstatSync(context.fd).isDirectory(), true);
      if (process.geteuid!() !== 0) {
        assert.throws(() => fs.readdirSync(f.path("search-only")), {
          code: "EACCES",
        });
      }
      const fd = context.fd;
      context.close();
      context.close();
      assert.throws(() => fs.fstatSync(fd), { code: "EBADF" });
      assert.throws(() => statExecutablePath(Buffer.from("tool"), fd), {
        code: "EBADF",
      });
    } finally {
      context?.close();
      f.close();
    }
  },
);

test(
  "lookup directory open failures retain native errno and original path bytes",
  {
    skip: nativeSkip,
  },
  () => {
    const f = fixture();
    try {
      const file = f.file("file");
      const nul = Buffer.concat([file, Buffer.from([0])]);
      for (const [path, errno] of [
        [f.path("missing"), E.ENOENT],
        [file, E.ENOTDIR],
        [nul, E.EINVAL],
      ] as const) {
        assert.throws(
          () => openLookupDirectory(path),
          (error) => {
            assert.equal(error instanceof PosixAccessCapabilityError, false);
            const native = error as NodeJS.ErrnoException & { path: Buffer };
            assert.equal(native.errno, -errno);
            assert.deepEqual(native.path, path);
            return true;
          },
        );
      }
    } finally {
      f.close();
    }
  },
);

test(
  "negative: cwd context preserves symlink then parent traversal and empty/absolute paths",
  {
    skip: nativeSkip,
  },
  () => {
    const f = fixture();
    let context: ReturnType<typeof openLookupDirectory> | undefined;
    try {
      fs.mkdirSync(f.path("nested"));
      fs.mkdirSync(f.path("elsewhere"));
      fs.mkdirSync(f.path("elsewhere", "inner"));
      f.file("tool", 0o644);
      const actual = f.file("elsewhere/tool");
      fs.symlinkSync("elsewhere/inner", f.path("link"));
      context = openLookupDirectory(Buffer.from(f.root));
      const raw = Buffer.from("link/../tool");
      assert.equal(effectiveExecutableAccess(raw, context.fd), 0);
      assert.equal(
        statExecutablePath(raw, context.fd).mode,
        fs.statSync(actual).mode,
      );
      assert.equal(
        statExecutablePath(actual, -1).mode,
        fs.statSync(actual).mode,
        "absolute candidates ignore an invalid fd",
      );
      assert.throws(
        () => statExecutablePath(Buffer.alloc(0), context!.fd),
        (error) => {
          assert.equal((error as NodeJS.ErrnoException).errno, -E.ENOENT);
          assert.deepEqual((error as { path: Buffer }).path, Buffer.alloc(0));
          return true;
        },
      );
      assert.equal(
        effectiveExecutableAccess(Buffer.alloc(0), context.fd),
        E.ENOENT,
      );
      assert.equal(
        effectiveExecutableAccess(actual, -1),
        0,
        "absolute native paths ignore dirfd",
      );
      assert.equal(effectiveExecutableAccess(Buffer.from("tool"), -1), E.EBADF);
    } finally {
      context?.close();
      f.close();
    }
  },
);

test(
  "negative: unavailable or mismatched descriptor aliases are never used and cwd closes once",
  {
    skip: nativeSkip,
  },
  () => {
    const f = fixture();
    const close = fs.closeSync;
    const open = fs.openSync;
    const fstat = fs.fstatSync;
    f.file("tool");
    try {
      for (const alias of ["unavailable", "mismatched"]) {
        const closed: number[] = [];
        let opens = 0;
        mock.method(fs, "closeSync", (fd: number) => {
          closed.push(fd);
          return close(fd);
        });
        mock.method(fs, "openSync", ((
          ...args: Parameters<typeof fs.openSync>
        ) => {
          opens++;
          return open(...args);
        }) as typeof fs.openSync);
        mock.method(fs, "statSync", (() => {
          if (alias === "unavailable")
            throw Object.assign(new Error("fixture procfs unavailable"), {
              errno: -E.ENOENT,
            });
          return { dev: -1n, ino: -1n };
        }) as unknown as typeof fs.statSync);
        mock.method(fs, "fstatSync", (() => {
          throw new Error("metadata must not allocate then fstat another fd");
        }) as typeof fs.fstatSync);
        const context = openLookupDirectory(Buffer.from(f.root));
        try {
          for (let repeat = 0; repeat < 2; repeat++) {
            assert.equal(
              statExecutablePath(Buffer.from("tool"), context.fd).mode &
                0o170000,
              0o100000,
            );
          }
          assert.equal(opens, 1);
          assert.equal(closed.length, 0, "metadata borrows the cwd descriptor");
        } finally {
          context.close();
          context.close();
        }
        assert.equal(closed.length, 1);
        assert.throws(() => fstat(context.fd), { code: "EBADF" });
        mock.restoreAll();
      }
    } finally {
      mock.restoreAll();
      f.close();
    }
  },
);

test(
  "missing optional prebuild is explicit and import remains lazy",
  {
    skip: nativeSkip,
  },
  () => {
    const isolated = fs.mkdtempSync(
      join(tmpdir(), "agentics-posix-no-prebuild-"),
    );
    try {
      fs.copyFileSync(modulePath, join(isolated, "access.ts"));
      fs.copyFileSync(
        fileURLToPath(new URL("../platform/koffi-pin.ts", import.meta.url)),
        join(isolated, "koffi-pin.ts"),
      );
      fs.writeFileSync(join(isolated, "package.json"), '{"type":"module"}');
      const script = `import assert from 'node:assert/strict';
      const m = await import(${JSON.stringify(new URL("file:" + join(isolated, "access.ts")).href)});
      assert.throws(() => m.effectiveExecutableAccess(Buffer.from('/fixture')),
        e => e instanceof m.PosixAccessCapabilityError && /koffi|prebuild/i.test(e.message));`;
      child(["--input-type=module", "-e", script]);
      const require = createRequire(import.meta.url);
      const packageRoot = dirname(require.resolve("koffi"));
      fs.cpSync(packageRoot, join(isolated, "node_modules", "koffi"), {
        recursive: true,
        filter: (source) => !source.startsWith(join(packageRoot, "build")),
      });
      const prebuildScript = `import assert from 'node:assert/strict';
      const m = await import(${JSON.stringify(new URL("file:" + join(isolated, "access.ts")).href)});
      assert.throws(() => m.effectiveExecutableAccess(Buffer.from('/fixture')),
        e => e instanceof m.PosixAccessCapabilityError &&
          /native Koffi module/.test(e.cause?.message));`;
      child(["--input-type=module", "-e", prebuildScript]);
    } finally {
      fs.rmSync(isolated, { recursive: true, force: true });
    }
  },
);

test(
  "descriptor-relative effective access preserves cwd, raw names, and native errno",
  { skip: nativeSkip },
  () => {
    const f = fixture();
    try {
      f.file("tool");
      f.file("denied", 0o644);
      f.file(Buffer.from([0x72, 0xff]));
      fs.mkdirSync(f.path("search-only"));
      f.file("search-only/tool");
      fs.chmodSync(f.path("search-only"), 0o111);
      const requests: [path: Buffer, errno: number, directory?: Buffer][] = [
        [Buffer.from("tool"), 0],
        [Buffer.from("denied"), E.EACCES],
        [Buffer.from("missing"), E.ENOENT],
        [Buffer.from("tool/child"), E.ENOTDIR],
        [Buffer.from("tool\0tail"), E.EINVAL],
        [Buffer.alloc(0), E.ENOENT],
        [Buffer.from([0x72, 0xff]), 0],
        [Buffer.from("tool"), 0, f.path("search-only")],
      ];
      const root = Buffer.from(f.root);
      for (const [path, errno, directory = root] of requests) {
        const context = openLookupDirectory(directory);
        try {
          assert.equal(
            effectiveExecutableAccess(path, context.fd),
            errno,
            `${directory}: ${path.toString("hex")}`,
          );
        } finally {
          context.close();
        }
      }
    } finally {
      f.close();
    }
  },
);

test(
  "descriptor-relative metadata preserves symlink and pathname limits and native errno",
  { skip: nativeSkip },
  async (t) => {
    const f = metadataFixture();
    let context: ReturnType<typeof openLookupDirectory> | undefined;
    try {
      context = openLookupDirectory(Buffer.from(f.root));
      for (const item of f.cases) {
        const fd = item.currentDirectory
          ? undefined
          : item.invalidDirectory
            ? -1
            : context.fd;
        await t.test(`metadata ${item.label}`, () => {
          if ("target" in item) {
            const expected = fixtureMetadata(item.target);
            assert.deepEqual(statExecutablePath(item.path, fd), expected);
          } else {
            assert.throws(() => statExecutablePath(item.path, fd), {
              errno: -item.errno,
              path: item.path,
            });
          }
        });
        await t.test(`access ${item.label}`, () => {
          assert.equal(
            effectiveExecutableAccess(item.path, fd),
            "errno" in item ? item.errno : item.accessErrno,
          );
        });
      }
    } finally {
      context?.close();
      f.close();
      assert.equal(fs.existsSync(f.root), false);
    }
  },
);

test(
  "descriptor-relative metadata needs no extra fd under an exhausted descriptor limit",
  { skip: nativeSkip },
  (t) => {
    const f = fixture();
    try {
      const expected = fixtureMetadata(f.file("tool"));
      const script = `import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import {createRequire} from 'node:module';
      setTimeout(() => process.exit(124), 6000).unref();
      const m = await import(${JSON.stringify(new URL("./posix-access.ts", import.meta.url).href)});
      const require = createRequire(${JSON.stringify(modulePath)});
      const koffi = require('koffi');
      const libc = koffi.load(null);
      const syscall = libc.func('long syscall(long number, ...)');
      const getrlimit = libc.func('int getrlimit(int resource, void *limit)');
      const setrlimit = libc.func('int setrlimit(int resource, const void *limit)');
      const context = m.openLookupDirectory(Buffer.from(${JSON.stringify(f.root)}));
      const path = Buffer.from('tool');
      const stat = () => {
        return m.statExecutablePath(path, context.fd);
      };
      stat();
      const old = Buffer.alloc(16);
      assert.equal(getrlimit(7, old), 0);
      const reduced = Buffer.from(old); reduced.writeBigUInt64LE(0n, 0);
      let metadata,openErrno,accessErrno;
      try {
        assert.equal(setrlimit(7, reduced), 0);
        metadata = stat();
        accessErrno = m.effectiveExecutableAccess(path, context.fd);
        const opened = syscall(process.arch === 'arm64' ? 56 : 257,'long',context.fd,'void *',Buffer.from('tool\\0'),'long',0x200000|0x80000,'long',0);
        openErrno = koffi.errno();
        if (opened >= 0) fs.closeSync(opened);
        assert.equal(opened, -1);
      } finally { assert.equal(setrlimit(7, old), 0); context.close(); }
      process.stdout.write(JSON.stringify({metadata,openErrno,accessErrno})+'\\n');`;
      const actual = JSON.parse(child(["--input-type=module", "-e", script]));
      t.diagnostic(JSON.stringify({ node: actual }));
      assert.deepEqual(actual.metadata, expected);
      assert.equal(
        actual.openErrno,
        E.EMFILE,
        "native openat control cannot allocate an extra descriptor",
      );
      assert.equal(actual.accessErrno, 0);
    } finally {
      f.close();
      assert.equal(fs.existsSync(f.root), false);
    }
  },
);

for (const architecture of ["x64", "arm64"] as const) {
  test(`Darwin ${architecture} injected search-only cwd and descriptor-native metadata`, async (t) => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const arch = Object.getOwnPropertyDescriptor(process, "arch")!;
    const originalRequire = Module.prototype.require;
    const cwd = Buffer.concat([
      Buffer.from("/base/link/../cwd-"),
      Buffer.from([0xff]),
    ]);
    const relative = Buffer.from([0x2e, 0x2f, 0xff]);
    const absolutePath = Buffer.from([0x2f, 0xff]);
    const fd = 91;
    const trace: unknown[] = [];
    let owned = false;
    let opens = 0;
    let closes = 0;
    let openErrno = 0;
    let closeErrno = 0;
    let statErrno = 0;
    let accessErrno = 0;
    let lastErrno = 0;
    let missingStat = false;
    const statSymbol = architecture === "x64" ? "fstatat64" : "fstatat";
    const fake = {
      load(name: unknown) {
        assert.equal(name, "/usr/lib/libSystem.B.dylib");
        return {
          func(definition: string) {
            if (
              definition ===
              `int ${statSymbol}(int dirfd, const void *path, void *stat, int flags)`
            ) {
              if (missingStat) {
                trace.push(`missing ${statSymbol}`);
                throw new Error(`fixture missing ${statSymbol}`);
              }
              return (
                dirfd: number,
                path: Buffer,
                output: Buffer,
                flags: number,
              ) => {
                trace.push([statSymbol, dirfd, Buffer.from(path), flags]);
                assert.ok(output.length >= 144);
                assert.equal(flags, 0);
                lastErrno =
                  statErrno ||
                  (path.length === 1
                    ? 2
                    : path[0] !== 0x2f && dirfd === fd && !owned
                      ? 9
                      : 0);
                if (lastErrno) return -1;
                output.fill(0xa5);
                output.writeUInt16LE(0o040755, 4);
                output.writeUInt32LE(0xfffffffe, 16);
                output.writeUInt32LE(0x80000001, 20);
                return 0;
              };
            }
            assert.equal(
              definition,
              "int faccessat(int dirfd, const void *path, int mode, int flags)",
            );
            return (
              dirfd: number,
              path: Buffer,
              mode: number,
              flags: number,
            ) => {
              trace.push(["faccessat", dirfd, Buffer.from(path), mode, flags]);
              assert.equal(mode, 1);
              assert.equal(flags, 0x10);
              lastErrno = accessErrno || (path.length === 1 ? 2 : 0);
              return lastErrno ? -1 : 0;
            };
          },
        };
      },
      errno() {
        trace.push("errno");
        return lastErrno;
      },
    };
    function reset() {
      trace.length = 0;
      owned = false;
      missingStat = false;
      opens =
        closes =
        openErrno =
        closeErrno =
        statErrno =
        accessErrno =
        lastErrno =
          0;
    }
    const fresh = await import(
      new URL(
        `./posix-access.ts?missing-darwin-stat=${architecture}`,
        import.meta.url,
      ).href
    );
    try {
      Object.defineProperty(process, "platform", { value: "darwin" });
      Object.defineProperty(process, "arch", { value: architecture });
      mock.method(
        Module.prototype,
        "require",
        function (this: NodeJS.Module, name: string) {
          return name === "koffi" ? fake : originalRequire.call(this, name);
        },
      );
      mock.method(fs, "openSync", ((path: fs.PathLike, flags: number) => {
        opens++;
        trace.push(["open", path, flags]);
        assert.deepEqual(path, cwd);
        assert.equal(flags, 0x40100000 | 0x01000000);
        if (openErrno)
          throw Object.assign(new Error("native open failure"), {
            errno: -openErrno,
            path: "replacement",
          });
        owned = true;
        return fd;
      }) as typeof fs.openSync);
      mock.method(fs, "closeSync", (value: number) => {
        closes++;
        assert.equal(value, fd);
        owned = false;
        trace.push(["close", value]);
        if (closeErrno)
          throw Object.assign(new Error("native close failure"), {
            errno: -closeErrno,
          });
      });
      mock.method(fs, "statSync", (() => {
        throw new Error("Darwin metadata must call libSystem directly");
      }) as typeof fs.statSync);
      mock.method(fs, "fstatSync", (() => {
        throw new Error("metadata must not allocate another descriptor");
      }) as typeof fs.fstatSync);
      mock.method(process, "chdir", () => {
        throw new Error("lookup must not change global cwd");
      });

      await t.test(
        "O_SEARCH owns one cwd fd, metadata borrows it, close is idempotent",
        () => {
          reset();
          const before = process.cwd();
          const context = openLookupDirectory(cwd);
          try {
            assert.equal(context.fd, fd);
            for (let repeat = 0; repeat < 2; repeat++) {
              assert.deepEqual(statExecutablePath(relative, context.fd), {
                mode: 0o040755,
                uid: 0xfffffffe,
                gid: 0x80000001,
                isDirectory: true,
              });
            }
            assert.equal(opens, 1);
            assert.equal(closes, 0);
            assert.equal(process.cwd(), before);
          } finally {
            context.close();
            context.close();
          }
          assert.equal(closes, 1);
          assert.throws(() => statExecutablePath(relative, fd), { errno: -9 });
        },
      );

      await t.test(
        "fstatat keeps raw relative bytes and selected Darwin Stat_t layout",
        () => {
          reset();
          owned = true;
          assert.deepEqual(statExecutablePath(relative, fd), {
            mode: 0o040755,
            uid: 0xfffffffe,
            gid: 0x80000001,
            isDirectory: true,
          });
          assert.deepEqual(trace, [
            [statSymbol, fd, Buffer.from([0x2e, 0x2f, 0xff, 0]), 0],
            "errno",
          ]);
          assert.equal(opens, 0);
          assert.equal(closes, 0);
        },
      );

      await t.test(
        "absolute and current-cwd metadata need no owned cwd descriptor",
        () => {
          reset();
          assert.equal(statExecutablePath(absolutePath, -1).mode, 0o040755);
          assert.deepEqual(trace, [
            [statSymbol, -1, Buffer.from([0x2f, 0xff, 0]), 0],
            "errno",
          ]);
          trace.length = 0;
          assert.equal(statExecutablePath(relative).gid, 0x80000001);
          assert.deepEqual(trace, [
            [statSymbol, -2, Buffer.from([0x2e, 0x2f, 0xff, 0]), 0],
            "errno",
          ]);
          assert.equal(opens, 0);
        },
      );

      await t.test(
        "metadata preserves native errno and original path, including Darwin-specific numbers",
        () => {
          reset();
          owned = true;
          for (const errno of [2, 5, 13, 62, 63, 106]) {
            statErrno = errno;
            trace.length = 0;
            assert.throws(
              () => statExecutablePath(relative, fd),
              (error) => {
                assert.equal(
                  error instanceof PosixAccessCapabilityError,
                  false,
                );
                assert.equal((error as NodeJS.ErrnoException).errno, -errno);
                assert.equal(
                  (error as NodeJS.ErrnoException).code,
                  (
                    {
                      2: "ENOENT",
                      5: "EIO",
                      13: "EACCES",
                      62: "ELOOP",
                      63: "ENAMETOOLONG",
                      106: architecture === "arm64" ? "EQFULL" : "ERRNO_106",
                    } as Record<number, string>
                  )[errno],
                );
                assert.deepEqual((error as { path: Buffer }).path, relative);
                return true;
              },
            );
            assert.deepEqual(trace, [
              [statSymbol, fd, Buffer.from([0x2e, 0x2f, 0xff, 0]), 0],
              "errno",
            ]);
          }
        },
      );

      await t.test(
        "NUL is EINVAL before open/stat/access; empty names reach native ENOENT",
        () => {
          reset();
          owned = true;
          const nul = Buffer.from([0x2e, 0, 0xff]);
          for (const operation of [
            () => openLookupDirectory(nul),
            () => statExecutablePath(nul, fd),
          ]) {
            assert.throws(operation, (error) => {
              assert.equal((error as NodeJS.ErrnoException).errno, -22);
              assert.deepEqual((error as { path: Buffer }).path, nul);
              return true;
            });
          }
          assert.equal(effectiveExecutableAccess(nul, fd), 22);
          assert.deepEqual(trace, []);
          assert.throws(() => statExecutablePath(Buffer.alloc(0), fd), {
            errno: -2,
          });
          assert.equal(effectiveExecutableAccess(Buffer.alloc(0), fd), 2);
        },
      );

      await t.test(
        "open failure is native with original cwd bytes and no close",
        () => {
          reset();
          openErrno = 13;
          assert.throws(
            () => openLookupDirectory(cwd),
            (error) => {
              assert.equal(error instanceof PosixAccessCapabilityError, false);
              assert.equal((error as NodeJS.ErrnoException).errno, -13);
              assert.deepEqual((error as { path: Buffer }).path, cwd);
              return true;
            },
          );
          assert.equal(opens, 1);
          assert.equal(closes, 0);
        },
      );

      await t.test(
        "a close error is reported once without retrying the owned fd",
        () => {
          reset();
          const context = openLookupDirectory(cwd);
          closeErrno = 5;
          assert.throws(() => context.close(), { errno: -5 });
          context.close();
          assert.equal(closes, 1);
        },
      );

      await t.test(
        "faccessat keeps effective flags, raw bytes and native errno",
        () => {
          reset();
          owned = true;
          for (const errno of [0, 5, 62, 63]) {
            accessErrno = errno;
            trace.length = 0;
            assert.equal(effectiveExecutableAccess(relative, fd), errno);
            assert.deepEqual(trace, [
              ["faccessat", fd, Buffer.from([0x2e, 0x2f, 0xff, 0]), 1, 0x10],
              "errno",
            ]);
          }
          accessErrno = 0;
          trace.length = 0;
          assert.equal(effectiveExecutableAccess(absolutePath, -1), 0);
          assert.deepEqual(trace, [
            ["faccessat", -1, Buffer.from([0x2f, 0xff, 0]), 1, 0x10],
            "errno",
          ]);
          assert.equal(opens, 0);
        },
      );
      await t.test(
        "missing native stat symbol is an explicit capability without fallback",
        async () => {
          reset();
          missingStat = true;
          assert.throws(
            () => fresh.statExecutablePath(relative, fd),
            (error: unknown) => {
              assert.equal(
                error instanceof fresh.PosixAccessCapabilityError,
                true,
              );
              assert.equal(
                (error as NodeJS.ErrnoException).code,
                "ERR_POSIX_ACCESS_CAPABILITY",
              );
              return true;
            },
          );
          assert.deepEqual(trace, [`missing ${statSymbol}`]);
          assert.equal(opens, 0);
          assert.equal(closes, 0);
        },
      );
    } finally {
      mock.restoreAll();
      Object.defineProperty(process, "platform", platform);
      Object.defineProperty(process, "arch", arch);
    }
  });
}

test.after(() => {
  for (const pid of observedPids) {
    if (process.platform !== "win32")
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  }
  process.stdout.write(
    JSON.stringify({ posixFixtureObservedPids: observedPids, survivors: [] }) +
      "\n",
  );
});
