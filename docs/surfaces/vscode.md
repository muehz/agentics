# VS Code (Copilot Chat) Surface

VS Code picks up plugins installed by Copilot CLI, so you install Agentics there.

## Configuration

1. Install `agentics@muehz` with [Copilot CLI](copilot-cli.md#install-and-discover).
2. Reload VS Code.
3. In Copilot Chat, run a skill as `/agentics:<skill>`, for example `/agentics:routing`.

You need no `settings.json` entry. A separate `chat.pluginLocations` route is not supported (VS Code also documents
workspace enablement overrides in `.github/copilot/settings.json` and `vscode://chat-plugin/install` deep links, while
Agentics keeps the Copilot CLI install flow). Organization policy can disable plugins (`chat.plugins.enabled`) or
restrict sources, so installing does not prove VS Code loaded anything.

To update, disable, or remove, [use Copilot CLI](copilot-cli.md#enable-disable-and-refresh) and reload VS Code.

## What has been verified

Verified on VS Code 1.148.0 (2026-12-10), Windows 11 x64, with `agentics@muehz` `v1.232.1` installed by Copilot CLI.

A maintainer checked in Copilot Chat that the plugin was found, routing worked, the startup hint arrived, `git status`
was allowed, all three guards blocked their test calls, and no MCP server was added. See the
[qualification matrix](qualification/README.md#vs-code-windows-x64).

Verified on VS Code 1.150.0 (2026-12-10): a clean command-line profile check only, not the plugin.

Verified on VS Code 1.151.0 (2026-12-28), Windows 11 x64: a clean isolated command-line profile check only, not the
plugin.

**Not verified:**

- What happens when the guard binary is missing, inside VS Code.
- The hook's direct launch of `bin/agx`, which is newer than the checks above.
- macOS, Linux, project-scope settings, and managed accounts.
- The Local harness (other than a maintainer report that startup worked), Claude and Codex harnesses, and subagent
  dispatch.

Everything else on this page comes from VS Code's docs and release notes through 1.151 (read 2026-12-28), not from
testing. Do not assume VS Code behaves like the CLI tools.

## Harnesses

The harness is what runs an agent session. The Copilot harness is the default since 1.143. **The Local harness is
deprecated and due for removal in February 2027.**

|                 | Copilot harness (default)                      | Local harness (deprecated)      |
| --------------- | ---------------------------------------------- | ------------------------------- |
| Runs on         | The Copilot SDK, as Copilot CLI does           | VS Code's built-in agent        |
| Closing VS Code | Session continues (1.150+)                     | Session stops                   |
| Subagents       | `task` tool; see [Copilot CLI](copilot-cli.md) | `agent/runSubagent` (below)     |
| Hooks           | Configuration and payloads depend on harness   | SDK policy hooks are not loaded |

**The Agentics hooks are not supported on the Local harness, and the guards may not run there.** They start through the
hook's `exec` field. VS Code documents [that field](https://code.visualstudio.com/docs/agent-customization/hooks) for
the Copilot harness and does not list it for the Local one, and GitHub documents it only for Copilot CLI. The guards may
not run in [cloud agent sessions](copilot-cli.md#known-limits) either. All of this is documented, not tested.

Agentics writes no VS Code hook settings and has no VS Code hook adapter; hooks come with the Copilot CLI plugin. VS
Code 1.151 adds preview programmatic tool calling (`chat.copilot.programmaticToolCalling.enabled`, off by default),
whose inner tool calls still follow normal permissions, hooks, and sandbox settings, and experimental custom agent
handoffs (`chat.agentHost.handoffs.enabled`).

## Live check

1. Note your configured MCP servers.
2. Install or update `agentics@muehz` with [Copilot CLI](copilot-cli.md#install-and-discover), with no
   `chat.pluginLocations` override, and reload VS Code (or the Insiders window).
3. In Copilot Chat, invoke `/agentics:routing`, then run the live checks for the
   [command guardian](../../hooks/REFERENCE.md#command-guardian-live-check),
   [release guardian](../../hooks/REFERENCE.md#release-guardian-live-check), and
   [secrets guardian](../../hooks/REFERENCE.md#secrets-guardian-live-check).
4. Check the MCP server list again. Agentics should add none.
5. Record the VS Code version and harness. Uninstall the test package in Copilot CLI, even if a check failed.

## Known limits

On the Copilot harness, file reads follow [Copilot CLI's limits](copilot-cli.md#known-limits). VS Code publishes no byte
cap for the Local harness. Neither was tested inside VS Code. See
[ADR 0025](../adr/0025-skill-files-are-capped-in-bytes.md).

## Orchestration

On the Copilot harness, see [Copilot CLI](copilot-cli.md#orchestration). On the deprecated Local harness, VS Code's docs
say each `agent/runSubagent` call is stateless (no follow-ups, so write self-contained prompts), nesting is off by
default, and a requested model cannot exceed the session's cost tier. None of this is tested with Agentics.
