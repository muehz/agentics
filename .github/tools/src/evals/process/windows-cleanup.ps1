$PSModuleAutoLoadingPreference = 'None'
$ErrorActionPreference = 'Stop'
$clock = [Diagnostics.Stopwatch]::StartNew()
$process = [IntPtr]::Zero
$job = [IntPtr]::Zero
$api = $null
$result = '{"status":"failed","code":"INVALID_INPUT"}'
function Fail([string]$code) { throw [InvalidOperationException]::new($code) }
try {
  $inputStream = [Console]::OpenStandardInput()
  $buffer = [byte[]]::new(4096)
  $count = 0
  while ($true) {
    $value = $inputStream.ReadByte()
    if ($value -eq -1 -or $value -eq 10) { break }
    if ($count -eq $buffer.Length) { Fail 'INVALID_INPUT' }
    $buffer[$count] = [byte]$value; $count++
  }
  [void][Reflection.Assembly]::Load('System.Web.Extensions, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35')
  $record = [Web.Script.Serialization.JavaScriptSerializer]::new().DeserializeObject([Text.UTF8Encoding]::new($false,$true).GetString($buffer,0,$count))
  if ($record -isnot [Collections.Generic.Dictionary[string,object]] -or $record.Count -ne 5) { Fail 'INVALID_INPUT' }
  foreach ($name in @('version','launcherPid','creationTime','jobHandle','timeoutMs')) { if (-not $record.ContainsKey($name)) { Fail 'INVALID_INPUT' } }
  $timeoutValue = $record['timeoutMs']
  if ($record['version'] -isnot [int] -or $record['version'] -ne 1 -or -not ($timeoutValue -is [int] -or $timeoutValue -is [long] -or $timeoutValue -is [double] -or $timeoutValue -is [decimal])) { Fail 'INVALID_INPUT' }
  $budget = [double]$timeoutValue
  if ([double]::IsNaN($budget) -or [double]::IsInfinity($budget) -or $budget -le 0) { Fail 'INVALID_INPUT' }
  foreach ($name in @('launcherPid','creationTime','jobHandle')) { if ($record[$name] -isnot [string] -or $record[$name] -cnotmatch '^(0|[1-9][0-9]*)$') { Fail 'INVALID_INPUT' } }
  $nativePid = [uint32]0; $createdExpected = [uint64]0; $handleValue = [uint64]0
  if (-not [uint32]::TryParse($record['launcherPid'],[ref]$nativePid) -or $nativePid -eq 0 -or -not [uint64]::TryParse($record['creationTime'],[ref]$createdExpected) -or -not [uint64]::TryParse($record['jobHandle'],[ref]$handleValue) -or $handleValue -eq 0) { Fail 'INVALID_INPUT' }
  if ([IntPtr]::Size -eq 4 -and $handleValue -gt [uint32]::MaxValue) { Fail 'INVALID_INPUT' }
  $sourceJob = if ([IntPtr]::Size -eq 8) { [IntPtr]([BitConverter]::ToInt64([BitConverter]::GetBytes($handleValue),0)) } else { [IntPtr]([BitConverter]::ToInt32([BitConverter]::GetBytes([uint32]$handleValue),0)) }
  $assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('AgenticsManagedCleanup'),[Reflection.Emit.AssemblyBuilderAccess]::Run)
  $module = $assembly.DefineDynamicModule('AgenticsManagedCleanup')
  $type = $module.DefineType('AgenticsManagedCleanupApi',[Reflection.TypeAttributes]'Public,Abstract,Sealed')
  $attributes = [Reflection.MethodAttributes]'Public,Static,PinvokeImpl'
  function Declare([string]$name,[Type]$return,[Type[]]$arguments) {
    $method = $type.DefinePInvokeMethod($name,'kernel32.dll',$attributes,[Reflection.CallingConventions]::Standard,$return,$arguments,[Runtime.InteropServices.CallingConvention]::Winapi,[Runtime.InteropServices.CharSet]::Unicode)
    $method.SetImplementationFlags($method.GetMethodImplementationFlags() -bor [Reflection.MethodImplAttributes]::PreserveSig)
  }
  Declare 'OpenProcess' ([IntPtr]) @([uint32],[bool],[uint32])
  Declare 'GetProcessId' ([uint32]) @([IntPtr])
  Declare 'GetProcessTimes' ([bool]) @([IntPtr],[long].MakeByRefType(),[long].MakeByRefType(),[long].MakeByRefType(),[long].MakeByRefType())
  Declare 'DuplicateHandle' ([bool]) @([IntPtr],[IntPtr],[IntPtr],[IntPtr].MakeByRefType(),[uint32],[bool],[uint32])
  Declare 'QueryInformationJobObject' ([bool]) @([IntPtr],[int],[IntPtr],[uint32],[uint32].MakeByRefType())
  Declare 'IsProcessInJob' ([bool]) @([IntPtr],[IntPtr],[bool].MakeByRefType())
  Declare 'TerminateJobObject' ([bool]) @([IntPtr],[uint32])
  Declare 'WaitForSingleObject' ([uint32]) @([IntPtr],[uint32])
  Declare 'CloseHandle' ([bool]) @([IntPtr])
  $api = $type.CreateType()
  function CheckDeadline { if ($clock.Elapsed.TotalMilliseconds -ge $budget) { Fail 'DEADLINE_EXCEEDED' } }
  function Active {
    $memory = [Runtime.InteropServices.Marshal]::AllocHGlobal(48)
    try {
      $needed = [uint32]0
      if (-not $api::QueryInformationJobObject($job,1,$memory,48,[ref]$needed)) { Fail 'INVALID_JOB' }
      return [Runtime.InteropServices.Marshal]::ReadInt32($memory,40)
    } finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($memory) }
  }
  CheckDeadline
  $process = $api::OpenProcess(0x00101040,$false,$nativePid)
  if ($process -eq [IntPtr]::Zero) { Fail 'PROCESS_UNAVAILABLE' }
  if ($api::GetProcessId($process) -ne $nativePid) { Fail 'IDENTITY_MISMATCH' }
  $created = [long]0; $exited = [long]0; $kernel = [long]0; $user = [long]0
  if (-not $api::GetProcessTimes($process,[ref]$created,[ref]$exited,[ref]$kernel,[ref]$user)) { Fail 'IDENTITY_UNAVAILABLE' }
  $actual = [BitConverter]::ToUInt64([BitConverter]::GetBytes($created),0)
  if ($actual -ne $createdExpected) { Fail 'IDENTITY_MISMATCH' }
  CheckDeadline
  $wait = $api::WaitForSingleObject($process,0)
  if ($wait -eq 0) { $result = '{"status":"already-exited"}' }
  else {
    if ($wait -ne 258) { Fail 'WAIT_FAILED' }
    if (-not $api::DuplicateHandle($process,$sourceJob,[IntPtr](-1),[ref]$job,0,$false,2)) {
      if ($api::WaitForSingleObject($process,0) -eq 0) { $result = '{"status":"already-exited"}' }
      else { Fail 'DUPLICATE_FAILED' }
    } else {
      $null = Active
      $member = $false
      if (-not $api::IsProcessInJob($process,$job,[ref]$member) -or -not $member) { Fail 'NOT_JOB_MEMBER' }
      CheckDeadline
      if (-not $api::TerminateJobObject($job,1)) { Fail 'TERMINATE_FAILED' }
      while ($true) {
        CheckDeadline
        $wait = $api::WaitForSingleObject($process,0)
        if ($wait -ne 0 -and $wait -ne 258) { Fail 'WAIT_FAILED' }
        if ($wait -eq 0 -and (Active) -eq 0) { break }
        [Threading.Thread]::Sleep([int][Math]::Min(10,[Math]::Max(1,$budget - $clock.Elapsed.TotalMilliseconds)))
      }
      $result = '{"status":"terminated"}'
    }
  }
} catch {
  $code = $_.Exception.Message
  if ($code -cnotmatch '^[A-Z_]{1,64}$') { $code = 'HELPER_FAILURE' }
  $result = '{"status":"failed","code":"' + $code + '"}'
} finally {
  if ($null -ne $api) {
    if ($job -ne [IntPtr]::Zero -and -not $api::CloseHandle($job)) { $result = '{"status":"failed","code":"CLOSE_FAILED"}' }
    if ($process -ne [IntPtr]::Zero -and -not $api::CloseHandle($process)) { $result = '{"status":"failed","code":"CLOSE_FAILED"}' }
  }
}
[Console]::WriteLine($result)
