# Intent: Integrate the eval engine as a first-class part of Agentics

- **Change:** Move the imported eval engine into `.github/tools/src/evals/` under the single `.github/tools` workspace,
  consolidate its documentation and governance into Agentics's canonical docs, raise `engines.node` to `>=26.12.1`, and
  remove dead and legacy code across both structural scaffolding and retired engine compatibility paths.
- **Why now:** Pull requests #126, #127, #129, and #130 brought the eval engine and eval data into this repository, but
  the engine still operates as an isolated nested npm package with duplicate lockfiles, separate-repo documentation, and
  legacy compatibility code left over from its history as a separate repository.
- **Out of scope:** Changing the eval data layout under `.github/evals/`, rewriting active skill scenario banks or
  holdouts, modifying shipped plugin skills or Go hooks, or adding automated paid-provider CI runs.
- **Risk:** Removing Tier 2 legacy paths or raising `engines.node` to `>=26.12.1` could break an active caller, test
  seam, or contributor setup if an actively used path or workflow pin is missed.
- **Source:** The conversation, following the merge of pull requests #126, #127, #129, and #130.

## Problem

Although the eval engine now lives inside `muehz/agentics`, it is still structured and documented as an external
repository dropped into `.github/tools/evals/`:

- **Duplicate package and tooling:** `.github/tools/evals/` sits outside root `package.json` `"workspaces"`, carrying
  its own `package.json`, `package-lock.json`, nested `node_modules/`, duplicate `tsconfig.json` (identical compiler
  options to `.github/tools/tsconfig.json`), duplicate `.prettierrc`/`.prettierignore`, duplicate
  `scripts/node-test.ts`, and a separate `npm ci` step in both local setup and CI.
- **Gaps in repository checks:** Root `npm run test:typecheck` and `npm run test:boundaries` only cover
  `.github/tools/src/**`, leaving `.github/tools/evals/` invisible to root typechecking and area-boundary enforcement.
- **Fragmented and stale documentation:** `.github/tools/evals/` retains standalone mini-repo documents (`CHARTER.md`,
  `CONTEXT.md`, `THIRD_PARTY_NOTICES.md`, `README.md`, `docs/ARCHITECTURE.md`, `docs/CONTRACT.md`, `docs/ENGINE.md`)
  that refer to Agentics as a separate consuming repository and still cite dropped items (PowerShell helpers removed in
  #129 and `src/testing/agentics-fixture/` deleted in #126). Meanwhile, root docs (`docs/ARCHITECTURE.md`,
  `docs/README.md`, `THIRD_PARTY_NOTICES.md`, `.github/tools/README.md`, `.github/evals/README.md`, `CONTRIBUTING.md`)
  still describe `.github/tools/evals/` as a standalone package with its own lockfile, omit `evals-ci.yml` and
  `evals-native.yml` from the repository layout, or retain stale `evals/` paths.
- **Accumulated dead and legacy code:** Both separate-repo scaffolding (such as `AGENTICS_CHECKOUT` skip gates,
  duplicate launchers, and pre-move `evals/` fallbacks in `.github/tools/src/scripts/ci-areas.ts`) and retired engine
  compatibility paths (such as `self-graded-v1` scorecard handling, V1 digest paths, and offline helper scripts) remain
  in the codebase.

## Outcome

The eval engine is treated and maintained as an ordinary, first-class module of `.github/tools`:

- **Single workspace and dependency graph:** Engine sources live under `.github/tools/src/evals/` (with bundled skill
  fixtures kept beside the engine so trusted-auditor resolution stays intact), installed via a single root
  `npm ci --ignore-scripts` with `koffi` declared in `.github/tools/package.json` and no nested `package-lock.json` or
  nested `node_modules/`.
- **Unified static checks, targeted test suites:** Root `typecheck`, `format:check`, and `test:boundaries` cover the
  eval engine automatically; `test:tools` and `plugin:validate` stay fast while `test:evals`, `evals-ci.yml`, and
  `evals-native.yml` run the eval engine suite without a second `npm ci`.
- **Cohesive, single-repo documentation:** Repo-level notices, architecture layout, workflows, and contributor
  instructions live in Agentics's canonical docs with zero separate-repo framing or stale references; focused engine
  technical references (`ENGINE.md`, `CONTRACT.md`, module map, glossary) live beside the engine and match the current
  code.
- **Clean, pruned codebase:** Dead separate-repo scaffolding (Tier 1) and verified retired compatibility paths (Tier 2)
  are removed, with `CONTRACT.md` updated to reflect the pruned surface, and `engines.node` is consistently `>=26.12.1`
  across root and `.github/tools`.

## Affected users and systems

- **Agentics maintainers and contributors:** Use a single root `npm ci --ignore-scripts` on Node `>=26.12.1`, run eval
  CLI commands from `.github/tools/src/evals/src/cli/main.ts` (or updated entry path defined in spec), and read unified
  repo documentation.
- **Conformance and validation tooling:** `.github/tools/src/conformance/` (`eval-check` family),
  `.github/tools/src/boundaries/`, `.github/tools/src/plugin/`, `.github/tools/src/scripts/ci-areas.ts`, and
  `.github/tools/package.json`.
- **CI workflows:** `.github/workflows/evals-ci.yml`, `.github/workflows/evals-native.yml`, and
  `.github/workflows/validate.yml` (via shared `typecheck`, `format:check`, and `boundaries`).
- **Repository documentation and notices:** `AGENTS.md`, `CONTRIBUTING.md`, `THIRD_PARTY_NOTICES.md`,
  `docs/ARCHITECTURE.md`, `docs/CHARTER.md`, `docs/README.md`, `.github/tools/README.md`, `.github/evals/README.md`, and
  the engine docs.

## Constraints

- **Trusted auditor boundary preserved:** Conformance must continue resolving the eval engine and its staged bundled
  fixtures from the trusted auditor checkout (by module location), never from `--repo`.
- **No build step, erasable TypeScript:** Engine sources continue running directly under Node type-stripping with
  erasable TypeScript syntax and pinned dependencies (`yaml`, `koffi`).
- **Fast `plugin:validate` preserved:** Integrating the eval engine into `.github/tools/src/evals/` must not pull the
  ~8,000-test eval engine suite into `npm run test:tools` or `npm run plugin:validate`.
- **Public repository hygiene:** Keep secrets, private paths, and retired private-repo names out of all code, docs, and
  tests; follow `AGENTS.md` validation rules (`npm run plugin:validate`, `evals-ci.yml`, and `evals-native.yml` for any
  platform-code touches).
- **No paid provider calls in CI:** CI continues verifying types, formatting, boundaries, and deterministic/shim tests
  without invoking paid model providers.
- **No accidental breakage of active eval workflows:** Any Tier 2 legacy removal must verify that no active verb,
  conformance rule, or `.github/evals/skills.yaml` entry depends on it, and must update `CONTRACT.md` in the same
  change.

## Decisions

- **Q1 (Package and directory layout — user accepted recommendation):** Move the eval engine into
  `.github/tools/src/evals/` under the single `.github/tools` workspace, removing the nested `package.json`,
  `package-lock.json`, `tsconfig.json`, `.prettierrc`, `.prettierignore`, and `node_modules/`, and adding `koffi` to
  `.github/tools/package.json`.
- **Q2 (Bundled skill eval fixtures — user accepted recommendation):** Keep bundled skill eval fixtures beside the
  engine under `.github/tools/` so the trusted-auditor checkout boundary remains self-contained.
- **Q3 (Documentation and governance consolidation — user accepted recommendation):** Fold repo-level documentation
  (third-party notices, charter principles, architecture layout, workflow inventory, contributor setup) into Agentics's
  canonical root docs, keep focused technical engine references beside the engine, and scrub all separate-repo framing
  and stale references.
- **Q4 (Tests and CI workflow integration — user accepted recommendation):** Keep `evals-ci.yml` and `evals-native.yml`
  as dedicated path-filtered workflows (removing their duplicate `npm ci` step) and keep `test:evals` separate from
  `test:tools`/`plugin:validate`, while unifying `typecheck`, `format:check`, and `test:boundaries` into the single root
  and `.github/tools` pass.
- **Q5 & Q6 (Behavioral scope and dead/legacy code pass — user expanded scope and selected Tier 1 + Tier 2):** Include a
  dead/legacy code pass covering both Tier 1 (dead scaffolding, duplicate scripts, stale `AGENTICS_CHECKOUT` skips,
  stale pre-move path fallbacks, obsolete doc references) and Tier 2 (retired behavioral/compatibility paths inside the
  eval engine, with matching `CONTRACT.md` updates).
- **Q7 (Unified `engines.node` constraint — user selected Node `>=26.12.1`):** Raise `engines.node` in root
  `package.json` and `.github/tools/package.json` (and matching contributor/prerequisite docs) to `>=26.12.1`
  everywhere.
- **Challenge record:**
  1. Target `intent.md`, examining direction across package/directory layout, bundled fixture ownership, documentation and
     governance consolidation, CI/test integration, dead/legacy code depth, and `engines.node` constraints.
  2. 2026-12-15, 2 rounds asked and answered, Q1 to Q7.
  3. Resolutions: Q1 move engine to `.github/tools/src/evals/` (user accepted recommendation); Q2 keep bundled fixtures
     beside engine (user accepted recommendation); Q3 fold repo-level docs into canonical root docs and keep focused
     engine docs beside code (user accepted recommendation); Q4 keep `evals-ci.yml`/`evals-native.yml` and `test:evals`
     separate while unifying `typecheck`/`format:check`/`test:boundaries` (user accepted recommendation); Q5 & Q6
     include dead/legacy code pass covering both Tier 1 scaffolding and Tier 2 retired compatibility paths with
     `CONTRACT.md` updates (user expanded scope and chose Tier 2 option); Q7 raise root and `.github/tools`
     `engines.node` to `>=26.12.1` everywhere (user chose Node `>=26.12.1` option).
  4. Remaining questions: 3 downstream specification items listed under `## Open questions` (all owned by `spec draft`;
     zero direction blockers).
  5. Concerns weighed and set aside: (a) pulling ~8,000 eval tests into `plugin:validate` — `resolved-by-answer` (Q4 keeps
     `test:tools` and `test:evals` separate); (b) breaking trusted-auditor fixture isolation by moving fixtures into
     `.github/evals/` — `resolved-by-answer` (Q2 keeps fixtures beside the engine); (c) dropping Node 22/24 support in
     `.github/tools` — `resolved-by-answer` (Q7 explicitly standardizes on `>=26.12.1`, matching CI's pinned `26.12.1`).
- **Next owner (assistant routing judgment):** spec — define the exact directory and entry-point layout under
  `.github/tools/src/evals/`, the verified Tier 1 and Tier 2 dead/legacy removal inventory and `CONTRACT.md` updates, the
  documentation consolidation map, the `test:tools`/`test:evals` and workflow updates, and the verification plan.

## Open questions

- **Tier 2 legacy removal inventory and contract updates** (`downstream`, owner: `spec draft`): Audit each candidate
  compatibility path (`self-graded-v1` scorecard handling, V1 digest diagnostics, `scripts/compare-grades.ts`,
  `scripts/check-tracked-javascript.ts`, and `src/packet/legacy.ts`, noting that `buildLegacy` is still called by
  `evals cycle --baseline none` and `evals packet`) to confirm which ones are genuinely retired vs actively used, and
  specify the exact `CONTRACT.md` updates.
- **Documentation consolidation map and entry-point path** (`downstream`, owner: `spec draft`): Define the exact
  destination of each file currently under `.github/tools/evals/` (`docs/`, `CONTEXT.md`, `README.md`,
  `THIRD_PARTY_NOTICES.md`, `scripts/`, `fixtures/`) and confirm the canonical CLI path under
  `.github/tools/src/evals/`.
- **Node `>=26.12.1` alignment across checks and docs** (`downstream`, owner: `spec draft`): Identify every workflow,
  conformance check, `plugin/floor.ts` test, and contributor doc referencing the old `^22.23.5 || ^24.22.3 || >=26.12.1`
  range so all move cleanly to `>=26.12.1`.
