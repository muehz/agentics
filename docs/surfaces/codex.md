# Codex Surface

How to run Agentics on Codex (CLI and the ChatGPT desktop app), and what has been checked there.

## Local Install

Get the package path from the [verified setup guide](../guide/01-setup.md#verify-and-unpack), then run:

```bash
codex plugin marketplace add "/path/to/verified/agentics-plugin-v1.230.0"
codex plugin marketplace list
codex plugin add agentics@muehz
```

Restart Codex. Then run `/hooks`, review the Agentics hooks, and trust them.

**Until you trust the hooks, the guards do not run.** Run `/hooks` again after every upgrade: trust is tied to the
hook's hash and, since 0.164.0, to the plugin's contents.

### Confirming what installed

```bash
codex plugin list --marketplace muehz --available --json
codex plugin list --marketplace muehz --json
```

The first shows `installed: false` before install and `true` after. `--available` needs `--json`.

Run a skill as `$agentics:<skill>`.

### Toggling and removing

In `/plugins`, **Space** enables or disables an installed plugin without removing it. To remove:

```bash
codex plugin remove agentics@muehz
```

Start a new session after any install, removal, or toggle; a running session does not pick it up. To move to a new
release, follow the [update guide](../guide/10-update-and-troubleshoot.md#codex).

## Codex desktop (ChatGPT)

The app and the CLI keep separate discovery state. Open **Work** or **Codex**, restart the app after any change to
`.agents/plugins/marketplace.json`, then open **Plugins**, choose `muehz`, and confirm Agentics is listed.

## Sharing with a workspace

A workspace admin can publish a plugin to chosen roles from [ChatGPT Plugins](https://chatgpt.com/plugins). This is
**unverified for Agentics** and not a supported install route: nobody has checked that a plugin installed from a repo
marketplace shows up there. Agentics is not submitted to the public directory.

## Configuration

```text
.agents/plugins/marketplace.json    # marketplace entry; source.path is "./" (the repo root)
.codex-plugin/plugin.json           # plugin manifest
hooks/hooks.codex.json              # hook config, named by the manifest's `hooks` field
skills/*/SKILL.md                   # skills
```

Codex installs from the repo root. It prefers a portable root `plugin.json` (with OpenAI-specific metadata under
`extensions.com.openai`), but Agentics keeps `.codex-plugin/plugin.json`, a supported compatibility fallback, because a
root manifest would change which one Copilot CLI reads. See the
[build page](https://developers.openai.com/plugins/build/plugins).

## What works

- **Skills** and two hooks: a `PreToolUse` guard and a `SessionStart` startup hint. See
  [how hooks run](../../hooks/REFERENCE.md#event-routing-and-failures) and
  [settings](../../hooks/REFERENCE.md#settings).
- **Guard launch:** Codex starts the dispatcher, `hooks/run-hook.cmd`, on every operating system. It finds or downloads
  the guard, or blocks with exit 2. Session start does not save the guard in the plugin folder, because a changed folder
  ends the trust in the hooks. See
  [why Codex is different](../adr/0029-pre-tool-hooks-launch-agx-directly.md#why-codex-is-different).
- **`agx`:** the plugin's `bin/` is not on `PATH` (checked on 0.167.2, Windows 11 x64). Skills use the
  [launcher fallback](../../skills/execute/references/flow.md#launcher-fallback), for example
  `& "<plugin-root>/bin/agx.exe" flow` in PowerShell.
- **Task tracking:** `update_plan` mirrors the plan's tasks
  ([native plan tracking](../../skills/routing/references/native-plan-tracking.md)).
- **MCP:** none shipped. Declare servers in your own Codex config.

## What has been verified

Verified on codex-cli 0.176.0 (2026-12-10), Windows 11 x64, headless with the `v1.232.1` package.

Clean install, removal, and reinstall. Without hook trust, no hook ran and a destructive test command executed. With
`--dangerously-bypass-hook-trust`, the hooks delivered the startup hint, allowed `git status`, blocked all three guards'
test calls (including a secret written through `apply_patch`), and blocked when the guard binary was missing. See the
[qualification matrix](qualification/README.md#codex-windows-x64).

Verified on codex-cli 0.180.0 (2026-12-28), Windows 11 x64: isolated marketplace add, available list, plugin add,
installed list, remove, and reinstall against the working tree (no live session).

**Not verified:** saving trust in the interactive `/hooks` screen, trust invalidation on upgrade, and live sessions on
macOS, Linux, or ARM64.

## Manifest validation

Codex **0.180.0** has no plugin validator, so **Check / Manifests** reports `native validation unsupported`. Run the
repository's own checks instead:

```bash
node .github/tools/src/conformance/cli.ts manifests --repo .
```

The capability review ran on 2026-12-28 (Ubuntu 24.04 x64, offline): `codex plugin --help` listed `add`, `list`,
`marketplace`, `remove`, and `help`, and `codex plugin validate --help` exited 2 as unrecognized. To repeat it:

- Use `package/vendor/x86_64-unknown-linux-musl/bin/codex` from the
  [npm tarball](https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-linux-x64.tgz).
- Tarball integrity: `sha512-J4NDVus5omTCK+onN+a8KFUcXmP2ddc3FB/FPikrGQfIU5eJyMZ/5gu5bvp49+9pbbvx2YwO6VDMqmT+arcyQg==`
- Executable SHA-256: `046cfe6da4cb02263537141873d63f8a7b457062aabc4a47d99a08c37ccec51b`
- Put it on `PATH` as `codex` with the [Copilot CLI executable](copilot-cli.md#no-native-validator), then run
  `node .github/tools/src/scripts/ci-provider-native.ts qualify` offline on Ubuntu 24.04 x64.

To change the pin, update the package, digest, command list, and this section. Enable a validator only after it accepts
a valid manifest and rejects a malformed one, read-only and without credentials.

## Live check

Only a live session shows that Codex honors a denial.

1. Save the output of `codex mcp list`. Use an isolated `CODEX_HOME` if you can.
2. Run `npm run plugin:setup` (it may update every installed CLI), restart Codex, and trust the hooks in `/hooks`.
3. Ask Agentics to route a small task and confirm it picks a workflow.
4. Run the live checks for the [command guardian](../../hooks/REFERENCE.md#command-guardian-live-check),
   [release guardian](../../hooks/REFERENCE.md#release-guardian-live-check), and
   [secrets guardian](../../hooks/REFERENCE.md#secrets-guardian-live-check).
5. Run `codex mcp list` again. Agentics should add no server.
6. Run `npm run plugin:teardown`, even if a check failed.

## Hook protocol

How Codex reads a command hook, from [Hooks](https://learn.chatgpt.com/docs/hooks) (read 2026-12-28). What Agentics
sends is in the output matrices for the [command](../../hooks/REFERENCE.md#command-guardian-provider-output-matrix),
[release](../../hooks/REFERENCE.md#release-guardian-provider-output-matrix), and
[secrets](../../hooks/REFERENCE.md#secrets-guardian-provider-output-matrix) guardians.

| Exit  | `PreToolUse`                                                        |
| ----- | ------------------------------------------------------------------- |
| 0     | Success; any stdout JSON is processed                               |
| 2     | Blocks; the reason is read from stderr                              |
| other | Failure; the error is reported and the operation is **not** blocked |

- Codex reads `hookSpecificOutput.permissionDecision` (`allow`, `deny`), its reason, `additionalContext`, and
  `updatedInput`.
- **Host errors and timeouts do not block by default.** Codex 0.173.0 added `onFailure: "block"`, which Agentics does
  not set. Agentics's timeout is 25 seconds; the Codex default is 600.
- Agentics answers `{}` when it has nothing to say and denies with a `deny` document on exit 0. The grouped pre-tool
  command turns its own faults into denials; the legacy single-check commands answer `{}` on an adapter or core fault.
  If no runtime is available, the wrapper exits 2.
- Codex accepts an absent or null `permission_mode` or any string without NUL. A wrong type or embedded NUL fails
  normalization before `SKIP_COMMAND_GUARD` or `SKIP_SECRETS_GUARD` takes effect. Grouped `pre-tool` exits 0 with a
  `deny` document on stdout, reason `agx: malformed or mismatched event payload`, and empty stderr. Each single check
  (`command-guardian`, `release-guardian`, `secrets-guardian`) exits 0 with `{}` on stdout and a
  `codex: malformed PreToolUse payload:` diagnostic on stderr. Release-guardian has no skip switch. Antigravity still
  uses deferred `NULOnly` checks for `transcriptPath` and `modelName`.
- Tool names: Codex `PreToolUse` covers `Bash` (`exec_command`), `apply_patch` (matchable as `apply_patch`, `Edit`, or
  `Write`), MCP tools, and other local function tools (`spawn_agent` matches `Agent`); `write_stdin` is transport for an
  existing unified-exec session and does not re-fire `PreToolUse`. Agentics treats `apply_patch` as `Edit` and
  `exec_command` as `Bash`. Only added and replacement text of a patch is scanned for secrets, and a malformed patch is
  denied.
- On Windows, `pwsh` commands arrive as `Bash`, so some PowerShell forms (`$Args` in command position) are refused as
  `command_parse_limit`.

## Known limits

Codex cuts the middle out of any tool output over 10,000 tokens (40,000 bytes), keeping the head and tail. Agentics
skill files are capped below that ([ADR 0025](../adr/0025-skill-files-are-capped-in-bytes.md)).

## Orchestration

- **Context:** a subagent does not inherit the conversation; the prompt must carry everything.
- **Continuation:** you can send follow-up work to an existing subagent. Tool names have changed between releases.
- **Concurrency and nesting:** set by `agents.max_concurrent_threads_per_session` (alias `agents.max_threads`). Codex
  source also reads an undocumented `agents.max_depth`, default 1 (checked 2026-11-18).
- **Agent types:** Agentics ships no roles, and a Codex plugin cannot. Your own go in `~/.codex/agents/` or
  `.codex/agents/`.
- **Permissions:** Codex delegates when you ask or when `AGENTS.md` or a skill allows it. Typing `$agentics:execute` or
  `$agentics:zealot` counts. If spawning is refused, `execute` stops and offers `pair`, and Zealot runs in-session.
  `codex cloud exec` tasks are for you to start.

Dispatch guidance skills follow: `skills/routing/references/surface-dispatch.md`.
