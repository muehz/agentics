import fs, { type FileHandle } from "node:fs/promises";
import { constants, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import childProcess, {
  spawn,
  type ChildProcess,
  type SpawnSyncOptions,
} from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { createInterface } from "node:readline";

/**
 * Keep ambient temporary-directory aliases out of fixtures that audit ancestor
 * kinds. On Windows only the native resolution expands the 8.3 alias of the
 * hosted runner's TEMP (RUNNER~1). Use that expanded spelling for engine roots.
 */
export function fixtureTempDir(): string {
  return process.platform === "win32"
    ? realpathSync.native(tmpdir())
    : realpathSync(tmpdir());
}

export type RawNameCapability = {
  name: string;
  file: "preserved" | "EILSEQ";
  directory: "preserved" | "EILSEQ";
  symlink: "preserved" | "EILSEQ";
};

/** Observe exact filename bytes on the owned volume through direct filesystem calls. */
export async function probeRawNames(
  base: string,
  names: readonly Buffer[],
): Promise<RawNameCapability[]> {
  if (process.platform === "win32")
    throw new Error("raw filename probe requires POSIX byte paths");
  for (const name of names)
    if (components(name).length !== 1)
      throw new Error("raw filename probe requires one component");
  const root = await fs.mkdtemp(path.join(base, "raw-name-probe-"));
  try {
    const result: RawNameCapability[] = [];
    for (const name of names) {
      const row: RawNameCapability = {
        name: name.toString("base64"),
        file: "preserved",
        directory: "preserved",
        symlink: "preserved",
      };
      const target = joinBytes(root, name);
      for (const kind of ["file", "directory", "symlink"] as const) {
        try {
          if (kind === "file")
            await fs.writeFile(target, Buffer.from([0, 254, 255]), {
              flag: "wx",
            });
          else if (kind === "directory") await fs.mkdir(target);
          else await fs.symlink(Buffer.from("probe-target"), target);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EILSEQ") throw error;
          row[kind] = "EILSEQ";
        }
        const entries = await fs.readdir(root, { encoding: "buffer" });
        if (row[kind] === "EILSEQ") {
          if (entries.length !== 0)
            throw new Error("rejected raw filename left an entry");
        } else {
          if (entries.length !== 1 || !entries[0]!.equals(name))
            throw new Error("filesystem changed raw filename bytes");
          if (kind === "directory") await fs.rmdir(target);
          else await fs.unlink(target);
        }
      }
      result.push(row);
    }
    return result;
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

type FixturePath = string | Buffer;
/** Declare every drive's native fallback directory without inspecting or changing any drive. */
export function windowsDriveEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Array.from({ length: 26 }, (_, index) => {
      const letter = String.fromCharCode(65 + index);
      return [`=${letter}:`, `${letter}:\\`];
    }),
  );
}

let driveEnvironmentActive = false;

/** Bind declared drive state to real synchronous native children for one serial test action. */
export async function withWindowsDriveEnvironment<T>(
  environment: NodeJS.ProcessEnv,
  action: () => Promise<T>,
): Promise<T> {
  if (process.platform !== "win32")
    throw new Error("drive environment requires Windows");
  if (driveEnvironmentActive)
    throw new Error("drive environment scope already active");
  const declared: NodeJS.ProcessEnv = {};
  if (Object.keys(environment).length !== 26)
    throw new Error("drive environment must declare all 26 drives");
  for (const key of Object.keys(windowsDriveEnvironment())) {
    const value = environment[key];
    if (
      typeof value !== "string" ||
      value.includes("\0") ||
      value.slice(0, 3).toUpperCase() !== `${key[1]}:\\`
    )
      throw new Error(`invalid declared drive environment: ${key}`);
    declared[key] = value;
  }
  const original = childProcess.spawnSync;
  const wrapped = function (
    command: string,
    argsOrOptions?: readonly string[] | SpawnSyncOptions,
    options?: SpawnSyncOptions,
  ) {
    const hasArgs = Array.isArray(argsOrOptions);
    const settings = (hasArgs ? options : argsOrOptions) as
      SpawnSyncOptions | undefined;
    const inherited = Object.fromEntries(
      Object.entries(settings?.env ?? process.env).filter(
        ([key]) => !/^=[a-z]:$/i.test(key),
      ),
    );
    const bound = { ...settings, env: { ...inherited, ...declared } };
    return hasArgs
      ? original(command, argsOrOptions as string[], bound)
      : original(command, bound);
  } as typeof childProcess.spawnSync;
  driveEnvironmentActive = true;
  try {
    childProcess.spawnSync = wrapped;
    syncBuiltinESMExports();
    return await action();
  } finally {
    childProcess.spawnSync = original;
    syncBuiltinESMExports();
    driveEnvironmentActive = false;
  }
}
export type FixtureEntry = { name: Buffer; mode?: number } & (
  | { kind: "directory" }
  | { kind: "file"; data: Buffer }
  | { kind: "symlink"; target: Buffer; directory?: boolean }
);
export type FixtureSummary = {
  name: string;
  kind: "directory" | "file" | "symlink";
  mode: number;
  data?: string;
  target?: string;
};
type ProcessResult = {
  stdout: Buffer;
  stderr: Buffer;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
};
const outputLimit = 1024 * 1024;
const nativePath = (name: FixturePath): Buffer =>
  Buffer.isBuffer(name) ? name : Buffer.from(name);
const joinBytes = (parent: FixturePath, child: Buffer): Buffer =>
  Buffer.concat([nativePath(parent), Buffer.from(path.sep), child]);

function components(name: Buffer): Buffer[] {
  const parts: Buffer[] = [];
  let start = 0;
  for (let i = 0; i <= name.length; i++) {
    if (
      i !== name.length &&
      name[i] !== 47 &&
      !(process.platform === "win32" && name[i] === 92)
    )
      continue;
    const part = name.subarray(start, i);
    if (
      !part.length ||
      part.equals(Buffer.from(".")) ||
      part.equals(Buffer.from("..")) ||
      part.includes(0) ||
      (process.platform === "win32" && part.includes(58))
    )
      throw new Error("invalid fixture component");
    parts.push(part);
    start = i + 1;
  }
  return parts;
}

function checkedEntries(
  entries: readonly FixtureEntry[],
): { entry: FixtureEntry; parts: Buffer[] }[] {
  const seen = new Set<string>();
  return entries
    .map((entry) => {
      const parts = components(entry.name),
        key = parts.map((p) => p.toString("hex")).join("/");
      if (seen.has(key)) throw new Error("duplicate fixture entry");
      seen.add(key);
      if (
        entry.mode !== undefined &&
        (!Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777)
      )
        throw new Error("invalid fixture mode");
      if (entry.kind === "file" && !Buffer.isBuffer(entry.data))
        throw new Error("invalid fixture file bytes");
      if (
        entry.kind === "symlink" &&
        (!Buffer.isBuffer(entry.target) || entry.target.includes(0))
      )
        throw new Error("invalid fixture link target");
      return { entry, parts };
    })
    .sort(
      (a, b) =>
        a.parts.length - b.parts.length ||
        Buffer.compare(a.entry.name, b.entry.name),
    );
}

async function ordinaryDirectory(
  name: FixturePath,
  create: boolean,
): Promise<void> {
  if (create) {
    let created = true;
    await fs.mkdir(name, { mode: 0o700 }).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      created = false;
    });
    if (created) await fs.chmod(name, 0o700);
  }
  const info = await fs.lstat(name);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error("fixture parent is not an ordinary directory");
}

/** Construct owned input fixtures using native primitives rather than the implementation under test. */
export async function createFixtureTree(
  root: FixturePath,
  entries: readonly FixtureEntry[],
): Promise<void> {
  const checked = checkedEntries(entries);
  await ordinaryDirectory(root, true);
  for (const { entry, parts } of checked) {
    let parent = nativePath(root);
    for (const part of parts.slice(0, -1)) {
      parent = joinBytes(parent, part);
      await ordinaryDirectory(parent, true);
    }
    const target = joinBytes(parent, parts.at(-1)!);
    if (entry.kind === "directory") {
      await ordinaryDirectory(target, true);
    } else if (entry.kind === "file") {
      await fs.writeFile(target, entry.data, {
        flag: "wx",
        mode: entry.mode ?? 0o600,
      });
      await fs.chmod(target, entry.mode ?? 0o600);
    } else if (process.platform === "win32") {
      await createWindowsSymlinkUnits({
        link: target,
        targetUnits: wtf8Units(entry.target),
        directory: entry.directory ?? false,
      });
    } else await fs.symlink(entry.target, target);
  }
  // Restrictive parent modes become observable only after their descendants exist.
  for (const { entry } of checked.slice().reverse()) {
    if (entry.kind === "directory" && entry.mode !== undefined)
      await fs.chmod(joinBytes(root, entry.name), entry.mode);
  }
}

async function summarize(
  name: Buffer,
  physical: FixturePath,
  entry: {
    isSymbolicLink(): boolean;
    isDirectory(): boolean;
    isFile(): boolean;
  },
): Promise<FixtureSummary> {
  if (entry.isSymbolicLink()) {
    const target = (
      await fs.readlink(physical, { encoding: "buffer" })
    ).toString("base64");
    const info = await fs.lstat(physical);
    return {
      name: name.toString("base64"),
      mode: info.mode & 0o777,
      kind: "symlink",
      target,
    };
  }
  if (entry.isDirectory()) {
    const info = await fs.lstat(physical);
    return {
      name: name.toString("base64"),
      mode: info.mode & 0o777,
      kind: "directory",
    };
  }
  if (entry.isFile()) {
    const handle = await fs.open(physical, "r");
    try {
      const info = await handle.stat();
      return {
        name: name.toString("base64"),
        mode: info.mode & 0o777,
        kind: "file",
        data: (await handle.readFile()).toString("base64"),
      };
    } finally {
      await handle.close();
    }
  }
  throw new Error("unsupported fixture entry kind");
}

/** Observe names, empty directories, link targets and bytes without traversing fixture links. */
export async function inspectFixtureTree(
  root: FixturePath,
): Promise<FixtureSummary[]> {
  await ordinaryDirectory(root, false);
  const result: FixtureSummary[] = [];
  async function visit(current: FixturePath, relative: Buffer) {
    const entries = (
      await fs.readdir(current, { encoding: "buffer", withFileTypes: true })
    ).sort((a, b) => Buffer.compare(a.name, b.name));
    for (const entry of entries) {
      const name = entry.name;
      const rel = relative.length
        ? Buffer.concat([relative, Buffer.from("/"), name])
        : name;
      const physical = joinBytes(current, name),
        row = await summarize(rel, physical, entry);
      result.push(row);
      if (row.kind === "directory") await visit(physical, rel);
    }
  }
  await visit(root, Buffer.alloc(0));
  return result.sort((a, b) =>
    Buffer.compare(
      Buffer.from(a.name, "base64"),
      Buffer.from(b.name, "base64"),
    ),
  );
}

// Buffer paths carry WTF-8 on Windows. UTF-8 decoding would replace an unpaired UTF-16 unit.
function wtf8Units(bytes: Buffer): number[] {
  const units: number[] = [];
  for (let i = 0; i < bytes.length;) {
    const first = bytes[i]!;
    const width =
      first < 0x80
        ? 1
        : first >= 0xc2 && first <= 0xdf
          ? 2
          : first >= 0xe0 && first <= 0xef
            ? 3
            : first >= 0xf0 && first <= 0xf4
              ? 4
              : 0;
    let code = width === 1 ? first : first & (0x7f >> width);
    let valid = width > 0 && i + width <= bytes.length;
    for (let j = 1; valid && j < width; j++) {
      const next = bytes[i + j]!;
      valid = (next & 0xc0) === 0x80;
      code = (code << 6) | (next & 0x3f);
    }
    valid &&=
      (width < 2 || code >= 0x80) &&
      (width < 3 || code >= 0x800) &&
      (width < 4 || code >= 0x10000) &&
      code <= 0x10ffff;
    if (!valid) {
      units.push(0xfffd);
      i++;
      continue;
    }
    if (code <= 0xffff) units.push(code);
    else {
      code -= 0x10000;
      units.push(0xd800 | (code >> 10), 0xdc00 | (code & 0x3ff));
    }
    i += width;
  }
  return units;
}
const pathUnits = (name: FixturePath): number[] =>
  Buffer.isBuffer(name)
    ? wtf8Units(name)
    : Array.from({ length: name.length }, (_, i) => name.charCodeAt(i));
function checkUnits(units: readonly number[]): void {
  if (
    !units.length ||
    units.some((unit) => !Number.isInteger(unit) || unit < 1 || unit > 65535)
  )
    throw new Error("invalid native UTF16 units");
}
function powershell(): string {
  if (process.platform !== "win32")
    throw new Error("Windows fixture requires Windows");
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!systemRoot || !path.win32.isAbsolute(systemRoot))
    throw new Error("Windows fixture requires an absolute SystemRoot");
  return path.join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
}

/** Observe reparse tags without following links or reading their target data. */
export function windowsReparseTags(names: readonly Buffer[]): number[] {
  if (!names.length) return [];
  const source = String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=New-Object System.Text.UTF8Encoding($false)
$request=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class OracleReparseTags {
  [StructLayout(LayoutKind.Sequential)] public struct TagInfo { public uint Attributes; public uint Tag; }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern SafeFileHandle CreateFileW(string name,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  [return:MarshalAs(UnmanagedType.Bool)]
  static extern bool GetFileInformationByHandleEx(SafeFileHandle file,int kind,out TagInfo information,uint size);
  public static uint Read(int[] units) {
    char[] name=new char[units.Length]; for(int i=0;i<units.Length;i++) name[i]=(char)units[i];
    using(SafeFileHandle file=CreateFileW(new string(name),0,7,IntPtr.Zero,3,0x02200000,IntPtr.Zero)) {
      if(file.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
      TagInfo value; if(!GetFileInformationByHandleEx(file,9,out value,8)) throw new Win32Exception(Marshal.GetLastWin32Error());
      return value.Tag;
    }
  }
}
'@
$rows=@(foreach($name in $request.paths){[OracleReparseTags]::Read([int[]]$name)})
ConvertTo-Json -InputObject $rows -Compress
`;
  const paths = names.map((name) => {
    const units = wtf8Units(name);
    checkUnits(units);
    return units;
  });
  const result = childProcess.spawnSync(
    powershell(),
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(source, "utf16le").toString("base64"),
    ],
    {
      input: JSON.stringify({ paths }),
      encoding: "utf8",
      windowsHide: true,
      shell: false,
      timeout: 10_000,
      maxBuffer: outputLimit,
      killSignal: "SIGKILL",
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0 || result.signal !== null)
    throw new Error(`native reparse observation failed: ${result.stderr}`);
  let alive = true;
  try {
    process.kill(result.pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    alive = false;
  }
  if (alive) throw new Error("native reparse observation child survived");
  const tags: unknown = JSON.parse(result.stdout);
  if (
    !Array.isArray(tags) ||
    tags.length !== names.length ||
    tags.some((tag) => !Number.isInteger(tag) || tag <= 0 || tag > 0xffffffff)
  )
    throw new Error("invalid native reparse observations");
  return tags as number[];
}
const psArgs = (source: string) => [
  "-NoLogo",
  "-NoProfile",
  "-NonInteractive",
  "-EncodedCommand",
  Buffer.from(source, "utf16le").toString("base64"),
];

async function killOwned(child: ChildProcess): Promise<void> {
  if (!child.pid) return;
  if (process.platform === "win32") {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const killer = spawn(
      path.join(
        process.env.SystemRoot ?? process.env.SYSTEMROOT!,
        "System32",
        "taskkill.exe",
      ),
      ["/PID", String(child.pid), "/T", "/F"],
      { windowsHide: true, stdio: "ignore" },
    );
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        killer.kill("SIGKILL");
        child.kill("SIGKILL");
      }, 2000);
      killer.once("error", () => {
        clearTimeout(timer);
        child.kill("SIGKILL");
        resolve();
      });
      killer.once("close", () => {
        clearTimeout(timer);
        child.kill("SIGKILL");
        resolve();
      });
    });
  } else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
}

async function runOwned(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    input?: string;
    timeoutMs: number;
    uid?: number;
    gid?: number;
  },
): Promise<ProcessResult> {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    uid: options.uid,
    gid: options.gid,
    windowsHide: true,
    shell: false,
    detached: process.platform !== "win32",
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stdout: Buffer[] = [],
    stderr: Buffer[] = [];
  let failure: Error | undefined,
    size = 0,
    cleanup: Promise<void> | undefined;
  const stop = (reason: string) => {
    failure ??= Object.assign(
      new Error(`owned fixture process ${child.pid} ${reason}`),
      { pid: child.pid },
    );
    cleanup ??= killOwned(child);
  };
  const timer = setTimeout(
    () => stop("exceeded its deadline"),
    options.timeoutMs,
  );
  for (const [stream, chunks] of [
    [child.stdout, stdout],
    [child.stderr, stderr],
  ] as const)
    stream.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > outputLimit) stop("exceeded its output bound");
      else chunks.push(chunk);
    });
  child.stdin.on("error", (error) => {
    if ((error as NodeJS.ErrnoException).code !== "EPIPE")
      stop(`stdin failed: ${error.message}`);
  });
  child.stdin.end(options.input);
  try {
    const result = await new Promise<ProcessResult>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (exitCode, signal) =>
        resolve({
          stdout: Buffer.concat(stdout),
          stderr: Buffer.concat(stderr),
          exitCode,
          signal,
        }),
      );
    });
    await cleanup;
    if (failure) throw failure;
    return result;
  } finally {
    clearTimeout(timer);
  }
}

async function nativeJson(source: string, request: unknown): Promise<unknown> {
  const result = await runOwned(powershell(), psArgs(source), {
    input: JSON.stringify(request),
    timeoutMs: 10_000,
  });
  if (result.exitCode !== 0 || result.signal !== null)
    throw new Error(
      `native fixture failed: ${result.stderr.toString()} (${result.exitCode}/${result.signal})`,
    );
  return JSON.parse(result.stdout.toString());
}

/** Create an owned native symlink without Node's lossy symlink-target decoding. */
export async function createWindowsSymlinkUnits(spec: {
  link: FixturePath;
  targetUnits: number[];
  directory: boolean;
}): Promise<void> {
  const linkUnits = pathUnits(spec.link);
  checkUnits(linkUnits);
  checkUnits(spec.targetUnits);
  const result = (await nativeJson(
    String.raw`
$ErrorActionPreference='Stop'
$r=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class OwnedFixtureLink {
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
 [return: MarshalAs(UnmanagedType.I1)] public static extern bool CreateSymbolicLinkW(string link, string target, uint flags);
 public static string Text(int[] units) { return new string(Array.ConvertAll(units, value => (char)value)); }
}
'@
$flags=2
if($r.directory){$flags=$flags -bor 1}
$ok=[OwnedFixtureLink]::CreateSymbolicLinkW([OwnedFixtureLink]::Text([int[]]$r.link),[OwnedFixtureLink]::Text([int[]]$r.target),[uint32]$flags)
$code=0
if(-not $ok){$code=[Runtime.InteropServices.Marshal]::GetLastWin32Error()}
if(-not $ok -and $code -eq 87){
 $ok=[OwnedFixtureLink]::CreateSymbolicLinkW([OwnedFixtureLink]::Text([int[]]$r.link),[OwnedFixtureLink]::Text([int[]]$r.target),[uint32]($flags -band 1))
 if($ok){$code=0}else{$code=[Runtime.InteropServices.Marshal]::GetLastWin32Error()}
}
ConvertTo-Json -InputObject @{ok=$ok;code=$code} -Compress
`,
    { link: linkUnits, target: spec.targetUnits, directory: spec.directory },
  )) as { ok: boolean; code: number };
  if (
    typeof result.ok !== "boolean" ||
    !Number.isInteger(result.code) ||
    result.code < 0 ||
    result.code > 0xffffffff ||
    result.ok !== (result.code === 0)
  )
    throw new Error("invalid native symlink response");
  if (!result.ok)
    throw Object.assign(
      new Error(`native fixture symlink failed: ${result.code}`),
      {
        code: result.code === 1314 ? "EPERM" : "NATIVE_LINK",
        nativeCode: result.code,
      },
    );
}

/** Classify only native permission or unsupported-filesystem failures from a live symlink attempt. */
export function isSymlinkCapabilityError(
  error: unknown,
): error is Error & { nativeCode: number } {
  return (
    error instanceof Error &&
    Object.hasOwn(error, "nativeCode") &&
    [5, 50, 1314].includes((error as Error & { nativeCode: number }).nativeCode)
  );
}

const holderSource = String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Threading;
public static class OwnedFixtureWatchdog {
 public static string Text(int[] units) { return new string(Array.ConvertAll(units, value => (char)value)); }
 public static void Start(int ms) { var t=new Thread(()=>{Thread.Sleep(ms);Environment.Exit(124);});t.IsBackground=true;t.Start(); }
}
'@
$r=ConvertFrom-Json -InputObject ([Console]::In.ReadLine())
[OwnedFixtureWatchdog]::Start([int]$r.timeout)
$access=[System.IO.FileAccess]::Read
if($r.access -eq 'readwrite'){$access=[System.IO.FileAccess]::ReadWrite}
$file=[System.IO.File]::Open([OwnedFixtureWatchdog]::Text([int[]]$r.name),[System.IO.FileMode]::Open,$access,[System.IO.FileShare]$r.share)
try {
 [Console]::Out.WriteLine((ConvertTo-Json -InputObject @{kind='ready';pid=$PID} -Compress));[Console]::Out.Flush()
 while($null -ne ($line=[Console]::In.ReadLine())) {
  $command=ConvertFrom-Json -InputObject $line
  if($command.operation -eq 'close'){break}
  if($command.operation -ne 'read'){throw 'unknown holder command'}
  if($file.Length -gt 1048576){throw 'held file exceeds bound'}
  $file.Position=0
  $bytes=New-Object byte[] ([int]$file.Length)
  $offset=0
  while($offset -lt $bytes.Length){$count=$file.Read($bytes,$offset,$bytes.Length-$offset);if($count -eq 0){throw 'short held read'};$offset+=$count}
  [Console]::Out.WriteLine((ConvertTo-Json -InputObject @{kind='read';data=[Convert]::ToBase64String($bytes)} -Compress));[Console]::Out.Flush()
 }
} finally {$file.Dispose()}
[Console]::Out.WriteLine('{"kind":"closed"}');[Console]::Out.Flush()
`;

/** Keep a real native handle alive across the action, with an acknowledged close and owned-process cleanup. */
export async function withWindowsHandle<T>(
  spec: {
    name: FixturePath;
    access: "read" | "readwrite";
    share: number;
    timeoutMs?: number;
  },
  action: (held: { pid: number; read: () => Promise<Buffer> }) => Promise<T>,
): Promise<T> {
  if (!Number.isInteger(spec.share) || spec.share < 0 || spec.share > 7)
    throw new Error("invalid fixture share flags");
  const units = pathUnits(spec.name);
  checkUnits(units);
  const timeout = spec.timeoutMs ?? 30_000;
  const child = spawn(powershell(), psArgs(holderSource), {
    windowsHide: true,
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines = createInterface({ input: child.stdout });
  const messages: unknown[] = [],
    waiters: {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
    }[] = [];
  let failure: Error | undefined,
    size = 0,
    stderr = "",
    closing = false,
    cleanup: Promise<void> | undefined;
  const fail = (error: Error) => {
    failure ??= error;
    for (const waiter of waiters.splice(0)) waiter.reject(failure);
  };
  const exited = new Promise<void>((resolve, reject) => {
    child.once("error", (error) => {
      fail(error);
      reject(error);
    });
    child.once("close", (code, signal) => {
      if (!closing || code !== 0 || signal !== null)
        fail(
          new Error(
            `native fixture holder exited ${code}/${signal}: ${stderr}`,
          ),
        );
      if (failure) reject(failure);
      else resolve();
    });
  });
  // The holder may fail while the user's action is pending; attach immediately.
  void exited.catch(() => {});
  const timer = setTimeout(() => {
    fail(
      Object.assign(
        new Error(`native fixture holder ${child.pid} exceeded its deadline`),
        { pid: child.pid },
      ),
    );
    cleanup ??= killOwned(child);
  }, timeout);
  const readiness = setTimeout(
    () => {
      fail(new Error("native fixture holder exceeded readiness deadline"));
      cleanup ??= killOwned(child);
    },
    Math.min(timeout, 10_000),
  );
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (bytes: Buffer) => {
      size += bytes.length;
      if (stream === child.stderr && size <= outputLimit)
        stderr += bytes.toString();
      if (size > outputLimit) {
        fail(new Error("native fixture holder exceeded its output bound"));
        cleanup ??= killOwned(child);
      }
    });
  lines.on("line", (line) => {
    try {
      const message: unknown = JSON.parse(line);
      const waiter = waiters.shift();
      if (waiter) waiter.resolve(message);
      else messages.push(message);
    } catch (error) {
      fail(error as Error);
      cleanup ??= killOwned(child);
    }
  });
  const next = (): Promise<unknown> =>
    failure
      ? Promise.reject(failure)
      : messages.length
        ? Promise.resolve(messages.shift())
        : new Promise((resolve, reject) => waiters.push({ resolve, reject }));
  child.stdin.on("error", (error) => fail(error));
  child.stdin.write(
    JSON.stringify({
      name: units,
      access: spec.access,
      share: spec.share,
      timeout,
    }) + "\n",
  );
  let result!: T;
  let primary: unknown;
  let hasPrimary = false;
  let cleanupError: unknown;
  let hasCleanupError = false;
  try {
    const ready = (await next()) as { kind: string; pid: number };
    if (ready.kind !== "ready" || ready.pid !== child.pid)
      throw new Error("invalid native fixture readiness");
    clearTimeout(readiness);
    let serial = Promise.resolve();
    result = await Promise.race([
      action({
        pid: ready.pid,
        read: () => {
          const read = serial.then(async () => {
            child.stdin.write('{"operation":"read"}\n');
            const row = (await next()) as { kind: string; data: string };
            if (
              row.kind !== "read" ||
              typeof row.data !== "string" ||
              Buffer.from(row.data, "base64").toString("base64") !== row.data
            )
              throw new Error("invalid native held-file bytes");
            return Buffer.from(row.data, "base64");
          });
          serial = read.then(
            () => {},
            () => {},
          );
          return read;
        },
      }),
      exited.then(() => {
        throw new Error("native holder exited before action completed");
      }),
    ]);
  } catch (error) {
    primary = error;
    hasPrimary = true;
  } finally {
    try {
      if (!failure && child.exitCode === null && child.signalCode === null) {
        closing = true;
        child.stdin.end('{"operation":"close"}\n');
        const message = (await next()) as { kind: string };
        if (message.kind !== "closed") {
          cleanupError = new Error("native holder did not acknowledge close");
          hasCleanupError = true;
          await killOwned(child);
          await exited.catch(() => {});
        } else {
          await exited;
        }
      } else {
        cleanup ??= killOwned(child);
        await cleanup;
        await exited.catch(() => {});
        if (failure && !hasPrimary) {
          cleanupError = failure;
          hasCleanupError = true;
        }
      }
    } catch (error) {
      await killOwned(child);
      await exited.catch(() => {});
      cleanupError = error;
      hasCleanupError = true;
    } finally {
      clearTimeout(timer);
      clearTimeout(readiness);
      lines.close();
    }
  }
  if (hasCleanupError) {
    if (!hasPrimary) throw cleanupError;
    throw new AggregateError(
      [primary, cleanupError],
      "fixture action and cleanup failed",
    );
  }
  if (hasPrimary) throw primary;
  return result;
}

const aclSource = String.raw`
$ErrorActionPreference='Stop'
$r=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$item=Get-Item -LiteralPath ([string]$r.name) -Force
$acl=$item.GetAccessControl()
$section=[System.Security.AccessControl.AccessControlSections]::Access
if($r.restore){
 $acl.SetSecurityDescriptorSddlForm([string]$r.sddl,$section)
 $item.SetAccessControl($acl)
 ConvertTo-Json -InputObject @{restored=$true} -Compress
}else{
 $original=$acl.GetSecurityDescriptorSddlForm($section)
 $sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User
 $rule=New-Object System.Security.AccessControl.FileSystemAccessRule($sid,[System.Security.AccessControl.FileSystemRights]::$($r.rights),[System.Security.AccessControl.InheritanceFlags]::None,[System.Security.AccessControl.PropagationFlags]::None,[System.Security.AccessControl.AccessControlType]::Deny)
 $acl.AddAccessRule($rule)
 try {$item.SetAccessControl($acl)}
 catch [System.UnauthorizedAccessException] {ConvertTo-Json -InputObject @{unsupported=$_.Exception.Message} -Compress; exit}
 ConvertTo-Json -InputObject @{sddl=$original} -Compress
}
`;

/** An owned ACL setup was refused by the same narrow setter failure the original fixture permitted. */
export class OwnedAclCapabilityError extends Error {}

/** Deny one right to the current principal and restore the exact owned ACL in finally. */
export async function withOwnedAclDeny<T>(
  spec: {
    name: string;
    rights: "CreateDirectories" | "ReadData";
    native?: typeof nativeJson;
  },
  action: () => Promise<T>,
): Promise<T> {
  if (!path.isAbsolute(spec.name))
    throw new Error("ACL fixture requires an absolute owned path");
  const info = await fs.lstat(spec.name);
  if (info.isSymbolicLink())
    throw new Error("ACL fixture cannot target a link");
  const native = spec.native ?? nativeJson;
  const result = (await native(aclSource, {
    name: spec.name,
    rights: spec.rights,
    restore: false,
  })) as {
    sddl?: string;
    unsupported?: string;
  };
  if (Object.hasOwn(result, "unsupported")) {
    if (
      typeof result.unsupported !== "string" ||
      !result.unsupported ||
      Object.keys(result).join() !== "unsupported"
    )
      throw new Error("invalid native ACL capability response");
    throw new OwnedAclCapabilityError(result.unsupported);
  }
  if (typeof result.sddl !== "string" || !result.sddl)
    throw new Error("native ACL fixture omitted original descriptor");
  let value!: T;
  let actionError: unknown;
  let failed = false;
  let restored: { restored: boolean } | undefined;
  try {
    value = await action();
  } catch (error) {
    actionError = error;
    failed = true;
  } finally {
    restored = (await native(aclSource, {
      name: spec.name,
      restore: true,
      sddl: result.sddl,
    })) as { restored: boolean };
  }
  if (restored.restored !== true)
    throw new Error("native ACL fixture did not restore descriptor");
  if (failed) throw actionError;
  return value;
}

function linuxOnly(): void {
  if (process.platform !== "linux")
    throw new Error("deep fixture requires Linux procfs");
}
const directoryFlags =
  constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const fdPath = (directory: FileHandle, name: Buffer) =>
  Buffer.concat([Buffer.from(`/proc/self/fd/${directory.fd}/`), name]);
async function parentHandle(
  root: string,
  parts: Buffer[],
  create: boolean,
): Promise<FileHandle> {
  let current = await fs.open(root, directoryFlags);
  try {
    for (const name of parts) {
      if (create) await ordinaryDirectory(fdPath(current, name), true);
      const next = await fs.open(fdPath(current, name), directoryFlags);
      await current.close();
      current = next;
    }
    return current;
  } catch (error) {
    await current.close();
    throw error;
  }
}

/** Construct long Linux fixtures one component at a time, keeping at most two directory handles. */
export async function createPosixFixtureTree(
  root: string,
  entries: readonly FixtureEntry[],
): Promise<void> {
  linuxOnly();
  const checked = checkedEntries(entries);
  await ordinaryDirectory(root, true);
  for (const { entry, parts } of checked) {
    const parent = await parentHandle(root, parts.slice(0, -1), true);
    const target = fdPath(parent, parts.at(-1)!);
    try {
      if (entry.kind === "directory") {
        await ordinaryDirectory(target, true);
      } else if (entry.kind === "file") {
        await fs.writeFile(target, entry.data, {
          flag: "wx",
          mode: entry.mode ?? 0o600,
        });
        await fs.chmod(target, entry.mode ?? 0o600);
      } else await fs.symlink(entry.target, target);
    } finally {
      await parent.close();
    }
  }
  for (const { entry, parts } of checked.slice().reverse()) {
    if (entry.kind !== "directory" || entry.mode === undefined) continue;
    const parent = await parentHandle(root, parts.slice(0, -1), false);
    try {
      await fs.chmod(fdPath(parent, parts.at(-1)!), entry.mode);
    } finally {
      await parent.close();
    }
  }
}

/** Inspect a deep fixture independently, reopening parent components to bound descriptor usage. */
export async function inspectPosixFixtureTree(
  root: string,
): Promise<FixtureSummary[]> {
  linuxOnly();
  const result: FixtureSummary[] = [],
    pending: Buffer[][] = [[]];
  while (pending.length) {
    const parts = pending.pop()!,
      parent = await parentHandle(root, parts, false);
    try {
      for (const entry of (
        await fs.readdir(`/proc/self/fd/${parent.fd}`, {
          encoding: "buffer",
          withFileTypes: true,
        })
      ).sort((a, b) => Buffer.compare(a.name, b.name))) {
        const name = entry.name;
        const components = [...parts, name],
          relative = Buffer.concat(
            components.flatMap((part, i) =>
              i ? [Buffer.from("/"), part] : [part],
            ),
          );
        const row = await summarize(relative, fdPath(parent, name), entry);
        result.push(row);
        if (row.kind === "directory") pending.push(components);
      }
    } finally {
      await parent.close();
    }
  }
  return result.sort((a, b) =>
    Buffer.compare(
      Buffer.from(a.name, "base64"),
      Buffer.from(b.name, "base64"),
    ),
  );
}

/** Read one owned deep regular file; only genuine absence returns null. */
export async function readPosixFixtureFile(
  root: string,
  relative: Buffer,
): Promise<Buffer | null> {
  linuxOnly();
  const parts = components(relative);
  let parent: FileHandle | undefined;
  try {
    parent = await parentHandle(root, parts.slice(0, -1), false);
    const file = await fs.open(
      fdPath(parent, parts.at(-1)!),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      if (!(await file.stat()).isFile())
        throw new Error("fixture observation requires a regular file");
      return await file.readFile();
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  } finally {
    await parent?.close();
  }
}

/** Remove only the supplied owned tree, never following a link or requiring a full deep pathname. */
export async function removePosixFixtureTree(root: string): Promise<void> {
  linuxOnly();
  await ordinaryDirectory(root, false);
  await fs.chmod(root, 0o700);
  const pending: { parts: Buffer[]; remove: boolean }[] = [
    { parts: [], remove: false },
  ];
  while (pending.length) {
    const { parts, remove } = pending.pop()!;
    if (remove) {
      if (!parts.length) {
        await fs.rmdir(root);
        continue;
      }
      const parent = await parentHandle(root, parts.slice(0, -1), false);
      try {
        await fs.rmdir(fdPath(parent, parts.at(-1)!));
      } finally {
        await parent.close();
      }
      continue;
    }
    const directory = await parentHandle(root, parts, false);
    pending.push({ parts, remove: true });
    try {
      for (const name of await fs.readdir(`/proc/self/fd/${directory.fd}`, {
        encoding: "buffer",
      })) {
        const physical = fdPath(directory, name),
          info = await fs.lstat(physical);
        if (info.isDirectory() && !info.isSymbolicLink()) {
          await fs.chmod(physical, 0o700);
          pending.push({ parts: [...parts, name], remove: false });
        } else await fs.unlink(physical);
      }
    } finally {
      await directory.close();
    }
  }
}

/** Execute the actual requested child under a fixed live descriptor limit, preserving each argv value. */
export async function runWithFdLimit(spec: {
  command: string;
  args: string[];
  cwd?: string;
  limit: number;
  timeoutMs: number;
  uid?: number;
  gid?: number;
  umask?: number;
}): Promise<ProcessResult> {
  linuxOnly();
  if (
    !Number.isSafeInteger(spec.limit) ||
    spec.limit < 16 ||
    spec.limit > 65535
  )
    throw new Error("invalid fixture FD limit");
  const mask = spec.umask ?? 0o022;
  if (!Number.isInteger(mask) || mask < 0 || mask > 0o777)
    throw new Error("invalid fixture umask");
  return runOwned(
    "/bin/bash",
    [
      "-c",
      'set -e; umask "$1"; ulimit -n "$2"; shift 2; cmd="$AGENTICS_OWNED_FD_COMMAND"; unset AGENTICS_OWNED_FD_COMMAND; exec "$cmd" "$@"',
      "owned-fd-fixture",
      mask.toString(8),
      String(spec.limit),
      ...spec.args,
    ],
    {
      ...spec,
      env: { ...process.env, AGENTICS_OWNED_FD_COMMAND: spec.command },
    },
  );
}

/** A per-invocation Windows job owns the launcher and all children before the command starts. */
export const windowsOwnedJobSource = String.raw`$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$ownedRequest=ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($env:AGENTICS_OWNED_JOB_REQUEST))
[Environment]::SetEnvironmentVariable('AGENTICS_OWNED_JOB_REQUEST',$null,'Process')
function Write-OwnedReport($value){[IO.File]::WriteAllText([string]$ownedRequest.report, (ConvertTo-Json -InputObject $value -Compress), (New-Object Text.UTF8Encoding($false)))}
function Text-Units($units){return -join @($units | ForEach-Object {[char][int]$_})}
function Quote-Owned([string]$text){
  $b=New-Object Text.StringBuilder
  [void]$b.Append([char]34)
  $slashes=0
  foreach($c in $text.ToCharArray()){
    if($c -eq [char]92){$slashes++;continue}
    if($c -eq [char]34){[void]$b.Append([char]92,2*$slashes+1);[void]$b.Append([char]34)}
    else{[void]$b.Append([char]92,$slashes);[void]$b.Append($c)}
    $slashes=0
  }
  [void]$b.Append([char]92,2*$slashes)
  [void]$b.Append([char]34)
  return $b.ToString()
}
function Zero-Owned([int]$size){$memory=[Runtime.InteropServices.Marshal]::AllocHGlobal($size);[Runtime.InteropServices.Marshal]::Copy((New-Object byte[] $size),0,$memory,$size);return $memory}
$ownedChildPid=0
try{
  if([IntPtr]::Size -ne 8){throw 'owned Windows job requires a 64-bit host'}
  $assembly=[AppDomain]::CurrentDomain.DefineDynamicAssembly((New-Object Reflection.AssemblyName('OwnedOracleJob')),[Reflection.Emit.AssemblyBuilderAccess]::Run)
  $module=$assembly.DefineDynamicModule('OwnedOracleJob')
  $type=$module.DefineType('OwnedOracleJob.Native',[Reflection.TypeAttributes]'Public,Sealed,Abstract')
  function Define-Owned([string]$name,[Type]$result,[Type[]]$parameters){
    $method=$type.DefinePInvokeMethod($name,'kernel32.dll',[Reflection.MethodAttributes]'Public,Static,PinvokeImpl',[Reflection.CallingConventions]::Standard,$result,$parameters,[Runtime.InteropServices.CallingConvention]::Winapi,[Runtime.InteropServices.CharSet]::Unicode)
    $ctor=[Runtime.InteropServices.DllImportAttribute].GetConstructor([Type[]]@([string]))
    $fields=[Reflection.FieldInfo[]]@([Runtime.InteropServices.DllImportAttribute].GetField('SetLastError'),[Runtime.InteropServices.DllImportAttribute].GetField('ExactSpelling'),[Runtime.InteropServices.DllImportAttribute].GetField('CharSet'))
    $attribute=New-Object Reflection.Emit.CustomAttributeBuilder($ctor,[object[]]@('kernel32.dll'),$fields,[object[]]@($true,$true,[Runtime.InteropServices.CharSet]::Unicode))
    $method.SetCustomAttribute($attribute)
    $method.SetImplementationFlags([Reflection.MethodImplAttributes]::PreserveSig)
  }
  Define-Owned 'CreateJobObjectW' ([IntPtr]) ([Type[]]@([IntPtr],[string]))
  Define-Owned 'SetInformationJobObject' ([int]) ([Type[]]@([IntPtr],[int],[IntPtr],[uint32]))
  Define-Owned 'AssignProcessToJobObject' ([int]) ([Type[]]@([IntPtr],[IntPtr]))
  Define-Owned 'GetCurrentProcess' ([IntPtr]) ([Type[]]@())
  Define-Owned 'GetStdHandle' ([IntPtr]) ([Type[]]@([int]))
  Define-Owned 'SetHandleInformation' ([int]) ([Type[]]@([IntPtr],[uint32],[uint32]))
  Define-Owned 'CreateProcessW' ([int]) ([Type[]]@([IntPtr],[Text.StringBuilder],[IntPtr],[IntPtr],[int],[uint32],[IntPtr],[string],[IntPtr],[IntPtr]))
  Define-Owned 'WaitForSingleObject' ([uint32]) ([Type[]]@([IntPtr],[uint32]))
  Define-Owned 'GetExitCodeProcess' ([int]) ([Type[]]@([IntPtr],[IntPtr]))
  Define-Owned 'QueryInformationJobObject' ([int]) ([Type[]]@([IntPtr],[int],[IntPtr],[uint32],[IntPtr]))
  Define-Owned 'CloseHandle' ([int]) ([Type[]]@([IntPtr]))
  $native=$type.CreateType()
  $ownedJob=$native::CreateJobObjectW([IntPtr]::Zero,$null)
  if($ownedJob -eq [IntPtr]::Zero){throw 'CreateJobObject failed'}
  $limits=Zero-Owned 144
  [Runtime.InteropServices.Marshal]::WriteInt32($limits,16,0x2000)
  if($native::SetInformationJobObject($ownedJob,9,$limits,144) -eq 0){throw 'SetInformationJobObject failed'}
  if($native::AssignProcessToJobObject($ownedJob,$native::GetCurrentProcess()) -eq 0){throw 'AssignProcessToJobObject failed'}
  $startup=Zero-Owned 104
  [Runtime.InteropServices.Marshal]::WriteInt32($startup,0,104)
  [Runtime.InteropServices.Marshal]::WriteInt32($startup,60,0x100)
  foreach($item in @(@(-10,80),@(-11,88),@(-12,96))){
    $handle=$native::GetStdHandle($item[0])
    if($native::SetHandleInformation($handle,1,1) -eq 0){throw 'standard handle inheritance failed'}
    [Runtime.InteropServices.Marshal]::WriteIntPtr($startup,$item[1],$handle)
  }
  $parts=@((Quote-Owned (Text-Units $ownedRequest.command)))
  foreach($argument in $ownedRequest.arguments){$parts+=Quote-Owned (Text-Units $argument.units)}
  $command=New-Object Text.StringBuilder([string]::Join(' ',[string[]]$parts))
  $information=Zero-Owned 24
  if($native::CreateProcessW([IntPtr]::Zero,$command,[IntPtr]::Zero,[IntPtr]::Zero,1,0x08000000,[IntPtr]::Zero,(Text-Units $ownedRequest.cwd),$startup,$information) -eq 0){throw ('cannot start owned command code='+[Runtime.InteropServices.Marshal]::GetLastWin32Error())}
  $ownedProcess=[Runtime.InteropServices.Marshal]::ReadIntPtr($information,0)
  [void]$native::CloseHandle([Runtime.InteropServices.Marshal]::ReadIntPtr($information,8))
  $ownedChildPid=[Runtime.InteropServices.Marshal]::ReadInt32($information,16)
  Write-OwnedReport @{pid=$ownedChildPid;done=$false}
  $deadline=[DateTime]::UtcNow.AddMilliseconds([int]$ownedRequest.timeoutMs)
  $accounting=Zero-Owned 48
  while($true){
    $wait=$native::WaitForSingleObject($ownedProcess,0)
    if($wait -ne 0 -and $wait -ne 258){throw 'owned process wait failed'}
    if($native::QueryInformationJobObject($ownedJob,1,$accounting,48,[IntPtr]::Zero) -eq 0){throw 'job accounting failed'}
    $active=[Runtime.InteropServices.Marshal]::ReadInt32($accounting,40)
    if($wait -eq 0 -and $active -eq 1){break}
    if([DateTime]::UtcNow -ge $deadline){Write-OwnedReport @{pid=$ownedChildPid;done=$false;error='timeout waiting for owned process tree'};exit 124}
    [Threading.Thread]::Sleep(10)
  }
  $exit=Zero-Owned 4
  if($native::GetExitCodeProcess($ownedProcess,$exit) -eq 0){throw 'cannot read owned exit code'}
  $exitBytes=New-Object byte[] 4
  [Runtime.InteropServices.Marshal]::Copy($exit,$exitBytes,0,4)
  $ownedExit=[BitConverter]::ToUInt32($exitBytes,0)
  Write-OwnedReport @{pid=$ownedChildPid;done=$true;exitCode=$ownedExit}
  exit 0
}catch{
  Write-OwnedReport @{pid=$ownedChildPid;done=$false;error=$_.Exception.Message}
  exit 125
}
`;
