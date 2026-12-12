# VS Code (Copilot Chat) Surface

Install Agentics through [Copilot CLI](copilot-cli.md#install-and-discover) — VS Code inherits Copilot CLI plugins
automatically without a separate VS Code settings entry.

Verified on VS Code 1.148.0 (2026-12-10) on Windows 11 x64 (`10.0.26300.0`), inheriting `agentics@muehz` `v1.232.1`
installed via Copilot CLI (no `chat.pluginLocations` entry in VS Code `settings.json`): maintainer-run live Copilot Chat
UI check confirmed automatic plugin discovery, `/agentics:routing` (`intent` → `execute` / `tdd`), `SessionStart` `agx`
startup hint delivery, `PreToolUse` allow (`git status`) and deny across command-guardian, release-guardian, and
secrets-guardian (`.env`), and `0` added MCP servers. A clean CLI profile probe (`--user-data-dir` / `--extensions-dir`,
`--list-extensions` returning empty) passed on VS Code 1.148.0 (2026-12-10) and reproduced on VS Code 1.150.0
(2026-12-10). Missing-binary fault behavior inside VS Code UI and non-Windows hosts remain unverified. See the
[hook package qualification matrix](qualification/README.md#vs-code-windows-x64).

Provider behavior in this document was source-reviewed against the current official documentation and the release notes
through 1.150 on 2026-12-10. None of it is Agentics-live-confirmed unless stated otherwise. Agentics makes no claim of
behavioral parity with the CLI surfaces. The host controls Agent Plugins behavior, settings, and organization policy
independently.

When VS Code exposes an installed Agentics skill, invoke it as `/agentics:<skill>`.

## Harnesses

VS Code runs agent sessions on a selectable harness, and the answer to most "how does Agentics behave here" questions
depends on which one a session uses. Since 1.143 the Copilot harness is the default for new sessions, after a
progressive rollout in 1.142. **The Local harness is deprecated and scheduled for removal in February 2027.** VS Code
also supports selecting Claude and Codex harnesses (disabled when Copilot enterprise-managed settings apply unless
permitted via `vscode.allowedHarnesses`, added in 1.147).

| Question                   | Copilot harness (default)                                                                | Local harness (deprecated; removal Feb 2027)                |
| -------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| What runs the session      | The Copilot SDK, in VS Code's Agent Host, the harness Copilot CLI uses                   | VS Code's built-in agent harness                            |
| Lifetime                   | Runs independently of the editor window and continues across editor restarts (1.150+)    | Tied to the editor window; closing it stops the agent       |
| Models                     | Per the Copilot harness; not every built-in or extension tool is there                   | The models configured in VS Code                            |
| Subagents, context, effort | The native `task` tool; other controls unconfirmed; see [copilot-cli.md](copilot-cli.md) | The `agent/runSubagent` contract in **Orchestration** below |
| Hooks                      | Configuration and payloads depend on the harness                                         | SDK policy hooks are not loaded                             |
| Customization settings     | Their own set                                                                            | A different set from the Copilot harness                    |

Source-confirmed against VS Code's agents, agent plugins, and subagents pages. Live skill routing, `SessionStart`, and
`PreToolUse` allow/deny were confirmed on VS Code `1.148.0` via Copilot CLI inheritance (see above); Local-harness
loading remains unverified. The **Orchestration** section below still documents the deprecated Local harness contract
alongside pointers to the default Copilot harness.

The maintainer reported startup working in VS Code Local during compatible preparation. That report does not identify a
verified release archive or cover the Copilot harness.

## Configuration

Agentics's supported VS Code route is **Copilot CLI inheritance**: install Agentics through
[Copilot CLI](copilot-cli.md#install-and-discover) (which keeps plugins under `~/.copilot/installed-plugins/`), and VS
Code discovers it automatically with no separate `chat.pluginLocations` entry in VS Code `settings.json`. Agentics does
not support a separate `chat.pluginLocations` configuration route. Organization policy can still control Agent Plugins
and allowed sources. Note that the
[agent plugin authoring reference](https://code.visualstudio.com/docs/agents/reference/agent-plugin-reference) documents
separate plugin inventories for `/plugin` slash commands and the Agent Customizations editor.

## What a settings edit does not establish

Registration is a static settings fact. It does not establish that VS Code loaded Agentics, that the plugin is enabled
at runtime, or that organization policy allows it. `chat.plugins.enabled` is organization-manageable, and reading a
settings file cannot establish runtime activation.

This has a direct consequence for freshness stamps. **Effective enablement can never carry a `Verified on` stamp from
settings evidence.** A stamp records a claim that was exercised, and no amount of settings inspection exercises runtime
activation. Establishing enablement needs the live check below.

## Live check

Settings or CLI installation alone cannot prove that VS Code loaded Agentics. After changing VS Code or Copilot
packaging:

1. Record the configured MCP servers in VS Code before installing or updating Agentics.
2. Install or update `agentics@muehz` through [Copilot CLI](copilot-cli.md#install-and-discover) with no
   `chat.pluginLocations` override in VS Code `settings.json`.
3. Reload VS Code.
4. In Copilot Chat, confirm that Agentics is discoverable, invoke `/agentics:routing` (or run the setup verify prompt),
   and run the allow and deny checks for [command guardian](../../hooks/README.md#command-guardian-live-check),
   [release guardian](../../hooks/README.md#release-guardian-live-check), and
   [secrets guardian](../../hooks/README.md#secrets-guardian-live-check). Record the VS Code version and active harness.
5. Inspect the MCP server list again. Agentics should add none.

In Insiders, reload the Insiders window after updating Copilot CLI and record the VS Code version and invocation result.
Tear down or uninstall the test package in Copilot CLI even if the runtime check fails.

## Orchestration

Every surface doc answers these five questions in the same order. This lets readers compare them directly. The answers
below describe the **deprecated Local harness** (scheduled for removal in February 2027) and its `agent/runSubagent`
tool. A Copilot-harness session (the default) follows [copilot-cli.md](copilot-cli.md) instead, and Agentics has not
confirmed that VS Code exposes every Copilot CLI control there. **Nothing below is established by the settings edit.
Registration is a static fact; it does not establish plugin discovery, loading, or dispatch.**

### Context

Source-confirmed. A dispatched subagent receives its own instruction and does not inherit the parent conversation. The
retained evidence does not establish this behavior for Agentics.

### Continuation

Source-confirmed. Each invocation is stateless and returns its final result to the main agent. The main agent cannot
send follow-up messages to the same subagent, so write self-contained prompts.

### Concurrency and nesting

VS Code's docs say "Delegate independent work in parallel only when the tasks don't depend on each other's results."
They don't confirm concurrent runs for Local. Source-confirmed: nested delegation is off by default through
`chat.subagents.allowInvocationsFromSubagents`, with depth ≤5. A requested model cannot exceed the session's cost tier.
The retained evidence does not establish these behaviors for Agentics.

### Native agent contract

Source-confirmed. Dispatch uses the `agent/runSubagent` tool. A custom agent's `agents:` frontmatter can restrict which
subagents it may dispatch; Copilot-harness sessions use `task` instead and don't accept `agents:`. If subagent dispatch
appears unavailable, first confirm that `agent/runSubagent` is enabled, then check the allowlist. The retained evidence
has no available UI probe, so it does not establish Agentics skill registration or invocation.

### Capability policy

Source-confirmed: cost-tier capping bounds requested models, and the Local harness uses the models configured in VS
Code. Agentics policy resolves Copilot and VS Code dispatches by role and work class, per
`skills/routing/references/model-ladders.md`, which also holds the fallback chains. A first clear explicit model,
effort, or tier pin takes precedence immediately at its stated scope, including a supported below-default or
out-of-table model. Organization policy can disable `chat.plugins.enabled` centrally, so installation alone does not
establish runtime enablement. In the Local harness, `runSubagent` has no verified per-dispatch effort or context
control; bind the model where accepted and disclose any limitation. Agentics has not verified which Copilot CLI controls
a Copilot-harness session in VS Code exposes. The role mapping is Agentics policy, not a current availability or
live-binding claim.

## Hooks

Agentics local setup writes no VS Code-specific hook setting or configuration, and Agentics has no VS Code-dedicated
hook adapter. No `surface:"vscode"` stamp is written to captured records. VS Code itself supports plugin hooks, and
their configuration and payloads depend on the session's harness; SDK policy hooks are not loaded in Local-harness
sessions. That host capability does not establish that Agentics's hooks are loaded or exercised by this setup.

Per the [agent plugin authoring reference](https://code.visualstudio.com/docs/agents/reference/agent-plugin-reference)
(read 2026-12-10), VS Code auto-detects plugin format from `plugin.json` (Agent Plugins 1.0 or Copilot),
`.claude-plugin/plugin.json` (Claude), or `.plugin/plugin.json` (Legacy OpenPlugin), and looks for plugin hooks at
format-specific paths (`com.github.copilot/hooks/hooks.json`, `hooks/hooks.json` for Claude, or root `hooks.json` for
Copilot). Through Copilot CLI inheritance, live `SessionStart` and `PreToolUse` allow/deny execution is verified on VS
Code `1.148.0` Windows x64 (see the [hook package qualification matrix](qualification/README.md#vs-code-windows-x64)).
For an unsupported direct `chat.pluginLocations` registration, Agentics has no root `plugin.json` and ships
`.claude-plugin/plugin.json` pointing `hooks` at `./hooks/hooks.claude.json` while repository-root `hooks.json` uses
Antigravity's schema rather than Copilot's; what VS Code would resolve from that unsupported route is unobserved.

## Known limits

- **File-read boundaries follow the active harness.** On the default **Copilot harness** (since VS Code 1.143), sessions
  run in the Copilot SDK Agent Host — the same runtime as [Copilot CLI](copilot-cli.md#known-limits), where default
  `view` gates whole-file reads at 20,480 bytes unless `view_range` or `forceReadLargeFiles` is passed. For the
  deprecated **Local harness** (removal February 2027), official VS Code documentation reviewed on 2026-12-10 publishes
  no hardcoded file-read byte cap for `SKILL.md` or reference reads beyond model context-window limits. Neither
  harness's file-read boundary has been probed live inside the VS Code UI. See
  [ADR 0025](../adr/0025-skill-files-are-capped-in-bytes.md) for cross-host size caps.

## Reversibility

Uninstall or disable `agentics@muehz` in [Copilot CLI](copilot-cli.md#enable-disable-and-refresh) and reload VS Code.

## Not Established by Retained Evidence

The retained record does not establish missing-binary fault handling inside VS Code UI; separate `chat.pluginLocations`
registration (unsupported); whether organization policy blocks enablement on managed accounts; `agent/runSubagent`
dispatch, nesting, or cost-tier behavior in practice; project-scope settings; or behavior on macOS and Linux. Use the
live check to establish runtime activation on other versions and platforms.

## Packaged Assets

- Skills - the canonical `skills/` tree is registered for discovery through the plugin location; the retained evidence
  does not prove that VS Code loaded them.
- Hooks - local setup writes no VS Code-specific hook configuration.
- MCP - none packaged or auto-registered.
