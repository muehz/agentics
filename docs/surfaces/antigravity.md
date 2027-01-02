# Antigravity Surface

How to run Agentics on Antigravity (`agy`), and what has been checked there.

## Install and discover

Get the package path from the [verified setup guide](../guide/01-setup.md#verify-and-unpack), then run:

```bash
agy plugin install "/path/to/verified/agentics-plugin-v1.230.0"
agy plugin list --json
```

The list should show `agentics` with `"enabled": true`, `"source": "antigravity"`, and 26 skills. It installs under
`<home>/.gemini/config/plugins/agentics`.

Run a skill as `/<skill-name>`, for example `/routing` or `/execute`.

## Enable, disable, and remove

```bash
agy plugin disable agentics
agy plugin enable agentics
agy plugin uninstall agentics
```

Start a new session after installing, updating, disabling, or removing.

In CLI `1.6.2+` (`/plugin`) and Antigravity App `2.42.0+`, plugins with local shell hooks pause with a **Needs review**
badge and display their hook commands for confirmation before installing or enabling. In Antigravity App `2.43.0+`,
untrusted workspaces open in Restricted Mode and block repository-level hooks and executable plugin components until
trusted.

## Configuration

```text
.antigravity-plugin/plugin.json     # plugin manifest
hooks.json                          # hook registration, under "agentics"
skills/*/SKILL.md                   # skills
```

There is deliberately no root `plugin.json`: Copilot CLI would read it first. Antigravity also supports portable Agent
Plugins `1.0.0` and `1.1.0` (`plugin.json` plus `snake_case` `hooks.json`; `1.1.0` added in App `2.39.0` and CLI
`1.6.1`), while continuing to support the native `.antigravity-plugin/plugin.json` and camelCase `hooks.json` format
that Agentics ships.

## What works

- **Skills:** all 26.
- **Hooks:** a `PreToolUse` guard and a `SessionStart` startup hint. The guard binary is downloaded from the matching
  release and checked against `hooks/SHA256SUMS` if absent. See [hooks](../../hooks/README.md) and
  [settings](../../hooks/REFERENCE.md#settings).
- **Guard launch:** Antigravity starts `bin/agx` directly. If that fails, for example because the guard is missing or
  outdated, the same command runs the dispatcher, and denies the call if that fails too. A
  [damaged file on Windows](../adr/0029-pre-tool-hooks-launch-agx-directly.md#accepted-limits) is an exception. See
  [how each tool starts the guard](../../hooks/REFERENCE.md#how-each-tool-starts-the-guard).
- **`agx`:** the plugin's `bin/` is not on `PATH` by default. Skills call `"<plugin-root>/bin/agx" flow` (on Windows,
  `& "<plugin-root>/bin/agx.exe" flow`); see the [fallback](../../skills/execute/references/flow.md#launcher-fallback).
- **Task tracking:** `update_steps` mirrors the plan's tasks
  ([native plan tracking](../../skills/routing/references/native-plan-tracking.md)).
- **MCP:** none shipped. Add your own with `agy mcp`.

## What has been verified

Verified on agy 1.5.28 (2026-12-10), Windows 11 x64, with the `v1.232.1` package.

Clean install, disable, enable, and reinstall (26 skills, 1 hook, no MCP servers). A live session delivered the startup
hint, allowed `git status`, blocked command-guardian and secrets-guardian test calls, and blocked when the guard binary
was missing. Release-guardian was checked by calling `hooks/run-hook.cmd` directly, not in a live session. See the
[qualification matrix](qualification/README.md#antigravity-windows-x64).

Verified on agy 1.6.4 (2026-12-28), Windows 11 x64, against the repository working tree: `agy plugin validate --json .`
(26 skills, 1 hook, 0 errors, 1 expected `AGENTS.md` warning), `agy plugin validate --strict` on a staged copy without
`AGENTS.md` (0 errors, 0 warnings), and isolated install, list, disable, enable, and uninstall (no live session).

Verified on agy 1.6.5 (2026-12-28), Ubuntu 24.04 x64 (offline Linux container): `agy plugin validate --json .` passes
(26 skills, 1 hook, 0 errors, 1 expected `AGENTS.md` warning).

Checked live with the direct launch on agy 1.6.7, Windows 11 x64, and agy 1.6.4, macOS 27.3 arm64. See
[direct launch checks](qualification/README.md#direct-launch-checks-2027-01-01), which used a guard built from the
branch, not a published release.

**Not verified:** live skill routing, live sessions on Linux or Windows ARM64, and a release package in a live session
on macOS.

## Validation

```bash
agy plugin validate .
agy plugin validate --json .
```

In a checkout there is one expected warning for the root `AGENTS.md`, so `--strict` fails there. The release archive
omits that file and passed `--strict` on 1.5.28 and 1.6.4. CI pins `agy` `1.6.5`.

## Live check

Validation and `agy plugin list` do not prove that a session loads anything.

1. Save the output of `agy mcp list`. Use an isolated profile if you can.
2. Run `agy plugin validate --json .`: expect exit `0`, 26 skills, 1 hook, 0 errors.
3. Install a clean staged copy with `agy plugin install <stage>` and check `agy plugin list --json`.
4. In a new session, invoke `/routing` on a small task and confirm Agentics picks a workflow.
5. Run `agy mcp list` again. Agentics should add no server.
6. Run `agy plugin uninstall agentics`, even if a check failed.

Record `agy --version` and the results.

To test the dispatcher alone, send it a payload from the repo root. The second one must be denied:

```bash
printf '%s\n' '{"hookEventName":"PreToolUse","toolCall":{"name":"run_command","args":{"CommandLine":"git status"}}}' \
  | bash ./hooks/run-hook.cmd antigravity pre-tool
printf '%s\n' '{"hookEventName":"PreToolUse","toolCall":{"name":"view_file","args":{"AbsolutePath":".env"}}}' \
  | bash ./hooks/run-hook.cmd antigravity pre-tool
```

## Hook protocol

How Antigravity reads a hook ([Hooks](https://antigravity.google/docs/hooks), read 2026-12-28):

- **Execution failures fail open for user, workspace, and plugin hooks** (since CLI `1.5.25` / App `2.39.0`; only
  organization-required enterprise `PreToolUse` hooks remain fail-closed). Missing or non-executable binaries, non-zero
  exits, timeouts, invalid JSON, and unrecognized `decision` strings are logged and ignored so the call proceeds.
  Agentics therefore always exits `0` and answers with one JSON line: `{"decision":"allow"}` or
  `{"decision":"deny","reason":"..."}`. One
  [accepted limit](../adr/0029-pre-tool-hooks-launch-agx-directly.md#accepted-limits) can produce two answers.
- Omitting `decision` (for example `{}`) defaults to `"allow"` (fixed in CLI `1.5.30` / App `2.41.1`). `"allow"` is a
  pass-through to remaining hooks and normal permission checks; `"auto_approve"` skips prompting when default policy
  would ask.
- Agentics denies on a guard block, unreadable or malformed input, a fault in the grouped `pre-tool` event, or a guard
  binary that is missing or cannot be fetched.
- There is no advisory channel. `warn`-mode and info-level findings come out as `allow`, with no warning to the model.
  Command-guardian still logs them to `guard.log`.
- Antigravity tool names are mapped to common ones (`run_command` to `Bash`, `view_file` and `read_file` to `Read`, and
  so on) in [the adapter](../../hooks/go/internal/provider/antigravity.go). Unknown tools pass through. `edit_file`
  normalizes both top-level `Target`/`Replacement` and atomic multi-edit `Edits` arrays (added in CLI `1.5.22`), and
  default lazy MCP calls (`call_mcp_tool`) are unwrapped into `mcp__<ServerName>__<ToolName>` with their inner
  `Arguments` so MCP guard rules inspect both lazy and eager MCP calls. Text sent to a running task is treated as a
  shell command and fails closed.
- On Windows, `run_command` arrives as `Bash`, so some PowerShell forms (`$Args` in command position) are refused as
  `command_parse_limit`.

## Known limits

- Only the first 24,000 bytes of a `SKILL.md` body load. All Agentics skills fit, and CI enforces it.
- Active user and plugin skills share a 20,000-token customization budget with custom subagents, workflows, and MCP
  tools (built-in skills are excluded since CLI `1.5.30` / App `2.41.1`; see
  [Agent skills](https://antigravity.google/docs/skills)).
- `read_file` returns at most 800 lines or 46,080 bytes per call. Agentics files are capped below that
  ([ADR 0025](../adr/0025-skill-files-are-capped-in-bytes.md)).
- Keep `bin/agx` executable (`0755`) if you repackage or unpack on a system that drops mode bits.
- Local installs show a generic icon. A marketplace listing needs a `logo`
  ([Build plugins](https://antigravity.google/docs/build-plugins)).

## Orchestration

From [Custom subagents](https://antigravity.google/docs/subagents) (read 2026-12-28) and the session tool schema:

- **Context:** a subagent starts fresh; the prompt must carry everything.
- **Continuation:** `send_message` reaches an existing subagent by its `conversationId` and wakes idle subagents.
- **Concurrency and nesting:** batch several `invoke_subagent` calls in one turn. Maximum nesting depth is 10 levels. No
  vendor concurrency cap is published, so Agentics runs 2 at once. `Workspace` can be `inherit`, `share`, or `branch`.
- **Agent types:** Agentics adds none; built-ins are `research`, `browser`, `image-generator`, and `self`.
- **Permissions:** host and user settings decide; since CLI `1.6.0`, subagents run non-interactively by default
  (omitting `ask_question` and `update_steps`). `Model` accepts `inherit`, `flash_lite`, `flash`, or `pro`, plus any
  enabled Gemini model on personal Google Accounts since CLI `1.6.2` / App `2.43.0`.

Dispatch guidance skills follow: `skills/routing/references/surface-dispatch.md`.
