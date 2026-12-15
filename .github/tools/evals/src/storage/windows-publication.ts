import {
  executeWindowsPowerShellQuery,
  parseWindowsPowerShellJson,
  prepareWindowsPowerShellQuery,
  resolveWindowsSystemRoot,
} from "../platform/windows-native-worker.ts";
import { loadWindowsKoffi } from "../platform/windows-koffi.ts";
import { win32 } from "node:path";
import { windowsPathUnits } from "../platform/fs-path.ts";
import { powershellChildEnvironment } from "../process/powershell-environment.ts";

type Runner = (
  command: string,
  args: string[],
  options: Record<string, unknown>,
) => { status: number | null; stdout: string; stderr: string; error?: Error };
type Options = {
  systemRoot?: string;
  run?: Runner;
  host?: (name: string) => string | undefined;
};

/** The environment of the Windows PowerShell that renames and links files. */
export function windowsPublicationEnvironment(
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

export class WindowsPublicationCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows publication unavailable: ${reason}`, options);
    this.name = "WindowsPublicationCapabilityError";
  }
}

export class WindowsPublicationError extends Error {
  readonly nativeCode: number;
  constructor(code: number, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "WindowsPublicationError";
    this.nativeCode = code;
  }
}

// Use NT rename with POSIX semantics, which can replace a
// delete-shared open destination. MoveFileEx (including Node rename) cannot.
// The process owns every native handle; request paths are only JSON data.
const source = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
[StructLayout(LayoutKind.Sequential)] public struct AgenticsUnicode { public ushort length; public ushort maximum; public IntPtr buffer; }
[StructLayout(LayoutKind.Sequential)] public struct AgenticsAttributes { public uint length; public IntPtr root; public IntPtr name; public uint flags; public IntPtr security; public IntPtr quality; }
[StructLayout(LayoutKind.Sequential)] public struct AgenticsIo { public IntPtr status; public UIntPtr information; }
[StructLayout(LayoutKind.Sequential)] public struct AgenticsTag { public uint attributes; public uint tag; }
public static class AgenticsPublication {
 public static string Units(ushort[] units) { var chars=new char[units.Length]; for(int i=0;i<units.Length;i++) chars[i]=(char)units[i]; return new string(chars); }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern bool CreateHardLinkW(string destination,string source,IntPtr security);
 [DllImport("kernel32.dll",ExactSpelling=true,SetLastError=true)] static extern bool GetFileInformationByHandleEx(SafeFileHandle handle,int kind,out AgenticsTag info,uint size);
 [DllImport("ntdll.dll",ExactSpelling=true)] static extern uint NtOpenFile(out SafeFileHandle handle,uint access,ref AgenticsAttributes attributes,out AgenticsIo io,uint share,uint options);
 [DllImport("ntdll.dll",ExactSpelling=true)] static extern uint NtSetInformationFile(SafeFileHandle handle,out AgenticsIo io,IntPtr data,uint size,uint kind);
 [DllImport("ntdll.dll",ExactSpelling=true)] static extern uint RtlNtStatusToDosError(uint status);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)] static extern uint FormatMessageW(uint flags,IntPtr source,uint code,uint language,StringBuilder output,uint size,IntPtr args);
 public static string Message(uint code) {
  if(code==0)return "";
  if(code==536870942)return "file exists";
  if(code==536870951)return "invalid argument";
  if(code==536870954)return "is a directory";
  var output=new StringBuilder(300);
  uint n=FormatMessageW(0x3200,IntPtr.Zero,code,0x409,output,300,IntPtr.Zero);
  if(n==0)n=FormatMessageW(0x3200,IntPtr.Zero,code,0,output,300,IntPtr.Zero);
  return n==0?"winapi error #"+code:output.ToString().TrimEnd('\r','\n');
 }
 static uint OpenError(uint status) {
  if(status==0xc0000035)return 536870942;
  if(status==0xc00000ba)return 536870954;
  return RtlNtStatusToDosError(status);
 }
 public static uint Run(string operation,string src,string dst) {
  if(operation=="link")return CreateHardLinkW(dst,src,IntPtr.Zero)?0:(uint)Marshal.GetLastWin32Error();
  // Go's no-follow metadata treats name-surrogate reparse directories as links.
  using(var destination=CreateFileW(dst,0,7,IntPtr.Zero,3,0x02200000,IntPtr.Zero)) {
   AgenticsTag tag;
   if(!destination.IsInvalid && GetFileInformationByHandleEx(destination,9,out tag,8) &&
      (tag.attributes&0x10)!=0 && !((tag.attributes&0x400)!=0 && (tag.tag&0x20000000)!=0)) {
    using(var original=CreateFileW(src,0,7,IntPtr.Zero,3,0x02200000,IntPtr.Zero)) {
     if(original.IsInvalid)return (uint)Marshal.GetLastWin32Error();
    }
    return 536870942;
   }
  }
  using(var oldparent=CreateFileW(Path.GetDirectoryName(src),0x100080,7,IntPtr.Zero,3,0x02000000,IntPtr.Zero)) {
   if(oldparent.IsInvalid)return (uint)Marshal.GetLastWin32Error();
   using(var newparent=CreateFileW(Path.GetDirectoryName(dst),0x100080,7,IntPtr.Zero,3,0x02000000,IntPtr.Zero)) {
    if(newparent.IsInvalid)return (uint)Marshal.GetLastWin32Error();
    IntPtr text=IntPtr.Zero, unicode=IntPtr.Zero, info=IntPtr.Zero;
    try {
     string oldleaf=Path.GetFileName(src), leaf=Path.GetFileName(dst);
     text=Marshal.StringToHGlobalUni(oldleaf);
     var name=new AgenticsUnicode {length=(ushort)(oldleaf.Length*2),maximum=(ushort)(oldleaf.Length*2+2),buffer=text};
     unicode=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(AgenticsUnicode))); Marshal.StructureToPtr(name,unicode,false);
     var attributes=new AgenticsAttributes {length=(uint)Marshal.SizeOf(typeof(AgenticsAttributes)),root=oldparent.DangerousGetHandle(),name=unicode,flags=0x40};
     AgenticsIo io; SafeFileHandle handle;
     uint status=NtOpenFile(out handle,0x110000,ref attributes,out io,7,0x00204020);
     using(handle) {
      if(status!=0)return OpenError(status);
      if(leaf.Length>=260)return 536870951;
      int parentOffset=IntPtr.Size, lengthOffset=2*IntPtr.Size, nameOffset=lengthOffset+4;
      int size=(nameOffset+520+IntPtr.Size-1)/IntPtr.Size*IntPtr.Size;
      info=Marshal.AllocHGlobal(size); Marshal.Copy(new byte[size],0,info,size);
      Marshal.WriteInt32(info,0,3); Marshal.WriteIntPtr(info,parentOffset,newparent.DangerousGetHandle()); Marshal.WriteInt32(info,lengthOffset,leaf.Length*2);
      Marshal.Copy(leaf.ToCharArray(),0,IntPtr.Add(info,nameOffset),leaf.Length);
      status=NtSetInformationFile(handle,out io,info,(uint)size,65);
      if(status==0)return 0;
      Marshal.WriteInt32(info,0,1);
      status=NtSetInformationFile(handle,out io,info,(uint)size,10);
      return status==0?0:RtlNtStatusToDosError(status);
     }
    } finally { if(info!=IntPtr.Zero)Marshal.FreeHGlobal(info); if(unicode!=IntPtr.Zero)Marshal.FreeHGlobal(unicode); if(text!=IntPtr.Zero)Marshal.FreeHGlobal(text); }
   }
  }
 }
}
'@
$request=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$code=[AgenticsPublication]::Run([string]$request.operation,[AgenticsPublication]::Units([uint16[]]$request.sourceUnits),[AgenticsPublication]::Units([uint16[]]$request.destinationUnits))
ConvertTo-Json -Compress -InputObject @{code=$code;message=[AgenticsPublication]::Message($code)}
`;

function run(
  operation: "rename" | "link",
  oldPath: string,
  newPath: string,
  options: Options,
): void {
  if (oldPath.includes("\0") || newPath.includes("\0"))
    throw new WindowsPublicationError(536870951, "invalid argument");
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsPublicationCapabilityError(
      "absolute SystemRoot is required",
    );
  if (!options.run && process.platform === "win32") {
    let native;
    try {
      native = loadWindowsKoffi(root);
    } catch (cause) {
      throw new WindowsPublicationCapabilityError(
        "cannot start native operation",
        { cause },
      );
    }
    const { code, message } = native.publication(operation, oldPath, newPath);
    if (code !== 0) throw new WindowsPublicationError(code, message);
    return;
  }
  const prepared = prepareWindowsPowerShellQuery({
    root,
    script: source,
    input: JSON.stringify({
      operation,
      sourceUnits: windowsPathUnits(oldPath),
      destinationUnits: windowsPathUnits(newPath),
    }),
    timeout: 10000,
    maxBuffer: 1024 * 1024,
    env: windowsPublicationEnvironment(root, options.host),
  });
  const result = executeWindowsPowerShellQuery(prepared, {
    run: options.run,
    onStartError: (cause) => {
      throw new WindowsPublicationCapabilityError(
        "cannot start native operation",
        { cause },
      );
    },
  });
  const value = parseWindowsPowerShellJson(result, {
    onFailure: (cause) => {
      throw new WindowsPublicationCapabilityError(
        "PowerShell native operation failed",
        { cause },
      );
    },
    onInvalidJson: (cause) => {
      throw new WindowsPublicationCapabilityError("invalid response", {
        cause,
      });
    },
  });
  if (
    !value ||
    typeof value !== "object" ||
    !("code" in value) ||
    !("message" in value) ||
    !Number.isInteger(value.code) ||
    typeof value.code !== "number" ||
    value.code < 0 ||
    value.code > 0xffffffff ||
    typeof value.message !== "string" ||
    (value.code === 0 ? value.message !== "" : value.message === "")
  )
    throw new WindowsPublicationCapabilityError("invalid response");
  if (value.code !== 0)
    throw new WindowsPublicationError(value.code, value.message);
}

export function windowsRename(
  source: string,
  destination: string,
  options: Options = {},
): void {
  run("rename", source, destination, options);
}

export function windowsLink(
  source: string,
  destination: string,
  options: Options = {},
): void {
  run("link", source, destination, options);
}
