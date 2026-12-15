import {
  executeWindowsPowerShellQuery,
  executeWindowsPowerShellQueryAsync,
  parseWindowsPowerShellJson,
  prepareWindowsPowerShellQuery,
  resolveWindowsSystemRoot,
} from "../platform/windows-native-worker.ts";
import { loadWindowsKoffi } from "../platform/windows-koffi.ts";
import { powershellChildEnvironment } from "../process/powershell-environment.ts";
import { win32 } from "node:path";
import {
  windowsPathUnits,
  fromWindowsPathUnits,
  isWindowsPathUnits,
} from "../platform/fs-path.ts";

type Runner = (
  command: string,
  args: string[],
  options: Record<string, unknown>,
) => {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
};
interface DirectoryRecord {
  name: string;
  attributes: number;
  tag: number;
}
export class WindowsReadDirCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows directory enumeration unavailable: ${reason}`, options);
    this.name = "WindowsReadDirCapabilityError";
  }
}
export class WindowsReadDirError extends Error {
  readonly nativeCode: number;
  readonly operation: "openat" | "readdir" | "GetFileInformationByHandleEx";
  constructor(
    code: number,
    operation: WindowsReadDirError["operation"],
    message: string,
  ) {
    super(message);
    this.name = "WindowsReadDirError";
    this.nativeCode = code;
    this.operation = operation;
  }
}

// Enumeration records carry reparse tags without opening children. The owned
// handle pins directory identity, but does not make the namespace snapshot atomic.
const source = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Text;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
[StructLayout(LayoutKind.Sequential)]
public struct AgenticsDirectoryIdentity {
  public uint attributes, creationLow, creationHigh, accessLow, accessHigh,
    writeLow, writeHigh, volume, sizeHigh, sizeLow, links, indexHigh, indexLow;
}
public sealed class AgenticsDirectoryRecord { public ushort[] nameUnits; public uint attributes; public uint tag; }
public sealed class AgenticsDirectoryResult {
  public List<AgenticsDirectoryRecord> entries = new List<AgenticsDirectoryRecord>();
  public string volume="", id="", errorMessage="", operation="";
  public uint errorCode;
}
public static class AgenticsDirectory {
  public static string Units(ushort[] units) { var chars=new char[units.Length]; for(int i=0;i<units.Length;i++) chars[i]=(char)units[i]; return new string(chars); }
  static ushort[] NameUnits(string value) { var units=new ushort[value.Length]; for(int i=0;i<value.Length;i++) units[i]=(ushort)value[i]; return units; }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandle(SafeFileHandle file, out AgenticsDirectoryIdentity info);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int kind, IntPtr buffer, uint size);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool GetVolumeInformationByHandleW(SafeFileHandle file, IntPtr name, uint nameSize, out uint serial, out uint componentLength, out uint flags, IntPtr fsname, uint fsnameSize);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  static extern uint FormatMessageW(uint flags, IntPtr source, uint code, uint language, StringBuilder buffer, uint size, IntPtr args);
  static AgenticsDirectoryResult Failure(AgenticsDirectoryResult result, uint code, string operation) {
    var text=new StringBuilder(300);
    uint count=FormatMessageW(0x3200,IntPtr.Zero,code,0x0409,text,300,IntPtr.Zero);
    if(count==0) count=FormatMessageW(0x3200,IntPtr.Zero,code,0,text,300,IntPtr.Zero);
    result.entries.Clear(); result.errorCode=code; result.operation=operation;
    result.errorMessage=count==0 ? "winapi error #"+code : text.ToString().TrimEnd('\r','\n');
    return result;
  }
  public static AgenticsDirectoryResult Read(string name, int limit) {
    var result=new AgenticsDirectoryResult();
    using(var file=CreateFileW(name,0x00120089,7,IntPtr.Zero,3,0x02200000,IntPtr.Zero)) {
      if(file.IsInvalid) return Failure(result,(uint)Marshal.GetLastWin32Error(),"openat");
      AgenticsDirectoryIdentity identity;
      bool hasIdentity=GetFileInformationByHandle(file,out identity);
      if(hasIdentity) { result.volume=identity.volume.ToString(); result.id=(((ulong)identity.indexHigh<<32)|identity.indexLow).ToString(); }
      uint serial, componentLength, flags;
      int kind=15;
      if(GetVolumeInformationByHandleW(file,IntPtr.Zero,0,out serial,out componentLength,out flags,IntPtr.Zero,0) && (flags&0x10000)!=0 && (flags&0x1000000)!=0) kind=11;
      IntPtr buffer=Marshal.AllocHGlobal(65536);
      try {
        for(;;) {
          if(!GetFileInformationByHandleEx(file,kind,buffer,65536)) {
            uint code=(uint)Marshal.GetLastWin32Error();
            if(code==18 || (code==2 && (kind==11 || kind==15))) return result;
            AgenticsDirectoryIdentity current;
            if(GetFileInformationByHandle(file,out current) && (current.attributes&16)==0) return Failure(result,3,"readdir");
            return Failure(result,code,"GetFileInformationByHandleEx");
          }
          bool withId=kind==11 || kind==10;
          kind=withId ? 10 : 14;
          int offset=0;
          for(;;) {
            int nameOffset=withId ? 104 : 68;
            if(offset<0 || offset>65536-nameOffset) throw new InvalidOperationException("invalid directory record offset");
            uint next=(uint)Marshal.ReadInt32(buffer,offset);
            uint length=(uint)Marshal.ReadInt32(buffer,offset+60);
            if((length&1)!=0 || length>65536-offset-nameOffset || (next!=0 && (next<nameOffset+length || next>65536-offset))) throw new InvalidOperationException("invalid directory record length");
            string child=Marshal.PtrToStringUni(IntPtr.Add(buffer,offset+nameOffset),(int)length/2);
            if(child!="." && child!="..") {
              result.entries.Add(new AgenticsDirectoryRecord {nameUnits=NameUnits(child),attributes=(uint)Marshal.ReadInt32(buffer,offset+56),tag=(uint)Marshal.ReadInt32(buffer,offset+64)});
              if(limit>0 && result.entries.Count>=limit) return result;
            }
            if(next==0) break;
            offset+=(int)next;
          }
        }
      } finally { Marshal.FreeHGlobal(buffer); }
    }
  }
}
'@
$name = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$limit = 0
if ($env:AGENTICS_READDIR_LIMIT) { $limit = [int]$env:AGENTICS_READDIR_LIMIT }
ConvertTo-Json -InputObject ([AgenticsDirectory]::Read([AgenticsDirectory]::Units([uint16[]]$name), $limit)) -Depth 5 -Compress
`;

/** The environment variable that carries an entry limit to the native query. */
export const windowsReadDirLimitVariable = "AGENTICS_READDIR_LIMIT";

/**
 * The environment of the Windows PowerShell that lists a directory. The limit
 * variable is present only when a limit is given.
 */
export function windowsReadDirEnvironment(
  systemRoot: string,
  limit?: number,
  host?: (name: string) => string | undefined,
): Record<string, string> {
  return powershellChildEnvironment(
    {
      SystemRoot: systemRoot,
      WINDIR: systemRoot,
      PATH: win32.join(systemRoot, "System32"),
      ...(limit === undefined
        ? {}
        : { [windowsReadDirLimitVariable]: String(limit) }),
      ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
      ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
    },
    host,
  );
}

interface ReadDirQueryOptions {
  systemRoot?: string;
  run?: Runner;
  host?: (name: string) => string | undefined;
  unboundedResponse?: boolean;
  /**
   * Stops the native enumeration after this many entries, so a directory with
   * more is neither listed in full nor transported in full. A positive
   * integer; without it every entry is returned.
   */
  limit?: number;
}

function prepareReadDirQuery(name: string, options: ReadDirQueryOptions) {
  if (
    options.limit !== undefined &&
    (!Number.isSafeInteger(options.limit) ||
      options.limit < 1 ||
      options.limit > 0x7fffffff)
  )
    throw new RangeError(
      `directory limit must be a positive 32-bit integer, got ${String(options.limit)}`,
    );
  if (name.includes("\0"))
    throw new WindowsReadDirError(536870951, "openat", "invalid argument");
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsReadDirCapabilityError("absolute SystemRoot is required");
  return prepareWindowsPowerShellQuery({
    root,
    script: source,
    input: JSON.stringify(windowsPathUnits(name)),
    timeout: 10000,
    maxBuffer: options.unboundedResponse ? Infinity : 1024 * 1024,
    env: windowsReadDirEnvironment(root, options.limit, options.host),
  });
}

function parseReadDirResult(result: {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}): {
  entries: DirectoryRecord[];
  volume: bigint | null;
  id: bigint | null;
} {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const value: any = parseWindowsPowerShellJson(result, {
    onFailure: (cause) => {
      throw new WindowsReadDirCapabilityError(
        "PowerShell native query failed",
        { cause },
      );
    },
    onInvalidJson: (cause) => {
      throw new WindowsReadDirCapabilityError("invalid response", { cause });
    },
  });
  const uint = (v: unknown) =>
    typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
  const decimal = (v: unknown) =>
    typeof v === "string" &&
    /^(0|[1-9][0-9]*)$/.test(v) &&
    BigInt(v) <= 0xffffffffffffffffn;
  if (
    !value ||
    !Array.isArray(value.entries) ||
    !uint(value.errorCode) ||
    typeof value.errorMessage !== "string" ||
    (value.errorCode === 0
      ? value.operation !== "" || value.errorMessage !== ""
      : !["openat", "readdir", "GetFileInformationByHandleEx"].includes(
          value.operation,
        ) || value.errorMessage === "") ||
    !(
      (value.volume === "" && value.id === "") ||
      (decimal(value.volume) &&
        BigInt(value.volume) <= 0xffffffffn &&
        decimal(value.id))
    ) ||
    value.entries.some(
      (entry: { nameUnits?: unknown; attributes?: unknown; tag?: unknown }) =>
        !entry ||
        !isWindowsPathUnits(entry.nameUnits) ||
        entry.nameUnits.length === 0 ||
        (entry.nameUnits.length <= 2 &&
          entry.nameUnits.every((unit) => unit === 46)) ||
        entry.nameUnits.some(
          (unit) => unit === 0 || unit === 47 || unit === 92,
        ) ||
        !uint(entry.attributes) ||
        !uint(entry.tag),
    )
  )
    throw new WindowsReadDirCapabilityError("invalid response");
  if (value.errorCode !== 0)
    throw new WindowsReadDirError(
      value.errorCode,
      value.operation,
      value.errorMessage,
    );
  return {
    entries: value.entries.map(
      (entry: { nameUnits: number[]; attributes: number; tag: number }) => ({
        name: fromWindowsPathUnits(entry.nameUnits),
        attributes: entry.attributes,
        tag: entry.tag,
      }),
    ),
    volume: value.volume === "" ? null : BigInt(value.volume),
    id: value.id === "" ? null : BigInt(value.id),
  };
}

function queryReadDirKoffi(
  name: string,
  options: ReadDirQueryOptions,
): {
  entries: DirectoryRecord[];
  volume: bigint | null;
  id: bigint | null;
} {
  if (
    options.limit !== undefined &&
    (!Number.isSafeInteger(options.limit) ||
      options.limit < 1 ||
      options.limit > 0x7fffffff)
  )
    throw new RangeError(
      `directory limit must be a positive 32-bit integer, got ${String(options.limit)}`,
    );
  if (name.includes("\0"))
    throw new WindowsReadDirError(536870951, "openat", "invalid argument");
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsReadDirCapabilityError("absolute SystemRoot is required");
  let native;
  try {
    native = loadWindowsKoffi(root);
  } catch (cause) {
    throw new WindowsReadDirCapabilityError("cannot start native query", {
      cause,
    });
  }
  let raw;
  try {
    raw = native.readDir(name, options.limit ?? 0);
  } catch (cause) {
    throw new WindowsReadDirCapabilityError("invalid response", { cause });
  }
  if (raw.errorCode !== 0)
    throw new WindowsReadDirError(
      raw.errorCode,
      raw.operation || "GetFileInformationByHandleEx",
      raw.errorMessage,
    );
  return {
    entries: raw.entries.map((entry) => ({
      name: fromWindowsPathUnits(entry.nameUnits),
      attributes: entry.attributes,
      tag: entry.tag,
    })),
    volume: raw.volume,
    id: raw.id,
  };
}

/** Internal checked-root adapter; callers keep physical names out of their API. */
export function queryWindowsReadDir(
  name: string,
  options: ReadDirQueryOptions = {},
): {
  entries: DirectoryRecord[];
  volume: bigint | null;
  id: bigint | null;
} {
  if (!options.run && process.platform === "win32")
    return queryReadDirKoffi(name, options);
  const prepared = prepareReadDirQuery(name, options);
  const result = executeWindowsPowerShellQuery(prepared, {
    run: options.run,
    onStartError: (cause) => {
      throw new WindowsReadDirCapabilityError("cannot start native query", {
        cause,
      });
    },
  });
  return parseReadDirResult(result);
}

/** Non-blocking counterpart to `queryWindowsReadDir` for concurrent async callers. */
export async function queryWindowsReadDirAsync(
  name: string,
  options: ReadDirQueryOptions = {},
): Promise<{
  entries: DirectoryRecord[];
  volume: bigint | null;
  id: bigint | null;
}> {
  if (!options.run && process.platform === "win32")
    return queryReadDirKoffi(name, options);
  const prepared = prepareReadDirQuery(name, options);
  const result = await executeWindowsPowerShellQueryAsync(prepared, {
    run: options.run,
    onStartError: (cause) => {
      throw new WindowsReadDirCapabilityError("cannot start native query", {
        cause,
      });
    },
  });
  return parseReadDirResult(result);
}
