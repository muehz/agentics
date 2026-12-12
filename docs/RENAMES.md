# Renames and retirements

Record each skill, agent, hook, and surface rename or retirement made in this repository. Add one row in the same pull
request as the change, newest last. Explain the reason and point to the replacement when one exists.

Skill bodies describe the current behavior. Put migration guidance in the commit that makes the change. See
[CONTRIBUTING.md](../CONTRIBUTING.md) for the change-record convention.

| Old                                                                                                          | New                                                                                                         | When       | PR   | Why                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ---------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run plugin:vscode`, `--vscode`, `--vscode-insiders` (and separate VS Code `chat.pluginLocations` setup) | Copilot CLI inheritance (`npm run plugin:setup`; [VS Code configuration](surfaces/vscode.md#configuration)) | 2026-12-11 | #105 | VS Code inherits plugins installed through Copilot CLI (`~/.copilot/installed-plugins/`), making a separate `chat.pluginLocations` configuration path and CLI flag redundant (issue #95). |
