import assert from "node:assert/strict";
import {
  fstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { decodeByteString } from "../encoding/byte-string.ts";
import {
  closeFile,
  closeRoot,
  createCandidate,
  linkCandidate,
  loadRootedPosix,
  openRootDir,
  removeAt,
  writeAll,
} from "./view-rooted-posix.ts";

function directory(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "agentics-rooted-view-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("rooted posix publication: rejects an unsupported platform before loading", (t) => {
  const dir = directory(t);
  const load = t.mock.fn(() => {
    throw new Error("unexpected load");
  });
  assert.throws(
    () => loadRootedPosix({ platform: "win32", load }).openRootDir(dir),
    {
      name: "RootedPublicationCapabilityError",
      message: /unsupported win32/,
    },
  );
  assert.equal(load.mock.callCount(), 0);
  assert.deepEqual(readdirSync(dir), []);
});

test("rooted posix publication: reports loader failures without including a path", (t) => {
  const dir = directory(t);
  assert.throws(
    () =>
      loadRootedPosix({
        platform: "linux",
        load: () => {
          throw new Error(dir);
        },
      }).openRootDir(dir),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, "RootedPublicationCapabilityError");
      assert.match(error.message, /koffi/);
      assert.ok(!error.message.includes(dir));
      return true;
    },
  );
  assert.deepEqual(readdirSync(dir), []);
});

test("rooted posix publication: binds every symbol before opening the directory", (t) => {
  const dir = directory(t);
  const nativeCall = t.mock.fn(() => -1);
  assert.throws(
    () =>
      loadRootedPosix({
        platform: "linux",
        load: () => ({
          errno: () => 2,
          load: () => ({
            func: (signature: string) => {
              if (signature.startsWith("int unlinkat(")) throw new Error(dir);
              return nativeCall;
            },
          }),
        }),
      }).openRootDir(dir),
    { name: "RootedPublicationCapabilityError", message: /unlinkat/ },
  );
  assert.equal(nativeCall.mock.callCount(), 0);
  assert.deepEqual(readdirSync(dir), []);
});

test("rooted posix publication: forwards path bytes and a variadic mode", () => {
  const bindings = new Map<string, (...args: unknown[]) => number>();
  const calls: unknown[][] = [];
  const ops = loadRootedPosix({
    platform: "linux",
    load: () => ({
      errno: () => {
        calls.push(["errno"]);
        return 17;
      },
      load: (name: string | null) => {
        assert.equal(name, null);
        return {
          func: (signature: string) => {
            const call = (...args: unknown[]) => {
              calls.push(args);
              return -1;
            };
            bindings.set(signature, call);
            return call;
          },
        };
      },
    }),
  });
  const root = { fd: 42, path: "root" };
  const name = decodeByteString(new Uint8Array([0x76, 0xff]));
  assert.throws(() => ops.createCandidate(root, name), {
    code: "EEXIST",
    syscall: "openat",
    path: name,
  });
  assert.equal(bindings.size, 4);
  assert.match(
    [...bindings.keys()].find((signature) => / openat\(/.test(signature))!,
    /, \.\.\.\)$/,
  );
  assert.equal(calls.length, 2);
  const [fd, path, flags, kind, mode] = calls[0]!;
  assert.equal(fd, root.fd);
  assert.deepEqual(path, Buffer.from([0x76, 0xff, 0]));
  assert.ok((Number(flags) & 0x80000) !== 0);
  assert.equal(kind, "unsigned int");
  assert.equal(mode, 0o600);
  assert.deepEqual(calls[1], ["errno"]);

  calls.length = 0;
  assert.throws(() => ops.createCandidate(root, "before\0after"), {
    code: "EINVAL",
    syscall: "openat",
    path: "before\0after",
  });
  assert.deepEqual(calls, []);
});

const skipNative =
  process.platform !== "linux" && process.platform !== "darwin"
    ? "requires native Linux or macOS filesystem calls"
    : false;

test(
  "rooted posix publication: pins a symlinked root and creates one exclusive close-on-exec file",
  { skip: skipNative },
  (t) => {
    const dir = directory(t);
    const actual = join(dir, "actual");
    mkdirSync(actual);
    const alias = join(dir, "alias");
    symlinkSync(actual, alias, "dir");
    const require = createRequire(import.meta.url);
    const koffi: typeof import("koffi") = require("koffi");
    const libc = koffi.load(
      process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : null,
    );
    const fcntl = libc.func("int fcntl(int fd, int cmd, ...)");
    const root = openRootDir(alias);
    t.after(() => closeRoot(root));
    const candidate = createCandidate(root, ".draft");
    const body = Buffer.from("viewer body\n");
    try {
      assert.equal(fstatSync(candidate.fd).mode & 0o777, 0o600);
      assert.equal(fcntl(candidate.fd, 1), 1, "F_GETFD reports FD_CLOEXEC");
      assert.equal(writeAll(candidate, body), body.length);
      assert.throws(() => createCandidate(root, ".draft"), {
        code: "EEXIST",
        syscall: "openat",
      });
    } finally {
      closeFile(candidate);
    }
    linkCandidate(root, ".draft", "final");
    assert.throws(() => linkCandidate(root, ".draft", "final"), {
      code: "EEXIST",
      syscall: "linkat",
    });
    removeAt(root, ".draft");
    assert.deepEqual(readFileSync(join(actual, "final")), body);
    assert.deepEqual(readdirSync(actual), ["final"]);
  },
);

test(
  "rooted posix publication: reports missing and non-directory roots",
  { skip: skipNative },
  (t) => {
    const dir = directory(t);
    const missing = join(dir, "missing");
    const file = join(dir, "file");
    writeFileSync(file, "regular file");
    assert.throws(() => openRootDir(missing), {
      code: "ENOENT",
      syscall: "open",
      path: missing,
    });
    assert.throws(() => openRootDir(file), {
      code: "ENOTDIR",
      syscall: "open",
      path: file,
    });
    assert.deepEqual(readdirSync(dir), ["file"]);
  },
);

test(
  "rooted posix publication: retains the exact non-UTF-8 bytes on disk",
  {
    skip:
      process.platform === "linux"
        ? false
        : "requires a Linux filesystem that accepts arbitrary filename bytes",
  },
  (t) => {
    const dir = directory(t);
    const bytes = Buffer.from([0x61, 0xff]);
    const name = decodeByteString(bytes);
    const root = openRootDir(dir);
    t.after(() => closeRoot(root));
    closeFile(createCandidate(root, name));
    assert.deepEqual(readdirSync(dir, { encoding: "buffer" }), [bytes]);
    removeAt(root, name);
    assert.deepEqual(readdirSync(dir), []);
  },
);
