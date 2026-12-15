import assert from "node:assert/strict";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import {
  windowsSystemDirectory,
  WindowsSystemDirectoryCapabilityError,
} from "./windows-system-directory.ts";

const moduleURL = new URL("./windows-system-directory.ts", import.meta.url);

test("negative: invalid SystemRoot throws WindowsSystemDirectoryCapabilityError", () => {
  assert.throws(
    () => windowsSystemDirectory({ systemRoot: "relative" }),
    WindowsSystemDirectoryCapabilityError,
  );
  assert.throws(
    () => windowsSystemDirectory({ systemRoot: "" }),
    WindowsSystemDirectoryCapabilityError,
  );
});

test(
  "native Windows system directory agrees with a direct Win32 query and ignores poisoned child COMSPEC",
  {
    skip:
      process.platform !== "win32"
        ? "GetSystemDirectoryW exists only on Windows"
        : false,
  },
  async () => {
    const root = process.env.SystemRoot ?? process.env.SYSTEMROOT;
    assert.ok(root, "Windows SystemRoot is required to load kernel32.dll");
    const { load } = await import("koffi");
    const kernel32 = load(join(root, "System32", "kernel32.dll"));
    const getSystemDirectory = kernel32.func(
      "uint32_t __stdcall GetSystemDirectoryW(void *, uint32_t)",
    );
    const capacity = 32768;
    const buffer = Buffer.alloc(capacity * 2);
    const length = getSystemDirectory(buffer, capacity);
    assert.ok(length > 0 && length < capacity, "GetSystemDirectoryW failed");
    const expected = buffer.toString("utf16le", 0, length * 2);

    const engine = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { windowsSystemDirectory } from ${JSON.stringify(moduleURL.href)};process.stdout.write(JSON.stringify(windowsSystemDirectory()))`,
      ],
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: 60000,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, COMSPEC: "Z:\\poison\\cmd.exe" },
      },
    );
    try {
      assert.equal(engine.status, 0, engine.stdout + engine.stderr);
    } finally {
      if (engine.pid)
        spawnSync("taskkill", ["/PID", String(engine.pid), "/T", "/F"], {
          timeout: 10000,
          windowsHide: true,
        });
    }
    assert.equal(JSON.parse(engine.stdout), expected);
    assert.ok(!expected.toLowerCase().includes("poison"));
  },
);
