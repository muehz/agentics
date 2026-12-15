$PSModuleAutoLoadingPreference = 'None'
$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
$status = $env:AGENTICS_LAUNCH_STATUS
$stage = 'read launch metadata'
try {
  [void][Reflection.Assembly]::Load('System.Web.Extensions, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35')
  $json = [Web.Script.Serialization.JavaScriptSerializer]::new()
  $json.MaxJsonLength = [int]::MaxValue
  $launchPath = [IO.Path]::Combine($status,'launch.json')
  $description = $json.DeserializeObject([IO.File]::ReadAllText($launchPath,[Text.Encoding]::UTF8))
  if ($description -isnot [Collections.Generic.Dictionary[string,object]]) { throw 'invalid launch metadata' }
  $stage = 'delete launch metadata'
  [IO.File]::Delete($launchPath)
  if ([IO.File]::Exists($launchPath)) { throw 'metadata remains' }
  $stage = 'create job'
  $name = [Reflection.AssemblyName]::new('AgenticsManagedJobBootstrap')
  $assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly($name,[Reflection.Emit.AssemblyBuilderAccess]::Run)
  $module = $assembly.DefineDynamicModule('AgenticsManagedJobBootstrap')
  $type = $module.DefineType('AgenticsManagedJobBootstrapApi',[Reflection.TypeAttributes]'Public,Abstract,Sealed')
  $attributes = [Reflection.MethodAttributes]'Public,Static,PinvokeImpl'
  function Declare([string]$name,[Type]$result,[Type[]]$arguments) {
    $method = $type.DefinePInvokeMethod($name,'kernel32.dll',$attributes,[Reflection.CallingConventions]::Standard,$result,$arguments,[Runtime.InteropServices.CallingConvention]::Winapi,[Runtime.InteropServices.CharSet]::Unicode)
    $method.SetImplementationFlags($method.GetMethodImplementationFlags() -bor [Reflection.MethodImplAttributes]::PreserveSig)
  }
  Declare 'CreateJobObjectW' ([IntPtr]) @([IntPtr],[string])
  Declare 'SetInformationJobObject' ([bool]) @([IntPtr],[int],[IntPtr],[uint32])
  Declare 'AssignProcessToJobObject' ([bool]) @([IntPtr],[IntPtr])
  Declare 'GetHandleInformation' ([bool]) @([IntPtr],[uint32].MakeByRefType())
  Declare 'GetProcessTimes' ([bool]) @([IntPtr],[long].MakeByRefType(),[long].MakeByRefType(),[long].MakeByRefType(),[long].MakeByRefType())
  $api = $type.CreateType()
  $job = $api::CreateJobObjectW([IntPtr]::Zero,$null)
  if ($job -eq [IntPtr]::Zero) { throw 'cannot create job' }
  $flags = [uint32]0
  if (-not $api::GetHandleInformation($job,[ref]$flags) -or ($flags -band 1) -ne 0) { throw 'job is inheritable' }
  $size = if ([IntPtr]::Size -eq 8) { 144 } else { 112 }
  $limits = [Runtime.InteropServices.Marshal]::AllocHGlobal($size)
  try {
    for ($i=0; $i -lt $size; $i++) { [Runtime.InteropServices.Marshal]::WriteByte($limits,$i,0) }
    [Runtime.InteropServices.Marshal]::WriteInt32($limits,16,0x2000)
    if (-not $api::SetInformationJobObject($job,9,$limits,[uint32]$size)) { throw 'cannot configure job' }
    if (-not $api::AssignProcessToJobObject($job,[IntPtr](-1))) { throw 'cannot join job' }
  } finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($limits) }

  $created = [long]0; $exited = [long]0; $kernel = [long]0; $user = [long]0
  $currentPid = [Diagnostics.Process]::GetCurrentProcess().Id
  if (-not $api::GetProcessTimes([IntPtr](-1),[ref]$created,[ref]$exited,[ref]$kernel,[ref]$user)) { throw 'cannot read launcher identity' }
  $createdText = [BitConverter]::ToUInt64([BitConverter]::GetBytes($created),0).ToString([Globalization.CultureInfo]::InvariantCulture)
  $handleText = if ([IntPtr]::Size -eq 8) { [BitConverter]::ToUInt64([BitConverter]::GetBytes($job.ToInt64()),0).ToString([Globalization.CultureInfo]::InvariantCulture) } else { [BitConverter]::ToUInt32([BitConverter]::GetBytes($job.ToInt32()),0).ToString([Globalization.CultureInfo]::InvariantCulture) }
  $metadata = '{"version":1,"launcherPid":"' + $currentPid.ToString([Globalization.CultureInfo]::InvariantCulture) + '","creationTime":"' + $createdText + '","jobHandle":"' + $handleText + '"}'
  $pending = [IO.Path]::Combine($status,'job.json.tmp')
  $stream = [IO.File]::Open($pending,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try { $bytes = [Text.Encoding]::UTF8.GetBytes($metadata); $stream.Write($bytes,0,$bytes.Length); $stream.Flush() } finally { $stream.Dispose() }
  [IO.File]::Move($pending,[IO.Path]::Combine($status,'job.json'))

  $stage = 'await readiness'
  $startupClock = [Diagnostics.Stopwatch]::StartNew()
  $startupLimit = [int]$description['readyTimeoutMs']
  if ($startupLimit -le 0) { throw 'invalid readiness deadline' }
  $readyPath = [IO.Path]::Combine($status,'ready')
  while (-not [IO.File]::Exists($readyPath)) {
    if ($startupClock.ElapsedMilliseconds -ge $startupLimit) { throw 'readiness deadline exceeded' }
    [Threading.Thread]::Sleep(10)
  }
  $reader = [IO.File]::Open($readyPath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]'Read,Delete')
  try {
    if ($reader.Length -gt 1024) { throw 'readiness record too large' }
    $buffer = [byte[]]::new([int]$reader.Length)
    $offset = 0
    while ($offset -lt $buffer.Length) {
      $count = $reader.Read($buffer,$offset,$buffer.Length-$offset)
      if ($count -eq 0) { throw 'truncated readiness record' }
      $offset += $count
    }
    $ready = $json.DeserializeObject([Text.UTF8Encoding]::new($false,$true).GetString($buffer))
  } finally { $reader.Dispose(); [IO.File]::Delete($readyPath) }
  $expectedPid = $currentPid.ToString([Globalization.CultureInfo]::InvariantCulture)
  # Removing this check permits an unverified readiness record to release target code.
  if ($ready -isnot [Collections.Generic.Dictionary[string,object]] -or
      $ready.Count -ne 3 -or
      -not $ready.ContainsKey('version') -or
      -not $ready.ContainsKey('launcherPid') -or
      -not $ready.ContainsKey('creationTime') -or
      ($ready['version'] -isnot [int] -and $ready['version'] -isnot [long]) -or $ready['version'] -ne 1 -or
      $ready['launcherPid'] -isnot [string] -or $ready['launcherPid'] -cne $expectedPid -or
      $ready['creationTime'] -isnot [string] -or $ready['creationTime'] -cne $createdText) { throw 'readiness identity mismatch' }
  if ($startupClock.ElapsedMilliseconds -ge $startupLimit) { throw 'readiness deadline exceeded' }

  # Bind the target bridge here without spawning a compiler inside the Job.
  $stage = 'bind target operations'
  $type = $module.DefineType('AgenticsManagedWindowsTargetApi',[Reflection.TypeAttributes]'Public,Abstract,Sealed')
  $import = [Runtime.InteropServices.DllImportAttribute]
  $importConstructor = $import.GetConstructor([Type[]]@([string]))
  $importFields = [Reflection.FieldInfo[]]@(
    $import.GetField('EntryPoint'),
    $import.GetField('CharSet'),
    $import.GetField('CallingConvention'),
    $import.GetField('ExactSpelling'),
    $import.GetField('SetLastError')
  )
  function DeclareTarget([string]$entry,[Type]$result,[Type[]]$parameters) {
    $method = $type.DefineMethod($entry,$attributes,$result,$parameters)
    $importValues = [object[]]@(
      $entry,
      [Runtime.InteropServices.CharSet]::Unicode,
      [Runtime.InteropServices.CallingConvention]::Winapi,
      $true,
      $true
    )
    $binding = [Reflection.Emit.CustomAttributeBuilder]::new(
      $importConstructor,[object[]]@('kernel32.dll'),$importFields,$importValues
    )
    $method.SetCustomAttribute($binding)
    $method.SetImplementationFlags($method.GetMethodImplementationFlags() -bor [Reflection.MethodImplAttributes]::PreserveSig)
  }
  DeclareTarget 'CreateProcessW' ([bool]) @([string],[IntPtr],[IntPtr],[IntPtr],[bool],[uint32],[IntPtr],[string],[IntPtr],[IntPtr])
  DeclareTarget 'GetStdHandle' ([IntPtr]) @([int])
  DeclareTarget 'DuplicateHandle' ([bool]) @([IntPtr],[IntPtr],[IntPtr],[IntPtr].MakeByRefType(),[uint32],[bool],[uint32])
  DeclareTarget 'InitializeProcThreadAttributeList' ([bool]) @([IntPtr],[uint32],[uint32],[UIntPtr].MakeByRefType())
  DeclareTarget 'UpdateProcThreadAttribute' ([bool]) @([IntPtr],[uint32],[UIntPtr],[IntPtr],[UIntPtr],[IntPtr],[IntPtr])
  DeclareTarget 'DeleteProcThreadAttributeList' ([void]) @([IntPtr])
  DeclareTarget 'IsProcessInJob' ([bool]) @([IntPtr],[IntPtr],[bool].MakeByRefType())
  DeclareTarget 'GetProcessTimes' ([bool]) @([IntPtr],[long].MakeByRefType(),[long].MakeByRefType(),[long].MakeByRefType(),[long].MakeByRefType())
  DeclareTarget 'ResumeThread' ([uint32]) @([IntPtr])
  DeclareTarget 'WaitForSingleObject' ([uint32]) @([IntPtr],[uint32])
  DeclareTarget 'GetExitCodeProcess' ([bool]) @([IntPtr],[uint32].MakeByRefType())
  DeclareTarget 'CloseHandle' ([bool]) @([IntPtr])
  $targetApi = $type.CreateType()

  function Copy-StandardHandle([IntPtr]$source) {
    if ($source -eq [IntPtr]::Zero -or $source -eq [IntPtr](-1)) { throw 'standard handle unavailable' }
    $copy = [IntPtr]::Zero
    $self = [IntPtr](-1)
    # DUPLICATE_SAME_ACCESS on an inheritable copy leaves the borrowed handle untouched.
    if (-not $targetApi::DuplicateHandle($self,$source,$self,[ref]$copy,0,$true,2)) {
      throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    return $copy
  }

  function Publish-TargetRecord([string]$name,[string]$text) {
    $pending = [IO.Path]::Combine($status,($name + '.tmp'))
    $stream = [IO.File]::Open($pending,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try {
      $bytes = [Text.Encoding]::UTF8.GetBytes($text)
      $stream.Write($bytes,0,$bytes.Length)
      $stream.Flush($true)
    } finally { $stream.Dispose() }
    [IO.File]::Move($pending,[IO.Path]::Combine($status,$name))
  }

  function Read-TargetAcknowledgement([string]$path) {
    $stream = [IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]'Read,Delete')
    try {
      $buffer = [byte[]]::new(1025)
      $offset = 0
      while ($offset -lt $buffer.Length) {
        $count = $stream.Read($buffer,$offset,$buffer.Length-$offset)
        if ($count -eq 0) { break }
        $offset += $count
      }
      if ($offset -gt 1024) { throw 'target acknowledgement too large' }
      return [Text.UTF8Encoding]::new($false,$true).GetString($buffer,0,$offset)
    } finally { $stream.Dispose() }
  }

  $stage = 'create target'
  $pointerSize = [IntPtr]::Size
  # STARTUPINFOW's pointer fields align to the native pointer width.
  $startupSize = if ($pointerSize -eq 8) { 104 } else { 68 }
  $extendedStartupSize = $startupSize + $pointerSize
  $flagsOffset = if ($pointerSize -eq 8) { 60 } else { 44 }
  $standardOffset = if ($pointerSize -eq 8) { 80 } else { 56 }
  $processSize = 2 * $pointerSize + 8
  # CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED.
  $creationFlags = [uint32]0x08000404
  $targetIn = [IntPtr]::Zero
  $targetOut = [IntPtr]::Zero
  $targetErr = [IntPtr]::Zero
  $targetProcess = [IntPtr]::Zero
  $targetThread = [IntPtr]::Zero
  $startupInfo = [IntPtr]::Zero
  $processInfo = [IntPtr]::Zero
  $environmentBlock = [IntPtr]::Zero
  $commandLine = [IntPtr]::Zero
  $attributeList = [IntPtr]::Zero
  $attributeListReady = $false
  $handleList = [IntPtr]::Zero
  try {
    if ($startupClock.ElapsedMilliseconds -ge $startupLimit) { throw 'startup deadline exceeded' }
    $sourceIn = $targetApi::GetStdHandle(-10)
    $sourceOut = $targetApi::GetStdHandle(-11)
    $sourceErr = $targetApi::GetStdHandle(-12)
    # Duplicate the borrowed standard handles.
    $targetIn = Copy-StandardHandle $sourceIn
    $targetOut = Copy-StandardHandle $sourceOut
    $targetErr = Copy-StandardHandle $sourceErr
    $startupInfo = [Runtime.InteropServices.Marshal]::AllocHGlobal($extendedStartupSize)
    $processInfo = [Runtime.InteropServices.Marshal]::AllocHGlobal($processSize)
    [Runtime.InteropServices.Marshal]::Copy([byte[]]::new($extendedStartupSize),0,$startupInfo,$extendedStartupSize)
    [Runtime.InteropServices.Marshal]::Copy([byte[]]::new($processSize),0,$processInfo,$processSize)
    [Runtime.InteropServices.Marshal]::WriteInt32($startupInfo,0,$startupSize)
    [Runtime.InteropServices.Marshal]::WriteInt32($startupInfo,$flagsOffset,0x101)
    [Runtime.InteropServices.Marshal]::WriteIntPtr($startupInfo,$standardOffset,$targetIn)
    [Runtime.InteropServices.Marshal]::WriteIntPtr($startupInfo,$standardOffset+$pointerSize,$targetOut)
    [Runtime.InteropServices.Marshal]::WriteIntPtr($startupInfo,$standardOffset+2*$pointerSize,$targetErr)
    $nul = [string][char]0
    $environment = [string]::Join($nul,[string[]]$description['environment']) + $nul
    $environmentBlock = [Runtime.InteropServices.Marshal]::StringToHGlobalUni($environment)
    $commandLine = [Runtime.InteropServices.Marshal]::StringToHGlobalUni([string]$description['commandLine'])

    $stage = 'configure target inheritance'
    $handleListSize = 3 * $pointerSize
    $handleList = [Runtime.InteropServices.Marshal]::AllocHGlobal($handleListSize)
    [Runtime.InteropServices.Marshal]::WriteIntPtr($handleList,0,$targetIn)
    [Runtime.InteropServices.Marshal]::WriteIntPtr($handleList,$pointerSize,$targetOut)
    [Runtime.InteropServices.Marshal]::WriteIntPtr($handleList,2*$pointerSize,$targetErr)
    $attributeSize = [UIntPtr]::Zero
    # The null sizing call returns ERROR_INSUFFICIENT_BUFFER and the required allocation size.
    if ($targetApi::InitializeProcThreadAttributeList([IntPtr]::Zero,1,0,[ref]$attributeSize) -or
        [Runtime.InteropServices.Marshal]::GetLastWin32Error() -ne 122) { throw 'cannot size process attributes' }
    $attributeBytes = $attributeSize.ToUInt64()
    if ($attributeBytes -eq 0 -or $attributeBytes -gt [int]::MaxValue) { throw 'invalid process attribute size' }
    $attributeList = [Runtime.InteropServices.Marshal]::AllocHGlobal([int]$attributeBytes)
    if (-not $targetApi::InitializeProcThreadAttributeList($attributeList,1,0,[ref]$attributeSize)) {
      throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    $attributeListReady = $true
    # PROC_THREAD_ATTRIBUTE_HANDLE_LIST limits bInheritHandles to these three owned copies.
    if (-not $targetApi::UpdateProcThreadAttribute($attributeList,0,[UIntPtr]::new([uint32]0x00020002),$handleList,[UIntPtr]::new([uint32]$handleListSize),[IntPtr]::Zero,[IntPtr]::Zero)) {
      throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    [Runtime.InteropServices.Marshal]::WriteInt32($startupInfo,0,$extendedStartupSize)
    [Runtime.InteropServices.Marshal]::WriteIntPtr($startupInfo,$startupSize,$attributeList)
    $creationFlags = $creationFlags -bor 0x00080000 # EXTENDED_STARTUPINFO_PRESENT

    $stage = 'create target'
    # Native target creation uses the prepared startup record.
    if (-not $targetApi::CreateProcessW([string]$description['application'],$commandLine,[IntPtr]::Zero,[IntPtr]::Zero,$true,$creationFlags,$environmentBlock,[string]$description['cwd'],$startupInfo,$processInfo)) {
      throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    $targetProcess = [Runtime.InteropServices.Marshal]::ReadIntPtr($processInfo,0)
    $targetThread = [Runtime.InteropServices.Marshal]::ReadIntPtr($processInfo,$pointerSize)
    $signedPid = [Runtime.InteropServices.Marshal]::ReadInt32($processInfo,2*$pointerSize)
    $targetPid = [BitConverter]::ToUInt32([BitConverter]::GetBytes($signedPid),0).ToString([Globalization.CultureInfo]::InvariantCulture)
    $member = $false
    if (-not $targetApi::IsProcessInJob($targetProcess,$job,[ref]$member) -or -not $member) { throw 'target Job membership mismatch' }
    $targetCreated = [long]0; $targetExited = [long]0; $targetKernel = [long]0; $targetUser = [long]0
    if (-not $targetApi::GetProcessTimes($targetProcess,[ref]$targetCreated,[ref]$targetExited,[ref]$targetKernel,[ref]$targetUser)) {
      throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    $targetCreatedText = [BitConverter]::ToUInt64([BitConverter]::GetBytes($targetCreated),0).ToString([Globalization.CultureInfo]::InvariantCulture)
    $targetHandleText = if ($pointerSize -eq 8) {
      [BitConverter]::ToUInt64([BitConverter]::GetBytes($targetProcess.ToInt64()),0).ToString([Globalization.CultureInfo]::InvariantCulture)
    } else {
      [BitConverter]::ToUInt32([BitConverter]::GetBytes($targetProcess.ToInt32()),0).ToString([Globalization.CultureInfo]::InvariantCulture)
    }
    $targetIdentity = '{"version":1,"pid":"' + $targetPid + '","creationTime":"' + $targetCreatedText + '"'
    Publish-TargetRecord 'target.json' ($targetIdentity + ',"processHandle":"' + $targetHandleText + '"}')
    Publish-TargetRecord 'pid' $targetPid
    if ($startupClock.ElapsedMilliseconds -ge $startupLimit) { throw 'startup deadline exceeded' }
    if ($targetApi::ResumeThread($targetThread) -eq [uint32]::MaxValue) {
      throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }

    # The original process handle remains valid even if the target exits here.
    $targetReadyPath = [IO.Path]::Combine($status,'target.ready')
    while (-not [IO.File]::Exists($targetReadyPath)) {
      if ($startupClock.ElapsedMilliseconds -ge $startupLimit) { throw 'target acknowledgement deadline exceeded' }
      [Threading.Thread]::Sleep(10)
    }
    if ((Read-TargetAcknowledgement $targetReadyPath) -cne ($targetIdentity + '}')) { throw 'target acknowledgement identity mismatch' }
    if ($startupClock.ElapsedMilliseconds -ge $startupLimit) { throw 'target acknowledgement deadline exceeded' }
    [IO.File]::Move($targetReadyPath,[IO.Path]::Combine($status,'target.accepted'))
    if ($targetApi::WaitForSingleObject($targetProcess,[uint32]::MaxValue) -ne 0) {
      throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    $targetCode = [uint32]0
    if (-not $targetApi::GetExitCodeProcess($targetProcess,[ref]$targetCode)) {
      throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    $code = [BitConverter]::ToInt32([BitConverter]::GetBytes($targetCode),0)
  } finally {
    $closeError = $null
    foreach ($handle in @($targetThread,$targetProcess)) {
      try {
        if ($handle -ne [IntPtr]::Zero -and -not $targetApi::CloseHandle($handle)) {
          throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
        }
      } catch { if ($null -eq $closeError) { $closeError = $_.Exception } }
    }
    if ($attributeListReady) {
      try { $targetApi::DeleteProcThreadAttributeList($attributeList) }
      catch { if ($null -eq $closeError) { $closeError = $_.Exception } }
    }
    foreach ($pointer in @($attributeList,$handleList,$commandLine,$environmentBlock,$processInfo,$startupInfo)) {
      try {
        if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::FreeHGlobal($pointer) }
      } catch { if ($null -eq $closeError) { $closeError = $_.Exception } }
    }
    foreach ($handle in @($targetErr,$targetOut,$targetIn)) {
      try {
        if ($handle -ne [IntPtr]::Zero -and -not $targetApi::CloseHandle($handle)) {
          throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
        }
      } catch { if ($null -eq $closeError) { $closeError = $_.Exception } }
    }
    if ($null -ne $closeError) { throw $closeError }
  }
  # Process exit closes the self-owned Job. Closing it explicitly here would kill
  # this launcher before its target's exit code reaches the engine.
  exit $code
} catch {
  try { [IO.File]::WriteAllText([IO.Path]::Combine($status,'error.txt'),('launcher ' + $stage + ' failed')) } catch {}
  exit 125
}
