---
derived-from: [intent.md]
---

# Spec: Integrate the eval engine as a first-class part of Agentics

- **Change:** Consolidate the eval engine into `.github/tools/src/evals/` under the single `.github/tools` workspace,
  unify tooling, documentation, and Node `>=26.12.1` constraints, and prune verified Tier 1 and Tier 2 dead and legacy
  code.
- **Why now:** Pull requests #126, #127, #129, and #130 imported the engine and moved eval data to `.github/evals/`, but
  the engine remains an isolated nested npm package with duplicate lockfiles, separate-repo docs, and retired
  compatibility paths.
- **Out of scope:** Moving eval data out of `.github/evals/`, rewriting active scenario or holdout banks, modifying
  shipped plugin skills or Go hooks, or invoking paid model providers in CI.
- **Ask:** Elevated tier (public contract, CLI entry path, and trust-boundary changes); approve this spec separately
  before handoff to `/agentics:decompose`.
- **Risk:** Pruning `self-graded-v1` or shifting CLI and Node version floors could break an active caller, conformance
  check, or contributor environment if a reference is missed.

## Problem Statement

See [intent.md](intent.md) for the full problem capture, direction challenge, and approved constraints.

The eval engine currently lives in `.github/tools/evals/` as an isolated nested npm package outside root `package.json`
`"workspaces"`. It duplicates `package.json`, `package-lock.json`, `tsconfig.json` (identical compiler options to
`.github/tools/tsconfig.json`), `.prettierrc`, `.prettierignore`, `node_modules/`, and `scripts/node-test.ts`, and is
excluded from root `npm run test:typecheck` and `npm run test:boundaries`. Its documentation and root Agentics docs
still carry separate-repo framing, stale references (such as the deleted `src/testing/agentics-fixture/` snapshot), and
missing workflow entries (`evals-ci.yml`, `evals-native.yml`). Dead separate-repo scaffolding and retired compatibility
paths also remain in the tree.

**Binding constraints from `intent.md`:**

- Conformance and the eval engine must continue resolving the engine and its bundled fixtures from the trusted auditor
  checkout (by module location), never from `--repo`.
- Engine sources continue running directly from source under Node type-stripping with erasable TypeScript syntax and
  pinned runtime dependencies (`yaml`, `koffi`).
- Integrating the engine into `.github/tools/src/evals/` must keep `npm run test:tools` and `npm run plugin:validate`
  fast by excluding the ~8,000-test eval suite from `test:tools`.
- Public repository hygiene applies throughout (zero secrets, private paths, or retired private-repo names), and CI
  never invokes paid model providers.
- Any Tier 2 legacy removal must confirm no active CLI verb, conformance rule, or `.github/evals/skills.yaml` entry
  relies on it, and must update `CONTRACT.md` in the same change.

## Solution

**At a glance**

- **Behavior:** One root `npm ci --ignore-scripts` on Node `>=26.12.1` installs all tools and eval engine dependencies;
  root `typecheck`, `format:check`, and `test:boundaries` cover `.github/tools/src/evals/` automatically while
  `test:tools` stays fast and `test:evals` / `evals-ci.yml` / `evals-native.yml` run the eval engine suite; Tier 1
  scaffolding, `self-graded-v1`, and `scripts/compare-grades.ts` are removed.
- **Interfaces:** Canonical CLI entry at `.github/tools/src/evals/cli/main.ts`, unified `engines.node` (`>=26.12.1`)
  across root, `.github/tools`, and `.github/release`, `npm run test:evals` script, and updated `CONTRACT.md` /
  `ENGINE.md` making `separate-provider-v1` the sole valid `grading-method`.
- **Files and modules:** Moves `.github/tools/evals/src/*` flat into `.github/tools/src/evals/*`, keeps bundled fixtures
  at `.github/tools/src/evals/fixtures/`, focused docs at `.github/tools/src/evals/docs/` (plus module `README.md` and
  `CONTEXT.md`), and evals-only scripts (`check-tracked-javascript.ts`, `profile-reporter.ts`) at
  `.github/tools/src/evals/scripts/`; removes nested npm/config files and `.github/dependabot.yml`'s
  `/.github/tools/evals` entry; updates `.github/tools/package.json` (`koffi@3.4.1`, split `test` / `test:evals`),
  `eval-check.ts`, `bundled-fixtures.ts`, `shell-allowlist.json`, `.prettierignore`, `ci-areas.ts`, `evals-ci.yml`,
  `evals-native.yml`, and root documentation.
- **Unchanged:** `.github/evals/` data layout and scenario/holdout banks, logical bank fixture identifiers
  (`evals/fixtures/<skill>/<source>`), active single-configuration packet/run support (`packet/legacy.ts` —
  `buildLegacy` for single-configuration `evals packet` and `buildLegacyBatch` for unpaired `with_skill`-only
  `evals cycle` when `--baseline` is omitted), active Windows Job helper scripts (`windows-launcher.ps1`,
  `windows-cleanup.ps1`), shipped skills, and Go hooks.
- **Risk:** Flattening into `.github/tools/src/evals/` shifts relative URL climbs (`eval-check.ts`,
  `bundled-fixtures.ts`, `readme.test.ts`, `hooks-qualification.test.ts`), `shell-allowlist.json`, and `.prettierignore`
  paths; updating `engines.node` affects `plugin/floor.ts`, `cloud-setup.sh`, and existing test fixtures; removing
  `self-graded-v1` rejects evaluated records and model-scored non-observation scorecards lacking
  `separate-provider-v1`.

### Workspace, packaging, and directory integration

The eval engine merges flat into the existing `.github/tools` npm workspace under `.github/tools/src/evals/`, matching
sibling tools (`.github/tools/src/conformance/cli.ts`, `plugin/cli.ts`, `release/cli.ts`):

- **Single dependency graph:** Add `"koffi": "3.4.1"` to `.github/tools/package.json` `dependencies` alongside
  `"yaml": "2.9.1"`. Remove `.github/tools/evals/package.json`, `.github/tools/evals/package-lock.json`,
  `.github/tools/evals/tsconfig.json`, `.github/tools/evals/.prettierrc`, `.github/tools/evals/.prettierignore`, and the
  nested `node_modules/`. Remove the `/.github/tools/evals` entry from `.github/dependabot.yml` because root
  `package-lock.json` now owns `koffi` and `yaml`.
- **Flat directory layout and CLI entry point:**
  - Move `.github/tools/evals/src/*` directly into `.github/tools/src/evals/*` so the canonical CLI entry point is
    `.github/tools/src/evals/cli/main.ts`.
  - Move `.github/tools/evals/fixtures/` to `.github/tools/src/evals/fixtures/`.
  - Move retained evals scripts (`check-tracked-javascript.ts`, `check-tracked-javascript.test.ts`,
    `profile-reporter.ts`) to `.github/tools/src/evals/scripts/`.
  - Keep focused technical docs at `.github/tools/src/evals/README.md`, `.github/tools/src/evals/CONTEXT.md`, and
    `.github/tools/src/evals/docs/{README.md,ENGINE.md,CONTRACT.md,ARCHITECTURE.md}`.
- **Trusted auditor boundary preserved:** `.github/tools/src/conformance/domains/skills/eval-check.ts` continues
  computing `trustedRoot()` strictly from its own module URL and updates `ENGINE_DIR` to `[".github", "tools", "src",
  "evals"]` and `MAIN_ENTRY` to `["cli", "main.ts"]`. `.github/tools/src/evals/cycle/bundled-fixtures.ts` updates its
  `bundledFixtureRoot` climb to `new URL("../fixtures/", import.meta.url)` while keeping logical bank identifiers
  (`evals/fixtures/<skill>/<source>`) unchanged. `.github/tools/src/evals/progress/readme.test.ts` and
  `.github/tools/src/evals/workspace/hooks-qualification.test.ts` update their `ENGINE.md` climb to
  `new URL("../docs/ENGINE.md", import.meta.url)`.
- **Formatting and conformance allowlists:** Update the five `.prettierignore` fixture/vector rules (replacing
  `.github/tools/evals/src/...` and `.github/tools/evals/fixtures/` with `.github/tools/src/evals/...` and
  `.github/tools/src/evals/fixtures/`) and all twelve `.github/tools/src/conformance/shell-allowlist.json` entries
  (replacing `.github/tools/evals/src/...` with `.github/tools/src/evals/...`).

### Unified static checks, separate test suites, and CI workflows

- **Typecheck, formatting, and boundaries:** Because `.github/tools/tsconfig.json` includes `src/**/*.ts`, moving the
  engine under `.github/tools/src/evals/` brings all eval engine sources and tests under `npm run test:typecheck`, root
  `npm run format:check`, and `npm run test:boundaries` automatically.
- **Fast `test:tools` vs dedicated `test:evals`:** Scope `.github/tools/package.json`'s `test` and `test:coverage`
  scripts to all non-evals tests under `src/` (excluding `src/evals/**`, without passing an unmatched top-level
  `src/*.test.ts` glob unless top-level test files exist) so `npm run test:tools` and `npm run plugin:validate` remain
  fast and do not run the ~8,000-test eval suite. Add `"test:evals"` to `.github/tools/package.json` and root
  `package.json` to run `src/evals/scripts/check-tracked-javascript.ts` (scoped to `.github/tools/src/evals/`),
  `src/evals/scripts/**/*.test.ts`, and `src/evals/**/*.test.ts` via `.github/tools/src/scripts/node-test.ts`.
- **Workflow streamlining:** Keep `.github/workflows/evals-ci.yml` (Ubuntu, path-filtered on `pull_request` and `push`
  to `.github/tools/src/evals/**` and `.github/workflows/evals-ci.yml`) and `.github/workflows/evals-native.yml`
  (manual `workflow_dispatch` only on Windows 3-shard + macOS `xcode-27`, updating its header comment to reference
  `.github/tools/src/evals/`) as separate workflows. Remove the redundant second `npm ci --ignore-scripts` step from
  both workflows and point `evals-native.yml`'s npm cache path to root `package-lock.json`. Run `evals-ci.yml` from
  the repository root (`npm ci --ignore-scripts`, `npm run test:typecheck`, `npm run format:check`,
  `npm run test:boundaries`, `npm run test:evals`). In `evals-native.yml`, run `npm ci --ignore-scripts` and
  `npm run test:typecheck` from the repository root, and execute tests with `working-directory: .github/tools` where
  the `workflow_dispatch` `tests` input accepts space-separated globs relative to `.github/tools` (e.g.,
  `src/evals/process/**/*.test.ts`; empty runs `npm run test:evals`) passed directly to
  `node src/scripts/node-test.ts $TESTS` (workflow `working-directory` and `tests` input base directory:
  `"assumed, pending author confirmation"`).
- **Single launcher:** Consolidate `.github/tools/evals/scripts/node-test.ts`'s sharding, process-concurrency, timeout,
  reporter, and profiling capabilities into `.github/tools/src/scripts/node-test.ts` (updating its heavy/process suite
  regexes from `src/...` to `src/evals/...`) so the repository maintains one TypeScript test launcher instead of two.
  Preserve all `AGENTICS_TEST_*` variables (`AGENTICS_TEST_CONCURRENCY`, `AGENTICS_TEST_PROCESS_CONCURRENCY`,
  `AGENTICS_TEST_SHARD`, `AGENTICS_TEST_TIMEOUT`, `AGENTICS_TEST_REPORTER`, `AGENTICS_TEST_PROFILE`) alongside
  `AGX_TEST_CONCURRENCY`, with `AGX_TEST_CONCURRENCY` taking precedence over `AGENTICS_TEST_CONCURRENCY` when both are
  set (`"assumed, pending author confirmation"`).

### Node `>=26.12.1` alignment

- Raise `engines.node` to `">=26.12.1"` in root `package.json`, `.github/tools/package.json`, and
  `.github/release/package.json`.
- Add a concise update note to `docs/adr/0026-the-install-path-is-typescript-on-node.md` recording the move from
  `^22.23.5 || ^24.22.3 || >=26.12.1` to `>=26.12.1` while preserving the original historical ADR prose.
- Update `CONTRIBUTING.md`, `.github/tools/README.md`, `.github/evals/README.md`, and test fixtures that assert the old
  `^22.23.5 || ^24.22.3 || >=26.12.1` string (`boundaries/cli.test.ts`, `entrypoint/conformance-action.test.ts`,
  `plugin/floor.test.ts`, etc.). `.github/tools/src/scripts/node-range.ts` and `.github/scripts/cloud-setup.sh` already
  evaluate `>=X.Y.Z` ranges natively.

### Dead and legacy code removal (Tier 1 and Tier 2)

- **Tier 1 (zero CLI behavior change):**
  - Remove nested `.github/tools/evals/` package/lockfile/tsconfig/Prettier files and duplicate `scripts/node-test.ts` /
    `node-test.test.ts` (merging launcher test coverage into `.github/tools/src/scripts/node-test.test.ts`).
  - Simplify `.github/tools/src/evals/testing/agentics.ts` (whose `enclosingRoot` climb of five levels remains exact at
    `.github/tools/src/evals/testing/agentics.ts`) by removing the `needsAgenticsCheckout` skip helper and retaining
    explicit `AGENTICS_CHECKOUT` override support.
  - Remove stale pre-move `if (value.startsWith("tools/"))` and `if (value.startsWith("evals/"))` fallback lines from
    `.github/tools/src/scripts/ci-areas.ts` and update its unit tests accordingly.
  - Remove stale documentation claims referencing the deleted `src/testing/agentics-fixture/` directory and separate
    standalone package installation.
- **Tier 2 (behavioral and contract removals):**
  - **Remove `self-graded-v1` grading-method support:** Update `record/evalrecord.ts`, `metadata/stamp.ts`,
    `baseline/card.ts`, `results/comparison.ts`, and their tests so `"separate-provider-v1"` is the sole valid
    `GradingMethod`:
    - **Eval records & `evals stamps` (`record/evalrecord.ts`, `metadata/stamps.ts`, `cli/verbs/stamps.ts`):** Keep one
      strict `record/evalrecord.ts` parser for both current records and `evals stamps --base`/`--head` revisions (no
      lenient `--base` fallback). `passing` and `needs-revision` entries in `.github/evals/skills.yaml` must specify
      `grading-method: separate-provider-v1` (both omitted `grading-method` and any other value, including
      `self-graded-v1`, fail validation with a clear error; pointing `evals stamps` at a historical pre-migration commit
      carrying `self-graded-v1` or omitted `grading-method` fails with that parser validation error). `not-run` entries
      must still omit `grading-method`. `entryGradingMethod(entry)` returns `null` for `not-run` and
      `"separate-provider-v1"` for validated evaluated entries. Because every validated evaluated entry carries
      `separate-provider-v1`, remove the `Incomparable grading methods` tracking and output table from
      `metadata/stamps.ts`, `cli/verbs/stamps.ts`, `CONTRACT.md`, and `ENGINE.md`.
    - **Scorecards (`baseline/card.ts`, `results/comparison.ts`):** Observation scorecards (`card.observation !== null`)
      and scoreless scorecards (`Object.keys(card.scores).length === 0`) remain exempt and continue returning `null`
      from `scorecardGradingMethod(card)`. Every model-scored, non-observation scorecard must carry
      `grading.method === "separate-provider-v1"`; if `grading` is omitted or carries any other method, both
      `baseline/card.ts` and `scorecardGradingMethod(card)` reject it by throwing a validation error (never defaulting
      to `self-graded-v1` and never returning `null` for `requireSameGradingMethod` to ignore). Retain the
      `GradingMethodMismatch` error class and existing cross-method guard plumbing in `results/comparison.ts` and its
      callers so future grading-method versions remain supported without churn.
    - Update `CONTRACT.md`, `ENGINE.md`, `CONTEXT.md`, and `.github/evals/README.md` to document these exact rules.
  - **Delete `scripts/compare-grades.ts` and `scripts/compare-grades.test.ts`:** Remove the unused standalone offline
    helper and its `ENGINE.md` reference.
  - **Retained (verified active):** Keep `packet/legacy.ts` (`buildLegacy` for single-configuration `evals packet`
    without `--configuration`, and `buildLegacyBatch` for unpaired `with_skill`-only `evals cycle` when `--baseline` is
    omitted; paired `evals cycle --baseline none` runs `buildConfigurationBatch`), `process/windows-launcher.ps1`,
    `process/windows-cleanup.ps1`, and `scripts/check-tracked-javascript.ts` (moved to
    `.github/tools/src/evals/scripts/check-tracked-javascript.ts` and wired into `test:evals`). V1 digest code is
    already absent from `digest/` and `rules/`.

### Documentation and governance consolidation

- **Root canonical docs updated as single source of truth:**
  - Merge `.github/tools/evals/THIRD_PARTY_NOTICES.md` (Go 1.27.3 standard-library adaptations in `encoding/`,
    `platform/`, `storage/`) into root `THIRD_PARTY_NOTICES.md` under `## The Go Authors — BSD-Style License` (citing
    `.github/tools/src/evals/{encoding,platform,storage}/`) and delete the nested notices file.
  - Fold non-redundant engine principles from `.github/tools/evals/docs/CHARTER.md` (trusted-auditor execution boundary,
    no paid provider runs in CI, native platform verification via `evals-native.yml`) into `.github/tools/README.md` and
    `docs/ARCHITECTURE.md`, and delete `.github/tools/evals/docs/CHARTER.md`.
  - Update `docs/ARCHITECTURE.md` (repository layout tree showing `.github/tools/src/evals/`, `evals-ci.yml`, and
    `evals-native.yml`; Area boundaries text noting both `tools` and `evals` live under `.github/`; single-workspace
    dependency description).
  - Update `docs/README.md`, `AGENTS.md`, `CONTRIBUTING.md`, `.github/tools/README.md`, `.github/evals/README.md`,
    `.github/evals/skills/README.md`, `.github/evals/workspace/README.md`, and `skills/README.md` to reference the
    unified workspace, single `npm ci --ignore-scripts`, `npm run test:evals`, and
    `node .github/tools/src/evals/cli/main.ts` with zero separate-repo wording.
- **Engine-local docs refreshed for single-repo home:** Keep `.github/tools/src/evals/README.md`,
  `.github/tools/src/evals/CONTEXT.md`, and `.github/tools/src/evals/docs/{README.md,ENGINE.md,CONTRACT.md,ARCHITECTURE.md}`
  with all separate-repo wording (`"this repository"`, `"consuming repository"`, standalone `npm ci`, stale
  `src/testing/agentics-fixture/` reference) scrubbed and paths updated to `.github/tools/src/evals/`.

## Success Criteria

1. **Single workspace and lockfile:** `.github/tools/evals/` no longer exists; no `package.json`, `package-lock.json`,
   `tsconfig.json`, or `node_modules/` exists under `.github/tools/src/evals/`; root `npm ci --ignore-scripts` alone
   installs `koffi` and `yaml` so both `npm run plugin:validate` and `npm run test:evals` pass on a clean checkout.
2. **Root static checks cover evals:** `npm run test:typecheck`, `npm run format:check`, and `npm run test:boundaries`
   exit 0 and include `.github/tools/src/evals/**/*.ts` (verifiable via `tsc --explainFiles` in `test:boundaries`).
3. **Fast validation preserved:** `npm run test:tools` and `npm run plugin:validate` exit 0 without executing
   `.github/tools/src/evals/**/*.test.ts`, while conformance's `eval-check` family executes `evals check --json` from
   the trusted checkout's `.github/tools/src/evals/cli/main.ts`.
4. **Full evals suite passes without env gating:** `npm run test:evals` exits 0 locally without setting
   `AGENTICS_CHECKOUT` and without skipping full-checkout tests; `.github/workflows/evals-ci.yml` and
   `.github/workflows/evals-native.yml` run with a single root `npm ci --ignore-scripts` and zero references to
   `.github/tools/evals/`.
5. **Node `>=26.12.1` enforced consistently:** Root `package.json`, `.github/tools/package.json`, and
   `.github/release/package.json` declare `"node": ">=26.12.1"`, `plugin/floor.ts` rejects Node `<26.12.1` and accepts
   `>=26.12.1`, `CONTRIBUTING.md` matches, and `docs/adr/0026-the-install-path-is-typescript-on-node.md` carries an
   update note.
6. **Single-repo documentation hygiene:** Repository grep finds zero remaining references to `.github/tools/evals/`,
   `src/testing/agentics-fixture/`, standalone nested evals `npm ci` instructions, or `compare-grades.ts` outside
   archived `docs/specs/` history; root `THIRD_PARTY_NOTICES.md` carries the Go 1.27.3 evals adaptation notice;
   standalone `CHARTER.md` is removed and its non-redundant rules live in `.github/tools/README.md` /
   `docs/ARCHITECTURE.md`.
7. **Tier 1 and Tier 2 removals verified:** Nested configs, duplicate `node-test.ts`, stale `evals/` and `tools/`
   prefixes in `ci-areas.ts`, `needsAgenticsCheckout` skip scaffolding, `scripts/compare-grades.ts`, and
   `self-graded-v1` grading-method support are removed; `record/evalrecord.ts` rejects evaluated (`passing` /
   `needs-revision`) entries with omitted or non-`separate-provider-v1` `grading-method` across both current records and
   `evals stamps` revisions while keeping `not-run` omission rules; `Incomparable grading methods` is removed from
   `metadata/stamps.ts`, `cli/verbs/stamps.ts`, `CONTRACT.md`, and `ENGINE.md`; `baseline/card.ts` and
   `results/comparison.ts` reject model-scored non-observation scorecards with missing or non-`separate-provider-v1`
   `grading` while preserving the `null` exemption for observation and scoreless scorecards; `CONTRACT.md` and
   `ENGINE.md` match; and `src/evals/scripts/check-tracked-javascript.ts` runs inside `test:evals`.
8. **Active behavior preserved:** Unpaired `evals cycle` (omitting `--baseline`, exercising `buildLegacyBatch`),
   single-configuration `evals packet` (without `--configuration`, exercising `buildLegacy`), paired
   `evals cycle --baseline none`, `evals check --json`, and Windows Job helper scripts continue passing their existing
   test suites with zero regressions.

## Verification

**End-to-end outcome proof:** From a clean checkout (no nested `.github/tools/evals/` directory and no
`AGENTICS_CHECKOUT` env var set), run:

```bash
npm ci --ignore-scripts && npm run format:check && npm run plugin:validate && npm run test:evals
```

Expected observable result: all four commands exit 0 — `plugin:validate` passes hooks, conformance (including
`eval-check` via the trusted checkout's `.github/tools/src/evals/cli/main.ts`), typecheck (covering `src/evals/**`),
tools tests (without running the ~8,000 eval tests), and area boundaries, and `test:evals` passes
`check-tracked-javascript.ts` plus the full eval engine suite including full-checkout tests. Any touch to platform code
(`process/`, `storage/`, `platform/`) is additionally verified via `evals-native.yml` on Windows and macOS before
merge.

**Test seams:**

- **Conformance `eval-check` seam** (`.github/tools/src/conformance/domains/skills/eval-check.test.ts`): verifies
  `evalsCheckCommand` resolves `.github/tools/src/evals/cli/main.ts` under the trusted checkout, refuses a missing
  script, and parses live `evals check --json` output without trusting `--repo`.
- **Area boundaries seam** (`.github/tools/src/boundaries/cli.test.ts` and `npm run test:boundaries`): verifies
  `tsc --explainFiles` includes `.github/tools/src/evals/**` inside the `tools` area with zero cross-area imports and
  valid `CODEOWNERS` coverage.
- **Node floor seam** (`.github/tools/src/plugin/floor.test.ts` and `.github/tools/src/scripts/node-range.test.ts`):
  verifies `engines.node >=26.12.1` acceptance/rejection behavior and single-line error output.
- **CI scope, launcher, & shell allowlist seams** (`.github/tools/src/scripts/ci-areas.test.ts`,
  `.github/tools/src/scripts/ci-workflow.test.ts`, `.github/tools/src/scripts/node-test.test.ts`, and conformance `repo`
  domain `shell-allowlist` check): verify path-based area selection after dropping stale `evals/`/`tools/` prefixes,
  unified launcher env-var precedence and sharding, and zero stale `shell-allowlist.json` entries.
- **Eval engine CLI & unit seams** (`npm run test:evals`, including `progress/readme.test.ts`,
  `workspace/hooks-qualification.test.ts`, `cycle/bundled-fixtures.test.ts`, `scripts/check-tracked-javascript.test.ts`,
  and `record`/`baseline`/`metadata`/`results` suites): verify doc-pinned examples against `ENGINE.md`, bundled fixture
  staging from `.github/tools/src/evals/fixtures/`, and rejection of `self-graded-v1`.

What makes a good test here: assert external CLI output, exit codes, conformance rule results, and real filesystem/git
behavior rather than internal helper implementation details.

## Scope Decisions

- **Written by:** `spec` v3.19.0
- **Spec review:** 2026-12-16, 0 findings, 0 resolved, 0 presented, run 1
- **Single `.github/tools` workspace (`intent.md` Q1):** Move the eval engine into `.github/tools/src/evals/`, declare
  `koffi@3.4.1` in `.github/tools/package.json`, and remove all nested npm/tsconfig/Prettier files.
- **Bundled fixtures stay beside the engine (`intent.md` Q2):** Keep staged fixtures at
  `.github/tools/src/evals/fixtures/` and preserve logical `evals/fixtures/<skill>/<source>` bank identifiers so
  trusted-auditor isolation and existing scenario banks remain intact.
- **Docs and governance consolidation (`intent.md` Q3 & spec Q2):** Merge `THIRD_PARTY_NOTICES.md` into root, fold
  non-redundant `CHARTER.md` rules into `.github/tools/README.md` and `docs/ARCHITECTURE.md` and delete `CHARTER.md`,
  update root canonical docs, and keep focused engine technical references under `.github/tools/src/evals/` with zero
  separate-repo framing.
- **Flat CLI and module layout (spec Q2):** Use `.github/tools/src/evals/cli/main.ts` (matching sibling tools under
  `.github/tools/src/`), rejecting the nested `.github/tools/src/evals/src/cli/main.ts` layout to avoid redundant
  nesting.
- **CI and test split (`intent.md` Q4):** Keep `evals-ci.yml` (path-filtered) and `evals-native.yml` (manual dispatch)
  separate with a single root `npm ci --ignore-scripts`, keep `test:evals` separate from `test:tools`/`plugin:validate`,
  and unify `typecheck`, `format:check`, and `test:boundaries`.
- **Dead and legacy code removals (`intent.md` Q5–Q6, spec Q1 & Q4):** Remove Tier 1 scaffolding plus Tier 2
  `self-graded-v1` grading-method support everywhere (including `evals stamps` and removing `Incomparable grading
  methods` from `CONTRACT.md`/`ENGINE.md`, with no lenient `--base` parser) and `scripts/compare-grades.ts`; retain
  verified-active `packet/legacy.ts`, Windows Job `.ps1` helpers, `GradingMethodMismatch` plumbing, and
  `scripts/check-tracked-javascript.ts` (wired into `test:evals`).
- **Unified Node `>=26.12.1` constraint (`intent.md` Q7 & spec Q3):** Raise `engines.node` to `>=26.12.1` across root
  `package.json`, `.github/tools/package.json`, and `.github/release/package.json`, and add a concise update note to
  `docs/adr/0026-the-install-path-is-typescript-on-node.md`.
- **Step 4b genuine-fork test:** Failed — whole-shape architecture was settled by `intent.md` Q1–Q7; remaining choices
  were scoped solution questions resolved via the solution challenge below.
- **Principles applied:** `subtract-before-you-add` (delete nested package scaffolding, duplicate notices/charter,
  `compare-grades.ts`, and `self-graded-v1` branches instead of leaving stubs), `outcome-oriented-execution` (drop
  transitional `evals/`/`tools/` fallbacks and `needsAgenticsCheckout` skip shims rather than keeping dual paths),
  `migrate-callers-then-delete-legacy-apis` (migrate all callers and delete `.github/tools/evals/` in one wave), and
  `boundary-discipline` (preserve trusted-auditor resolution at the conformance and bundled-fixture boundary).
- **Challenge record:**
  1. Target `spec.md`, examining solution gaps in **Functional Scope & Behavior** and **Interaction & UX Flow**.
  2. 2026-12-15, 2 rounds asked and answered, Q1 to Q4.
  3. Resolutions: Q1 remove `self-graded-v1` (updating `CONTRACT.md`/`ENGINE.md`) and `scripts/compare-grades.ts`,
     keeping `packet/legacy.ts` and `check-tracked-javascript.ts` (user accepted recommendation); Q2 flat
     `.github/tools/src/evals/cli/main.ts` with `fixtures/` and `docs/` under `.github/tools/src/evals/`, merging
     `THIRD_PARTY_NOTICES.md` into root and folding `CHARTER.md` into `.github/tools/README.md` and
     `docs/ARCHITECTURE.md` (user accepted recommendation); Q3 also raise `.github/release/package.json` to `>=26.12.1`
     and add an update note to `docs/adr/0026-the-install-path-is-typescript-on-node.md` (user accepted recommendation);
     Q4 drop `self-graded-v1` completely including in `evals stamps` and remove `Incomparable grading methods` from
     `CONTRACT.md`/`ENGINE.md` with no lenient `--base` parser (user accepted Option A recommendation).
  4. Remaining questions: none (zero open solution blockers; two minor operational assumptions — `evals-native.yml`
     `working-directory`/globs relative to `.github/tools` and `AGX_TEST_CONCURRENCY` > `AGENTICS_TEST_CONCURRENCY`
     precedence — are labeled `"assumed, pending author confirmation"` in `## Solution` and surfaced at approval).
  5. Concerns weighed and set aside: `src/compare/` harness removal — `judged-not-worth-acting` (verified actively
     imported by 9 test/harness modules across `cli/verbs/testing`, `cycle/testing`, `packet/testing`, `provider`,
     `run`, and `runs`).

## Policy Conflicts

n/a: no policy skills declared

## Out of Scope

- Moving eval data out of `.github/evals/` or rewriting active scenario banks and holdouts (`intent.md` card).
- Modifying shipped plugin skills, manifests, or Go hooks (`intent.md` card).
- Adding automated paid-provider runs in CI (`intent.md` Constraints).
- Removing active single-configuration packet/run support (`packet/legacy.ts` — `buildLegacy` for `evals packet` without
  `--configuration` and `buildLegacyBatch` for unpaired `evals cycle` without `--baseline`) or active Windows Job `.ps1`
  helpers (`windows-launcher.ps1`, `windows-cleanup.ps1`), which codebase inspection verified are in active use.

## Further Notes

- **Empirical codebase lookups (2026-12-15):**
  - `.github/tools/tsconfig.json` and `.github/tools/evals/tsconfig.json` have identical `compilerOptions`.
  - `.github/evals/skills.yaml` contains 0 `self-graded-v1` entries (only `separate-provider-v1` and `not-run`).
  - `git grep` over `.github/tools/evals/src/digest/` and `src/rules/` (non-test files) found 0 V1 digest references.
  - `buildLegacy` is called by `src/cli/verbs/packet.ts:89` (single-configuration `evals packet`), and `buildLegacyBatch`
    is called by `src/cycle/packets.ts:223` (unpaired `with_skill`-only `evals cycle` when `--baseline` is omitted;
    paired `--baseline none` calls `buildConfigurationBatch` at line 270); `windows-launcher.ps1` and
    `windows-cleanup.ps1` are loaded by `src/process/windows.ts:25,28`; `src/compare/` is imported by 9 non-test harness
    files.
  - `.github/tools/src/conformance/shell-allowlist.json` contains 12 entries under `.github/tools/evals/` (lines 51–95).
  - `.github/tools/evals/src/testing/agentics.ts` already defaults `agenticsCheckout` to `enclosingRoot` (5 parent
    levels up) when `AGENTICS_CHECKOUT` is unset; only `needsAgenticsCheckout` skip scaffolding remains.
  - `.github/tools/evals/scripts/node-test.ts` extends `.github/tools/src/scripts/node-test.ts` by +373/-15 lines
    (sharding, process-concurrency capping, timeouts, reporters, profiling).
  - `.github/tools/src/scripts/node-range.ts` and `.github/scripts/cloud-setup.sh` already support `>=26.12.1`.
  - Policy skill discovery checked 6 session-roster skills and confirmed `.github/skills`, `.claude/skills`, and
    `.agents/skills` do not exist (0 matches, 0 ambiguous).
- **Threat-model offer (pending, non-blocking):** Moving the eval engine and bundled fixtures touches the trusted
  auditor checkout boundary (`eval-check.ts` and `bundled-fixtures.ts`). Offering `/agentics:threat-model --composed`
  alongside elevated approval; no proposed threat-model mitigations are added to `## Solution`, `## Success Criteria`,
  or `## Verification` unless accepted.
