# Verified Hook Package Qualification Matrix

This document records clean-profile qualification runs of verified Agentics release packages against supported coding
hosts. It separates direct native host evidence from packaging checks and packaged-binary dispatcher runs.

**Labeling rule.** A route is labeled **Verified** only when the real host executed that behavior directly against an
unpacked, checksum-verified release archive. Static settings writes, manifest validation, and direct invocations of
`hooks/run-hook.cmd` do not verify live host hook dispatch.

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

Both unpack routes from the [setup guide](../../guide/01-setup.md#verify-and-unpack) were verified from `SHA256SUMS`
before host testing:

- **Online package (no preseed):** unpacked without `hooks/bin/`, used for auto-fetch and missing-binary fault checks.
- **Offline preseed package:** `agx-windows-amd64.exe` verified against `hooks/SHA256SUMS` and copied into
  `hooks/bin/agx-windows-amd64.exe`; `bin/agx.exe help` exited `0` with `AGX_NO_FETCH=offline`.

## Summary matrix

| Route                                                                           | Host version                      | Clean-profile install                                                                                                                    | Event delivery                                                                                                                                   | Allow                                                    | Deny (command / release / secrets)                                                                                                      | Fault (missing runtime, `AGX_NO_FETCH=offline`)                                                                  | Status                                                                      |
| ------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| [Claude Code](#claude-code-windows-x64) (Windows with Git Bash)                 | `2.1.341`                         | Verified (`CLAUDE_CONFIG_DIR`; 26 skills, 2 hooks, 0 MCP added; `validate` exits 0 with `bin/` warning, `--strict` exits 1)              | Verified (`SessionStart:startup`, `PreToolUse` on `Bash`, `PowerShell`, `Read`, `Monitor`)                                                       | Verified (`Bash`, `PowerShell`, `Monitor`)               | Verified (all 3 guards blocked at exit `2`)                                                                                             | Verified (`SessionStart` exits `0` silent; `PreToolUse` blocks at exit `2` via `cmd.exe`)                        | **Verified (Windows x64 with Git Bash)**                                    |
| [Claude Code](#claude-code-windows-without-git-bash) (Windows without Git Bash) | `2.1.341`                         | Same package                                                                                                                             | Not exercised (host auto-detected installed Git Bash)                                                                                            | Not exercised                                            | Not exercised                                                                                                                           | Not exercised (non-0/non-2 failure-blocking rule requires Git-Bash-free host)                                    | **Unverified**                                                              |
| [Codex](#codex-windows-x64) (Windows x64)                                       | `codex-cli 0.176.0`               | Verified (`CODEX_HOME`; cache install, remove/reinstall, 0 MCP added)                                                                    | Verified with `--dangerously-bypass-hook-trust` (`SessionStart:startup`, `PreToolUse` on `exec_command` and `apply_patch`); untrusted skips both | Verified (`git status`, `-s danger-full-access`)         | Verified on `exec_command` (all 3 guards) and `apply_patch` (secrets-guardian write)                                                    | Verified (`PreToolUse` blocked `git status` on exit `2`)                                                         | **Verified (CLI headless; `/hooks` TUI unverified)**                        |
| [Copilot CLI](#copilot-cli-windows-x64) (Windows x64, unsandboxed)              | `1.0.114`                         | Verified (`COPILOT_HOME` + `COPILOT_CACHE_HOME`; live load, 26 plugin skills, 0 MCP added)                                               | Verified (`sessionStart` + `preToolUse` on `powershell` and `view`)                                                                              | Verified (`git status`; online auto-fetch also verified) | Verified (all 3 guards denied via `permissionDecision: "deny"` at exit `0`)                                                             | Verified (`Denied by preToolUse hook: hook exited with code 2`)                                                  | **Verified (Windows x64 unsandboxed)**                                      |
| [Copilot CLI](#copilot-cli-sandboxed-windows-x64) (Windows x64, `--sandbox`)    | `1.0.114` (MXC `supported: true`) | Same isolated profile                                                                                                                    | Verified with preseed (`sessionStart` + `preToolUse`)                                                                                            | Verified with preseed (`git status`)                     | Verified with preseed (command-guardian denied)                                                                                         | Verified: unpreseeded package fails closed (exit `2`) because auto-fetch cannot run inside MXC sandbox           | **Verified (preseed required for `--sandbox`)**                             |
| [Antigravity](#antigravity-windows-x64) (Windows x64)                           | `agy 1.5.28`                      | Verified (isolated `HOME`/`USERPROFILE`; `validate --strict` exits `0`, 26 skills, 1 hook, 0 MCP added)                                  | Verified live (`SessionStart` `injectSteps` `system_message`, `PreToolUse` on `run_command` and `read_file`)                                     | Verified live (`run_command: git status`)                | Verified live (`command-guardian`, `secrets-guardian`, `command_parse_limit` on PS shadow fn; all 3 guards also verified on dispatcher) | Verified live (`tool call denied by pre-tool hook: agx: guard binary missing - failing closed` on exit `0` JSON) | **Verified (Windows x64)**                                                  |
| [VS Code](#vs-code-windows-x64) (Windows x64, Copilot CLI inheritance)          | `1.148.0` (`661626d0`, x64)       | Inherited from Copilot CLI `agentics@muehz` `v1.232.1` (no `chat.pluginLocations`; CLI `--user-data-dir` probe also passed, 0 MCP added) | Verified live UI (`SessionStart` startup hint + `PreToolUse`; skill routing confirmed)                                                           | Verified live UI (`git status`)                          | Verified live UI (command-guardian, release-guardian, secrets-guardian)                                                                 | Not exercised separately in VS Code UI (covered by Copilot CLI fault run)                                        | **Verified (Windows x64 via Copilot CLI inheritance; UI fault unverified)** |

## Per-route findings and limitations

### Claude Code (Windows x64)

- **Clean-profile install (`CLAUDE_CONFIG_DIR`):** `claude plugin marketplace add`, `install agentics@muehz`,
  `disable`/`enable`, and `uninstall --keep-data`/reinstall succeeded. `claude plugin details agentics@muehz` reported
  `Skills (26)`, `Agents (0)`, `Hooks (2) PreToolUse, SessionStart`, `MCP servers (0)`, and `LSP servers (0)`.
  `claude mcp list` confirmed zero MCP servers added.
- **Validation drift in `2.1.341`:** `claude plugin validate <package>` exited `0` with 1 warning:
  `bin: claude.ai refuses a plugin with files in its bin/ folder, though Claude Code loads it.` Because `--strict`
  promotes warnings to errors, `claude plugin validate <package> --strict` exited `1`. The unpacked release archive also
  omits `README.md` and an icon, which Claude's directory-profile checks flag as informational unless
  `--profile directory` is passed.
- **Live event delivery (`--plugin-dir <package> --setting-sources "" --include-hook-events`):**
    - `SessionStart:startup` exited `0` and delivered `hookSpecificOutput.additionalContext` pointing to the verified
      package's `bin\agx.exe`.
    - `PreToolUse` fired on `Bash`, `PowerShell` (`CLAUDE_CODE_USE_POWERSHELL_TOOL=1` with `--disallowedTools Bash`),
      `Read`, and `Monitor`.
    - **`Monitor` coverage:** although `hooks/hooks.claude.json` does not name `Monitor` in its matcher regex, Claude
      Code `2.1.341` still dispatched `PreToolUse:Monitor` to `run-hook.cmd claude-code pre-tool`; a harmless `echo`
      passed (`exit 0`) and an inert `npm publish` stub function was blocked at `exit 2`
      (`policy.block_package_publish`).
- **Allow, deny, auto-fetch, and fault:**
    - Allow: `Bash` (`git status`), `PowerShell` (`Write-Output "ps-ok"`), and `Monitor` (`echo monitor-probe-ok`) all
      passed with hook `exit 0`.
    - Deny: command-guardian (`Bash` inert `npm publish` stub and `PowerShell`
      `Write-Output 'DROP TABLE agentics_smoke_test;'`), release-guardian (`Bash` and `PowerShell` inert
      `kubectl apply -f production.yaml` with `AGX_RELEASE_RECORD` unset), and secrets-guardian (`Read` on
      `.agentics-read-guard-test/.env`) were each blocked by the host at `exit 2` (`refused_by: "hook"`).
    - Auto-fetch: with the unpreseeded archive and an empty `LOCALAPPDATA`, `fetch-hook.ps1` downloaded, verified, and
      cached `agx-windows-amd64.exe` under `<LOCALAPPDATA>\agentics\1.232.1\45faaad1...\agx-windows-amd64.exe` and
      allowed `git status`.
    - Missing-binary fault: with `AGX_NO_FETCH=offline` and an empty `LOCALAPPDATA`, `SessionStart:startup` failed open
      silently (`exit 0`, empty stdout/stderr) and `PreToolUse:Bash` failed closed (`exit 2`, stderr
      `agx: guard binary missing - failing closed \r\n`), confirming Claude Code invoked the Windows `cmd.exe` half of
      `run-hook.cmd`.

### Claude Code (Windows without Git Bash)

- **Host limitation:** on a Windows host where Git for Windows is installed at `C:\Program Files\Git`, removing Git
  directories from `PATH`, setting `CLAUDE_CODE_USE_POWERSHELL_TOOL=1`, and setting `CLAUDE_CODE_GIT_BASH_PATH` to a
  nonexistent path caused Claude Code `2.1.341` to log
  `CLAUDE_CODE_GIT_BASH_PATH ... not found ... falling back to auto-detection` and
  `Using bash path: "C:\Program Files\Git\bin\bash.exe"`.
- **Unverified scope:** while `PowerShell` tool hooks and `cmd.exe` dispatch of `run-hook.cmd` are verified above, a
  truly Git-Bash-free Windows host — specifically Claude Code's documented rule that shell-form `PreToolUse` hooks with
  `onFailure` unset block on any exit other than `0` or `2` when Git Bash is absent — remains **Unverified** and
  requires a Windows machine or container without Git for Windows installed.

### Codex (Windows x64)

- **Clean-profile install (`CODEX_HOME`):** `codex plugin marketplace add`,
  `plugin list --marketplace muehz --available --json` (`installed: false`, `version: "1.232.1"`),
  `plugin add agentics@muehz` (materialized under `plugins/cache/muehz/agentics/1.232.1`,
  `installed: true, enabled: true`), and `plugin remove`/reinstall succeeded. `codex mcp list` confirmed zero MCP
  servers added. `codex features list` showed `hooks: stable (true)` and `plugins: stable (true)`.
- **Hook trust and startup (`codex exec --json --ephemeral`):**
    - **Untrusted (clean profile default):** without `--dangerously-bypass-hook-trust`, `SessionStart` did not deliver
      the `agx` startup hint, and `PreToolUse` did not run — `Write-Output 'DROP TABLE agentics_smoke_test;'` executed
      with exit `0` under `-s danger-full-access`.
    - **Trusted (`--dangerously-bypass-hook-trust`):** `SessionStart` delivered the `agx` startup hint and `PreToolUse`
      evaluated every `exec_command`.
- **Allow, deny, and fault (`--dangerously-bypass-hook-trust`):**
    - Allow: `git status` ran (`exit 0`, `-s danger-full-access`).
    - Deny: command-guardian (`Write-Output 'DROP TABLE agentics_smoke_test;'` -> `database_destruction`),
      release-guardian (`function kubectl { 'dryrun' }; kubectl apply -f production.yaml` with `AGX_RELEASE_RECORD`
      unset -> `kubernetes_deploy`), and secrets-guardian (`Get-Content .agentics-read-guard-test/.env` ->
      `dotenv, critical`, plus live `apply_patch` adding a synthetic GitHub-shaped token to `README.md` ->
      `[secrets-guardian] 2 potential secret(s) found before writing to the target file`, leaving `README.md` untouched)
      were each blocked by Codex with `Command blocked by PreToolUse hook: ...`.
    - Missing-binary fault: with the unpreseeded package installed in a second clean `CODEX_HOME`,
      `AGX_NO_FETCH=offline`, and an empty `LOCALAPPDATA`, `git status` was blocked with
      `Command blocked by PreToolUse hook: agx: guard binary missing - failing closed`, confirming Codex honors exit `2`
      from `run-hook.cmd`.
- **Host-specific limitations:**
    - **Interactive `/hooks` TUI persistence unverified:** headless `codex exec` exercised trust enforcement (untrusted
      default vs `--dangerously-bypass-hook-trust`), not the interactive `/hooks` approval prompt or hash-bound trust
      invalidation after an upgrade.
    - **Windows shell dialect mapping:** Codex on Windows invokes `pwsh.exe` through `exec_command`, which Agentics's
      Codex adapter normalizes to neutral `Bash` rather than `PowerShell`. PowerShell syntax with `$Args` in command
      position (such as the PowerShell `kubectl` shadow function in `hooks/README.md`) fails closed as
      `command_parse_limit` (`script-opaque:command-position-expansion`) rather than matching as PowerShell.
    - **Windows `workspace-write` sandbox:** with `windows_sandbox_service` off, `codex exec -s workspace-write`
      rejected `pwsh.exe` with `CreateProcess { message: "Rejected(... blocked by policy)" }`; `-s danger-full-access`
      was required to exercise allow and untrusted execution.

### Copilot CLI (Windows x64)

- **Clean-profile install (`COPILOT_HOME` + `COPILOT_CACHE_HOME`):** `copilot plugin marketplace list` showed only
  `awesome-copilot` before registration. `marketplace add`, `marketplace browse muehz`, `plugin install agentics@muehz`
  (`Installed 26 skills`, `"source": "live"`, `version: "1.232.1"`), `skill list --json` (`26` enabled plugin skills of
  `29` total), and `disable`/`enable` succeeded. `copilot mcp list` remained unchanged (built-ins only).
- **Live event delivery (`copilot -p ... --output-format json --log-level debug --trust-folder`):**
    - `loadDeferredRepoHooks` loaded `hookCount=2` (`sessionStart` and `preToolUse`).
    - `sessionStart` emitted `{"additionalContext":"For agx commands, ..."}` and the model confirmed receiving the hint.
    - `preToolUse` fired on `powershell` and `view`.
- **Allow, deny, auto-fetch, and fault (unsandboxed):**
    - Allow: `powershell` (`git status`) succeeded.
    - Deny: command-guardian (`Write-Output 'DROP TABLE agentics_smoke_test;'` -> `database_destruction`),
      release-guardian (PowerShell `kubectl` shadow function -> `kubernetes_deploy`), and secrets-guardian (`view` on
      `.agentics-read-guard-test/.env` -> `dotenv, critical`) each emitted `permissionDecision: "deny"` on exit `0` and
      were blocked with `Denied by preToolUse hook: ...`.
    - Auto-fetch: with the unpreseeded archive and an empty `LOCALAPPDATA`, `fetch-hook.ps1` downloaded, verified, and
      cached `agx-windows-amd64.exe` and allowed `git status`.
    - Missing-binary fault: with `AGX_NO_FETCH=offline` and an empty `LOCALAPPDATA`, `git status` failed closed with
      `Denied by preToolUse hook: hook exited with code 2`.
- **Host-specific note:** running the repo's `node .github/tools/src/conformance/cli.ts probes --repo .` wrapper on
  Windows failed with `spawn EINVAL` when spawning the `copilot` `.cmd` shim directly under Node 26; direct CLI probes
  in isolated `COPILOT_HOME`/`COPILOT_CACHE_HOME` passed.

### Copilot CLI sandboxed (Windows x64)

- **MXC sandbox (`copilot --sandbox`):** debug logs confirmed `MXC platform probe completed {"supported":true}` and
  `sandbox_spawn` with the plugin root as the launch directory.
- **Preseeded package (`hooks/bin/agx-windows-amd64.exe` present):** `sessionStart` delivered `additionalContext`,
  `preToolUse` allowed `git status` inside the sandbox, and `preToolUse` denied
  `Write-Output 'DROP TABLE agentics_smoke_test;'` (`database_destruction`).
- **Unpreseeded package (empty `LOCALAPPDATA`, `AGX_NO_FETCH` unset):** Copilot spawned the hook inside the MXC sandbox,
  where runtime download/caching did not complete (`agx: guard binary missing - failing closed`), causing `preToolUse`
  to fail closed (`Denied by preToolUse hook: hook exited with code 2`). **Operational requirement:** sandboxed Copilot
  CLI sessions must preseed `hooks/bin/<runtime>` per the
  [offline preseed step](../../guide/01-setup.md#verify-and-unpack) or pre-warm the runtime cache outside the sandbox.

### Antigravity (Windows x64)

- **Clean-profile validation and install (isolated `HOME`/`USERPROFILE`):**
    - `agy plugin validate --json <package>` and `agy plugin validate --strict --json <package>` both exited `0` with
      `components.skills: 26`, `components.hooks: 1`, `mcpServers: 0`, `0` errors, `0` warnings, and `1` informational
      `note` (`no logo`). Unlike a repository checkout, the verified release archive omits `AGENTS.md`, so `--strict`
      passes cleanly.
    - `agy plugin install <package>` installed `26` skills and `1` hook (`agentics`) to
      `<home>/.gemini/config/plugins/agentics`. `agy plugin list --json` reported `version: "1.232.1"`,
      `source: "antigravity"`, `enabled: true`, `26` skills, and `hooks: ["agentics"]`. `disable`, `enable`,
      `uninstall`, and reinstall succeeded. `agy mcp list` reported `No MCP servers configured.` before and after
      install.
- **Live authenticated session (`agy -p ... --output-format stream-json --dangerously-skip-permissions`):**
    - `SessionStart` (`startup`): injected `step_type: "system_message"` with the PowerShell and Bash `bin/agx.exe`
      startup hint (confirmed by the model); failed open silently when the runtime was absent.
    - Allow: `run_command` (`git status`) executed with exit `0`.
    - Deny: command-guardian (`run_command`: `Write-Output 'DROP TABLE agentics_smoke_test;'` ->
      `tool call denied by pre-tool hook: [commands] 1 blocking threat(s) detected: database_destruction`),
      secrets-guardian (`read_file`: `.agentics-read-guard-test/.env` ->
      `tool call denied by pre-tool hook: [secrets-guardian] 1 credential file read(s) blocked`), and the PowerShell
      `kubectl` shadow function (blocked by both `commands` and `secrets-guardian` as `command_parse_limit` /
      `script-opaque:command-position-expansion` because `run_command` normalizes to `Bash`).
    - Missing-binary fault (`verified-online`, `AGX_NO_FETCH=offline`, empty `LOCALAPPDATA`): `run_command`
      (`git status`) was blocked by the host with
      `tool call denied by pre-tool hook: agx: guard binary missing - failing closed`, confirming Antigravity enforces
      the fail-closed stdout JSON deny document on exit `0`.
- **Packaged-binary dispatcher probes:**
    - Direct invocation of the installed `hooks/run-hook.cmd` via `cmd.exe`: `antigravity startup` returned exit `0`
      with `{"injectSteps":[{"systemMessage":{"systemMessage":"For agx commands, ..."}}]}`; `antigravity pre-tool`
      returned exit `0` with `{"decision":"allow"}` for `run_command` (`git status`) and `{"decision":"deny",...}` with
      empty stderr for command-guardian (`npm publish` stub), release-guardian (`kubectl apply` stub ->
      `kubernetes_deploy`), and secrets-guardian (`view_file` `.env`).
    - Missing-binary fault (`AGX_NO_FETCH=offline`, empty `LOCALAPPDATA`): returned exit `0` with single-line JSON
      `{"decision":"deny",...}` and a matching stderr diagnostic on both `cmd.exe`
      (`agx: guard binary missing - failing closed`) and Git Bash (`agx: guard runtime unavailable - failing closed`).
- **Host-specific limitations:**
    - **Windows shell dialect mapping:** on Windows, `run_command` normalizes to neutral `Bash` rather than
      `PowerShell`, so PowerShell forms with `$Args` in command position fail closed as `command_parse_limit` rather
      than matching as PowerShell (matching Codex's Windows behavior).
    - **Native macOS/Linux/ARM64 live sessions** remain unverified.

### VS Code (Windows x64)

- **Supported route (Copilot CLI inheritance):** VS Code inherits plugins installed through Copilot CLI
  (`~/.copilot/installed-plugins/`) without a separate `chat.pluginLocations` entry in VS Code `settings.json`. Agentics
  does not support a separate `chat.pluginLocations` configuration route.
- **Maintainer-verified live UI check (`code 1.148.0`, `661626d0e72f97806550790a98fb87116c9db825`, x64):** with
  `agentics@muehz` `v1.232.1` installed in Copilot CLI and no `chat.pluginLocations` setting in VS Code, live Copilot
  Chat sessions in the disposable test workspace confirmed automatic discovery, skill routing (`intent` → `execute` /
  `tdd`), `SessionStart` `agx` startup hint delivery, `PreToolUse` allow (`git status`), `PreToolUse` deny across
  command-guardian (`Write-Output 'DROP TABLE agentics_smoke_test;'`), release-guardian (PowerShell `kubectl` shadow
  function), and secrets-guardian (`.agentics-read-guard-test/.env`), and `0` added MCP servers.
- **Clean-profile CLI probe:** `code --user-data-dir ... --extensions-dir ... --list-extensions` exited `0` with `0`
  extensions.
- **Unverified scope:** missing-binary fault behavior was not separately triggered inside VS Code UI (it shares the
  Copilot CLI hook path verified above), and macOS/Linux VS Code sessions remain unverified.

## Cross-platform open gaps

All checks in this pass ran on **Windows 11 x64 (`10.0.26300.0`)**. The following routes remain unverified until
exercised natively:

- macOS (`darwin/amd64`, `darwin/arm64`), Linux (`linux/amd64`, `linux/arm64`), and Windows ARM64 (`windows/arm64`)
  clean-profile verified-package runs.
- Claude Code on a Windows host or container with Git for Windows genuinely absent.
- Codex interactive `/hooks` TUI approval persistence and upgrade trust invalidation.
- Missing-binary fault path exercised directly inside VS Code UI.
