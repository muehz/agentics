# Contributing to Agentics

> [!IMPORTANT]
>
> **Agentics is generally closed to outside contributions** while the project settles. You can still open a pull
> request, but the bar for merging it is high, and it may never be merged. This page will be updated when that changes.
>
> Issues are open for questions and bug reports. Report vulnerabilities privately, as described in
> [SECURITY.md](SECURITY.md).

This page is for people changing this repository: setup, checks, rules and pull requests. [`AGENTS.md`](AGENTS.md) is
the equivalent map for AI coding assistants.

## Scope

Agentics is one plugin of skills and hooks for AI coding tools. [Architecture](docs/ARCHITECTURE.md) shows what lives
where.

- Before proposing a new skill, read the [charter](docs/CHARTER.md). A change that does not clear it will not be merged.
- Agentics ships no MCP server configuration. Do not add an `mcpServers` block to a manifest to make a skill work.
- Skill bodies describe current behavior only. History belongs in `git log`, and every rename or retirement gets a row
  in [`docs/RENAMES.md`](docs/RENAMES.md).
- Use lowercase kebab-case for documentation, skill and work-item directories, and short lowercase names without
  separators for Go packages and commands. Keep the names providers and tools require, such as `SKILL.md`.
- Maintainer scripts live in `.github/tools/src/scripts/`. Write erasable TypeScript with `node:test`, and update
  callers when you change one. Scripts under `skills/*/scripts/` run on users' machines and must not depend on
  repository tooling. See [Maintainer scripts](.github/tools/README.md#maintainer-scripts).

## Prerequisites

| Tool          | Notes                                                                        |
| ------------- | ---------------------------------------------------------------------------- |
| `git`         | Everything                                                                   |
| Node.js       | 26.13.1 or newer. Runs the TypeScript directly, with no build step           |
| npm           | 12.2.2 or newer. Node 26 bundles npm 11: `npm install --global npm@12.2.2`   |
| Go            | The version in `hooks/go/go.mod`, on `PATH`. Needed for hooks and tool tests |
| A coding tool | `claude`, `copilot`, `codex` or `agy`, to try your change in a real session  |
| npm packages  | `npm install` or `npm ci --ignore-scripts` at the repository root            |

Exact tool versions are pinned in `package.json` and `package-lock.json`. Declare every npm dependency in the root
`package.json`, including those of `.github/tools`: Dependabot cannot update a manifest under `.github/`. Installing the
plugin itself needs no packages.

## Local Setup

```bash
git clone https://github.com/muehz/agentics.git
cd agentics
npm install             # installs tools and the pre-commit formatting hook
npm run plugin:setup    # builds the plugin and installs it into your coding tools
```

| Action                         | Command                        |
| ------------------------------ | ------------------------------ |
| Show installed plugins         | `npm run plugin:status`        |
| Swap back to the remote plugin | `npm run plugin:teardown`      |
| Run all checks                 | `npm run plugin:validate`      |
| Run checks without the tests   | `npm run plugin:validate:fast` |

`npm ci --ignore-scripts` installs the same packages without the hook. Without the hook, your commits go out unformatted
and CI's format check fails.

`plugin:setup` runs offline with the pinned Go toolchain in `hooks/go/go.mod`. It invokes `hooktool stage-dev` to build
a private overlay (all six runtimes, `bin/agx.exe`, and a matching staged `hooks/SHA256SUMS`), combines it with a copy
of your working tree (including uncommitted edits) in `${XDG_CACHE_HOME:-$HOME/.cache}/agentics-local-marketplace`,
verifies every staged binary against the staged manifest, and leaves the checkout's `hooks/SHA256SUMS` untouched. Run it
again after each change. Direct checkout launchers (`hooks/run-hook.cmd`, `bin/agx`) trust only release-verified bytes
matching the checkout's `hooks/SHA256SUMS`, so use the staged plugin or staged launchers to test unpublished hook
source. VS Code picks up the Copilot CLI install. For a single Claude Code session, run
`claude --plugin-dir <stage-path>`, using the path from `plugin:status`. On Codex, restart and run `/hooks` to review
and trust the hooks. Users who only want to install Agentics should follow the [setup guide](docs/guide/01-setup.md).

**Other setups.**

- **New worktree:** run `npm run worktree:setup` in it. If a sandbox blocks writes to the shared `.git` directory, run
  `npm run prepare` in the main checkout first. Setup fails if `HUSKY=0` disables hooks.
- **Cloud (Linux or macOS):** run `./.github/scripts/cloud-setup.sh` (`--skip-tests` to skip tests). Update its
  checksums when you change a pinned version.
- **Stale line endings:** use a fresh clone or worktree. To rewrite in place, confirm `git status --short` is empty,
  then run `git ls-files -z | git checkout-index --force --stdin -z` in Bash. It overwrites your working files.
- **Changed the setup CLI?** On Windows, press Ctrl+C during `plugin:setup` (and separately close the console window),
  then rerun. It should run and leave no `.agentics-local-marketplace.lock` in the cache root (`%USERPROFILE%\.cache`
  when `HOME` and `XDG_CACHE_HOME` are unset).

### Checking the installed plugin

Each coding tool keeps its own copy, so one can be current while another is stale. A stale copy also hides new skills.

1. Read `version` in `.claude-plugin/plugin.json`.
2. Run `npm run plugin:status`.
3. If a tool differs, run `npm run plugin:setup`. Then `/reload-plugins` in Claude Code, or start a new Codex or Copilot
   session.
4. Run `plugin:status` again. A failed install is only a warning, so this is your proof. If a tool is still stale,
   uninstall its plugin (`claude plugin uninstall agentics@muehz`, `copilot plugin uninstall agentics@muehz` or
   `codex plugin remove agentics@muehz`) and rerun setup.

Without the script, use `agy plugin list`, `claude plugin list`, `codex plugin list` or `copilot plugin list`.

## Validate Before Opening a PR

Always run these:

```bash
npm run plugin:validate    # repository rules, typecheck, tests and area boundaries
npm run format:check       # npm run format fixes it
```

`npm run plugin:validate:fast` skips the test suites. Use it while editing; it does not count for a pull request. To run
one group of rules (`manifests`, `hooks`, `skills`, `docs` or `repo`):

```bash
node .github/tools/src/conformance/cli.ts <domain> --repo .
```

The `hooks` domain also needs a trusted verifier; see [conformance](.github/tools/README.md#conformance-typescript). If
you rename a mode, flag, step or heading in a skill, update its
[standards baseline](.github/tools/README.md#skill-standards-baseline). On a busy machine, set `AGX_TEST_CONCURRENCY=2`
to limit how many test files run at once.

Then run what matches your change:

| You changed                                | Also run                                                                     |
| ------------------------------------------ | ---------------------------------------------------------------------------- |
| `hooks/go/`                                | `npm run test:hooks`, then rebuild (below)                                   |
| `.github/tools/src/evals/`                 | `npm run test:evals`                                                         |
| Release tooling, release or PR title rules | `node --test ".github/tools/src/scripts/*.test.ts"` and `npm run test:tools` |
| A skill                                    | [An evaluation](#evaluate-a-proposed-skill-change)                           |
| Install, hook dispatch or skill routing    | The [live check](#live-host-checks)                                          |

For platform-specific eval code (`process/`, `storage/` or `platform/`), also run
`gh workflow run test-evals-native.yml --ref <your-branch> -f os=both` before merge. Pull requests don't start it.

### Hook changes

```bash
make -C hooks/go build-all
make -C hooks/go verify
```

`make -C hooks/go build-all` builds the six runtimes and `bin/agx.exe` and atomically updates `hooks/BUILD-SHA256SUMS`
(never `hooks/SHA256SUMS`). `make -C hooks/go verify` is read-only: it rebuilds every target in scratch with the Go
version in `hooks/go/go.mod` and compares the runtimes against `hooks/BUILD-SHA256SUMS` and any local binaries
(including `bin/agx.exe`).

Commit the updated `hooks/BUILD-SHA256SUMS`. Don't commit the native executables (`hooks/bin/`, `bin/agx.exe`), and
never edit `hooks/SHA256SUMS` in a pull request: `PR / Version fields` rejects any non-release change to
`hooks/SHA256SUMS` or the five plugin version fields, because only the release workflow advances them together. Edits to
`_test.go` files or to directories listed in `hooks/go/digest-exclude` need no rebuild;
`go run -C hooks/go ./cmd/sourcedigest --list` shows what counts. Build with the Go version in `hooks/go/go.mod`, or
verification fails. If you rebase afterwards, rebuild.

Running `hooks/run-hook.cmd` or `bin/agx` directly from the checkout selects only release-verified bytes matching
`hooks/SHA256SUMS` and ignores `hooks/BUILD-SHA256SUMS`. To exercise unpublished hook source locally, run offline
`npm run plugin:setup` and invoke the staged plugin or launchers (see [Local Setup](#local-setup) and
[Maintainer build](hooks/README.md#maintainer-build)).

Validate tests all 12 registered hook command fields against the published release on Linux x64 and Windows x64 with no
exception list. When adding a new hook command or capability, ship runtime support in a release first and enable the new
hook config registration in a later pull request.

The hooks module needs 90% statement coverage. To measure it:

```bash
go test -C hooks/go ./... -coverpkg=./... -coverprofile=coverage.out
go tool -C hooks/go cover -func=coverage.out
rm hooks/go/coverage.out
```

On native Windows, validation skips the `hooks/go/cmd/hook` tests (Defender can quarantine the test binary) and
module-wide coverage. Run the full hook tests on Linux or macOS.

To turn a guard block into a test case, pipe a sanitized payload to `npm run --silent fixture:capture`
([how](hooks/REFERENCE.md#capture-a-guard-regression)). Review the output for private data before adding it. Keep
original logs and session data out of commits and issues.

### Formatting and fixtures

- Add every new fixture, testdata directory or golden file to `.prettierignore` in the same commit. Tests compare those
  bytes exactly.
- Set indent widths in `.editorconfig`. The `prettier` key in `package.json` only wraps Markdown prose at 120.
- Prose wrapping breaks YAML frontmatter that tools read on one line. Add any new frontmatter Markdown file to
  `excludeFiles` in the same commit; `prettier --check` will not catch it.
- A Prettier glob with no `/` matches that filename in every directory. Check a scoping change by which files it
  rewrites.

### Skill conformance traps

- **Size (`skill-file-size`).** `SKILL.md` is capped at 24,000 bytes and every other tracked file under `skills/` at
  30,000 ([ADR 0025](docs/adr/0025-skill-files-are-capped-in-bytes.md)). Check after Prettier runs, because table
  padding adds bytes. Move worked cases into `references/` instead of squeezing the prose. A file listed in
  `.github/tools/src/conformance/skill-size-allowlist.json` (currently empty) may never grow, and its entry must be
  removed once it fits.
- **Portability (`skill-repo-independence`).** Nothing under `skills/**` may name Agentics hooks, repository paths
  outside `skills/` or plugin manifests. Skills run in other people's repositories.
- Keep `SKILL.md` and its `references/` consistent on step order, gates and fallbacks. Smaller models stall on
  contradictions.
- Let skills accept facts the user supplies. Hold back only when asked to judge or report status with no code or facts.

A new or substantially changed skill must also pass the
[hardening checklist](skills/forge/references/quality/skill-hardening-checklist.md) before it is stamped
`eval-status: passing`, including a pinned scenario bank in `.github/evals/skills/` with a real baseline run.

`.github/evals/skills.yaml` records each skill's eval result, one entry per skill directory. A new skill starts at
`last-evaluated: never` and `eval-status: not-run`. Don't put those fields in `SKILL.md` frontmatter. Conformance checks
the record; see [the eval docs](.github/evals/README.md#the-in-repo-eval-engine).

### Negative tests must fail when the check is removed

A test that expects a rejection proves nothing until you delete the check and watch the test fail. Watch for
`err != nil` where a later stage also errors, a matched string that another failure also produces, and testing a helper
instead of the code that calls it. Assert the distinctive message, then break the check and confirm the test fails.

### Known host traps

| Command                        | Trap                                                                                                                            | What to do                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `npm run plugin:validate`      | On native Windows, `TestStalePointerQuotedSafeCharactersStayBareCommand` in `internal/flow` can fail, and `cmd/hook` is skipped | Run one domain while editing; run the full checks on Linux or macOS   |
| `npm run test:tools` (Windows) | `setup-worktree.test.ts` fails with npm older than 12.2.2; the symlink test in `release/tar.test.ts` can fail                   | Upgrade npm, run single files with `node --test <file>`, let CI check |
| `npx prettier --write <paths>` | An unsupported extension such as `.txt` errors with `No parser could be inferred`                                               | Pass only supported files                                             |
| `rg`                           | Skips dot-directories, such as `.github/`                                                                                       | Add `--hidden`                                                        |

A `format:check` failure or a hook test failure in CI is a real finding.

### Healthy output

If a run doesn't show this, it didn't pass.

| Command                            | Healthy output                                                                         |
| ---------------------------------- | -------------------------------------------------------------------------------------- |
| `npm run test:hooks`               | `ok` for each tested package (`?` if it has no tests), no `FAIL`                       |
| `npm run test:tools`, `test:evals` | `ℹ fail 0` and `ℹ cancelled 0`                                                         |
| `npm run test:typecheck`           | Nothing after each `tsc --noEmit -p tsconfig.json` line                                |
| `npm run test:boundaries`          | `boundaries: 0 failures`, with no `SKIP` line                                          |
| `npm run format:check`             | `All matched files use Prettier code style!`                                           |
| `npm run plugin:validate`          | Every row of `=== Timing summary ===` reads `passed`                                   |
| `npm run plugin:validate:fast`     | `✅ Fast validation passed. ...` and no `skipped` row (`tools tests  not run` is fine) |

A check skips work when packages are missing. Run `npm ci --ignore-scripts` if you see `skipped` or
`SKIP <rule>: TypeScript is not installed`.

### Static analysis

```bash
npm run check:go       # staticcheck and deadcode on hooks/go
npm run check:tools    # Oxlint and Knip on .github/tools/src
```

Exit 0 is clean, 1 means findings and 2 means a tool or setup failed. Don't baseline findings or suppress directories. A
false positive gets a narrow, documented exception with a test that removing it brings the finding back. After changing
a pinned analyzer version, also run `npm run check:go -- --qualify-only` and the `analysis-*.test.ts` tests;
`hooks/go/go.mod` must stay unchanged.

## Area boundaries

The `hooks`, `evals`, `tools` and `skills` areas may depend on each other only as
[Architecture](docs/ARCHITECTURE.md#area-boundaries) allows. `plugin:validate` checks this, or run:

```bash
npm run test:boundaries
```

Failures print as `FAIL <rule>: <path>: <message>`. Exit 0 is clean, 1 means failures and 2 means `tsc` could not run.
Without TypeScript installed, the two import rules are skipped. `CODEOWNERS` keeps its `*` line and one entry per area.

## Branching and Pull Requests

- Branch from `main`. Pull requests target `main`.
- One coherent change per pull request. A refactor and a behavior change are two pull requests.
- Fill in [the template](.github/PULL_REQUEST_TEMPLATE.md). Say what changed and why, and what you ran and what it
  showed. If you couldn't run a check, say so.
- The [code owner](CODEOWNERS) is requested automatically.
- The pre-commit hook formats staged files. If CI's `Check / Format` fails, run `npm run format` and commit.

**`state.tsv` conflicts.** `.gitattributes` union-merges `docs/specs/**/state.tsv` locally, but GitHub does not appear
to apply it. If a pull request conflicts only there, merge `origin/main` into your branch locally and push. A branch cut
before that rule existed still conflicts once: keep both sides' rows. Never edit a row; write a correction as a new row.
[Details](skills/execute/references/flow-state.md#what-a-reader-sees).

### Recommended PR checklist

- [ ] `npm run plugin:validate` passes (not `:fast`), plus whatever [your change](#validate-before-opening-a-pr) needs
- [ ] Skill changes are evaluated, and hooks are rebuilt after the final rebase
- [ ] The title follows the [commit convention](#commit-message-convention) and `## What changed` is written
- [ ] Renames are in `docs/RENAMES.md`; `README.md`, `AGENTS.md` and `docs/README.md` are still true

## Versioning and the change record

Nobody picks the version. Never edit a plugin version field in the five manifests or `hooks/SHA256SUMS`;
`PR / Version fields` rejects it. The release workflow computes the version from the squash commit subjects (your pull
request titles) and promotes `hooks/BUILD-SHA256SUMS` into `hooks/SHA256SUMS` alongside the five manifest versions:

| Title                                                                 | Release |
| --------------------------------------------------------------------- | ------- |
| `feat`                                                                | minor   |
| `fix`, `perf`                                                         | patch   |
| Any type with `!`, or a `BREAKING CHANGE:` footer                     | major   |
| `docs`, `refactor`, `test`, `chore`, `ci`, `style`, `build`, `revert` | none    |

- A change to skill or hook text that should ship is a `feat` or `fix`, never `docs`.
- A retirement that does not break an install is a `feat` without `!`.
- A `revert:` releases nothing without `!`. To ship the undo, use a `fix` or `feat`. GitHub's revert button writes a
  title CI rejects, so retitle it `revert: <summary>`.
- A `BREAKING CHANGE:` line needs `!` in the title too.

### The pull request description is the changelog

There is no `CHANGELOG.md`. Pull requests are squash-merged only, with the title as the commit subject and the
description as the body, so `git log` is the change record. Keep the repository's squash settings that way (`PR_TITLE`,
`PR_BODY`, no merge or rebase commits). Entries before 2026-08-21 are in `CHANGELOG.md` at commit `8fc040a8`.

| Section               | Holds                                                          |
| --------------------- | -------------------------------------------------------------- |
| `## What changed`     | What and why, as short as possible. **Required**; CI checks it |
| `## Breaking changes` | What a revert does not undo, what could break, migration steps |
| `## Verification`     | What ran, what it showed, what could not run                   |
| `## Issue linkage`    | `Closes #N`, `Part of #N` or `Issue linkage: none — <reason>`  |

Don't add checkboxes to the description; they would end up in `git log`.

## Commit Message Convention

[Conventional Commits](https://www.conventionalcommits.org/), with an optional scope and no version:

```text
<type>(<scope>)<!>: <summary>
```

```text
feat(hooks): secrets-guardian blocks credential reads before they happen
refactor(hooks)!: rename tool-guardian to command-guardian; block on Codex
docs: correct the registered skill count in the copilot-cli probe block
```

- Types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `style`, `ci`, `perf`, `build`, `revert`.
- Scopes include `hooks`, `skills`, `plugins`, `tools`, `docs`, `evals` or a skill name. `chore(release)` is reserved.
- The summary starts in lower case, has no trailing period and states what the change does.
- `!` marks a change that breaks existing behavior for users.
- No AI attribution trailers. Conformance also rejects any text in skills, eval banks, `docs/guide` or `docs/surfaces`
  that asks for one.

## CI

[`validate.yml`](.github/workflows/validate.yml) runs on pull requests, pushes to `main`, weekly and on demand. Pull
requests run on Ubuntu for scoped test suites, plus read-only `Check / Published hooks (Linux x64)` and
`Check / Published hooks (Windows x64)` (independent of area selection, and also required on pushes to `main` and
recovery dispatches setting `expected-release-tag`). Editing a title or description runs it again.

- **A fuzz failure:** download the `fuzz-crashers` artifact (the only copy of the input), restore the file at the same
  path, replay it with, for example, `go test -C hooks/go ./internal/shellwords -run 'FuzzParse/<hash>'`, and commit it
  with the fix.
- Tool versions are pinned on purpose. A job that runs `npm` or `npx` must install the pinned npm 12 first.

### Releasing

The maintainer is the release owner and dispatches **Agentics Release** on `main` (Actions, Run workflow). Merges don't
release by themselves.

- Every release waits for a `release-commit` reviewer. Read the level (or `resume` / `superseding v<V>`) in the job name
  and the target details in the `level` step summary before approving.
- It publishes as latest unless you set `prerelease` to `true`; then check it and promote it on the Releases page.
- Published assets and tags cannot be changed, so fix a bad release with the next patch. Keep release immutability on.
- AI-written highlights are published before anyone reads them. Edit the notes if they are wrong.
- If a run fails after creating the release commit, re-dispatching resumes that exact unpublished release (even after
  later ordinary commits). If an immutable target fails source conformance or bundle verification, use the repair PR
  (`fix(release): recover v<V> ...`) and higher-release supersession workflow, then confirm recovery with a fresh
  **Validate** dispatch on `main` setting `expected-release-tag`. If it fails on an `untagged-*` tag, run
  `git push origin :refs/tags/<tag>`.

Settings, matching-base rollout, and both recovery procedures are in the
[release runbook](docs/maintainers/release-runbook.md). The daily
[backlog grooming](.github/workflows/backlog-grooming.md) agent's manual run defaults to `mode: plan`.

### Recompile gh-aw workflow locks

After editing `release.md` or `backlog-grooming.md`, recompile and commit the `.lock.yml` in the same change: GitHub
runs only the lock. Use exactly the `GH_AW_VERSION` in `validate.yml` Either install the extension
(`gh extension install github/gh-aw --pin <version>`, after removing any other version) and run `gh aw compile release`
and `gh aw compile backlog-grooming`, or download the release binary, check it against its `checksums.txt`, and run
`<binary> compile release` and `<binary> compile backlog-grooming`.

If an action reference changed, compile while authenticated, then run these with the `gh-actions-lock` version pinned in
`verify-lockfile.yml`. Keep `--no-narrow`.

```bash
gh actions-lock --no-narrow --ignore-local-actions
node .github/tools/src/scripts/ci-actions-lock.ts
```

Upgrading gh-aw also means updating `GH_AW_SHA256` and `ci-workflow.test.ts`.

## Secret scanning and alerts

GitHub push protection is the **only** thing that stops a secret reaching the remote. Agentics runs no local or CI
scanner. It blocks only the types GitHub detects, plus custom patterns with push protection on, and organization
administrators can approve a blocked push. To read the settings (usually needs admin):

```bash
gh api repos/muehz/agentics --jq '.security_and_analysis'
gh api orgs/muehz/secret-scanning/custom-patterns
```

Code scanning and dependency alerts appear in the repository's Security tab, separately from CI.

## Mutation testing

CI runs it weekly, not on pull requests. Survivors never fail CI, but incomplete evidence fails the weekly run. For each
new survivor, reproduce it with `npm run test:mutation -- <file>...` or
`make -C hooks/go mutation PKG=./internal/<name>`, then add a test. If it cannot change behavior, record it in
[`mutation-equivalents.json`](.github/tools/src/scripts/mutation-equivalents.json) with `tool`, `file`, `mutator`,
`source` and `reason`.

After stopping a run with Ctrl+C, delete `.stryker-tmp/` before validating. Keep `GREMLINS_VERSION` in `validate.yml`
and `validate-mutation.yml` in step with `hooks/go/Makefile`.

## Evaluate a proposed skill change

Every pull request that adds a skill or changes how one behaves needs evaluation results. Wording, link or formatting
changes that cannot change behavior don't. When unsure, evaluate. Nothing runs evals for you, and a reviewer may hold
the merge until the results are there.

Use one or both:

- **The in-repo eval engine** ([how to run it](.github/evals/README.md#the-in-repo-eval-engine)). Run the skill's bank,
  `.github/evals/skills/<name>.md`, against your change and against `main` with `evals cycle`. If the description
  changed, also run `evals trigger`.
- **A coding tool's own eval runner**, such as `claude plugin eval`, for things the engine can't see, such as routing or
  hooks in a real host.

The run must be big enough to show a regression: every category of the bank, with repeats where results vary. One
passing scenario is not enough. In `## Verification`, give the tool, model and revision, results for your change and the
base, and an explanation for any criterion below the bar. A drop does not block the merge by itself; the reviewer
decides. Only a maintainer stamps `.github/evals/skills.yaml`, after reading the evidence.

Rules:

- A pull request that changes what a skill does updates its bank in the same pull request, or says the bank doesn't
  assert the change ([ADR 0022](docs/adr/0022-eval-strategy.md)).
- Keep the bank frozen while iterating on a skill. Allow at most two focused revisions per frozen bank, revert edits
  that don't beat the baseline, and track bank bugs separately from skill defects
  ([improvement loop](skills/forge/references/evals/skill-improvement-loop.md)).
- Never read or modify `.github/evals/holdout/*.md` ([why](.github/evals/holdout/README.md#blinding-rule)).

Maintainer commands, run with `node .github/tools/src/evals/cli/main.ts`:

- `baseline --capture <dir>` and `baseline --compare <dir>` record and compare the `intent`, `spec`, `decompose` and
  `execute` chain through Copilot CLI. Keep captures in the ignored `.github/evals/runs/`; don't commit them.
- `proof --since <date>` (with `GH_TOKEN` set) checks that eval stamps, digests and `skill-quality` issues agree.

## Live host checks

CI can't prove that a coding tool loaded Agentics or obeyed a hook. If you change installation, hook dispatch or skill
routing, run the **Live check** in the affected [surface page](docs/surfaces/README.md) and report the result.

## Decisions and Architecture

See [Architecture](docs/ARCHITECTURE.md), [supported tools](docs/surfaces/README.md) and the
[decision records](docs/adr/). Write an ADR when a decision is hard to reverse, surprising without context and a real
trade-off.

## Third-Party Content

Keep upstream licenses and attribution, and leave unrelated vendored text alone. Record new vendored or adapted content
in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) in the same pull request.

## Questions

Open an issue.

## License

By contributing, you agree that your contributions are licensed under the repository's [LICENSE](LICENSE).
