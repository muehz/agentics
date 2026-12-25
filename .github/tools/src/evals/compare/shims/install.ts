import { createHash, randomBytes } from "node:crypto";
import { startManaged } from "../../process/managed.ts";
import { windowsAdapter } from "../../process/windows.ts";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import {
  basename,
  delimiter,
  dirname,
  extname,
  isAbsolute,
  join,
  resolve,
} from "node:path";
import { fileURLToPath } from "node:url";
import { lookPath, ExecutableLookupError } from "../../process/resolve.ts";
import { windowsSystemDirectory } from "../../platform/windows-system-directory.ts";

export type ShimLane = "claude" | "codex" | "copilot" | "agy";
export type ShimEnvironment = Readonly<Record<string, string | undefined>>;
export interface InstalledShims {
  binDir: string;
  env: Record<string, string>;
}
export interface InstallOptions {
  lanes?: readonly ShimLane[];
  env?: ShimEnvironment;
}
interface InstallOverrides {
  extraDirectories?: () => readonly string[];
}
export interface InstallRequest {
  dir: string;
  lane: ShimLane;
  entry: string;
  env?: ShimEnvironment;
}

const lanes: readonly ShimLane[] = ["claude", "codex", "copilot", "agy"];
const defaultEntry = fileURLToPath(new URL("./shim.ts", import.meta.url));
const compilation = new Map<string, Promise<string>>();
let systemDirectory: string | undefined;
let cachedWrapperBytes: Buffer | undefined;
let wrapperInFlight: { readonly promise: Promise<Buffer> } | undefined;

function envValue(env: ShimEnvironment, name: string): string | undefined {
  if (process.platform !== "win32") return env[name];
  return Object.entries(env).find(
    ([key, value]) => key.toUpperCase() === name && value !== undefined,
  )?.[1];
}
function projection(path: string, message: string): void {
  if (!isAbsolute(path) || path.includes("\0")) throw new Error(message);
  if (path.includes(delimiter))
    throw new Error("shim PATH directory cannot contain delimiter");
}
function validateLane(lane: string): asserts lane is ShimLane {
  if (!lanes.includes(lane as ShimLane)) throw new Error("shim lane invalid");
}
function validateEntry(entry: string): void {
  if (
    !isAbsolute(entry) ||
    entry.includes("\0") ||
    ![".mjs", ".ts"].includes(extname(entry))
  )
    throw new Error("shim entry must be absolute .mjs or .ts");
}
function shellQuote(text: string): string {
  return "'" + text.replaceAll("'", "'\\''") + "'";
}

function exposedLane(
  extra: string,
  unselected: readonly ShimLane[],
  env: ShimEnvironment,
): ShimLane | undefined {
  // Enumeration avoids expensive native probes of names that cannot exist. A candidate still uses actual lookPath.
  // Normalize case on POSIX too so case-insensitive filesystems (such as default macOS APFS) do not miss CLAUDE
  // before lookPath distinguishes case-sensitive vs. case-insensitive lookups.
  const names = readdirSync(extra);
  for (const lane of unselected) {
    if (
      !names.some((name) => {
        const lower = name.toLowerCase();
        return process.platform === "win32"
          ? lower === lane || lower.startsWith(lane + ".")
          : lower === lane;
      })
    )
      continue;
    try {
      lookPath(join(extra, lane), {
        env,
        platform: process.platform,
        cwd: process.cwd(),
      });
    } catch (cause) {
      if (cause instanceof ExecutableLookupError && !cause.errDot) continue;
      throw cause;
    }
    return lane;
  }
  return undefined;
}

function resolveGitDirectory(
  env: ShimEnvironment,
  unselected: readonly ShimLane[],
): string {
  const gitPath = lookPath("git", {
    env,
    platform: process.platform,
    cwd: process.cwd(),
  });
  const gitDir = dirname(gitPath);
  if (
    process.platform === "win32" ||
    unselected.length === 0 ||
    !isAbsolute(gitDir) ||
    gitDir.includes("\0") ||
    gitDir.includes(delimiter)
  )
    return gitDir;
  if (exposedLane(gitDir, unselected, env) === undefined) return gitDir;
  // On POSIX hosts such as Homebrew macOS, git can be symlinked into a shared
  // bin directory alongside real vendor CLIs while its canonical Cellar bin
  // directory contains only git. Fall back to the canonical directory only when
  // it still resolves git and exposes no unselected vendor CLI; otherwise fail
  // closed via gitDir.
  let realGitPath: string;
  try {
    realGitPath = realpathSync(gitPath);
  } catch {
    return gitDir;
  }
  const realGitDir = dirname(realGitPath);
  if (
    realGitDir === gitDir ||
    basename(realGitPath) !== "git" ||
    !isAbsolute(realGitDir) ||
    realGitDir.includes("\0") ||
    realGitDir.includes(delimiter)
  )
    return gitDir;
  try {
    if (exposedLane(realGitDir, unselected, env) === undefined)
      return realGitDir;
  } catch {
    return gitDir;
  }
  return gitDir;
}

function prepare(
  dir: string,
  selected: readonly ShimLane[],
  env: ShimEnvironment,
  overrides: InstallOverrides,
): InstalledShims {
  for (const lane of selected) validateLane(lane);
  const binDir = resolve(dir, "bin");
  projection(binDir, "shim bin directory must be absolute");
  const records =
    envValue(env, "AGENTICS_EVAL_SHIM_DIR") ?? resolve(dir, "records");
  if (!isAbsolute(records) || records.includes("\0"))
    throw new Error("shim record directory must be absolute");
  const supplied = overrides.extraDirectories?.();
  if (supplied)
    for (const extra of supplied)
      projection(extra, "shim extra directory must be absolute");
  const unselected = lanes.filter((lane) => !selected.includes(lane));
  const extras = supplied ?? [
    dirname(process.execPath),
    resolveGitDirectory(env, unselected),
    ...(process.platform === "win32"
      ? [
          join(
            envValue(env, "SYSTEMROOT") ??
              dirname((systemDirectory ??= windowsSystemDirectory())),
            "System32",
          ),
        ]
      : []),
  ];
  for (const extra of extras)
    projection(extra, "shim extra directory must be absolute");
  const installedEnv = Object.fromEntries(
    Object.entries(
      mergeShimEnv(env, {
        PATH: [binDir, ...extras].join(delimiter),
        AGENTICS_EVAL_SHIM_DIR: records,
      }),
    ).filter((pair): pair is [string, string] => pair[1] !== undefined),
  );
  for (const extra of extras) {
    const lane = exposedLane(extra, unselected, installedEnv);
    if (lane !== undefined)
      throw new Error(`shim PATH would expose a real ${lane} in ${extra}`);
  }
  return { binDir, env: installedEnv };
}

const wrapperSource = String.raw`
using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Reflection;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using System.Runtime.InteropServices;
public static class AgenticsShim {
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32.dll")] static extern bool GetHandleInformation(IntPtr handle, out uint flags);
  [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
  // The wrapper can start with an inheritable duplicate of its caller's stdout pipe besides
  // its standard handles. Node passes it on to the shim and to the shim's detached
  // descendants, so the caller's stdout would not reach end-of-file until they exit.
  // Only handle values 4..0xFFFC are cleared; an inheritable handle above 0x10000 is not.
  static void InheritStdioOnly() {
    IntPtr input = GetStdHandle(-10), output = GetStdHandle(-11), error = GetStdHandle(-12);
    for (long value = 4; value < 0x10000; value += 4) {
      IntPtr handle = new IntPtr(value); uint flags;
      if (handle != input && handle != output && handle != error && GetHandleInformation(handle, out flags) && (flags & 1) != 0)
        SetHandleInformation(handle, 1, 0);
    }
  }
  static string Quote(string value) {
    var result = new StringBuilder("\"");
    int slashes = 0;
    foreach (char c in value) {
      if (c == '\\') { slashes++; continue; }
      if (c == '"') { result.Append('\\', slashes * 2 + 1); result.Append(c); }
      else { result.Append('\\', slashes); result.Append(c); }
      slashes = 0;
    }
    result.Append('\\', slashes * 2); result.Append('"'); return result.ToString();
  }
  static string Tail(string raw) {
    int i=0; while(i<raw.Length && (raw[i]==' ' || raw[i]=='\t')) i++;
    if(i<raw.Length && raw[i]=='"') { i++; while(i<raw.Length && raw[i]!='"') i++; if(i<raw.Length) i++; }
    else { while(i<raw.Length && raw[i]!=' ' && raw[i]!='\t') i++; }
    return raw.Substring(i);
  }
  public static int Main() {
    try {
      string own = Assembly.GetExecutingAssembly().Location;
      string lane = Path.GetFileNameWithoutExtension(own);
      if(lane!="claude" && lane!="codex" && lane!="copilot" && lane!="agy") throw new Exception();
      var config = new JavaScriptSerializer().Deserialize<Dictionary<string,string>>(File.ReadAllText(Path.ChangeExtension(own,"shim.json")));
      string node=config["node"], entry=config["entry"];
      if(!Path.IsPathRooted(node) || !Path.IsPathRooted(entry)) throw new Exception();
      var info = new ProcessStartInfo();
      info.FileName = node;
      info.Arguments = "--disable-warning=ExperimentalWarning " + Quote(entry) + " " + Quote(lane) + Tail(Environment.CommandLine);
      info.UseShellExecute = false;
      InheritStdioOnly();
      using(var child = Process.Start(info)) { child.WaitForExit(); return child.ExitCode; }
    } catch { try { Console.Error.WriteLine("shim wrapper failed"); } catch {} return 70; }
  }
}
`;

function emptyWin32Resources(): Buffer {
  const fileHeaderSize = 20;
  const sectionHeaderSize = 40;
  const resourceDirectorySize = 16;
  const stringTableSize = 4;
  const sectionCount = 2;
  const resourceOffset = fileHeaderSize + sectionCount * sectionHeaderSize;
  const stringTableOffset = resourceOffset + resourceDirectorySize;
  const coff = Buffer.alloc(stringTableOffset + stringTableSize);

  // The AnyCPU wrapper uses PE32. Its COFF resource object uses the matching I386 machine.
  coff.writeUInt16LE(0x014c, 0);
  coff.writeUInt16LE(sectionCount, 2);
  coff.writeUInt32LE(stringTableOffset, 8); // Symbol table offset, with zero symbols.
  coff.writeUInt16LE(0x0100, 18); // IMAGE_FILE_32BIT_MACHINE

  function writeSection(
    offset: number,
    name: string,
    size: number,
    data: number,
  ) {
    coff.write(name, offset, 8, "ascii");
    coff.writeUInt32LE(size, offset + 16);
    coff.writeUInt32LE(data, offset + 20);
    coff.writeUInt32LE(0xc0000040, offset + 36); // Read/write initialized data.
  }
  // A zeroed resource directory and a zero-length data section contain no resources.
  writeSection(
    fileHeaderSize,
    ".rsrc$01",
    resourceDirectorySize,
    resourceOffset,
  );
  writeSection(
    fileHeaderSize + sectionHeaderSize,
    ".rsrc$02",
    0,
    stringTableOffset,
  );
  coff.writeUInt32LE(stringTableSize, stringTableOffset);
  return coff;
}

async function compile(dir: string): Promise<string> {
  const cached = compilation.get(dir);
  if (cached) return cached;
  let retrySafe = false;
  const pending = (async () => {
    const descriptors: number[] = [];
    const errors: unknown[] = [];
    let scratch: string | undefined;
    let output = "";
    let launchAttempted = false;
    let confirmed = false;
    try {
      const system = (systemDirectory ??= windowsSystemDirectory());
      const systemRoot = dirname(system);
      const framework = join(
        systemRoot,
        "Microsoft.NET",
        process.arch === "ia32" ? "Framework" : "Framework64",
        "v4.0.30319",
      );
      scratch = mkdtempSync(join(dir, ".shim-compile-"));
      output = join(scratch, "wrapper.exe");
      const source = join(scratch, "wrapper.cs");
      writeFileSync(source, wrapperSource, { flag: "wx", mode: 0o600 });
      const resources = join(scratch, "empty.obj");
      writeFileSync(resources, emptyWin32Resources(), {
        flag: "wx",
        mode: 0o600,
      });
      const stdout = openSync(join(scratch, "stdout"), "wx", 0o600);
      descriptors.push(stdout);
      const stderr = openSync(join(scratch, "stderr"), "wx", 0o600);
      descriptors.push(stderr);
      launchAttempted = true;
      const result = await startManaged(
        {
          // Run csc.exe as the Job target so the launcher retains its exact process handle through exit.
          command: join(framework, "csc.exe"),
          args: [
            "/nologo",
            "/noconfig",
            "/nostdlib+",
            "/codepage:65001",
            // A COFF resource object lets csc skip launching cvtres.exe for default resources.
            `/win32res:${resources}`,
            "/target:exe",
            "/platform:anycpu",
            `/out:${output}`,
            `/reference:${join(framework, "mscorlib.dll")}`,
            `/reference:${join(framework, "System.dll")}`,
            `/reference:${join(framework, "System.Core.dll")}`,
            `/reference:${join(framework, "System.Web.Extensions.dll")}`,
            source,
          ],
          cwd: dir,
          env: {
            SYSTEMROOT: systemRoot,
            WINDIR: systemRoot,
            PATH: system,
            TEMP: scratch,
            TMP: scratch,
          },
          stdout: { file: stdout },
          stderr: { file: stderr },
          timeoutMs: 10000,
          cleanupTimeoutMs: 5000,
        },
        windowsAdapter,
      ).wait();
      confirmed =
        (result.exitCode !== null || result.signal !== null) &&
        !result.cleanupTimedOut &&
        !result.pipeTimeout &&
        result.errors.length === 0;
      if (
        !confirmed ||
        result.exitCode !== 0 ||
        result.signal !== null ||
        result.timedOut ||
        result.cancelled ||
        result.stopped ||
        result.outputLimit
      ) {
        if (confirmed) throw new Error("shim compiler failed");
        const unconfirmed = [
          ...(result.exitCode === null && result.signal === null
            ? ["exit not observed"]
            : []),
          ...(result.cleanupTimedOut ? ["cleanup timed out"] : []),
          ...(result.pipeTimeout ? ["capture pipe timed out"] : []),
          ...result.errors,
        ];
        throw new Error("shim compiler cleanup unconfirmed", {
          cause: new Error(unconfirmed.join("; ")),
        });
      }
    } catch (error) {
      errors.push(error);
    }
    let descriptorsClosed = true;
    while (descriptors.length) {
      const fd = descriptors.pop()!;
      try {
        closeSync(fd);
      } catch (error) {
        descriptorsClosed = false;
        errors.push(error);
      }
    }
    if (errors.length) {
      if (descriptorsClosed && (!launchAttempted || confirmed)) {
        try {
          if (scratch) rmSync(scratch, { recursive: true });
          retrySafe = true;
        } catch (error) {
          errors.push(error);
        }
      }
      throw errors.length === 1
        ? errors[0]
        : new AggregateError(
            errors,
            "shim compiler failed; resource cleanup failed",
          );
    }
    return output;
  })();
  compilation.set(dir, pending);
  try {
    return await pending;
  } catch (cause) {
    // An unresolved Job/handle lease keeps this failed promise cached: no second compiler may race it.
    if (retrySafe) compilation.delete(dir);
    throw cause;
  }
}
function wrapperCachePath(): string | undefined {
  try {
    const system = (systemDirectory ??= windowsSystemDirectory());
    const key = createHash("sha256")
      .update(wrapperSource)
      .update("\0")
      .update(process.arch)
      .update("\0")
      .update(system.toLowerCase())
      .digest("hex")
      .slice(0, 24);
    return join(tmpdir(), `agentics-shim-wrapper-${key}.exe`);
  } catch {
    return undefined;
  }
}

function readCachedWrapper(cachePath: string | undefined): Buffer | undefined {
  if (!cachePath) return undefined;
  try {
    const bytes = readFileSync(cachePath);
    if (bytes.length >= 1024 && bytes[0] === 0x4d && bytes[1] === 0x5a)
      return bytes;
  } catch {
    /* Cache miss or transient race. */
  }
  return undefined;
}

function writeCachedWrapper(
  cachePath: string | undefined,
  bytes: Buffer,
): void {
  if (!cachePath) return;
  const pending = `${cachePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(pending, bytes, { flag: "wx", mode: 0o600 });
    renameSync(pending, cachePath);
  } catch {
    try {
      rmSync(pending, { force: true });
    } catch {
      /* Best-effort cleanup of temp cache artifact. */
    }
  }
}

async function wrapperBytes(dir: string): Promise<Buffer> {
  if (cachedWrapperBytes) return cachedWrapperBytes;
  if (wrapperInFlight) return wrapperInFlight.promise;
  const cachePath = wrapperCachePath();
  const fromDisk = readCachedWrapper(cachePath);
  if (fromDisk) {
    cachedWrapperBytes = fromDisk;
    return fromDisk;
  }
  const entry = {
    promise: (async () => {
      const built = await compile(dir);
      const bytes = readFileSync(built);
      cachedWrapperBytes = bytes;
      writeCachedWrapper(cachePath, bytes);
      return bytes;
    })(),
  };
  wrapperInFlight = entry;
  try {
    return await entry.promise;
  } finally {
    if (wrapperInFlight === entry) wrapperInFlight = undefined;
  }
}

async function installPrepared(
  installed: InstalledShims,
  selected: readonly ShimLane[],
  entry: string,
): Promise<InstalledShims> {
  mkdirSync(installed.binDir, { recursive: true });
  mkdirSync(installed.env.AGENTICS_EVAL_SHIM_DIR!, { recursive: true });
  const binary =
    process.platform === "win32" && selected.length
      ? await wrapperBytes(dirname(installed.binDir))
      : undefined;
  for (const lane of selected) {
    if (binary) {
      writeFileSync(join(installed.binDir, lane + ".exe"), binary);
      writeFileSync(
        join(installed.binDir, lane + ".shim.json"),
        JSON.stringify({ node: process.execPath, entry }),
      );
    } else {
      const file = join(installed.binDir, lane);
      writeFileSync(
        file,
        `#!/bin/sh\nexec ${shellQuote(process.execPath)} --disable-warning=ExperimentalWarning ${shellQuote(entry)} ${shellQuote(lane)} "$@"\n`,
        { mode: 0o755 },
      );
      chmodSync(file, 0o755);
    }
  }
  return installed;
}

export async function installShims(
  dir: string,
  options: InstallOptions = {},
  overrides: InstallOverrides = {},
): Promise<InstalledShims> {
  const selected = options.lanes ?? lanes.filter((lane) => lane !== "agy");
  const prepared = prepare(
    dir,
    selected,
    options.env ?? process.env,
    overrides,
  );
  return installPrepared(prepared, selected, defaultEntry);
}
export async function installShim(
  request: InstallRequest,
  overrides: InstallOverrides = {},
): Promise<InstalledShims> {
  validateLane(request.lane);
  validateEntry(request.entry);
  return installPrepared(
    prepare(request.dir, [request.lane], request.env ?? process.env, overrides),
    [request.lane],
    request.entry,
  );
}
export function mergeShimEnv(
  base: ShimEnvironment,
  shimEnv: ShimEnvironment,
): Record<string, string | undefined> {
  const result = { ...base };
  for (const [key, value] of Object.entries(shimEnv)) {
    if (process.platform === "win32")
      for (const existing of Object.keys(result))
        if (existing.toUpperCase() === key.toUpperCase())
          delete result[existing];
    Object.defineProperty(result, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  return result;
}
