# 10. Update and troubleshoot

Update or remove Agentics, or fix an install that misbehaves.

## Update or remove Agentics

First [verify and unpack](01-setup.md#verify-and-unpack) the new release. Use its absolute path below, then check your
plugin list and rerun the [verify prompt](01-setup.md#verify). Updating one tool does not update the others.

Start a new session after every update. On Windows, session start also replaces the saved guard, and calls can be
blocked until it has. On Codex, trust the hooks again after every update.

### Claude Code

```bash
claude plugin uninstall agentics@muehz --keep-data --scope user
claude plugin marketplace remove muehz
claude plugin marketplace add "/path/to/new/verified/package" --scope user
claude plugin install agentics@muehz --scope user
```

This needs Claude Code 2.1.295 or later. Older versions do not support `onFailure`, so a guard that cannot run does not
block the call. See [which versions the guards need](01-setup.md#register-on-your-coding-tool).

Match the scope you installed with, then start a new session. To remove Agentics but keep its data, run only the first
command. [More](../surfaces/claude-code.md)

### Copilot CLI

```bash
copilot plugin uninstall agentics
copilot plugin marketplace remove muehz --force
copilot plugin marketplace add "/path/to/new/verified/package"
copilot plugin install agentics@muehz
```

This needs Copilot CLI 1.0.115 or later. Older versions block every guarded call.

Start a new session. To remove Agentics, run only the first command. [More](../surfaces/copilot-cli.md)

### Codex

```bash
codex plugin remove agentics@muehz
codex plugin marketplace remove muehz
codex plugin marketplace add "/path/to/new/verified/package"
codex plugin add agentics@muehz
```

Start a new session, then run `/hooks` to trust the hooks again. To remove Agentics, run only the first command.
[More](../surfaces/codex.md)

### Antigravity

```bash
agy plugin uninstall agentics
agy plugin install "/path/to/new/verified/package"
agy plugin list --json
```

Start a new session. [More](../surfaces/antigravity.md#install-and-discover)

### VS Code Copilot Chat

Update or remove it in [Copilot CLI](#copilot-cli), then reload VS Code. If an older setup added an Agentics entry to
`chat.pluginLocations` in `settings.json`, delete that entry only. [More](../surfaces/vscode.md#configuration)

## Find the symptom

| Symptom                                                                                                                                        | What to do                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A skill is missing                                                                                                                             | Check the plugin list on that tool, update it, and start a new session. Managed policy can also hide it.                                                                                                                         |
| Answers are generic                                                                                                                            | Rerun the [verify prompt](01-setup.md#verify) in a new session.                                                                                                                                                                  |
| Hook binary missing or download rejected                                                                                                       | Check the installed version and the error. A checksum mismatch discards the download; don't bypass it. See [details](../../hooks/REFERENCE.md#when-a-binary-is-missing).                                                         |
| Calls are blocked after an update, with `agx: the guard does not match the installed plugin`                                                   | Start a new session. Session start replaces the outdated guard. If calls stay blocked, check that the plugin folder is writable.                                                                                                 |
| On Windows, every guarded call is blocked without an `agx:` text (Claude Code: `ENOENT` for `bin/agx`; Copilot CLI: an operating system error) | On Copilot CLI, check that the version is 1.0.115 or later. Otherwise the guard is missing: start a new session while online. Session start [saves the guard](../../hooks/REFERENCE.md#when-a-binary-is-missing).                |
| On Windows, a dialog says "This app can't run on your PC"                                                                                      | `bin/agx.exe` is damaged. Close the dialog and start a new session, which replaces the file. On Antigravity, calls can go through [while the dialog is open](../adr/0029-pre-tool-hooks-launch-agx-directly.md#accepted-limits). |
| Codex hooks do not run                                                                                                                         | Run `/hooks` in a new session and trust the Agentics entries.                                                                                                                                                                    |
| A block looks wrong                                                                                                                            | See [Hooks](07-hooks.md).                                                                                                                                                                                                        |
