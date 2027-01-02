# Architecture

A map of this repository for people changing Agentics. To install and use it, start with the [README](../README.md).

Agentics is a single-plugin marketplace. The one plugin, `agentics`, ships skills, hooks and an adapter for each
supported coding tool. It ships no MCP server configuration: which MCP servers to connect is your choice.

## Repository Layout

```text
.
├── skills/                 # Shipped skills, one directory each
├── hooks/                  # Shipped hook configs, dispatcher, release SHA256SUMS and source BUILD-SHA256SUMS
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

All guards are one Go binary per platform, using only the standard library. For a guarded call, Claude Code, Copilot CLI
and Antigravity start `bin/agx` directly, and Codex starts the dispatcher, `hooks/run-hook.cmd`. Session start uses the
dispatcher on every tool. On Windows, except on Codex, it also saves the verified guard as `bin/agx.exe`. See
[how each tool starts the guard](../hooks/REFERENCE.md#how-each-tool-starts-the-guard) and
[ADR 0029](adr/0029-pre-tool-hooks-launch-agx-directly.md). Don't copy hook logic into a config.

| Tool        | Hook config                |
| ----------- | -------------------------- |
| Claude Code | `hooks/hooks.claude.json`  |
| Copilot CLI | `hooks/hooks.copilot.json` |
| Codex       | `hooks/hooks.codex.json`   |
| Antigravity | `hooks.json`               |

If no verified binary is available locally and fetching is enabled, the dispatcher checks the release for the version in
`.claude-plugin/plugin.json`. Its `SHA256SUMS` must agree with every installed runtime digest before the dispatcher
downloads the binary. It caches only bytes matching that digest. Verified cache hits need no network. Installed
launchers (`hooks/run-hook.cmd`, `hooks/fetch-hook.ps1`, `bin/agx`, and `bin/agx.exe`) trust only `hooks/SHA256SUMS` and
ignore `hooks/BUILD-SHA256SUMS`, even in a checkout containing both files. `AGX_RELEASE_URL` overrides only download
transport and cannot supply trust. If there is still no verified binary, the guard commands fail closed. Unpublished
source is exercised offline through isolated staging (`npm run plugin:setup` via `hooktool stage-dev`, or temporary
native staging in `validate-manual.yml`), never by relaxing checkout launchers. See
[When a binary is missing](../hooks/REFERENCE.md#when-a-binary-is-missing). Optional `.agentics/hooks.json` files tune
workflow rules, not safety rules; see [settings](../hooks/REFERENCE.md#settings). Each guard is documented in the
[hooks reference](../hooks/REFERENCE.md).

### Flow state

The same binary serves `agx flow` and its four subcommands, `enter`, `approve`, `done` and `close`. It computes the
phase and next step from the work folder's files, approved snapshots under `<git-common-dir>/agentics/approved/`, the
branch's `agentics-flow` Git config binding and the task checkboxes in `plan.md` or `brief.md`. It keeps no event log.
`--for <tool>` prints the update for the host's native task tracker. The same validation policy keeps repair possible
when a downstream plan is incomplete and requires a valid checklist before execution. On a bound branch, `SessionStart`
adds an optional flow line when inspection fits its [input budget](../hooks/REFERENCE.md#flow-cli). Flow uses Git and
runs without a shell or network access. See [following the flow](../skills/execute/references/flow.md),
[native plan tracking](../skills/routing/references/native-plan-tracking.md) and
[ADR 0028](adr/0028-flow-is-a-transition-engine-without-state-tsv.md).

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

Build verification and published-install compatibility stay separate:

- **Build boundary (`hooks/BUILD-SHA256SUMS`).** `make -C hooks/go build-all` writes `hooks/BUILD-SHA256SUMS` and never
  touches `hooks/SHA256SUMS`. Read-only `make -C hooks/go verify`, Go conformance, and native staging in
  `validate-manual.yml` (`ci-native-smoke.ts`) check pinned source builds against `hooks/BUILD-SHA256SUMS`.
  `PR / Version fields` (`ci-version-fields.ts`) rejects any pull request edit to the five plugin version fields or
  `hooks/SHA256SUMS` (blob or mode `100644`).
- **Compatibility boundary (`hooks/SHA256SUMS`).** `validate.yml` runs read-only `Check / Published hooks (Linux x64)`
  and `Check / Published hooks (Windows x64)` (plus `Check / Published hook baseline` on pull requests) on pull requests
  to `main`, pushes to `main`, and recovery dispatches setting `expected-release-tag`, independent of area selection.
  They compare all six entries of `hooks/SHA256SUMS` against the exact published GitHub release `v<V>` (including
  published prereleases, never mutable `latest`, drafts, or bare tags), then stage a clean source-only copy with private
  cache and data roots and run cold download followed by offline cache replay across all 11 registered hook command
  fields (8 on Linux x64, 4 on Windows x64, extracting only `bin/agx.exe` from the verified plugin archive on Windows
  for startup hints while keeping the runtime absent for cold fetch).
- **Publication before registration.** There is no exception list for compatibility checks. Ship runtime support for a
  new hook invocation or capability in a release first, then enable its config registration in a later pull request.
- **Matching-base rollout.** Ordinary compatibility checks require `main`'s five plugin versions and `hooks/SHA256SUMS`
  to match a published release. If the base drifted beforehand, the maintainer must restore agreement through a release
  before ordinary PR checks can pass.

CI picks test suites from the areas a change touches, using `.github/tools/src/scripts/ci-areas.ts`. Uncertain or
unrecognized changes run everything. Skills count toward the hook tests, which read real skill files. The eval engine
has its own `test-evals.yml` and `test-evals-native.yml` workflows. CI never runs paid model evaluations.

## Releases

Only the maintainer-dispatched `.github/workflows/release.md` workflow advances the five manifest versions and
`hooks/SHA256SUMS` together. It computes the version from squash commit subjects (or resumes an unpublished release
ancestor), waits for `release-commit` approval, copies the reviewed parent's canonical `hooks/BUILD-SHA256SUMS` blob
verbatim into `hooks/SHA256SUMS` during `set-version` (with no compilation in the token-holding `release` job and no
writes during dry runs; unchanged runtimes produce a valid five-file diff), commits and tags, checks the single-parent
diff with `check-commit`, rebuilds and independently compares all assets, attests them, and publishes. Only
`hooks/SHA256SUMS` (never `hooks/BUILD-SHA256SUMS`) is packaged in `agentics-plugin-v<V>.tar.gz`. See
[releasing](../CONTRIBUTING.md#releasing), the [runbook](maintainers/release-runbook.md) for approval, resume, repair,
supersession, and post-publication recovery validation,
[ADR 0007](adr/0007-release-version-is-computed-from-subjects.md) and
[ADR 0010](adr/0010-releases-are-dispatched-and-published-as-real-releases.md).

## More

- [Docs index](README.md)
- [Charter](CHARTER.md)
- [Third-party notices](../THIRD_PARTY_NOTICES.md)
