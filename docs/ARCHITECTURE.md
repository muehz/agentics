# Architecture

A map of this repository for people changing Agentics. To install and use it, start with the [README](../README.md).

Agentics is a single-plugin marketplace. The one plugin, `agentics`, ships skills, hooks and an adapter for each
supported coding tool. It ships no MCP server configuration: which MCP servers to connect is your choice.

## Repository Layout

```text
.
├── skills/                 # Shipped skills, one directory each
├── hooks/                  # Shipped hook configs, dispatcher and checksums
│   ├── go/                 # Go source for the hook and flow binary
│   └── bin/                # Built binaries, not committed
├── hooks.json              # Antigravity hook config
├── bin/                    # The agx launcher
├── .claude-plugin/         # Claude Code manifest; marketplace shared with Copilot CLI
├── .codex-plugin/          # Codex manifest
├── .agents/plugins/        # Codex marketplace
├── .antigravity-plugin/    # Antigravity manifest
├── .github/
│   ├── plugin/             # Copilot CLI manifest
│   ├── tools/              # Maintainer TypeScript, not shipped
│   ├── evals/              # Eval banks and results (data only)
│   ├── actions/, release/  # CI actions and release configuration
│   ├── scripts/            # cloud-setup.sh
│   └── workflows/          # CI, release, backlog grooming, reminders
└── docs/                   # Guide, surfaces, ADRs, maintainer procedures, work items (specs/)
```

Under `.github/tools/src/`, `plugin/` is the setup and validate CLI, `conformance/` the repository rules, `evals/` the
eval engine, `release/` the release command, and `boundaries/` the area check.

`AGENTS.md` is the guidance file for AI assistants. The repository keeps no `CLAUDE.md`, because Claude Code would read
it instead of `AGENTS.md`.

## What `agentics` Ships

### Skills

Each `skills/<name>/` holds a `SKILL.md` and optional references. The [skills index](../skills/README.md) lists them.
Every tool uses this one tree.

### Hooks

Three guards run before a tool call. A fourth callback at session start tells the agent where `agx` is.

| Guard              | What it blocks                                                                   |
| ------------------ | -------------------------------------------------------------------------------- |
| `command-guardian` | Destructive commands                                                             |
| `release-guardian` | Production-shaped deploys with no gate change record                             |
| `secrets-guardian` | Reading a credential into the transcript, or writing a secret to disk or a shell |

The hooks do **not** gate merging a pull request, force pushing `main` or `master`, or publishing a GitHub release. Use
branch protection, rulesets and repository permissions for those. Where a repository has none, or you are exempt, the
hooks will not stop you.

All guards are one Go binary per platform, using only the standard library. Each tool's config calls it through
`hooks/run-hook.cmd`; don't copy hook logic into a config.

| Tool        | Hook config                |
| ----------- | -------------------------- |
| Claude Code | `hooks/hooks.claude.json`  |
| Copilot CLI | `hooks/hooks.copilot.json` |
| Codex       | `hooks/hooks.codex.json`   |
| Antigravity | `hooks.json`               |

If the binary is missing, the dispatcher (unless fetching is turned off) downloads it from the release for the installed
version and keeps it only if it matches `hooks/SHA256SUMS`. If there is still no binary, the guard commands fail closed.
See [When a binary is missing](../hooks/REFERENCE.md#when-a-binary-is-missing). Optional `.agentics/hooks.json` files
tune workflow rules, not safety rules; see [settings](../hooks/REFERENCE.md#settings). Each guard is documented in the
[hooks reference](../hooks/REFERENCE.md).

### Flow state

Each work item records its phase, approvals and next step in an append-only `state.tsv`. Skills read and write it with
`agx flow <command>`, served by the same binary. It needs Git, not a shell, and never downloads anything. See
[flow state](../skills/execute/references/flow-state.md) and
[ADR 0012](adr/0012-flow-state-is-a-verb-on-the-hook-binary.md).

## How each tool loads it

| Tool        | Marketplace                        | Manifest used                |
| ----------- | ---------------------------------- | ---------------------------- |
| Claude Code | `.claude-plugin/marketplace.json`  | `.claude-plugin/plugin.json` |
| Copilot CLI | `.claude-plugin/marketplace.json`  | `.github/plugin/plugin.json` |
| Codex       | `.agents/plugins/marketplace.json` | `.codex-plugin/plugin.json`  |
| Antigravity | none                               | `.antigravity-plugin/`       |

VS Code has no manifest of its own. It picks up the Copilot CLI install; see
[VS Code](surfaces/vscode.md#configuration).

Copilot CLI takes the first manifest it finds: `.plugin/plugin.json`, `plugin.json`, `.github/plugin/plugin.json`, then
`.claude-plugin/plugin.json`. Never add either of the first two.

The Claude-compatible manifest references the canonical 26-skill roster. The Codex manifest references the canonical
26-skill tree. Copilot CLI ships all 26 skills in its manifest. Only hooks verified against Codex's lifecycle are
enabled in its config.

If you have another skill with the same name, Claude Code loads both (plugin skills are namespaced), Copilot CLI takes
the first found (project skills override plugins), and VS Code documents no rule. Details are in the
[surface pages](surfaces/README.md).

## Area boundaries

The repository has four areas. A check fails when one reaches where it shouldn't.

| Area     | Directory       | May depend on                                                       |
| -------- | --------------- | ------------------------------------------------------------------- |
| `hooks`  | `hooks`         | No Go module, ever                                                  |
| `evals`  | `.github/evals` | Data only, no code (the engine lives in `tools`)                    |
| `tools`  | `.github/tools` | No other area                                                       |
| `skills` | `skills`        | Skill scripts use only Node built-ins and their own skill directory |

| Rule                 | Fails when                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `area-go-require`    | `hooks/go/go.mod` has a `require` or `replace`                                                                     |
| `area-go-module-set` | There is another `go.mod` or any `go.work` at the root, in `hooks`, `evals`, `skills`, `.github/tools` or `tools/` |
| `area-ts-import`     | A file in `tools` imports a repository file outside `tools` (`node_modules` doesn't count)                         |
| `area-ts-dependency` | The root workspace list isn't just `.github/tools`, or its `package.json` depends on a local directory             |
| `area-skill-import`  | A script under `skills/<name>/` imports anything outside that skill, other than Node built-ins                     |
| `area-codeowners`    | `CODEOWNERS` has no entry for an area                                                                              |

The two Go rules run in the conformance `repo` domain; `npm run test:boundaries` runs the rest. See
[how to run it](../CONTRIBUTING.md#area-boundaries).

## Validation and CI

`npm run plugin:validate` runs the conformance rules, typecheck, tool tests and area check; the rules include the hook
checks. [Contributing](../CONTRIBUTING.md#validate-before-opening-a-pr) covers what else to run.

CI picks test suites from the areas a change touches, using `.github/tools/src/scripts/ci-areas.ts`. Uncertain or
unrecognized changes run everything. Skills count toward the hook tests, which read real skill files. The eval engine
has its own `test-evals.yml` and `test-evals-native.yml` workflows. CI never runs paid model evaluations.

## Releases

A maintainer dispatches `.github/workflows/release.md` on `main`. It computes the version from squash commit subjects,
waits for a reviewer, commits the five manifest versions, tags, rebuilds and verifies the assets, attests them and
publishes. See [releasing](../CONTRIBUTING.md#releasing), the [runbook](maintainers/release-runbook.md),
[ADR 0007](adr/0007-release-version-is-computed-from-subjects.md) and
[ADR 0010](adr/0010-releases-are-dispatched-and-published-as-real-releases.md).

## More

- [Docs index](README.md)
- [Charter](CHARTER.md)
- [Third-party notices](../THIRD_PARTY_NOTICES.md)
