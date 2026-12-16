import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodeByteString } from "../encoding/byte-string.ts";
import {
  windowsSameFile as sameFile,
  WindowsFileIdentityCapabilityError,
} from "./windows-file-identity.ts";

test("negative: invalid SystemRoot throws WindowsFileIdentityCapabilityError", () => {
  assert.throws(
    () => sameFile("a", "b", { systemRoot: "relative" }),
    WindowsFileIdentityCapabilityError,
  );
  assert.throws(
    () => sameFile("a", "b", { systemRoot: "" }),
    WindowsFileIdentityCapabilityError,
  );
});

test(
  "native Windows identity distinguishes hardlinks, aliases, sharing and missing paths",
  {
    skip:
      process.platform !== "win32"
        ? "Windows file identity requires native Windows APIs"
        : false,
  },
  async (t) => {
    const root = process.env.SystemRoot ?? process.env.SYSTEMROOT;
    assert.ok(root, "Windows SystemRoot is required to load kernel32.dll");
    const { load } = await import("koffi");
    const kernel32 = load(join(root, "System32", "kernel32.dll"));
    const createFile = kernel32.func(
      "intptr_t __stdcall CreateFileW(void *, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)",
    );
    const closeHandle = kernel32.func(
      "int32_t __stdcall CloseHandle(intptr_t)",
    );
    const deleteFile = kernel32.func("int32_t __stdcall DeleteFileW(void *)");
    const getLastError = kernel32.func("uint32_t __stdcall GetLastError()");
    const nativePath = (path: string) => Buffer.from(`${path}\0`, "utf16le");

    const previous = process.cwd();
    const scratch = fs.mkdtempSync(join(tmpdir(), "agentics-file-identity-"));
    t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
    const cwd = join(scratch, "cwd-😀");
    fs.mkdirSync(cwd);
    fs.writeFileSync(join(cwd, "file"), "payload");
    fs.writeFileSync(join(cwd, "other"), "payload");
    fs.linkSync(join(cwd, "file"), join(cwd, "hardlink"));
    fs.mkdirSync(join(cwd, "directory"));
    fs.symlinkSync(join(cwd, "directory"), join(cwd, "junction-a"), "junction");
    fs.symlinkSync(join(cwd, "directory"), join(cwd, "junction-b"), "junction");
    const cases: {
      left: string;
      right: string;
      expected: boolean;
      label: string;
    }[] = [
      { left: "file", right: "file", expected: true, label: "same spelling" },
      { left: "file", right: "hardlink", expected: true, label: "hardlink" },
      {
        left: "file",
        right: "other",
        expected: false,
        label: "distinct same contents",
      },
      {
        left: "missing",
        right: "missing",
        expected: false,
        label: "missing both",
      },
      {
        left: "file",
        right: "missing",
        expected: false,
        label: "missing right",
      },
      {
        left: "bad\0name",
        right: "file",
        expected: false,
        label: "embedded NUL",
      },
      { left: "", right: "file", expected: false, label: "empty name" },
      {
        left: "junction-a",
        right: "junction-b",
        expected: false,
        label: "distinct junction identities",
      },
      {
        left: "junction-a/",
        right: "junction-b/",
        expected: true,
        label: "terminal separators follow junction targets",
      },
      {
        left: "directory",
        right: "junction-a/",
        expected: true,
        label: "loaded target versus lazy directory",
      },
      {
        left: "junction-a",
        right: "junction-a",
        expected: true,
        label: "loaded reparse identity",
      },
    ];
    let symlinkDenial: string | undefined;
    try {
      fs.symlinkSync("file", join(cwd, "symlink-a"), "file");
      fs.symlinkSync("file", join(cwd, "symlink-b"), "file");
      cases.push(
        {
          left: "symlink-a",
          right: "symlink-b",
          expected: false,
          label: "distinct symlinks to one target",
        },
        {
          left: "symlink-a",
          right: "symlink-a",
          expected: true,
          label: "same symlink",
        },
        {
          left: "symlink-a",
          right: "file",
          expected: false,
          label: "symlink versus target",
        },
      );
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EACCES") throw error;
      symlinkDenial = `Windows denied file symlink creation (${code})`;
    }
    for (const row of cases)
      await t.test(row.label, () => {
        assert.equal(sameFile(row.left, row.right, { cwd }), row.expected);
      });
    if (symlinkDenial)
      await t.test("native file symlinks", { skip: symlinkDenial }, () => {});

    await t.test("WTF8 native filename", () => {
      const rawName = decodeByteString(Buffer.from([0x72, 0xed, 0xa0, 0x80]));
      // Pass the lone UTF-16 unit directly to Win32 for creation and cleanup.
      const path = nativePath(join(cwd, "r\ud800"));
      // CREATE_NEW, FILE_ATTRIBUTE_NORMAL.
      const handle = createFile(path, 0, 7, null, 1, 0x80, null);
      if (handle === -1)
        assert.fail(
          `CreateFileW rejected the raw filename (${getLastError()})`,
        );
      try {
        assert.equal(closeHandle(handle), 1);
        assert.equal(sameFile(rawName, rawName, { cwd }), true);
      } finally {
        if (!deleteFile(path))
          assert.fail(
            `DeleteFileW rejected the raw filename (${getLastError()})`,
          );
      }
    });

    await t.test("identity lookup with a held reader", () => {
      // GENERIC_READ, all share modes, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL.
      const held = createFile(
        nativePath(join(cwd, "file")),
        0x80000000,
        7,
        null,
        3,
        0x80,
        null,
      );
      if (held === -1)
        assert.fail(`CreateFileW could not hold a reader (${getLastError()})`);
      try {
        assert.equal(sameFile("file", "file", { cwd }), true);
        assert.equal(sameFile("file", "hardlink", { cwd }), true);
        if (!symlinkDenial)
          assert.equal(
            sameFile("symlink-a", "symlink-a", { cwd }),
            true,
            "an already-loaded reparse identity must not reopen its target",
          );
      } finally {
        assert.equal(closeHandle(held), 1);
      }
    });
    assert.equal(process.cwd(), previous);
    assert.equal(
      sameFile("file", "hardlink", { cwd: join(cwd, "absent") }),
      false,
    );
  },
);
