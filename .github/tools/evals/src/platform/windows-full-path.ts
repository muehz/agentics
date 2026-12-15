import {
  executeWindowsPowerShellQuery,
  parseWindowsPowerShellJson,
  prepareWindowsPowerShellQuery,
  resolveWindowsSystemRoot,
} from "./windows-native-worker.ts";
import { loadWindowsKoffi } from "./windows-koffi.ts";
import { win32 } from "node:path";
import {
  windowsPathUnits,
  fromWindowsPathUnits,
  isWindowsPathUnits,
} from "./fs-path.ts";
import { windowsCleanNative, windowsDir } from "./windows-path.ts";

export interface WindowsFullPathResult {
  path: string;
  errorCode: number;
  errorMessage: string;
}
interface QueryResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}
interface QueryOptions {
  cwd?: string;
  systemRoot?: string;
  run?: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => QueryResult;
}
export class WindowsFullPathCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows absolute path resolution unavailable: ${reason}`, options);
    this.name = "WindowsFullPathCapabilityError";
  }
}
export class WindowsFullPathError extends Error {
  readonly nativeCode: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "WindowsFullPathError";
    this.nativeCode = code;
  }
}

// An omitted cwd inherits the native directory without Node's string decoding.
// Explicit cwd and names enter as UTF-16 unit arrays, never executable source.
const source = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public sealed class AgenticsFullPathResult {
  public ushort[] pathUnits = new ushort[0];
  public uint errorCode;
  public string errorMessage;
}
public static class AgenticsFullPath {
  public static string Units(ushort[] units) { var chars=new char[units.Length]; for(int i=0;i<units.Length;i++) chars[i]=(char)units[i]; return new string(chars); }
  static ushort[] PathUnits(string value) { var units=new ushort[value.Length]; for(int i=0;i<value.Length;i++) units[i]=(ushort)value[i]; return units; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  public static extern bool SetCurrentDirectoryW(string path);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  static extern uint GetFullPathNameW(string name, uint size, StringBuilder buffer, IntPtr part);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  static extern uint FormatMessageW(uint flags, IntPtr source, uint code, uint language, StringBuilder buffer, uint size, IntPtr args);
  static AgenticsFullPathResult Failure(uint code) {
    var text = new StringBuilder(300);
    uint count = FormatMessageW(0x3200, IntPtr.Zero, code, 0x0409, text, 300, IntPtr.Zero);
    if (count == 0) count = FormatMessageW(0x3200, IntPtr.Zero, code, 0, text, 300, IntPtr.Zero);
    return new AgenticsFullPathResult { errorCode = code, errorMessage = count == 0 ? "winapi error #" + code : text.ToString().TrimEnd('\r', '\n') };
  }
  public static AgenticsFullPathResult Resolve(string name) {
    var buffer = new StringBuilder(256);
    while (true) {
      uint count = GetFullPathNameW(name.Length == 0 ? "." : name, (uint)buffer.Capacity, buffer, IntPtr.Zero);
      if (count == 0) return Failure((uint)Marshal.GetLastWin32Error());
      if (count < buffer.Capacity) return new AgenticsFullPathResult { pathUnits = PathUnits(buffer.ToString()), errorCode = 0, errorMessage = "" };
      buffer = new StringBuilder(checked((int)count + 1));
    }
  }
}
'@
$request = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
if ($null -ne $request.cwdUnits -and -not [AgenticsFullPath]::SetCurrentDirectoryW([AgenticsFullPath]::Units([uint16[]]$request.cwdUnits))) { throw 'cannot bind native current directory' }
$results = @($request.names | ForEach-Object { [AgenticsFullPath]::Resolve([AgenticsFullPath]::Units([uint16[]]$_.units)) })
ConvertTo-Json -InputObject $results -Depth 4 -Compress
`;

/** Resolve names through Windows' native absolute-path API without touching their targets. */
export function queryWindowsFullPaths(
  names: readonly string[],
  options: QueryOptions = {},
): WindowsFullPathResult[] {
  if (names.length === 0) return [];
  if (names.some((name) => name.includes("\0")))
    throw Object.assign(new Error("invalid argument"), { code: "EINVAL" });
  const systemRoot = resolveWindowsSystemRoot(options.systemRoot);
  if (!systemRoot)
    throw new WindowsFullPathCapabilityError("absolute SystemRoot is required");
  if (options.cwd?.includes("\0"))
    throw Object.assign(new Error("invalid argument"), { code: "EINVAL" });
  const allAbsolute = names.every((name) =>
    /^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(name),
  );
  if (
    !options.run &&
    process.platform === "win32" &&
    (options.cwd === undefined || allAbsolute)
  ) {
    let native;
    try {
      native = loadWindowsKoffi(systemRoot);
    } catch (cause) {
      if (options.cwd === undefined) {
        throw new WindowsFullPathCapabilityError(
          "cannot start native resolver",
          {
            cause,
          },
        );
      }
      native = undefined;
    }
    if (
      native &&
      (options.cwd === undefined ||
        native.isLocalFixedPlainDirectory(options.cwd))
    )
      return names.map((name) => native.fullPath(name));
  }
  const prepared = prepareWindowsPowerShellQuery({
    root: systemRoot,
    script: source,
    input: JSON.stringify({
      names: names.map((name) => ({ units: windowsPathUnits(name) })),
      cwdUnits:
        options.cwd === undefined ? null : windowsPathUnits(options.cwd),
    }),
    timeout: 10000,
    maxBuffer: 1024 * 1024,
  });
  const result = executeWindowsPowerShellQuery(prepared, {
    run: options.run,
    onStartError: (cause) => {
      throw new WindowsFullPathCapabilityError("cannot start native resolver", {
        cause,
      });
    },
  });
  const values = parseWindowsPowerShellJson(result, {
    onFailure: (cause) => {
      throw new WindowsFullPathCapabilityError(
        "PowerShell native resolver failed",
        { cause },
      );
    },
    onInvalidJson: (cause) => {
      throw new WindowsFullPathCapabilityError("invalid resolver response", {
        cause,
      });
    },
  });
  if (
    !Array.isArray(values) ||
    values.length !== names.length ||
    values.some(
      (value) =>
        !value ||
        !isWindowsPathUnits(value.pathUnits) ||
        value.pathUnits.includes(0) ||
        !Number.isInteger(value.errorCode) ||
        value.errorCode < 0 ||
        typeof value.errorMessage !== "string" ||
        (value.errorCode === 0
          ? value.pathUnits.length === 0 || value.errorMessage !== ""
          : value.pathUnits.length !== 0 || value.errorMessage === ""),
    )
  )
    throw new WindowsFullPathCapabilityError("invalid resolver response");
  return values.map((value) => ({
    path: fromWindowsPathUnits(value.pathUnits),
    errorCode: value.errorCode as number,
    errorMessage: value.errorMessage as string,
  }));
}

/** Compute the Windows parent spelling, retaining extended and UNC volume boundaries. */
export function windowsPathDir(path: string): string {
  return windowsDir(path);
}

/** Cache only absolute requests: relative paths depend on native per-drive cwd state. */
export function createWindowsFullPathResolver(
  query = queryWindowsFullPaths,
): (name: string, cwd?: string) => string {
  const cache = new Map<string, WindowsFullPathResult>();
  return (name, cwd) => {
    if (name.includes("\0"))
      throw Object.assign(new Error("invalid argument"), { code: "EINVAL" });
    const absolute = /^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(name);
    let result = absolute ? cache.get(name) : undefined;
    if (!result) {
      result = query([name], { cwd })[0]!;
      if (absolute) {
        if (cache.size >= 256) cache.delete(cache.keys().next().value!);
        cache.set(name, result);
      }
    }
    if (result.errorCode !== 0)
      throw new WindowsFullPathError(result.errorCode, result.errorMessage);
    return windowsCleanNative(result.path);
  };
}
