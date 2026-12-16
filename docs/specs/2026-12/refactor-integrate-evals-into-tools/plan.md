---
derived-from: [spec.md]
---

# Plan: Integrate the eval engine as a first-class part of Agentics

> **For execution:** Use the `execute` skill. It implements tasks one at a time and parallelizes verified-independent
> groups.

**Goal:** Consolidate the eval engine flat into `.github/tools/src/evals/` under the single `.github/tools` workspace,
unify tooling, CI workflows, documentation, and Node `>=26.12.1`, and prune verified Tier 1 and Tier 2 dead and legacy
code so every workspace, validation, contract, Node-floor, and single-repo hygiene check passes from a clean checkout.

**Why now:** Pull requests #126, #127, #129, and #130 imported the eval engine and moved eval data to `.github/evals/`,
but the engine remains an isolated nested npm package excluded from root typecheck and area-boundary enforcement, with
duplicate lockfiles, separate-repo docs, and retired `self-graded-v1` compatibility paths.

**Biggest risk:** Flattening into `.github/tools/src/evals/` and removing `self-graded-v1` could break `skills-tree`
conformance exclusion, relative URL/cwd test climbs, `ci-test-shard.ts` filtering, or observation/scoreless scorecard
exemptions; `npm run plugin:validate`, `npm run test:evals`, and manual `evals-native.yml` runs on Windows and macOS
catch any regression.

**Size:** 7 tasks (7 outcome, 0 support) in 5 parallel groups, with the skeleton path `task-1` to `task-2`.

**Outcome proof:** From a clean checkout with `.github/tools/evals/` absent and `AGENTICS_CHECKOUT` unset, run
`npm ci --ignore-scripts && npm run format:check && npm run plugin:validate && npm run test:evals && node .github/tools/src/evals/cli/main.ts check --json && node -e "for (const p of ['package.json','.github/tools/package.json','.github/release/package.json']) if (JSON.parse(require('fs').readFileSync(p,'utf8')).engines.node !== '>=26.12.1') process.exit(1)" && ! git grep -n "\.github/tools/evals\|agentics-fixture\|compare-grades\.ts\|Incomparable grading methods\|needsAgenticsCheckout" -- . ':!docs/specs/*'`;
all checks exit 0 (`plugin:validate` runs `eval-check` from `.github/tools/src/evals/cli/main.ts`, skips
`.github/tools/src/evals` in `skills-tree` walk, runs `ci-areas.test.ts` and `plugin/floor.test.ts`, and excludes
`src/evals/**/*.test.ts` from `test:tools`; `test:evals` passes `check-tracked-javascript.ts`, `self-graded-v1`/missing-
`grading` rejection tests, and the full eval engine suite; and stale references grep empty).

**Skeleton path:** `task-1` -> `task-2`

**Dispatch surface:** Antigravity (`invoke_subagent`)

**Scope:**

- **In scope:** Moving `.github/tools/evals/` flat into `.github/tools/src/evals/`, unifying `.github/tools` workspace
  dependencies (`koffi@3.4.1`), `node-test.ts`, and `ci-test-shard.ts` filtering, streamlining `evals-ci.yml` and
  `evals-native.yml`, raising `engines.node` to `>=26.12.1`, removing Tier 1 scaffolding plus Tier 2 `self-graded-v1`
  (including `evals stamps` and `Incomparable grading methods`) and `scripts/compare-grades.ts`, and consolidating
  notices and documentation.
- **Out of scope:** Moving `.github/evals/` data or rewriting scenario/holdout banks, modifying shipped skills/hooks,
  adding paid provider CI runs, or removing active `packet/legacy.ts` (`buildLegacy`/`buildLegacyBatch`), Windows Job
  `.ps1` helpers, `GradingMethodMismatch` plumbing, or `check-tracked-javascript.ts`.
- **Non-negotiables:** Preserve trusted-auditor checkout resolution (`eval-check.ts` and `bundled-fixtures.ts`), keep
  `npm run test:tools`, `validate.yml`, and `npm run plugin:validate` fast (excluding `src/evals/**/*.test.ts`), keep
  erasable TypeScript with no build step, and maintain public-repo hygiene.

## Task index

| ID     | Task                                                                                          | Role    | Tier     | Target model        | Effort    | Dependencies           | Parallel group |
| ------ | --------------------------------------------------------------------------------------------- | ------- | -------- | ------------------- | --------- | ---------------------- | -------------- |
| task-1 | Move eval engine flat into `.github/tools/src/evals/` and unify npm workspace                 | outcome | Standard | `gemini-4-neon`     | `unbound` | none                   | A              |
| task-2 | Unify test launcher, split `test:tools`/`test:evals`, and streamline evals CI workflows       | outcome | Standard | `gemini-4-neon`     | `unbound` | task-1                 | B              |
| task-3 | Remove `needsAgenticsCheckout` skip helper and stale `ci-areas.ts` path prefixes              | outcome | Standard | `gemini-4-neon`     | `unbound` | task-2                 | C              |
| task-4 | Raise `engines.node` to `>=26.12.1` across packages, ADR 0026, and Node-range tests           | outcome | Standard | `gemini-4-neon`     | `unbound` | task-2                 | C              |
| task-5 | Remove `self-graded-v1` from eval records, `evals stamp`, and `evals stamps`                  | outcome | Deep     | `gemini-4-carbon`   | `unbound` | task-2                 | C              |
| task-6 | Remove `self-graded-v1` from `GradingMethod`, `baseline/card.ts`, and `results/comparison.ts` | outcome | Deep     | `gemini-4-carbon`   | `unbound` | task-5                 | D              |
| task-7 | Consolidate third-party notices, root docs, and `.github/tools/src/evals/` technical docs     | outcome | Light    | `gemini-4-hydrogen` | `unbound` | task-3, task-4, task-6 | E              |

---

## Provenance

- **Challenged:** yes 2026-12-16
- **Result:** pass
- **Coverage:** 8 items, 0 uncovered, 0 partial, 0 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.0
- **Validated:** 2026-12-16, rows 1-10 all run
- **Plan review:** REVISE — 4 critical, 4 important, 3 minor, 2 informational, rev 1, run 1
- **Review scope:** Full single-increment integration plan (`task-1` to `task-7`), dependencies, parallel groups, and
  verification seams against approved `spec.md` (`text=30ddd9e1bd695302a39127439249433a3e5f401da881bc2bf3c31eb3db3b01d3`)
  and `intent.md` (`text=48c589ad721605a5079c45f209bab87dd8e1dd00628dcd8d24e4c6bc5da11637`).
- **Review correction:** Critical (`task-1`) — `checkout-walk.ts:171-175`, `skills/files.ts:136`, and `skills/files.test.ts:260-264` skipped only `.github/tools/evals`; added all three files plus a red-first test case to `task-1`. Checked `task-1` Files/Steps/ACs against `checkout-walk.ts:173`; verified present.
- **Review correction:** Critical (`task-1`, `task-2`) — 10 relocated evals files/tests had pre-move path climbs or `process.cwd()` `"fixtures/quality/..."` lookups (`process/koffi-pin.test.ts`, `provider/windows-native-empty.test.ts`, `provider/schema.test.ts`, 7 quality tests, `quality/testing/offline-probe.ts`); added all 11 files and exact updated climbs/module-relative URLs to `task-1`. Checked all 11 files in `task-1` Files/Steps/Tests; verified present.
- **Review correction:** Critical (`task-2`) — splitting `.github/tools/package.json` broke `coverage/scripts.test.ts` and `scripts/node-test.test.ts:78-89`, while `ci-test-shard.ts` kept globbing `src/**/*.test.ts` unfiltered; added `coverage/scripts.test.ts`, `ci-test-shard.ts`, and `ci-test-shard.test.ts` to `task-2` (filtering `src/evals/` out of `windows-tools`/`coverage-tools`) and added `node-test.test.ts:78-89` to Step 1. Checked `task-2` Files/Steps/ACs; verified present.
- **Review correction:** Critical (`task-6`) — `results/testing.ts` `testScorecard()` defaulted to `grading: undefined`, breaking 7+ unlisted callers; updated `task-6` to add `results/testing.ts` (defaulting `testScorecard()` to valid `separate-provider-v1` `grading` derived from `provider`/`requestedModel`, with explicit `grading: undefined` in negative tests) and include the 7 caller suites in `task-6` verification. Checked `task-6` Files/Steps/Tests; verified present.
- **Review correction:** Important (`task-6`) — narrowing `GradingMethod` broke `new GradingMethodMismatch("self-graded-v1", "separate-provider-v1")` compilation and leaving `results/scorecard-parse.ts:659-663` lenient bypassed error handlers; updated `task-6` to reject missing `grading` on scored non-observation cards in `results/scorecard-parse.ts` as well as `scorecardGradingMethod`, and widen `GradingMethodMismatch` constructor parameters to `string` so contract tests compile under narrowed `GradingMethod`. Checked `task-6` Files/Steps/ACs; verified present.
- **Review correction:** Important (`task-1`, `task-7`) — `.gitattributes:35-38`, `skills/index.test.ts:1316`, and `conformance/markdown-fence.ts:3-5` were omitted; added all three to `task-1` (updating 4 `.gitattributes` rules, `skills/index.test.ts`, and `markdown-fence.ts`). Checked `task-1` Files/ACs; verified present.
- **Review correction:** Important (`task-1`) — hardcoding `cwd` in `check-tracked-javascript.ts` broke `check-tracked-javascript.test.ts` and widening to `file.includes("/fixtures/")` weakened the guard; updated `task-1` so `check-tracked-javascript.ts` accepts an optional target directory argument (honoring `process.cwd()` when omitted, while `test:evals` passes `src/evals`) and restricts the exemption strictly to non-`scripts/` engine module fixtures plus `fixtures/<skill>/<case>/files/...`. Checked `task-1` Steps/ACs; verified present.
- **Review correction:** Important (`Goal / Outcome proof`, `Proportionality`) — strengthened `Outcome proof` to check `package.json` `engines.node === ">=26.12.1"` across all three manifests, `evals check --json`, `self-graded-v1`/missing-`grading` rejection tests in `test:evals`, and zero stale grep matches (including `needsAgenticsCheckout`), keeping all 7 tasks `outcome` under the removal test; also resolved all 3 Minor findings (distinct Group C `**Review group:**` names `wave-3-cleanup`/`wave-3-node`/`wave-3-records`, deterministic parent-commit lookup + `scriptsOnly` update in `task-2`, concrete red assertions in `task-1` Step 1 and `cloud-setup.test.ts:322,499` in `task-4` Step 1). Checked Checklist rows 1–10, Proportionality (signals 1–5 all quiet), Coverage (8/8), and `conformance skills` (`PASS`).
- **Proportionality:** pass — skeleton `task-1`→`task-2`, nothing ahead of it; 7 outcome / 0 support tasks; signals fired: none

</details>

---

## Plan challenge

**Challenge record:**

1. Target `plan.md`, examining delivery boundaries (independent-delivery slicing test), task sizing, dependency and
   parallel-group safety, relative-path/CWD hazards, `self-graded-v1` compilation sequencing, Outcome proof, and
   proportionality.
2. 2026-12-16, internal plan audit (0 open user questions; all solution and direction choices settled in approved
   `intent.md` Q1–Q7 and `spec.md` Q1–Q4).
3. Resolutions (grounded in codebase lookups, approved `spec.md`, and independent plan review):
   - **Independent-delivery slicing test:** Single cohesive increment on branch `refactor/integrate-evals-into-tools`
     converging on one Outcome proof (`## Tasks`, no artificial `## S<n>` sections).
   - **`skills-tree` exclusion & `.gitattributes`:** `task-1` updates `checkout-walk.ts`, `skills/files.ts`,
     `skills/files.test.ts`, `.gitattributes`, `skills/index.test.ts`, and `markdown-fence.ts` alongside the move.
   - **Relocated test climbs & `check-tracked-javascript.ts`:** `task-1` updates all 11 relocated relative/cwd climbs
     (`koffi-pin`, `windows-native-empty`, `schema`, 7 quality tests, `offline-probe`) and parameterizes
     `check-tracked-javascript.ts` with an optional directory argument so tests running in temp repos honor `cwd` while
     `test:evals` scopes to `src/evals` without widening the fixture exemption.
   - **Test launcher, `ci-test-shard.ts`, and `coverage/scripts.test.ts`:** `task-2` updates `ci-test-shard.ts` to
     exclude `src/evals/`, updates `coverage/scripts.test.ts` and `node-test.test.ts:78-89`, updates `scriptsOnly` to
     `"src/evals/scripts/"`, and reads the retired evals launcher via deterministic parent-commit lookup.
   - **`self-graded-v1` compilation order & scorecard parse boundary:** Split into `task-5` (record/stamps) followed by
     `task-6` (scorecard parse + `results/testing.ts` default + `GradingMethod` narrowing + `GradingMethodMismatch`
     `string` params), keeping every task commit green on `tsc` and `node --test`.
   - **Group C file disjointness & focused review groups:** Verified via `git grep` that `task-3`, `task-4`, and `task-5`
     touch strictly disjoint file sets with distinct review groups (`wave-3-cleanup`, `wave-3-node`, `wave-3-records`).
4. Remaining questions: none.
5. Concerns weighed and set aside: (a) keeping a separate verification-only `task-8` — `judged-not-worth-acting` (adds
   `support` overhead without changing Outcome proof; `execute` runs final verification after `task-7`); (b) editing
   synthetic `.github/tools/src/coverage/fixtures/tools-run.lcov` — `judged-not-worth-acting` (synthetic fixture data
   pinned by coverage tests, not a live engine path).

## Approaches considered

**Architecture:** Merge `.github/tools/evals/src/*` flat into `.github/tools/src/evals/*` inside the existing
`.github/tools` npm workspace so root `tsc`, Prettier, and `test:boundaries` cover the eval engine automatically while
`.github/tools/package.json` and `ci-test-shard.ts` separate fast `test:tools`/`validate.yml` from `test:evals`.
Sequence the workspace move and unified test launcher first as the walking skeleton (`task-1` -> `task-2`), fan out
independent cleanups (`task-3`, `task-4`, `task-5`) in parallel Group C with dedicated review groups, narrow
`GradingMethod` and scorecard validation in `task-6`, and consolidate all documentation and third-party notices in
`task-7`.

**Tech Stack:** Node.js `>=26.12.1` (native erasable TypeScript execution and `node:test`), npm `>=12.2.2` workspaces,
TypeScript `7.0.2`, Prettier `3.10.2`, `yaml` `2.9.1`, `koffi` `3.4.1`, GitHub Actions.

**Existing tools checked:** none built (reuses existing `.github/tools` npm workspace,
`.github/tools/src/scripts/node-test.ts`, `.github/tools/src/scripts/ci-test-shard.ts`, `.github/tools/src/conformance/`,
`.github/tools/src/boundaries/`, and GitHub Actions workflows).

Source solution decisions (see [spec.md](spec.md#scope-decisions)) already settled the flat `.github/tools/src/evals/`
shape over a nested `.github/tools/src/evals/src/` layout and over a separate npm workspace, kept bundled fixtures
beside the engine, kept `evals-ci.yml`/`evals-native.yml` separate from `validate.yml`, selected Option A for full
`self-graded-v1` removal including `evals stamps`, and raised `engines.node` to `>=26.12.1`. Principles applied:
`subtract-before-you-add`, `outcome-oriented-execution`, `migrate-callers-then-delete-legacy-apis`, and
`boundary-discipline`.

## Dependency Graph

```mermaid
flowchart TD
  T1["task-1: Move engine flat & unify workspace"] --> T2["task-2: Unify launcher, split scripts & CI"]
  T2 --> T3["task-3: Drop skip helper & stale ci-areas"]
  T2 --> T4["task-4: Raise engines.node to >=26.12.1"]
  T2 --> T5["task-5: Drop self-graded-v1 in records/stamps"]
  T5 --> T6["task-6: Narrow GradingMethod & scorecards"]
  T3 --> T7["task-7: Consolidate notices & docs"]
  T4 --> T7
  T6 --> T7
```

## Parallel Groups

| Group | Tasks                  | Can run concurrently because...                                                                  |
| ----- | ---------------------- | ------------------------------------------------------------------------------------------------ |
| A     | task-1                 | Foundation move: relocates files, unifies workspace dependencies, and updates allowlists         |
| B     | task-2                 | Depends on `task-1`'s new paths to unify `node-test.ts`, split npm scripts, and update workflows |
| C     | task-3, task-4, task-5 | Strictly disjoint files (verified by grep), zero shared state, and independent unit test suites  |
| D     | task-6                 | Depends on `task-5` removing record/stamp `self-graded-v1` references before narrowing the type  |
| E     | task-7                 | Consolidates docs and notices after all path, Node version, and contract changes land            |

## Risk Notes

| Risk                                                                                                   | Impact | Mitigation                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------ | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git mv` of `.github/tools/evals/` breaks `skills-tree` skip, `.gitattributes`, or relative URL climbs | H      | Update `checkout-walk.ts`, `skills/files.ts`, `.gitattributes`, 12 `shell-allowlist.json` entries, 5 `.prettierignore` rules, and all 11 relocated path/cwd climbs in `task-1`; recover via fixing any climb flagged by `plugin:validate:fast` or targeted tests. |
| Unifying `node-test.ts` or splitting `test:tools` breaks `ci-test-shard.ts` or `coverage/scripts.test` | M      | Keep `AGX_TEST_CONCURRENCY` > `AGENTICS_TEST_CONCURRENCY` precedence, exclude `src/evals/` in `ci-test-shard.ts`, and update `coverage/scripts.test.ts` + `node-test.test.ts` in `task-2`; recover by reverting the launcher diff if a shard fails. |
| Raising `engines.node` breaks `cloud-setup.sh`, `plugin/floor.ts`, or lockfile checks                  | M      | Regenerate root and `.github/release` lockfiles with `--package-lock-only --ignore-scripts` and run all 7 Node-range test files in `task-4`; recover by fixing any stale fixture range string.                                               |
| Removing `self-graded-v1` rejects observation/scoreless cards or breaks `testScorecard()` callers      | H      | Preserve `observation !== null` and `Object.keys(scores).length === 0` returning `null`, reject missing `grading` in `scorecard-parse.ts` + `scorecardGradingMethod`, default `testScorecard()` to `separate-provider-v1`, and keep `GradingMethodMismatch` taking `string` in `task-6`; recover by restoring the exemption guard. |
| Moved platform files (`process/`, `storage/`, `platform/`) regress on Windows or macOS                 | H      | Verify locally on Windows and dispatch `.github/workflows/evals-native.yml` (user/CI) on Windows 3-shard and macOS `xcode-27` before merge; recover by fixing platform path climbs.                                                           |

## Divergences

- **2026-12-16, execute wave 1, task-1 files** — Stage 1 packet review expanded `task-1` to include 17 omitted relocated files with pre-move climbs/`"src/..."` paths (`compare/testdata.test.ts` pointing at repo root `../../../../../` and `.github/tools/src/evals/**/fixtures/`, `packet/testing/legacy.ts`, `packet/legacy-part1.test.ts`, `packet/legacy-part5.test.ts`, and 13 shim/process/provider worker/harness/container files: `compare/shims/{shim-suite,shim-suite-worker,shim-suite-groups}.ts`, `process/testing/{borrowed-stdin-windows,borrowed-stdin-worker,compiler-smoke-windows,process-prerequisite-windows,process-prerequisite-worker,posix-lifecycle-container}.ts`, `provider/{run-suite,run-suite-worker,stdin-suite,stdin-suite-worker}.ts`); fixed `quality/testing/offline-probe.ts` `node_modules/` climb to 6 levels (`../../../../../../node_modules/`) and `provider/schema.test.ts:44` `checkout` climb to 5 levels (`../../../../..`); specified flat `check-tracked-javascript.ts` exemption (`!file.startsWith("scripts/") && !file.startsWith("fixtures/") && file.includes("/fixtures/")` plus `fixtures/<skill>/<case>/files/...`, aligning `check-tracked-javascript.test.ts` vectors); added `eval-check.test.ts:482` `MAIN = ["cli", "main.ts"]` + `plantedFixture` + `skills/index.test.ts:1313-1317`; expanded `Test:` with `compare/testdata.test.ts` and `packet/legacy-part{1,5}.test.ts`; and noted removing any stale untracked `.github/tools/package-lock.json`. Reason: Stage 1 packet review caught omitted relocated climbs and flat-layout edge cases before implementation.
- **2026-12-16, execute wave 2, task-2 files** — Stage 1 packet review tightened `task-2` to: (1) update `evals-native.yml` to run `npm run test:evals` (replacing `npm test`) and `node src/scripts/node-test.ts $TESTS` (replacing `node scripts/node-test.ts $TESTS`), update its line 7 header comment to `.github/tools/src/evals/`, preserve `Install npm 12` in both `evals-ci.yml` and `evals-native.yml`, remove `defaults.run.working-directory` from `evals-ci.yml` while keeping `Verify without Go` as a multi-line `run: |` block (so `INLINE_BLOCKS.length` stays 23), scope `evals-native.yml`'s root `npm ci` + `test:typecheck` to `working-directory: .`, and add positive/negative contract assertions for both workflows in `ci-workflow.test.ts`; (2) migrate both `PROCESS_HEAVY_PATTERNS` and `LONG_TAIL_PATTERNS` (64 regexes) from `/^src\//` to `/^src\/evals\//` in `node-test.ts`, pass `AGX_TEST_CONCURRENCY ?? AGENTICS_TEST_CONCURRENCY` to both `concurrency()` and `processConcurrency()`, and scrub `AGX_TEST_CONCURRENCY` + `AGENTICS_TEST_*` in `node-test.test.ts` subprocess tests; (3) update `coverage/scripts.test.ts` lines 45, 57, 74–76 + add an excluded `src/evals/` fixture, filter `src/evals/**` in `ci-test-shard.ts` `partitionTests()` and `main()`, and test both in `ci-test-shard.test.ts`. Reason: Stage 1 packet review caught workflow command, long-tail sharding, and coverage/shard test gaps before implementation.
- **2026-12-16, execute wave 3, task-5 dependencies** — Added `task-3` as a dependency of `task-5` (moving `task-5` from Wave 3 / Group C into Wave 4, `task-6` into Wave 5, and `task-7` into Wave 6; Wave 3 runs `task-3` and `task-4` in parallel). Reason: Stage 1 packet review found that `task-5` must update `.github/tools/src/evals/cli/verbs/check.test.ts` (lines 398–401), which `task-3` also edits.
- **2026-12-16, execute wave 4, task-5 files** — Stage 1 packet review expanded `task-5` to include 7 omitted files broken by strict `evalrecord.ts` validation (`record/vectors/parse.json` `passing-no-digest`, `record/vectors/rewrite.json` passing and `"status": "passing"` error vectors, `metadata/proof.test.ts`, `cli/verbs/proof.test.ts`, `rules/freshness.test.ts`, `rules/run.test.ts`, and `cli/verbs/check.test.ts:398-401`); specified preserving validation order (`lastEvaluated` -> `status` -> `digest` -> `gradingMethod`) and strict narrowing of `method === undefined` in `record/evalrecord.ts`; clarified `entryGradingMethod` throws/returns `"separate-provider-v1"` only for validated evaluated entries; required removing unused imports (`compareBytes`, `entryGradingMethod`, `GradingMethod`) in `metadata/stamps.ts`; and detailed intra-file updates across `record/evalrecord.test.ts` (`prefixed` line 281), `record/rewrite.test.ts` (`stamped`/`stampedLines`, lines 212–240, 262–286, 337, 347), `metadata/stamp.test.ts` (`evalRun`, lines 187, 197, 265, 305, 596–615, 869), `metadata/stamps.test.ts`, `cli/verbs/stamps.test.ts`, and `cli/verbs/stamp.test.ts` (adding `setGrading` on `runs/fresh` at lines 216–289, adding `grading-method: separate-provider-v1` in `retainedCheckout` lines 296–300, and adapting lines 497–523 to test parse rejection `"stamped record does not parse: ..."` or valid-record drift since omitted `grading-method` fails `parseRecord`). Expanded `Test:` to include all 5 additional test suites (`proof.test.ts` x2, `freshness.test.ts`, `run.test.ts`, `check.test.ts`). Reason: Stage 1 packet review caught 7 omitted files and intra-file fixture assumptions before implementation.
- **2026-12-16, execute wave 5, task-6 files** — Stage 1 packet review revised `task-6` to: (1) resolve Step 3's `GradingMethodMismatch` split — only direct unit tests and synthetic `EvalRun`/`PreviousStatus` tests (`results/comparison.test.ts`, `cli/verbs/decide.test.ts:202-217` using `as unknown as GradingMethod`, `report/markdown/render.test.ts:653-666`, `report/html/render.test.ts:799-814`) exercise `GradingMethodMismatch`, while the 11 disk/card suites (`results/comparison.test.ts:104`, `baseline/compare.test.ts:87`, `baseline/baseline.test.ts:470-560`, `runs/aggregate.test.ts:212`, `runs/configuration-reader.test.ts:215`, `runs/evalrun.test.ts:689,908`, `cli/verbs/aggregate.test.ts:967`, `cli/verbs/decide.test.ts:1074`, `report/prepare.test.ts:154`, `report/previous.test.ts:64`, `cli/verbs/report.test.ts:218`, `cli/verbs/view.test.ts:625,838`, plus `cli/verbs/stamp.test.ts:420-429,446-486`) assert parse/`baseline/card.ts`/`scorecardGradingMethod` validation rejection; (2) add committed fixtures and hash-pinned tests (`compare/fixtures/pinned-manifest/**/*.scorecard.json`, `compare/fixtures/golden/{scorecard-minimal,scorecard-escapes,scorecard-duration-zero}.json`, `compare/fixtures/golden/{report,view}.stdout`, `compare/fixtures/SHA256SUMS`, `compare/testdata.test.ts`, `report/pinned-vectors.test.ts`, `cli/retained-reader.test.ts`), regenerating those committed fixtures with `separate-provider-v1` `grading` and updated SHA-256 sums; (3) add `baseline/fixtures/card-errors.json` (adding valid `separate-provider-v1` `grading` to valid-JSON rows with `scores_error === ""` while keeping malformed-JSON/score-error rows untouched), `compare/baseline/chain-fixture.ts` (`storedCard()` emitting `separate-provider-v1` `grading` without `effort`), `compare/results-fixtures/results-fixtures.test.ts` (`edgeCard`), and `cli/verbs/stamp.test.ts`; (4) tighten `results/testing.ts` `testScorecard()` default (`method: "separate-provider-v1"`, `subject: { provider, requested_model: requestedModel }`, `grader: { provider, requested_model: graderModel ?? requestedModel }`, own-property `"grading" in overrides` check) and preserve `baseline/card.ts` score/identity check order before `gradingInfo(card)` plus explicit `grading` validation on observation/scoreless cards in `scorecard-parse.ts`; (5) expand `Test:` and Step 4 verification to run full `npm run test:evals` alongside `npm run test:typecheck` (covering all 16+ omitted `testScorecard()` / fixture caller suites). Reason: Stage 1 packet review caught committed fixtures, baseline fixtures, `GradingMethodMismatch` parse-order conflict, and omitted caller suites before implementation.
- **2026-12-16, execute wave 5, task-6 criteria** — Stage 1 Round 2 clarified `baseline/fixtures/card-errors.json` update: insert valid `separate-provider-v1` `grading` into all 50 `scores_error === ""` rows (including `raw-invalid-byte-key` and `raw-invalid-byte-provider`, keeping only malformed-JSON and `scores_error !== ""` rows such as `quote-raw-invalid-byte` untouched) by raw-byte splice immediately before the object's closing `}` in `input_base64` (before trailing whitespace on `trailing-whitespace`) and matching `input` without `JSON.parse`/`JSON.stringify`, preserving raw `0xff` bytes, verbatim number spellings, duplicate keys, and trailing whitespace; also noted `report/pinned-vectors.test.ts` updates `manifestReport`, `manifestView`, `legacyReport`, and `legacyView` while `markdownGolden`, `golden/lane-passing.json`, and `golden/aggregate.stdout` stay unchanged. Reason: Stage 1 Round 2 caught two `scores_error === ""` invalid-UTF-8 rows and verbatim-token preservation requirements.
- **2026-12-16, execute wave 1, task-1 files** — modified `.github/tools/src/evals/cycle/bundled-fixtures.test.ts` (1-line climb update `"..", "..", "fixtures"` -> `"..", "fixtures"` in commit `ed57c9aa22547cf111ea043ad257e3937702d5d0`), which `task-1` listed under `Test:` rather than `Modify:`. Reason: flattening `.github/tools/evals/src/` shifted the test's expected parent-climb assertion to match `bundled-fixtures.ts`.
- **2026-12-16, execute wave 1, task-1 files** — Wave 1 aggregate review found that flattening 380 `.ts` and 438 `.test.ts` eval files into `.github/tools/src/evals/` pulled them under `SOURCE_ROOTS = [".github/tools/src"]` in `mutation-source.ts` (shared by `coverage/scope.ts` and Stryker `tools-rest`); expanded `task-1` with a fix commit updating `.github/tools/src/scripts/mutation-source.ts` (excluding `.github/tools/src/evals` in `isProductionSource` and `strykerSourceGlobs`), `.github/tools/src/scripts/mutation-config.ts` (excluding `.github/tools/src/evals/` in `testFiles()`), and policy tests (`mutation-config.test.ts`, `mutation-scope.test.ts`, `mutation-artifacts.test.ts`, `coverage/summary.test.ts`, `coverage/lcov.test.ts`, plus verifying `mutation-workflow.test.ts` and `ci-coverage.test.ts`). Reason: matches the approved fast `test:tools`/`test:coverage` and dedicated `evals-ci.yml` boundary without reporting 380 unloaded eval files or blowing up Stryker `tools-rest` 7.1x.
- **2026-12-16, execute wave 1, task-1 files** — commit `a52b1f34b61b9e80d543d240a14d2261e5ab33e4` also updated `.github/tools/src/scripts/mutation-stryker.ts`, `.github/tools/src/scripts/mutation-stryker.test.ts`, `.github/tools/src/scripts/mutation-config.test.ts`, `.github/tools/src/scripts/mutation-scope.test.ts`, `.github/tools/src/scripts/mutation-artifacts.test.ts`, `.github/tools/src/coverage/summary.test.ts`, and `.github/tools/src/coverage/lcov.test.ts` for the Wave 1 `SOURCE_ROOTS` exclusion fix. Reason: `areaTestFiles()` and `areaSourceFiles()` in `mutation-stryker.ts` and full-path policy tests required the same `.github/tools/src/evals` exclusion.

## Documentation impact

| Doc                                                      | Affected by | Change needed                                                                                       |
| -------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------- |
| `docs/adr/0026-the-install-path-is-typescript-on-node.md` | task-4      | Add concise update note recording move to `>=26.12.1`                                               |
| `THIRD_PARTY_NOTICES.md`                                 | task-7      | Merge Go 1.27.3 stdlib adaptation notice for `.github/tools/src/evals/{encoding,platform,storage}/` |
| `docs/ARCHITECTURE.md`                                   | task-7      | Update layout tree, `evals-ci.yml`/`evals-native.yml`, area boundaries, and folded engine rules     |
| `docs/README.md`                                         | task-7      | Link integrated eval engine docs and workflows                                                      |
| `AGENTS.md`                                              | task-7      | Update eval engine path to `.github/tools/src/evals/cli/main.ts` and `npm run test:evals`           |
| `CONTRIBUTING.md`                                        | task-7      | Update Node prerequisite (`>=26.12.1`), single `npm ci`, `npm run test:evals`, and CLI paths        |
| `.github/tools/README.md`                                | task-7      | Document `src/evals/` module, folded engine principles, and unified `node-test.ts`                  |
| `.github/evals/README.md`                                | task-7      | Update CLI path, drop standalone `npm ci --prefix`, remove `self-graded-v1` references              |
| `.github/evals/skills/README.md`                         | task-7      | Update CLI path and engine doc link to `.github/tools/src/evals/`                                   |
| `.github/evals/workspace/README.md`                      | task-7      | Update bundled fixture path to `.github/tools/src/evals/fixtures/`                                  |
| `skills/README.md`                                       | task-7      | Update eval engine link to `.github/tools/src/evals/README.md`                                      |
| `.github/tools/src/evals/README.md`                      | task-7      | Scrub separate-repo wording, stale `agentics-fixture` ref, and update commands/paths                |
| `.github/tools/src/evals/CONTEXT.md`                     | task-7      | Scrub separate-repo wording and update `Grading method` (`separate-provider-v1` only)               |
| `.github/tools/src/evals/docs/README.md`                 | task-7      | Drop removed `CHARTER.md` link and update paths                                                     |
| `.github/tools/src/evals/docs/ARCHITECTURE.md`           | task-7      | Scrub separate-repo framing and update `.github/tools/src/evals/` paths                             |
| `.github/tools/src/evals/docs/CONTRACT.md`               | task-7      | Update paths, single root `npm ci`, remove `self-graded-v1` & `Incomparable grading methods`        |
| `.github/tools/src/evals/docs/ENGINE.md`                 | task-7      | Update paths, remove `compare-grades.ts`, `self-graded-v1`, & `Incomparable grading methods`        |

---

## Tasks

### Task 1: Move eval engine flat into `.github/tools/src/evals/` and unify npm workspace

**ID:** task-1 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes —
touches workspace lockfile, trusted-auditor CLI resolution, `skills-tree` walk, and module layout **Covers:**
`spec.md Success Criteria 1`, `spec.md Success Criteria 2`, `spec.md Success Criteria 3`, `spec.md Success Criteria 7`,
`spec.md Success Criteria 8`

**Target model:** `gemini-4-neon`

**Effort:** `unbound`

**Fallbacks:** `none`

**Files:**

- Modify: `.github/tools/package.json`
- Modify: `package-lock.json`
- Modify: `.gitattributes`
- Modify: `.prettierignore`
- Modify: `.github/dependabot.yml`
- Modify: `.github/tools/src/conformance/checkout-walk.ts`
- Modify: `.github/tools/src/conformance/markdown-fence.ts`
- Modify: `.github/tools/src/conformance/shell-allowlist.json`
- Modify: `.github/tools/src/conformance/domains/skills/eval-check.ts`
- Modify: `.github/tools/src/conformance/domains/skills/eval-check.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/files.ts`
- Modify: `.github/tools/src/conformance/domains/skills/files.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/index.test.ts`
- Modify: `.github/tools/src/evals/cycle/bundled-fixtures.ts`
- Modify: `.github/tools/src/evals/progress/readme.test.ts`
- Modify: `.github/tools/src/evals/workspace/hooks-qualification.test.ts`
- Modify: `.github/tools/src/evals/scripts/check-tracked-javascript.ts`
- Modify: `.github/tools/src/evals/scripts/check-tracked-javascript.test.ts`
- Modify: `.github/tools/src/evals/process/koffi-pin.test.ts`
- Modify: `.github/tools/src/evals/provider/windows-native-empty.test.ts`
- Modify: `.github/tools/src/evals/provider/schema.test.ts`
- Modify: `.github/tools/src/evals/quality/calibration.test.ts`
- Modify: `.github/tools/src/evals/quality/cohort.test.ts`
- Modify: `.github/tools/src/evals/quality/judgments.test.ts`
- Modify: `.github/tools/src/evals/quality/labels.test.ts`
- Modify: `.github/tools/src/evals/quality/suite.test.ts`
- Modify: `.github/tools/src/evals/quality/summary.test.ts`
- Modify: `.github/tools/src/evals/cli/verbs/quality.test.ts`
- Modify: `.github/tools/src/evals/quality/testing/offline-probe.ts`
- Delete: `.github/tools/evals/` (nested `package.json`, `package-lock.json`, `tsconfig.json`, `.prettierrc`,
  `.prettierignore`, `node_modules/`, `scripts/node-test.ts`, `scripts/node-test.test.ts`, `scripts/compare-grades.ts`,
  `scripts/compare-grades.test.ts`, `THIRD_PARTY_NOTICES.md`, `docs/CHARTER.md`, after moving retained files flat into
  `.github/tools/src/evals/`)
- Test: `.github/tools/src/conformance/domains/skills/eval-check.test.ts`,
  `.github/tools/src/conformance/domains/skills/files.test.ts`,
  `.github/tools/src/conformance/domains/skills/index.test.ts`,
  `.github/tools/src/evals/cycle/bundled-fixtures.test.ts`, `.github/tools/src/evals/progress/readme.test.ts`,
  `.github/tools/src/evals/workspace/hooks-qualification.test.ts`,
  `.github/tools/src/evals/scripts/check-tracked-javascript.test.ts`,
  `.github/tools/src/evals/process/koffi-pin.test.ts`, `.github/tools/src/evals/provider/windows-native-empty.test.ts`,
  `.github/tools/src/evals/provider/schema.test.ts`, `.github/tools/src/evals/quality/calibration.test.ts`,
  `.github/tools/src/evals/quality/cohort.test.ts`, `.github/tools/src/evals/quality/judgments.test.ts`,
  `.github/tools/src/evals/quality/labels.test.ts`, `.github/tools/src/evals/quality/suite.test.ts`,
  `.github/tools/src/evals/quality/summary.test.ts`, `.github/tools/src/evals/cli/verbs/quality.test.ts`,
  `.github/tools/src/evals/cli/verbs/quality-compat.test.ts`

**Acceptance Criteria:**

- [ ] `.github/tools/evals/` does not exist; `.github/tools/src/evals/cli/main.ts`, `.github/tools/src/evals/fixtures/`,
  `.github/tools/src/evals/docs/{README,ENGINE,CONTRACT,ARCHITECTURE}.md`, `.github/tools/src/evals/{README,CONTEXT}.md`,
  and `.github/tools/src/evals/scripts/{check-tracked-javascript,check-tracked-javascript.test,profile-reporter}.ts` exist
  with no nested `package.json`, `package-lock.json`, `tsconfig.json`, or `node_modules/`.
- [ ] `.github/tools/package.json` pins `"koffi": "3.4.1"` alongside `"yaml": "2.9.1"`, `.github/dependabot.yml` no
  longer lists `/.github/tools/evals`, and root `npm ci --ignore-scripts` installs both cleanly.
- [ ] `.github/tools/src/conformance/checkout-walk.ts` and `skills/files.ts` skip `.github/tools/src/evals` in
  `skills-tree` mode, `eval-check.ts` resolves `.github/tools/src/evals/cli/main.ts` from `trustedRoot()`, and
  `node .github/tools/src/evals/cli/main.ts check --json` exits 0.
- [ ] `.gitattributes` (4 rules), `.prettierignore` (5 rules), and `shell-allowlist.json` (12 entries) match
  `.github/tools/src/evals/...`, and `skills/index.test.ts` + `markdown-fence.ts` point at `.github/tools/src/evals/`.
- [ ] `check-tracked-javascript.ts` accepts an optional target directory argument (honoring `process.cwd()` when
  omitted, and scoping to `src/evals` when invoked as `node src/evals/scripts/check-tracked-javascript.ts src/evals`),
  still rejecting `scripts/fixtures/worker.mjs` and arbitrary `*/fixtures/*.js` outside engine module fixtures and
  `fixtures/<skill>/<case>/files/...`.
- [ ] `npm run test:typecheck`, `npm run test:boundaries`, `npm run format:check`, and all 18 targeted test files pass.

**Steps:**

<details>
<summary>Steps 1-6: update tests red-first, move engine flat, unify lockfile, fix climbs and guards, verify</summary>

**Step 1: Update `eval-check.test.ts`, `files.test.ts`, `index.test.ts`, and `check-tracked-javascript.test.ts` (red)**

- Update `.github/tools/src/conformance/domains/skills/eval-check.test.ts` to assert `evalsRoot` / `evalsMainEntry`
  resolve `.github/tools/src/evals/cli/main.ts` under `trustedRoot()`.
- Update `.github/tools/src/conformance/domains/skills/files.test.ts` (lines 260–264) to test that
  `.github/tools/src/evals` (with a nested `fixtures/forge/skills/triage/SKILL.md`) is skipped by `skills-tree`.
- Update `.github/tools/src/conformance/domains/skills/index.test.ts` (line 1316) to reference
  `.github/tools/src/evals/cli/main.ts`.
- Add a test case in `.github/tools/evals/scripts/check-tracked-javascript.test.ts` verifying the optional target
  directory argument scopes `git ls-files` cleanly while direct invocation honors `cwd` and still refuses
  `scripts/fixtures/worker.mjs`.
Run:
`node --test .github/tools/src/conformance/domains/skills/eval-check.test.ts .github/tools/src/conformance/domains/skills/files.test.ts .github/tools/src/conformance/domains/skills/index.test.ts .github/tools/evals/scripts/check-tracked-javascript.test.ts`
Expected: FAIL on the new assertions.

**Step 2: Relocate retained files flat into `.github/tools/src/evals/` and remove `.github/tools/evals/`**

Move `.github/tools/evals/src/*` -> `.github/tools/src/evals/*`, `.github/tools/evals/fixtures/` ->
`.github/tools/src/evals/fixtures/`, `.github/tools/evals/docs/{README,ENGINE,CONTRACT,ARCHITECTURE}.md` ->
`.github/tools/src/evals/docs/`, `.github/tools/evals/{README,CONTEXT}.md` -> `.github/tools/src/evals/`, and
`.github/tools/evals/scripts/{check-tracked-javascript.ts,check-tracked-javascript.test.ts,profile-reporter.ts}` ->
`.github/tools/src/evals/scripts/` via `git mv`. Delete the remaining retired files under `.github/tools/evals/`
(`package.json`, `package-lock.json`, `tsconfig.json`, `.prettierrc`, `.prettierignore`, `THIRD_PARTY_NOTICES.md`,
`docs/CHARTER.md`, `scripts/compare-grades.ts`, `scripts/compare-grades.test.ts`, `scripts/node-test.ts`,
`scripts/node-test.test.ts`, and untracked `node_modules/`).

**Step 3: Unify workspace dependencies and lockfile**

Add `"koffi": "3.4.1"` to `.github/tools/package.json` `dependencies`, remove the `/.github/tools/evals` entry from
`.github/dependabot.yml`, regenerate root `package-lock.json` via `npm install --package-lock-only --ignore-scripts`,
and run `npm ci --ignore-scripts`.

**Step 4: Update conformance walks, allowlists, `.gitattributes`, `.prettierignore`, and all relocated path climbs**

- `.github/tools/src/conformance/checkout-walk.ts` (line 173) and `skills/files.ts` (line 136): replace
  `".github/tools/evals"` with `".github/tools/src/evals"`.
- `.github/tools/src/conformance/domains/skills/eval-check.ts`: set `ENGINE_DIR = [".github", "tools", "src", "evals"]`
  and `MAIN_ENTRY = ["cli", "main.ts"]`.
- `.github/tools/src/conformance/markdown-fence.ts` (lines 3–5): update comment path to `.github/tools/src/evals/fence/`.
- `.gitattributes` (lines 35–38), `.prettierignore` (lines 15–19), and `shell-allowlist.json` (lines 51–95, 12 entries):
  update all `.github/tools/evals/...` rules to `.github/tools/src/evals/...`.
- `.github/tools/src/evals/cycle/bundled-fixtures.ts`: `new URL("../fixtures/", import.meta.url)`.
- `.github/tools/src/evals/progress/readme.test.ts` and `workspace/hooks-qualification.test.ts`:
  `new URL("../docs/ENGINE.md", import.meta.url)`.
- `.github/tools/src/evals/process/koffi-pin.test.ts` (line 9): `new URL("../../../package.json", import.meta.url)`.
- `.github/tools/src/evals/provider/windows-native-empty.test.ts` (lines 18, 62): update path to
  `.github/tools/src/evals/provider/redaction.ts`.
- `.github/tools/src/evals/provider/schema.test.ts` (lines 44, 52): update cache climb to `../../..` (`.github/tools/`).
- All 7 quality tests (`quality/{calibration,cohort,judgments,labels,suite,summary}.test.ts` and
  `cli/verbs/quality.test.ts:22,319`): resolve `fixtures/quality/...` via `fileURLToPath(new URL("../fixtures/quality/...", import.meta.url))`
  (or `../../fixtures/quality/...` from `cli/verbs/`) instead of `process.cwd()`.
- `.github/tools/src/evals/quality/testing/offline-probe.ts` (lines 15–18, 63): update engine root climb to `../../`
  (`.github/tools/src/evals/`) and `node_modules/` climb to root `../../../../../node_modules/`.
- `.github/tools/src/evals/scripts/check-tracked-javascript.ts`: honor `process.cwd()` when invoked with no path arg,
  and when given an optional directory arg (e.g. `src/evals`), run `git ls-files` with `cwd: path.resolve(arg)`; keep
  the exemption strict to internal fixtures under engine module dirs (excluding `scripts/` and root `fixtures/` except
  `fixtures/<skill>/<case>/files/...`).

**Step 5: Verify all 18 targeted test suites and live `evals check`**

Run:
`node --test .github/tools/src/conformance/domains/skills/eval-check.test.ts .github/tools/src/conformance/domains/skills/files.test.ts .github/tools/src/conformance/domains/skills/index.test.ts .github/tools/src/evals/cycle/bundled-fixtures.test.ts .github/tools/src/evals/progress/readme.test.ts .github/tools/src/evals/workspace/hooks-qualification.test.ts .github/tools/src/evals/scripts/check-tracked-javascript.test.ts .github/tools/src/evals/process/koffi-pin.test.ts .github/tools/src/evals/provider/windows-native-empty.test.ts .github/tools/src/evals/provider/schema.test.ts .github/tools/src/evals/quality/calibration.test.ts .github/tools/src/evals/quality/cohort.test.ts .github/tools/src/evals/quality/judgments.test.ts .github/tools/src/evals/quality/labels.test.ts .github/tools/src/evals/quality/suite.test.ts .github/tools/src/evals/quality/summary.test.ts .github/tools/src/evals/cli/verbs/quality.test.ts .github/tools/src/evals/cli/verbs/quality-compat.test.ts && node .github/tools/src/evals/cli/main.ts check --json`
Expected: PASS (0 failures; `evals check --json` prints `{"done":true,"failures":0}`).

**Step 6: Verify unified root static checks and tracked-JS guard**

Run:
`npm run test:typecheck && npm run test:boundaries && npm run format:check && node .github/tools/src/evals/scripts/check-tracked-javascript.ts .github/tools/src/evals`
Expected: PASS (all 4 commands exit 0).

</details>

---

### Task 2: Unify test launcher, split `test:tools`/`test:evals`, and streamline evals CI workflows

**ID:** task-2 **Dependencies:** task-1 **Parallel group:** B **Tier:** Standard **Role:** outcome **Packet review:** yes —
touches shared test launcher, `ci-test-shard.ts`, coverage test contract, and cross-platform CI workflows **Covers:**
`spec.md Success Criteria 1`, `spec.md Success Criteria 2`, `spec.md Success Criteria 3`, `spec.md Success Criteria 4`,
`spec.md Success Criteria 7`

**Target model:** `gemini-4-neon`

**Effort:** `unbound`

**Fallbacks:** `none`

**Files:**

- Modify: `.github/tools/src/scripts/node-test.ts`
- Modify: `.github/tools/src/scripts/node-test.test.ts`
- Modify: `.github/tools/src/scripts/ci-test-shard.ts`
- Modify: `.github/tools/src/scripts/ci-test-shard.test.ts`
- Modify: `.github/tools/src/coverage/scripts.test.ts`
- Modify: `.github/tools/package.json`
- Modify: `package.json`
- Modify: `.github/workflows/evals-ci.yml`
- Modify: `.github/workflows/evals-native.yml`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Test: `.github/tools/src/scripts/node-test.test.ts`, `.github/tools/src/scripts/ci-test-shard.test.ts`,
  `.github/tools/src/coverage/scripts.test.ts`, `.github/tools/src/scripts/ci-workflow.test.ts`

**Acceptance Criteria:**

- [ ] `.github/tools/src/scripts/node-test.ts` supports sharding (`AGENTICS_TEST_SHARD`), process-heavy suite capping
  (`AGENTICS_TEST_PROCESS_CONCURRENCY`, heavy regexes updated to `src/evals/...` and `scriptsOnly` updated from
  `"scripts/"` to `"src/evals/scripts/"`), per-test timeout (`AGENTICS_TEST_TIMEOUT`), reporter
  (`AGENTICS_TEST_REPORTER`), profiling (`AGENTICS_TEST_PROFILE` using `../evals/scripts/profile-reporter.ts`), and
  concurrency with `AGX_TEST_CONCURRENCY` taking precedence over `AGENTICS_TEST_CONCURRENCY` when both are set.
- [ ] `.github/tools/package.json` scopes `test` and `test:coverage` to all non-evals tests under `src/` (excluding
  `src/evals/**`, without passing an unmatched `src/*.test.ts` glob), and defines `test:evals` running
  `node src/evals/scripts/check-tracked-javascript.ts src/evals && node src/scripts/node-test.ts "src/evals/**/*.test.ts"`.
- [ ] `.github/tools/src/scripts/ci-test-shard.ts` excludes `src/evals/` from `windows-tools` and `coverage-tools`
  shards (verified by `ci-test-shard.test.ts`), and `.github/tools/src/coverage/scripts.test.ts` +
  `scripts/node-test.test.ts:78-89` match the updated `.github/tools/package.json` scripts.
- [ ] Root `package.json` exposes `"test:evals": "npm --prefix .github/tools run test:evals"`.
- [ ] `.github/workflows/evals-ci.yml` filters on `.github/tools/src/evals/**` and `.github/workflows/evals-ci.yml`,
  runs from repo root with one `npm ci --ignore-scripts`, `npm run test:typecheck`, `npm run format:check`,
  `npm run test:boundaries`, and `npm run test:evals`; `.github/workflows/evals-native.yml` stays `workflow_dispatch`-
  only with root `package-lock.json` cache, one root `npm ci --ignore-scripts` + `npm run test:typecheck`, and
  `working-directory: .github/tools` test execution where `inputs.tests` takes globs relative to `.github/tools`.
- [ ] `npm run test:tools`, `npm run plugin:validate:fast`, and all four targeted test files pass without running
  `src/evals/**/*.test.ts`.

**Steps:**

<details>
<summary>Steps 1-6: update launcher/shard/coverage/workflow tests red-first, unify launcher, split scripts, update workflows, verify</summary>

**Step 1: Update `node-test.test.ts`, `ci-test-shard.test.ts`, `coverage/scripts.test.ts`, and `ci-workflow.test.ts` (red)**

- Update `.github/tools/src/scripts/node-test.test.ts` (including lines 78–89 asserting `.github/tools/package.json`
  `scripts.test`) and add cases for `AGX_TEST_CONCURRENCY` > `AGENTICS_TEST_CONCURRENCY` precedence,
  `AGENTICS_TEST_SHARD`, `AGENTICS_TEST_PROCESS_CONCURRENCY` with `src/evals/...` patterns, `scriptsOnly` on
  `src/evals/scripts/`, and `AGENTICS_TEST_PROFILE`.
- Update `.github/tools/src/scripts/ci-test-shard.test.ts` to assert `src/evals/**/*.test.ts` files are excluded from
  `windows-tools` and `coverage-tools`.
- Update `.github/tools/src/coverage/scripts.test.ts` (lines 33–41, 56) to match the split `.github/tools/package.json`
  `test` / `test:coverage` scripts and place its temporary coverage test fixture under a covered tools subdir (e.g.
  `src/scripts/subject.test.ts`).
- Update `.github/tools/src/scripts/ci-workflow.test.ts` (lines 4330–4336, 4651–4652) for the single-install
  `evals-ci.yml` and `evals-native.yml`.
Run:
`node --test .github/tools/src/scripts/node-test.test.ts .github/tools/src/scripts/ci-test-shard.test.ts .github/tools/src/coverage/scripts.test.ts .github/tools/src/scripts/ci-workflow.test.ts`
Expected: FAIL on the new assertions.

**Step 2: Merge evals launcher capabilities into `.github/tools/src/scripts/node-test.ts`**

Inspect the retired evals launcher from the parent of its deletion commit (`git log -1 --format=%H -- .github/tools/evals/scripts/node-test.ts`, reading `<sha>^:.github/tools/evals/scripts/node-test.ts`). Port sharding,
process-heavy suite capping (updating heavy regexes to `src/evals/...` and `scriptsOnly` from `"scripts/"` to
`"src/evals/scripts/"`), timeout, reporter, and profiling (`../evals/scripts/profile-reporter.ts`) into
`.github/tools/src/scripts/node-test.ts`, resolving concurrency as `AGX_TEST_CONCURRENCY ?? AGENTICS_TEST_CONCURRENCY`
while keeping the exported `concurrency()` signature compatible.

**Step 3: Exclude `src/evals/` in `.github/tools/src/scripts/ci-test-shard.ts`**

Filter out `src/evals/**` (normalized with forward slashes) before partitioning `windows-tools` and `coverage-tools`
shards in `ci-test-shard.ts`.

**Step 4: Split `.github/tools/package.json` scripts and add root `test:evals`**

Update `.github/tools/package.json` `test` and `test:coverage` globs to cover all existing non-evals suites under `src/`
(`src/boundaries/**/*.test.ts`, `src/conformance/**/*.test.ts`, `src/coverage/**/*.test.ts`,
`src/entrypoint/**/*.test.ts`, `src/plugin/**/*.test.ts`, `src/release/**/*.test.ts`, `src/scripts/**/*.test.ts`,
`src/skill-examples/**/*.test.ts` — omitting any unmatched `src/*.test.ts` glob). Add `"test:evals"` running
`node src/evals/scripts/check-tracked-javascript.ts src/evals && node src/scripts/node-test.ts "src/evals/**/*.test.ts"`,
and add `"test:evals": "npm --prefix .github/tools run test:evals"` to root `package.json`.

**Step 5: Streamline `.github/workflows/evals-ci.yml` and `.github/workflows/evals-native.yml`**

Update both workflow files per `spec.md`: single root `npm ci --ignore-scripts`, updated `paths:` in `evals-ci.yml`
(`.github/tools/src/evals/**`, `.github/workflows/evals-ci.yml`), root `test:typecheck`/`format:check`/`test:boundaries`/
`test:evals` in `evals-ci.yml`, and root `package-lock.json` cache + `working-directory: .github/tools` test execution
in `evals-native.yml` (keeping `workflow_dispatch`-only, with `inputs.tests` relative to `.github/tools`).

**Step 6: Verify all four suites, `test:tools`, and `plugin:validate:fast`**

Run:
`node --test .github/tools/src/scripts/node-test.test.ts .github/tools/src/scripts/ci-test-shard.test.ts .github/tools/src/coverage/scripts.test.ts .github/tools/src/scripts/ci-workflow.test.ts && npm run test:tools && npm run plugin:validate:fast`
Expected: PASS (0 failures; `test:tools` completes quickly without running `src/evals/`).

</details>

---

### Task 3: Remove `needsAgenticsCheckout` skip helper and stale `ci-areas.ts` path prefixes

**ID:** task-3 **Dependencies:** task-2 **Parallel group:** C **Tier:** Standard **Role:** outcome **Packet review:** no
**Review group:** wave-3-cleanup **Covers:** `spec.md Success Criteria 4`, `spec.md Success Criteria 7`

**Target model:** `gemini-4-neon`

**Effort:** `unbound`

**Fallbacks:** `none`

**Files:**

- Modify: `.github/tools/src/evals/testing/agentics.ts`
- Modify: `.github/tools/src/evals/cli/verbs/check.test.ts`
- Modify: `.github/tools/src/evals/packet/bank.test.ts`
- Modify: `.github/tools/src/evals/packet/configuration-part6.test.ts`
- Modify: `.github/tools/src/evals/trigger/preflight.test.ts`
- Modify: `.github/tools/src/scripts/ci-areas.ts`
- Modify: `.github/tools/src/scripts/ci-areas.test.ts`
- Test: `.github/tools/src/scripts/ci-areas.test.ts`, `.github/tools/src/evals/cli/verbs/check.test.ts`,
  `.github/tools/src/evals/packet/bank.test.ts`, `.github/tools/src/evals/packet/configuration-part6.test.ts`,
  `.github/tools/src/evals/trigger/preflight.test.ts`

**Acceptance Criteria:**

- [ ] `needsAgenticsCheckout` is removed from `.github/tools/src/evals/testing/agentics.ts` and its four test callers;
  `agenticsCheckout` resolves the enclosing checkout directly (still honoring an explicit `AGENTICS_CHECKOUT` override)
  and all four full-checkout test files run without skipping when `AGENTICS_CHECKOUT` is unset.
- [ ] Stale pre-move `if (value.startsWith("tools/")) return "tools";` and `if (value.startsWith("evals/")) return
  "evals";` lines are removed from `.github/tools/src/scripts/ci-areas.ts`, and `ci-areas.test.ts` verifies unmapped
  root `tools/...` and `evals/...` paths fall back to `null` (full selection) while `.github/tools/...` and
  `.github/evals/...` map to `tools` and `evals`.
- [ ] Tests pass: `node --test .github/tools/src/scripts/ci-areas.test.ts .github/tools/src/evals/cli/verbs/check.test.ts .github/tools/src/evals/packet/bank.test.ts .github/tools/src/evals/packet/configuration-part6.test.ts .github/tools/src/evals/trigger/preflight.test.ts`

**Steps:**

<details>
<summary>Steps 1-4: update ci-areas test, drop stale prefixes and skip helper, verify</summary>

**Step 1: Update `.github/tools/src/scripts/ci-areas.test.ts` for removed pre-move prefixes (red)**

Update assertions in `.github/tools/src/scripts/ci-areas.test.ts` so legacy top-level `evals/...` and `tools/...` paths
return `null` (triggering full selection), while `.github/evals/...` and `.github/tools/...` stay mapped.
Run: `node --test .github/tools/src/scripts/ci-areas.test.ts`
Expected: FAIL because `ci-areas.ts` still has the two legacy prefix checks.

**Step 2: Remove stale prefixes from `.github/tools/src/scripts/ci-areas.ts`**

Remove lines `if (value.startsWith("tools/")) return "tools";` and `if (value.startsWith("evals/")) return "evals";` in
`areaOf()` (`.github/tools/src/scripts/ci-areas.ts:47-48`) and update its header comment to reference
`.github/tools/src/evals/`.

**Step 3: Remove `needsAgenticsCheckout` from `testing/agentics.ts` and its four callers**

Remove the `needsAgenticsCheckout` export from `.github/tools/src/evals/testing/agentics.ts` (verifying `enclosingRoot`
remains `fileURLToPath(new URL("../../../../..", import.meta.url))` and `AGENTICS_CHECKOUT` override still works).
Remove `{ skip: needsAgenticsCheckout }` imports/options from `cli/verbs/check.test.ts`, `packet/bank.test.ts`,
`packet/configuration-part6.test.ts`, and `trigger/preflight.test.ts`.

**Step 4: Verify all five test files with `AGENTICS_CHECKOUT` unset**

Run (with `AGENTICS_CHECKOUT` unset):
`node --test .github/tools/src/scripts/ci-areas.test.ts .github/tools/src/evals/cli/verbs/check.test.ts .github/tools/src/evals/packet/bank.test.ts .github/tools/src/evals/packet/configuration-part6.test.ts .github/tools/src/evals/trigger/preflight.test.ts`
Expected: PASS (0 failures, 0 skipped due to missing checkout).

</details>

---

### Task 4: Raise `engines.node` to `>=26.12.1` across packages, ADR 0026, and Node-range tests

**ID:** task-4 **Dependencies:** task-2 **Parallel group:** C **Tier:** Standard **Role:** outcome **Packet review:** no
**Review group:** wave-3-node **Covers:** `spec.md Success Criteria 5`

**Target model:** `gemini-4-neon`

**Effort:** `unbound`

**Fallbacks:** `none`

**Files:**

- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `.github/tools/package.json`
- Modify: `.github/release/package.json`
- Modify: `.github/release/package-lock.json`
- Modify: `docs/adr/0026-the-install-path-is-typescript-on-node.md`
- Modify: `.github/tools/src/boundaries/cli.test.ts`
- Modify: `.github/tools/src/entrypoint/conformance-action.test.ts`
- Modify: `.github/tools/src/plugin/floor.test.ts`
- Modify: `.github/tools/src/plugin/validate.test.ts`
- Modify: `.github/tools/src/release/validate.test.ts`
- Modify: `.github/tools/src/scripts/cloud-setup.test.ts`
- Modify: `.github/tools/src/scripts/node-range.test.ts`
- Test: `.github/tools/src/plugin/floor.test.ts`, `.github/tools/src/scripts/node-range.test.ts`,
  `.github/tools/src/scripts/cloud-setup.test.ts`, `.github/tools/src/boundaries/cli.test.ts`,
  `.github/tools/src/entrypoint/conformance-action.test.ts`, `.github/tools/src/plugin/validate.test.ts`,
  `.github/tools/src/release/validate.test.ts`

**Acceptance Criteria:**

- [ ] `package.json`, `.github/tools/package.json`, and `.github/release/package.json` (plus both lockfiles) declare
  `"node": ">=26.12.1"`.
- [ ] `docs/adr/0026-the-install-path-is-typescript-on-node.md` carries a concise dated update note recording the move to
  `>=26.12.1` while preserving its historical rationale.
- [ ] `plugin/floor.test.ts` verifies `>=26.12.1` accepts `26.12.1` and rejects `24.22.3` and `22.23.5`;
  `cloud-setup.test.ts` (lines 322, 499) and `node-range.test.ts` align with `>=26.12.1` while keeping `^` comparator
  grammar coverage intact.
- [ ] Tests pass: `node --test .github/tools/src/plugin/floor.test.ts .github/tools/src/scripts/node-range.test.ts .github/tools/src/scripts/cloud-setup.test.ts .github/tools/src/boundaries/cli.test.ts .github/tools/src/entrypoint/conformance-action.test.ts .github/tools/src/plugin/validate.test.ts .github/tools/src/release/validate.test.ts`

**Steps:**

<details>
<summary>Steps 1-4: update Node floor tests, bump package manifests and lockfiles, annotate ADR 0026, verify</summary>

**Step 1: Update Node floor, cloud-setup, and range tests to expect `>=26.12.1` (red)**

Update `RANGE` / `ENGINES` / `enginesNode` constants in `plugin/floor.test.ts`, `plugin/validate.test.ts`,
`boundaries/cli.test.ts`, `entrypoint/conformance-action.test.ts`, `release/validate.test.ts`, and `node-range.test.ts`
(keeping `^` comparator coverage in `node-range.test.ts` as a separate grammar test while verifying `>=26.12.1` rejects
`22.23.5` and `24.22.3`), and update `scripts/cloud-setup.test.ts` inline `engines.node` mock (line 322) and `accepted`
version list (line 499, accepting `["26.12.1"]` instead of `["22.23.5", "24.22.3", "26.12.1"]`).
Run: `node --test .github/tools/src/plugin/floor.test.ts`
Expected: FAIL on tests reading live `package.json` `engines.node`.

**Step 2: Update `engines.node` in all three `package.json` manifests and refresh lockfiles**

Set `"node": ">=26.12.1"` in `package.json`, `.github/tools/package.json`, and `.github/release/package.json`. Run
`npm install --package-lock-only --ignore-scripts` at the repo root and
`npm --prefix .github/release install --package-lock-only --ignore-scripts` so both lockfiles record `>=26.12.1`.

**Step 3: Add a dated update note to `docs/adr/0026-the-install-path-is-typescript-on-node.md`**

Append a concise note recording that once the eval engine merged into `.github/tools`, `engines.node` standardized on
`>=26.12.1` across root, `.github/tools`, and `.github/release`, leaving the original 2026-11-20 decision text intact.

**Step 4: Verify all seven test suites**

Run:
`node --test .github/tools/src/plugin/floor.test.ts .github/tools/src/scripts/node-range.test.ts .github/tools/src/scripts/cloud-setup.test.ts .github/tools/src/boundaries/cli.test.ts .github/tools/src/entrypoint/conformance-action.test.ts .github/tools/src/plugin/validate.test.ts .github/tools/src/release/validate.test.ts`
Expected: PASS (0 failures).

</details>

---

### Task 5: Remove `self-graded-v1` from eval records, `evals stamp`, and `evals stamps`

**ID:** task-5 **Dependencies:** task-2 **Parallel group:** C **Tier:** Deep **Role:** outcome **Packet review:** yes —
changes public `.github/evals/skills.yaml` and `evals stamps` validation contract **Review group:** wave-3-records
**Covers:** `spec.md Success Criteria 7`, `spec.md Success Criteria 8`

**Target model:** `gemini-4-carbon`

**Effort:** `unbound`

**Fallbacks:** `none`

**Files:**

- Modify: `.github/tools/src/evals/record/evalrecord.ts`
- Modify: `.github/tools/src/evals/record/evalrecord.test.ts`
- Modify: `.github/tools/src/evals/record/rewrite.test.ts`
- Modify: `.github/tools/src/evals/metadata/stamp.ts`
- Modify: `.github/tools/src/evals/metadata/stamp.test.ts`
- Modify: `.github/tools/src/evals/metadata/stamps.ts`
- Modify: `.github/tools/src/evals/metadata/stamps.test.ts`
- Modify: `.github/tools/src/evals/cli/verbs/stamp.test.ts`
- Modify: `.github/tools/src/evals/cli/verbs/stamps.ts`
- Modify: `.github/tools/src/evals/cli/verbs/stamps.test.ts`
- Test: `.github/tools/src/evals/record/evalrecord.test.ts`, `.github/tools/src/evals/record/rewrite.test.ts`,
  `.github/tools/src/evals/metadata/stamp.test.ts`, `.github/tools/src/evals/metadata/stamps.test.ts`,
  `.github/tools/src/evals/cli/verbs/stamp.test.ts`, `.github/tools/src/evals/cli/verbs/stamps.test.ts`

**Acceptance Criteria:**

- [ ] `record/evalrecord.ts` requires `grading-method: separate-provider-v1` on every `passing` and `needs-revision`
  entry (rejecting both omitted `grading-method` and `self-graded-v1` with a clear validation error), requires
  `grading-method` to be omitted on `not-run`, and returns `null` for `not-run` or `"separate-provider-v1"` for
  validated evaluated entries from `entryGradingMethod`.
- [ ] `metadata/stamp.ts` accepts only `"separate-provider-v1"` as `gradingMethod` (refusing `self-graded-v1` or
  omitted method).
- [ ] `metadata/stamps.ts` and `cli/verbs/stamps.ts` drop `Incomparable grading methods` tracking and Markdown table
  rendering; pointing `evals stamps` at a revision with `self-graded-v1` or omitted `grading-method` on an evaluated
  entry fails with the strict parser validation error.
- [ ] Live `node .github/tools/src/evals/cli/main.ts check --json` still exits 0 against `.github/evals/skills.yaml`.
- [ ] Tests pass: `node --test .github/tools/src/evals/record/evalrecord.test.ts .github/tools/src/evals/record/rewrite.test.ts .github/tools/src/evals/metadata/stamp.test.ts .github/tools/src/evals/metadata/stamps.test.ts .github/tools/src/evals/cli/verbs/stamp.test.ts .github/tools/src/evals/cli/verbs/stamps.test.ts`

**Steps:**

<details>
<summary>Steps 1-4: update record/stamp/stamps tests, enforce strict separate-provider-v1, remove Incomparable section, verify</summary>

**Step 1: Update record, stamp, and stamps unit tests for strict `separate-provider-v1` (red)**

Update `record/evalrecord.test.ts`, `record/rewrite.test.ts`, `metadata/stamp.test.ts`, `metadata/stamps.test.ts`,
`cli/verbs/stamp.test.ts`, and `cli/verbs/stamps.test.ts` so:
- `passing` / `needs-revision` entries with omitted `grading-method` or `self-graded-v1` are asserted to fail validation;
- `not-run` entries with `grading-method` still fail validation;
- `metadata/stamp.ts` refuses `self-graded-v1`;
- `evals stamps` fixtures use `separate-provider-v1`, drop `Incomparable grading methods` assertions, and verify a
  `--base` revision with `self-graded-v1` or omitted `grading-method` fails with the parser error.
Run: `node --test .github/tools/src/evals/record/evalrecord.test.ts .github/tools/src/evals/cli/verbs/stamps.test.ts`
Expected: FAIL against current lenient parser and `Incomparable grading methods` output.

**Step 2: Enforce strict `separate-provider-v1` in `record/evalrecord.ts` and `metadata/stamp.ts`**

In `.github/tools/src/evals/record/evalrecord.ts` (`entryGradingMethod` and `validateEntryFields`, lines 47–85):
- When `entry.status === "not-run"`, reject any defined `gradingMethod`; otherwise require `gradingMethod ===
  "separate-provider-v1"` (rejecting `undefined`, `"self-graded-v1"`, or any other value with a clear error naming
  `skills.<name>.grading-method`).
- Return `null` for `not-run` and `entry.gradingMethod ?? null` (always `"separate-provider-v1"` after validation) from
  `entryGradingMethod`.
In `.github/tools/src/evals/metadata/stamp.ts` (line 186): reject any `gradingMethod !== "separate-provider-v1"`.

**Step 3: Remove `Incomparable grading methods` from `metadata/stamps.ts` and `cli/verbs/stamps.ts`**

Remove the cross-method comparison tracking field from `metadata/stamps.ts` and remove the
`### Incomparable grading methods` rendering block from `cli/verbs/stamps.ts` (line 75).

**Step 4: Verify tests, typecheck, and live `evals check`**

Run:
`node --test .github/tools/src/evals/record/evalrecord.test.ts .github/tools/src/evals/record/rewrite.test.ts .github/tools/src/evals/metadata/stamp.test.ts .github/tools/src/evals/metadata/stamps.test.ts .github/tools/src/evals/cli/verbs/stamp.test.ts .github/tools/src/evals/cli/verbs/stamps.test.ts && npm run test:typecheck && node .github/tools/src/evals/cli/main.ts check --json`
Expected: PASS (0 failures; `evals check --json` reports `{"done":true,"failures":0}`).

</details>

---

### Task 6: Remove `self-graded-v1` from `GradingMethod`, `baseline/card.ts`, and `results/comparison.ts`

**ID:** task-6 **Dependencies:** task-5 **Parallel group:** D **Tier:** Deep **Role:** outcome **Packet review:** yes —
narrows `GradingMethod`, enforces parse-time + comparison scorecard validation, and updates `testScorecard()` **Covers:**
`spec.md Success Criteria 7`, `spec.md Success Criteria 8`

**Target model:** `gemini-4-carbon`

**Effort:** `unbound`

**Fallbacks:** `none`

**Files:**

- Modify: `.github/tools/src/evals/results/comparison.ts`
- Modify: `.github/tools/src/evals/results/comparison.test.ts`
- Modify: `.github/tools/src/evals/results/scorecard-parse.ts`
- Modify: `.github/tools/src/evals/results/scorecard-parse.test.ts`
- Modify: `.github/tools/src/evals/results/testing.ts`
- Modify: `.github/tools/src/evals/results/scorecard.test.ts`
- Modify: `.github/tools/src/evals/baseline/card.ts`
- Modify: `.github/tools/src/evals/baseline/card.test.ts`
- Modify: `.github/tools/src/evals/baseline/baseline.test.ts`
- Modify: `.github/tools/src/evals/baseline/compare.test.ts`
- Modify: `.github/tools/src/evals/cli/verbs/aggregate.test.ts`
- Modify: `.github/tools/src/evals/cli/verbs/decide.test.ts`
- Modify: `.github/tools/src/evals/cli/verbs/report.test.ts`
- Modify: `.github/tools/src/evals/cli/verbs/view.test.ts`
- Modify: `.github/tools/src/evals/report/html/render.test.ts`
- Modify: `.github/tools/src/evals/report/markdown/render.test.ts`
- Modify: `.github/tools/src/evals/report/prepare.test.ts`
- Modify: `.github/tools/src/evals/report/previous.test.ts`
- Modify: `.github/tools/src/evals/runs/aggregate.test.ts`
- Modify: `.github/tools/src/evals/runs/configuration-reader.test.ts`
- Modify: `.github/tools/src/evals/runs/evalrun.test.ts`
- Test: all 17 modified `*.test.ts` files above plus the 7 `testScorecard()` caller suites
  (`.github/tools/src/evals/cli/verbs/aggregate-print.test.ts`,
  `.github/tools/src/evals/cli/verbs/queue-progress.test.ts`, `.github/tools/src/evals/queue/attempt.test.ts`,
  `.github/tools/src/evals/queue/execute.test.ts`, `.github/tools/src/evals/queue/retry.test.ts`,
  `.github/tools/src/evals/queue/run.test.ts`, `.github/tools/src/evals/report/workspace-smoke.test.ts`),
  `.github/tools/src/evals/packet/legacy-part1.test.ts`, and `.github/tools/src/evals/cycle/packets.test.ts`

**Acceptance Criteria:**

- [ ] `GradingMethod` in `results/comparison.ts` narrows to `ScorecardGrading["method"]` (`"separate-provider-v1"`),
  while `GradingMethodMismatch` accepts `(first: string, second: string)` (`readonly methods: readonly [string, string]`)
  so existing cross-method guard plumbing and negative contract tests compile cleanly without `"self-graded-v1"` in
  `GradingMethod`.
- [ ] `results/scorecard-parse.ts` rejects missing `grading` on model-scored non-observation scorecards
  (`card.observation === null && Object.keys(card.scores).length > 0`) at parse time so `runs/aggregate.ts`,
  `runs/configuration-reader.ts`, `report/previous.ts`, and `runs/assessment-run.ts` surface the validation failure
  through their normal load-error paths, while preserving the `null` exemption for observation and scoreless scorecards.
- [ ] `scorecardGradingMethod(card)` in `results/comparison.ts` returns `null` for `null`, observation, and scoreless
  scorecards and throws a clear validation `Error` if an in-memory model-scored non-observation card omits `grading` or
  carries a method other than `"separate-provider-v1"`; `baseline/card.ts` rejects missing `grading` instead of
  returning `{ method: "self-graded-v1" }`.
- [ ] `results/testing.ts` `testScorecard()` defaults to valid `separate-provider-v1` `grading` metadata matching
  `provider`/`requestedModel` (leaving `grading: undefined` when overridden or when `observation !== null` or
  `scores` is empty), keeping all `testScorecard()` callers green.
- [ ] `npm run test:typecheck` and all 26 test suites listed under `Test:` pass.

**Steps:**

<details>
<summary>Steps 1-4: add failing strict-card tests, enforce parse/comparison/baseline checks and testScorecard default, migrate tests, verify</summary>

**Step 1: Add failing unit tests in `results/scorecard-parse.test.ts`, `results/comparison.test.ts`, and `baseline/card.test.ts` (red)**

Add negative test cases asserting that:
- `scorecard-parse.ts` rejects a scored non-observation JSON scorecard omitting `grading`, while continuing to accept
  observation (`observation !== null`) and scoreless (`scores: {}`) cards without `grading`;
- `scorecardGradingMethod(card)` throws on an in-memory scored non-observation card missing `grading`, while returning
  `null` on observation and scoreless cards;
- `baseline/card.ts` rejects a card missing `grading` with a validation error instead of returning `self-graded-v1`.
Run:
`node --test .github/tools/src/evals/results/scorecard-parse.test.ts .github/tools/src/evals/results/comparison.test.ts .github/tools/src/evals/baseline/card.test.ts`
Expected: FAIL because current parser/comparison/baseline code permits omitted `grading` and defaults to `self-graded-v1`.

**Step 2: Update `results/comparison.ts`, `results/scorecard-parse.ts`, `baseline/card.ts`, and `results/testing.ts`**

- `.github/tools/src/evals/results/comparison.ts`: narrow `export type GradingMethod = ScorecardGrading["method"];`,
  widen `GradingMethodMismatch` constructor and `methods` property to `string` / `readonly [string, string]` so
  cross-method guard tests compile without `"self-graded-v1"` in `GradingMethod`, and in `scorecardGradingMethod(card)`
  keep returning `null` for `null`/observation/scoreless cards while throwing a validation `Error` when `card.grading`
  is missing or not `"separate-provider-v1"`.
- `.github/tools/src/evals/results/scorecard-parse.ts` (around lines 659–663): when `validatedGrading === undefined` and
  `card.observation === null && Object.keys(card.scores).length > 0`, throw a validation error requiring `grading` with
  `method: "separate-provider-v1"`.
- `.github/tools/src/evals/baseline/card.ts` (line 194): replace `if (grading === undefined) return { method: "self-graded-v1" };`
  with throwing the validation error requiring `grading` with `method: "separate-provider-v1"`.
- `.github/tools/src/evals/results/testing.ts`: default `testScorecard(overrides)` to valid `separate-provider-v1`
  `grading` metadata matching the resolved `provider`/`requestedModel` whenever the card is model-scored and
  non-observation (respecting explicit `overrides.grading`, including `grading: undefined` in negative tests).

**Step 3: Migrate the remaining 14 test files from `self-graded-v1` to strict `separate-provider-v1` assertions**

Update fixtures/expectations across `baseline/{baseline,compare}.test.ts`, `results/scorecard.test.ts`,
`cli/verbs/{aggregate,decide,report,view}.test.ts`, `report/{html/render,markdown/render,prepare,previous}.test.ts`, and
`runs/{aggregate,configuration-reader,evalrun}.test.ts` so omitted-`grading` scored cards are tested as rejected (or
carry `separate-provider-v1` where testing non-grading behavior), and `GradingMethodMismatch` tests use synthetic method
labels (e.g. `"separate-provider-v1"` vs `"separate-provider-v2"` or `"self-graded-v1"` as a plain string) that compile
cleanly under narrowed `GradingMethod`.

**Step 4: Verify typecheck and all 26 affected and caller suites**

Run:
`npm run test:typecheck && node --test .github/tools/src/evals/results/comparison.test.ts .github/tools/src/evals/results/scorecard-parse.test.ts .github/tools/src/evals/results/scorecard.test.ts .github/tools/src/evals/baseline/card.test.ts .github/tools/src/evals/baseline/baseline.test.ts .github/tools/src/evals/baseline/compare.test.ts .github/tools/src/evals/cli/verbs/aggregate.test.ts .github/tools/src/evals/cli/verbs/decide.test.ts .github/tools/src/evals/cli/verbs/report.test.ts .github/tools/src/evals/cli/verbs/view.test.ts .github/tools/src/evals/report/html/render.test.ts .github/tools/src/evals/report/markdown/render.test.ts .github/tools/src/evals/report/prepare.test.ts .github/tools/src/evals/report/previous.test.ts .github/tools/src/evals/runs/aggregate.test.ts .github/tools/src/evals/runs/configuration-reader.test.ts .github/tools/src/evals/runs/evalrun.test.ts .github/tools/src/evals/cli/verbs/aggregate-print.test.ts .github/tools/src/evals/cli/verbs/queue-progress.test.ts .github/tools/src/evals/queue/attempt.test.ts .github/tools/src/evals/queue/execute.test.ts .github/tools/src/evals/queue/retry.test.ts .github/tools/src/evals/queue/run.test.ts .github/tools/src/evals/report/workspace-smoke.test.ts .github/tools/src/evals/packet/legacy-part1.test.ts .github/tools/src/evals/cycle/packets.test.ts`
Expected: PASS (0 failures).

</details>

---

### Task 7: Consolidate third-party notices, root docs, and `.github/tools/src/evals/` technical docs

**ID:** task-7 **Dependencies:** task-3, task-4, task-6 **Parallel group:** E **Tier:** Light **Role:** outcome
**Packet review:** no **Covers:** `spec.md Success Criteria 5`, `spec.md Success Criteria 6`, `spec.md Success Criteria 7`,
`spec.md Success Criteria 8`

**Target model:** `gemini-4-hydrogen`

**Effort:** `unbound`

**Fallbacks:** `none`

**Files:**

- Modify: `THIRD_PARTY_NOTICES.md`
- Modify: `docs/ARCHITECTURE.md`
- Modify: `docs/README.md`
- Modify: `AGENTS.md`
- Modify: `CONTRIBUTING.md`
- Modify: `.github/tools/README.md`
- Modify: `.github/evals/README.md`
- Modify: `.github/evals/skills/README.md`
- Modify: `.github/evals/workspace/README.md`
- Modify: `skills/README.md`
- Modify: `.github/tools/src/evals/README.md`
- Modify: `.github/tools/src/evals/CONTEXT.md`
- Modify: `.github/tools/src/evals/docs/README.md`
- Modify: `.github/tools/src/evals/docs/ARCHITECTURE.md`
- Modify: `.github/tools/src/evals/docs/CONTRACT.md`
- Modify: `.github/tools/src/evals/docs/ENGINE.md`
- Test: `.github/tools/src/evals/progress/readme.test.ts`, `.github/tools/src/evals/workspace/hooks-qualification.test.ts`,
  `npm run format:check`, `npm run plugin:validate`, `npm run test:evals`

**Acceptance Criteria:**

- [ ] Root `THIRD_PARTY_NOTICES.md` (`## The Go Authors — BSD-Style License`) records the Go 1.27.3 standard-library
  adaptations in `.github/tools/src/evals/{encoding,platform,storage}/` (Copyright 2024 The Go Authors).
- [ ] `docs/ARCHITECTURE.md`, `docs/README.md`, `AGENTS.md`, `CONTRIBUTING.md`, `.github/tools/README.md`,
  `.github/evals/{README,skills/README,workspace/README}.md`, and `skills/README.md` describe `.github/tools/src/evals/`
  as a first-class tools module (single root `npm ci --ignore-scripts`, `Node >=26.12.1`, `npm run test:evals`,
  `node .github/tools/src/evals/cli/main.ts`, `evals-ci.yml` and `evals-native.yml` in the layout tree, and the folded
  non-redundant engine principles from removed `CHARTER.md`).
- [ ] `.github/tools/src/evals/{README.md,CONTEXT.md,docs/{README,ARCHITECTURE,CONTRACT,ENGINE}.md}` contain zero
  separate-repo framing (`"consuming repository"`, `"this repository"` for evals alone, standalone `npm ci`), zero stale
  `src/testing/agentics-fixture/` or `compare-grades.ts` references, and reflect the removal of `self-graded-v1` and
  `Incomparable grading methods`.
- [ ] Repository grep outside `docs/specs/` finds zero occurrences of `.github/tools/evals/`,
  `src/testing/agentics-fixture/`, `compare-grades.ts`, `Incomparable grading methods`, or `needsAgenticsCheckout`.
- [ ] Full Outcome proof passes from repo root with `AGENTICS_CHECKOUT` unset: `npm ci --ignore-scripts`,
  `npm run format:check`, `npm run plugin:validate`, `npm run test:evals`, `evals check --json`, manifest `engines.node`
  check, and zero-match stale-reference grep all exit 0.

**Steps:**

<details>
<summary>Steps 1-5: check stale doc refs, fold notices and root docs, scrub engine docs, format, run Outcome proof</summary>

**Step 1: Run baseline stale-reference grep (red)**

Run:
`git grep -n "\.github/tools/evals\|agentics-fixture\|compare-grades\.ts\|Incomparable grading methods\|needsAgenticsCheckout" -- . ':!docs/specs/*'`
Expected: non-empty list of stale doc/README matches to clean up in Steps 2–3.

**Step 2: Merge third-party notice and update root canonical docs**

- `THIRD_PARTY_NOTICES.md`: add the Go 1.27.3 stdlib adaptation paragraph for
  `.github/tools/src/evals/{encoding,platform,storage}/` under `## The Go Authors — BSD-Style License`.
- `docs/ARCHITECTURE.md`: update layout tree (`src/evals/`, `evals-ci.yml`, `evals-native.yml`), fix Area boundaries
  sentence (both `tools` and `evals` live under `.github/`), note single-workspace `koffi`/`yaml` install, and fold
  trusted-auditor/no-paid-CI/native-workflow engine rules.
- `docs/README.md`, `AGENTS.md`, `CONTRIBUTING.md`, `.github/tools/README.md`, `.github/evals/README.md`,
  `.github/evals/skills/README.md`, `.github/evals/workspace/README.md`, `skills/README.md`: update CLI paths to
  `node .github/tools/src/evals/cli/main.ts`, update bundled fixtures path to `.github/tools/src/evals/fixtures/`, update
  Node prerequisite in `CONTRIBUTING.md` to `>=26.12.1`, drop standalone `npm ci --prefix .github/tools/evals`, document
  `npm run test:evals` and unified `node-test.ts`, and remove `self-graded-v1` wording.

**Step 3: Scrub separate-repo wording and update contract/engine docs under `.github/tools/src/evals/`**

Update `README.md`, `CONTEXT.md`, and `docs/{README,ARCHITECTURE,CONTRACT,ENGINE}.md` under `.github/tools/src/evals/`:
- Update all paths to `.github/tools/src/evals/` and `node .github/tools/src/evals/cli/main.ts`.
- Remove `CHARTER.md` link from `docs/README.md`, remove `src/testing/agentics-fixture/` reference from `README.md`,
  remove `compare-grades.ts` from `ENGINE.md`, and remove `self-graded-v1` + `Incomparable grading methods` from
  `CONTRACT.md`, `ENGINE.md`, and `CONTEXT.md` (documenting `separate-provider-v1` as sole valid `grading-method`, with
  observation/scoreless scorecards exempt).
- Keep all `progress/readme.test.ts` and `workspace/hooks-qualification.test.ts` pinned examples in `ENGINE.md` valid.

**Step 4: Format with Prettier and confirm zero stale references**

Run:
`npm run format && git grep -n "\.github/tools/evals\|agentics-fixture\|compare-grades\.ts\|Incomparable grading methods\|needsAgenticsCheckout" -- . ':!docs/specs/*'`
Expected: grep exits 1 (zero matches).

**Step 5: Run full Outcome proof (with `AGENTICS_CHECKOUT` unset)**

Run:
`npm ci --ignore-scripts && npm run format:check && npm run plugin:validate && npm run test:evals && node .github/tools/src/evals/cli/main.ts check --json && node -e "for (const p of ['package.json','.github/tools/package.json','.github/release/package.json']) if (JSON.parse(require('fs').readFileSync(p,'utf8')).engines.node !== '>=26.12.1') process.exit(1)"`
Expected: PASS (all commands exit 0; `plugin:validate` passes hooks, conformance including `eval-check`, typecheck,
`test:tools`, and `test:boundaries`; `test:evals` passes `check-tracked-javascript.ts` and the full eval engine suite).

</details>

---

## Acceptance Criteria

- [ ] `.github/tools/evals/` is removed; all engine sources, fixtures, scripts, and technical docs live flat under
  `.github/tools/src/evals/` inside the single `.github/tools` npm workspace.
- [ ] Full Outcome proof (`npm ci --ignore-scripts`, `npm run format:check`, `npm run plugin:validate`,
  `npm run test:evals`, `evals check --json`, `engines.node === ">=26.12.1"` check across all 3 manifests, and stale
  reference grep) exits 0 from a clean checkout with `AGENTICS_CHECKOUT` unset.
- [ ] `npm run test:tools`, `ci-test-shard.ts` (`validate.yml`/`validate-coverage.yml`), and `npm run plugin:validate`
  stay fast without executing `.github/tools/src/evals/**/*.test.ts`.
- [ ] `engines.node` is `>=26.12.1` across `package.json`, `.github/tools/package.json`, and
  `.github/release/package.json`, with `docs/adr/0026-the-install-path-is-typescript-on-node.md` and `CONTRIBUTING.md`
  updated.
- [ ] Tier 1 removals (nested configs, duplicate `node-test.ts`, stale `ci-areas.ts` prefixes, `needsAgenticsCheckout`)
  and Tier 2 removals (`self-graded-v1`, `Incomparable grading methods`, `scripts/compare-grades.ts`) are complete and
  covered by tests and updated docs, while active `packet/legacy.ts`, Windows Job `.ps1` helpers, `GradingMethodMismatch`
  plumbing, and `check-tracked-javascript.ts` continue passing.

## Constraints

- **Implementation targets:** Planning driver: Antigravity (`gemini-4-neon`, effort `unbound` — `invoke_subagent` exposes
  no per-dispatch effort parameter; `Model` aliases `flash_lite`/`flash`/`pro` map to `gemini-4-hydrogen`/
  `gemini-4-neon`/`gemini-4-carbon`). No user pins; fallbacks `none`.
- **Performance:** `npm run test:tools`, `ci-test-shard.ts`, and `npm run plugin:validate` must not run the ~8,000-test
  eval engine suite; `evals-native.yml` keeps Windows 3-shard concurrency capping
  (`AGENTICS_TEST_PROCESS_CONCURRENCY=2`).
- **Compatibility:** Logical bank fixture identifiers (`evals/fixtures/<skill>/<source>`), `.github/evals/` data layout,
  unpaired `evals cycle` (`buildLegacyBatch`), single-configuration `evals packet` (`buildLegacy`), paired
  `evals cycle --baseline none`, observation/scoreless scorecard `null` exemption, and `AGX_TEST_CONCURRENCY` (taking
  precedence over `AGENTICS_TEST_CONCURRENCY`) remain preserved.
- **Dependencies:** Exact pinned versions in `.github/tools/package.json` (`koffi` `3.4.1`, `yaml` `2.9.1`) and root
  `package.json` (`typescript` `7.0.2`, `@types/node` `26.6.11`, `prettier` `3.10.2`, `husky` `9.1.7`, `lint-staged`
  `17.7.0`, `@stryker-mutator/core` `10.1.1`, `@stryker-mutator/tap-runner` `10.1.1`); no new external dependencies.
- **Non-goals:** Changing `.github/evals/` data layout, rewriting active scenario or holdout banks, editing shipped
  skills or Go hooks, or running paid providers in CI.
- **Verification stop:** Release-blocking verification ends when the Outcome proof passes locally on the final branch
  (`task-7`), plus CI runs `validate.yml` and `evals-ci.yml` on the PR and the user/CI runs `evals-native.yml`
  (`os=both`) on Windows and macOS for the moved platform files.
- **Optional confidence work:** none.
- **User-environment effects:** none.
