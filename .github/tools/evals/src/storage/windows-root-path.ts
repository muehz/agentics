import {
  executeWindowsPowerShellQuery,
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

export interface WindowsRootPathRequest {
  name: string;
  prefix: readonly string[];
  suffix: readonly string[];
}
export interface WindowsRootPathResult {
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
type Runner = (
  command: string,
  args: string[],
  options: Record<string, unknown>,
) => QueryResult;
export class WindowsRootPathCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows rooted path cleaning unavailable: ${reason}`, options);
    this.name = "WindowsRootPathCapabilityError";
  }
}
export class WindowsRootPathError extends Error {
  readonly nativeCode: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "WindowsRootPathError";
    this.nativeCode = code;
  }
}

// Use the native extended prefix to preserve path spelling through the .NET
// boundary. Names enter the fixed code only as JSON.
const source = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public sealed class AgenticsRootPathResult {
  public ushort[] pathUnits = new ushort[0];
  public uint errorCode;
  public string errorMessage;
}
public static class AgenticsRootFullPath {
  public static string Units(ushort[] units) { var chars=new char[units.Length]; for(int i=0;i<units.Length;i++) chars[i]=(char)units[i]; return new string(chars); }
  static ushort[] PathUnits(string value) { var units=new ushort[value.Length]; for(int i=0;i<value.Length;i++) units[i]=(ushort)value[i]; return units; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  static extern uint GetFullPathNameW(string name, uint size, StringBuilder buffer, IntPtr part);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  static extern uint FormatMessageW(uint flags, IntPtr source, uint code, uint language, StringBuilder buffer, uint size, IntPtr args);
  static AgenticsRootPathResult Failure(uint code) {
    var text = new StringBuilder(300);
    uint count = FormatMessageW(0x3200, IntPtr.Zero, code, 0x0409, text, 300, IntPtr.Zero);
    if (count == 0) count = FormatMessageW(0x3200, IntPtr.Zero, code, 0, text, 300, IntPtr.Zero);
    return new AgenticsRootPathResult { errorCode = code, errorMessage = count == 0 ? "winapi error #" + code : text.ToString().TrimEnd('\r', '\n') };
  }
  public static AgenticsRootPathResult Clean(string name, string[] prefix, string[] suffix) {
    if (name.IndexOf('?') >= 0) return Failure(123);
    if (name.IndexOf('\0') >= 0 || Array.Exists(prefix, part => part.IndexOf('\0') >= 0) || Array.Exists(suffix, part => part.IndexOf('\0') >= 0)) return new AgenticsRootPathResult {errorCode=536870951,errorMessage="invalid argument"};
    var input = new StringBuilder(@"\\?\?");
    foreach (var part in prefix) input.Append('\\').Append(part);
    input.Append('\\').Append(name);
    foreach (var part in suffix) input.Append('\\').Append(part);
    var buffer = new StringBuilder(256);
    while (true) {
      uint count = GetFullPathNameW(input.ToString(), (uint)buffer.Capacity, buffer, IntPtr.Zero);
      if (count == 0) return Failure((uint)Marshal.GetLastWin32Error());
      if (count < buffer.Capacity) return new AgenticsRootPathResult { pathUnits = PathUnits(buffer.ToString()), errorCode = 0, errorMessage = "" };
      buffer = new StringBuilder(checked((int)count + 1));
    }
  }
}
'@
$requests = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$results = @($requests | ForEach-Object {
  $prefix = @($_.prefix | ForEach-Object { [AgenticsRootFullPath]::Units([uint16[]]$_.units) })
  $suffix = @($_.suffix | ForEach-Object { [AgenticsRootFullPath]::Units([uint16[]]$_.units) })
  [AgenticsRootFullPath]::Clean([AgenticsRootFullPath]::Units([uint16[]]$_.nameUnits), [string[]]$prefix, [string[]]$suffix)
})
ConvertTo-Json -InputObject $results -Depth 5 -Compress
`;

/** The environment of the Windows PowerShell that cleans rooted paths. */
export function windowsRootPathEnvironment(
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

export function queryWindowsRootPaths(
  requests: readonly WindowsRootPathRequest[],
  options: {
    systemRoot?: string;
    run?: Runner;
    host?: (name: string) => string | undefined;
  } = {},
): WindowsRootPathResult[] {
  if (requests.length === 0) return [];
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsRootPathCapabilityError("absolute SystemRoot is required");
  if (!options.run && process.platform === "win32") {
    let native;
    try {
      native = loadWindowsKoffi(root);
    } catch (cause) {
      throw new WindowsRootPathCapabilityError("cannot start native cleaner", {
        cause,
      });
    }
    return requests.map(({ name, prefix, suffix }) =>
      native.cleanRootPath(name, prefix, suffix),
    );
  }
  const prepared = prepareWindowsPowerShellQuery({
    root,
    script: source,
    input: JSON.stringify(
      requests.map(({ name, prefix, suffix }) => ({
        nameUnits: windowsPathUnits(name),
        prefix: prefix.map((value) => ({ units: windowsPathUnits(value) })),
        suffix: suffix.map((value) => ({ units: windowsPathUnits(value) })),
      })),
    ),
    timeout: 10000,
    maxBuffer: 1024 * 1024,
    env: windowsRootPathEnvironment(root, options.host),
  });
  const result = executeWindowsPowerShellQuery(prepared, {
    run: options.run,
    onStartError: (cause) => {
      throw new WindowsRootPathCapabilityError("cannot start native cleaner", {
        cause,
      });
    },
  });
  const values = parseWindowsPowerShellJson(result, {
    onFailure: (cause) => {
      throw new WindowsRootPathCapabilityError(
        "PowerShell native cleaner failed",
        { cause },
      );
    },
    onInvalidJson: (cause) => {
      throw new WindowsRootPathCapabilityError("invalid cleaner response", {
        cause,
      });
    },
  });
  if (
    !Array.isArray(values) ||
    values.length !== requests.length ||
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
    throw new WindowsRootPathCapabilityError("invalid cleaner response");
  return values.map((value) => ({
    path: fromWindowsPathUnits(value.pathUnits),
    errorCode: value.errorCode as number,
    errorMessage: value.errorMessage as string,
  }));
}

export function createWindowsRootPathCleaner(
  query = queryWindowsRootPaths,
): (
  name: string,
  prefix?: readonly string[],
  suffix?: readonly string[],
) => string {
  const cache = new Map<string, WindowsRootPathResult>();
  return (name, prefix = [], suffix = []) => {
    const joined = [...prefix, name, ...suffix].join("\\");
    // These components contain no Windows cleanup syntax. Keep terminal dots,
    // spaces, parent segments, Unicode and repeated separators on the native path.
    if (
      /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*(?:[\\/][A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)*$/.test(
        joined,
      )
    )
      return joined.replaceAll("/", "\\");
    const request = { name, prefix, suffix };
    const key = JSON.stringify(request);
    let result = cache.get(key);
    if (!result) {
      result = query([request])[0]!;
      if (cache.size >= 256) cache.delete(cache.keys().next().value!);
      cache.set(key, result);
    }
    if (result.errorCode !== 0)
      throw new WindowsRootPathError(result.errorCode, result.errorMessage);
    const fixedPrefix = "\\\\?\\?";
    if (!result.path.startsWith(fixedPrefix))
      throw new Error("path escapes from parent");
    const relative = result.path.slice(fixedPrefix.length).replace(/^\\/, "");
    return relative || ".";
  };
}
