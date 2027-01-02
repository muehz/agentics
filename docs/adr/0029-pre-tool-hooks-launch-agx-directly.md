# Pre-tool hooks launch agx directly

This record amends [0023](0023-agx-is-the-agentics-command-line-tool.md), which sent every hook call through the
dispatcher, `hooks/run-hook.cmd`. That rule now covers only Codex, session start and the Antigravity fallback.

## Decision

Claude Code, Copilot CLI and Antigravity start `bin/agx` directly for a guarded call. Codex starts the dispatcher, on
every operating system.

On Windows, session start for those three tools saves the verified guard as `bin/agx.exe` in the installed plugin. A
guard started from there checks its own file against `hooks/SHA256SUMS` on each call, before it reads the call. If the
file does not match, the guard refuses to answer and exits 126. Guarded calls never save the guard. On macOS and Linux,
`bin/agx` stays the script that verifies and starts the guard.
[When a binary is missing](../../hooks/REFERENCE.md#when-a-binary-is-missing) has the details of the save and the check,
and [How each tool starts the guard](../../hooks/REFERENCE.md#how-each-tool-starts-the-guard) has the launch forms.

The guard is missing on Windows when there is no `bin/agx.exe`, and on macOS and Linux when `bin/agx` finds no verified
guard and cannot download one. An outdated guard is a `bin/agx.exe` that does not match the installed plugin, which can
only happen on Windows.

| Tool        | Guard missing                                                      | Guard outdated                                          |
| ----------- | ------------------------------------------------------------------ | ------------------------------------------------------- |
| Claude Code | Blocks, through `onFailure: block`                                 | Blocks, through `onFailure: block`                      |
| Copilot CLI | Blocks, because it treats a failing hook as a denial               | Blocks, for the same reason                             |
| Antigravity | Falls back to the dispatcher, and denies if that fails too         | The same, except for a [damaged file](#accepted-limits) |
| Codex       | The dispatcher finds or downloads the guard, or blocks with exit 2 | Not affected: the dispatcher never starts `bin/agx.exe` |

## Why

On Windows, the dispatcher starts PowerShell to find and verify the guard on every call. That took most of the time of a
guarded call. Session start runs the same steps once, and the guard's check of its own file replaces the verification
that a direct launch skips.

Medians of 9 launches, in milliseconds, before and after the change:

| Tool        | Windows 11 x64 before | Windows 11 x64 after | macOS 27.3 arm64 before | macOS 27.3 arm64 after |
| ----------- | --------------------: | -------------------: | ----------------------: | ---------------------: |
| Claude Code |                 687.8 |                 20.6 |                    10.9 |                   14.0 |
| Copilot CLI |                1164.6 |                 20.0 |                    10.8 |                   14.0 |
| Antigravity |                 664.6 |                 31.4 |                    12.7 |                   15.8 |

The Antigravity times on Windows are for `cmd.exe`. When its shell is Git Bash, the command runs the `bin/agx` script
instead, which still uses the slower dispatcher path to find the guard.

## Why Codex is different

Codex ties the trust in a hook to the hook's declaration and to the contents of the whole plugin folder, apart from
Python build files. It checks both before every hook run. If the check fails, the hook does not run, and by default the
call goes through. Saving the guard as `bin/agx.exe` would therefore turn the guards off.

This was tested on Codex 0.180.0 in a throwaway setup. Approved hooks became `modified` after a session start that wrote
`bin/agx.exe`, and they stay `trusted` with the shipped behavior. The source for that version is in
[`plugin_trust.rs`](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/hooks/src/engine/plugin_trust.rs) and
[`plugin_fingerprint.rs`](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/hooks/src/engine/plugin_fingerprint.rs).

A faster launch for Codex would need a guard outside the plugin folder. This record leaves that open.

## Accepted limits

- **Timeouts.** A hook that times out can let a call through on tools that treat a timeout that way. The surface pages
  say which ones do.
- **A guard stopped between its answer and its exit.** If the guard writes its answer and is stopped before it exits 0,
  the Antigravity command also runs the dispatcher. Antigravity then gets two answers and cannot parse them.
- **A read-only plugin folder on Windows.** Session start cannot save the guard. Antigravity uses the slower dispatcher.
  Claude Code and Copilot CLI block, unless the launcher from the release archive is at `bin/agx.exe`. That launcher
  finds and verifies the guard itself.
- **A damaged guard on Windows.** When `bin/agx.exe` is cut short, `cmd.exe` shows the dialog "This app can't run on
  your PC" and waits. The Antigravity fallback then does not run, the hook times out, and the call goes through. Claude
  Code and Copilot CLI fail at once on such a file and block. Session start checks the digest before it moves a file
  into place, and the next session start replaces a damaged file, unless the folder is read-only or no verified guard is
  available.
- **A download host that does not respond.** On Windows, if the release archive's launcher is at `bin/agx.exe` and no
  guard is cached, Antigravity tries the download twice: once through the launcher and once through the dispatcher. That
  took about 18 seconds when measured, and the hook times out after 25.
- **An old launcher.** A separate launcher from before the release that added the self-check, if it stays at
  `bin/agx.exe`, is not the guard and does not run this self-check.

## Consequences

- Claude Code 2.1.295 or later is required on every operating system, because older versions do not support `onFailure`.
- On Windows, an update in a running session can leave calls blocked or on the slower path until a new session starts.
- Codex keeps its launch time, and its hooks need trust again after each update, as before.
- A change to a launch form has to keep the blocking result in the table above for that tool.

[Direct launch checks](../surfaces/qualification/README.md#direct-launch-checks-2027-01-01) lists what ran in live
sessions and what did not.
