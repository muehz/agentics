# Agentics hooks

Three guards check what your coding agent is about to do and deny risky tool calls before they run. They work with
Claude Code, Copilot CLI, Codex, and Antigravity. On Codex they do not run until you use `/hooks` to trust the Agentics
entries, again after every upgrade. You don't invoke them. Read this when one blocks you, or before you rely on one.

They are guardrails against mistakes, **not a security boundary**.

## What they block

| Guard              | Blocks                                                                                                                                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `command-guardian` | [Dangerous operations](REFERENCE.md#command-guardian-threat-categories), such as broad `rm -rf`, `DROP TABLE`, downloads piped into a shell, file uploads with `curl`, and `--no-verify`. Also non-draft pull requests, `npm publish`, and NuGet pushes, unless you switch those rules off. |
| `release-guardian` | [Named deployment commands](REFERENCE.md#release-guardian-threat-categories), such as `kubectl apply` or `terraform apply`, unless you supply a change record. It does not check whether the target is production.                                                                          |
| `secrets-guardian` | [Reading credential files](REFERENCE.md#secrets-guardian-coverage-policy) (`.env`, SSH private keys, cloud credentials, and others), printing secrets, and writing secret values.                                                                                                           |

The guards also read local shell and PowerShell scripts that a command calls, in
[supported forms](REFERENCE.md#command-guardian-script-invocation). This includes `source ./settings` and `. ./settings`
without a file extension. The guards refuse `shopt` with `expand_aliases` under any flag.

Across all four hosts, `gh repo delete` and [GitHub MCP](REFERENCE.md#command-guardian-github-mcp-tools) repository
deletion are blocked. The guards recognize hyphenated prefixes such as `github-mcp-server-` and check protected files.
Command-guardian treats recognized GitHub tool prose as data. For Git commit messages and heredocs, see
[when text counts as data](REFERENCE.md#command-guardian-false-positive-controls).

For `kubectl` v1.32 and `helm` v3.17 the [deployment rules](REFERENCE.md#release-guardian-threat-categories) require
attached `--dry-run=client` on `kubectl apply` or Helm install and upgrade previews. Helm also needs `--hide-secret`.
The [secret checks](REFERENCE.md#secrets-guardian-coverage-policy) apply independently.

## When a call is blocked

The call does not run, and the agent gets the reason. `command-guardian` also suggests a safer way. Ask the agent to use
it. If the action is yours to take, run it in your own terminal.

The guards also refuse some things they cannot inspect. Match the retry to the reason.

- **Environment override.** Remove the override and use the inherited environment or a known absolute executable path.
  Moving the assignment into a script can trigger a second refusal. If the script needs a different environment, ask the
  operator to configure it before starting the session.
- **Uncertain directory or file list.** A directory change can fail. From the original working directory, try
  `rg --no-config -e needle ./docs/*.txt` or name the files explicitly. For a deletion, first check the intended
  targets, then use one verified literal path.
- **Earlier command could change the script.** For `npm test && bash ./deploy.sh`, run `npm test` in its own tool call.
  Run the script in a separate call only if the tests pass. Keep the original order and failure handling when splitting
  other commands.

The [refusal reasons](REFERENCE.md#command-guardian-refusal-reasons) list the other fixes.

## Get past a false positive

Try the safe form first. Then use the narrowest control that works. Set environment variables where you launch your
coding tool, then restart it.

| Control                                              | Effect                                                                                                |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `COMMAND_GUARD_ALLOWLIST`                            | Comma-separated substrings. A match skips command rules after the protected file-tool checks.         |
| `SECRETS_GUARD_ALLOWLIST`                            | Comma-separated path substrings to skip. It does not exempt secret values written in a shell command. |
| `COMMAND_GUARD_MODE=warn`, `SECRETS_GUARD_MODE=warn` | Findings warn instead of deny. On Copilot CLI and Antigravity you see no warning.                     |
| `SKIP_COMMAND_GUARD=true`, `SKIP_SECRETS_GUARD=true` | Turns that guard off.                                                                                 |

Warn mode still denies input a guard cannot read. `secrets-guardian` also still denies commands, scripts, and file
patterns it cannot inspect.

For [settings writes](REFERENCE.md#command-guardian-settings), PowerShell must bind a real `-WhatIf` switch. That
preview does not exempt Git hook removal, destructive deletion or script writes. A move checks both source and
destination.

Codex rejects a malformed `permission_mode` before skip switches. Grouped calls deny and single checks report an error.
Antigravity keeps its separate `NULOnly` checks for `transcriptPath` and `modelName`. See
[event routing](REFERENCE.md#event-routing-and-failures).

### Turn off a workflow rule

Some blocks enforce workflow rather than safety. Turn one off in `.agentics/hooks.json`, at the repository root or in
your home directory:

```json
{ "version": 1, "policy": { "draft_prs": false } }
```

A block from one of these rules names the key. [Settings](REFERENCE.md#settings) lists them all. If either file is
invalid, both are ignored and every rule stays on. Edit these files yourself: the guard denies the agent's usual ways of
writing them.

### Allow a deployment

1. Run `/agentics:gate change` to write a change record.
2. Set `AGX_RELEASE_RECORD` to its path where you launch your coding tool, and restart the tool.
3. Unset it after the release.

The record must have the `# Change Record:` heading and have been modified in the last 24 hours. It is an
acknowledgment, not a checked approval. `release-guardian` has no warn mode, skip variable, or allowlist. See its
[configuration](REFERENCE.md#release-guardian-configuration) to limit it to named environments.

### What you cannot lift this way

- The `command-guardian` variables never lift the deployment gate.
- Settings files cannot turn off the rules for destructive commands, credential reads, or secrets.
- `policy.require_deploy_record: false` still gates deletions, such as `terraform destroy` or `kubectl delete`, and
  deployment calls the guard cannot read.
- A change record does not allow a dangerous command or a secret read.

## Limits

- Checks match the text of a call. Obfuscated or encoded commands, shell aliases, and commands built at run time can get
  through.
- Python and Node source files are not read. Deployment tools that are not on the list pass.
- For reads, `secrets-guardian` judges the path, not the content. A key pasted into an ordinary file can be read.
- Only some MCP tools are inspected, and nothing is checked after a tool call.
- Forced pushes, pull request merges, and GitHub release publishing are **not** blocked. Use branch protection and
  repository permissions.
- A host timeout or a hook error can let a call through on some hosts.

## If the binary is missing

The guards run from a binary for your platform. On Windows, session start on Claude Code, Copilot CLI and Antigravity
saves it in the plugin folder as `bin/agx.exe`, and each call starts that file. After an update, start a new session so
that the saved file matches the plugin. Until then, calls can be blocked.
[How each tool starts the guard](REFERENCE.md#how-each-tool-starts-the-guard) covers the other systems and Codex.

If no verified copy is installed or cached, the hook first checks the plugin version's GitHub Release `SHA256SUMS`
against the runtime checksums in the installed `hooks/SHA256SUMS`. Only when they agree does it download the binary,
verify its hash and cache it. Later calls verify the cached bytes locally and need no network. If either download fails,
the checksums disagree or fetching is disabled with `AGX_NO_FETCH` on a cache miss, guarded tool calls are **denied**.
Overriding the download host with `AGX_RELEASE_URL` changes only where bytes are fetched from and never supplies trust
or bypasses `hooks/SHA256SUMS`. A launcher run directly from a source checkout likewise trusts only `hooks/SHA256SUMS`
and ignores `hooks/BUILD-SHA256SUMS`. To install offline, follow the
[verified setup](../docs/guide/01-setup.md#verify-and-unpack). More in
[When a binary is missing](REFERENCE.md#when-a-binary-is-missing).

## Maintainer build

Run from the repository root, with the Go version in [`go/go.mod`](go/go.mod).

```bash
make -C hooks/go build-all    # build the binaries and rewrite hooks/BUILD-SHA256SUMS
make -C hooks/go verify       # read-only rebuild check against hooks/BUILD-SHA256SUMS
go test -C hooks/go ./...     # run the tests
```

Commit `hooks/BUILD-SHA256SUMS` when a build changes it. Leave `hooks/SHA256SUMS` to the release workflow: `build-all`
never writes it, and `verify` never modifies local files. Tests read headings and tables in
[REFERENCE.md](REFERENCE.md), so change them together with the code.

Running `hooks/run-hook.cmd` or `bin/agx` directly from the checkout selects only release-verified bytes matching
`hooks/SHA256SUMS`, even when `hooks/bin/` holds a newer local build matching `hooks/BUILD-SHA256SUMS`. To build and
select the staged executable for unpublished source, run offline `npm run plugin:setup` — it invokes `stage-dev` to
build a private overlay (all six runtimes, `bin/agx.exe`, and a matching staged `hooks/SHA256SUMS`) under
`${XDG_CACHE_HOME:-$HOME/.cache}/agentics-local-marketplace` without changing the checkout's `hooks/SHA256SUMS`. Run
`npm run plugin:status` to see the stage path, then invoke the staged plugin or launchers (for example
`claude --plugin-dir <stage-path>`, `<stage-path>/bin/agx`, or
`AGX_NO_FETCH=1 <stage-path>/hooks/run-hook.cmd --provision-only` to confirm the exact staged binary path).

The same binary runs [`agx`](REFERENCE.md#flow-cli), the helper that skills use to record approvals and task progress.
On a bound branch, the startup hint can add a line such as `Flow: csv-export · execute · 3/7 · next task-4`. If
inspection exceeds the [startup budget](REFERENCE.md#flow-cli), the launcher hint remains available and you can run
`agx flow` directly.
