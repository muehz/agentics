$ErrorActionPreference = 'Stop'
$name = New-Object System.Reflection.AssemblyName('AgenticsOuterSupervisorBootstrap')
$assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly($name,[Reflection.Emit.AssemblyBuilderAccess]::Run)
$module = $assembly.DefineDynamicModule('AgenticsOuterSupervisorBootstrap')
$type = $module.DefineType('AgenticsOuterSupervisorBootstrapApi',[Reflection.TypeAttributes]'Public,Abstract,Sealed')
$attrs = [Reflection.MethodAttributes]'Public,Static,PinvokeImpl'
function Declare([string]$n,[Type]$result,[Type[]]$arguments) {
  $method = $type.DefinePInvokeMethod($n,'kernel32.dll',$attrs,[Reflection.CallingConventions]::Standard,$result,$arguments,[Runtime.InteropServices.CallingConvention]::Winapi,[Runtime.InteropServices.CharSet]::Unicode)
  $method.SetImplementationFlags($method.GetMethodImplementationFlags() -bor [Reflection.MethodImplAttributes]::PreserveSig)
}
Declare 'CreateJobObjectW' ([IntPtr]) @([IntPtr],[string])
Declare 'SetInformationJobObject' ([bool]) @([IntPtr],[int],[IntPtr],[uint32])
Declare 'AssignProcessToJobObject' ([bool]) @([IntPtr],[IntPtr])
$api = $type.CreateType()
$bootstrap = $api::CreateJobObjectW([IntPtr]::Zero,$null)
if ($bootstrap -eq [IntPtr]::Zero) { throw 'bootstrap capability unavailable' }
$n = if ([IntPtr]::Size -eq 8) { 144 } else { 112 }
$limits = [Runtime.InteropServices.Marshal]::AllocHGlobal($n)
try {
  for ($i=0; $i -lt $n; $i++) { [Runtime.InteropServices.Marshal]::WriteByte($limits,$i,0) }
  [Runtime.InteropServices.Marshal]::WriteInt32($limits,16,0x2000)
  if (-not $api::SetInformationJobObject($bootstrap,9,$limits,[uint32]$n)) { throw 'bootstrap capability unavailable' }
  if (-not $api::AssignProcessToJobObject($bootstrap,[Diagnostics.Process]::GetCurrentProcess().Handle)) { throw 'bootstrap capability unavailable' }
} finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($limits) }

# All descendant compilation and worker operations occur after bootstrap ownership.
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false,$true)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class AgenticsFixtureJob {
 [StructLayout(LayoutKind.Sequential)] public struct Security {public int length;public IntPtr descriptor;public int inherit;}
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct Startup {public int cb; public string reserved,desktop,title;public int x,y,xsize,ysize,xcount,ycount,fill,flags;public short show,extra;public IntPtr reserved2,stdin,stdout,stderr;}
 [StructLayout(LayoutKind.Sequential)] public struct StartupEx {public Startup startup;public IntPtr attributes;}
 [StructLayout(LayoutKind.Sequential)] public struct Info {public IntPtr process,thread;public uint pid,tid;}
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateJobObjectW(IntPtr a,string n);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,IntPtr data,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int kind,IntPtr data,uint size,out uint needed);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool IsProcessInJob(IntPtr process,IntPtr job,out bool result);
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
 [DllImport("kernel32.dll",SetLastError=true)] static extern uint GetProcessId(IntPtr process);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetProcessTimes(IntPtr process,out long create,out long exit,out long kernel,out long user);
 [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint timeout);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint code);
 [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetHandleInformation(IntPtr handle,out uint flags);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle,uint mask,uint flags);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CreatePipe(out IntPtr read,out IntPtr write,ref Security security,uint size);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateFileW(string name,uint access,uint share,ref Security security,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcessW(string app,StringBuilder command,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref StartupEx startup,out Info info);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
 [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool ReadFile(IntPtr handle,byte[] buffer,uint count,out uint done,IntPtr overlapped);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool WriteFile(IntPtr handle,byte[] buffer,uint count,out uint done,IntPtr overlapped);
 static IntPtr job, childIn, childOut, process, thread;
 static readonly List<IntPtr> held = new List<IntPtr>();
 static readonly object outputLock = new object();
 static readonly Stream output = Console.OpenStandardOutput();
 static Thread reader;
 static string Escape(string text) {return text.Replace("\\","\\\\").Replace("\"","\\\"");}
 static Exception Fail(string what) {return new Exception(what+":"+Marshal.GetLastWin32Error());}
 public static void Emit(string line) {lock(outputLock){var b=Encoding.UTF8.GetBytes(line+"\n");output.Write(b,0,b.Length);output.Flush();}}
 public static string ReadLineBounded() {var line=new StringBuilder();int bytes=0;bool high=false;while(true){int v=Console.In.Read();if(v<0){if(line.Length==0)return null;throw new InvalidDataException();}if(v==10){if(high)throw new InvalidDataException();return line.ToString();}char c=(char)v;if(high){if(!Char.IsLowSurrogate(c))throw new InvalidDataException();high=false;}else if(Char.IsHighSurrogate(c)){bytes+=4;high=true;}else if(Char.IsLowSurrogate(c)){throw new InvalidDataException();}else if(c<0x80){bytes++;}else if(c<0x800){bytes+=2;}else{bytes+=3;}if(bytes>65536)throw new InvalidDataException();line.Append(c);}}
 static void Close(ref IntPtr h) {if(h!=IntPtr.Zero&&h!=new IntPtr(-1)){CloseHandle(h);h=IntPtr.Zero;}}
 public static void Start(string app,string command,string cwd,byte[] environment,bool failAssignment) {
  Security s=new Security();s.length=Marshal.SizeOf(typeof(Security));s.inherit=1;
  IntPtr inRead=IntPtr.Zero,inWrite=IntPtr.Zero,outRead=IntPtr.Zero,outWrite=IntPtr.Zero,nul=IntPtr.Zero,attributes=IntPtr.Zero,list=IntPtr.Zero,env=IntPtr.Zero;
  bool initialized=false,created=false,assigned=false;
  try {
   job=CreateJobObjectW(IntPtr.Zero,null);if(job==IntPtr.Zero)throw Fail("job");uint info;if(!GetHandleInformation(job,out info)||(info&1)!=0)throw new Exception("job-inherit");
   int n=IntPtr.Size==8?144:112;var limits=Marshal.AllocHGlobal(n);try{for(int i=0;i<n;i++)Marshal.WriteByte(limits,i,0);Marshal.WriteInt32(limits,16,0x2000);if(!SetInformationJobObject(job,9,limits,(uint)n))throw Fail("limit");}finally{Marshal.FreeHGlobal(limits);}
   if(!CreatePipe(out inRead,out inWrite,ref s,0)||!CreatePipe(out outRead,out outWrite,ref s,0))throw Fail("pipe");
   if(!SetHandleInformation(inWrite,1,0)||!SetHandleInformation(outRead,1,0))throw Fail("inherit");
   nul=CreateFileW("NUL",0x40000000,3,ref s,3,0x80,IntPtr.Zero);if(nul==new IntPtr(-1))throw Fail("nul");
   IntPtr size=IntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);if(size==IntPtr.Zero)throw Fail("attributes-size");
   attributes=Marshal.AllocHGlobal(size);if(!InitializeProcThreadAttributeList(attributes,1,0,ref size))throw Fail("attributes");initialized=true;
   list=Marshal.AllocHGlobal(3*IntPtr.Size);Marshal.WriteIntPtr(list,0,inRead);Marshal.WriteIntPtr(list,IntPtr.Size,outWrite);Marshal.WriteIntPtr(list,2*IntPtr.Size,nul);
   if(!UpdateProcThreadAttribute(attributes,0,new IntPtr(0x00020002),list,new IntPtr(3*IntPtr.Size),IntPtr.Zero,IntPtr.Zero))throw Fail("handle-list");
   env=Marshal.AllocHGlobal(environment.Length);Marshal.Copy(environment,0,env,environment.Length);
   StartupEx startup=new StartupEx();startup.startup.cb=Marshal.SizeOf(typeof(StartupEx));startup.startup.flags=0x100;startup.startup.stdin=inRead;startup.startup.stdout=outWrite;startup.startup.stderr=nul;startup.attributes=attributes;
   Info pi;if(!CreateProcessW(app,new StringBuilder(command),IntPtr.Zero,IntPtr.Zero,true,0x08080404,env,cwd,ref startup,out pi))throw Fail("create");
   created=true;process=pi.process;thread=pi.thread;
   if(failAssignment)throw new Exception("INJECTED_PRE_ASSIGNMENT");
   if(!AssignProcessToJobObject(job,process))throw Fail("assign");assigned=true;
   if(ResumeThread(thread)==uint.MaxValue)throw Fail("resume");
   Close(ref inRead);Close(ref outWrite);Close(ref nul);childIn=inWrite;inWrite=IntPtr.Zero;childOut=outRead;outRead=IntPtr.Zero;
  } catch {
   if(created&&!assigned){TerminateProcess(process,70);WaitForSingleObject(process,5000);}
   throw;
  } finally {
   Close(ref inRead);Close(ref inWrite);Close(ref outRead);Close(ref outWrite);Close(ref nul);
   if(initialized)DeleteProcThreadAttributeList(attributes);if(attributes!=IntPtr.Zero)Marshal.FreeHGlobal(attributes);if(list!=IntPtr.Zero)Marshal.FreeHGlobal(list);if(env!=IntPtr.Zero)Marshal.FreeHGlobal(env);
  }
 }
 public static void StartRelay() {reader=new Thread(Relay);reader.IsBackground=true;reader.Start();}
 static void Relay() {var b=new byte[16000];try{while(true){uint n;if(!ReadFile(childOut,b,(uint)b.Length,out n,IntPtr.Zero)||n==0)break;Emit("{\"kind\":\"data\",\"payload\":{\"op\":\"bytes\",\"value\":\""+Convert.ToBase64String(b,0,(int)n)+"\"}}");}}catch{}finally{try{Emit("{\"kind\":\"data\",\"payload\":{\"op\":\"eof\"}}");}catch{}}}
 public static bool Write(byte[] data) {if(childIn==IntPtr.Zero)return false;int offset=0;while(offset<data.Length){var rest=new byte[data.Length-offset];Buffer.BlockCopy(data,offset,rest,0,rest.Length);uint done;if(!WriteFile(childIn,rest,(uint)rest.Length,out done,IntPtr.Zero)||done==0)return false;offset+=(int)done;}return true;}
 static List<uint> MemberPids() {
  var buffer = Marshal.AllocHGlobal(65536);
  try {
   uint needed;
   if (!QueryInformationJobObject(job,3,buffer,65536,out needed)) throw Fail("membership");
   int count = Marshal.ReadInt32(buffer,4);
   var pids = new List<uint>(count);
   for (int i=0; i<count; i++)
    pids.Add(unchecked((uint)Marshal.ReadIntPtr(buffer,8+i*IntPtr.Size).ToInt64()));
   return pids;
  } finally { Marshal.FreeHGlobal(buffer); }
 }
 public static string Snapshot(bool injectExitedMember) {
  var pids = MemberPids();
  var rows = new List<string>();
  // The fault adds a stale PID before the real members, which must still be observed.
  if (injectExitedMember) pids.Insert(0,0xfffffffcu);
  foreach (uint pid in pids) {
   IntPtr handle = OpenProcess(0x00101000,false,pid);
   if (handle == IntPtr.Zero) {
    // A member can exit between enumeration and OpenProcess. Confirm its
    // absence without discarding the other identities in the first list.
    int error = Marshal.GetLastWin32Error();
    if (error == 87 && pid != 0 && !MemberPids().Contains(pid)) continue;
    throw new Exception("open-member:"+error);
   }
   try {
    bool member;
    if (!IsProcessInJob(handle,job,out member) || !member || GetProcessId(handle) != pid)
     throw new Exception("identity");
    uint wait = WaitForSingleObject(handle,0);
    // The enumerated member can exit before its exact handle is polled.
    if (wait == 0) continue;
    long created, exited, kernel, user;
    if (wait != 258 || !GetProcessTimes(handle,out created,out exited,out kernel,out user))
     throw new Exception("identity");
    rows.Add("{\"pid\":"+pid+",\"creationTime\":\""+unchecked((ulong)created).ToString(System.Globalization.CultureInfo.InvariantCulture)+"\"}");
    held.Add(handle);
    handle = IntPtr.Zero;
   } finally { Close(ref handle); }
  }
  return "["+String.Join(",",rows.ToArray())+"]";
 }
 public static bool Stop(int waitMs) {if(job==IntPtr.Zero){Close(ref thread);Close(ref process);return true;}bool terminated=TerminateJobObject(job,70);Close(ref childIn);Close(ref childOut);var end=Environment.TickCount+Math.Max(waitMs,0);bool empty=false;var b=Marshal.AllocHGlobal(65536);try{do{uint needed;if(!QueryInformationJobObject(job,3,b,65536,out needed))break;if(Marshal.ReadInt32(b,4)==0){empty=true;break;}Thread.Sleep(10);}while(unchecked(end-Environment.TickCount)>0);}finally{Marshal.FreeHGlobal(b);}foreach(var h in held){int left=Math.Max(0,unchecked(end-Environment.TickCount));if(WaitForSingleObject(h,(uint)left)!=0)empty=false;CloseHandle(h);}held.Clear();Close(ref thread);Close(ref process);Close(ref job);return terminated&&empty;}
}
'@
$cleanupDone = $false
try {
  $source = [AgenticsFixtureJob]::ReadLineBounded()
  if ($null -eq $source) { throw 'missing configuration' }
  $configuration = ConvertFrom-Json -InputObject $source
  [AgenticsFixtureJob]::Start([string]$configuration.command,[string]$configuration.commandLine,[string]$configuration.cwd,[Convert]::FromBase64String([string]$configuration.env),([string]$configuration.fault -eq 'pre-assignment'))
  [AgenticsFixtureJob]::Emit('{"kind":"ready","version":1}')
  [AgenticsFixtureJob]::StartRelay()
  if ([string]$configuration.fault -eq 'pre-registration') { [AgenticsFixtureJob]::Emit('{"kind":"data","payload":{"op":"fault","code":"INJECTED_PRE_REGISTRATION"}}') }
  while ($true) {
    try { $line = [AgenticsFixtureJob]::ReadLineBounded() } catch { break }
    if ($null -eq $line) { break }
    try { $item = ConvertFrom-Json -InputObject $line } catch { break }
    if ($item.kind -ne 'data') { break }
    if ($item.payload.op -eq 'write') {
      $ok = [AgenticsFixtureJob]::Write([Convert]::FromBase64String([string]$item.payload.bytes))
      [AgenticsFixtureJob]::Emit(('{"kind":"data","payload":{"op":"write-result","id":' + [int]$item.payload.id + ',"ok":' + $ok.ToString().ToLowerInvariant() + '}}'))
    } elseif ($item.payload.op -eq 'snapshot') {
      try { $members = [AgenticsFixtureJob]::Snapshot([string]$configuration.fault -eq 'exited-member'); [AgenticsFixtureJob]::Emit(('{"kind":"data","payload":{"op":"snapshot-result","id":' + [int]$item.payload.id + ',"members":' + $members + '}}')) }
      catch { [AgenticsFixtureJob]::Emit(('{"kind":"data","payload":{"op":"snapshot-result","id":' + [int]$item.payload.id + ',"error":true}}')) }
    } elseif ($item.payload.op -eq 'stop') {
      $empty = [AgenticsFixtureJob]::Stop([int]$item.payload.waitMs)
      $cleanupDone = $true
      [AgenticsFixtureJob]::Emit(('{"kind":"data","payload":{"op":"cleanup","empty":' + $empty.ToString().ToLowerInvariant() + '}}'))
      exit 0
    } else { break }
  }
} catch {
  $label = if ($_.Exception.Message -match 'INJECTED_PRE_ASSIGNMENT') { 'INJECTED_PRE_ASSIGNMENT' } else { 'STARTUP_FAILURE' }
  [AgenticsFixtureJob]::Emit(('{"kind":"startup-error","code":"' + $label + '"}'))
  $empty = [AgenticsFixtureJob]::Stop(5000)
  $cleanupDone = $true
  [AgenticsFixtureJob]::Emit(('{"kind":"data","payload":{"op":"cleanup","empty":' + $empty.ToString().ToLowerInvariant() + '}}'))
} finally {
  if (-not $cleanupDone) {
    try { [void][AgenticsFixtureJob]::Stop(0) } catch {}
  }
}
