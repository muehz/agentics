import assert from "node:assert/strict";
import childProcess, { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  executeWindowsPowerShellQuery,
  executeWindowsPowerShellQueryAsync,
  parseWindowsPowerShellJson,
  prepareWindowsPowerShellQuery,
  resolveWindowsSystemRoot,
  runWindowsNativeQuery,
} from "./windows-native-worker.ts";
import { windowsPathUnits } from "./fs-path.ts";
import {
  queryWindowsFileInfo,
  queryWindowsFileInfoAsync,
} from "../storage/windows-file-info.ts";
import {
  queryWindowsReadDir,
  queryWindowsReadDirAsync,
} from "../storage/windows-read-dir.ts";
import { windowsRename, windowsLink } from "../storage/windows-publication.ts";

const legacyRun = (
  command: string,
  args: string[],
  settings: Record<string, unknown>,
) => spawnSync(command, args, { ...settings, encoding: "utf8" });

test(
  "native workers preserve long paths for metadata, enumeration, rename and link",
  { skip: process.platform !== "win32" },
  async (t) => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "agentics-native-long-"),
    );
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const dir = path.join(
      root,
      "x".repeat(120),
      "y".repeat(120),
      "z".repeat(100),
    );
    fs.mkdirSync(dir, { recursive: true });
    const expectedInfo = queryWindowsFileInfo([dir], { run: legacyRun });
    const expectedEntries = queryWindowsReadDir(dir, { run: legacyRun });
    assert.deepEqual(queryWindowsFileInfo([dir]), expectedInfo);
    assert.deepEqual(queryWindowsReadDir(dir), expectedEntries);
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        const [info, entries] = await Promise.all([
          queryWindowsFileInfoAsync([dir]),
          queryWindowsReadDirAsync(dir),
        ]);
        assert.deepEqual(info, expectedInfo);
        assert.deepEqual(entries, expectedEntries);
      }),
    );
    for (const options of [{ run: legacyRun }, {}]) {
      const source = path.join(dir, "source");
      const destination = path.join(dir, "destination");
      const link = path.join(dir, "link");
      fs.writeFileSync(source, "content");
      windowsRename(source, destination, options);
      windowsLink(destination, link, options);
      assert.equal(fs.readFileSync(link, "utf8"), "content");
      assert.equal(fs.statSync(destination).ino, fs.statSync(link).ino);
      fs.unlinkSync(destination);
      fs.unlinkSync(link);
    }
  },
);

test(
  "default Windows file-info queries run in-process via koffi without spawning helper processes while observing changed metadata",
  {
    skip: process.platform !== "win32",
  },
  (t) => {
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), "agentics-native-koffi-"),
    );
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const trace = path.join(dir, "commands.jsonl");
    const preload = path.join(dir, "observe.cjs");
    fs.writeFileSync(
      preload,
      `const fs=require('node:fs');
const cp=require('node:child_process');
for (const name of ['spawnSync', 'spawn']) {
  const original=cp[name];
  cp[name]=function(command,...args){fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify(String(command))+'\\n');return original.call(this,command,...args);};
}
require('node:module').syncBuiltinESMExports();`,
    );
    const module = pathToFileURL(
      path.resolve(import.meta.dirname, "../storage/windows-file-info.ts"),
    ).href;
    const script = path.join(dir, "probe.mjs");
    fs.writeFileSync(
      script,
      `import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {queryWindowsFileInfo} from ${JSON.stringify(module)};
const file=${JSON.stringify(path.join(dir, "observed.txt"))};
fs.writeFileSync(file,'data');
try {
 const first=queryWindowsFileInfo([file]);
 fs.chmodSync(file,0o444);
 const second=queryWindowsFileInfo([file]);
 console.log(JSON.stringify({first,second}));
} finally { fs.chmodSync(file,0o666); }
`,
    );
    const result = spawnSync(process.execPath, ["--require", preload, script], {
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(result.status, 0, result.stderr);
    const value = JSON.parse(result.stdout);
    assert.equal(value.first[0].attributes & 1, 0);
    assert.equal(value.second[0].attributes & 1, 1);
    assert.equal(fs.existsSync(trace), false);
  },
);

test(
  "explicit-cwd native worker code compiles once while repeated queries reuse the compiled executable",
  {
    skip: process.platform !== "win32",
  },
  (t) => {
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), "agentics-native-transport-"),
    );
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const trace = path.join(dir, "commands.jsonl");
    const preload = path.join(dir, "observe.cjs");
    fs.writeFileSync(
      preload,
      `const fs=require('node:fs');
const cp=require('node:child_process');
const original=cp.spawnSync;
cp.spawnSync=function(command,...args){fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify(String(command))+'\\n');return original.call(this,command,...args);};
require('node:module').syncBuiltinESMExports();`,
    );
    const module = pathToFileURL(
      path.resolve(import.meta.dirname, "./windows-full-path.ts"),
    ).href;
    const script = path.join(dir, "probe.mjs");
    fs.writeFileSync(
      script,
      `import {queryWindowsFullPaths} from ${JSON.stringify(module)};
const cwd=${JSON.stringify(dir)};
const first=queryWindowsFullPaths(['a.txt'],{cwd});
const second=queryWindowsFullPaths(['b.txt'],{cwd});
console.log(JSON.stringify({first,second}));
`,
    );
    const result = spawnSync(process.execPath, ["--require", preload, script], {
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(result.status, 0, result.stderr);
    const value = JSON.parse(result.stdout);
    assert.equal(value.first[0].errorCode, 0);
    assert.equal(value.second[0].errorCode, 0);
    const commands: string[] = fs
      .readFileSync(trace, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(
      commands.filter((command) => /[\\/]csc\.exe$/i.test(command)).length,
      1,
    );
    const workers = commands.filter((command) =>
      /[\\/]worker\.exe$/i.test(command),
    );
    assert.equal(workers.length, 2);
    assert.equal(new Set(workers).size, 1);
  },
);

test(
  "uncompilable optional worker retains the original query transport",
  { skip: process.platform !== "win32" },
  () => {
    const root = process.env.SystemRoot!;
    const command = path.win32.join(
      root,
      "System32/WindowsPowerShell/v1.0/powershell.exe",
    );
    const source =
      "Add-Type -TypeDefinition @'\npublic static class AgenticsFileInfo {}\n'@\n[Console]::Out.Write([Console]::In.ReadToEnd())";
    const args = [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(source, "utf16le").toString("base64"),
    ];
    for (const input of ["first", "second"]) {
      const result = runWindowsNativeQuery(root, command, args, {
        input,
        timeout: 10_000,
        maxBuffer: 1024,
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, input);
    }
  },
);

test(
  "worker output failure never retries an operation that already ran",
  { skip: process.platform !== "win32" },
  (t) => {
    const commands: string[] = [];
    t.mock.method(
      childProcess,
      "spawnSync",
      (...args: Parameters<typeof spawnSync>) => {
        commands.push(String(args[0]));
        return spawnSync(...args);
      },
    );
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), "agentics-native-no-retry-"),
    );
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const marker = path.join(dir, "calls.txt");
    const root = process.env.SystemRoot!;
    const command = path.win32.join(
      root,
      "System32/WindowsPowerShell/v1.0/powershell.exe",
    );
    const source = String.raw`$ProgressPreference='SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
public static class AgenticsPublication {
 public static string Units(ushort[] units) { return new string(Array.ConvertAll(units,u=>(char)u)); }
 public static uint Run(string op,string source,string target) { System.IO.File.AppendAllText(target,"called"); return 0; }
 public static string Message(uint code) { return ""; }
}
'@
$request=ConvertFrom-Json ([Console]::In.ReadToEnd())
$code=[AgenticsPublication]::Run($request.operation,[AgenticsPublication]::Units([ushort[]]$request.sourceUnits),[AgenticsPublication]::Units([ushort[]]$request.destinationUnits))
ConvertTo-Json -InputObject @{code=$code;message=[AgenticsPublication]::Message($code)} -Compress`;
    const args = [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(source, "utf16le").toString("base64"),
    ];
    const input = JSON.stringify({
      operation: "rename",
      sourceUnits: [],
      destinationUnits: windowsPathUnits(marker),
    });
    const primed = runWindowsNativeQuery(root, command, args, {
      input,
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
    });
    assert.equal(primed.status, 0, primed.stderr);
    fs.writeFileSync(marker, "");
    const result = runWindowsNativeQuery(root, command, args, {
      input,
      timeout: 10_000,
      maxBuffer: 1,
    });
    assert.ok(result.error);
    assert.equal("code" in result.error && result.error.code, "ENOBUFS");
    assert.equal(
      commands.filter((command) => /[\\/]worker\.exe$/i.test(command)).length,
      2,
    );
    assert.equal(
      commands.filter((command) => /[\\/]powershell\.exe$/i.test(command))
        .length,
      0,
    );
    assert.equal(fs.readFileSync(marker, "utf8"), "called");
  },
);

test("resolveWindowsSystemRoot validates drive-qualified absolute Windows paths", () => {
  assert.equal(resolveWindowsSystemRoot("C:\\Windows"), "C:\\Windows");
  assert.equal(resolveWindowsSystemRoot("\\\\server\\share"), null);
  assert.equal(resolveWindowsSystemRoot("relative\\Windows"), null);
  assert.equal(resolveWindowsSystemRoot(""), null);
});

test("prepareWindowsPowerShellQuery, execute, and parse centralize PowerShell launch policy", async () => {
  const prepared = prepareWindowsPowerShellQuery({
    root: "C:\\Windows",
    script: "Write-Output 'ok'",
    input: '{"k":1}',
    timeout: 4321,
    maxBuffer: 2048,
    env: { SystemRoot: "C:\\Windows" },
  });
  assert.equal(
    prepared.command,
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  );
  assert.deepEqual(prepared.args.slice(0, 4), [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
  ]);
  assert.equal(
    Buffer.from(prepared.args[4]!, "base64").toString("utf16le"),
    "Write-Output 'ok'",
  );
  assert.deepEqual(prepared.settings, {
    input: '{"k":1}',
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    timeout: 4321,
    maxBuffer: 2048,
    env: { SystemRoot: "C:\\Windows" },
  });

  const syncResult = executeWindowsPowerShellQuery(prepared, {
    run: () => ({ status: 0, stdout: "\uFEFF[1,2]", stderr: "" }),
    onStartError: () => {
      throw new Error("unexpected start error");
    },
  });
  assert.deepEqual(
    parseWindowsPowerShellJson(syncResult, {
      onFailure: () => {
        throw new Error("unexpected failure");
      },
      onInvalidJson: () => {
        throw new Error("unexpected invalid json");
      },
    }),
    [1, 2],
  );

  const asyncResult = await executeWindowsPowerShellQueryAsync(prepared, {
    run: () => ({ status: 1, stdout: "", stderr: "boom" }),
    onStartError: () => {
      throw new Error("unexpected start error");
    },
  });
  assert.throws(
    () =>
      parseWindowsPowerShellJson(asyncResult, {
        onFailure: (cause) => {
          throw new Error(`wrapped: ${cause.message}`);
        },
        onInvalidJson: () => {
          throw new Error("unexpected invalid json");
        },
      }),
    /wrapped: boom/,
  );
});
