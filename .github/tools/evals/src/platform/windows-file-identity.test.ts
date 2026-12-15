import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { windowsPathUnits } from "./fs-path.ts";
import type { WindowsNativeOptions } from "./windows-lstat.ts";

type IdentityOptions = WindowsNativeOptions & { cwd?: string };
type SameFile = (
  left: string,
  right: string,
  options?: IdentityOptions,
) => boolean;
const moduleURL = new URL("./windows-file-identity.ts", import.meta.url);
const implementation = fs.existsSync(moduleURL)
  ? await import(moduleURL.href)
  : {};
function sameFile(
  left: string,
  right: string,
  options?: IdentityOptions,
): boolean {
  assert.equal(
    typeof implementation.windowsSameFile,
    "function",
    "Windows ErrDot exceptions require both native Lstat observations and Go file identity",
  );
  return (implementation.windowsSameFile as SameFile)(left, right, options);
}

test("negative: native identity carries both original Go byte paths and explicit cwd only as data", () => {
  const left = decodeByteString(
    Buffer.from([0x61, 0xed, 0xa0, 0x80, 0xff, 0x00]),
  );
  const right = "right/../link/";
  const cwd = decodeByteString(
    Buffer.concat([Buffer.from("C:\\cwd-"), Buffer.from([0xed, 0xa0, 0x80])]),
  );
  const previous = process.cwd();
  let calls = 0;
  assert.equal(
    sameFile(left, right, {
      cwd,
      systemRoot: "C:\\Windows",
      run: (command, args, options) => {
        calls++;
        assert.equal(
          command,
          "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        );
        assert.equal(
          options.cwd,
          undefined,
          "Node cwd would replace raw WTF8 units",
        );
        assert.equal(options.timeout, 10000);
        assert.equal(options.maxBuffer, 1024 * 1024);
        assert.equal(options.shell, false);
        assert.equal(options.windowsHide, true);
        const request = JSON.parse(options.input as string);
        assert.deepEqual(request.nameUnits, windowsPathUnits(left));
        assert.deepEqual(request.right.nameUnits, windowsPathUnits(right));
        assert.deepEqual(request.cwdUnits, windowsPathUnits(cwd));
        assert.equal(request.bytes, encodeByteString(left).length);
        assert.equal(request.right.bytes, encodeByteString(right).length);
        const script = Buffer.from(args.at(-1)!, "base64").toString("utf16le");
        assert.ok(script.includes("SetCurrentDirectoryW"));
        assert.ok(script.includes("GetFileAttributesExW"));
        assert.ok(script.includes("GetFileInformationByHandle"));
        assert.ok(!script.includes(right));
        return { status: 0, stdout: '{"same":true}', stderr: "" };
      },
    }),
    true,
  );
  assert.equal(calls, 1);
  assert.equal(process.cwd(), previous);
});

test("negative: native not-same and unavailable transport have different outcomes", () => {
  const options = { systemRoot: "C:\\Windows" };
  assert.equal(
    sameFile("missing", "missing", {
      ...options,
      run: () => ({ status: 0, stdout: '{"same":false}', stderr: "" }),
    }),
    false,
  );
  for (const result of [
    { status: null, stdout: "", stderr: "", error: new Error("timeout") },
    { status: 1, stdout: "", stderr: "compiler unavailable" },
    { status: 0, stdout: "garbage", stderr: "" },
    { status: 0, stdout: "null", stderr: "" },
    { status: 0, stdout: "{}", stderr: "" },
    { status: 0, stdout: '{"same":0}', stderr: "" },
    { status: 0, stdout: '{"same":true,"errorCode":5}', stderr: "" },
  ])
    assert.throws(
      () => sameFile("a", "b", { ...options, run: () => result }),
      (error) =>
        error instanceof Error && error.name.endsWith("CapabilityError"),
    );
  assert.throws(
    () =>
      sameFile("a", "b", {
        ...options,
        run: () => {
          throw new Error("start failed");
        },
      }),
    (error) => error instanceof Error && error.name.endsWith("CapabilityError"),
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

test(
  "negative: native lazy identity failures return not-same after both Lstats, with Go open flags",
  {
    skip:
      process.platform !== "win32"
        ? "Windows file identity requires native Windows APIs"
        : false,
  },
  () => {
    assert.equal(
      sameFile("first", "second", {
        run: (command, args, options) => {
          const original = Buffer.from(args.at(-1)!, "base64").toString(
            "utf16le",
          );
          let script = original.replace(
            /\[DllImport\("kernel32\.dll"[^\]]*\)\]\s*static extern bool GetFileAttributesExW\(string name, int level, out AgenticsAttributeData data\);/,
            `static int observations;
      static bool GetFileAttributesExW(string name, int level, out AgenticsAttributeData data) { observations++; data=new AgenticsAttributeData(); return true; }`,
          );
          assert.notEqual(
            script,
            original,
            "fake metadata must bind the native Lstat observation",
          );
          const withMetadata = script;
          script = script.replace(
            /\[DllImport\("kernel32\.dll"[^\]]*\)\]\s*static extern IntPtr CreateFileW\([^;]+;/,
            `static IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template) {
        if (observations != 2 || access != 0 || share != 0 || disposition != 3 || flags != 0x02200000) throw new Exception("identity acquisition order or flags differ from Go");
        return new IntPtr(-1);
      }`,
          );
          assert.notEqual(
            script,
            withMetadata,
            "failure control must bind the lazy native identity open",
          );
          const child = spawnSync(
            command,
            [
              ...args.slice(0, -1),
              Buffer.from(script, "utf16le").toString("base64"),
            ],
            options,
          );
          try {
            return {
              status: child.status,
              stdout: String(child.stdout ?? ""),
              stderr: String(child.stderr ?? ""),
              error: child.error,
            };
          } finally {
            if (child.pid)
              spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
                timeout: 10000,
                windowsHide: true,
              });
          }
        },
      }),
      false,
    );
  },
);
