$ErrorActionPreference = 'Stop'
$config = [Console]::In.ReadLine() | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class RedactionFixture {
 [StructLayout(LayoutKind.Sequential)] struct Basic {public long a,b;public uint flags;public UIntPtr min,max;public uint active;public UIntPtr affinity;public uint priority,scheduling;}
 [StructLayout(LayoutKind.Sequential)] struct Io {public ulong a,b,c,d,e,f;}
 [StructLayout(LayoutKind.Sequential)] struct Limits {public Basic basic;public Io io;public UIntPtr a,b,c,d;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr a,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int info,IntPtr data,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int info,IntPtr data,uint size,out uint needed);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateFileW(string path,uint access,uint share,IntPtr attrs,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateNamedPipeW(string path,uint mode,uint pipeMode,uint instances,uint outSize,uint inSize,uint timeout,IntPtr attrs);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool ConnectNamedPipe(IntPtr pipe,IntPtr overlapped);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool PeekNamedPipe(IntPtr pipe,IntPtr buffer,uint size,IntPtr read,out uint available,IntPtr left);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool CloseHandle(IntPtr handle);
 static IntPtr job;
 public static void Own(){job=CreateJobObject(IntPtr.Zero,null);if(job==IntPtr.Zero)throw new System.ComponentModel.Win32Exception();var limits=new Limits();limits.basic.flags=0x2000;int n=Marshal.SizeOf(limits);IntPtr data=Marshal.AllocHGlobal(n);try{Marshal.StructureToPtr(limits,data,false);if(!SetInformationJobObject(job,9,data,(uint)n))throw new System.ComponentModel.Win32Exception();}finally{Marshal.FreeHGlobal(data);}if(!AssignProcessToJobObject(job,Process.GetCurrentProcess().Handle))throw new System.ComponentModel.Win32Exception();}
 public static long[] Members(){IntPtr data=Marshal.AllocHGlobal(65536);try{uint needed;if(!QueryInformationJobObject(job,3,data,65536,out needed))throw new System.ComponentModel.Win32Exception();int n=Marshal.ReadInt32(data,4);long[] ids=new long[n];for(int i=0;i<n;i++)ids[i]=Marshal.ReadIntPtr(data,8+i*IntPtr.Size).ToInt64();return ids;}finally{Marshal.FreeHGlobal(data);}}
 public static IntPtr Lock(string path){var h=CreateFileW(path,0x80000000,0,IntPtr.Zero,3,0x80,IntPtr.Zero);if(h==new IntPtr(-1))throw new System.ComponentModel.Win32Exception();return h;}
 public static IntPtr Server(string path){var h=CreateNamedPipeW(path,3,0,1,4096,4096,1000,IntPtr.Zero);if(h==new IntPtr(-1))throw new System.ComponentModel.Win32Exception();return h;}
 public static IntPtr Client(string path){var h=CreateFileW(path,0xC0000000,0,IntPtr.Zero,3,0,IntPtr.Zero);if(h==new IntPtr(-1))throw new System.ComponentModel.Win32Exception();return h;}
 public static void Connected(IntPtr h){if(!ConnectNamedPipe(h,IntPtr.Zero)){int e=Marshal.GetLastWin32Error();if(e!=535)throw new System.ComponentModel.Win32Exception(e);}}
 public static uint Available(IntPtr h){uint n;if(!PeekNamedPipe(h,IntPtr.Zero,0,IntPtr.Zero,out n,IntPtr.Zero))throw new System.ComponentModel.Win32Exception();return n;}
}
'@
[RedactionFixture]::Own()
$server = [IntPtr]::Zero; $client = [IntPtr]::Zero; $lock = [IntPtr]::Zero
try {
  $lock = [RedactionFixture]::Lock($config.lock)
  $server = [RedactionFixture]::Server($config.pipe)
  $client = [RedactionFixture]::Client($config.pipe)
  [RedactionFixture]::Connected($server)
  [Console]::Out.WriteLine('{"ready":true}'); [Console]::Out.Flush()
  $wait = [Console]::In.ReadLineAsync()
  if (-not $wait.Wait(120000)) { throw 'fixture lifetime exceeded' }
  if ([RedactionFixture]::Available($server) -ne 0 -or [RedactionFixture]::Available($client) -ne 0) { throw 'unexpected pipe data' }
} finally {
  foreach ($h in @($client,$server,$lock)) { if ($h -ne [IntPtr]::Zero -and -not [RedactionFixture]::CloseHandle($h)) { throw 'fixture handle close failed' } }
  $remaining = @([RedactionFixture]::Members() | Where-Object { $_ -ne $PID })
  if ($remaining.Count -ne 0) { throw 'fixture job is not empty' }
  [Console]::Out.WriteLine('{"clean":true}'); [Console]::Out.Flush()
}
