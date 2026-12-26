# 10. Update and troubleshoot

Update or remove Agentics, or fix an install that misbehaves.

## Update or remove Agentics

First [verify and unpack](01-setup.md#verify-and-unpack) the new release. Use its absolute path below, then check your
plugin list and rerun the [verify prompt](01-setup.md#verify). Updating one tool does not update the others.

### Claude Code

```bash
claude plugin uninstall agentics@muehz --keep-data --scope user
claude plugin marketplace remove muehz
claude plugin marketplace add "/path/to/new/verified/package" --scope user
claude plugin install agentics@muehz --scope user
```

Match the scope you installed with, then run `/reload-plugins`. To remove Agentics but keep its data, run only the first
command. [More](../surfaces/claude-code.md)

### Copilot CLI

```bash
copilot plugin uninstall agentics
copilot plugin marketplace remove muehz --force
copilot plugin marketplace add "/path/to/new/verified/package"
copilot plugin install agentics@muehz
```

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

[More](../surfaces/antigravity.md#install-and-discover)

### VS Code Copilot Chat

Update or remove it in [Copilot CLI](#copilot-cli), then reload VS Code. If an older setup added an Agentics entry to
`chat.pluginLocations` in `settings.json`, delete that entry only. [More](../surfaces/vscode.md#configuration)

## Find the symptom

| Symptom                                  | What to do                                                                                                                                                               |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A skill is missing                       | Check the plugin list on that tool, update it, and start a new session. Managed policy can also hide it.                                                                 |
| Answers are generic                      | Rerun the [verify prompt](01-setup.md#verify) in a new session.                                                                                                          |
| Hook binary missing or download rejected | Check the installed version and the error. A checksum mismatch discards the download; don't bypass it. See [details](../../hooks/REFERENCE.md#when-a-binary-is-missing). |
| Codex hooks do not run                   | Run `/hooks` in a new session and trust the Agentics entries.                                                                                                            |
| A block looks wrong                      | See [Hooks](07-hooks.md).                                                                                                                                                |
