import { win32 } from "node:path";
import { FilesystemError } from "../platform/fs-error.ts";
import { loadWindowsKoffi } from "../platform/windows-koffi.ts";
import { resolveWindowsSystemRoot } from "../platform/windows-native-worker.ts";
import {
  queryWindowsNative,
  windowsNativePathSource,
  type WindowsNativeOptions,
} from "../platform/windows-lstat.ts";

export class WindowsMkdirCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows Mkdir unavailable: ${reason}`, options);
    this.name = "WindowsMkdirCapabilityError";
  }
}

const source = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
${windowsNativePathSource}
public sealed class AgenticsMkdirResult { public uint errorCode; public string errorMessage = ""; }
public static class AgenticsMkdir {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern bool CreateDirectoryW(string path, IntPtr security);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  static extern uint FormatMessageW(uint flags, IntPtr source, uint code, uint language, StringBuilder buffer, uint size, IntPtr args);
  public static AgenticsMkdirResult Create(string name) {
    if (name.IndexOf('\0') >= 0) return new AgenticsMkdirResult { errorCode=536870951, errorMessage="invalid argument" };
    if (CreateDirectoryW(name, IntPtr.Zero)) return new AgenticsMkdirResult();
    uint code = (uint)Marshal.GetLastWin32Error();
    var text = new StringBuilder(300);
    uint count = FormatMessageW(0x3200, IntPtr.Zero, code, 0x0409, text, 300, IntPtr.Zero);
    if (count == 0) count = FormatMessageW(0x3200, IntPtr.Zero, code, 0, text, 300, IntPtr.Zero);
    return new AgenticsMkdirResult { errorCode=code, errorMessage=count == 0 ? "winapi error #"+code : text.ToString().TrimEnd('\r','\n') };
  }
}
'@
$request = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$modern = [AgenticsWindowsPath]::Initialize()
$cwdBytes = if ($modern) { 0 } else { [AgenticsWindowsPath]::CurrentDirectoryBytes() }
$name = [AgenticsWindowsPath]::Units([uint16[]]$request.nameUnits)
$name = [AgenticsWindowsPath]::Prepare($name, [int]$request.bytes, $cwdBytes, [bool]$request.absolute, $modern)
ConvertTo-Json -InputObject ([AgenticsMkdir]::Create($name)) -Compress
`;

/** Create the directory once. Windows inherits security and ignores POSIX mode. */
export function windowsMkdir(
  name: string,
  options: WindowsNativeOptions = {},
): void {
  let result: { errorCode?: unknown; errorMessage?: unknown };
  if (
    !options.run &&
    options.cwd === undefined &&
    process.platform === "win32"
  ) {
    const root = resolveWindowsSystemRoot(options.systemRoot);
    if (!root)
      throw new WindowsMkdirCapabilityError("native creation failed", {
        cause: new Error("absolute SystemRoot is required"),
      });
    try {
      result = loadWindowsKoffi(root).mkdir(name);
    } catch (cause) {
      throw new WindowsMkdirCapabilityError("native creation failed", {
        cause,
      });
    }
  } else {
    let value: unknown;
    try {
      value = queryWindowsNative(name, source, { operation: "mkdir" }, options);
    } catch (cause) {
      throw new WindowsMkdirCapabilityError("native creation failed", {
        cause,
      });
    }
    if (value === null || typeof value !== "object")
      throw new WindowsMkdirCapabilityError("invalid response");
    result = value as { errorCode?: unknown; errorMessage?: unknown };
  }
  if (
    typeof result.errorCode !== "number" ||
    !Number.isInteger(result.errorCode) ||
    result.errorCode < 0 ||
    result.errorCode > 0xffffffff ||
    typeof result.errorMessage !== "string" ||
    (result.errorCode === 0) !== (result.errorMessage === "") ||
    (result.errorCode === 536870951 &&
      result.errorMessage !== "invalid argument")
  )
    throw new WindowsMkdirCapabilityError("invalid response");
  if (result.errorCode === 0) return;
  const cause = Object.assign(new Error(result.errorMessage), {
    nativeCode: result.errorCode,
    errno: result.errorCode,
    operation: "mkdir",
    path: name,
  });
  throw new FilesystemError(
    "mkdir",
    name,
    [2, 3, 53].includes(result.errorCode)
      ? "not-exist"
      : result.errorCode === 5
        ? "permission"
        : "other",
    result.errorMessage,
    { cause },
  );
}
