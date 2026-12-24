# Contributing to Agentics

> [!IMPORTANT]
>
> **Agentics is generally closed to outside contributions** while the project settles. You can still open a pull
> request, but the bar for merging it is high, and there is no guarantee that it will ever be merged. This page will be
> updated when that changes.
>
> Issues are open for questions and bug reports. Report vulnerabilities privately, as described in
> [SECURITY.md](SECURITY.md).

This guide describes how work is done in this repository. It covers what lives here, how to set up locally, what to run
before opening a pull request, and how changes are versioned and described.

[`AGENTS.md`](AGENTS.md) is a different document with a different audience. It orients **AI coding assistants** working
in this checkout: the commands, where each kind of change is documented, and the facts they cannot find by reading the
code. It is not a contribution guide. The rules it points at live in this file and in the Agentics skills, and this file
does not repeat what a skill already owns.

## Scope

This repository is the `agentics` plugin: a single-plugin marketplace packaging curated skills and hooks for AI coding
assistants. What lives here:

| In scope                                     | Where                                                                                              |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Skills                                       | `skills/<name>/SKILL.md` (+ `references/`)                                                         |
| Hooks a consumer installs                    | `hooks/` — the README (one section per guardian), the surface configs, `run-hook.cmd`, `bin/`      |
| Hook source                                  | `hooks/go/` (Go module that builds the platform runtimes and Windows launcher)                     |
| Maintainer tooling and the conformance suite | `.github/tools/src/` (TypeScript)                                                                  |
| Provider manifests and marketplaces          | `.antigravity-plugin/`, `.claude-plugin/`, `.github/plugin/`, `.codex-plugin/`, `.agents/plugins/` |
| Repository documentation                     | `docs/` (see [`docs/README.md`](docs/README.md)) and the root documents                            |
| Eval scenario banks and the eval record      | `.github/evals/` (the eval engine lives in `.github/tools/src/evals/`)                             |

What does **not** live here:

- **MCP server configuration.** Agentics ships none on any surface. Installing and configuring MCP servers is the
  consumer's decision. Do not add an `mcpServers` block to a manifest to make a skill work.
- **History narrated inside skill bodies.** Those describe current state only. History goes in `git log`, and every
  rename or retirement gets a row in [`docs/RENAMES.md`](docs/RENAMES.md).

Before proposing a new skill, read [`docs/CHARTER.md`](docs/CHARTER.md). It is the editorial charter for what earns a
place in the suite. A change that does not clear it will not be merged however well it is implemented.

## Directory names

Use lowercase kebab-case for documentation, skill, and work-item directories. Go package and command directories use
short lowercase names without separators, such as `secretpatterns` and `windowsraceverify`. Keep filenames required by
providers and tools, including `SKILL.md` and `AGENTS.md`, in their required form.

Shared evaluation data lives in `.github/evals/`; the eval engine lives in `.github/tools/src/evals/`. Maintainer
procedures live in `docs/maintainers/`, and work items follow `docs/specs/YYYY-MM/<purpose>-<topic>/`.

## Maintainer scripts

Maintainer scripts and their tests live under `.github/tools/src/scripts/`. The maintainer CLI that installs, validates,
tears down and reports on the local plugin is `.github/tools/src/plugin/cli.ts`; the install path is TypeScript on Node
([ADR 0026](docs/adr/0026-the-install-path-is-typescript-on-node.md)). Use erasable TypeScript and `node:test`, and
update callers when changing a script. See [Maintainer scripts](.github/tools/README.md#maintainer-scripts) for commands
and bootstrap details.

Scripts under `skills/*/scripts/` run on consumers' machines and must not depend on repository tooling.

## Prerequisites

| Tool                              | Needed for                                                                        | Notes                                                                                                                                                              |
| --------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `git`                             | Everything                                                                        | The maintainer CLI is Node and needs no POSIX shell, so it runs on Windows; `cloud-setup.sh` is the one maintainer shell script and runs on Linux and macOS        |
| At least one host CLI             | Trying your change in a real session                                              | `claude`, `copilot`, `codex`, or `agy`; the maintainer CLI detects whichever are installed                                                                         |
| Go toolchain (see `go.mod` files) | Hook checks and TypeScript test fixtures                                          | `hooks/go` is the only Go module and takes no external module; the tools script tests need its pinned Go version on `PATH`                                         |
| Node.js >= 26.13.1                | The maintainer CLI, `npm install`, prettier, release, tools and eval engine tests | Exact tool versions are pinned by `package.json` + `package-lock.json`                                                                                             |
| npm >= 12.2.2                     | `npm install`, `npm ci`                                                           | Node 26 bundles npm 11, so run `npm install --global npm@12.2.2` after installing Node                                                                             |
| Installed packages                | `--validate`, `--validate --fast`, tools, and eval engine                         | Run `npm ci --ignore-scripts` or `npm install` at the repository root; this single install provides everything, including `semantic-release` for the release tests |

The maintainer CLI and eval engine run their TypeScript entrypoints directly on Node `>= 26.13.1` with no build step.

The one dependency install step is `npm install`. It installs the pinned formatting toolchain (`husky`, `lint-staged`,
`prettier`), the Stryker mutation-testing toolchain, and the packages validation, tools, and the eval engine need
(`typescript`, `yaml`, `koffi`, and the pinned `semantic-release`), and it activates the pre-commit hook that formats
staged files. Skip it and your commits go out unformatted; the CI `format` check then fails on your PR. Both
`--validate` modes also fail without the packages: the conformance `skills` domain reports
`ERROR skills: audit could not run: the yaml package is not installed; run npm ci --ignore-scripts at the repository root`.
`npm ci --ignore-scripts` installs the same packages without activating the hook. Installing the plugin needs no
packages. Every npm dependency is declared in the root `package.json`, including those of the `.github/tools` workspace,
because Dependabot cannot open a pull request that edits a manifest under `.github/`.

Each new `git worktree` needs its own setup. Git shares `core.hooksPath` (pointing into the repository's shared Git
directory at `<git-common-dir>/hooks/husky/_`) across worktrees, where the trusted bootstrap copies both the active
Husky shims (`h` and the `pre-commit` launcher) and the reviewed hook script from `.github/husky/pre-commit`. Keeping
active shims and hook scripts under `<git-common-dir>/hooks/husky/` isolates them from tracked checkout files, so
checking out an untrusted branch or adding a worktree cannot supply or alter an active Git hook. A new worktree still
needs its own `node_modules` for `lint-staged` and Prettier, so run `npm run worktree:setup` from the new worktree. It
downloads the Go modules, installs pinned development tools, verifies or installs only the `pre-commit` Husky launcher
(removing launchers for other hooks), and safely cleans up any legacy `.github/husky/_/` shims left by earlier installs
while preserving foreign tools' files. When the shared hook path and installed hook files are already up to date, setup
reuses them without writing to the shared `.git` directory, so an initialized repository can prepare new worktrees
inside a restricted sandbox.

If the hook path or shared hook files need activation or updating and the sandbox blocks the write, run
`npm run prepare` in the main checkout from a terminal with write access to its `.git` directory. Then retry worktree
setup. Setup fails when activation is denied or `HUSKY=0` disables hooks, even when old hook files exist. It installs
dependencies with `--ignore-scripts` and runs hook installation explicitly, so npm's `ignore-scripts` setting cannot
silently skip worktree hooks.

## Secret scanning

GitHub push protection is the check that stops a detected secret from reaching the remote. It runs on GitHub when you
push, for every machine and tool, and needs no install. It blocks the secret types GitHub detects and any custom
patterns that have push protection turned on. Agentics runs no local or CI scanner of its own. Organization
administrators can approve a push that push protection blocks. Custom patterns can be added in the organization or
repository security settings.

Read the current settings and custom patterns with these commands. Both usually need administrator access; other users
may see `null` or an error:

```bash
gh api repos/muehz/agentics --jq '.security_and_analysis'
gh api orgs/muehz/secret-scanning/custom-patterns
```

## Local Setup

Text files check out with LF even when `core.autocrlf=true`. Ordinary `.bat` and `.cmd` files use CRLF;
`hooks/run-hook.cmd` stays LF because it also runs under Bash. Binary files are excluded from normalization.

An existing checkout can retain its old line endings after `.gitattributes` changes. Save any local work first, then use
a fresh clone or worktree to pick up the defaults. To refresh the current checkout instead, confirm `git status --short`
is empty, then run `git ls-files -z | git checkout-index --force --stdin -z` in Bash. This rewrites tracked working-tree
files from the index; do not run it with uncommitted changes.

```bash
git clone https://github.com/muehz/agentics.git
cd agentics
npm install                        # pinned formatting toolchain + activates the pre-commit hook (.github/husky/)
npm run plugin:setup               # builds and stages local native files, then registers and installs the plugin
```

| Action                    | Command                        |
| ------------------------- | ------------------------------ |
| Setup local dev (CLI)     | `npm run plugin:setup`         |
| Run the conformance suite | `npm run plugin:validate`      |
| Run it without the tests  | `npm run plugin:validate:fast` |
| Show installed plugins    | `npm run plugin:status`        |
| Swap CLI back to remote   | `npm run plugin:teardown`      |

VS Code inherits plugins installed through Copilot CLI (`~/.copilot/installed-plugins/`), so `npm run plugin:setup`
covers VS Code whenever Copilot CLI is installed and requires no `settings.json` edit. The maintainer CLI does not hand
your checkout to the CLIs. It copies the checkout's tracked and untracked-but-not-ignored files into
`${XDG_CACHE_HOME:-$HOME/.cache}/agentics-local-marketplace` and registers that instead. A CLI installs a local
marketplace by copying the source directory, and in directory mode it copies everything — so pointing one at the
checkout puts `.git/`, `node_modules/`, and `.claude/worktrees/` in its install cache, 318 MB of it for 17 MB of plugin.

Your uncommitted edits still reach the install: the stage is built from the working tree, not from `HEAD`, and it is
rebuilt on every run. `--status` shows its path and size, and `--teardown` deletes it.

**Manual interrupt check (Windows).** Press Ctrl+C during a setup (`npm run plugin:setup`). Then run the setup again: it
should run, and no `.agentics-local-marketplace.lock` directory should be left in the cache root: `XDG_CACHE_HOME` if
set, else `$HOME/.cache`, and on Windows in PowerShell or cmd, where `HOME` is usually unset, `%USERPROFILE%\.cache`.
The check does not promise that an interrupt at any moment leaves either the old stage or nothing: an interrupt while
the old stage is being removed leaves it partly removed, with the lock released, and the next setup replaces it. Closing
the console window during a setup sends a hangup, which starts the same cleanup that Windows may cut short a few seconds
later, so the same check applies to it.

For a single Claude Code session, use `claude --plugin-dir <stage-path>` after setup has generated the stage. Use
`npm run plugin:status` to find the stage path. End users can install a
[verified release package](docs/guide/01-setup.md).

After installing on Codex, restart and run `/hooks` to review and trust the Agentics hooks before expecting them to run.

### Cloud environments

A fresh Linux checkout, such as a Claude Code cloud environment, has no Go and no hooks. Run
`./.github/scripts/cloud-setup.sh` as the environment setup script. The script is a bootstrap, because nothing else can
run before Node exists. It checks git, curl, tar, awk and a SHA-256 tool, then the Go version in `hooks/go/go.mod` and
the Node version in `package.json` `engines.node`, and it installs a pinned release with a checksum check when the
installed one is missing or older. It then exports `AGX_TOOLS_DIR`, `AGX_BIN_DIR` and `AGX_ORIGINAL_PATH` and hands off
to `node .github/tools/src/scripts/cloud-setup.ts`, which runs the remaining steps in TypeScript: the `engines.npm`
version when npm is older (npm comes from the registry into the tool directory, because no Node release bundles npm 12),
the optional tools, `setup-worktree.ts`, `go test -C hooks/go ./...`, and the ready summary. It stops with a message at
the first wrong tool or version. Pass `--skip-tests` to skip the tests. The checksums in the script must change when a
pinned version changes.

The environment needs network access to the Go module proxy, the npm registry, `github.com`, `go.dev`, and `nodejs.org`.
A cloud session does not have the installed plugin, your global instructions, or sibling repositories. This repository
does not need them.

### Checking the installed plugin

Each CLI keeps its own install snapshot, so one CLI can be current while another is stale. A merge leaves every CLI on
the older version until it reinstalls, and a stale install also hides new skills.

1. Read the `version` in `.claude-plugin/plugin.json`.
2. Run `npm run plugin:status`. It lists the installed `agentics@muehz` version for every CLI it detects. The install
   caches below give the same evidence without the script.
3. If any CLI differs, run `npm run plugin:setup`. Then run `/reload-plugins` in Claude Code and start a new session in
   Codex and Copilot.
4. Run `npm run plugin:status` again. The script reports a failed install as a warning and continues, so this second
   check is the proof. If a CLI still shows the old version, remove its plugin and rerun the script:
   `claude plugin uninstall agentics@muehz`, `copilot plugin uninstall agentics@muehz`, or
   `codex plugin remove agentics@muehz`.

| CLI         | Version evidence                                                                              |
| ----------- | --------------------------------------------------------------------------------------------- |
| Antigravity | `agy plugin list` (or `agy plugin list --json`), or `~/.gemini/config/plugins/agentics/`      |
| Claude Code | `claude plugin list`, or the newest directory under `~/.claude/plugins/cache/muehz/agentics/` |
| Codex       | `codex plugin list`, or the newest directory under `~/.codex/plugins/cache/muehz/agentics/`   |
| Copilot CLI | `copilot plugin list` only; Copilot keeps no versioned cache directory                        |

## Validate Before Opening a PR

Run what applies to what you touched. Every one of these has a CI counterpart, so a failure here is a failure there.

**Always:**

```bash
npm run plugin:validate      # TypeScript conformance (hooks, then the rest), then the tools tests
npm run format               # formatting (the pre-commit hook already covers normal commits)
```

The conformance suite is the repo's main gate. It runs one domain per rule area — `manifests`, `hooks`, `skills`,
`docs`, `repo` — and `--validate` runs them all with the TypeScript CLI:
`node .github/tools/src/conformance/cli.ts hooks` first, then `all --exclude hooks`, so the hooks audit runs once. The
`skills` domain also checks references between skills, skill frontmatter and repeated blocks against a per-skill
baseline of accepted findings. A change that renames a mode, flag, step or heading updates the skill's declarations and
its own baseline file; the rules are under [Skill standards baseline](.github/tools/README.md#skill-standards-baseline).
While you edit, `npm run plugin:validate:fast` is quicker: it skips the hooks module tests and coverage floor, the
`tools` test suite, and still runs the other conformance gates, the typecheck, and the area boundaries. It is for the
edit loop only and ends by saying the test suites were not run. A pull request needs the full `npm run plugin:validate`.
Both modes end with a `=== Timing summary ===` that lists each stage's result and seconds. To iterate on a single domain
without the rest:

```bash
node .github/tools/src/conformance/cli.ts <domain> --repo .
```

On a busy machine, set `AGX_TEST_CONCURRENCY=2` before running validation or `npm run test:tools` to limit the
TypeScript test suite to two test files at once. In PowerShell, use `$env:AGX_TEST_CONCURRENCY = '2'`; in Bash, use
`AGX_TEST_CONCURRENCY=2 npm run plugin:validate`. The value must be a positive integer; `1` runs files serially. Without
the override, the test runner uses at least four files, or one fewer than the available CPUs on larger machines. This
setting controls test-file concurrency, not subprocesses within a test or Go tests.

The CLI runs five domains. `all` takes repeatable `--exclude <domain>` flags. The `hooks` domain needs
`AGX_HOOK_VERIFIER`, the absolute path of a trusted verifier built from `hooks/go/cmd/hooktool`; see
[`.github/tools/README.md`](.github/tools/README.md#conformance-typescript). The `probes` selection is opt-in and
exercises installed provider CLIs.

**If you changed anything under `hooks/go/`:**

```bash
npm run test:hooks
```

**If you changed anything under `.github/tools/src/evals/`:**

```bash
npm ci --ignore-scripts
npm run test:typecheck
npm run format:check
npm run test:boundaries
npm run test:evals
```

If you changed platform-specific code (`process/`, `storage/`, or `platform/`), also dispatch
[`.github/workflows/test-evals-native.yml`](.github/workflows/test-evals-native.yml) on Windows and macOS before merge
(`gh workflow run test-evals-native.yml -f os=both`). Pull requests do not start it; Validate runs it weekly. The
[testing notes](.github/tools/src/evals/docs/ARCHITECTURE.md#compare-and-testing-test-only) describe how Test Evals
picks its tests from the diff. See [`.github/tools/src/evals/README.md`](.github/tools/src/evals/README.md) and
[`.github/evals/README.md`](.github/evals/README.md#the-in-repo-eval-engine).

**If you changed the release tooling (`.github/tools/src/release/`, `.github/release/`) or the PR metadata jobs or
release workflow rules:**

```bash
npm ci --ignore-scripts
node --test ".github/tools/src/scripts/*.test.ts"
npm run test:tools
```

The release proof test (`plugin.e2e.test.ts`) runs `semantic-release` against fixture repositories and needs the install
above. It needs no Go toolchain, because the plugin runs the TypeScript writer. Under `CI=true`, a test whose
prerequisite is missing fails instead of skipping.

**If you changed hook build inputs (`hooks/go/`):** rebuild with the pinned toolchain and commit the updated
`hooks/SHA256SUMS`. Git tracks the manifest and the text launcher. Generated native executables are local build outputs.

On native Windows, the conformance suite omits the `hooks/go/cmd/hook` test package because Defender can quarantine its
test executable before execution. Other hook packages and native binary checks still run. The suite explicitly reports
the omitted tests and module-wide coverage as skipped; run the complete hooks suite on Linux or macOS.

On Linux and macOS, the conformance suite's module gates enforce a 90% statement-coverage floor over the whole module.
In CI, the `Test / Go` job's `tests` leg enforces the same floor from the same profile. Reproduce the enforced aggregate
`total:` value from the same all-package profile with:

```bash
go test -C hooks/go ./... -coverpkg=./... -coverprofile=coverage.out
go tool -C hooks/go cover -func=coverage.out
rm hooks/go/coverage.out
```

Build and verify the current candidate during review.

```bash
make -C hooks/go build-all
make -C hooks/go verify
```

`build-all` writes six runtimes to `hooks/bin/`, the native Windows launcher to `bin/agx.exe`, and the runtime manifest
to `hooks/SHA256SUMS`. The Windows launcher ships in the verified release archive. The runtime manifest certifies the
separate platform assets. The default hook audit rejects tracked native executables and rebuilds generated outputs from
source. `Test / Go` rebuilds with `make -B -C hooks/go build-all` and checks for a change in the tracked manifest.

"Source" here means the source the binaries are built from. The digest skips `_test.go` files and the directories named
in `hooks/go/digest-exclude` (`hooktool`, the conformance suite, and other code no hook binary imports), so an edit
confined to those needs no rebuild. An edit to any other non-test `.go` file under `hooks/go`, to `go.mod`, or to
`digest-exclude` itself does. `go run -C hooks/go ./cmd/sourcedigest --list` prints the files the digest covers.

The freshness check also reads the Go version the linker recorded in the rebuilt binaries and requires it to satisfy the
`go` directive in `hooks/go/go.mod`. Build with a toolchain of that version, or the rebuilt binaries fail
`freshness-toolchain-drift`.

**To reproduce a guard block**, pass one sanitized provider payload or a detection log with a synthetic command to
`npm run --silent fixture:capture` on stdin. See
[Capture a guard regression](hooks/README.md#capture-a-guard-regression) for Bash and PowerShell examples, refusal cases
and redaction limits. Supply all three observed decisions. The helper replays the block and prints a single candidate on
success. Review the output for private data and fidelity before manually adding it to the shared fixture. On failure,
use the stderr guidance to revise the request. Keep original logs and session data out of commits and issue reports.

**If you added a fixture, testdata directory, or golden file:** add it to `.prettierignore` in the same commit. That
file matters because the tests compare those bytes exactly, several fixtures are malformed JSON on purpose, and prettier
errors rather than warns on them.

**If you added or changed a skill:** evaluate it and report the results in the pull request, as
[Evaluate a proposed skill change](#evaluate-a-proposed-skill-change) describes. `--validate` does not run evals. A new
or substantially changed skill also clears the introduction gate in
[`skills/forge/references/quality/skill-hardening-checklist.md`](skills/forge/references/quality/skill-hardening-checklist.md)
before stamping `eval-status: passing`. This requires a token-efficiency pass on the body, a disposition check over any
`references/`, and a pinned scenario bank in `.github/evals/skills/` with a real baseline eval.

`.github/evals/skills.yaml` holds every skill's eval result: `last-evaluated` (`never` or `YYYY-MM-DD`), `eval-status`
(`passing`, `needs-revision`, or `not-run`), `grading-method: separate-provider-v1` on evaluated entries (`passing` and
`needs-revision`, omitted on `not-run`), and, for a `passing` skill, `eval-digest`. Each directory under `skills/` has
exactly one entry, and no `SKILL.md` frontmatter holds these fields. A new skill starts at `never` and `not-run`. The
file also holds `model-ladders-reviewed` and the Copilot `settings`. Conformance rules `eval-record-valid`,
`eval-record-entry`, `eval-frontmatter-clean`, and `eval-digest` enforce this.

**Indent rules live in `.editorconfig`; the `prettier` key in `package.json` carries only what `.editorconfig` cannot
express.** The two merge rather than compete — prettier reads both, and `package.json` wins only for the keys it sets.
Today that is one thing: `proseWrap: "always"` at `printWidth: 120`, so prose wraps at one width instead of at whatever
each author typed. Keep indent widths in `.editorconfig`.

**The prose-wrap override skips every file with YAML frontmatter, and that is load-bearing.** `proseWrap: "always"`
folds a long `description:` into a multi-line YAML block, and the conformance suite reads that field with a same-line
extractor, so a folded value reads as missing — and hosts route on it. The override excludes `SKILL.md` and the gh-aw
source `.github/workflows/release.md`; `.prettierignore` excludes all work artifacts under `docs/specs/`. Add other new
frontmatter-bearing Markdown files to `excludeFiles` in the same commit. `prettier --check` will not catch a missing
override exclusion.

One glob trap, because it bites twice: a pattern with no `/` matches the **basename in any directory**. `*.md` therefore
matches every markdown file in the repo, and `skills/*.md` matches nothing useful. Write `**/SKILL.md`, and verify a
scoping change by counting how many frontmatter files prettier rewrites rather than by reading the glob.

### Skill conformance traps

`npm run plugin:validate:fast` checks two skill constraints that frequently trip up edits, and two authoring traps recur
in smaller-model evaluations:

- **Hard byte ceilings and the shrink-only allowlist (`skill-file-size`):** `SKILL.md` is capped at **24,000** decimal
  bytes (not 24 KiB / 24,576 B) and every other tracked file under `skills/` is capped at **30,000** bytes
  ([ADR 0025](docs/adr/0025-skill-files-are-capped-in-bytes.md)). Any legacy file listed in
  `.github/tools/src/conformance/skill-size-allowlist.json` (now empty `[]`) may shrink or stay equal, but may **never
  grow by even 1 byte**; once a listed file shrinks to `<= 30,000` bytes, remove its allowlist entry or
  `skill-file-size-stale` fails. Always re-check byte sizes _after_ Prettier runs, because Markdown table padding can
  push a file over its ceiling. Move detailed worked cases into `references/` rather than compressing already-dense
  `SKILL.md` prose near 24,000 bytes (over-compression regressed `scaffold`).
- **Repository independence (`skill-repo-independence`):** Files under `skills/**` must stay portable across consumer
  repositories. Never reference Agentics-specific hook names (`command-guardian`, `release-guardian`,
  `secrets-guardian`, `run-hook`, etc.) or repository paths outside `skills/` (`evals/`, `hooks/`, `docs/CHARTER`,
  `docs/surfaces/`, plugin manifests, etc.) inside `skills/**`.
- **Keep `SKILL.md` and owned `references/` aligned:** Internal contradictions between `SKILL.md` and its owned
  references disproportionately hurt smaller models, which follow whichever copy they read last or stall reconciling
  both. Verify that step order, flow-row order, gate classes, and skip/fallback rules agree across `SKILL.md` and every
  owned reference.
- **Accept fixture-supplied facts and partial context:** Avoid anti-simulation phrasing that rejects user-supplied or
  fixture-supplied facts (such as claiming a supplied code summary does not count as reading code, or refusing to draft
  a scoped diff when target file text or a schema is absent). Hold only when asked to judge or claim status with no code
  or facts supplied.

### Negative tests must fail when the check is removed

A test asserting that something is rejected proves nothing until you delete the check it guards and watch the test fail.
Three shapes pass either way: `err != nil` where a later stage would also error, `Contains(err, "<literal>")` where
another failure path carries that same literal, and an assertion against a helper rather than against the code path that
calls it. Assert the distinctive message, then mutate the check and confirm the test dies with it.

### Static analysis

After `npm ci --ignore-scripts`, run the checks independently from the repository root.

```bash
npm run check:go
npm run check:tools
```

Both commands print the tool versions. Exit 0 means clean, 1 means findings and 2 means a tool or setup failed. A
finding fails the check even if the analyzer itself exits zero. Fix each finding at the reported location. For a tool
failure, check the installed versions and the reported stage, correct the setup and rerun the command.

- `check:go` installs staticcheck `v0.8.2` and deadcode `v0.51.0` into a temporary directory, verifies their Go build
  metadata and checks `./...` in `hooks/go` with tests included. Use the Go version in `hooks/go/go.mod`. Leave the
  module free of analyzer dependencies. Staticcheck `v0.8.1` could not read Go 1.27.4 export data.
- `check:tools` runs Oxlint `1.98.0` correctness rules and Knip `6.56.0` unused file and export checks in
  `.github/tools/src`, including tests. Both ignore Git exclusions so the generated-output pattern `coverage` cannot
  hide the tracked `src/coverage` directory.

Knip discovers npm scripts and workflow commands. [knip.json](.github/tools/knip.json) adds the documented non-imported
entry points relative to `.github/tools`: `src/**/*.test.ts` (run directly by Node), `src/scripts/cloud-setup.ts`
(invoked by `.github/scripts/cloud-setup.sh`), `src/release/commands/asset-roster.ts` (loaded dynamically by
`src/release/cli.ts`), `src/evals/scripts/declare-subject-input.ts` (run by hand to convert a bank),
`src/evals/**/*.fixture.ts` (containment `node --test` fixture files), and the 19 explicit spawned eval test
probes/workers/doubles and standalone OS-containment runners under `src/evals/`.
[.oxlintrc.json](.github/tools/.oxlintrc.json) ignores only
`.github/tools/src/evals/fixtures/execute/single-task-plan/files/src/limit.mjs`, an intentionally incomplete starter
stub (`max` parameter unused) staged into `execute` workspace evals. The inline Node step in
[the release workflow](.github/workflows/release.md) calls `hasReleaseAttestation` from `src/release/commands/stage.ts`.
Its offline test exercises the same export with a missing source archive.

For a false positive, identify the live caller and reproduce the diagnostic in a small fixture. Document the reason for
any narrow exception and test that removing it restores the diagnostic. Do not baseline findings, suppress whole
directories or mark every source file as an entry point. Knip runs with suppressions disabled.

The one inline Oxlint exception is `no-control-regex` in `scripts/mutation-stryker.ts`. The `failureText` function
matches the ASCII escape character to strip ANSI colors from error summaries. The next-line directive covers only that
expression. The colored error fixture in `mutation-stryker.test.ts` verifies the plain text.

To update pins, change the Go versions in `.github/tools/src/scripts/analysis-go.ts` or the exact npm dev dependencies
in `package.json` and `package-lock.json`. Update the corresponding tests and this section. Reinstall npm dependencies
after lockfile changes. Run the controls on the supported toolchain before adopting a pin.

```bash
node --test .github/tools/src/scripts/analysis-go.test.ts .github/tools/src/scripts/analysis-tools.test.ts
npm run check:go -- --qualify-only
```

Qualification exercises the installed Go binaries on clean and failing fixtures. The tools tests run the installed
analyzers in a miniature workspace and remove and restore each explicit Knip entry. Finish by running both full commands
above against the checkout and checking that `git diff --exit-code -- hooks/go/go.mod` succeeds.

### Code and dependency alerts

Agentics relies on GitHub Code Security for code scanning and Dependabot alerts for known vulnerabilities in
dependencies. Review alerts in the repository's Security tab. These services run independently of Validate. Weekly
validation needs no maintainer-supplied advisory report.

### Mutation testing

The mutation jobs in [`validate-mutation.yml`](.github/workflows/validate-mutation.yml) make small code changes
(mutants) and run the tests. A survivor means the tests passed with the change. Survivors alone never fail CI. Pull
requests and pushes skip mutation testing.

- Every Monday at 06:17 UTC, Validate runs nine gremlins and four Stryker targets. `internal/flow` is split by file into
  `flow-1` to `flow-3`, `internal/conformance` runs alone, and `rest` covers the other packages except the test helpers
  in `internal/hosttest`. Stryker starts fresh because cached results can miss dependency changes. Open **Weekly
  mutation evidence** for the comparison. Its `weekly-mutation-<run>-<attempt>` artifact contains `record.json` with
  unfiltered survivor counts.
- The same run also mutates four eval engine targets (`evals-*`), compared under **Weekly engine mutation evidence**.
  Its `evals-weekly-record-<run>-<attempt>` artifact holds that record. The
  [testing notes](.github/tools/src/evals/docs/ARCHITECTURE.md#compare-and-testing-test-only) list the targets.
- Manual dispatch runs the same targets. Stryker can reuse results for unchanged files and tests unless you select
  `fresh`. `Mutation / Summary` merges the indexed artifacts and keeps the manual fallback to an empty ledger. Even a
  fresh manual run stays outside weekly history. The normal `Summary` runs independently. The engine targets never reuse
  saved results, and a dispatch publishes no engine record.

Check **Evidence issues** first. Missing targets, failed baselines or tools, unfinished mutants and an unreadable or
invalid ledger make the weekly report incomplete. Inspect `mutation-<run>-<attempt>-<target>` for partial results. Fix
the cause and rerun all jobs together. Incomplete evidence fails weekly validation and leaves any observed survivors
unclassified. A failed record upload also fails weekly validation.

The baseline is the latest earlier compatible scheduled result from this repository's default branch, using each run's
latest completed attempt. The report format, tools, targets, settings and test exclusions must match. An unrelated
validation failure leaves successfully published mutation evidence eligible. On a first run or when compatible history
is unavailable, current survivors are unclassified. A complete published record can still seed the next comparison.
Check both run IDs and commits before interpreting a change.

Start with **New survivors**. The report applies today's equivalence ledger to both runs and counts occurrences of each
identity. Moving a line adds nothing. A second identical occurrence adds one, and the report cannot tell which copy is
new. Check the listed test exclusions, then reproduce locally with `npm run test:mutation -- <file>...` for TypeScript
or `make -C hooks/go mutation PKG=./internal/<name>` for Go. If the change affects observable behavior, add a test that
passes on the original and fails on the mutant.

A full Stryker run over a large area can take many hours. These options bound one run:

- `--max-minutes <n>` stops Stryker after n minutes. A stopped run has no result, so pair it with a sample.
- `--sample <n> --seed <s>` mutates about n mutants drawn from the seed. Use a new seed each run, such as the week, so
  repeated runs cover different mutants. The draw is written to `reports/mutation/sample.json`.
- `--max-test-seconds <s>` times each test file first and leaves out the files slower than s seconds, listed in
  `reports/mutation/test-cost.json`. Mutants that only those files catch report as surviving or not covered.
  `--test-times <file>` reuses that report instead of timing again.
- `--ignore-static` skips mutants that run only while a module loads. Stryker warns when they take a large share of the
  run, since each one reruns every test file.

A survivor that cannot change behavior (an equivalent mutant) goes in
[`.github/tools/src/scripts/mutation-equivalents.json`](.github/tools/src/scripts/mutation-equivalents.json) with
`tool`, `file`, `mutator`, the trimmed `source` line, and a `reason`. The report matches an entry on `tool`, `file`,
`mutator`, and the trimmed source line. An edit to that line stops the match. Keep the ledger a readable JSON array,
using `[]` when empty. Review **Stale ledger entries** on a complete run and update or remove entries that no longer
apply.

Know these limits when you read a report:

- A Stryker run that you stop with Ctrl-C leaves `.stryker-tmp/` behind. Delete it before `npm run plugin:validate`,
  which reads every `SKILL.md` and finds each copy there a duplicate.
- gremlins mutates every line of a changed file, not only the changed lines. Its "mutated" cell shows `—`.
- Stryker skips the test files in `EXCLUDED_TEST_FILES` in
  [`mutation-config-values.ts`](.github/tools/src/scripts/mutation-config-values.ts). A mutant that only those tests
  would kill shows as a survivor or as not covered. The report lists the excluded files.
- Keep `GREMLINS_VERSION` in `validate-mutation.yml` and `validate.yml` aligned with
  [`hooks/go/Makefile`](hooks/go/Makefile). The weekly comparison records the installed tool version.

### Known host traps

A whole-repo command can fail here for a reason unrelated to the change. Scope it rather than treating the check as
unreachable:

| Command                               | What can go wrong here                                                                                                                                                                      | Scope it to                                                                                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run plugin:validate`             | Requires the hook toolchain and installed npm dependencies; on native Windows, `hooks/go/internal/flow` `TestStalePointerQuotedSafeCharactersStayBareCommand` can fail and `cmd/hook` skips | Run one domain with `node .github/tools/src/conformance/cli.ts <domain> --repo .`; `hooks` requires a trusted verifier. Fast mode skips tests and does not replace full validation. |
| `npm run test:tools` (native Windows) | `setup-worktree.test.ts` fails when local `npm` is below `12.2.2`, and the symlink test in `.github/tools/src/release/tar.test.ts` (`extractTar`) can fail on native Windows hosts          | Upgrade global `npm` to `>= 12.2.2` ([Prerequisites](#prerequisites)), run targeted tests with `node --test <file>`, and let Linux CI validate the full suite                       |
| `npx prettier --write <paths>`        | Passing unsupported extensions such as `.txt` errors with `No parser could be inferred`                                                                                                     | Pass only Prettier-supported files (for example, `.md`, `.ts`, `.json`, `.yaml`), then confirm with `npm run format:check`                                                          |
| `npm run format:check`                | Nothing known; an offender is a real finding                                                                                                                                                | `npx prettier --check <paths>` for the paths the change touched                                                                                                                     |

The hooks module tests run on Linux for selected pull requests and pushes, and on Linux, macOS and Windows for weekly
and manual runs. A failure there is a real finding. `rg` skips dot-directories without `--hidden`, so a bare sweep
cannot see `.claude/`.

### Healthy output

Each entry below is the output of a passing run. If a run does not show it, the check did not pass. A check can still
skip work without installed dependencies: the boundary check prints `SKIP <rule>: TypeScript is not installed` above
`boundaries: 0 failures`, and a row of the `=== Timing summary ===` reads `skipped`.

| Command                        | Healthy output                                                                                                                                                   |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run test:hooks`           | `ok` for each tested package (`?` for a package with no test files), and no `FAIL` line                                                                          |
| `npm run test:tools`           | `ℹ fail 0` and `ℹ cancelled 0`                                                                                                                                   |
| `npm run test:evals`           | `ℹ fail 0` and `ℹ cancelled 0`                                                                                                                                   |
| `npm run test:typecheck`       | nothing after each `tsc --noEmit -p tsconfig.json` line                                                                                                          |
| `npm run test:boundaries`      | `boundaries: 0 failures`                                                                                                                                         |
| `npm run format:check`         | `All matched files use Prettier code style!`                                                                                                                     |
| `npm run plugin:validate`      | every stage row of `=== Timing summary ===` reads `passed`                                                                                                       |
| `npm run plugin:validate:fast` | `✅ Fast validation passed. The Go and TypeScript test suites were not run; ...`, and no timing summary row reads `skipped` (`tools tests  not run` is expected) |

## Area boundaries

The four areas (`hooks`, `evals`, `tools`, `skills`) may depend on each other only as
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#area-boundaries) allows. To check a change, run the boundary check from
the repository root. `npm run plugin:validate` runs it too.

    npm run test:boundaries

Each failure prints as `FAIL <rule>: <path>: <message>`, and the last line is `boundaries: <N> failures`. Exit code `0`
means no failures, `1` means failures, and `2` means `tsc` could not run (an `ERROR` line says why, and it outranks any
failure). `SKIP <rule>: TypeScript is not installed` means `node_modules/typescript/bin/tsc` is missing; run
`npm ci --ignore-scripts` once to enable `area-ts-import` and `area-skill-import`.

| Rule                 | Fails when                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `area-go-require`    | `hooks/go/go.mod` has any `require` or `replace`                                                                   |
| `area-go-module-set` | a `go.mod` other than `hooks/go/go.mod`, or any `go.work`, exists at the root or inside the four areas             |
| `area-ts-import`     | `tools` imports a repository file outside `tools`                                                                  |
| `area-ts-dependency` | the workspace list is not exactly `tools`, or `.github/tools/package.json` names a local directory as a dependency |
| `area-skill-import`  | a skill script imports a file outside its own skill directory or a non-built-in package                            |
| `area-codeowners`    | `CODEOWNERS` lacks an entry for an area                                                                            |

The two Go rules run in the conformance `repo` domain; the other four are the TypeScript check. `hooks/go` is the only
Go module root the Go rules recognize, and for them the `tools` area is both `.github/tools` and a top-level `tools`
directory.

CI runs the cheap jobs, including the `Check` legs, on every pull request. `Test / Go` and the `ts-suite` workspaces
follow the changed areas: a pull request that touches one area runs the shards that read it, `skills` feeds the `hooks`
shard, and a path outside the four areas that is not documentation Markdown, root prose, or a plugin manifest runs
everything. Changes under `.github/tools/src/scripts/` also run everything. The table is in
`.github/tools/src/scripts/ci-areas.ts`. `CODEOWNERS` keeps its `*` line and one entry per area.

## Branching and Pull Requests

- Branch from `main`. Pull requests target `main`.
- Keep pull requests focused. A pull request should contain one coherent change. A refactor bundled with a behavior
  change is two pull requests.
- Describe **what changed and why** in the summary, and include the verification steps you actually ran along with their
  results. If a check was unavailable to you, say so rather than omitting it.
- Fill in [the pull request template](.github/PULL_REQUEST_TEMPLATE.md). Its four sections **are** this repository's
  changelog entry — the description becomes the commit body on squash. See
  [Versioning and the change record](#versioning-and-the-change-record).
- `@zacharymuehlich` owns every path via [`CODEOWNERS`](CODEOWNERS) and is requested automatically.
- Formatting is fixed for you at commit time: the pre-commit hook (`.github/husky/pre-commit`, activated by
  `npm install`) runs prettier over your staged files. CI's `format` job is check-only and never pushes. If it fails,
  your clone missed `npm install` or a commit used `--no-verify`; run `npm run format` and commit the result.

### Flow-state merges

`.gitattributes` marks `docs/specs/**/state.tsv` as `merge=union`. When two branches both append rows to the same
`state.tsv`, a local `git merge`, `git rebase`, or `git cherry-pick` keeps both sides' rows with no conflict. When both
branches created the file, Git keeps one version line and one header row. A conflict resolved by hand can repeat them,
and the conformance rule `state-tsv-shape` accepts that.

GitHub did not apply the driver when tested: on 2026-09-29 the REST merges API (`POST /repos/{owner}/{repo}/merges`)
returned `409 Merge conflict` for a pair of branches that a local `git merge` merged cleanly. Expect the merge button
and the merge queue to behave the same way; only the API was tested. When a pull request reports a conflict only in a
`state.tsv`, merge `origin/main` into the branch locally, where the driver applies, and push. Git reads `.gitattributes`
from the checked-out branch, so a branch cut before the `merge=union` line existed still conflicts on that first merge:
keep both sides' rows, remove the markers, and commit. A row edited by hand survives a union merge in both versions, so
write a correction as a new row and never edit one.

A merge never needs a re-sort. A union merge can put one side's rows ahead of the other's, and a rebase can replay a row
a second time. The `flow` helper counts identical rows once, keeping the first occurrence. It orders rows by `ts`.
Distinct rows with the same timestamp keep their file order, so the last of those rows at the greatest `ts` determines
the current state. Nothing rewrites or sorts the file, and no conformance rule checks row order. The contract is in
[`flow-state.md`](skills/execute/references/flow-state.md#what-a-reader-sees).

### Recommended PR checklist

- [ ] `npm run plugin:validate` passes (the full run; `plugin:validate:fast` does not count)
- [ ] `npm run test:hooks` passes if you touched `hooks/go`
- [ ] Any added or changed skill was evaluated and the results are in `## Verification`
      ([Evaluate a proposed skill change](#evaluate-a-proposed-skill-change))
- [ ] Hook binaries rebuilt (`make -C hooks/go build-all`) after the final rebase if hook source changed
- [ ] Formatting clean (the pre-commit hook covers this; `npm run format:check` to confirm), with any new fixture added
      to `.prettierignore`
- [ ] PR title is `<type>(<scope>)<!>: <summary>` with no version suffix; its type decides the release
- [ ] PR description's `## What changed` written
- [ ] `docs/RENAMES.md` gained a row, if anything was renamed or retired
- [ ] `README.md`, `AGENTS.md`, and `docs/README.md` updated where they now say something untrue
- [ ] `## Verification` filled in with what you ran and what it showed

## Versioning and the change record

No one picks the plugin version. A squash merge to `main` is released by semantic-release from the PR title, which
becomes the commit subject:

| Title                                                                 | Release |
| --------------------------------------------------------------------- | ------- |
| `feat(...)`                                                           | minor   |
| `fix(...)`, `perf(...)`                                               | patch   |
| any type with `!`, or a body `BREAKING CHANGE:` footer                | major   |
| `docs`, `refactor`, `test`, `chore`, `ci`, `style`, `build`, `revert` | none    |

A `revert:` title without `!` releases nothing, including one whose body carries `This reverts commit <sha>.` (what
`git revert` and GitHub's revert button write into the revert commit), because the release configuration says so. A
`revert!:` title is a major like any other type with `!`. Reverting a shipped `feat` or `fix` therefore does not ship
the revert; a separate `fix` or `feat` change does. Retitle a pull request opened from the GitHub button to
`revert: <summary>`; a title such as `Revert "feat: x"` fails the title rule.

A change to skill or hook text that should ship is a `feat` or a `fix`, never a `docs`. A retirement that does not break
an install is a `feat` without `!`. The PR metadata jobs reject a title ending in a version, a `BREAKING CHANGE:` body
line without `!` in the title, and any change to a plugin version field in the five manifests. It prints the level the
merge adds to the next release as `Release level: <none|patch|minor|major>`. The preview reads only the title and the
breaking-change footer, and the release level follows from those alone.

Every release waits for the `release-commit` reviewer before the release commit is pushed, and the waiting job is named
for its level ([ADR 0027](docs/adr/0027-one-approval-covers-every-release.md)). The release commit changes only the five
manifest version fields, is authored by the release App, and is tagged `v<version>`. The `prepare` job verifies that
shape before anything is built from it. A maintainer dispatches the workflow when a release is wanted, as [CI](#ci)
describes.

### The pull request description is the changelog

This repository keeps no `CHANGELOG.md`. Pull requests squash into `main` with the PR title as the commit subject and
the PR description as the commit body, so `git log` is the change record. Write the entry once, in the description, and
describe the change there.

Two repository settings make this work, and both are load-bearing: `squash_merge_commit_title` is `PR_TITLE`,
`squash_merge_commit_message` is `PR_BODY`, and squash is the only merge method allowed. A merge commit or a rebase
merge would drop the description on the floor.

| Section               | Holds                                                                    |
| --------------------- | ------------------------------------------------------------------------ |
| `## What changed`     | What changed and why. **Required.**                                      |
| `## Breaking changes` | What a revert undoes and does not, what could break, and migration steps |
| `## Verification`     | What ran, what it showed, and any check that could not run               |
| `## Issue linkage`    | `Closes #N`, `Part of #N`, or `Issue linkage: none — <reason>`           |

`## What changed` has no word target: keep it as short as possible without losing granularity, and let a small visual
carry structure that prose would narrate
([`skills/gh/references/pull-requests/body.md`](skills/gh/references/pull-requests/body.md)). The
`PR / Title and description` job fails on a missing or empty section. It is the only backstop: with no changelog file, a
description nobody wrote is a change nobody recorded.

The template carries no checkboxes. The whole description becomes the commit body, so scaffolding would travel into
`git log` with it. Your pre-merge checklist is the [Recommended PR checklist](#recommended-pr-checklist) above.

Renames and retirements need one more step: add a row to [`docs/RENAMES.md`](docs/RENAMES.md) in the same pull request.
`git log` cannot answer "what happened to `wrap`?" without the commit that did it.

Changes made before 2026-08-21 were recorded in `CHANGELOG.md`. That file is readable at commit `8fc040a8`, the last
commit that contained it.

## Commit Message Convention

Agentics uses [Conventional Commits](https://www.conventionalcommits.org/) with an optional scope. The title carries no
version; the type decides the release (see [Versioning](#versioning-and-the-change-record)):

```text
<type>(<scope>)<!>: <summary>
```

Allowed types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `style`, `ci`, `perf`, `build`, `revert`. The
artifact areas include `hooks`, `skills`, `plugins`, `tools`, `docs`, `evals`, or a single skill name. A `!` marks a
change that breaks existing behavior for consumers.

Commits carry no AI attribution trailer. The `git` skill forbids one even when a host supplies it, and the conformance
rule `ai-attribution-trailer` rejects any text in skills, eval banks, or the published docs (`docs/guide`,
`docs/surfaces`) that asks for one.

```text
feat(hooks): secrets-guardian blocks credential reads before they happen
refactor(hooks)!: rename tool-guardian to command-guardian; block on Codex
docs: correct the registered skill count in the copilot-cli probe block
fix(skills): handoff questions read as natural English with the invocation in parentheses
```

Write the summary as a statement of what the change does, starting in lower case, with no trailing period. Proper names
and acronyms within the summary keep their usual case. The PR title becomes the squash commit subject; CI checks its
type, optional scope and breaking-change marker, and summary on every push to the pull request.

## CI

Pull requests to `main`, pushes to `main`, a weekly schedule, and manual dispatch run
[`validate.yml`](.github/workflows/validate.yml). Pull requests and pushes run selected suites on Ubuntu. Pull requests
skip coverage reports. A push to `main` selects jobs and coverage from the areas changed since the last successful push
run. A newer push cancels an older push run, and a newer manual run cancels an older one on the same branch other than
`main`.

Weekly and manual runs select every test area, add macOS and Windows, and include coverage reports. Weekly runs use
normal caching and run two test files at once on each of the three Windows TypeScript shards. Manual dispatch also
offers a cold cache, four files at once per shard and a fresh Stryker run.

Validate groups jobs under `Setup`, `PR`, `Check`, `Test`, `Coverage`, `Manual`, `Mutation` and `Summary`. The
`Coverage`, `Manual`, and `Mutation` jobs live in the reusable workflows `validate-coverage.yml`, `validate-manual.yml`,
and `validate-mutation.yml`, which only `validate.yml` calls. A skipped group shows as one entry instead of one per job.
`Summary` fails when a required job's result differs from what the event and the changed areas call for. It shows the
release level a pull request would ship and lists each required check on the run page.

Weekly `Summary` also checks 13 platform receipts for the current run and attempt. It requires five Go legs, five
TypeScript legs, Windows x64 dispatch and both native smoke targets. Check the named discrepancies if the job fails even
though the suite jobs passed. Rerun all jobs together so every receipt belongs to the same attempt.

| Job                                          | What it does                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR / Title and description                   | The PR title against the commit convention, the release markers, and the `## What changed` section; reports the release level to `Summary`; pull requests only                                                                                                                                                                                                                         |
| PR / Version fields                          | Fails when a pull request changes the plugin version in any of the five manifests; pull requests only                                                                                                                                                                                                                                                                                  |
| Check / Claude plugin (strict)               | The provider-native Claude Code manifest validator, pinned                                                                                                                                                                                                                                                                                                                             |
| Check / Antigravity plugin                   | The provider-native Antigravity manifest validator (`agy plugin validate`)                                                                                                                                                                                                                                                                                                             |
| Check / Skills, Manifests, Docs, Repo, Hooks | Agentics's own repository rules (`.github/tools/src/conformance`), one leg per area. Hooks runs the Go hook auditor without the module tests: gofmt, vet, the schema, source-only executable enforcement and verification of rebuilt runtimes and the launcher, and the dispatch smoke. Skills also runs the forge MCP safe-write examples                                             |
| Check / Go analysis                          | Runs `npm run check:go` on Ubuntu whenever the Go suite is selected                                                                                                                                                                                                                                                                                                                    |
| Check / Tools analysis                       | Runs `npm run check:tools` on Ubuntu whenever the TypeScript suite is selected                                                                                                                                                                                                                                                                                                         |
| Check / Format                               | Prettier `--check`. It never pushes; the pre-commit hook does the fixing                                                                                                                                                                                                                                                                                                               |
| Check / Shellcheck                           | `shellcheck -S style` over every tracked `*.sh`, except the frozen corpus copies of `plugin.sh` and `verify-stage.sh` under `hooks/go/cmd/hook/testdata/corpus/scripts/`                                                                                                                                                                                                               |
| Check / gh-aw lock drift                     | Recompiles the `release` and `backlog-grooming` gh-aw locks with pinned gh-aw and fails on any change, including an uncommitted lock                                                                                                                                                                                                                                                   |
| Test / Go (os, check)                        | Runs the hooks module tests on Ubuntu when hooks or skills change, checks the 90% statement-coverage floor and verifies rebuilt checksums. Hook changes also run race detection and fuzz each target for 30s on Ubuntu. Weekly and manual runs include all three Ubuntu checks and the tests on macOS and Windows                                                                      |
| Test / TypeScript (os, workspace, shard)     | Runs the tools tests, typechecks every npm workspace and checks area boundaries on Ubuntu when selected by `.github/tools/src/scripts/ci-areas.ts`. Weekly and manual runs add the tools tests on macOS and Windows. Installs pinned Go to compile test fixtures.                                                                                                                      |
| Coverage / TypeScript report                 | Converts the Ubuntu lcov reports into one Cobertura report with `.github/tools/src/coverage/cli.ts lcov`, writes line and branch coverage per workspace, and the source files no test loaded, to the job summary; a second job uploads the report as code coverage; never runs on a pull request; runs on pushes to main that touch its paths, the weekly schedule and manual dispatch |
| Manual / Windows hook dispatch               | Builds the Windows `.exe` from source, then runs `hooks/run-hook.cmd` and that `.exe` through real `cmd.exe`; also covers the Windows fetch path through `fetch-hook.ps1`. Runs weekly and on manual dispatch on Windows x64                                                                                                                                                           |
| Manual / Native hook smoke (os)              | Weekly and on manual dispatch, on `macos-15-intel` and `windows-11-arm`, rebuilds the runner's own binary and checks it against `hooks/SHA256SUMS`, confirms each runner is really the labeled architecture, runs the native binary directly, then a command-guardian deny/benign dispatch smoke through `run-hook.cmd` with fetching off and the other architecture's binary removed  |
| Coverage / Go report and upload              | Converts the Ubuntu Go profile to Cobertura and uploads it as code coverage; never on a pull request                                                                                                                                                                                                                                                                                   |
| Mutation / Mutate and Mutation / Weekly      | Manual and scheduled runs share the full gremlins and Stryker matrix. Only manual runs use `Mutation / Summary`                                                                                                                                                                                                                                                                        |
| Mutation / Engine                            | Manual and scheduled runs mutate the four eval engine Stryker targets, with nothing saved; the artifacts carry the `evals-mutation-` prefix                                                                                                                                                                                                                                            |
| Weekly mutation evidence                     | Scheduled runs check each target, compare survivors and publish the current record                                                                                                                                                                                                                                                                                                     |
| Weekly engine mutation evidence              | Scheduled runs compare the engine targets and publish `evals-weekly-record-*`; manual runs produce a rehearsal that publishes nothing                                                                                                                                                                                                                                                  |
| Evals native                                 | Scheduled runs only: calls `test-evals-native.yml` for the Windows and macOS engine legs, then checks their four receipts                                                                                                                                                                                                                                                              |
| Coverage / Eval engine                       | Runs the engine suite with coverage on Ubuntu and validates the merged report; never on a pull request; no threshold                                                                                                                                                                                                                                                                   |
| Summary / Weekly verdict                     | Scheduled runs require `Summary`, `Weekly mutation evidence` (with its record published), `Evals native` and `Weekly engine mutation evidence` to succeed                                                                                                                                                                                                                              |
| Summary                                      | Compares each job's result with what the event and the changed areas call for, and writes the run page summary                                                                                                                                                                                                                                                                         |

The Skills job compares offline rules with the eval engine on synthetic inputs. The separate
[Test Evals](.github/workflows/test-evals.yml) and [Test Evals Native](.github/workflows/test-evals-native.yml)
workflows test the engine. Test Evals selects its tests from the diff, and Test Evals Native runs weekly and on manual
dispatch. None of these workflows run paid model evaluations.

When a fuzz step fails, Go writes the crashing input under that package's `testdata/fuzz/` directory on the runner, and
the job uploads it as the `fuzz-crashers` artifact. That artifact is the only copy that outlives the run — the log gives
you the path and hash but not the bytes. Download it, restore the file at the same path in your checkout, and
`go test -C hooks/go ./internal/shellwords -run 'FuzzParse/<hash>'` replays exactly that input. Commit the file
alongside the fix: seed corpus entries run on every ordinary `go test`, so the crash stays pinned as a regression.

See [Mutation testing](#mutation-testing) for weekly comparisons, manual controls and survivor triage.

On pull requests, drafts included, the `PR / Title and description` and `PR / Version fields` jobs check the PR title
against the commit convention, the `## What changed` section, and the manifest version fields. They run on the same
events as the rest of `validate.yml`, so an edit to the title or description alone does not re-run them: push again
after editing.

Tool versions are pinned inline on purpose so an upstream release cannot turn a passing pull request red on its own.
Roll them forward deliberately, in a requirements review.

Node 26.13.1 bundles npm 11, and `engines.npm` requires npm 12. Every job that runs `npm` or `npx` therefore installs
the pinned npm 12 straight after `setup-node` (`npm install --global --ignore-scripts npm@12.2.2`).
`ci-workflow.test.ts` fails when a job runs npm without that step, or when the pinned version differs from
`engines.npm`. A change to the version updates `package.json`, the workflows, and the recompiled `release.lock.yml`
together.

The [agentic GitHub Release workflow](.github/workflows/release.md) runs only when a maintainer dispatches it on `main`
(Actions, Agentics Release, Run workflow); a push to `main` starts no release, so merges accumulate until you dispatch,
and one dispatch releases every commit since the last tag as a single version at the highest level among them. It
versions the repository only when a commit since the last tag releases. Provider installs resolve `agentics@muehz` from
the user's verified release package. The workflow builds and verifies the ten release files, attests their provenance,
publishes the release, and enriches its notes with AI highlights (ADR 0010). By default the release is a real release,
marked latest, and the dispatch is the sign-off: release immutability locks the assets and tag at publication, and
nobody looks between publication and `latest`. Set the `prerelease` input to `true` to publish a non-latest pre-release
instead. Only a major release waits on a reviewer, before the release commit is pushed; no job waits on one after that.
You promote a pre-release yourself from the repository's Releases page once the run has finished — untick "Set as a
pre-release" and tick "Set as the latest release" (unless you are promoting a back-port behind a newer release) — and
that promotion is the sign-off. Before promoting, check the pre-release's assets and notes. An enriched release opens
with a highlights heading, carries the agent's highlights grouped into categories, then a provenance line naming the
run, engine, and model that drafted them, and ends with the baseline notes generated from the squash commit subjects,
collapsed in a "Full changelog" block. AI failure leaves the baseline notes in place. You can edit the notes at any
time; a release the workflow no longer recognizes as its own composition is left untouched on a rerun rather than
overwritten. A stray `untagged-*` tag can still remain from a release made under the old draft pattern;
`release context` fails on one, and the recovery is `git push origin :refs/tags/<tag>` to delete it. A bad release is
not corrected in place — release immutability locks its assets and tag the moment `stage` publishes it — it is replaced
by the next patch version. If a run fails after the release commit and tag are pushed, dispatch the workflow on `main`
again: it stages the head's tag. Staging reconciles a matching draft without overwriting assets or notes; an
already-published matching release, in either state, is verified and left unchanged, and the log says when the
`prerelease` input did not apply. The `stage` job log says which it did: `adopted draft <id>`, `created draft <id>`,
`published release <id>`, `published pre-release <id>`, `found published release <id>`, or
`found published pre-release <id>`. [`docs/maintainers/release-runbook.md`](docs/maintainers/release-runbook.md) covers
key rotation and the manual path.

`release.md` is a [gh-aw](https://github.com/github/gh-aw) source file. GitHub runs the compiled `release.lock.yml`
beside it, never the Markdown, so a change to the source takes effect only once the lock file is recompiled and
committed in the same change.

The workflow itself calls one command through the local composite action `.github/actions/release`. That command is
`.github/tools/src/release/cli.ts`, TypeScript that Node runs directly, and it has eight subcommands: `set-version`,
`resume-check`, `check-commit`, `bundle`, `asset-roster`, `context`, `verify`, and `stage`. The action installs the
pinned Node (the version `release.md` pins) and runs all but two: `set-version`, which semantic-release's release plugin
(`.github/tools/src/release/plugin.ts`) runs in a child process when it prepares the release commit, and `asset-roster`,
which the `stage` job runs directly. Only `bundle` sets up Go, to build the hook verifier.

A second gh-aw workflow, [`backlog-grooming.md`](.github/workflows/backlog-grooming.md), runs daily at 13:10
America/Chicago and on manual dispatch. It groups open issues into Feature issues labeled `agentics: feature`, links the
grouped issues as sub-issues, moves children between its own Features or closes them when a grouping changes, and
rewrites the one issue labeled `agentics: backlog-index`, creating and pinning it on the first run. Scheduled runs
apply. A manual dispatch defaults to `mode: plan`, which writes only the proposal into the index and changes no other
issue. The agent only proposes; `.github/tools/src/scripts/backlog-grooming.ts` applies the plan within per-run caps and
only edits Feature issues that carry the `agentics: feature` label. Its lock follows the same recompile rule as
`release.md`: edit the source, recompile, and commit the lock in the same change.

### Recompile gh-aw workflow locks

`Check / gh-aw lock drift` recompiles `release.md` and `backlog-grooming.md` with the exact `gh-aw` release pinned in
`.github/workflows/validate.yml` (`GH_AW_VERSION` and `GH_AW_SHA256` in the `gh-aw-lock-drift` job). Local recompilation
must use that same release so the generated locks match CI byte for byte.

To run the pinned compiler standalone without changing your global `gh` extensions, download the matching release asset
and `checksums.txt` from `github/gh-aw`, verify the SHA-256 checksum, and compile both workflows:

```bash
# macOS / Linux (substitute linux-amd64, linux-arm64, darwin-arm64, or darwin-amd64)
VERSION=v1.4.8
ASSET=linux-amd64
TMP=$(mktemp -d)
gh release download "$VERSION" -R github/gh-aw -D "$TMP" -p checksums.txt -p "$ASSET"
(cd "$TMP" && grep "  $ASSET\$" checksums.txt | sha256sum -c -)   # macOS: shasum -a 256 -c -
chmod 0755 "$TMP/$ASSET"
"$TMP/$ASSET" compile release
"$TMP/$ASSET" compile backlog-grooming
```

```powershell
# Windows (substitute windows-amd64.exe or windows-arm64.exe)
$version = "v1.4.8"
$asset = "windows-amd64.exe"
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) "gh-aw-$version"
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
gh release download $version -R github/gh-aw -D $tmp --clobber -p checksums.txt -p $asset
$expected = (Select-String -Path "$tmp\checksums.txt" -Pattern "  $([regex]::Escape($asset))$").Line.Split()[0]
$actual = (Get-FileHash "$tmp\$asset" -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actual -ne $expected) { throw "checksum mismatch: expected $expected, got $actual" }
& "$tmp\$asset" compile release
& "$tmp\$asset" compile backlog-grooming
```

Alternatively, install the `gh` extension pinned to the same tag (`gh extension install github/gh-aw --pin v1.4.8`,
after removing any other pinned version), confirm `gh aw version` matches `GH_AW_VERSION`, and run
`gh aw compile release` and `gh aw compile backlog-grooming`.

Ordinary edits reuse the action SHAs cached in `.github/aw/actions-lock.json` and need no GitHub token. If a source edit
or compiler upgrade adds or changes an action reference, compile with GitHub authentication (`gh auth login` or
`GH_TOKEN`) so `gh-aw` updates `.github/aw/actions-lock.json`, then regenerate and verify
`.github/workflows/actions.lock` using the `gh-actions-lock` version pinned in `.github/workflows/verify-lockfile.yml`:

```bash
gh actions-lock --no-narrow --ignore-local-actions
node .github/tools/src/scripts/ci-actions-lock.ts
```

Pass `--no-narrow` so `gh actions-lock` keeps the commit SHAs that `gh-aw` emitted in `*.lock.yml`; narrowing them to
tags would trip `Check / gh-aw lock drift`. To run the same drift check CI runs (with the pinned `gh-aw` binary on
`PATH`), run `GH_AW_VERSION=v1.4.8 node .github/tools/src/scripts/ci-gh-aw.ts check`.

When upgrading the pinned `gh-aw` release itself, choose a non-prerelease tag on `github/gh-aw`, verify `linux-amd64`
against the release's `checksums.txt`, update `GH_AW_VERSION` and `GH_AW_SHA256` in `.github/workflows/validate.yml` and
the pinned version assertions in `.github/tools/src/scripts/ci-workflow.test.ts`, recompile both workflows, update
`.github/workflows/actions.lock`, review any generated permissions or action changes, and run `npm run plugin:validate`.

## Evaluate a proposed skill change

Every pull request that adds a skill or changes how one behaves must carry evaluation evidence. No automatic check runs
evals for you, so the evidence is the author's responsibility, and a reviewer may hold the merge until it is there. A
change to wording, links, or formatting that cannot change behavior needs no evaluation. When unsure, evaluate.

Evaluate the skill with one or both of these:

- **The Agentics eval engine**, which lives in [`.github/tools/src/evals/`](.github/tools/src/evals/README.md) and runs
  directly at the current commit ([`.github/evals/README.md`](.github/evals/README.md#the-in-repo-eval-engine)). Run the
  skill's pinned scenario bank (`.github/evals/skills/<name>.md`) against the changed skill and against `main` with
  `evals cycle`; if the description changed, also run its trigger bank with `evals trigger`
  ([`.github/evals/README.md`](.github/evals/README.md#cli-contract)). Name the commit you ran in the evidence.
- **A coding tool's own eval tooling**, such as `claude plugin eval` for Claude Code, for behavior the engine cannot
  observe, such as routing or hook interaction inside a real host.

The evaluation must be large enough to show a regression. Run every category of the bank and repeat runs whose results
vary. A single passing scenario is not enough. A change to the bank goes in the same pull request as the skill change
([ADR 0022](docs/adr/0022-eval-strategy.md)). In the pull request's `## Verification`, name the tool, model, and
revision you ran, give the results for the candidate and the base, and explain any criterion that fell below the bar. A
drop below the bar does not block the merge by itself. The reviewer reads the evidence and decides, and a maintainer
stamps `.github/evals/skills.yaml` only after reading it.

Keep `.github/evals/skills/<name>.md` frozen during skill-improvement iterations and never read or modify
`.github/evals/holdout/*.md` ([Holdout blinding rule](.github/evals/holdout/README.md#blinding-rule)). Cap focused
revisions at two per frozen bank, revert edits that do not beat the baseline, and track bank fixture bugs separately
from skill defects ([Skill improvement loop](skills/forge/references/evals/skill-improvement-loop.md)).

No workflow in this repository runs evals or writes eval-status stamps. A maintainer reviews the evidence before
stamping. There is no schedule, automatic PR evaluation, or required eval gate. This is deliberate: provider runs cost
more than PR CI's budget allows, so the evaluation [expected of every skill change](#evaluate-a-proposed-skill-change)
is run by its author.

### Capture and compare a chain baseline

`evals baseline` runs four chain skills through Copilot CLI. They are `intent`, `spec`, `decompose`, and `execute`, in
that order. `--capture` writes the verdicts and scorecards into one directory. `--compare` re-runs the four skills and
reports any criterion that fell below the bar:

```bash
node .github/tools/src/evals/cli/main.ts baseline --capture .github/evals/runs/<date>
node .github/tools/src/evals/cli/main.ts baseline --compare .github/evals/runs/<date>
```

The directory comes first and the flags come after it. Run the commands from the repository root. A relative path
resolves against the repository root, not the working directory. Pass an absolute path if that is easier.
`--model MODEL` selects the Copilot model, and the default is `EVAL_MODEL`, then `settings.copilot-model` in
`.github/evals/skills.yaml`. `--rebanked "NAMES"` names the skills whose bank was re-authored after the capture, so
compare measures them against the absolute bar instead of the old verdict. Its default is `decompose spec`.

Raw local captures belong in ignored `.github/evals/runs/`; do not commit them. The retired historical captures from
2026-08-30 through 2026-09-06 remain recoverable through Git history at revision
`7eb59f532e0cf7dc0fa91950bf02aaf9abd9df40`, under `.claude/evals/baselines/`.

Use `--model` and `--rebanked`, not the retired baseline script's `COPILOT_MODEL=` and `REBANKED=` variables. The
baseline command does not interpret those variables as options.

A bad argument exits 2, where the shell exited 1. A failed run or a regression exits 1 and keeps its run directory,
whose path the command prints.

### Prove a re-eval sweep

`evals proof` checks that every stamp agrees with its evidence and with the issue tracker:

```bash
GH_TOKEN=$(gh auth token) node .github/tools/src/evals/cli/main.ts proof --since 2026-09-25
```

It checks four things for each skill.

- The skill's entry in `.github/evals/skills.yaml` has an `eval-status` of `passing` or `needs-revision`. With
  `--since`, which is optional, `last-evaluated` is a real `YYYY-MM-DD` date on or after that date.
- A skill's `eval-digest` equals `evals digest`.
- Each `needs-revision` skill has an open `skill-quality` issue titled `skill-reeval: <name> stamped needs-revision`.
- No `passing` skill has such an issue open.

It prints each mismatch, then one summary line. It exits 1 on any mismatch or when it cannot list the issues or read a
skill, and 2 on a bad argument. A `--repo` with no skills is a bad argument, rejected before the issue listing. It reads
issues through the GitHub API with `GH_TOKEN` or `GITHUB_TOKEN`. `--github-repo` names the repository, and its default
is `muehz/agentics`.

## Live host checks

CI can't prove that an external coding tool loaded Agentics or honoured a hook decision. If a change affects
installation, hook dispatch, or skill routing, run the **Live check** in the affected
[surface document](docs/surfaces/README.md) and report the result in the pull request.

## Decisions and Architecture

- Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the marketplace design, repository layout, and loading order.
- Read [`docs/surfaces/`](docs/surfaces/) for one document per supported surface and the upstream review ledger
  recording when each provider's requirements were last checked.
- Read [`docs/adr/`](docs/adr/) for the architecture decision records.

Open an ADR when a decision is hard to reverse, surprising without context, and the result of a real trade-off. Not
every choice needs one.

## Third-Party Content

Preserve upstream licenses and attribution when changing third-party content. Keep unrelated vendored prose unchanged.

Attribution lives in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). Record new vendored content and substantive
adaptations there in the same pull request.

## Questions

Open an issue. For where a kind of change is documented in this checkout, [`AGENTS.md`](AGENTS.md) has the map.

## License

By contributing, you agree that your contributions are licensed under the repository's [LICENSE](LICENSE).
