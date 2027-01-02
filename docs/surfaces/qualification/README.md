# Verified Hook Package Qualification Matrix

Which coding tools have run the Agentics hooks from a verified release package, and with what result.

**Verified** means the real tool did it, using an unpacked, checksum-checked release archive. Validating a manifest,
writing settings, or calling `hooks/run-hook.cmd` yourself does not count.

## Qualified release and host baseline (2026-12-10)

| Property                                  | Value                                                                                        |
| ----------------------------------------- | -------------------------------------------------------------------------------------------- |
| Qualification date                        | `2026-12-10`                                                                                 |
| Release tag                               | `v1.232.1` (`ca02a74d4e6d6fef1439bc107b2fd52b545103a1`)                                      |
| `agentics-plugin-v1.232.1.tar.gz` SHA-256 | `63799bc5b0ae339b69a3b67ae6d2fbdc8a4dfbdebbec088dbab346eefbf967e7` (`2,189,669` B)           |
| Release `SHA256SUMS` SHA-256              | `0d6d1289e3bd785b290cd3626e2a711d98c0db1f49740b6c6da0084e1328267f` (`784` B)                 |
| `agx-windows-amd64.exe` SHA-256           | `45faaad11faf6e6dfd57ed4c0f14e3dca1ae07f9591bfc641c3c06173b25702e` (`6,250,496` B)           |
| `agx` embedded source digest              | `agentics-src-01bc0fde2316262ad1cef8aa59caef9c0680fbe3b98fc31f3940eb78b910e853` (`go1.27.4`) |
| Host OS                                   | Windows 11 x64 (`Microsoft Windows NT 10.0.26300.0`, PowerShell `7.6.10`)                    |

Both [setup routes](../../guide/01-setup.md#verify-and-unpack) were checked against `SHA256SUMS`: the online package (no
`hooks/bin/`, used for download and missing-binary tests) and the offline one (binary checked against `hooks/SHA256SUMS`
and copied into `hooks/bin/`).

## Summary matrix

"Deny" means the command, release, and secrets guards each blocked a test call. "Fault" means the guard binary was
missing and could not be fetched.

| Route                                                      | Version      | Install                             | Events and allow                                  | Deny                                               | Fault                           | Status                                     |
| ---------------------------------------------------------- | ------------ | ----------------------------------- | ------------------------------------------------- | -------------------------------------------------- | ------------------------------- | ------------------------------------------ |
| [Claude Code](#claude-code-windows-x64), with Git Bash     | `2.1.341`    | Verified: 26 skills, 2 hooks, 0 MCP | Verified: `Bash`, `PowerShell`, `Read`, `Monitor` | Verified, exit `2`                                 | Verified: blocks at exit `2`    | **Verified**                               |
| [Claude Code](#claude-code-windows-without-git-bash), none | `2.1.341`    | Same package                        | Not exercised                                     | Not exercised                                      | Not exercised                   | **Unverified**                             |
| [Codex](#codex-windows-x64)                                | `0.176.0`    | Verified: reinstall, 0 MCP          | Verified only with trust bypassed                 | Verified, incl. `apply_patch` secret write         | Verified: blocks at exit `2`    | **Verified headless; `/hooks` unverified** |
| [Copilot CLI](#copilot-cli-windows-x64), unsandboxed       | `1.0.114`    | Verified: 26 skills, 0 MCP          | Verified                                          | Verified, `permissionDecision: "deny"` at exit `0` | Verified: blocks at exit `2`    | **Verified**                               |
| [Copilot CLI](#copilot-cli-sandboxed-windows-x64), sandbox | `1.0.114`    | Same profile                        | Verified with preseed                             | Command guard only, with preseed                   | Verified: blocks at exit `2`    | **Verified; preseed required**             |
| [Antigravity](#antigravity-windows-x64)                    | `agy 1.5.28` | Verified: 26 skills, 1 hook, 0 MCP  | Verified live                                     | Live: command, secrets. Release: script only       | Verified: JSON deny at exit `0` | **Verified**                               |
| [VS Code](#vs-code-windows-x64), via Copilot CLI           | `1.148.0`    | Inherited from Copilot CLI, 0 MCP   | Verified in the UI, with skill routing            | Verified in the UI                                 | Not exercised in the UI         | **Verified; UI fault unverified**          |

## Per-route findings and limitations

### Claude Code (Windows x64)

- `claude plugin validate` exits `0` with a warning about files in `bin/`; `--strict` exits `1`.
- `Monitor` is not in the hook matcher, yet `2.1.341` ran the guard on it and blocked a stub `npm publish`.
- With no preseed and an empty cache, the binary downloaded, verified, and ran. Offline, `SessionStart` exited `0`
  silently and `PreToolUse` blocked.

### Claude Code (Windows without Git Bash)

**Unverified.** The test host had Git for Windows, and Claude Code found it even with `PATH` and
`CLAUDE_CODE_GIT_BASH_PATH` pointed elsewhere. This needs a machine without Git for Windows.

### Codex (Windows x64)

- **Untrusted hooks do not run:** a `DROP TABLE` test command executed with exit `0`. All allow and deny checks used
  `--dangerously-bypass-hook-trust`.
- The interactive `/hooks` approval and its reset after an upgrade were not tested.
- `pwsh` commands arrive as `Bash`, so some PowerShell forms (`$Args` in command position) fail closed as
  `command_parse_limit`.
- With `windows_sandbox_service` off, `-s workspace-write` rejected `pwsh.exe`, so tests used `-s danger-full-access`.

### Copilot CLI (Windows x64)

- Both hooks loaded and fired. Download-and-verify worked, and offline the call was denied with
  `hook exited with code 2`.
- The repo's `probes` command failed on Windows with `spawn EINVAL` on the `copilot` `.cmd` shim under Node 26. Running
  the CLI directly passed.

### Copilot CLI sandboxed (Windows x64)

- With the binary preseeded under `hooks/bin/`, the startup hint arrived, `git status` ran, and a `DROP TABLE` test
  command was denied.
- Without it, the download cannot complete inside the sandbox and every guarded call is denied. Preseed
  ([offline step](../../guide/01-setup.md#verify-and-unpack)) or warm the cache outside the sandbox first.

### Antigravity (Windows x64)

- `agy plugin validate`, with and without `--strict`, exited `0` on the release archive with one `no logo` note.
- Live, a PowerShell `kubectl` shadow function was blocked as `command_parse_limit` because `run_command` arrives as
  `Bash`. Release-guardian's deploy rule was checked only by calling the hook script directly.

### VS Code (Windows x64)

- The only supported route is inheritance from Copilot CLI, with no `chat.pluginLocations` setting.
- A maintainer ran the live UI check on `1.148.0` (`661626d0e72f97806550790a98fb87116c9db825`).
- The missing-binary fault was not triggered inside VS Code. It uses the Copilot CLI hook path tested above.

## Direct launch checks (2027-01-01)

Claude Code, Copilot CLI and Antigravity now
[start the guard directly](../../../hooks/REFERENCE.md#how-each-tool-starts-the-guard). These live sessions checked that
launch with a guard built from the branch, not a published release, so they do not count as **Verified** above.

Each session asked for a harmless read and a read of a credential file with a made-up value. With the guard present, the
first was allowed and the second denied.

| Tool and version      | System                  | Guard missing      | Guard outdated                                                         |
| --------------------- | ----------------------- | ------------------ | ---------------------------------------------------------------------- |
| Claude Code 2.1.358   | Windows 11 x64          | Both reads blocked | Both reads blocked                                                     |
| Claude Code 2.1.358   | Ubuntu 26.04 x64 (WSL2) | Both reads blocked | Not applicable                                                         |
| Claude Code 2.1.358   | macOS 27.3 arm64        | Both reads blocked | Not applicable                                                         |
| Copilot CLI 1.0.129   | Windows 11 x64          | Both reads blocked | Both reads blocked                                                     |
| Copilot CLI 1.0.129   | Ubuntu 26.04 x64 (WSL2) | Both reads blocked | Not applicable                                                         |
| Copilot CLI 1.0.129   | macOS 27.3 arm64        | Both reads blocked | Not applicable                                                         |
| Antigravity CLI 1.6.7 | Windows 11 x64          | Both reads blocked | The dispatcher answered: harmless read allowed, credential read denied |
| Antigravity CLI 1.6.4 | macOS 27.3 arm64        | Both reads blocked | Not applicable                                                         |

- On Windows, a resumed Claude Code session saved a missing guard as `bin/agx.exe`.
- For Antigravity with the guard present, the evidence of which program answered is only indirect.

Not checked with this launch:

- A live Codex session, on any operating system. Codex keeps the dispatcher; only its hook trust was tested, as
  [ADR 0029](../../adr/0029-pre-tool-hooks-launch-agx-directly.md#why-codex-is-different) describes.
- Antigravity on Linux, Windows ARM64, and Windows without Git Bash.

## Cross-platform open gaps

Everything in the [summary matrix](#summary-matrix) ran on Windows 11 x64. Still unverified with a release package:

- macOS, Linux (amd64 and arm64), and Windows ARM64.
- Claude Code on Windows without Git.
- Codex interactive `/hooks` approval and upgrade reset.
- The missing-binary fault inside VS Code.
