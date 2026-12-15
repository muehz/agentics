import { win32 } from "node:path";
import { loadWindowsKoffi } from "./windows-koffi.ts";
import { resolveWindowsSystemRoot } from "./windows-native-worker.ts";
import {
  queryWindowsNative,
  windowsNativePathRequest,
  windowsNativePathSource,
  WindowsLstatCapabilityError,
  type WindowsNativeOptions,
} from "./windows-lstat.ts";

export class WindowsFileIdentityCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows file identity unavailable: ${reason}`, options);
    this.name = "WindowsFileIdentityCapabilityError";
  }
}

// Lstat can acquire an identity while inspecting a reparse point. Ordinary files
// keep a pathname until SameFile loads their identity; reopening every result
// would lose that distinction and would follow the wrong object for aliases.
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
public sealed class AgenticsIdentity {
  public string path = "";
  public uint volume, indexHigh, indexLow, tag;
}
public static class AgenticsSameFile {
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
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern uint GetFullPathNameW(string name, uint size, StringBuilder buffer, IntPtr part);
  static AgenticsIdentity Lazy(string name, bool absolute) {
    if (absolute) return new AgenticsIdentity { path=name };
    uint size = 100;
    while (true) {
      var buffer = new StringBuilder(checked((int)size));
      uint count = GetFullPathNameW(name, size, buffer, IntPtr.Zero);
      if (count == 0) return null;
      if (count > size) { size = count; continue; }
      return new AgenticsIdentity { path=buffer.ToString() };
    }
  }
  static AgenticsIdentity HandleInfo(IntPtr handle) {
    uint kind = GetFileType(handle);
    if (kind == 0) return null;
    if (kind == 2 || kind == 3) return new AgenticsIdentity();
    AgenticsHandleData data;
    if (!GetFileInformationByHandle(handle, out data)) return null;
    uint tag = 0;
    if ((data.attributes & 0x400) != 0) {
      AgenticsTagData tags;
      if (!GetFileInformationByHandleEx(handle, 9, out tags, 8)) return null;
      tag = tags.tag;
    }
    return new AgenticsIdentity { volume=data.volume, indexHigh=data.indexHigh, indexLow=data.indexLow, tag=tag };
  }
  static AgenticsIdentity Lstat(string original, int bytes, bool absolute, int cwdBytes, bool modern) {
    if (original.Length == 0 || original.IndexOf('\0') >= 0) return null;
    string name = AgenticsWindowsPath.Prepare(original, bytes, cwdBytes, absolute, modern);
    AgenticsAttributeData attributes;
    bool ok = GetFileAttributesExW(name, 0, out attributes);
    uint code = ok ? 0 : (uint)Marshal.GetLastWin32Error();
    if (code == 2 || code == 3 || code == 53) return null;
    if (ok && (attributes.attributes & 0x400) == 0) return Lazy(original, absolute);
    if (code == 32) {
      AgenticsFindData found;
      IntPtr search = FindFirstFileW(name, out found);
      if (search == new IntPtr(-1)) return null;
      try { if ((found.attributes & 0x400) == 0) return Lazy(original, absolute); }
      finally { FindClose(search); }
    }
    IntPtr handle = CreateFileW(name, 0, 0, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
    if (handle == new IntPtr(-1) && Marshal.GetLastWin32Error() == 87)
      handle = CreateFileW(name, 0x80000000, 0, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
    if (handle == new IntPtr(-1)) return null;
    AgenticsIdentity result;
    try { result = HandleInfo(handle); }
    finally { CloseHandle(handle); }
    char last = original[original.Length-1];
    if (result != null && (result.tag & 0x20000000) != 0 && (last == '\\' || last == '/')) {
      handle = CreateFileW(name, 0, 0, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
      if (handle == new IntPtr(-1)) return null;
      try { return HandleInfo(handle); }
      finally { CloseHandle(handle); }
    }
    return result;
  }
  static bool Load(AgenticsIdentity identity) {
    if (identity.path == "") return true;
    IntPtr handle = CreateFileW(identity.path, 0, 0, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
    if (handle == new IntPtr(-1)) return false;
    try {
      AgenticsHandleData data;
      if (!GetFileInformationByHandle(handle, out data)) return false;
      identity.path=""; identity.volume=data.volume; identity.indexHigh=data.indexHigh; identity.indexLow=data.indexLow;
      return true;
    } finally { CloseHandle(handle); }
  }
  public static bool Same(string left, int leftBytes, bool leftAbsolute, string right, int rightBytes, bool rightAbsolute, int cwdBytes, bool modern) {
    AgenticsIdentity a = Lstat(left, leftBytes, leftAbsolute, cwdBytes, modern);
    AgenticsIdentity b = Lstat(right, rightBytes, rightAbsolute, cwdBytes, modern);
    if (a == null || b == null || !Load(a) || !Load(b)) return false;
    return a.volume == b.volume && a.indexHigh == b.indexHigh && a.indexLow == b.indexLow;
  }
}
'@
$request = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$modern = [AgenticsWindowsPath]::Initialize()
$bound = $true
if ($null -ne $request.cwdUnits) {
  $bound = [AgenticsWindowsPath]::BindDirectory([AgenticsWindowsPath]::Units([uint16[]]$request.cwdUnits))
}
$same = $false
if ($bound) {
  $cwdBytes = if ($modern) { 0 } else { [AgenticsWindowsPath]::CurrentDirectoryBytes() }
  $left = [AgenticsWindowsPath]::Units([uint16[]]$request.nameUnits)
  $right = [AgenticsWindowsPath]::Units([uint16[]]$request.right.nameUnits)
  $same = [AgenticsSameFile]::Same($left, [int]$request.bytes, [bool]$request.absolute, $right, [int]$request.right.bytes, [bool]$request.right.absolute, $cwdBytes, $modern)
}
ConvertTo-Json -InputObject @{ same=$same } -Compress
`;

/** Compare no-follow identities in one native lookup context. Native errors mean false. */
export function windowsSameFile(
  left: string,
  right: string,
  options: WindowsNativeOptions = {},
): boolean {
  if (process.platform !== "win32" && !options.run)
    throw new WindowsFileIdentityCapabilityError("native Windows API required");
  if (
    !options.run &&
    options.cwd === undefined &&
    process.platform === "win32"
  ) {
    const root = resolveWindowsSystemRoot(options.systemRoot);
    if (!root)
      throw new WindowsFileIdentityCapabilityError("native query failed", {
        cause: new Error("absolute SystemRoot is required"),
      });
    let native;
    try {
      native = loadWindowsKoffi(root);
    } catch (cause) {
      throw new WindowsFileIdentityCapabilityError("native query failed", {
        cause,
      });
    }
    return native.sameFile(left, right);
  }
  let value: unknown;
  try {
    value = queryWindowsNative(
      left,
      source,
      { right: windowsNativePathRequest(right) },
      options,
    );
  } catch (cause) {
    if (!(cause instanceof WindowsLstatCapabilityError)) throw cause;
    throw new WindowsFileIdentityCapabilityError("native query failed", {
      cause,
    });
  }
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).length !== 1 ||
    typeof (value as { same?: unknown }).same !== "boolean"
  )
    throw new WindowsFileIdentityCapabilityError("invalid response");
  return (value as { same: boolean }).same;
}
