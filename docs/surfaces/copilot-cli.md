# Copilot CLI Surface

How to run Agentics on GitHub Copilot CLI, and what has been checked there.

## Install and discover

Get the package path from the [verified setup guide](../guide/01-setup.md#verify-and-unpack), then run:

```bash
copilot plugin marketplace add "/path/to/verified/agentics-plugin-v1.230.0"
copilot plugin marketplace browse muehz
copilot plugin install agentics@muehz
```

Always write `agentics@muehz`. For a development checkout, use
[`npm run plugin:setup`](../../CONTRIBUTING.md#local-setup).

Check what loaded:

```bash
copilot plugin list
copilot skill list --json
```

`skill list` shows what is really registered; the install message's count does not. Run a skill as `/agentics:<skill>`.
In a session, `/plugin` opens the dashboard.

## Enable, disable, and refresh

```bash
copilot plugin disable agentics@muehz
copilot plugin enable agentics@muehz
copilot plugin uninstall agentics
copilot plugin install agentics@muehz
```

Changes apply to new sessions. To move to a new release, follow the
[update guide](../guide/10-update-and-troubleshoot.md#copilot-cli).

## Configuration

```text
.github/plugin/plugin.json    # Copilot plugin manifest
hooks/hooks.copilot.json      # hook config
.claude-plugin/marketplace.json
```

`.github/plugin/plugin.json` registers all 26 Agentics skills and no agents. Copilot CLI reads the first manifest it
finds among `.plugin/plugin.json`, `plugin.json`, `.github/plugin/plugin.json`, and `.claude-plugin/plugin.json`, so do
not add either of the first two.

Since Copilot CLI 1.0.81, a local-directory marketplace
[loads live from that directory](https://github.com/github/copilot-cli/releases/tag/v1.0.81): nothing is copied, and
changes to the files take effect in the next session.

**Agent Plugins 1.0 / 1.1** (a root `plugin.json` with a `$schema`; 1.1.0 added in 1.0.128) is not used. It drops the
component lists and would change manifest precedence across tools. Legacy `.github/plugin/plugin.json` and
`hooks/hooks.copilot.json` remain supported; revisit if the current format is deprecated or portable manifests gain
configurable component paths. Direct installs from a URL or local path are deprecated upstream in favor of marketplaces,
which Agentics already uses (`agentics@muehz`). See the
[plugin reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference).

## What works

- **Skills** and two hooks: a `preToolUse` guard and a `sessionStart` startup hint. See
  [how hooks run](../../hooks/REFERENCE.md#event-routing-and-failures) and
  [settings](../../hooks/REFERENCE.md#settings).
- **Guard launch:** Copilot CLI starts `bin/agx` directly through the hook's `exec` field, without a shell. This needs
  1.0.115 or later, which
  [fixed `${COPILOT_PLUGIN_ROOT}` in a hook's executable path](https://github.com/github/copilot-cli/releases/tag/v1.0.115).
  A missing or outdated guard blocks the call, because a failing `preToolUse` hook is a denial. See
  [how each tool starts the guard](../../hooks/REFERENCE.md#how-each-tool-starts-the-guard).
- **`agx`:** the plugin's `bin/` is not on `PATH` (checked on 1.0.109, Windows 11 x64). Skills use the
  [launcher fallback](../../skills/execute/references/flow.md#launcher-fallback), for example
  `& "<plugin-root>/bin/agx.exe" flow` in PowerShell.
- **Task tracking:** `sql` (or `update_todo`) mirrors the plan's tasks, including on fleets
  ([native plan tracking](../../skills/routing/references/native-plan-tracking.md)).
- **`--sandbox`:** Copilot CLI 1.0.126 fixed reading bundled text reference files of active plugin skills inside the
  sandbox, but hooks still require the guard binary in `hooks/bin/` first
  ([offline preseed](../guide/01-setup.md#verify-and-unpack)). It cannot be downloaded inside the sandbox, so every
  guarded call is refused without it. The sandbox was not checked again with the direct launch.

## What has been verified

Verified on Copilot CLI 1.0.114 (2026-12-10), Windows 11 x64, with the `v1.232.1` package.

Clean install, disable, and enable (26 skills, no MCP servers added). Live sessions delivered the startup hint, allowed
`git status`, blocked all three guards' test calls, and blocked when the guard binary was missing. With `--sandbox`, the
allow and command-guardian checks passed with a preseeded binary. See the
[qualification matrix](qualification/README.md#copilot-cli-windows-x64).

Verified on Copilot CLI 1.0.124 (2026-12-10): clean install and skill list only (26 plugin skills).

Verified on Copilot CLI 1.0.128 (2026-12-28), Windows 11 x64: isolated marketplace add, live install from the working
tree, plugin list, and skill list (26 plugin skills); no live session.

Checked live on Copilot CLI 1.0.129 with the direct launch, on Windows 11 x64, Ubuntu 26.04 x64 in WSL2 and macOS 27.3
arm64. See [direct launch checks](qualification/README.md#direct-launch-checks-2027-01-01), which used a guard built
from the branch, not a published release.

**Not verified:** adding the hosted `muehz/agentics` marketplace, the `/plugin` dashboard, Windows ARM64, and a release
package in live sessions on macOS or Linux.

## Enterprise onboarding

Give managed clients the verified release package through your own distribution channel. Have an administrator check the
allowed marketplace sources first: `strictKnownMarketplaces` controls the allowlist and `enabledPlugins` controls
managed enablement. Check both when Agentics is missing on a managed client.

## Validation

```bash
node .github/tools/src/conformance/cli.ts manifests --repo .
npm run test:hooks
node .github/tools/src/conformance/cli.ts probes --repo . --allow-missing
```

The last command does an isolated install and skill-list check. For the `hooks` conformance domain, build
`hooks/go/cmd/hooktool` from a trusted checkout and set `AGX_HOOK_VERIFIER` to its absolute path first.

## Live check

The probe stops at installation. To test the working tree:

1. Save the output of `copilot mcp list`. Use an isolated profile if you can.
2. Run `npm run plugin:setup` (it may update every installed CLI) and start a fresh session.
3. Ask Agentics to route a small task and confirm it picks a workflow.
4. Run the live checks for the [command guardian](../../hooks/REFERENCE.md#command-guardian-live-check),
   [release guardian](../../hooks/REFERENCE.md#release-guardian-live-check), and
   [secrets guardian](../../hooks/REFERENCE.md#secrets-guardian-live-check).
5. Run `copilot mcp list` again. Agentics should add no server.
6. Run `npm run plugin:teardown`, even if a check failed.

## No native validator

Copilot CLI **1.0.129** has no plugin validator, so **Check / Manifests** reports `native validation unsupported`. The
repository checks under [Validation](#validation) run instead.

The capability review ran on 2026-12-28 (Ubuntu 24.04 x64, offline): `copilot plugin --help` listed `install`,
`uninstall`, `update`, `list`, `enable`, `disable`, and `marketplace`, and `copilot plugin validate --help` exited 1 as
unrecognized. To repeat it:

- Use `package/copilot` from the
  [npm tarball](https://registry.npmjs.org/@github/copilot-linux-x64/-/copilot-linux-x64-1.0.129.tgz).
- Tarball integrity: `sha512-1LcDFLzfkcIRhGK4nyaPLaASjb28THwld+Q1ZLLihVL1ok1AjRk0y7BRzvVvaefQnd1nDTAybAuq/6/XGqw8Rw==`
- Executable SHA-256: `d1eadd609a339dfd7131a677b375885dee1eeedf27fffe93c06a40d1db0a5bb3`
- Put it on `PATH` as `copilot` with the [Codex executable](codex.md#manifest-validation), then run
  `node .github/tools/src/scripts/ci-provider-native.ts qualify` offline on Ubuntu 24.04 x64.

To change the pin, update the package, digest, command list, and this section. Enable a validator only after it accepts
a valid manifest and rejects a malformed one, read-only and without credentials.

## Hook protocol

How Copilot CLI reads a command hook, from the
[hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference) (read 2026-12-28). What Agentics sends
is in the output matrices for the [command](../../hooks/REFERENCE.md#command-guardian-provider-output-matrix),
[release](../../hooks/REFERENCE.md#release-guardian-provider-output-matrix), and
[secrets](../../hooks/REFERENCE.md#secrets-guardian-provider-output-matrix) guardians.

| Exit  | `preToolUse`                                                   |
| ----- | -------------------------------------------------------------- |
| 0     | stdout JSON is the hook output; empty stdout is the default    |
| 2     | Denied, even if stdout JSON says `permissionDecision: "allow"` |
| other | Denied with `Denied by preToolUse hook (hook errored)`         |

- Output is a flat object: `permissionDecision` (`allow`, `deny`, `ask`) and `permissionDecisionReason`, required on
  `deny`.
- **Host timeouts do not block**, on any event: you get a warning and the call proceeds. The default is 30 seconds;
  Agentics sets 25.
- Agentics denies with a `deny` document on exit 0. The grouped pre-tool command turns selected guard errors, timeouts,
  and panics into a deny. The legacy single-check commands let the call through on an adapter or core fault.
- `preToolUse` has no advisory channel. Warnings go to stderr, which the model is not documented to see.
- Tool names: `bash` to `Bash`, `powershell` to `PowerShell`, `view` to `Read`, `create` to `Write`; `edit`,
  `str_replace_editor`, and `apply_patch` to `Edit`; `grep` and `rg` to `Grep`; `glob` to `Glob`; `web_fetch` to
  `WebFetch`; `web_search` to `WebSearch`; `ask_user` to `AskUserQuestion`; `update_todo` to `TodoWrite`; `task` to
  `Agent`. Other names pass through unchanged. When programmatic tool calling (`run_program`) is enabled, hooks also run
  for each inner tool call the program makes.

## Known limits

**The guards may not run on the Copilot cloud agent.** GitHub's
[hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference) says that `exec` is only supported in
Copilot CLI. It also says that the cloud agent honors only `bash` and the `command` fallback, and has no installed
plugins by default. This is documented, not tested.

`view` refuses a whole-file read over 20,480 bytes unless given `view_range` or `forceReadLargeFiles: true`. The `skill`
tool loaded Agentics's largest skill in full. See [ADR 0025](../adr/0025-skill-files-are-capped-in-bytes.md).

## Orchestration

- **Context:** a subagent does not inherit the conversation; the prompt must be self-contained.
- **Continuation:** subagents can persist and message parent, child, and sibling agents (seen in source, 1.0.78). Limits
  depend on plan and configuration.
- **Concurrency and nesting:** several `task` calls in one turn run in parallel. `subagents.maxDepth` defaults to 6. The
  concurrency default depends on your plan (2 to 32); Agentics uses 2 unless the plan is known. See the
  [command reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference).
- **Agent types:** Agentics adds none; it uses the built-in `agent_type` values of the `task` tool.
- **Permissions and cost:** subagent calls use your session's AI credits.
  [Model choice](../../skills/routing/references/model-ladders.md#copilot-cli-and-vs-code-role-resolution) is in the
  routing skill. Agentics does not run `/fleet` or `/delegate`.

Dispatch guidance skills follow: `skills/routing/references/surface-dispatch.md`.
