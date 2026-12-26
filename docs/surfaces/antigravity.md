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

## Configuration

```text
.antigravity-plugin/plugin.json     # plugin manifest
hooks.json                          # hook registration, under "agentics"
skills/*/SKILL.md                   # skills
```

There is deliberately no root `plugin.json`: Copilot CLI would read it first.

## What works

- **Skills:** all 26.
- **Hooks:** a `PreToolUse` guard and a `SessionStart` startup hint. The guard binary is downloaded from the matching
  release and checked against `hooks/SHA256SUMS` if absent. See [hooks](../../hooks/README.md) and
  [settings](../../hooks/REFERENCE.md#settings).
- **`agx`:** the plugin's `bin/` is not on `PATH` by default. Skills call `"<plugin-root>/bin/agx" flow status` (on
  Windows, `& "<plugin-root>/bin/agx.exe" flow status`); see the
  [fallback](../../skills/execute/references/flow-commands.md#commands).
- **MCP:** none shipped. Add your own with `agy mcp`.

## What has been verified

Verified on agy 1.5.28 (2026-12-10), Windows 11 x64, with the `v1.232.1` package.

Clean install, disable, enable, and reinstall (26 skills, 1 hook, no MCP servers). A live session delivered the startup
hint, allowed `git status`, blocked command-guardian and secrets-guardian test calls, and blocked when the guard binary
was missing. Release-guardian was checked by calling `hooks/run-hook.cmd` directly, not in a live session. See the
[qualification matrix](qualification/README.md#antigravity-windows-x64).

**Not verified:** live skill routing, and live sessions on macOS, Linux, or ARM64.

## Validation

```bash
agy plugin validate .
agy plugin validate --json .
```

In a checkout there is one expected warning for the root `AGENTS.md`, so `--strict` fails there. The release archive
omits that file and passed `--strict` on 1.5.28.

## Live check

Validation and `agy plugin list` do not prove that a session loads anything.

1. Save the output of `agy mcp list`. Use an isolated profile if you can.
2. Run `agy plugin validate --json .`: expect exit `0`, 26 skills, 1 hook, 0 errors.
3. Install a clean staged copy with `agy plugin install <stage>` and check `agy plugin list --json`.
4. In a new session, invoke `/routing` on a small task and confirm Agentics picks a workflow.
5. Run `agy mcp list` again. Agentics should add no server.
6. Run `agy plugin uninstall agentics`, even if a check failed.

Record `agy --version` and the results.

To test the hook script alone, send it a payload from the repo root. The second one must be denied:

```bash
printf '%s\n' '{"hookEventName":"PreToolUse","toolCall":{"name":"run_command","args":{"CommandLine":"git status"}}}' \
  | bash ./hooks/run-hook.cmd antigravity pre-tool
printf '%s\n' '{"hookEventName":"PreToolUse","toolCall":{"name":"view_file","args":{"AbsolutePath":".env"}}}' \
  | bash ./hooks/run-hook.cmd antigravity pre-tool
```

## Hook protocol

How Antigravity reads a hook ([Hooks](https://antigravity.google/docs/hooks)):

- **Any non-zero exit is a non-blocking error: the call proceeds.** So Agentics always exits `0` and answers with one
  JSON line: `{"decision":"allow"}` or `{"decision":"deny","reason":"..."}`.
- Agentics denies on a guard block, unreadable or malformed input, a fault in the grouped `pre-tool` event, or a guard
  binary that is missing or cannot be fetched.
- There is no advisory channel. `warn`-mode and info-level findings come out as `allow`, with no warning to the model.
  Command-guardian still logs them to `guard.log`.
- Antigravity tool names are mapped to common ones (`run_command` to `Bash`, `view_file` to `Read`, and so on) in
  [the adapter](../../hooks/go/internal/provider/antigravity.go). Unknown and MCP tools pass through. Text sent to a
  running task is treated as a shell command and fails closed.
- On Windows, `run_command` arrives as `Bash`, so some PowerShell forms (`$Args` in command position) are refused as
  `command_parse_limit`.

## Known limits

- Only the first 24,000 bytes of a `SKILL.md` body load. All Agentics skills fit, and CI enforces it.
- `read_file` returns at most 800 lines or 46,080 bytes per call. Agentics files are capped below that
  ([ADR 0025](../adr/0025-skill-files-are-capped-in-bytes.md)).
- Keep `bin/agx` executable (`0755`) if you repackage or unpack on a system that drops mode bits.
- Local installs show a generic icon. A marketplace listing needs a `logo`
  ([Build plugins](https://antigravity.google/docs/build-plugins)).

## Orchestration

From the session tool schema, checked 2026-11-20 without running a model:

- **Context:** a subagent starts fresh; the prompt must carry everything.
- **Continuation:** `send_message` reaches an existing subagent by its `conversationId`.
- **Concurrency and nesting:** batch several `invoke_subagent` calls in one turn. No vendor limit is verified, so
  Agentics runs 2 at once. `Workspace` can be `inherit`, `share`, or `branch`.
- **Agent types:** Agentics adds none; built-ins are `self`, `research`, and `image-generator`.
- **Permissions:** host and user settings decide. `Model` accepts `inherit`, `flash_lite`, `flash`, or `pro`.

Dispatch guidance skills follow: `skills/routing/references/surface-dispatch.md`.
