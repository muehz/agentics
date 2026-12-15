import assert from "node:assert/strict";
import fs from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import type { WindowsNativeOptions } from "./windows-lstat.ts";

type SystemDirectory = (options?: WindowsNativeOptions) => string;
const moduleURL = new URL("./windows-system-directory.ts", import.meta.url);
const implementation = fs.existsSync(moduleURL)
  ? await import(moduleURL.href)
  : {};
function systemDirectory(options?: WindowsNativeOptions): string {
  assert.equal(
    typeof implementation.windowsSystemDirectory,
    "function",
    "Windows interpreter lookup requires the native GetSystemDirectoryW helper",
  );
  return (implementation.windowsSystemDirectory as SystemDirectory)(options);
}
const success = {
  units: Array.from("C:\\Native Windows\\System32", (c) => c.charCodeAt(0)),
  errorCode: 0,
  errorMessage: "",
};

test("negative: system directory is a native result, independent of child SystemRoot and COMSPEC", () => {
  const before = { ...process.env };
  let calls = 0;
  assert.equal(
    systemDirectory({
      systemRoot: "C:\\Trusted Bootstrap",
      run: (command, args, options) => {
        calls++;
        assert.equal(
          command,
          "C:\\Trusted Bootstrap\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        );
        assert.equal(options.timeout, 10000);
        assert.equal(options.maxBuffer, 1024 * 1024);
        assert.equal(options.windowsHide, true);
        assert.equal(options.shell, false);
        assert.equal(options.cwd, undefined);
        const script = Buffer.from(args.at(-1)!, "base64").toString("utf16le");
        assert.ok(script.includes("GetSystemDirectoryW"));
        assert.ok(!script.includes("C:\\Trusted Bootstrap"));
        return { status: 0, stdout: JSON.stringify(success), stderr: "" };
      },
    }),
    "C:\\Native Windows\\System32",
  );
  assert.equal(calls, 1);
  assert.deepEqual({ ...process.env }, before);
});

test("negative: system-directory bridge errors cannot silently become an env-derived directory", () => {
  for (const result of [
    { status: null, stdout: "", stderr: "", error: new Error("timeout") },
    { status: 1, stdout: "", stderr: "Add-Type unavailable" },
    { status: 0, stdout: "broken", stderr: "" },
    { status: 0, stdout: "{}", stderr: "" },
    {
      status: 0,
      stdout: JSON.stringify({ ...success, units: [65536] }),
      stderr: "",
    },
    {
      status: 0,
      stdout: JSON.stringify({ ...success, units: [67, 0, 68] }),
      stderr: "",
    },
    {
      status: 0,
      stdout: JSON.stringify({ ...success, units: [] }),
      stderr: "",
    },
    {
      status: 0,
      stdout: JSON.stringify({ ...success, errorCode: 5 }),
      stderr: "",
    },
  ]) {
    assert.throws(
      () => systemDirectory({ systemRoot: "C:\\Windows", run: () => result }),
      (error) =>
        error instanceof Error && error.name.endsWith("CapabilityError"),
    );
  }
  assert.throws(
    () =>
      systemDirectory({
        systemRoot: "C:\\Windows",
        run: () => {
          throw new Error("start failed");
        },
      }),
    (error) => error instanceof Error && error.name.endsWith("CapabilityError"),
  );
  assert.throws(
    () =>
      systemDirectory({
        systemRoot: "C:\\Windows",
        run: () => ({
          status: 0,
          stdout: JSON.stringify({
            units: [],
            errorCode: 5,
            errorMessage: "Access is denied.",
          }),
          stderr: "",
        }),
      }),
    (error) =>
      error instanceof Error &&
      error.message.includes("GetSystemDirectory") &&
      (error as Error & { nativeCode?: number }).nativeCode === 5,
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
    // The host API supplies the exact spelling independently of the bridge.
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

test(
  "negative: GetSystemDirectoryW retries a native required-size response",
  {
    skip:
      process.platform !== "win32"
        ? "GetSystemDirectoryW exists only on Windows"
        : false,
  },
  () => {
    let calls = 0;
    const value = systemDirectory({
      run: (command, args, options) => {
        calls++;
        let script = Buffer.from(args.at(-1)!, "base64").toString("utf16le");
        const original = script;
        script = script.replace(
          /\[DllImport\("kernel32\.dll"[^\]]*\)\]\s*(?:public )?static extern uint GetSystemDirectoryW\([^;]+;/,
          `static uint GetSystemDirectoryW(StringBuilder buffer, uint size) {
      if (size < 601) return 600;
      buffer.Append(@"C:\\grown\\System32"); return (uint)buffer.Length;
    }`,
        );
        assert.notEqual(
          script,
          original,
          "native size-control replacement must bind the actual GetSystemDirectoryW declaration",
        );
        const nativeArgs = [
          ...args.slice(0, -1),
          Buffer.from(script, "utf16le").toString("base64"),
        ];
        const result = spawnSync(command, nativeArgs, options);
        try {
          return {
            status: result.status,
            stdout: String(result.stdout ?? ""),
            stderr: String(result.stderr ?? ""),
            error: result.error,
          };
        } finally {
          if (result.pid)
            spawnSync("taskkill", ["/PID", String(result.pid), "/T", "/F"], {
              timeout: 10000,
              windowsHide: true,
            });
        }
      },
    });
    assert.equal(value, "C:\\grown\\System32");
    assert.equal(calls, 1);
  },
);
