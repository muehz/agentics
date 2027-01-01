# 07. Hooks

Hooks check tool calls before they run, if your tool loads and enables them. On Codex they do not run until you trust
them in `/hooks`. Read this when one blocks you.

| Hook                                                                     | Blocks                                         |
| ------------------------------------------------------------------------ | ---------------------------------------------- |
| [`command-guardian`](../../hooks/REFERENCE.md#command-guardian-overview) | Destructive commands                           |
| [`release-guardian`](../../hooks/REFERENCE.md#release-guardian-overview) | Listed deploy commands without a change record |
| [`secrets-guardian`](../../hooks/REFERENCE.md#secrets-guardian-overview) | Reading credential files and writing secrets   |

## When something is blocked

```text
That command was blocked. Explain why, and run the safe form instead.
```

```text
That call was blocked by secrets-guardian. Tell me what it matched, and do the task without reading or writing the secret.
```

A blocked call did not run. If a secret is already in a commit, log, or paste, consider rotating it.

## False positives

Try the suggested safe form first. Otherwise add a narrow allowlist entry:

- [`SECRETS_GUARD_ALLOWLIST`](../../hooks/REFERENCE.md#secrets-guardian-configuration) takes path substrings. Listing a
  real credential file stops it from being checked.
- [`COMMAND_GUARD_ALLOWLIST`](../../hooks/REFERENCE.md#command-guardian-environment-variables) takes command substrings.
  A match skips the whole command-guardian scan for that call, including other threats in it.

`SKIP_SECRETS_GUARD=true` and `SKIP_COMMAND_GUARD=true` turn a hook off. `SECRETS_GUARD_MODE=warn` and
`COMMAND_GUARD_MODE=warn` turn matches into warnings; input a guard cannot read or inspect is still denied. On Copilot
CLI and Antigravity, `warn` allows a match without showing any warning.

## Turn off a workflow rule

Some rules are team policy, such as draft-only PRs or no `npm publish` or NuGet push. Turn one off in
`.agentics/hooks.json` at the repository root, or in your home directory. The repository file wins.

```json
{
    "version": 1,
    "policy": {
        "draft_prs": false
    }
}
```

The block message names the key. If either file is invalid, both are ignored and every rule stays on. Safety rules have
no key here. Edit the file yourself; the hook denies an agent's usual ways of writing it, though not all of them. See
[all keys](../../hooks/REFERENCE.md#settings).

## What hooks do not protect

- They do not block merging a PR, force-pushing to `main` or `master`, or publishing a GitHub release. Use branch
  protection and rulesets.
- They do not check workflow approvals. Skills run [`agx flow`](../AISDLC.md#the-flow) for that.
- A hook that times out does not block the operation on Claude Code, Copilot CLI, or Codex.
- A missing hook binary blocks tool calls (see [details](../../hooks/REFERENCE.md#when-a-binary-is-missing)), but other
  adapter or internal errors may not.

## Team setup

Assign an owner for hook exceptions. If teammates see different behavior, compare their environment variables and
`.agentics/hooks.json` files.

To share hook settings, see [Claude Code settings](https://code.claude.com/docs/en/settings), the
[Copilot hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference), and
[Copilot enterprise onboarding](../surfaces/copilot-cli.md#enterprise-onboarding). Managed rollout of Agentics hooks has
not been tested on any tool, and a settings file committed to a repository is not organization enforcement.

Next: [08. Extend](08-extend.md)
