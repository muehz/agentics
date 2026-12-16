import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import nativeFS from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodeByteString } from "../encoding/byte-string.ts";
import {
  ErrNotExist,
  FilesystemError,
  fromNodeError,
  isNotExist,
} from "./fs-error.ts";

test("negative: synthetic absence is immutable and classified only by identity through cycles and joins", () => {
  assert.equal(ErrNotExist.message, "file does not exist");
  assert.equal(Object.isFrozen(ErrNotExist), true);
  assert.throws(
    () => Object.assign(ErrNotExist, { message: "changed" }),
    TypeError,
  );
  const cyclic = new Error("cycle");
  cyclic.cause = cyclic;
  assert.equal(
    isNotExist(
      new AggregateError([
        cyclic,
        new Error("wrapped", { cause: ErrNotExist }),
      ]),
    ),
    true,
  );
  for (const falsePositive of [
    new Error("file does not exist"),
    Object.assign(new Error("native"), { code: "ENOENT" }),
    { ...ErrNotExist },
    cyclic,
  ])
    assert.equal(isNotExist(falsePositive), false);
  assert.equal(isNotExist(ErrNotExist), true);
});

test("filesystem errors retain raw detail without rewriting message or causes", () => {
  const detail = "colon: a/b\\c\nsecond line: detail";
  const cause = new Error("original");
  const error = new FilesystemError(
    "readdir",
    "root/a/b",
    "permission",
    detail,
    {
      cause,
    },
  );
  assert.equal(error.detail, detail);
  assert.equal(error.message, `readdir root/a/b: ${detail}`);
  assert.equal(error.cause, cause);
  assert.equal(isNotExist(error), false);
});

function nodeError(code: string, message = "original"): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code });
}

test("formats missing files for POSIX and Windows", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentics-fs-error-"));
  try {
    const file = join(dir, "x.md");
    const posix = fromNodeError("lstat", file, nodeError("ENOENT"), "linux");
    assert.equal(posix.message, `lstat ${file}: no such file or directory`);
    assert.equal(isNotExist(posix), true);
    const win = fromNodeError("lstat", file, nodeError("ENOENT"), "win32");
    assert.equal(
      win.message,
      `GetFileAttributesEx ${file}: The system cannot find the file specified.`,
    );
    const absent = join(dir, "absent", "x.md");
    assert.equal(
      fromNodeError("lstat", absent, nodeError("ENOENT"), "win32").message,
      `GetFileAttributesEx ${absent}: The system cannot find the path specified.`,
    );
    assert.equal(
      fromNodeError("stat", file, nodeError("ENOENT"), "win32").op,
      "CreateFile",
    );
    assert.equal(
      fromNodeError("open", file, nodeError("ENOENT"), "win32").op,
      "open",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("maps known POSIX errors without widening not-exist", () => {
  const cases = [
    ["ENOTDIR", "not a directory"],
    ["EACCES", "permission denied"],
    ["EEXIST", "file exists"],
    ["EISDIR", "is a directory"],
    ["ELOOP", "too many levels of symbolic links"],
  ] as const;
  for (const [code, text] of cases) {
    const error = fromNodeError("open", "target", nodeError(code), "linux");
    assert.equal(error.message, `open target: ${text}`);
    assert.equal(
      isNotExist(error),
      false,
      `${code} must not count as not-exist`,
    );
    assert.equal(error.kind, code === "EACCES" ? "permission" : "other");
  }
  assert.equal(isNotExist(new Error("no such file")), false);
});

test("negative: a Windows hard link onto an existing name reports the already-exists text, and POSIX keeps file exists", () => {
  assert.equal(
    fromNodeError("linkat", ".v.tmp view.html", nodeError("EEXIST"), "win32")
      .message,
    "linkat .v.tmp view.html: Cannot create a file when that file already exists.",
  );
  assert.equal(
    fromNodeError("linkat", ".v.tmp view.html", nodeError("EEXIST"), "linux")
      .message,
    "linkat .v.tmp view.html: file exists",
  );
});

test("maps Windows EEXIST by operation and keeps unknown messages", () => {
  assert.equal(
    fromNodeError("mkdir", "x", nodeError("EEXIST"), "win32").message,
    "mkdir x: Cannot create a file when that file already exists.",
  );
  assert.equal(
    fromNodeError("open", "x", nodeError("EEXIST"), "win32").message,
    "open x: The file exists.",
  );
  assert.equal(
    fromNodeError("open", "x", nodeError("UNKNOWN", "detail"), "linux").message,
    "open x: detail",
  );
});

test("negative: wrapped and joined filesystem causes retain absence classification and source identity", () => {
  const source = nodeError("ENOENT");
  const missing = fromNodeError("openat", "input", source);
  assert.equal(missing.cause, source);
  const wrapped = new Error("open input", { cause: missing });
  assert.equal(isNotExist(wrapped), true);
  assert.equal(
    isNotExist(
      new AggregateError([new Error("close failed"), wrapped], "joined"),
    ),
    true,
  );
  for (const code of ["EACCES", "EIO", "ELOOP", "ENOTDIR"]) {
    const other = fromNodeError("openat", "input", nodeError(code));
    assert.equal(
      isNotExist(
        new AggregateError(
          [new Error("wrapper", { cause: other }), new Error("close failed")],
          "joined",
        ),
      ),
      false,
      code,
    );
  }
  assert.equal(isNotExist(new Error("ENOENT")), false);
  const cyclic = new Error("cycle");
  cyclic.cause = cyclic;
  assert.equal(isNotExist(cyclic), false);
});

test("Windows missing-parent wording uses the failing filename rather than the diagnostic label", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentics-fs-label-"));
  try {
    const source = Object.assign(nodeError("ENOENT"), {
      path: join(dir, "absent", "child"),
    });
    assert.equal(
      fromNodeError("openat", "child", source, "win32", source.path).message,
      "openat child: The system cannot find the path specified.",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Windows missing-parent probe uses canonical WTF-8 pathname bytes", (t) => {
  const parent = Buffer.from([0x70, 0x2d, 0xed, 0xb3, 0xbe]);
  let observed: unknown;
  t.mock.method(nativeFS, "statSync", (name: unknown) => {
    observed = name;
    throw nodeError("ENOENT");
  });
  syncBuiltinESMExports();
  try {
    const name = decodeByteString(parent) + "/leaf";
    assert.equal(
      fromNodeError("openat", "leaf", nodeError("ENOENT"), "win32", name)
        .detail,
      "The system cannot find the path specified.",
    );
    assert.ok(Buffer.isBuffer(observed));
    assert.deepEqual(observed, parent);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
