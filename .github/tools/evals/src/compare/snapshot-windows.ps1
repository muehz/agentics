$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class AgenticsSnapshot {
  [StructLayout(LayoutKind.Sequential)] struct UnicodeString {
    public ushort Length, MaximumLength;
    public IntPtr Buffer;
  }
  [StructLayout(LayoutKind.Sequential)] struct ObjectAttributes {
    public int Length;
    public IntPtr RootDirectory, ObjectName;
    public uint Attributes;
    public IntPtr SecurityDescriptor, SecurityQualityOfService;
  }
  [StructLayout(LayoutKind.Sequential)] struct IoStatus {
    public IntPtr Status;
    public UIntPtr Information;
  }
  [StructLayout(LayoutKind.Sequential)] struct FileInfo {
    public uint Attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
    public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("ntdll.dll")] static extern int NtCreateFile(out SafeFileHandle handle, uint access, ref ObjectAttributes attrs, out IoStatus io, IntPtr allocation, uint fileAttrs, uint share, uint disposition, uint options, IntPtr ea, uint eaLength);
  [DllImport("ntdll.dll")] static extern int NtQueryDirectoryFile(SafeFileHandle handle, IntPtr evt, IntPtr apc, IntPtr context, out IoStatus io, IntPtr buffer, uint length, int infoClass, [MarshalAs(UnmanagedType.U1)] bool single, IntPtr pattern, [MarshalAs(UnmanagedType.U1)] bool restart);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo info);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint GetFileType(SafeFileHandle handle);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool ReadFile(SafeFileHandle handle, byte[] bytes, uint count, out uint read, IntPtr overlapped);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool DeviceIoControl(SafeFileHandle handle, uint code, IntPtr input, uint inputSize, byte[] output, uint outputSize, out uint returned, IntPtr overlapped);

  const uint Access = 0x100081; // synchronize, read attributes and read data/list directory
  const uint AncestorAccess = 0x1000A0; // synchronize, read attributes and traverse only
  const uint Reparse = 0x400, Directory = 0x10;
  public sealed class Entry { public string kind, dataBase64; }
  public static byte[] Wtf8(string text) {
    var result = new List<byte>();
    for (int i = 0; i < text.Length; i++) {
      int c = text[i];
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < text.Length && Char.IsLowSurrogate(text[i + 1])) c = Char.ConvertToUtf32(text[i], text[++i]);
      if (c < 0x80) result.Add((byte)c);
      else if (c < 0x800) { result.Add((byte)(0xC0 | (c >> 6))); result.Add((byte)(0x80 | (c & 63))); }
      else if (c < 0x10000) { result.Add((byte)(0xE0 | (c >> 12))); result.Add((byte)(0x80 | ((c >> 6) & 63))); result.Add((byte)(0x80 | (c & 63))); }
      else { result.Add((byte)(0xF0 | (c >> 18))); result.Add((byte)(0x80 | ((c >> 12) & 63))); result.Add((byte)(0x80 | ((c >> 6) & 63))); result.Add((byte)(0x80 | (c & 63))); }
    }
    return result.ToArray();
  }
  public sealed class Limits { public int entries, depth; public long fileBytes, totalBytes, deadline; }
  static Limits limits;
  static IOException Failure(string code, string nativeCode = null) {
    var error = new IOException("Snapshot failed");
    error.Data["snapshotCode"] = code;
    if (nativeCode != null) error.Data["nativeCode"] = nativeCode;
    return error;
  }
  static void Check() { if (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() >= limits.deadline) throw Failure("SNAPSHOT_TIMEOUT"); }
  static void CheckName(string name) {
    if (name.Length == 0 || name == "." || name == ".." || name.IndexOfAny(new char[]{'/', '\\', ':', '\0'}) >= 0)
      throw Failure("SNAPSHOT_NATIVE");
  }
  static FileInfo Info(SafeFileHandle handle) {
    FileInfo info;
    if (handle.IsInvalid || GetFileType(handle) != 1 || !GetFileInformationByHandle(handle, out info))
      throw Failure("SNAPSHOT_CAPABILITY_UNAVAILABLE");
    return info;
  }
  static SafeFileHandle OpenChild(SafeFileHandle parent, string name, uint access = Access, bool ignoreCase = false) {
    Check();
    CheckName(name);
    IntPtr text = Marshal.StringToHGlobalUni(name), unicode = IntPtr.Zero;
    try {
      var value = new UnicodeString { Length=checked((ushort)(name.Length*2)), MaximumLength=checked((ushort)(name.Length*2+2)), Buffer=text };
      unicode = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(UnicodeString)));
      Marshal.StructureToPtr(value, unicode, false);
      var attrs = new ObjectAttributes { Length=Marshal.SizeOf(typeof(ObjectAttributes)), RootDirectory=parent.DangerousGetHandle(), ObjectName=unicode, Attributes=ignoreCase ? 0x40U : 0U };
      SafeFileHandle child;
      IoStatus io;
      // A single component is opened relative to a retained directory. Open the
      // reparse object itself, never its target. Deny write/delete sharing while held.
      int status=NtCreateFile(out child, access, ref attrs, out io, IntPtr.Zero, 0, 1, 1, 0x200020, IntPtr.Zero, 0);
      if (status < 0) { if (child != null) child.Dispose(); throw Failure("SNAPSHOT_NATIVE", "NTSTATUS_" + status.ToString("X8")); }
      return child;
    } finally {
      if (unicode != IntPtr.Zero) Marshal.FreeHGlobal(unicode);
      Marshal.FreeHGlobal(text);
    }
  }
  static void RequireDirectory(SafeFileHandle handle) {
    var info=Info(handle);
    if ((info.Attributes & Directory)==0 || (info.Attributes & Reparse)!=0)
      throw Failure("SNAPSHOT_ANCESTOR");
  }
  static SafeFileHandle OpenRoot(string root) {
    // Restrict the initial namespace anchor to a local drive root. No arbitrary
    // UNC, device namespace or pathname ancestor is handed to CreateFile.
    if (root.Length < 3 || !Char.IsLetter(root[0]) || root[1] != ':' || root[2] != '\\')
      throw Failure("SNAPSHOT_CAPABILITY_UNAVAILABLE");
    var held = new List<SafeFileHandle>();
    try {
      string[] parts=root.Substring(3).Split(new char[]{'\\'}, StringSplitOptions.RemoveEmptyEntries);
      var anchor=CreateFileW("\\\\?\\" + root.Substring(0,3), parts.Length==0 ? Access : AncestorAccess, 1, IntPtr.Zero, 3, 0x2200000, IntPtr.Zero);
      held.Add(anchor);
      RequireDirectory(anchor);
      for (int i=0; i<parts.Length; i++) {
        var next=OpenChild(held[held.Count-1], parts[i], i==parts.Length-1 ? Access : AncestorAccess, true);
        held.Add(next);
        RequireDirectory(next);
      }
      var result=held[held.Count-1];
      held.RemoveAt(held.Count-1);
      return result;
    } finally { foreach (var handle in held) handle.Dispose(); }
  }
  static List<string> Names(SafeFileHandle dir) {
    var names=new List<string>();
    IntPtr buffer=Marshal.AllocHGlobal(65536);
    try {
      bool restart=true;
      while (true) {
        Check();
        IoStatus io;
        int status=NtQueryDirectoryFile(dir, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, out io, buffer, 65536, 12, false, IntPtr.Zero, restart);
        restart=false;
        if (status == unchecked((int)0x80000006)) break;
        if (status < 0) throw Failure("SNAPSHOT_NATIVE");
        long length=checked((long)io.Information.ToUInt64());
        int offset=0;
        while (true) {
          if (offset+12 > length) throw Failure("SNAPSHOT_NATIVE");
          int next=Marshal.ReadInt32(buffer, offset), size=Marshal.ReadInt32(buffer, offset+8);
          if (size < 0 || size%2!=0 || offset+12L+size>length) throw Failure("SNAPSHOT_NATIVE");
          string name=Marshal.PtrToStringUni(IntPtr.Add(buffer, offset+12), size/2);
          if (name != "." && name != "..") { CheckName(name); names.Add(name); }
          if (names.Count>limits.entries) throw Failure("SNAPSHOT_ENTRY_LIMIT");
          if (next==0) break;
          if (next<12 || offset+(long)next>=length) throw Failure("SNAPSHOT_NATIVE");
          offset+=next;
        }
      }
    } finally { Marshal.FreeHGlobal(buffer); }
    names.Sort(StringComparer.Ordinal);
    return names;
  }
  static byte[] Link(SafeFileHandle handle) {
    byte[] bytes=new byte[16384]; uint count;
    if (!DeviceIoControl(handle, 0x900A8, IntPtr.Zero, 0, bytes, (uint)bytes.Length, out count, IntPtr.Zero) || count<16)
      throw Failure("SNAPSHOT_NATIVE");
    uint tag=BitConverter.ToUInt32(bytes,0);
    int start=tag==0xA000000C ? 20 : tag==0xA0000003 ? 16 : -1;
    if (start<0 || count<start) throw Failure("SNAPSHOT_CAPABILITY_UNAVAILABLE");
    int offset=BitConverter.ToUInt16(bytes,8), size=BitConverter.ToUInt16(bytes,10);
    if (offset%2!=0 || size%2!=0 || start+offset+size>count) throw Failure("SNAPSHOT_NATIVE");
    var units=new char[size/2];
    for (int i=0; i<units.Length; i++) units[i]=(char)BitConverter.ToUInt16(bytes,start+offset+i*2);
    string target=new string(units);
    if (target.StartsWith("\\??\\UNC\\",StringComparison.OrdinalIgnoreCase)) target="\\\\"+target.Substring(8);
    else if (target.StartsWith("\\??\\") && target.Length>5 && target[5]==':') target=target.Substring(4);
    return Wtf8(target);
  }
  public static Dictionary<string,Entry> Capture(string root, string[] exclude, Limits requestLimits) {
    limits=requestLimits;
    Check();
    var output=new Dictionary<string,Entry>(StringComparer.Ordinal);
    var excluded=new HashSet<string>(exclude ?? new string[0], StringComparer.Ordinal);
    excluded.Add(".git");
    long total=0; int entries=0;
    using (var handle=OpenRoot(root)) Walk(handle,"",output,excluded,0,ref total,ref entries);
    return output;
  }
  static void Walk(SafeFileHandle dir, string prefix, Dictionary<string,Entry> output, HashSet<string> excluded, int depth, ref long total, ref int entries) {
    if (depth>limits.depth) throw Failure("SNAPSHOT_DEPTH_LIMIT");
    foreach (string name in Names(dir)) {
      string relative=prefix.Length==0 ? name : prefix+"/"+name;
      if (excluded.Contains(relative)) continue;
      if (++entries>limits.entries) throw Failure("SNAPSHOT_ENTRY_LIMIT");
      using (var child=OpenChild(dir,name)) {
        var info=Info(child);
        byte[] data;
        if ((info.Attributes & Reparse)!=0) data=Link(child);
        else if ((info.Attributes & Directory)!=0) { Walk(child,relative,output,excluded,depth+1,ref total,ref entries); continue; }
        else {
          if ((((long)info.SizeHigh<<32)|info.SizeLow)>limits.fileBytes) throw Failure("SNAPSHOT_FILE_LIMIT");
          using (var stream=new MemoryStream()) {
            byte[] chunk=new byte[65536]; uint read;
            while (true) {
              Check();
              if (!ReadFile(child,chunk,(uint)chunk.Length,out read,IntPtr.Zero)) throw Failure("SNAPSHOT_NATIVE");
              if (read==0) break;
              if (stream.Length+read>limits.fileBytes || total+stream.Length+read>limits.totalBytes) throw Failure("SNAPSHOT_BYTE_LIMIT");
              stream.Write(chunk,0,(int)read);
            }
            data=stream.ToArray();
          }
        }
        total+=data.Length;
        if (total>limits.totalBytes) throw Failure("SNAPSHOT_BYTE_LIMIT");
        output.Add(relative,new Entry {kind=(info.Attributes & Reparse)!=0 ? "symlink" : "file", dataBase64=Convert.ToBase64String(data)});
      }
    }
  }
}
'@
$request = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$limits = New-Object AgenticsSnapshot+Limits
$limits.entries = $request.limits.entries
$limits.depth = $request.limits.depth
$limits.fileBytes = $request.limits.fileBytes
$limits.totalBytes = $request.limits.totalBytes
$limits.deadline = $request.deadline
$exclusions = @($request.excludeUnits | ForEach-Object { -join @($_ | ForEach-Object { [char][int]$_ }) })
$result = [AgenticsSnapshot]::Capture([string]$request.root, [string[]]$exclusions, $limits)
$encoded = New-Object 'System.Collections.Generic.Dictionary[string,object]'
foreach ($entry in $result.GetEnumerator()) {
  $encoded[[Convert]::ToBase64String([AgenticsSnapshot]::Wtf8($entry.Key))] = $entry.Value
}
ConvertTo-Json -InputObject @{ files = $encoded } -Compress -Depth 4
} catch {
  $code = 'SNAPSHOT_NATIVE'
  $nativeCode = $null
  $exception = $_.Exception
  # Add-Type can fail before native types exist. Inspect only structured data on
  # a bounded exception chain; never serialize exception text or source.
  for ($depth = 0; $null -ne $exception -and $depth -lt 32; $depth++) {
    if ($exception.Data.Contains('snapshotCode')) {
      $code = $exception.Data['snapshotCode']
      $nativeCode = $exception.Data['nativeCode']
      break
    }
    $exception = $exception.InnerException
  }
  ConvertTo-Json -InputObject @{ error = $code; nativeCode = $nativeCode } -Compress
  exit 1
}
