import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import { strict as assert } from "node:assert";
import { test } from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { fixtureTempDir as tmpdir } from "../platform/testing/fs-fixtures.ts";
import { spawnSync } from "node:child_process";
import { expectedJson } from "../testing/binary-expectations.ts";
import { inputTree } from "../encoding/vectors/fixture-inputs.ts";
import {
  backupSkipReason,
  operationFailure,
} from "../testing/windows-capability.ts";
import {
  queryWindowsFileInfo,
  WindowsFileInfoError,
} from "./windows-file-info.ts";
import {
  queryWindowsReadDir,
  WindowsReadDirCapabilityError,
} from "./windows-read-dir.ts";

test(
  "native enumeration returns record attributes and identity without opening a denied child",
  { skip: process.platform !== "win32", timeout: 90000 },
  async (t) => {
    const base = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-native-directory-"),
    );
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    const child = path.join(base, "child");
    await fs.writeFile(child, "private");
    const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT!;
    const source = String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=New-Object System.Text.UTF8Encoding($false)
$request=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$acl=[System.IO.File]::GetAccessControl([string]$request.name)
$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User
$rule=New-Object System.Security.AccessControl.FileSystemAccessRule($sid,[System.Security.AccessControl.FileSystemRights]::ReadData,[System.Security.AccessControl.AccessControlType]::Deny)
if($request.deny){$acl.AddAccessRule($rule)}else{$acl.RemoveAccessRuleSpecific($rule)}
[System.IO.File]::SetAccessControl([string]$request.name,$acl)
`;
    const acl = (deny: boolean) => {
      const result = spawnSync(
        path.join(systemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(source, "utf16le").toString("base64"),
        ],
        {
          input: JSON.stringify({ name: child, deny }),
          encoding: "utf8",
          windowsHide: true,
          shell: false,
          timeout: 10000,
          maxBuffer: 1024 * 1024,
        },
      );
      assert.equal(result.status, 0, result.stdout + result.stderr);
    };
    const fixtureInput = inputTree(base);
    acl(true);
    try {
      // An elevated token with a backup privilege opens a denied child, so
      // probe the engine's own query before asserting the refusal.
      const probe = await operationFailure(() => queryWindowsFileInfo([child]));
      const denied = (error: unknown) =>
        error instanceof WindowsFileInfoError && error.nativeCode === 5;
      await t.test(
        "the engine's query of the denied child is refused",
        {
          skip: backupSkipReason(
            probe !== undefined && denied(probe.error),
            "the ReadData deny for the engine's open",
          ),
        },
        () => {
          assert.throws(() => queryWindowsFileInfo([child]), denied);
        },
      );
      const result = queryWindowsReadDir(base);
      assert.equal(result.entries.length, 1);
      assert.equal(result.entries[0]!.name, "child");
      assert.equal(result.entries[0]!.attributes & 0x10, 0);
      const info = await fs.lstat(base, { bigint: true });
      assert.equal(result.id, info.ino);
      assert.equal(result.volume, info.dev);
      const found = await expectedJson<boolean>({
        id: "storage/windows-read-dir-denied-child",
        base,
        input: { child: "private" },
        trees: fixtureInput,
        controls: { deny: "ReadData", principal: "current" },
      });
      assert.equal(found, true);
    } finally {
      acl(false);
    }
    assert.equal(await fs.readFile(child, "utf8"), "private");
  },
);
test(
  "negative: the native enumeration stops after the limit instead of returning the whole directory",
  { skip: process.platform !== "win32", timeout: 90000 },
  async (t) => {
    const base = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-native-limit-"),
    );
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    const names = Array.from(
      { length: 25 },
      (_, i) => `f${String(i).padStart(3, "0")}`,
    );
    await Promise.all(names.map((n) => fs.writeFile(path.join(base, n), "")));
    // The adapter returns the native records untouched, so a short list here
    // means the helper itself stopped enumerating.
    const limited = queryWindowsReadDir(base, { limit: 4 });
    assert.equal(limited.entries.length, 4);
    assert.ok(limited.entries.every((entry) => names.includes(entry.name)));
    assert.equal(new Set(limited.entries.map((e) => e.name)).size, 4);
    assert.equal(queryWindowsReadDir(base, { limit: 25 }).entries.length, 25);
    assert.equal(queryWindowsReadDir(base, { limit: 100 }).entries.length, 25);
    assert.equal(queryWindowsReadDir(base).entries.length, 25);
  },
);

test("negative: an invalid native listing limit is refused before any native call", () => {
  for (const limit of [0, -1, 1.5, Number.NaN, 2 ** 31])
    assert.throws(
      () => queryWindowsReadDir("x", { systemRoot: "C:\\Windows", limit }),
      {
        name: "RangeError",
        message: `directory limit must be a positive 32-bit integer, got ${String(limit)}`,
      },
    );
});

test("negative: invalid SystemRoot throws WindowsReadDirCapabilityError", () => {
  assert.throws(
    () => queryWindowsReadDir("C:\\x", { systemRoot: "relative" }),
    WindowsReadDirCapabilityError,
  );
  assert.throws(
    () => queryWindowsReadDir("C:\\x", { systemRoot: "" }),
    WindowsReadDirCapabilityError,
  );
});
