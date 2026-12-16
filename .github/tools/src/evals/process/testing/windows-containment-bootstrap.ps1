$PSModuleAutoLoadingPreference = 'None'
$ErrorActionPreference = 'Stop'
[void][Reflection.Assembly]::Load('System.Web.Extensions, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35')
$json = [Web.Script.Serialization.JavaScriptSerializer]::new()
$json.MaxJsonLength = [int]::MaxValue
$assemblyName = [Reflection.AssemblyName]::new('AgenticsPromptOracleJob')
$assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly($assemblyName,[Reflection.Emit.AssemblyBuilderAccess]::Run)
$module = $assembly.DefineDynamicModule('AgenticsPromptOracleJob')
$type = $module.DefineType('AgenticsPromptOracleJobApi',[Reflection.TypeAttributes]'Public,Abstract,Sealed')
$attributes = [Reflection.MethodAttributes]'Public,Static,PinvokeImpl'
function Declare([string]$name,[Type]$result,[Type[]]$arguments) {
  $method = $type.DefinePInvokeMethod($name,'kernel32.dll',$attributes,[Reflection.CallingConventions]::Standard,$result,$arguments,[Runtime.InteropServices.CallingConvention]::Winapi,[Runtime.InteropServices.CharSet]::Unicode)
  $method.SetImplementationFlags($method.GetMethodImplementationFlags() -bor [Reflection.MethodImplAttributes]::PreserveSig)
}
Declare 'CreateJobObjectW' ([IntPtr]) @([IntPtr],[string])
Declare 'SetInformationJobObject' ([bool]) @([IntPtr],[int],[IntPtr],[uint32])
Declare 'AssignProcessToJobObject' ([bool]) @([IntPtr],[IntPtr])
Declare 'QueryInformationJobObject' ([bool]) @([IntPtr],[int],[IntPtr],[uint32],[uint32].MakeByRefType())
Declare 'OpenProcess' ([IntPtr]) @([uint32],[bool],[uint32])
Declare 'IsProcessInJob' ([bool]) @([IntPtr],[IntPtr],[bool].MakeByRefType())
Declare 'GetProcessTimes' ([bool]) @([IntPtr],[IntPtr],[IntPtr],[IntPtr],[IntPtr])
Declare 'WaitForSingleObject' ([uint32]) @([IntPtr],[uint32])
Declare 'CloseHandle' ([bool]) @([IntPtr])
$api = $type.CreateType()
$job = $api::CreateJobObjectW([IntPtr]::Zero,$null)
if ($job -eq [IntPtr]::Zero) { throw 'cannot create job' }
$size = if ([IntPtr]::Size -eq 8) { 144 } else { 112 }
$limits = [Runtime.InteropServices.Marshal]::AllocHGlobal($size)
try {
  for ($i=0; $i -lt $size; $i++) { [Runtime.InteropServices.Marshal]::WriteByte($limits,$i,0) }
  [Runtime.InteropServices.Marshal]::WriteInt32($limits,16,0x2000)
  if (-not $api::SetInformationJobObject($job,9,$limits,[uint32]$size)) { throw 'cannot configure job' }
  if (-not $api::AssignProcessToJobObject($job,[Diagnostics.Process]::GetCurrentProcess().Handle)) { throw 'cannot join job' }
} finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($limits) }
$psi = [Diagnostics.ProcessStartInfo]::new()
$psi.FileName = $env:AGENTICS_STDIN_ORACLE_NODE
$psi.Arguments = '"' + $env:AGENTICS_STDIN_ORACLE_RUNNER + '" "' + $env:AGENTICS_STDIN_ORACLE_SOURCE + '" "' + $env:AGENTICS_STDIN_ORACLE_OUTPUT + '"'
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.StandardOutputEncoding = [Text.Encoding]::UTF8
$psi.StandardErrorEncoding = [Text.Encoding]::UTF8
$child = [Diagnostics.Process]::Start($psi)
$stdoutTask = $child.StandardOutput.ReadToEndAsync()
$stderrTask = $child.StandardError.ReadToEndAsync()
[Console]::WriteLine("ORACLE_RUNNER_PID=$($child.Id)")
[Console]::Out.Flush()
$processHandle = $child.Handle
$witnessRequest = [IO.Path]::Combine($env:AGENTICS_STDIN_ORACLE_OUTPUT,'precleanup-request.json')
$witnessResponse = [IO.Path]::Combine($env:AGENTICS_STDIN_ORACLE_OUTPUT,'precleanup-response.json')
if ($env:AGENTICS_STDIN_ORACLE_SOURCE -eq 'bootstrap-outsider') {
  $witnessRequest = [IO.Path]::Combine($env:AGENTICS_STDIN_ORACLE_OUTPUT,'outsider-ready.json')
  $witnessResponse = [IO.Path]::Combine($env:AGENTICS_STDIN_ORACLE_OUTPUT,'outsider-identity.json')
}
$heldWitness = [IntPtr]::Zero
$heldWitnessPid = [uint32]0
$witnessChecked = $false
$clock = [Diagnostics.Stopwatch]::StartNew()
while (-not $child.WaitForExit(25)) {
  if ($clock.ElapsedMilliseconds -ge 100000) { exit 124 }
  if (-not $witnessChecked -and [IO.File]::Exists($witnessRequest)) {
    $witnessChecked = $true
    $match = $false
    $reason = ''
    try {
      $request = $json.DeserializeObject([IO.File]::ReadAllText($witnessRequest,[Text.Encoding]::UTF8))
      $targetPid = [uint32]$request['pid']
      $expectedTime = [string]$request['creationTime']
      if ($env:AGENTICS_STDIN_ORACLE_SOURCE -ne 'bootstrap-outsider' -and $expectedTime -notmatch '^(0|[1-9][0-9]*)$') { throw 'invalid creation time' }
      $members = [Runtime.InteropServices.Marshal]::AllocHGlobal(65536)
      try {
        $needed = [uint32]0
        if (-not $api::QueryInformationJobObject($job,3,$members,65536,[ref]$needed)) { throw 'cannot query job' }
        $count = [Runtime.InteropServices.Marshal]::ReadInt32($members,4)
        $found = $false
        for ($i=0; $i -lt $count; $i++) {
          if ([Runtime.InteropServices.Marshal]::ReadIntPtr($members,8 + $i * [IntPtr]::Size).ToInt64() -eq $targetPid) { $found = $true }
        }
      } finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($members) }
      if (-not $found) { throw 'witness is not in owned job' }
      $openPid = $targetPid
      if ($env:AGENTICS_STDIN_ORACLE_SOURCE -eq 'bootstrap-nonmember') {
        $controlPath = [IO.Path]::Combine($env:AGENTICS_STDIN_ORACLE_OUTPUT,'nonmember-control.json')
        $control = $json.DeserializeObject([IO.File]::ReadAllText($controlPath,[Text.Encoding]::UTF8))
        $openPid = [uint32]$control['pid']
        $expectedTime = [string]$control['creationTime']
        if ($expectedTime -notmatch '^(0|[1-9][0-9]*)$') { throw 'invalid nonmember creation time' }
      }
      $heldWitness = $api::OpenProcess(0x00101000,$false,$openPid)
      if ($heldWitness -eq [IntPtr]::Zero) { throw 'cannot retain witness handle' }
      $isMember = $false
      if (-not $api::IsProcessInJob($heldWitness,$job,[ref]$isMember)) { throw 'cannot inspect held witness membership' }
      if (-not $isMember) { $reason = 'NONMEMBER_HELD_HANDLE'; throw 'held witness is not in owned job' }
      if ($api::WaitForSingleObject($heldWitness,0) -ne 258) { throw 'witness already exited' }
      $times = [Runtime.InteropServices.Marshal]::AllocHGlobal(32)
      try {
        if (-not $api::GetProcessTimes($heldWitness,$times,[IntPtr]::Add($times,8),[IntPtr]::Add($times,16),[IntPtr]::Add($times,24))) { throw 'cannot read witness identity' }
        $bits = [Runtime.InteropServices.Marshal]::ReadInt64($times)
        $actualTime = [BitConverter]::ToUInt64([BitConverter]::GetBytes($bits),0).ToString([Globalization.CultureInfo]::InvariantCulture)
      } finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($times) }
      if ($env:AGENTICS_STDIN_ORACLE_SOURCE -eq 'bootstrap-outsider') {
        $match = $true
      } else {
        $match = $actualTime -ceq $expectedTime
        if ($match -and $env:AGENTICS_STDIN_ORACLE_SOURCE -eq 'bootstrap-nonmember') { $reason = 'NONMEMBER_WRONGLY_ACCEPTED' }
      }
      if ($match) { $heldWitnessPid = $targetPid }
    } catch { $match = $false }
    $responseTemp = $witnessResponse + '.tmp'
    if ($env:AGENTICS_STDIN_ORACLE_SOURCE -eq 'bootstrap-outsider') {
      if (-not $match) { throw 'cannot validate outsider identity' }
      [IO.File]::WriteAllText($responseTemp,('{"pid":' + $targetPid + ',"creationTime":"' + $actualTime + '"}'))
    } else {
      [IO.File]::WriteAllText($responseTemp,('{"matched":' + $match.ToString().ToLowerInvariant() + ',"reason":"' + $reason + '"}'))
    }
    [IO.File]::Move($responseTemp,$witnessResponse)
  }
}
$output = $stdoutTask.GetAwaiter().GetResult()
$stderrText = $stderrTask.GetAwaiter().GetResult()
[Console]::WriteLine($output)
if ($stderrText.Length -gt 0) { [Console]::Write($stderrText) }
if ($output -match '(?m)^BOOTSTRAP_VERIFY_PID=(\d+)\s*$') {
  $target = [uint32]$Matches[1]
  # Job termination can complete after the candidate's own deadline; this independent
  # witness waits on the already retained handle, never on a re-opened numeric PID.
  if ($heldWitness -eq [IntPtr]::Zero -or $heldWitnessPid -ne $target -or $api::WaitForSingleObject($heldWitness,5000) -ne 0) { [Console]::WriteLine('BOOTSTRAP_WITNESS_UNCONFIRMED'); exit 78 }
  $bytes = 65536
  $members = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes)
  try {
    $needed = [uint32]0
    if (-not $api::QueryInformationJobObject($job,3,$members,$bytes,[ref]$needed)) { throw 'cannot inspect owned bootstrap job' }
    $count = [Runtime.InteropServices.Marshal]::ReadInt32($members,4)
    for ($i=0; $i -lt $count; $i++) {
      $member = [Runtime.InteropServices.Marshal]::ReadIntPtr($members,8 + $i * [IntPtr]::Size).ToInt64()
      if ($member -eq $target) { [Console]::WriteLine('BOOTSTRAP_CHILD_STILL_MEMBER'); exit 78 }
    }
    [Console]::WriteLine("BOOTSTRAP_CHILD_ABSENT=$target")
    [Console]::WriteLine("BOOTSTRAP_IDENTITY_CONFIRMED=$target")
  } finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($members) }
}
if ($heldWitness -ne [IntPtr]::Zero) { [void]$api::CloseHandle($heldWitness) }
exit $child.ExitCode
