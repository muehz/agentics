import {
  executeWindowsPowerShellQuery,
  executeWindowsPowerShellQueryAsync,
  parseWindowsPowerShellJson,
  prepareWindowsPowerShellQuery,
  resolveWindowsSystemRoot,
} from "../platform/windows-native-worker.ts";
import { loadWindowsKoffi } from "../platform/windows-koffi.ts";
import { win32 } from "node:path";
import { windowsPathUnits } from "../platform/fs-path.ts";
import { powershellChildEnvironment } from "../process/powershell-environment.ts";

export interface WindowsFileInfo {
  attributes: number;
  tag: number;
}
type Runner = (
  command: string,
  args: string[],
  options: Record<string, unknown>,
) => { status: number | null; stdout: string; stderr: string; error?: Error };
export class WindowsFileInfoCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows file metadata unavailable: ${reason}`, options);
    this.name = "WindowsFileInfoCapabilityError";
  }
}
export class WindowsFileInfoError extends Error {
  readonly nativeCode: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "WindowsFileInfoError";
    this.nativeCode = code;
  }
}
// A no-follow native handle distinguishes junctions from symbolic links. Paths
// are JSON data; fixed PowerShell and C# source never interpolates caller input.
const source = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Text;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public struct AgenticsFileTag { public uint attributes; public uint tag; }
public sealed class AgenticsFileResult { public uint attributes; public uint tag; public uint errorCode; public string errorMessage; }
public static class AgenticsFileInfo {
  public static string Units(ushort[] units) { var chars=new char[units.Length]; for(int i=0;i<units.Length;i++) chars[i]=(char)units[i]; return new string(chars); }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int kind, out AgenticsFileTag info, uint size);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  static extern uint FormatMessageW(uint flags, IntPtr source, uint code, uint language, StringBuilder buffer, uint size, IntPtr args);
  static AgenticsFileResult Failure(uint code) {
    var text=new StringBuilder(300);
    uint count=FormatMessageW(0x3200,IntPtr.Zero,code,0x0409,text,300,IntPtr.Zero);
    if(count==0) count=FormatMessageW(0x3200,IntPtr.Zero,code,0,text,300,IntPtr.Zero);
    return new AgenticsFileResult {errorCode=code,errorMessage=count==0 ? "winapi error #"+code : text.ToString().TrimEnd('\r','\n')};
  }
  public static AgenticsFileResult Read(string name) {
    if (name.IndexOf('\0') >= 0) return new AgenticsFileResult {errorCode=536870951,errorMessage="invalid argument"};
    using (var file = CreateFileW(name, 0x00120089, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero)) {
      if (file.IsInvalid) return Failure((uint)Marshal.GetLastWin32Error());
      AgenticsFileTag info;
      if (!GetFileInformationByHandleEx(file, 9, out info, 8)) return Failure((uint)Marshal.GetLastWin32Error());
      return new AgenticsFileResult {attributes=info.attributes,tag=info.tag,errorMessage=""};
    }
  }
}
'@
$names = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$results = @($names | ForEach-Object { [AgenticsFileInfo]::Read([AgenticsFileInfo]::Units([uint16[]]$_.nameUnits)) })
ConvertTo-Json -InputObject $results -Compress
`;

/** The environment of the Windows PowerShell that reads file metadata. */
export function windowsFileInfoEnvironment(
  systemRoot: string,
  host?: (name: string) => string | undefined,
): Record<string, string> {
  return powershellChildEnvironment(
    {
      SystemRoot: systemRoot,
      WINDIR: systemRoot,
      PATH: win32.join(systemRoot, "System32"),
      ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
      ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
    },
    host,
  );
}

function prepareFileInfoQuery(
  names: readonly string[],
  options: {
    systemRoot?: string;
    host?: (name: string) => string | undefined;
  },
) {
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsFileInfoCapabilityError("absolute SystemRoot is required");
  return prepareWindowsPowerShellQuery({
    root,
    script: source,
    input: JSON.stringify(
      names.map((name) => ({ nameUnits: windowsPathUnits(name) })),
    ),
    timeout: 10000,
    maxBuffer: 1024 * 1024,
    env: windowsFileInfoEnvironment(root, options.host),
  });
}

function parseFileInfoResult(
  names: readonly string[],
  result: {
    status: number | null;
    stdout: string;
    stderr: string;
    error?: Error;
  },
): WindowsFileInfo[] {
  const values = parseWindowsPowerShellJson(result, {
    onFailure: (cause) => {
      throw new WindowsFileInfoCapabilityError(
        "PowerShell native query failed",
        { cause },
      );
    },
    onInvalidJson: (cause) => {
      throw new WindowsFileInfoCapabilityError("invalid response", { cause });
    },
  });
  if (
    !Array.isArray(values) ||
    values.length !== names.length ||
    values.some(
      (value) =>
        !value ||
        ![value.attributes, value.tag, value.errorCode].every(
          (n) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff,
        ) ||
        typeof value.errorMessage !== "string" ||
        (value.errorCode === 0
          ? value.errorMessage !== ""
          : value.errorMessage === ""),
    )
  )
    throw new WindowsFileInfoCapabilityError("invalid response");
  return values.map((value) => {
    if (value.errorCode !== 0)
      throw new WindowsFileInfoError(value.errorCode, value.errorMessage);
    return { attributes: value.attributes as number, tag: value.tag as number };
  });
}

function queryFileInfoKoffi(
  names: readonly string[],
  options: { systemRoot?: string },
): WindowsFileInfo[] {
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsFileInfoCapabilityError("absolute SystemRoot is required");
  let native;
  try {
    native = loadWindowsKoffi(root);
  } catch (cause) {
    throw new WindowsFileInfoCapabilityError("cannot start native query", {
      cause,
    });
  }
  return names.map((name) => {
    const info = native.readFileInfo(name);
    if (!info.ok)
      throw new WindowsFileInfoError(info.errorCode, info.errorMessage);
    return { attributes: info.attributes, tag: info.tag };
  });
}

export function queryWindowsFileInfo(
  names: readonly string[],
  options: {
    systemRoot?: string;
    run?: Runner;
    host?: (name: string) => string | undefined;
  } = {},
): WindowsFileInfo[] {
  if (names.length === 0) return [];
  if (!options.run && process.platform === "win32")
    return queryFileInfoKoffi(names, options);
  const prepared = prepareFileInfoQuery(names, options);
  const result = executeWindowsPowerShellQuery(prepared, {
    run: options.run,
    onStartError: (cause) => {
      throw new WindowsFileInfoCapabilityError("cannot start native query", {
        cause,
      });
    },
  });
  return parseFileInfoResult(names, result);
}

/** Non-blocking counterpart to `queryWindowsFileInfo` for concurrent async callers. */
export async function queryWindowsFileInfoAsync(
  names: readonly string[],
  options: {
    systemRoot?: string;
    run?: Runner;
    host?: (name: string) => string | undefined;
  } = {},
): Promise<WindowsFileInfo[]> {
  if (names.length === 0) return [];
  if (!options.run && process.platform === "win32")
    return queryFileInfoKoffi(names, options);
  const prepared = prepareFileInfoQuery(names, options);
  const result = await executeWindowsPowerShellQueryAsync(prepared, {
    run: options.run,
    onStartError: (cause) => {
      throw new WindowsFileInfoCapabilityError("cannot start native query", {
        cause,
      });
    },
  });
  return parseFileInfoResult(names, result);
}
