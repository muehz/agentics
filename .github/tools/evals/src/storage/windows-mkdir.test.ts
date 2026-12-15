import assert from "node:assert/strict";
import { test } from "node:test";
import { windowsMkdir, WindowsMkdirCapabilityError } from "./windows-mkdir.ts";
import { FilesystemError } from "../platform/fs-error.ts";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeByteString } from "../encoding/byte-string.ts";
import {
  queryWindowsNative,
  windowsNativePathSource,
  windowsPathUnits,
} from "../platform/windows-lstat.ts";

test(
  "negative: native queries inherit the actual WTF8 cwd without Node replacement",
  { skip: process.platform !== "win32" },
  (t) => {
    const root = fs.mkdtempSync(join(tmpdir(), "agentics-native-cwd-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const cwd =
      root + "\\cwd-" + decodeByteString(Buffer.from([0xed, 0xa0, 0x80]));
    windowsMkdir(cwd);
    const scriptPath = join(root, "child.mjs");
    fs.writeFileSync(
      scriptPath,
      `import {windowsMkdir} from ${JSON.stringify(new URL("./windows-mkdir.ts", import.meta.url).href)}; import {windowsStat} from ${JSON.stringify(new URL("../platform/windows-lstat.ts", import.meta.url).href)}; windowsMkdir('created'); if (!windowsStat('created').isDirectory()) throw new Error('native cwd mismatch'); console.log('native cwd preserved');`,
    );
    const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
${windowsNativePathSource}
'@
$request = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = [string]$request.executable
$start.Arguments = '"' + [string]$request.scriptPath + '"'
$start.WorkingDirectory = [AgenticsWindowsPath]::Units([uint16[]]$request.nativeCwd)
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$child = [System.Diagnostics.Process]::Start($start)
$stdout = $child.StandardOutput.ReadToEndAsync()
$stderr = $child.StandardError.ReadToEndAsync()
try {
  if (-not $child.WaitForExit(7000)) { & "$env:SystemRoot\System32\taskkill.exe" /PID $child.Id /T /F | Out-Null; throw 'owned child exceeded deadline' }
  ConvertTo-Json -InputObject @{code=$child.ExitCode; stdout=$stdout.Result; stderr=$stderr.Result} -Compress
} finally { if (-not $child.HasExited) { $child.Kill() }; $child.Dispose() }
`;
    const result = queryWindowsNative("unused", script, {
      executable: process.execPath,
      scriptPath,
      nativeCwd: windowsPathUnits(cwd),
    }) as { code: number; stdout: string; stderr: string };
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout.trim(), "native cwd preserved");
  },
);

test("negative: native mkdir preserves each native errno and original argument", () => {
  for (const code of [2, 3, 5, 53, 123, 267, 536870951]) {
    const name = "raw/../bad<name";
    const message = code === 536870951 ? "invalid argument" : `native ${code}`;
    let calls = 0;
    assert.throws(
      () =>
        windowsMkdir(name, {
          systemRoot: "C:\\Windows",
          run: (_command, args, settings) => {
            calls++;
            assert.equal(settings.timeout, 10000);
            assert.equal(settings.maxBuffer, 1024 * 1024);
            assert.equal(settings.windowsHide, true);
            assert.equal(settings.shell, false);
            assert.equal(JSON.parse(settings.input as string).name, name);
            const source = Buffer.from(args.at(-1)!, "base64").toString(
              "utf16le",
            );
            assert.ok(source.includes("CreateDirectoryW"));
            assert.ok(!source.includes(name));
            return {
              status: 0,
              stdout: JSON.stringify({
                errorCode: code,
                errorMessage: message,
              }),
              stderr: "",
            };
          },
        }),
      (error) => {
        assert.ok(error instanceof FilesystemError);
        assert.equal(error.op, "mkdir");
        assert.equal(error.path, name);
        assert.equal(error.detail, message);
        assert.equal((error.cause as { nativeCode: number }).nativeCode, code);
        assert.equal(
          error.kind,
          [2, 3, 53].includes(code)
            ? "not-exist"
            : code === 5
              ? "permission"
              : "other",
        );
        return true;
      },
    );
    assert.equal(calls, 1);
  }
});

test("negative: native mkdir rejects transport failures and malformed responses", () => {
  for (const response of [
    { status: null, stdout: "", stderr: "", error: new Error("timeout") },
    { status: 1, stdout: "", stderr: "compile failed" },
    ...[
      "null",
      "{}",
      "garbage",
      '{"errorCode":0,"errorMessage":"wrong"}',
      '{"errorCode":-1,"errorMessage":"bad"}',
    ].map((stdout) => ({ status: 0, stdout, stderr: "" })),
  ])
    assert.throws(
      () =>
        windowsMkdir("x", { systemRoot: "C:\\Windows", run: () => response }),
      WindowsMkdirCapabilityError,
    );
  assert.throws(
    () =>
      windowsMkdir("x", {
        systemRoot: "C:\\Windows",
        run: () => {
          throw new Error("startup");
        },
      }),
    WindowsMkdirCapabilityError,
  );
});

test("negative: native mkdir validates the response bounds on both sides", () => {
  const run = (stdout: string) => () => ({ status: 0, stdout, stderr: "" });
  let operation: unknown;
  assert.equal(
    windowsMkdir("x", {
      systemRoot: "C:\\Windows",
      run: (_command, _args, settings) => {
        operation = JSON.parse(settings.input as string).operation;
        return run('{"errorCode":0,"errorMessage":""}')();
      },
    }),
    undefined,
  );
  assert.equal(operation, "mkdir");
  for (const stdout of [
    '{"errorCode":1.5,"errorMessage":"fraction"}',
    '{"errorCode":4294967296,"errorMessage":"too large"}',
    '{"errorCode":5,"errorMessage":5}',
    '{"errorCode":5,"errorMessage":""}',
    '{"errorCode":536870951,"errorMessage":"other"}',
  ])
    assert.throws(
      () => windowsMkdir("x", { systemRoot: "C:\\Windows", run: run(stdout) }),
      (error) => {
        assert.ok(error instanceof WindowsMkdirCapabilityError, stdout);
        assert.equal(
          error.message,
          "Windows Mkdir unavailable: invalid response",
        );
        assert.equal(error.name, "WindowsMkdirCapabilityError");
        return true;
      },
    );
  assert.throws(
    () =>
      windowsMkdir("x", {
        systemRoot: "C:\\Windows",
        run: run('{"errorCode":4294967295,"errorMessage":"largest"}'),
      }),
    (error) =>
      error instanceof FilesystemError &&
      error.detail === "largest" &&
      (error.cause as { nativeCode: number }).nativeCode === 4294967295,
  );
});

test("negative: native mkdir startup failure keeps its cause chain", () => {
  const startup = new Error("startup");
  assert.throws(
    () =>
      windowsMkdir("x", {
        systemRoot: "C:\\Windows",
        run: () => {
          throw startup;
        },
      }),
    (error) => {
      assert.ok(error instanceof WindowsMkdirCapabilityError);
      assert.equal(
        error.message,
        "Windows Mkdir unavailable: native creation failed",
      );
      assert.equal((error.cause as Error).cause, startup);
      return true;
    },
  );
});
