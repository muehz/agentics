import {
  executeWindowsPowerShellQuery,
  parseWindowsPowerShellJson,
  prepareWindowsPowerShellQuery,
  resolveWindowsSystemRoot,
} from "./windows-native-worker.ts";
import { loadWindowsKoffi } from "./windows-koffi.ts";
import { win32 } from "node:path";
import { FilesystemError } from "./fs-error.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { windowsIsAbs } from "./windows-path.ts";

export interface WindowsLstatInfo {
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}
interface NativeResult {
  directory: boolean;
  symlink: boolean;
  operation: string;
  errorCode: number;
  invalidArgument: boolean;
  errorMessage: string;
}
export interface WindowsNativeOptions {
  systemRoot?: string;
  cwd?: string;
  run?: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => { status: number | null; stdout: string; stderr: string; error?: Error };
}

export { windowsPathUnits } from "./fs-path.ts";
export { windowsVolumeLength } from "./windows-path.ts";
import { windowsPathUnits } from "./fs-path.ts";

// Use the same long-path policy for metadata and creation regardless of the host manifest.
// The older-host branch deliberately preserves GetFullPathName failure fallback.
export const windowsNativePathSource = String.raw`
[StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
public struct AgenticsVersion {
  public uint size, major, minor, build, platform;
  [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string servicePack;
}
public static class AgenticsWindowsPath {
  [DllImport("ntdll.dll", ExactSpelling=true)] static extern int RtlGetVersion(ref AgenticsVersion version);
  [DllImport("ntdll.dll", ExactSpelling=true)] static extern IntPtr RtlGetCurrentPeb();
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)] static extern uint GetCurrentDirectoryW(uint size, StringBuilder buffer);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)] static extern uint GetFullPathNameW(string name, uint size, StringBuilder buffer, IntPtr part);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)] static extern bool SetCurrentDirectoryW(string name);
  public static string Units(ushort[] units) { var chars = new char[units.Length]; for (int i=0;i<units.Length;i++) chars[i]=(char)units[i]; return new string(chars); }
  public static bool BindDirectory(string name) {
    if (name.IndexOf('\0') >= 0) return false;
    return SetCurrentDirectoryW(name);
  }
  public static bool Initialize() {
    var version = new AgenticsVersion(); version.size=(uint)Marshal.SizeOf(version);
    if (RtlGetVersion(ref version) != 0) throw new Exception("cannot query Windows version");
    if (version.major < 10 || (version.major == 10 && version.minor == 0 && version.build < 15063)) return false;
    IntPtr peb = RtlGetCurrentPeb();
    if (peb == IntPtr.Zero) throw new Exception("cannot enable long paths");
    Marshal.WriteByte(peb, 3, (byte)(Marshal.ReadByte(peb, 3) | 0x80));
    return true;
  }
  static bool Sep(char c) { return c == '\\' || c == '/'; }
  public static int CurrentDirectoryBytes() {
    uint size = 300;
    while (true) {
      var buffer = new StringBuilder(checked((int)size));
      uint count = GetCurrentDirectoryW(size, buffer);
      if (count == 0) return 0;
      if (count > size) { size = count; continue; }
      string cwd = buffer.ToString();
      int bytes = 0;
      for (int i=0;i<cwd.Length;i++) {
        char c = cwd[i];
        if (Char.IsHighSurrogate(c) && i+1 < cwd.Length && Char.IsLowSurrogate(cwd[i+1])) { bytes += 4; i++; }
        else bytes += c < 128 ? 1 : c < 2048 ? 2 : 3;
      }
      return bytes;
    }
  }
  public static string Prepare(string name, int bytes, int cwdBytes, bool absolute, bool modern) {
    if (modern) return name;
    if (name.Length >= 4 && (name.StartsWith(@"\??\", StringComparison.Ordinal) || (Sep(name[0]) && Sep(name[1]) && name[2]=='?' && Sep(name[3])))) return name;
    int length = bytes + (absolute ? 0 : cwdBytes + 1);
    if (length < 248 || name.IndexOf('\0') >= 0) return name;
    bool device = name.Length >= 4 && Sep(name[0]) && Sep(name[1]) && name[2]=='.' && Sep(name[3]);
    bool unc = !device && name.Length >= 2 && Sep(name[0]) && Sep(name[1]);
    string prefix = unc ? @"\\?\UNC\" : device ? "" : @"\\?\";
    uint size = checked((uint)length + 1);
    while (true) {
      var buffer = new StringBuilder(checked((int)size));
      uint count = GetFullPathNameW(name, size, buffer, IntPtr.Zero);
      if (count == 0) return name;
      if (count <= size) { string full = buffer.ToString(); return prefix + (unc ? full.Substring(2) : full); }
      size = count;
    }
  }
}
`;
export class WindowsLstatCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows Lstat unavailable: ${reason}`, options);
    this.name = "WindowsLstatCapabilityError";
  }
}
export class WindowsLstatError extends FilesystemError {
  readonly nativeCode: number;
  readonly invalidArgument: boolean;
  constructor(path: string, result: NativeResult) {
    const cause = Object.assign(new Error(result.errorMessage), {
      nativeCode: result.errorCode,
      errno: result.errorCode,
      invalidArgument: result.invalidArgument,
      operation: result.operation,
      path,
    });
    super(
      result.operation,
      path,
      [2, 3, 53].includes(result.errorCode)
        ? "not-exist"
        : result.errorCode === 5
          ? "permission"
          : "other",
      result.errorMessage,
      { cause },
    );
    this.name = "WindowsLstatError";
    this.nativeCode = result.errorCode;
    this.invalidArgument = result.invalidArgument;
  }
}

// Query ordering, share mode zero, and operation names are part of the
// filesystem diagnostics. Use a fresh handle for each lookup.
const statTypes = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
${windowsNativePathSource}
[StructLayout(LayoutKind.Sequential)]
public struct AgenticsAttributeData {
  public uint attributes, creationLow, creationHigh, accessLow, accessHigh, writeLow, writeHigh, sizeHigh, sizeLow;
}
[StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
public struct AgenticsFindData {
  public uint attributes, creationLow, creationHigh, accessLow, accessHigh, writeLow, writeHigh, sizeHigh, sizeLow, reserved0, reserved1;
  [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string name;
  [MarshalAs(UnmanagedType.ByValTStr, SizeConst=14)] public string alternate;
}
[StructLayout(LayoutKind.Sequential)]
public struct AgenticsHandleData {
  public uint attributes, creationLow, creationHigh, accessLow, accessHigh, writeLow, writeHigh, volume, sizeHigh, sizeLow, links, indexHigh, indexLow;
}
[StructLayout(LayoutKind.Sequential)]
public struct AgenticsTagData { public uint attributes, tag; }
public sealed class AgenticsLstatResult {
  public bool directory, symlink;
  public string operation = "";
  public uint errorCode;
  public bool invalidArgument;
  public string errorMessage = "";
}
public static class AgenticsLstat {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern bool GetFileAttributesExW(string name, int level, out AgenticsAttributeData data);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern IntPtr FindFirstFileW(string name, out AgenticsFindData data);
  [DllImport("kernel32.dll", ExactSpelling=true, SetLastError=true)]
  static extern bool FindClose(IntPtr handle);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", ExactSpelling=true, SetLastError=true)]
  static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", ExactSpelling=true, SetLastError=true)]
  static extern uint GetFileType(IntPtr handle);
  [DllImport("kernel32.dll", ExactSpelling=true, SetLastError=true)]
  static extern bool GetFileInformationByHandle(IntPtr handle, out AgenticsHandleData data);
  [DllImport("kernel32.dll", ExactSpelling=true, SetLastError=true)]
  static extern bool GetFileInformationByHandleEx(IntPtr handle, int kind, out AgenticsTagData data, uint size);
  [DllImport("kernel32.dll", ExactSpelling=true)]
  static extern void SetLastError(uint code);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  static extern uint FormatMessageW(uint flags, IntPtr source, uint code, uint language, StringBuilder buffer, uint size, IntPtr args);
  static AgenticsLstatResult Failure(string operation, uint code) {
    if (code == 0) return new AgenticsLstatResult { operation=operation, errorCode=536870951, invalidArgument=true, errorMessage="invalid argument" };
    var text = new StringBuilder(300);
    uint count = FormatMessageW(0x3200, IntPtr.Zero, code, 0x0409, text, 300, IntPtr.Zero);
    if (count == 0) count = FormatMessageW(0x3200, IntPtr.Zero, code, 0, text, 300, IntPtr.Zero);
    return new AgenticsLstatResult { operation=operation, errorCode=code, errorMessage=count == 0 ? "winapi error #"+code : text.ToString().TrimEnd('\r','\n') };
  }
  static AgenticsLstatResult Predicates(uint attributes, uint tag) {
    bool reparse = (attributes & 0x400) != 0;
    bool surrogate = reparse && (tag & 0x20000000) != 0;
    return new AgenticsLstatResult { directory=!surrogate && (attributes & 0x10) != 0, symlink=reparse && tag == 0xA000000C };
  }
  static AgenticsLstatResult HandleInfo(IntPtr handle, out bool surrogate) {
    surrogate = false;
    SetLastError(0);
    uint kind = GetFileType(handle);
    if (kind == 0) return Failure("GetFileType", (uint)Marshal.GetLastWin32Error());
    if (kind == 2 || kind == 3) return new AgenticsLstatResult();
    AgenticsHandleData data;
    if (!GetFileInformationByHandle(handle, out data)) return Failure("GetFileInformationByHandle", (uint)Marshal.GetLastWin32Error());
    uint tag = 0;
    if ((data.attributes & 0x400) != 0) {
      AgenticsTagData tags;
      if (!GetFileInformationByHandleEx(handle, 9, out tags, 8)) return Failure("GetFileInformationByHandleEx", (uint)Marshal.GetLastWin32Error());
      tag = tags.tag;
    }
    surrogate = (data.attributes & 0x400) != 0 && (tag & 0x20000000) != 0;
    return Predicates(data.attributes, tag);
  }
  public static AgenticsLstatResult Read(string name, string operation, bool follow) {
    if (name.Length == 0) return Failure(operation, 3);
    if (name.IndexOf('\0') >= 0) return Failure(operation, 0);
    AgenticsAttributeData attributes;
    bool ok = GetFileAttributesExW(name, 0, out attributes);
    uint code = ok ? 0 : (uint)Marshal.GetLastWin32Error();
    if (code == 2 || code == 3 || code == 53) return Failure("GetFileAttributesEx", code);
    if (ok && (attributes.attributes & 0x400) == 0) return Predicates(attributes.attributes, 0);
    if (code == 32) {
      AgenticsFindData found;
      IntPtr search = FindFirstFileW(name, out found);
      if (search == new IntPtr(-1)) return Failure("FindFirstFile", (uint)Marshal.GetLastWin32Error());
      try { if ((found.attributes & 0x400) == 0) return Predicates(found.attributes, 0); }
      finally { FindClose(search); }
    }
    IntPtr handle = CreateFileW(name, 0, 0, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
    if (handle == new IntPtr(-1) && Marshal.GetLastWin32Error() == 87) handle = CreateFileW(name, 0x80000000, 0, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
    if (handle == new IntPtr(-1)) return Failure("CreateFile", (uint)Marshal.GetLastWin32Error());
    AgenticsLstatResult result;
    bool surrogate;
    try { result = HandleInfo(handle, out surrogate); }
    finally { CloseHandle(handle); }
    if (result.operation == "" && surrogate && follow) {
      handle = CreateFileW(name, 0, 0, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
      if (handle == new IntPtr(-1)) return Failure("CreateFile", (uint)Marshal.GetLastWin32Error());
      try { return HandleInfo(handle, out surrogate); }
      finally { CloseHandle(handle); }
    }
    return result;
  }
}
'@
$request = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$modern = [AgenticsWindowsPath]::Initialize()
if ($null -ne $request.cwdUnits) {
  if (-not [AgenticsWindowsPath]::BindDirectory([AgenticsWindowsPath]::Units([uint16[]]$request.cwdUnits))) { throw 'cannot bind native lookup cwd' }
}
$cwdBytes = if ($modern) { 0 } else { [AgenticsWindowsPath]::CurrentDirectoryBytes() }
`;
const source =
  statTypes +
  String.raw`$name = [AgenticsWindowsPath]::Units([uint16[]]$request.nameUnits)
$name = [AgenticsWindowsPath]::Prepare($name, [int]$request.bytes, $cwdBytes, [bool]$request.absolute, $modern)
ConvertTo-Json -InputObject ([AgenticsLstat]::Read($name, [string]$request.operation, [bool]$request.follow)) -Compress
`;
// The break mirrors the lookup consumer: a non-directory success ends its
// search, so later candidates are never stat'ed in that launch.
const sequenceSource =
  statTypes +
  String.raw`$results = New-Object System.Collections.Generic.List[object]
foreach ($candidate in @($request.candidates)) {
  $name = [AgenticsWindowsPath]::Units([uint16[]]$candidate.nameUnits)
  $name = [AgenticsWindowsPath]::Prepare($name, [int]$candidate.bytes, $cwdBytes, [bool]$candidate.absolute, $modern)
  $result = [AgenticsLstat]::Read($name, [string]$request.operation, [bool]$request.follow)
  $results.Add($result)
  if ($result.operation -eq '' -and -not $result.directory) { break }
}
ConvertTo-Json -InputObject @($results.ToArray()) -Compress
`;

/** Observe directory and link flags. A trailing separator requires a directory. */
export function windowsLstat(
  name: string,
  options: WindowsNativeOptions = {},
): WindowsLstatInfo {
  return windowsMetadata(name, "Lstat", /[\\/]$/.test(name), options);
}

/** Observe directory and link flags after following links. */
export function windowsStat(
  name: string,
  options: WindowsNativeOptions = {},
): WindowsLstatInfo {
  return windowsMetadata(name, "Stat", true, options);
}

function windowsKoffiForOptions(options: WindowsNativeOptions) {
  const root =
    options.systemRoot ?? process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!root || !win32.isAbsolute(root) || !win32.parse(root).root.includes(":"))
    throw new WindowsLstatCapabilityError("absolute SystemRoot is required");
  try {
    return loadWindowsKoffi(root);
  } catch (cause) {
    throw new WindowsLstatCapabilityError("cannot start native query", {
      cause,
    });
  }
}

function windowsMetadata(
  name: string,
  operation: "Stat" | "Lstat",
  follow: boolean,
  options: WindowsNativeOptions,
): WindowsLstatInfo {
  if (
    !options.run &&
    options.cwd === undefined &&
    process.platform === "win32"
  ) {
    let value: NativeResult;
    try {
      value = windowsKoffiForOptions(options).lstat(name, operation, follow);
    } catch (cause) {
      if (cause instanceof WindowsLstatCapabilityError) throw cause;
      throw new WindowsLstatCapabilityError("native query failed", { cause });
    }
    if (value.operation !== "") throw new WindowsLstatError(name, value);
    return metadataInfo(value);
  }
  const value = queryWindowsNative(
    name,
    source,
    { operation, follow },
    options,
  );
  if (!validResult(value))
    throw new WindowsLstatCapabilityError("invalid response");
  if (value.operation !== "") throw new WindowsLstatError(name, value);
  return metadataInfo(value);
}

function metadataInfo(value: NativeResult): WindowsLstatInfo {
  return {
    isDirectory: () => value.directory,
    isSymbolicLink: () => value.symlink,
  };
}

/** Most candidates one native Stat sequence launch may cover. */
export const windowsStatBatchLimit = 64;

/** One candidate's Stat answer: its predicates, or its native operation error. */
export type WindowsStatOutcome = WindowsLstatInfo | WindowsLstatError;

function stopsSearch(result: NativeResult): boolean {
  return result.operation === "" && !result.directory;
}

/**
 * Stat 1 to {@link windowsStatBatchLimit} names in order in one helper launch,
 * stopping after the first non-directory success as a lookup consumer would.
 * The child timeout is 10000 ms plus 100 ms per candidate after the first, and
 * the output bound is 1 MiB per candidate, so a full batch keeps the
 * single-query budget for its first candidate. Any transport, exit or response
 * failure throws the same capability errors a single {@link windowsStat} does.
 */
export function windowsStatSequence(
  names: readonly string[],
  options: WindowsNativeOptions = {},
): WindowsStatOutcome[] {
  if (names.length < 1 || names.length > windowsStatBatchLimit)
    throw new RangeError(
      `Windows Stat sequence needs 1 to ${windowsStatBatchLimit} names, got ${names.length}`,
    );
  if (
    !options.run &&
    options.cwd === undefined &&
    process.platform === "win32"
  ) {
    const native = windowsKoffiForOptions(options);
    const outcomes: WindowsStatOutcome[] = [];
    for (const name of names) {
      const result = native.lstat(name, "Stat", true);
      outcomes.push(
        result.operation === ""
          ? metadataInfo(result)
          : new WindowsLstatError(name, result),
      );
      if (stopsSearch(result)) break;
    }
    return outcomes;
  }
  const value = runWindowsNative(
    sequenceSource,
    () => ({
      ...(options.cwd === undefined
        ? {}
        : { cwdUnits: windowsPathUnits(options.cwd) }),
      operation: "Stat",
      follow: true,
      candidates: names.map((name) => windowsNativePathRequest(name)),
    }),
    options,
    {
      timeout: 10000 + 100 * (names.length - 1),
      maxBuffer: 1024 * 1024 * names.length,
    },
  );
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > names.length ||
    !value.every(validResult)
  )
    throw new WindowsLstatCapabilityError("invalid response");
  const last = value.length - 1;
  if (
    value.slice(0, last).some(stopsSearch) ||
    (value.length < names.length && !stopsSearch(value[last]!))
  )
    throw new WindowsLstatCapabilityError("invalid response");
  return value.map((result, index) =>
    result.operation === ""
      ? metadataInfo(result)
      : new WindowsLstatError(names[index]!, result),
  );
}

/**
 * Ordered Stat answers for one lookup's planned candidates, fetched lazily in
 * bounded sequences. It lives only as long as its owner; nothing is cached
 * between lookups.
 */
export class WindowsStatPlan {
  readonly #names: readonly string[];
  readonly #options: WindowsNativeOptions;
  #cursor = 0;
  #start = 0;
  #outcomes: WindowsStatOutcome[] = [];

  constructor(names: readonly string[], options: WindowsNativeOptions = {}) {
    this.#names = [...names];
    this.#options = options;
  }

  /**
   * Answer path from its first planned occurrence at or after the cursor, or
   * return undefined so the caller makes its own single query (a path that is
   * not planned at all). A path beyond the fetched answers starts a new sequence
   * at that path, so candidates the consumer skipped after a success are never
   * stat'ed. Callers must ask in planned order and may skip ahead only after a
   * success, which always ends a sequence: a later planned path inside an
   * already fetched sequence is answered from that sequence, which is correct
   * only because lookup never skips within one.
   */
  next(path: string): WindowsStatOutcome | undefined {
    const index = this.#names.indexOf(path, this.#cursor);
    if (index < 0) return undefined;
    if (index >= this.#start + this.#outcomes.length) {
      this.#outcomes = windowsStatSequence(
        this.#names.slice(index, index + windowsStatBatchLimit),
        this.#options,
      );
      this.#start = index;
    }
    this.#cursor = index + 1;
    return this.#outcomes[index - this.#start];
  }
}

/** Run one fixed native filesystem query with lossless path data and bounded transport. */
export function queryWindowsNative(
  name: string,
  script: string,
  fields: Record<string, unknown>,
  options: WindowsNativeOptions = {},
): unknown {
  return runWindowsNative(
    script,
    () => ({
      ...windowsNativePathRequest(name),
      ...(options.cwd === undefined
        ? {}
        : { cwdUnits: windowsPathUnits(options.cwd) }),
      ...fields,
    }),
    options,
    { timeout: 10000, maxBuffer: 1024 * 1024 },
  );
}

function runWindowsNative(
  script: string,
  request: () => Record<string, unknown>,
  options: WindowsNativeOptions,
  budget: { timeout: number; maxBuffer: number },
): unknown {
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsLstatCapabilityError("absolute SystemRoot is required");
  const prepared = prepareWindowsPowerShellQuery({
    root,
    script,
    input: JSON.stringify(request()),
    timeout: budget.timeout,
    maxBuffer: budget.maxBuffer,
  });
  const result = executeWindowsPowerShellQuery(prepared, {
    run: options.run,
    onStartError: (cause) => {
      throw new WindowsLstatCapabilityError("cannot start native query", {
        cause,
      });
    },
  });
  return parseWindowsPowerShellJson(result, {
    onFailure: (cause) => {
      throw new WindowsLstatCapabilityError("PowerShell native query failed", {
        cause,
      });
    },
    onInvalidJson: (cause) => {
      throw new WindowsLstatCapabilityError("invalid response", { cause });
    },
  });
}

/** Carry path bytes to a child that inherits the caller's native working directory. */
export function windowsNativePathRequest(name: string) {
  const bytes = encodeByteString(name);
  return {
    name,
    nameUnits: windowsPathUnits(name),
    bytes: bytes.length,
    // The native policy measures encoded path bytes.
    absolute: windowsIsAbs(decodeByteString(bytes)),
  };
}

function validResult(value: unknown): value is NativeResult {
  if (value === null || typeof value !== "object") return false;
  const result = value as Partial<NativeResult>;
  if (
    typeof result.directory !== "boolean" ||
    typeof result.symlink !== "boolean" ||
    typeof result.operation !== "string" ||
    typeof result.invalidArgument !== "boolean" ||
    typeof result.errorMessage !== "string" ||
    !Number.isInteger(result.errorCode) ||
    result.errorCode! < 0 ||
    result.errorCode! > 0xffffffff
  )
    return false;
  if (result.operation === "")
    return (
      result.errorCode === 0 &&
      !result.invalidArgument &&
      result.errorMessage === "" &&
      !(result.directory && result.symlink)
    );
  return (
    [
      "Lstat",
      "Stat",
      "GetFileAttributesEx",
      "FindFirstFile",
      "CreateFile",
      "GetFileType",
      "GetFileInformationByHandle",
      "GetFileInformationByHandleEx",
    ].includes(result.operation) &&
    !result.directory &&
    !result.symlink &&
    result.errorMessage !== "" &&
    (result.invalidArgument
      ? (result.errorCode === 0 || result.errorCode === 536870951) &&
        result.errorMessage === "invalid argument"
      : result.errorCode !== 0)
  );
}
