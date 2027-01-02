# Claude Code Surface

How to run Agentics on Claude Code, and what has been checked there.

## Install and discover

Get the package path from the [verified setup guide](../guide/01-setup.md#verify-and-unpack), then run:

```bash
claude plugin marketplace add "/path/to/verified/agentics-plugin-v1.230.0"
claude plugin install agentics@muehz
```

Both commands take `--scope user` (default), `project`, or `local`.

Check what loaded:

```bash
claude plugin details agentics@muehz
claude plugin list --json
```

Run a skill as `/agentics:<skill>`. If skills are missing, open `/plugin` and check the **Errors** pane.

For development, use [`npm run plugin:setup`](../../CONTRIBUTING.md#local-setup), or load one package for one session
with `claude --plugin-dir <package-root>`.

## Enable, disable, and refresh

```bash
claude plugin disable agentics@muehz
claude plugin enable agentics@muehz
```

To upgrade, verify a new package and follow the [update guide](../guide/10-update-and-troubleshoot.md#claude-code). For
a clean reinstall from the same package, use the scope you installed in:

```bash
claude plugin uninstall agentics@muehz --keep-data --scope user
claude plugin install agentics@muehz --scope user
```

`--keep-data` keeps `~/.claude/plugins/data/{id}/`. `/reload-plugins` picks up updated components in a running session.
After an update, start a new session instead, because session start saves the new guard on Windows.

## Configuration

```text
.claude-plugin/marketplace.json
.claude-plugin/plugin.json
hooks/hooks.claude.json
```

`.claude-plugin/plugin.json` registers all 26 skills and the hook config. The plugin adds no subagent types and no MCP
servers.

## What works

- **Skills** and the two hooks: a `PreToolUse` guard and a `SessionStart` startup hint. See
  [how hooks run](../../hooks/REFERENCE.md#event-routing-and-failures) and
  [settings](../../hooks/REFERENCE.md#settings).
- **Guard launch:** Claude Code starts `bin/agx` directly, without a shell, with `onFailure: block`. This needs 2.1.295
  or later. A missing or outdated guard blocks the call. See
  [how each tool starts the guard](../../hooks/REFERENCE.md#how-each-tool-starts-the-guard).
- **`agx`:** Claude Code puts the plugin's `bin/` on the agent's `PATH`, so bare `agx` works. Checked on 2.1.322,
  Windows 11 x64, from both Bash and PowerShell. macOS and Linux were not checked.

## What has been verified

Verified on Claude Code 2.1.341 (2026-12-10), Windows 11 x64 with Git Bash.

Clean install from the `v1.232.1` package (26 skills, 2 hooks, 0 MCP servers added), disable, enable, and reinstall. In
live sessions, the hooks delivered the startup hint, allowed safe calls, blocked all three guards' test calls, and
blocked when the guard binary was missing and could not be fetched. See the
[qualification matrix](qualification/README.md#claude-code-windows-x64).

Verified on Claude Code 2.1.358 (2026-12-28), Windows 11 x64: `claude plugin validate .` and
`claude plugin validate . --strict` both exit `0`, and isolated marketplace add, install (26 skills, 2 hooks, 0 MCP
servers), disable, enable, and uninstall pass (no live session).

Checked live on Claude Code 2.1.358 with the direct launch, on Windows 11 x64, Ubuntu 26.04 x64 in WSL2 and macOS 27.3
arm64. See [direct launch checks](qualification/README.md#direct-launch-checks-2027-01-01), which used a guard built
from the branch, not a published release.

**Not verified:** Windows without Git Bash, Windows ARM64, and a release package in live sessions on macOS or Linux.

## Validation

```bash
claude plugin validate . --strict
```

Both `claude plugin validate .` and `claude plugin validate . --strict` exit `0` on 2.1.358: since 2.1.346, files in
`bin/` are reported as a note rather than a warning (`claude.ai` and Cowork still refuse plugins that ship `bin/`). CI
pins `@anthropic-ai/claude-code@2.1.358`.

## Live check

A clean validation or install listing does not prove that a prompt or hook ran.

1. Run `npm run plugin:setup`, then `claude --plugin-dir <stage-path>` with the path from `npm run plugin:status`.
2. Ask Agentics to route a small task and confirm it picks a workflow.
3. Run the live checks for the [command guardian](../../hooks/REFERENCE.md#command-guardian-live-check),
   [release guardian](../../hooks/REFERENCE.md#release-guardian-live-check), and
   [secrets guardian](../../hooks/REFERENCE.md#secrets-guardian-live-check).
4. Open `/mcp`. Agentics should add no server.

Record the version and the result.

## Hook protocol

How Claude Code reads a command hook, from the [Hooks reference](https://code.claude.com/docs/en/hooks) (read
2026-12-28). What Agentics sends is in the output matrices for the
[command](../../hooks/REFERENCE.md#command-guardian-provider-output-matrix),
[release](../../hooks/REFERENCE.md#release-guardian-provider-output-matrix), and
[secrets](../../hooks/REFERENCE.md#secrets-guardian-provider-output-matrix) guardians.

| Exit  | `PreToolUse`                                                                  |
| ----- | ----------------------------------------------------------------------------- |
| 0     | No decision unless stdout JSON sets one; stderr goes to the debug log         |
| 2     | Blocks the tool call; stderr is the reason when there is no JSON decision     |
| other | A failure: it blocks the call under `onFailure: "block"`, which Agentics sets |

- Exit 0 stdout is read as JSON when it starts with `{` and ends with `}`. Claude Code reads
  `hookSpecificOutput.permissionDecision` (`allow`, `deny`, `ask`, `defer`), `permissionDecisionReason`, and
  `additionalContext`. `SessionStart` reads `additionalContext` too.
- Valid JSON on another non-zero exit still applies, unless the hook fails closed.
- **Failures block because Agentics sets `onFailure: "block"`.** A failure is a hook that cannot start, exits with
  another code, prints invalid JSON, or times out. Agentics sets a timeout of 25 seconds; blocking on a timeout comes
  from the hooks reference and was not tested.
- Without `onFailure`, a failure or a timeout lets the call proceed. Versions before 2.1.295 do not support the field.
- The grouped pre-tool command turns its own infrastructure faults and selected guard faults into exit 2 before the host
  timeout; the legacy single-check commands exit 1 on an adapter or core fault.

## Known limits

`Read` returns about 25,000 tokens per call, then cuts the tail and asks the model to page with `offset`/`limit`.
Agentics skill files are capped well below that ([ADR 0025](../adr/0025-skill-files-are-capped-in-bytes.md)).

## Orchestration

How subagents behave on this tool ([Subagents](https://code.claude.com/docs/en/sub-agents),
[Agent teams](https://code.claude.com/docs/en/agent-teams), read 2026-12-28):

- **Context:** a subagent starts fresh, so its prompt must be self-contained. A fork (`subagent_type: "fork"`) inherits
  the conversation. A skill with `context: fork` does not.
- **Continuation:** `SendMessage` resumes a finished subagent with its history. The built-in Explore and Plan agents
  cannot be resumed. Agent teams are a separate experimental feature.
- **Concurrency and nesting:** batch several `Agent` calls in one message. Since 2.1.349, the default concurrency limit
  is 64 subagents on machines with more than 4 GB of RAM and 32 with 4 GB or less (overridable via
  `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`; previously 20), and nesting goes three layers deep.
- **Agent types:** Agentics adds none; it uses built-in and user-defined ones.
- **Permissions:** host and user settings decide. Agentics still needs your authorization to run multiple agents, for
  example by typing `/agentics:execute`. `claude agents` and `claude --bg` are for you to run.

Dispatch guidance skills follow: `skills/routing/references/surface-dispatch.md`.
