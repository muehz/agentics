# Resolve the installed runtime or publish a verified release asset to the
# user cache. The public output protocol is one absolute UTF-8 path plus LF.
# cmd.exe asks for an ASCII key so its active code page cannot corrupt a path.
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('agx-windows-amd64.exe', 'agx-windows-arm64.exe')]
    [string]$Name,
    [switch]$LocationKey,
    [switch]$Install
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# Providers may pass a PowerShell 7 or workspace module path to Windows
# PowerShell 5.1. Resolve its JSON and web cmdlets from its own installation.
$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')

# ConvertFrom-Json autoloads Microsoft.PowerShell.Utility, which would slow every
# warm hook invocation. The .NET regex accepts only metadata whose reading is
# beyond doubt: one object of strings, string arrays and flat string objects,
# with alphanumeric keys and no escape sequence. ConvertFrom-Json decides the
# rest, such as an escaped version, a repeated key and malformed JSON.
function Read-PluginVersion($text) {
    $ws = '[ \t\r\n]*'
    $string = '(?>"[^"\\\x00-\x1F]*")'
    # PowerShell reserves some property names that start with "ps".
    $name = '(?!(?i:ps))[A-Za-z][A-Za-z0-9]*'
    $array = "\[$ws(?:$string$ws(?:,$ws$string$ws)*)?\]"
    $member = "`"(?<inner>$name)`"${ws}:$ws$string$ws"
    $object = "\{$ws(?:$member(?:,$ws$member)*)?\}"
    $pair = "`"(?<outer>$name)`"${ws}:$ws(?<value>$string|$array|$object)$ws"
    $match = [regex]::Match($text, "\A$ws\{$ws$pair(?:,$ws$pair)*\}$ws\z", [Text.RegularExpressions.RegexOptions]::ExplicitCapture)
    $names = $match.Groups['outer'].Captures
    $values = @{}
    for ($i = 0; $i -lt $names.Count; $i++) {
        $values[$names[$i].Value.ToUpperInvariant()] = $match.Groups['value'].Captures[$i].Value
    }
    $members = @{}
    foreach ($capture in $match.Groups['inner'].Captures) { $members[$capture.Value.ToUpperInvariant()] = $true }
    $distinct = $values.Count -eq $names.Count -and $members.Count -eq $match.Groups['inner'].Captures.Count
    $version = $values['VERSION']
    if ($distinct -and $version -and $version[0] -eq '"') { return $version.Trim('"') }
    # The comma keeps a one-element array an array, so the caller rejects it.
    return , ($text | ConvertFrom-Json).version
}

function Get-Attributes($path) {
    try { return [IO.File]::GetAttributes($path) }
    catch [IO.FileNotFoundException] { return $null }
    catch [IO.DirectoryNotFoundException] { return $null }
}

function Test-Digest($path) {
    $attributes = Get-Attributes $path
    if ($null -eq $attributes -or ($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint))) { return $false }
    # A locked or unreadable preseed is unusable; a verified cache entry can
    # still serve the invocation.
    try { $stream = [IO.File]::Open($path, 'Open', 'Read', ([IO.FileShare]::Read -bor [IO.FileShare]::Delete)) }
    catch [IO.IOException] { return $false }
    catch [UnauthorizedAccessException] { return $false }
    try {
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $got = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
        finally { $sha.Dispose() }
    } finally { $stream.Dispose() }
    return $got -eq $want
}

function Write-Resolution($path, $key) {
    if ($env:AGX_DEBUG) { [Console]::Error.WriteLine("run-hook resolved binary: $path") }
    $value = if ($LocationKey) { $key } else { $path }
    # OpenStandardOutput avoids both the OEM code page and a UTF-8 BOM.
    $bytes = [Text.Encoding]::UTF8.GetBytes($value + [char]10)
    [Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
}

function Get-CacheDirectory([bool]$create) {
    $dir = $cacheRoot
    if ($create) { [void][IO.Directory]::CreateDirectory($dir) }
    foreach ($component in 'agentics', $version, $want) {
        $dir = [IO.Path]::Combine($dir, $component)
        $attributes = Get-Attributes $dir
        if ($null -eq $attributes -and $create) {
            [void][IO.Directory]::CreateDirectory($dir)
            $attributes = Get-Attributes $dir
        }
        if ($null -eq $attributes) { return $null }
        if (($attributes -band [IO.FileAttributes]::ReparsePoint) -or -not ($attributes -band [IO.FileAttributes]::Directory)) {
            throw 'unsafe runtime cache directory'
        }
    }
    return $dir
}

function Test-ReleaseChecksums($path) {
    if ([IO.FileInfo]::new($path).Length -gt 16384) { return $false }
    # Only the installed manifest selects assets. Release names have no bin/ prefix.
    $published = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
    # Close the temporary file before an early return can leave it locked during cleanup.
    foreach ($line in [IO.File]::ReadAllLines($path)) {
        if ($line -cnotmatch '\A([a-fA-F0-9]{64})  ([A-Za-z0-9._+-]+)\z') { return $false }
        if ($published.ContainsKey($Matches[2])) { return $false }
        $published.Add($Matches[2], $Matches[1])
    }
    $found = $false
    foreach ($line in [IO.File]::ReadLines($manifest)) {
        if ($line -cnotmatch '\A([a-fA-F0-9]{64})  bin/(agx-[A-Za-z0-9.-]+)\z') { return $false }
        if ($published[$Matches[2]] -ne $Matches[1]) { return $false }
        if ($Matches[2] -ceq $Name) { $found = $true }
    }
    return $found -and $published[$Name] -eq $want
}

# Save the verified guard as bin/agx.exe. The caller already has its answer, so
# no failure in here may change the exit code or the output.
function Save-Guard($source) {
    $mutex = $null
    $held = $false
    try {
        $root = [IO.Path]::GetFullPath([IO.Path]::Combine($PSScriptRoot, '..'))
        $dir = [IO.Path]::Combine($root, 'bin')
        $target = [IO.Path]::Combine($dir, 'agx.exe')
        # Windows paths ignore case, and a mutex name cannot hold a backslash.
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $id = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($root.ToUpperInvariant()))).Replace('-', '') }
        finally { $sha.Dispose() }
        $mutex = [Threading.Mutex]::new($false, "Global\agx-install-$id")
        try { $held = $mutex.WaitOne(2000) }
        catch [Threading.AbandonedMutexException] { $held = $true }
        if (!$held) { return }

        # A missing folder, or a folder at the target, makes the file calls below fail.
        if (((Get-Attributes $dir) -bor (Get-Attributes $target)) -band [IO.FileAttributes]::ReparsePoint) { return }
        $new = $null
        $current = Test-Digest $target
        if (!$current) {
            $id = [Guid]::NewGuid()
            $new = [IO.Path]::Combine($dir, ".agx.exe.part.$id")
            $old = [IO.Path]::Combine($dir, ".agx.exe.old.$id")
            try {
                # A new file takes the folder's permissions and no read-only flag.
                [IO.File]::WriteAllBytes($new, [IO.File]::ReadAllBytes($source))
                if (!(Test-Digest $new)) { throw 'the copy does not match hooks/SHA256SUMS' }
                if ($null -ne (Get-Attributes $target)) {
                    try { [IO.File]::Replace($new, $target, $old) }
                    catch {
                        # Windows can refuse to replace a file but still let it
                        # be renamed. A refused replacement may already have
                        # renamed it.
                        if ($null -ne (Get-Attributes $target)) { [IO.File]::Move($target, $old) }
                    }
                }
                if ($null -eq (Get-Attributes $target)) { [IO.File]::Move($new, $target) }
            } catch { } # The digest check below decides what to keep.
            if ($null -eq (Get-Attributes $target) -and $null -ne (Get-Attributes $old)) { [IO.File]::Move($old, $target) }
            $current = Test-Digest $target
        }
        # An old copy may be the only guard left until the new one is in place.
        # Before that, remove only this start's part file.
        $stale = @($new)
        if ($current) { $stale = [IO.Directory]::GetFiles($dir, '.agx.exe.old.*') + [IO.Directory]::GetFiles($dir, '.agx.exe.part.*') }
        foreach ($path in $stale) {
            # Windows does not delete a read-only file. A running copy stays
            # until a later start.
            try {
                [IO.File]::SetAttributes($path, [IO.FileAttributes]::Normal)
                [IO.File]::Delete($path)
            } catch { }
        }
    } catch { # A later start tries again.
    } finally {
        if ($held) { $mutex.ReleaseMutex() }
        if ($mutex) { $mutex.Dispose() }
    }
}

$part = $null
try {
    $manifest = [IO.Path]::Combine($PSScriptRoot, 'SHA256SUMS')
    $metadataDir = [IO.Path]::Combine($PSScriptRoot, '..\.claude-plugin')
    $meta = [IO.Path]::Combine($metadataDir, 'plugin.json')
    foreach ($path in $manifest, $metadataDir, $meta) {
        if ((Get-Attributes $path) -band [IO.FileAttributes]::ReparsePoint) { throw 'unsafe installed verification metadata' }
    }
    $want = $null
    foreach ($line in [IO.File]::ReadLines($manifest)) {
        $fields = ($line -replace '^[ \t]+', '') -split '[ \t]+'
        if ($fields.Length -ge 2 -and $fields[1] -ceq "bin/$Name") {
            $want = $fields[0].ToLowerInvariant()
            break
        }
    }
    if ($want -cnotmatch '\A[0-9a-f]{64}\z') { throw 'invalid checksum in hooks/SHA256SUMS' }
    $version = Read-PluginVersion ([IO.File]::ReadAllText($meta))
    if ($version -isnot [string] -or $version -cnotmatch '\A[0-9]+\.[0-9]+\.[0-9]+([-+][A-Za-z0-9-]+([.+-][A-Za-z0-9-]+)*)?\z') {
        throw 'invalid version in installed plugin metadata'
    }

    $bin = [IO.Path]::Combine($PSScriptRoot, 'bin')
    $installed = [IO.Path]::Combine($bin, $Name)
    if (-not ((Get-Attributes $bin) -band [IO.FileAttributes]::ReparsePoint) -and (Test-Digest $installed)) {
        Write-Resolution $installed 'installed'
        if ($Install) { Save-Guard $installed }
        exit 0
    }
    $cacheRoot = $env:LOCALAPPDATA
    if (!$cacheRoot -or $cacheRoot -notmatch '\A([A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)') {
        throw 'set LOCALAPPDATA to an absolute user cache directory'
    }
    $key = "agentics\$version\$want\$Name"
    $dest = [IO.Path]::Combine($cacheRoot, $key)
    $dir = Get-CacheDirectory $false
    if ($dir -and (Test-Digest $dest)) {
        Write-Resolution $dest $key
        if ($Install) { Save-Guard $dest }
        exit 0
    }
    if ($env:AGX_NO_FETCH) { throw 'fetch disabled; preseed the matching runtime in hooks/bin' }
    $dir = Get-CacheDirectory $true
    $attributes = Get-Attributes $dest
    if ($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) { throw 'unsafe runtime cache destination' }
    $candidate = [IO.Path]::Combine($dir, ".$Name.part.$([Guid]::NewGuid())")
    $base = if ($env:AGX_RELEASE_URL) { $env:AGX_RELEASE_URL } else { 'https://github.com/muehz/agentics/releases/download' }
    $url = "$base/v$version/$Name"
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    # Windows PowerShell 5.1 resolves -OutFile as a wildcard path. Reserve the
    # file exclusively and escape the literal filename for that single API.
    [IO.File]::Open($candidate, 'CreateNew', 'Write', 'None').Dispose()
    $part = $candidate
    $outFile = [Management.Automation.WildcardPattern]::Escape($part)
    $timer = [Diagnostics.Stopwatch]::StartNew()
    try {
        Invoke-WebRequest -Uri "$base/v$version/SHA256SUMS" -OutFile $outFile -UseBasicParsing -TimeoutSec 8
    } catch {
        [Console]::Error.WriteLine("agx: cannot fetch v$version SHA256SUMS")
        throw
    }
    if (!(Test-ReleaseChecksums $part)) {
        [Console]::Error.WriteLine("agx: v$version SHA256SUMS does not match hooks/SHA256SUMS - check the installed plugin version")
        throw 'release checksum mismatch'
    }
    $remaining = 8 - [Math]::Floor($timer.Elapsed.TotalSeconds)
    if ($remaining -le 0) { throw 'release download timed out' }
    if ($env:AGX_DEBUG) { [Console]::Error.WriteLine("fetch-hook.ps1 fetching: $url") }
    Invoke-WebRequest -Uri $url -OutFile $outFile -UseBasicParsing -TimeoutSec $remaining
    if (!(Test-Digest $part)) {
        [Console]::Error.WriteLine("agx: downloaded $Name does not match hooks/SHA256SUMS - discarded")
        throw 'release checksum mismatch'
    }
    if (!(Get-CacheDirectory $false)) { throw 'runtime cache disappeared' }
    $attributes = Get-Attributes $dest
    if ($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) { throw 'unsafe runtime cache destination' }
    try {
        if ($null -eq $attributes) { [IO.File]::Move($part, $dest) }
        elseif (!(Test-Digest $dest)) { [IO.File]::Replace($part, $dest, [NullString]::Value) }
    } catch [IO.IOException] {
        # A competing publisher may already have installed the same bytes.
        if (!(Test-Digest $dest)) { throw }
    }
    if (!(Get-CacheDirectory $false) -or !(Test-Digest $dest)) { throw 'published runtime failed verification' }
    Write-Resolution $dest $key
    if ($Install) { Save-Guard $dest }
} catch {
    if (!$LocationKey -or $env:AGX_DEBUG) {
        [Console]::Error.WriteLine("agx: cannot provision runtime; verify hooks/SHA256SUMS, cache and release access: $_")
    }
    exit 1
} finally {
    if ($part) { [IO.File]::Delete($part) }
}
exit 0
