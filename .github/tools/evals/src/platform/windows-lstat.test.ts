import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import assert from "node:assert/strict";
import fs from "node:fs";
import { fixtureTempDir as tmpdir } from "./testing/fs-fixtures.ts";
import { join } from "node:path";
import { expectedJson } from "../testing/binary-expectations.ts";
import { inputTree, jsonPaths } from "../encoding/vectors/fixture-inputs.ts";
import {
  createFixtureTree,
  windowsDriveEnvironment,
  withWindowsDriveEnvironment,
} from "./testing/fs-fixtures.ts";
import { test, type TestContext } from "node:test";
import { isNotExist } from "./fs-error.ts";
import {
  windowsLstat,
  windowsStat,
  windowsPathUnits,
  windowsVolumeLength,
  windowsNativePathRequest,
  windowsNativePathSource,
  queryWindowsNative,
  WindowsLstatCapabilityError,
  WindowsLstatError,
} from "./windows-lstat.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";

test("native Windows path requests count Go volume bytes and mark absolute paths", () => {
  for (const [input, length, absolute] of [
    ["C:\\x", 2, true],
    ["1:\\x", 2, true],
    ["C:x", 2, false],
    ["C:", 2, false],
    ["é:\\x", 0, false],
    ["é:x", 0, false],
    ["é:", 0, false],
    ["日:", 0, false],
    ["日:\\a\\b", 0, false],
    ["é:\\..\\x", 0, false],
    ["é:/x/../y", 0, false],
    ["ab:c", 0, false],
    ["\ud800\\x", 0, false],
    ["\udc80:x", 2, false],
    ["\\??x", 0, false],
    ["\\\\server\\share\\x", 14, true],
    ["\\\\日本\\share\\x", 14, true],
    ["\\\\?\\C:\\x", 6, true],
    ["\\\\?\\UNC\\s\\sh\\x", 12, true],
    ["\\\\.\\x", 5, true],
    ["\\??\\C:", 6, false],
    ["\\??\\\udcc2\udca0\\x", 6, true],
    ["\\??", 3, false],
    ["\\\\?", 3, true],
    ["\\\\.\\..\\x", 0, false],
    ["//./x", 5, true],
    ["\\\\?\\unc\\s\\sh", 12, true],
    ["\\", 0, false],
  ] as const) {
    assert.equal(windowsVolumeLength(input), length, JSON.stringify(input));
    assert.equal(
      windowsNativePathRequest(input).absolute,
      absolute,
      JSON.stringify(input),
    );
  }
});

test("negative: native path payload preserves Go WTF8 and invalid byte distinctions", () => {
  const raw = decodeByteString(
    Buffer.from([
      0x61, 0xed, 0xa0, 0x80, 0xff, 0xc0, 0, 0xf0, 0x9f, 0x98, 0x80,
    ]),
  );
  assert.deepEqual(
    windowsPathUnits(raw),
    [97, 0xd800, 0xfffd, 0xfffd, 0, 0xd83d, 0xde00],
  );
  const payload = windowsNativePathRequest(raw);
  assert.deepEqual(payload.nameUnits, windowsPathUnits(raw));
  assert.equal(payload.bytes, 11);
});

test("Stat and Lstat choose final-surrogate following independently", () => {
  const calls: { operation: string; follow: boolean }[] = [];
  const options = {
    systemRoot: "C:\\Windows",
    run: (
      _command: string,
      _args: string[],
      settings: Record<string, unknown>,
    ) => {
      calls.push(JSON.parse(settings.input as string));
      return { status: 0, stdout: JSON.stringify(success), stderr: "" };
    },
  };
  windowsStat("alias", options);
  windowsLstat("alias", options);
  windowsLstat("alias\\", options);
  assert.deepEqual(
    calls.map(({ operation, follow }) => ({ operation, follow })),
    [
      { operation: "Stat", follow: true },
      { operation: "Lstat", follow: false },
      { operation: "Lstat", follow: true },
    ],
  );
});

test(
  "negative: old-host long-path branch uses byte thresholds, growth and failure fallback",
  { skip: process.platform !== "win32" },
  () => {
    const native = windowsNativePathSource.replace(
      '[DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)] static extern uint GetFullPathNameW(string name, uint size, StringBuilder buffer, IntPtr part);',
      `public static int calls;
    static uint GetFullPathNameW(string name, uint size, StringBuilder buffer, IntPtr part) {
      calls++;
      if (name == "fail") return 0;
      if (name == "grow" && size < 600) return 600;
      buffer.Append(name == "grow" ? @"C:\\grown" : name.StartsWith(@"\\\\") ? @"\\\\host\\share\\resolved" : @"C:\\resolved");
      return (uint)buffer.Length;
    }`,
    );
    assert.notEqual(native, windowsNativePathSource);
    const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
${native}
'@
$out = @(
  [AgenticsWindowsPath]::Prepare('short',247,0,$true,$false),
  [AgenticsWindowsPath]::Prepare('threshold',248,0,$true,$false),
  [AgenticsWindowsPath]::Prepare('relative',10,237,$false,$false),
  [AgenticsWindowsPath]::Prepare('modern',1000,1000,$false,$true),
  [AgenticsWindowsPath]::Prepare('\\?\literal',1000,0,$true,$false),
  [AgenticsWindowsPath]::Prepare('\??\literal',1000,0,$true,$false),
  [AgenticsWindowsPath]::Prepare('\\host\share',248,0,$true,$false),
  [AgenticsWindowsPath]::Prepare('\\.\device',248,0,$true,$false),
  [AgenticsWindowsPath]::Prepare('grow',248,0,$true,$false),
  [AgenticsWindowsPath]::Prepare('fail',248,0,$true,$false),
  [AgenticsWindowsPath]::calls
)
ConvertTo-Json -InputObject $out -Compress
`;
    assert.deepEqual(queryWindowsNative("unused", script, {}), [
      "short",
      "\\\\?\\C:\\resolved",
      "\\\\?\\C:\\resolved",
      "modern",
      "\\\\?\\literal",
      "\\??\\literal",
      "\\\\?\\UNC\\host\\share\\resolved",
      "\\\\host\\share\\resolved",
      "\\\\?\\C:\\grown",
      "fail",
      7,
    ]);
  },
);

test(
  "negative: native Stat and Lstat agree with Go for devices, aliases and lossless paths",
  { skip: process.platform !== "win32" },
  async (t) => {
    const temporary = fs.mkdtempSync(join(tmpdir(), "agentics-stat-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    const cwd = join(temporary, "cwd-😀");
    fs.mkdirSync(cwd);
    fs.mkdirSync(join(cwd, "directory"));
    fs.writeFileSync(join(cwd, "file"), "sentinel");
    fs.symlinkSync(join(cwd, "directory"), join(cwd, "junction"), "junction");
    const names = [
      "NUL",
      "file",
      "directory",
      "junction",
      "junction/",
      "missing",
      "bad\0name",
      "",
      "./directory/",
      "é-😀",
      decodeByteString(Buffer.from([0x77, 0xed, 0xa0, 0x80])),
      "long/" + "a".repeat(140) + "/" + "b".repeat(140),
    ];
    try {
      fs.symlinkSync("directory", join(cwd, "dir-link"), "dir");
      fs.symlinkSync("file", join(cwd, "file-link"), "file");
      fs.symlinkSync("absent", join(cwd, "dangling"), "dir");
      names.push(
        "dir-link",
        "dir-link/",
        "file-link",
        "file-link/",
        "dangling",
        "dangling/",
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      t.diagnostic("symlink cases unavailable: Windows denied creation");
    }
    await createFixtureTree(
      cwd,
      [9, 10, 11].map((index) => ({
        name: Buffer.from(encodeByteString(names[index]!)),
        kind: "directory" as const,
        mode: 0o755,
      })),
    );
    const driveEnvironment = windowsDriveEnvironment();
    const roots = { case: temporary };
    const rows = await expectedJson<
      {
        op: string;
        error: string;
        code: number;
        directory: boolean;
        symlink: boolean;
      }[]
    >({
      id: "gocompat/windows-stat-lstat",
      base: temporary,
      roots,
      input: jsonPaths({ text: ["cwd"], base64: ["names.*"] }).encode(
        {
          cwd,
          names: names.map((name) =>
            Buffer.from(encodeByteString(name)).toString("base64"),
          ),
        },
        roots,
      ),
      trees: {
        cwd: jsonPaths({ base64: ["*.target"] }).encode(
          inputTree(cwd, { windowsReparseTags: true }),
          roots,
        ),
      },
      controls: { driveEnvironment, fixtureDrive: cwd.slice(0, 2) },
      paths: { text: ["*.error"] },
    });
    await withWindowsDriveEnvironment(driveEnvironment, async () => {
      assert.equal(rows.length, names.length * 2);
      const previous = process.cwd();
      process.chdir(cwd);
      try {
        for (const [i, row] of rows.entries()) {
          const name = names[Math.floor(i / 2)]!;
          const query = row.op === "Stat" ? windowsStat : windowsLstat;
          if (row.error)
            assert.throws(
              () => query(name),
              (error) => {
                assert.ok(error instanceof WindowsLstatError);
                assert.equal(error.message, row.error);
                assert.equal(error.nativeCode, row.code);
                return true;
              },
            );
          else {
            const actual = query(name);
            assert.equal(
              actual.isDirectory(),
              row.directory,
              `${row.op} ${name}`,
            );
            assert.equal(
              actual.isSymbolicLink(),
              row.symlink,
              `${row.op} ${name}`,
            );
          }
        }
      } finally {
        process.chdir(previous);
      }
    });
  },
);

const success = {
  directory: true,
  symlink: false,
  operation: "",
  errorCode: 0,
  invalidArgument: false,
  errorMessage: "",
};

test("negative: explicit lookup cwd is native UTF16 data and never a Node spawn cwd", () => {
  const cwd = decodeByteString(
    Buffer.concat([
      Buffer.from("C:\\lookup-"),
      Buffer.from([0xed, 0xa0, 0x80]),
    ]),
  );
  let calls = 0;
  const options = {
    cwd,
    systemRoot: "C:\\Windows",
    run: (
      _command: string,
      args: string[],
      settings: Record<string, unknown>,
    ) => {
      calls++;
      assert.equal(settings.cwd, undefined);
      assert.deepEqual(
        JSON.parse(settings.input as string).cwdUnits,
        windowsPathUnits(cwd),
      );
      const script = Buffer.from(args.at(-1)!, "base64").toString("utf16le");
      assert.ok(script.includes("SetCurrentDirectoryW"));
      return { status: 0, stdout: JSON.stringify(success), stderr: "" };
    },
  };
  assert.equal(windowsStat("relative", options).isDirectory(), true);
  assert.equal(windowsLstat("relative", options).isDirectory(), true);
  assert.equal(calls, 2);
});

test(
  "native explicit lookup cwd changes only the native metadata child",
  {
    skip: process.platform !== "win32" ? "native Windows API" : false,
  },
  () => {
    const scratch = fs.mkdtempSync(join(tmpdir(), "agentics-lookup-cwd-"));
    const previous = process.cwd();
    try {
      fs.mkdirSync(join(scratch, "only-in-lookup"));
      const options = { cwd: scratch };
      assert.equal(windowsStat("only-in-lookup", options).isDirectory(), true);
      assert.equal(windowsLstat("only-in-lookup", options).isDirectory(), true);
      assert.equal(process.cwd(), previous);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  },
);
test("native Lstat uses fixed JSON transport and observes metadata afresh", () => {
  let calls = 0;
  const name = "C:\\name'; throw 'injected'; #";
  const run = (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => {
    calls++;
    assert.equal(
      command,
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    assert.equal(options.timeout, 10000);
    assert.equal(options.maxBuffer, 1024 * 1024);
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.equal(JSON.parse(options.input as string).name, name);
    const source = Buffer.from(args.at(-1)!, "base64").toString("utf16le");
    assert.ok(!source.includes(name));
    assert.ok(source.includes("GetFileAttributesExW"));
    assert.ok(source.includes("GetFileType"));
    return {
      status: 0,
      stdout: JSON.stringify({ ...success, directory: calls === 1 }),
      stderr: "",
    };
  };
  assert.equal(
    windowsLstat(name, { systemRoot: "C:\\Windows", run }).isDirectory(),
    true,
  );
  assert.equal(
    windowsLstat(name, { systemRoot: "C:\\Windows", run }).isDirectory(),
    false,
  );
  assert.equal(calls, 2);
});

test("negative: Lstat preserves native operation, classification and synthetic invalid argument", () => {
  for (const code of [2, 3, 53, 5, 87, 0]) {
    const message = code === 0 ? "invalid argument" : `native error ${code}`;
    assert.throws(
      () =>
        windowsLstat("C:\\input", {
          systemRoot: "C:\\Windows",
          run: () => ({
            status: 0,
            stdout: JSON.stringify({
              ...success,
              directory: false,
              operation: "GetFileType",
              errorCode: code,
              invalidArgument: code === 0,
              errorMessage: message,
            }),
            stderr: "",
          }),
        }),
      (error) => {
        assert.ok(error instanceof WindowsLstatError);
        assert.equal(error.message, `GetFileType C:\\input: ${message}`);
        assert.equal(error.nativeCode, code);
        assert.equal(
          error.kind,
          [2, 3, 53].includes(code)
            ? "not-exist"
            : code === 5
              ? "permission"
              : "other",
        );
        assert.equal(isNotExist(error), [2, 3, 53].includes(code));
        assert.equal((error.cause as Error).message, message);
        return true;
      },
    );
  }
});

test("negative: Lstat bridge failures and invalid responses remain capability errors", () => {
  const cause = new Error("timeout");
  assert.throws(
    () =>
      windowsLstat("C:\\x", {
        systemRoot: "C:\\Windows",
        run: () => ({ status: null, stdout: "", stderr: "", error: cause }),
      }),
    (error) =>
      error instanceof WindowsLstatCapabilityError && error.cause === cause,
  );
  for (const stdout of [
    "{}",
    "null",
    "garbage",
    JSON.stringify({ ...success, errorCode: -1 }),
    JSON.stringify({ ...success, directory: 1 }),
    JSON.stringify({ ...success, operation: "GetFileType" }),
    JSON.stringify({ ...success, errorCode: 5 }),
  ]) {
    assert.throws(
      () =>
        windowsLstat("C:\\x", {
          systemRoot: "C:\\Windows",
          run: () => ({ status: 0, stdout, stderr: "" }),
        }),
      WindowsLstatCapabilityError,
    );
  }
});

test(
  "native Windows Lstat metadata and errors agree with Go",
  { skip: process.platform !== "win32" ? "native Windows API" : false },
  async (t) => {
    const temporary = fs.mkdtempSync(join(tmpdir(), "agentics-lstat-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    const directory = join(temporary, "directory");
    fs.mkdirSync(directory);
    const file = join(temporary, "file");
    fs.writeFileSync(file, "x");
    const junction = join(temporary, "junction");
    fs.symlinkSync(directory, junction, "junction");
    const link = join(temporary, "symlink");
    let symlinkAvailable = true;
    try {
      fs.symlinkSync(directory, link, "dir");
    } catch (error) {
      if (
        !["EPERM", "EACCES"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        throw error;
      symlinkAvailable = false;
    }
    const names = [
      directory,
      file,
      file + ".",
      file + " ",
      join(temporary, "missing"),
      join(temporary, "missing", "child"),
      join(file, "child"),
      junction,
      junction + "\\",
      link,
      link + "\\",
      "\\\\?\\" + directory,
      "\\\\?\\C:\\",
      "\\\\?\\UNC",
      "\\\\.\\NUL",
    ];
    const roots = { case: temporary },
      driveEnvironment = windowsDriveEnvironment();
    const expected = await expectedJson<
      {
        name: string;
        directory: boolean;
        symlink: boolean;
        error: string;
        notExist: boolean;
      }[]
    >({
      id: "gocompat/windows-lstat",
      base: temporary,
      roots,
      input: jsonPaths({ text: ["*"] }).encode(names, roots),
      trees: jsonPaths({ base64: ["*.target"] }).encode(
        inputTree(temporary, {
          windowsReparseTags: true,
        }),
        roots,
      ),
      environment: {
        AGENTICS_LSTAT_NAMES: jsonPaths({ text: ["*"] }).encode(names, roots),
      },
      controls: {
        driveEnvironment,
        fixtureDrive: temporary.slice(0, 2),
        symlinkAvailable,
      },
      paths: { text: ["*.name", "*.error"] },
    });
    await withWindowsDriveEnvironment(driveEnvironment, async () => {
      const previous = process.cwd();
      process.chdir(temporary);
      try {
        for (const row of expected) {
          await t.test(
            `native metadata ${row.name}`,
            {
              skip:
                !symlinkAvailable &&
                (row.name === link || row.name === link + "\\")
                  ? "creating symlinks needs developer mode or elevation on Windows"
                  : false,
            },
            () => {
              if (row.error)
                assert.throws(
                  () => windowsLstat(row.name),
                  (error) => {
                    assert.ok(error instanceof WindowsLstatError);
                    assert.equal(error.message, row.error);
                    assert.equal(isNotExist(error), row.notExist);
                    return true;
                  },
                );
              else {
                const actual = windowsLstat(row.name);
                assert.equal(actual.isDirectory(), row.directory, row.name);
                assert.equal(actual.isSymbolicLink(), row.symlink, row.name);
              }
            },
          );
        }
      } finally {
        process.chdir(previous);
      }
    });
  },
);

test(
  "negative: native Lstat never caches absence, file or directory metadata",
  { skip: process.platform !== "win32" ? "native Windows API" : false },
  (t) => {
    const temporary = fs.mkdtempSync(join(tmpdir(), "agentics-lstat-change-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    const target = join(temporary, "target");
    assert.throws(() => windowsLstat(target), isNotExist);
    fs.writeFileSync(target, "x");
    assert.equal(windowsLstat(target).isDirectory(), false);
    fs.unlinkSync(target);
    fs.mkdirSync(target);
    assert.equal(windowsLstat(target).isDirectory(), true);
    fs.rmdirSync(target);
    assert.throws(() => windowsLstat(target), isNotExist);
  },
);
