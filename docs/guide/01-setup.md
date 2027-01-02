# 01. Setup

Install Agentics from a versioned release package, then check that it loaded. To develop from a source checkout, use
[`npm run plugin:setup`](../../CONTRIBUTING.md#local-setup) instead.

## Get the release files

Pick a tag on the [official GitHub Releases page](https://github.com/muehz/agentics/releases). Download
`agentics-plugin-<tag>.tar.gz` and `SHA256SUMS` from that same release into an empty directory.

The `agx` runtime normally downloads itself on first use. Download it too if you're offline or the release asset needs
sign-in. For offline use, take `SHA256SUMS` from the official release, or a copy whose archive digest you checked
independently before going offline.

| Host                | Runtime asset           |
| ------------------- | ----------------------- |
| Intel macOS         | `agx-darwin-amd64`      |
| Apple Silicon macOS | `agx-darwin-arm64`      |
| x64 Linux           | `agx-linux-amd64`       |
| ARM64 Linux         | `agx-linux-arm64`       |
| x64 Windows         | `agx-windows-amd64.exe` |
| ARM64 Windows       | `agx-windows-arm64.exe` |

## Verify and unpack

Run the block for your shell from the download directory, with your tag (including the `v`). It checks the archive
before extracting it. For an offline install, also set `runtime` or `$runtime` to the runtime filename, and the block
verifies it and copies it into the package. Keep the `verified` directory for as long as a tool uses that path.

### Bash

```bash
(
  set -eu
  tag=v1.230.0  # Replace with the chosen release tag.
  runtime=''    # For offline use, enter the matching runtime filename.
  archive="agentics-plugin-$tag.tar.gz"

  verify_asset() {
    expected=$(awk -v name="$2" '
      $2 == name || $2 == "*" name {
        count++
        if (length($1) == 64 && $1 !~ /[^0-9a-f]/ && $0 == $1 "  " name) digest = $1
      }
      END {
        if (count != 1 || !digest) exit 1
        print digest
      }
    ' "$1") || { printf 'Missing, duplicate, or invalid checksum for %s\n' "$2" >&2; return 1; }
    if command -v sha256sum >/dev/null 2>&1; then
      result=$(sha256sum "$3") || return 1
    else
      result=$(shasum -a 256 "$3") || return 1
    fi
    [ "${result%% *}" = "$expected" ] || { printf 'Checksum mismatch for %s\n' "$2" >&2; return 1; }
  }

  verify_asset SHA256SUMS "$archive" "$archive"
  mkdir verified
  tar -xzf "$archive" -C verified
  package="verified/agentics-plugin-$tag"
  if [ -n "$runtime" ]; then
    verify_asset "$package/hooks/SHA256SUMS" "bin/$runtime" "$runtime"
    mkdir -p "$package/hooks/bin"
    cp "$runtime" "$package/hooks/bin/$runtime"
    chmod 0755 "$package/hooks/bin/$runtime"
  fi
  printf 'Verified package: %s/%s\n' "$PWD" "$package"
)
```

### PowerShell

```powershell
& {
    $ErrorActionPreference = 'Stop'
    $tag = 'v1.230.0'  # Replace with the chosen release tag.
    $runtime = ''     # For offline use, enter the matching runtime filename.
    $archive = "agentics-plugin-$tag.tar.gz"

    function Confirm-Asset($manifest, $name, $file) {
        $escaped = [regex]::Escape($name)
        $entries = @(Get-Content -LiteralPath $manifest | Where-Object {
            $_ -cmatch "^[^\s]+\s+\*?$escaped(?:\s|$)"
        })
        if ($entries.Count -ne 1) { throw "Missing or duplicate checksum for $name" }
        $match = [regex]::Match($entries[0], "^([0-9a-f]{64})  $escaped$")
        if (!$match.Success) { throw "Invalid checksum for $name" }
        $expected = $match.Groups[1].Value
        $actual = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -cne $expected) { throw "Checksum mismatch for $name" }
    }

    Confirm-Asset 'SHA256SUMS' $archive $archive
    New-Item -ItemType Directory -Path verified | Out-Null
    tar.exe -xzf $archive -C verified
    if ($LASTEXITCODE -ne 0) { throw 'Package extraction failed' }
    $package = Join-Path verified "agentics-plugin-$tag"
    if ($runtime) {
        Confirm-Asset (Join-Path $package 'hooks/SHA256SUMS') "bin/$runtime" $runtime
        $bin = Join-Path $package 'hooks/bin'
        New-Item -ItemType Directory -Path $bin -Force | Out-Null
        Copy-Item -LiteralPath $runtime -Destination (Join-Path $bin $runtime)
    }
    Write-Output "Verified package: $(Resolve-Path -LiteralPath $package)"
}
```

Continue only when the block prints `Verified package`. If a check fails, get the correct files and start again in an
empty directory.

For offline use, set `AGX_NO_FETCH=offline` where you start the coding tool and in any terminal that runs `agx`. After
registering, check that the runtime is at `<plugin-root>/hooks/bin/<runtime-asset>` and that `agx help` runs (see
below).

## Register on your coding tool

Follow the page for your tool, using the absolute `Verified package` path.

- [Claude Code](../surfaces/claude-code.md#install-and-discover)
- [Copilot CLI](../surfaces/copilot-cli.md#install-and-discover)
- [Codex](../surfaces/codex.md#local-install)
- [Antigravity](../surfaces/antigravity.md#install-and-discover)
- [VS Code Copilot Chat](../surfaces/vscode.md#configuration): install through Copilot CLI, then reload VS Code

Check the version of your tool, because the guards depend on it:

- **Claude Code 2.1.295 or later**, on every operating system. Older versions do not support `onFailure`, the setting
  that blocks a call when the guard cannot run.
- **Copilot CLI 1.0.115 or later.** Older versions do not expand `${COPILOT_PLUGIN_ROOT}` in the guard's path, so the
  guard cannot start and every guarded call is blocked. Tested with 1.0.129.
- **VS Code Copilot Chat**: the Copilot harness. According to the vendors' docs, which we have not tested, the guards
  may not run on the deprecated [Local harness](../surfaces/vscode.md#harnesses) or on the
  [Copilot cloud agent](../surfaces/copilot-cli.md#known-limits).

The [Cursor plugin](../surfaces/cursor.md) was removed.

On Codex, restart after installing, run `/hooks`, and trust the Agentics entries. The hooks do not run until you do.
Claude Code and Copilot CLI need no separate trust step.

## Verify

Send this on any tool:

```text
Use Agentics routing to help me set up TDD for a new TypeScript service.
```

A working install starts the `intent` skill and says `tdd` will apply to each task later. A generic essay about testing
means you can't assume Agentics loaded, even if the install command succeeded. Check the plugin inventory (on
Antigravity, `agy plugin list --json`) and restart.

## Run agx directly

If your tool can't find `agx`, use its full path. Your tool's plugin inventory shows `<plugin-root>`.

```bash
'<plugin-root>/bin/agx' help
```

```powershell
& '<plugin-root>\bin\agx.exe' help
```

Next: [02. Routing](02-routing.md)
