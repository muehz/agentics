import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodeByteString } from "../encoding/byte-string.ts";
import { FilesystemError } from "../platform/fs-error.ts";
import { windowsStat } from "../platform/windows-lstat.ts";
import { windowsMkdir, WindowsMkdirCapabilityError } from "./windows-mkdir.ts";

test("negative: invalid SystemRoot throws WindowsMkdirCapabilityError", () => {
  assert.throws(
    () => windowsMkdir("x", { systemRoot: "relative" }),
    WindowsMkdirCapabilityError,
  );
  assert.throws(
    () => windowsMkdir("x", { systemRoot: "" }),
    WindowsMkdirCapabilityError,
  );
});

test(
  "native mkdir handles WTF-8 cwd, preserves native error codes, and rejects NUL",
  { skip: process.platform !== "win32" },
  (t) => {
    const root = fs.mkdtempSync(join(tmpdir(), "agentics-native-cwd-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const cwd =
      root + "\\cwd-" + decodeByteString(Buffer.from([0xed, 0xa0, 0x80]));
    windowsMkdir(cwd);
    windowsMkdir("created", { cwd });
    assert.equal(windowsStat("created", { cwd }).isDirectory(), true);

    // Missing parent -> ERROR_PATH_NOT_FOUND (3), classified as not-exist
    assert.throws(
      () => windowsMkdir(join(root, "missing-parent", "child")),
      (error) =>
        error instanceof FilesystemError &&
        error.op === "mkdir" &&
        error.kind === "not-exist" &&
        (error.cause as { nativeCode: number }).nativeCode === 3,
    );

    // Invalid character -> ERROR_INVALID_NAME (123)
    assert.throws(
      () => windowsMkdir(join(root, "bad<name")),
      (error) =>
        error instanceof FilesystemError &&
        error.op === "mkdir" &&
        error.kind === "other" &&
        (error.cause as { nativeCode: number }).nativeCode === 123,
    );

    // Embedded NUL -> EINVAL (536870951)
    assert.throws(
      () => windowsMkdir(join(root, "bad\0name")),
      (error) =>
        error instanceof FilesystemError &&
        error.op === "mkdir" &&
        error.detail === "invalid argument" &&
        (error.cause as { nativeCode: number }).nativeCode === 536870951,
    );
  },
);
