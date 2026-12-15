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
import { windowsPathUnits } from "../platform/fs-path.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import {
  backupSkipReason,
  operationFailure,
} from "../testing/windows-capability.ts";

test("negative: enumeration preserves unpaired units and rejects malformed native names", () => {
  const name = decodeByteString(Buffer.from("edb3be", "hex"));
  const result = queryWindowsReadDir(name, {
    systemRoot: "C:\\Windows",
    run: (_command, _args, settings) => {
      assert.deepEqual(JSON.parse(settings.input as string), [0xdcfe]);
      return {
        status: 0,
        stdout: JSON.stringify({
          ...success,
          entries: [
            { nameUnits: [0xdcfe], attributes: 0, tag: 0 },
            { nameUnits: [0xfffd], attributes: 0, tag: 0 },
          ],
        }),
        stderr: "",
      };
    },
  });
  assert.deepEqual(
    result.entries.map((entry) =>
      Buffer.from(encodeByteString(entry.name)).toString("hex"),
    ),
    ["edb3be", "efbfbd"],
  );
  for (const nameUnits of [
    null,
    "child",
    ["65"],
    [-1],
    [65536],
    [1.5],
    [null],
    [],
    [0],
    [47],
    [92],
    [46],
    [46, 46],
  ])
    assert.throws(
      () =>
        queryWindowsReadDir("x", {
          systemRoot: "C:\\Windows",
          run: () => ({
            status: 0,
            stdout: JSON.stringify({
              ...success,
              entries: [{ nameUnits, attributes: 0, tag: 0 }],
            }),
            stderr: "",
          }),
        }),
      WindowsReadDirCapabilityError,
    );
});
import {
  queryWindowsFileInfo,
  WindowsFileInfoError,
} from "./windows-file-info.ts";
import {
  queryWindowsReadDir,
  WindowsReadDirCapabilityError,
  WindowsReadDirError,
  windowsReadDirLimitVariable,
} from "./windows-read-dir.ts";
import { windowsReadDirEnvironment } from "./windows-read-dir.ts";

const success = {
  entries: [{ nameUnits: windowsPathUnits("child"), attributes: 16, tag: 0 }],
  volume: "42",
  id: "314",
  errorCode: 0,
  errorMessage: "",
  operation: "",
};
test("native enumeration transports names as JSON and bounds execution", () => {
  const name = "C:\\x';throw 'injected';#";
  const result = queryWindowsReadDir(name, {
    systemRoot: "C:\\Windows",
    run(command, args, settings) {
      assert.equal(
        command,
        "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      );
      assert.deepEqual(
        JSON.parse(settings.input as string),
        windowsPathUnits(name),
      );
      assert.equal(settings.shell, false);
      assert.equal(settings.windowsHide, true);
      assert.equal(settings.timeout, 10000);
      assert.equal(settings.maxBuffer, 1024 * 1024);
      assert.equal(
        Buffer.from(args.at(-1)!, "base64").toString("utf16le").includes(name),
        false,
      );
      return { status: 0, stdout: JSON.stringify(success), stderr: "" };
    },
  });
  assert.deepEqual(result, {
    entries: [{ name: "child", attributes: 16, tag: 0 }],
    volume: 42n,
    id: 314n,
  });
});
test("negative: native enumeration errors discard partial entries and preserve operation", () => {
  assert.throws(
    () =>
      queryWindowsReadDir("x", {
        systemRoot: "C:\\Windows",
        run: () => ({
          status: 0,
          stdout: JSON.stringify({
            ...success,
            operation: "GetFileInformationByHandleEx",
            errorCode: 5,
            errorMessage: "Access is denied.",
          }),
          stderr: "",
        }),
      }),
    (error) =>
      error instanceof WindowsReadDirError &&
      error.nativeCode === 5 &&
      error.operation === "GetFileInformationByHandleEx",
  );
  for (const stdout of [
    "oops",
    "{}",
    JSON.stringify({ ...success, id: "-1" }),
    JSON.stringify({
      ...success,
      entries: [
        { nameUnits: windowsPathUnits("../escape"), attributes: 0, tag: 0 },
      ],
    }),
  ])
    assert.throws(
      () =>
        queryWindowsReadDir("x", {
          systemRoot: "C:\\Windows",
          run: () => ({ status: 0, stdout, stderr: "" }),
        }),
      WindowsReadDirCapabilityError,
    );
});

test("negative: enumeration capability failures never become absent directories", () => {
  const cause = new Error("deadline exceeded");
  for (const run of [
    () => {
      throw cause;
    },
    () => ({ status: null, stdout: "", stderr: "", error: cause }),
    () => ({ status: 1, stdout: "", stderr: "native failed" }),
  ])
    assert.throws(
      () => queryWindowsReadDir("x", { systemRoot: "C:\\Windows", run }),
      WindowsReadDirCapabilityError,
    );
  for (const root of ["", "relative", "\\Windows"])
    assert.throws(
      () => queryWindowsReadDir("x", { systemRoot: root }),
      WindowsReadDirCapabilityError,
    );
  for (const value of [
    { ...success, volume: "4294967296" },
    { ...success, id: "18446744073709551616" },
    { ...success, id: "", volume: "42" },
    { ...success, errorCode: 0, errorMessage: "ignored" },
    {
      ...success,
      errorCode: 2,
      errorMessage: "absent",
      operation: "unapproved",
    },
    {
      ...success,
      entries: [
        { nameUnits: windowsPathUnits("child"), attributes: -1, tag: 0 },
      ],
    },
    {
      ...success,
      entries: [
        {
          nameUnits: windowsPathUnits("child"),
          attributes: 0,
          tag: 4294967296,
        },
      ],
    },
  ])
    assert.throws(
      () =>
        queryWindowsReadDir("x", {
          systemRoot: "C:\\Windows",
          run: () => ({ status: 0, stdout: JSON.stringify(value), stderr: "" }),
        }),
      WindowsReadDirCapabilityError,
    );
});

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
  "native enumeration loop distinguishes restart-only empty errors and discards partial failures",
  { skip: process.platform !== "win32", timeout: 30000 },
  async (t) => {
    const base = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-directory-terminal-"),
    );
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    // Replace only the native read boundary, retaining actual open, handle identity,
    // record decoding, class transition, transport and deterministic cleanup.
    const runCase = (code: number, firstRecord: boolean) =>
      queryWindowsReadDir(base, {
        run(command, args, settings) {
          const shim = String.raw`
  [DllImport("kernel32.dll", SetLastError=true)] static extern void SetLastError(uint code);
  static bool supplied=false, first=FIRST;
  static bool SimulatedRead(SafeFileHandle file,int kind,IntPtr buffer,uint size) {
    if(first && !supplied) {
      supplied=true;
      for(int i=0;i<128;i++) Marshal.WriteByte(buffer,i,0);
      bool withId=kind==11 || kind==10;
      Marshal.WriteInt32(buffer,56,16);
      Marshal.WriteInt32(buffer,60,10);
      char[] name="child".ToCharArray();
      Marshal.Copy(name,0,IntPtr.Add(buffer,withId ? 104 : 68),name.Length);
      return true;
    }
    SetLastError(CODE); return false;
  }
`
            .replace("FIRST", String(firstRecord).toLowerCase())
            .replace("CODE", String(code));
          const source = Buffer.from(args.at(-1)!, "base64").toString(
            "utf16le",
          );
          const modified = source
            .replace(
              "public static class AgenticsDirectory {",
              "public static class AgenticsDirectory {" + shim,
            )
            .replace(
              "if(!GetFileInformationByHandleEx(file,kind,buffer,65536))",
              "if(!SimulatedRead(file,kind,buffer,65536))",
            );
          assert.notEqual(modified, source);
          const result = spawnSync(
            command,
            [
              ...args.slice(0, -1),
              Buffer.from(modified, "utf16le").toString("base64"),
            ],
            { ...settings, encoding: "utf8" },
          );
          return result;
        },
      });
    assert.deepEqual(runCase(2, false).entries, []);
    assert.deepEqual(runCase(18, false).entries, []);
    assert.deepEqual(runCase(18, true).entries, [
      { name: "child", attributes: 16, tag: 0 },
    ]);
    for (const code of [2, 5])
      assert.throws(
        () => runCase(code, true),
        (error) =>
          error instanceof WindowsReadDirError &&
          error.nativeCode === code &&
          error.operation === "GetFileInformationByHandleEx",
      );
    assert.deepEqual(queryWindowsReadDir(base).entries, []);
  },
);

test("negative: a failed native query keeps the spawn error or describes the exit", () => {
  const spawn = new Error("deadline exceeded");
  for (const [result, cause] of [
    [{ status: null, stdout: "", stderr: "", error: spawn }, spawn],
    [{ status: 1, stdout: "", stderr: "native failed" }, "native failed"],
    [{ status: 3, stdout: "", stderr: "" }, "exit 3"],
  ] as const)
    assert.throws(
      () =>
        queryWindowsReadDir("x", {
          systemRoot: "C:\\Windows",
          run: () => result,
        }),
      (error) => {
        assert.ok(error instanceof WindowsReadDirCapabilityError);
        assert.equal(
          error.message,
          "Windows directory enumeration unavailable: PowerShell native query failed",
        );
        if (typeof cause === "string")
          assert.equal((error.cause as Error).message, cause);
        else assert.equal(error.cause, cause);
        return true;
      },
    );
});

test("native enumeration accepts boundary attributes, dot-prefixed names and an absent identity", () => {
  const result = queryWindowsReadDir("x", {
    systemRoot: "C:\\Windows",
    run: () => ({
      status: 0,
      stdout: JSON.stringify({
        ...success,
        volume: "",
        id: "",
        entries: [
          {
            nameUnits: windowsPathUnits("..."),
            attributes: 0xffffffff,
            tag: 0xffffffff,
          },
          { nameUnits: windowsPathUnits(".a"), attributes: 0, tag: 0 },
        ],
      }),
      stderr: "",
    }),
  });
  assert.deepEqual(result, {
    entries: [
      { name: "...", attributes: 0xffffffff, tag: 0xffffffff },
      { name: ".a", attributes: 0, tag: 0 },
    ],
    volume: null,
    id: null,
  });
});

const windowsRoot = ["C:", "Windows"].join(String.fromCharCode(92));

test("negative: a listing limit reaches the native query as an environment variable and no limit sends none", () => {
  const seen: (string | undefined)[] = [];
  const run = (
    _command: string,
    _args: string[],
    settings: Record<string, unknown>,
  ) => {
    seen.push(
      (settings.env as Record<string, string | undefined>)[
        windowsReadDirLimitVariable
      ],
    );
    return { status: 0, stdout: JSON.stringify(success), stderr: "" };
  };
  queryWindowsReadDir("x", { systemRoot: windowsRoot, run });
  queryWindowsReadDir("x", { systemRoot: windowsRoot, run, limit: 4097 });
  assert.deepEqual(seen, [undefined, "4097"]);
});

test("negative: an invalid native listing limit is refused before any process starts", () => {
  for (const limit of [0, -1, 1.5, Number.NaN, 2 ** 31])
    assert.throws(
      () =>
        queryWindowsReadDir("x", {
          systemRoot: windowsRoot,
          limit,
          run: () => assert.fail("no process may start"),
        }),
      {
        name: "RangeError",
        message: `directory limit must be a positive 32-bit integer, got ${String(limit)}`,
      },
    );
});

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

function todaysReadDirEnvironment(systemRoot: string) {
  return {
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    PATH: `${systemRoot}\\System32`,
    ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
    ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
  };
}

const cacheHost = (name: string) =>
  name === "PSMODULEANALYSISCACHEPATH" ? "C:\\cache\\analysis" : undefined;

test("read-dir PowerShell child environment is today's entries when the host reports nothing", () => {
  assert.deepEqual(
    windowsReadDirEnvironment("C:\\Windows", undefined, () => undefined),
    todaysReadDirEnvironment("C:\\Windows"),
  );
});

test("read-dir PowerShell child environment forwards the host's PSMODULEANALYSISCACHEPATH", () => {
  assert.deepEqual(
    windowsReadDirEnvironment("C:\\Windows", undefined, cacheHost),
    {
      ...todaysReadDirEnvironment("C:\\Windows"),
      PSModuleAnalysisCachePath: "C:\\cache\\analysis",
    },
  );
});

test("read-dir PowerShell child environment keeps the listing limit beside the forwarded variable", () => {
  assert.deepEqual(windowsReadDirEnvironment("C:\\Windows", 4097, cacheHost), {
    ...todaysReadDirEnvironment("C:\\Windows"),
    [windowsReadDirLimitVariable]: "4097",
    PSModuleAnalysisCachePath: "C:\\cache\\analysis",
  });
  assert.deepEqual(
    windowsReadDirEnvironment("C:\\Windows", 4097, () => undefined),
    {
      ...todaysReadDirEnvironment("C:\\Windows"),
      [windowsReadDirLimitVariable]: "4097",
    },
  );
});

test("read-dir query hands the injected host's cache path to the run in the PowerShell child environment", () => {
  const seen: Record<string, unknown>[] = [];
  const run = (
    _command: string,
    _args: string[],
    options: Record<string, unknown>,
  ) => {
    seen.push(options.env as Record<string, unknown>);
    return { status: 1, stdout: "", stderr: "recorded" };
  };
  const systemRoot = "C:\\Windows";
  assert.throws(
    () => queryWindowsReadDir("x", { systemRoot, run, host: cacheHost }),
    WindowsReadDirCapabilityError,
  );
  assert.throws(
    () =>
      queryWindowsReadDir("x", {
        systemRoot,
        run,
        limit: 4097,
        host: () => undefined,
      }),
    WindowsReadDirCapabilityError,
  );
  assert.deepEqual(seen[0], {
    ...todaysReadDirEnvironment(systemRoot),
    PSModuleAnalysisCachePath: "C:\\cache\\analysis",
  });
  assert.deepEqual(
    seen[1],
    windowsReadDirEnvironment(systemRoot, 4097, () => undefined),
  );
});
