import { win32 } from "node:path";
import { fromWindowsPathUnits, isWindowsPathUnits } from "./fs-path.ts";
import { loadWindowsKoffi } from "./windows-koffi.ts";
import { resolveWindowsSystemRoot } from "./windows-native-worker.ts";
import {
  queryWindowsNative,
  WindowsLstatCapabilityError,
  type WindowsNativeOptions,
} from "./windows-lstat.ts";

export class WindowsSystemDirectoryCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows system directory unavailable: ${reason}`, options);
    this.name = "WindowsSystemDirectoryCapabilityError";
  }
}

export class WindowsSystemDirectoryError extends Error {
  readonly nativeCode: number;
  constructor(code: number, message: string) {
    super(`GetSystemDirectory: ${message}`);
    this.name = "WindowsSystemDirectoryError";
    this.nativeCode = code;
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
public sealed class AgenticsSystemDirectoryResult {
  public ushort[] units = new ushort[0];
  public uint errorCode;
  public string errorMessage = "";
}
public static class AgenticsSystemDirectory {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern uint GetSystemDirectoryW(StringBuilder buffer, uint size);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  static extern uint FormatMessageW(uint flags, IntPtr source, uint code, uint language, StringBuilder buffer, uint size, IntPtr args);
  public static AgenticsSystemDirectoryResult Read() {
    uint size = 260;
    while (true) {
      var buffer = new StringBuilder(checked((int)size));
      uint count = GetSystemDirectoryW(buffer, size);
      if (count == 0) {
        uint code = (uint)Marshal.GetLastWin32Error();
        var text = new StringBuilder(300);
        uint written = FormatMessageW(0x3200, IntPtr.Zero, code, 0x0409, text, 300, IntPtr.Zero);
        if (written == 0) written = FormatMessageW(0x3200, IntPtr.Zero, code, 0, text, 300, IntPtr.Zero);
        return new AgenticsSystemDirectoryResult { errorCode=code, errorMessage=written == 0 ? "winapi error #"+code : text.ToString().TrimEnd('\r','\n') };
      }
      if (count >= size) { size = checked(count + 1); continue; }
      var units = new ushort[count];
      for (int i=0;i<units.Length;i++) units[i]=buffer[i];
      return new AgenticsSystemDirectoryResult { units=units };
    }
  }
}
'@
ConvertTo-Json -InputObject ([AgenticsSystemDirectory]::Read()) -Compress
`;

/** Query the native system directory independently of a child environment. */
export function windowsSystemDirectory(
  options: WindowsNativeOptions = {},
): string {
  if (process.platform !== "win32" && !options.run)
    throw new WindowsSystemDirectoryCapabilityError(
      "native Windows API required",
    );
  if (!options.run && process.platform === "win32") {
    const root = resolveWindowsSystemRoot(options.systemRoot);
    if (!root)
      throw new WindowsSystemDirectoryCapabilityError("native query failed", {
        cause: new Error("absolute SystemRoot is required"),
      });
    let native;
    try {
      native = loadWindowsKoffi(root);
    } catch (cause) {
      throw new WindowsSystemDirectoryCapabilityError("native query failed", {
        cause,
      });
    }
    const resolved = native.systemDirectory();
    if (resolved.errorCode !== 0)
      throw new WindowsSystemDirectoryError(
        resolved.errorCode,
        resolved.errorMessage,
      );
    if (!resolved.directory || !win32.isAbsolute(resolved.directory))
      throw new WindowsSystemDirectoryCapabilityError(
        "invalid directory response",
      );
    return resolved.directory;
  }
  let value: unknown;
  try {
    value = queryWindowsNative("", source, {}, options);
  } catch (cause) {
    if (!(cause instanceof WindowsLstatCapabilityError)) throw cause;
    throw new WindowsSystemDirectoryCapabilityError("native query failed", {
      cause,
    });
  }
  if (!value || typeof value !== "object")
    throw new WindowsSystemDirectoryCapabilityError("invalid response");
  const result = value as {
    units?: unknown;
    errorCode?: unknown;
    errorMessage?: unknown;
  };
  if (
    !isWindowsPathUnits(result.units) ||
    typeof result.errorCode !== "number" ||
    !Number.isInteger(result.errorCode) ||
    result.errorCode < 0 ||
    result.errorCode > 0xffffffff ||
    typeof result.errorMessage !== "string"
  )
    throw new WindowsSystemDirectoryCapabilityError("invalid response");
  if (result.errorCode !== 0) {
    if (result.units.length !== 0 || !result.errorMessage)
      throw new WindowsSystemDirectoryCapabilityError("invalid response");
    throw new WindowsSystemDirectoryError(
      result.errorCode,
      result.errorMessage,
    );
  }
  if (!result.units.length || result.units.includes(0) || result.errorMessage)
    throw new WindowsSystemDirectoryCapabilityError("invalid response");
  const directory = fromWindowsPathUnits(result.units);
  if (!win32.isAbsolute(directory))
    throw new WindowsSystemDirectoryCapabilityError(
      "invalid directory response",
    );
  return directory;
}
