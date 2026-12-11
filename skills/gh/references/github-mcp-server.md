# GitHub MCP server instructions

**Source**: [github/github-mcp-server](https://github.com/github/github-mcp-server/tree/main/pkg/github) **Mapping
File**:
[pkg/workflow/data/github_toolsets_permissions.json](https://github.com/github/gh-aw/blob/main/pkg/workflow/data/github_toolsets_permissions.json)
**Server version**: v1.10.1 **Last Updated**: 2026-08-21

## Overview

The server runs in two modes:

- **Remote mode**: Connects to GitHub's hosted MCP endpoint (`https://api.githubcopilot.com/mcp/`)
- **Local mode**: Runs the server as a local subprocess: the `github-mcp-server` binary (`github-mcp-server stdio`) or
  its Docker image `ghcr.io/github/github-mcp-server`

### Authentication

**Remote mode**: Uses a Bearer token in the Authorization header:

```text
Authorization: Bearer <github-token>
```

**Read-only mode**: Add the `X-MCP-Readonly: true` header to restrict to read operations only:

```text
X-MCP-Readonly: true
```

**Local mode**: Reads a token from the `GITHUB_PERSONAL_ACCESS_TOKEN` environment variable. The upstream README also
documents an OAuth login for the local server, which the token overrides when both are set.

## Configuration

### In agentic workflows

```yaml
tools:
    github:
        toolsets: [default] # or specific toolsets
        # Optional: GitHub App authentication
        app-id: ${{ vars.APP_ID }}
        private-key: ${{ secrets.APP_PRIVATE_KEY }}
```

> **Do NOT use `mode: remote`** in GitHub Actions workflows. Remote mode requires a PAT or GitHub App token with MCP
> access, so `GITHUB_TOKEN` does not work. The default `mode: local` (Docker-based) works with `GITHUB_TOKEN`. Always
> use `mode: local`.

### Toolset options

- `[default]`: the six default toolsets below
- `[all]`: Enable all toolsets
- Specific toolsets: `[repos, issues, pull_requests, discussions]`
- Extend defaults: `[default, discussions, actions]`

## Recommended default toolsets

The server marks these six toolsets `Default: true`. An unconfigured server exposes them:

| Toolset         | Rationale                                                                                     |
| --------------- | --------------------------------------------------------------------------------------------- |
| `context`       | Identity and team awareness (`get_me`, `get_teams`), which GitHub-aware agents need           |
| `repos`         | Core repository operations (read files, list commits/branches), which most workflows need     |
| `issues`        | Issue management (read, comment, create), common in CI/CD and automation workflows            |
| `pull_requests` | PR operations (read, create, review), which are critical for code review and merge automation |
| `users`         | User lookup (`search_users`)                                                                  |
| `copilot`       | Copilot assignment and review requests (`assign_copilot_to_issue`, `request_copilot_review`)  |

**Enable explicitly when needed** (not in defaults):

| Toolset                 | When to Enable                                         |
| ----------------------- | ------------------------------------------------------ |
| `actions`               | Workflow introspection and the ability to trigger runs |
| `code_quality`          | Code quality findings                                  |
| `code_security`         | Code scanning alert management                         |
| `copilot_issue_intents` | Intent-aware Copilot issue assignment (opt-in)         |
| `dependabot`            | Dependency vulnerability management                    |
| `discussions`           | Community discussion workflows                         |
| `gists`                 | Gist creation and management                           |
| `git`                   | Low-level Git reads (`get_repository_tree` only)       |
| `labels`                | Label management automation                            |
| `notifications`         | Notification processing agents                         |
| `orgs`                  | Organization-level security advisories                 |
| `projects`              | GitHub Projects automation (requires PAT)              |
| `secret_protection`     | Secret scanning alert management                       |
| `security_advisories`   | Advisory database queries                              |
| `stargazers`            | Star/unstar repository operations                      |

There is **no `search` toolset**. Each search tool lives in the toolset it searches:

- `repos`: `search_code`, `search_commits`, and `search_repositories`
- `issues`: `search_issues`
- `pull_requests`: `search_pull_requests`
- `orgs`: `search_orgs`
- `users`: `search_users`

## Tools by toolset

Moved to [github-mcp-tools.md](github-mcp-tools.md#tools-by-toolset).

## Best practices

### Controls that narrow what the server exposes

Agentics ships **no MCP server configuration**. The consumer configures the server in host-level or project-level
config. The server-side controls below are advisory.

| Control                 | Local flag        | Remote header          | Effect                                                                                       |
| ----------------------- | ----------------- | ---------------------- | -------------------------------------------------------------------------------------------- |
| Read-only               | `--read-only`     | `X-MCP-Readonly: true` | Strictest. Every write tool disappears. It overrides everything else.                        |
| Exclude specific tools  | `--exclude-tools` | `X-MCP-Exclude-Tools`  | Hard removal by name. Beats both toolset enablement and per-tool enablement.                 |
| Enable toolsets         | `--toolsets`      | `X-MCP-Toolsets`       | Which groups are registered.                                                                 |
| Enable individual tools | `--tools`         | `X-MCP-Tools`          | Adds named tools on top of the enabled toolsets.                                             |
| Lockdown                | `--lockdown-mode` | `X-MCP-Lockdown: true` | Filters untrusted content. **Not a security boundary** — GitHub describes it as best-effort. |

**Excluded tools win over both `--toolsets` and `--tools`**: an excluded name stays gone even when its toolset is
enabled and the tool is named explicitly. In HTTP mode an operator-set lockdown is an upper bound. A request header can
turn lockdown on for itself but can never turn off what the operator set.

**Recommended exclusions for an automated session**: `merge_pull_request` and `delete_repository`. Merging follows
[Repository policy](../SKILL.md#repository-policy). Deleting a repository is an unconditional human action. A missing
tool cannot be called at all.

Treat prompt-injection risk from issue and PR bodies as unmitigated by lockdown.

### Permission requirements

Most toolsets work with the default `GITHUB_TOKEN` in GitHub Actions. Exceptions:

- `projects`: Requires a PAT (Personal Access Token) with `project` scope. `GITHUB_TOKEN` lacks it
- Security toolsets (`code_security`, `dependabot`, `secret_protection`, `security_advisories`): Require
  `security-events` permission. `security_advisories` (write) requires `security-events: write`
- `actions` (write for `actions_run_trigger`): Requires `actions: write` permission
- Other write operations: Require the token permissions listed under `write_permissions` in the JSON mapping

### Token scopes for remote mode

Remote mode with a PAT uses these token scopes:

- Basic read: `repo` scope
- Issues/PRs write: `repo` scope (covers everything)
- Projects: `project` scope
- Gists: `gist` scope
- Notifications: `notifications` scope
