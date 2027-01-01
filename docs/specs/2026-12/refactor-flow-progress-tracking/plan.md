---
derived-from: [spec.md]
---

# Plan: Replace state.tsv and agx flow with a lightweight transition engine and native progress tracking

> **For execution:** Use the `execute` skill. It implements tasks one at a time and parallelizes verified-independent
> groups.

**Goal:** Replace `state.tsv` and `agx flow log` with the five-verb `agx flow` transition engine, clone-local approved
snapshots, Git branch config bindings, `plan.md`/`brief.md` task checkboxes, sanitized `--for <tool>` native tracker
outputs, a `SessionStart` flow hint, and updated skills, conformance rules, eval fixtures, docs/ADR inbound links, and
active eval banks so the full build, hook, conformance, eval, and formatting suites exit `0` and updated behavioral
skill evals pass cleanly.

**Why now:** 3,721 rows across 14 `state.tsv` files are backed by 81 Go files (8,928 non-test lines) and ~166 KB of
flow/projection skill references that overload floor models and fight native harness trackers.

**Biggest risk:** Migrating the Go runtime, skills, conformance rules, docs/ADR inbound links, eval workspace stager,
and active eval banks together without a dual compatibility shim could break cross-surface validation or introduce
approval/locking gaps; caught by real multi-worktree Go concurrency/SQLite/crash tests, negative conformance tests,
and the full end-to-end `build-all` + `verify` + `plugin:validate` + `test:evals` + behavioral eval gate.

**Size:** 12 tasks (12 outcome, 0 support) in 8 parallel groups, with the skeleton path `task-1` to `task-11` (joining
`task-9`, `task-10`, and `task-12` ahead of `task-11`).

**Outcome proof:** Run
`make -C hooks/go build-all && make -C hooks/go verify && npm run test:hooks && npm run plugin:validate && npm run test:evals && npm run format:check`
(observing exit `0`, all six Go binaries matching `hooks/BUILD-SHA256SUMS`, zero diff via `git diff --exit-code`
against `<base-ref>..HEAD` and `HEAD` on `hooks/SHA256SUMS`, `hooks/go/go.mod`, and all six plugin/marketplace
manifests, zero Go/TS test failures, zero unexpected skips, and zero formatting diffs), plus release-blocking behavioral
skill eval cycles (`evals cycle --baseline <main-snapshot-dir>` with `evals decide` reaching `verdict: keep` — running a
confirmation cycle on `run again` and revising/rerunning on `revert` or non-`passing` current classifications) and
workspace smoke runs (`evals workspace` inspected via `evals report` confirming `outcome: complete`, passing checks, and
passing scorecards) executed by the maintainer/user with provider credentials before ticking `task-11`, followed by
maintainer-only `evals stamp` from each `decide`-printed `stamp from:` directory and final
`npm run plugin:validate && npm run format:check` on the stamped tree (reported in PR `## Verification`).

**Skeleton path:** `task-1` → `task-2` → `task-3` → `task-4` → `task-5` → (`task-6`, `task-7`, `task-8`) → (`task-9`,
`task-10`, `task-12`) → `task-11`. Zero support tasks run before the skeleton path completes.

**Dispatch surface:** T3 Code retains the approved Antigravity targets for unpinned Standard tasks. Use
`delegate_task` for Deep tasks (`codex`, `gpt-6.3-astra`, high), `task-4` (`claudeAgent`, `claude-opus-5-6`, high)
and `task-12` (`claudeAgent`, `claude-sonnet-5-6`, medium).

**Scope:**

- **In scope:** Go `internal/flow` rewrite (including replacement `FuzzFlowParse` target), `cmd/hook` and `env_test.go`
  updates, binary rebuild, skill/reference migration, conformance/fuzz/script updates, declarative `WorkspaceSpec.flow`
  + sanitized capture + 6 fixture migrations, repository docs/guides/surface docs/ADR amendment banners, `.gitattributes`,
  `.github/evals/skills.yaml`, and active skill/workspace/consistency eval banks and bank tests.
- **Out of scope:** `command-guardian`, `release-guardian`, `secrets-guardian`, `PreToolUse` approval or edit-blocking
  hooks, `.github/evals/holdout/`, `hooks/SHA256SUMS`, the plugin/marketplace version fields, and historical archived
  `state.tsv` files.
- **Non-negotiables:** Zero external Go modules in `hooks/go/go.mod` (`area-go-require`), no dual `state.tsv`
  compatibility shim (Charter §12), `skill-file-size` (`24,000` B `SKILL.md`, `30,000` B references, `<8,000` B for
  `flow.md` and `native-plan-tracking.md`), `skill-repo-independence`, and strict holdout blinding (agents never open,
  list, search, read, format, or edit `.github/evals/holdout/`; repository-owned read-only gates `plugin:validate` and
  `format:check` run as blinded pass/fail checks per `AGENTS.md`, halting for maintainer-only external resolution if any
  diagnostic names `.github/evals/holdout/`).

## Task index

| ID      | Task                                                                    | Role    | Tier     | Target model      | Effort  | Dependencies                   | Parallel group |
| ------- | ----------------------------------------------------------------------- | ------- | -------- | ----------------- | ------- | ------------------------------ | -------------- |
| task-1  | Rewrite Go flow storage, locking, containment, bindings, and snapshots  | outcome | Deep     | gpt-6.3-astra     | high    | none                           | A              |
| task-2  | Implement Go task parser, transition engine, formatters, fuzz target, and CLI | outcome | Deep     | gpt-6.3-astra     | high    | task-1                         | B              |
| task-3  | Update Go hook entrypoint, SessionStart hint, and guard/conformance tests | outcome | Standard | gemini-4-neon     | unbound | task-2                         | C              |
| task-4  | Rebuild six static Go hook binaries and update BUILD-SHA256SUMS         | outcome | Light    | claude-opus-5-6   | high    | task-3                         | D              |
| task-5  | Author flow and native-tracking contracts, retire old refs, migrate routing | outcome | Deep     | gpt-6.3-astra     | high    | task-4                         | E              |
| task-6  | Migrate upstream planning skills (intent, spec, decompose)              | outcome | Standard | gemini-4-neon     | unbound | task-5                         | F              |
| task-7  | Migrate delivery skills (execute and gate)                              | outcome | Deep     | gpt-6.3-astra     | high    | task-5                         | F              |
| task-8  | Migrate remaining consumer skills and scaffold planning protection      | outcome | Standard | gemini-4-neon     | unbound | task-5                         | F              |
| task-9  | Update conformance families, fuzz scripts, scaffold tests, and .gitattributes | outcome | Deep     | gpt-6.3-astra     | high    | task-6, task-7, task-8         | G              |
| task-10 | Add declarative WorkspaceSpec.flow seeding, safe capture, and fixtures  | outcome | Deep     | gpt-6.3-astra     | high    | task-6, task-7, task-8         | G              |
| task-12 | Update repository docs, guides, surface docs, and ADR amendment banners | outcome | Standard | claude-sonnet-5-6 | medium  | task-6, task-7, task-8         | G              |
| task-11 | Migrate active eval banks, skills.yaml, bank tests, and run final gate  | outcome | Standard | gemini-4-neon     | unbound | task-9, task-10, task-12       | H              |

---

## Provenance

- **Challenged:** yes 2026-12-31
- **Result:** pass
- **Coverage:** 8 items, 0 uncovered, 0 partial, 0 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.2
- **Validated:** 2026-12-31 — rows 1-10 all run
- **Plan review:** READY — 0 critical, 0 important, 2 minor, 7 informational, rev 1, run 4 (unanimous independent
  council: Claude Opus 5.6 `READY` [0 critical, 0 important, 2 minor, 6 informational]; GPT 6.3 Astra `READY` [0
  critical, 0 important, 0 minor, 1 informational])
- **Review scope:** full plan (task-1 through task-12) against spec.md, intent.md, and ADR 0028
- **Plan review finding (presented):** `hooks/go/internal/conformance/flow_fixtures_test.go` runs in this PR's `hooks`
  CI shard (`hooks`/`skills` inputs in `.github/tools/src/scripts/ci-areas.ts`), while a later PR editing only
  `.github/tools` fixtures would skip the `hooks` shard unless `tools` is added to `SHARD_INPUTS` (`task-11` /
  `flow_fixtures_test.go`); seeding logic is mirrored between `stage.ts` and `flow_fixtures_test.go` with Step 5
  containerized workspace runs exercising `agx` directly on `stage.ts` output (`task-10`/`task-11`).
- **Proportionality:** pass — skeleton `task-1`→`task-11`, 0 tasks ahead of it (0 support); 12 outcome / 0 support
  tasks; signals fired: none

</details>

---

## Plan challenge

**Challenge record:**

1. Target artifact and scope reviewed: full 12-task implementation plan (`plan.md`) derived from approved `spec.md` (rev
   2, unanimous council READY with accepted threat-model mitigations `TM-02`–`TM-07`, `TM-09`), `intent.md`, and ADR
   0028, revised after Round 1 council review by Claude Opus 5.6 and GPT 6.3 Astra plus explicit user model pins.
2. Execution reference: 2026-12-31, 0 rounds asked (self-challenge plus Round 1 council review resolved every ordering,
   compilation, conformance, capture, and file-seam question against inspected repository code without open user
   decisions).
3. Resolutions:
    - **Independent-delivery test:** Single atomic increment (`## Tasks`, no slices) because `spec.md` and Charter §12
      forbid dual `state.tsv` compatibility shims and `plugin:validate` cross-checks Go binaries, skills, conformance
      rules, docs inbound links, and active eval banks together (source: `spec.md` Problem Statement, ADR 0028).
    - **`task-1` compile boundary:** Retaining and trimming `harness_test.go`, `main_test.go`, and `cost_test.go`,
      relocating `isDefaultBranch` (`lookup.go`), `resolvedPath` (`ledger.go`), and `storageCommitted`/`storageLocal`
      (`store.go`) alongside `runGit` and `gitText` in `git.go`/`binding.go` (while `splitTrimLines` stays in
      `repo.go`), and keeping a minimal `flow.go` stub (`Run` and `StartupSummary`) guarantees `hooks/go/internal/flow`
      and retained `repo*.go` tests compile and pass cleanly at the end of `task-1` before `task-2` implements the CLI
      and parser (source: inspected `hooks/go/internal/flow/{repo,git,lookup,ledger,store}.go` and
      `{harness,main,cost,repo,repo_native}_test.go`).
    - **Breaking the `task-11`/`task-12` `skill-inbound-anchor` deadlock:** Moving `task-12` (docs, guides, surface
      docs, and ADR amendment banners fixing inbound links to the 9 deleted skill references) into parallel Group G
      ahead of `task-11`'s final `npm run plugin:validate` gate makes `task-12` an `outcome` task by the removal test
      and prevents a guaranteed `skill-inbound-anchor` failure while preserving `task-12`'s stable ID for the user's
      explicit `claude-sonnet-5-6` pin (source: inspected `.github/tools/src/conformance/domains/skills/inbound-anchor.ts`
      and user model pin).
    - **Fuzz target and stack-base resolver continuity:** Replacing retired `FuzzFlowRows` (`ledger_fuzz_test.go` /
      `rows.go`) with `FuzzFlowParse` (`tasks_fuzz_test.go` / `tasks.go` in `task-2`) and updating `ci-fuzz.ts`,
      `ci-crashers.test.ts`, `ci-fuzz.test.ts`, `ci-platforms.test.ts`, and `ci-workflow.test.ts` (`task-9`) preserves
      CI fuzz coverage and real crasher-replay testing. Relocating `### The stack-base resolver` from deleted
      `plan-divergence-and-trail.md` into `skills/execute/references/wave-execution.md` (`task-7`) and pointing
      `.github/tools/src/conformance/testing/template-run.test.ts` there (`task-9`) preserves the resolver and its test.
    - **Sanitized eval capture and fixture compatibility:** Extending `snapshotRepoForCapture` (`git.ts`) to parse ONLY
      lexically validated `[branch "<name>"]` `agentics-flow` values in memory into `captureRepoDir`'s minimal safe
      `.git/config` while safely copying regular `.git/agentics/approved/` snapshots lets post-run workspace checks
      observe branch bindings and approvals without importing untrusted `.git/config`. Updating both `workspace.json`
      (adding `base` + `flow` manifest parsing in `schema.ts`) and incompatible fixture Markdown files keeps every
      bundled fixture valid under the new engine.
    - **Independent parallel verification and holdout blinding:** Scoping Prettier and retired-token checks strictly to
      each task's owned paths inside Groups F and G, deferring repo-wide `npm run test:typecheck` and whole-`skills/`
      scans to joined Group H (`task-11`), updating `.github/evals/skills.yaml` (`not-run` for all 13 edited `passing`
      skills), and running `npm run plugin:validate` opaquely without reading or formatting `.github/evals/holdout/`
      eliminates cross-task interference and preserves holdout blinding.
    - **User model pins:** The plan review covered Deep tasks on `gpt-6.3-astra` at high effort and `task-12` on
      `claude-sonnet-5-6` at medium effort. During execution the user pinned `task-4` to `claude-opus-5-6` at high
      effort. Unpinned Standard tasks retain `gemini-4-neon`.
4. Remaining questions: none.
5. Concerns weighed and set aside:
    - Splitting `task-1` (83 file entries, mostly deletions of retired `state.tsv` files), `task-7`, or `task-11` into
      extra sub-tasks was set aside because each represents one cohesive atomic compile/validation seam where partial
      deletions would leave broken intermediate trees; implementers run scoped edits in one focused turn per group.

## Approaches considered

**Architecture:** Replace the 81-file append-only `state.tsv` Go subsystem with a compact stdlib-only transition engine
under `hooks/go/internal/flow/` (retaining pure-Go `repo*.go` discovery and adding a replacement `FuzzFlowParse`
target), wire its `SessionStart` summary into `hooks/go/cmd/hook/startup.go` and `hosttest/env_test.go`, rebuild all six
static binaries, migrate all skill contracts to two `<8,000`-byte references (`flow.md` and `native-plan-tracking.md`),
update conformance/fuzz rules, eval fixture staging + sanitized capture, docs/ADR inbound links, and active eval banks
in one atomic increment. This plan dogfoods ADR 0028 and `spec.md` §4.1 by placing one canonical
`- [ ] Complete task-<N>` checkbox in each task preamble and using plain `- ` bullets for acceptance criteria.

**Tech Stack:** Go `1.27.4` (standard library only, `CGO_ENABLED=0`, zero `require`/`replace` directives in
`hooks/go/go.mod`), Git CLI, Node `>=26.13.1` (including built-in `node:sqlite`) / npm `>=12.2.2`, TypeScript `7.1.2`
(`node --test`), Prettier `3.10.3`.

**Existing tools checked:**

- **State persistence (`approved/<work-folder>/` + Git config):** Checked Git commit trailers/tags/notes/custom refs
  (agents commit freely so committed != approved; squash/rebase drops metadata), embedded SQLite (`area-go-require`
  bans third-party Go modules), and clone-local JSON event logs (recreates `state.tsv` schema complexity). Approved
  copies + `git config --local branch.<name>.agentics-flow` require zero schema and give free diffs (`ADR 0028`).
- **Cross-platform serialization (`Flock` / `LockFileEx`):** Checked `O_EXCL` PID/timestamp lockfiles (vulnerable to
  age-based live-lock stealing, Windows `OpenProcess` access-denied false negatives, and competing-reclaimer races) and
  third-party Go lock libraries (banned by `area-go-require`). OS-native kernel locks via stdlib `syscall.Flock` and
  `kernel32.dll` `LockFileEx` auto-release on crash with zero dependencies (`spec.md` §1.2).
- **Deterministic phase transition engine (`transition.go`):** Checked existing
  `hooks/go/internal/flow/{readiness,status}.go` (tightly coupled to 9-column `state.tsv` event replay and hash ledgers)
  and prompt-only skill routing without code guards (prone to floor-model drift and skipped approvals). Computing
  readiness directly from approved snapshots and task checkboxes eliminates stored-phase drift with minimal code.
- **Native tracker sync protocol (`format.go` `--for <tool>`):** Checked existing
  `skills/routing/references/native-plan-projection.md` (manual 6-statement prompt templates causing cross-plan SQL
  deletion bugs and ~28 KB of prompt overhead) and unguided host-native tracker calls (inconsistent scope headers and
  Antigravity >12-row truncation). Go-generated sanitized `--for <tool>` payloads keep host quirks in tested code.
- **Line delta diffing & Markdown parsing:** Checked invoking external `diff` (unavailable or inconsistent across
  Windows shells) and third-party Markdown/SQLite Go libraries (banned by `area-go-require`). Pure-Go line LCS and
  fenced-code-block-aware parsing match existing `hooks/go/internal/flow/repo.go` conventions.
- **Eval fixture flow seeding & safe capture (`WorkspaceSpec.flow` + `snapshotRepoForCapture`):** Checked committing
  `.git/` inside fixture trees (forbidden by `.github/tools/src/evals/workspace/stage.ts`) and copying subject
  `.git/config` verbatim into `captureRepoDir` (forbidden by `capture.ts` security isolation). Extending `WorkspaceSpec`
  for declarative seeding and allowlist-parsing only validated `branch.<name>.agentics-flow` entries in memory during
  capture preserves strict containment (`spec.md` §7.1).

**Independent-delivery test:** Fails (single atomic increment). `spec.md` and Charter §12 forbid dual `state.tsv`
compatibility shims, and `npm run plugin:validate` + `npm run test:evals` validate the Go binary, skills, conformance
rules, docs/ADR inbound links, fixtures, and active eval banks as one coupled unit; therefore this plan uses `## Tasks`
with no `## S<n>` slices.

## Dependency Graph

```mermaid
flowchart TD
    T1["task-1: Go storage, locks, bindings, snapshots"]
    T2["task-2: Go parser, transitions, --for, fuzz, CLI"]
    T3["task-3: cmd/hook, startup hint, env/guard tests"]
    T4["task-4: Rebuild 6 binaries + BUILD-SHA256SUMS"]
    T5["task-5: flow.md, native-plan-tracking.md, routing"]
    T6["task-6: intent, spec, decompose skills"]
    T7["task-7: execute and gate skills"]
    T8["task-8: remaining skills + git + scaffold gitignore"]
    T9["task-9: Conformance, fuzz scripts, .gitattributes"]
    T10["task-10: WorkspaceSpec.flow, capture, 6 fixtures"]
    T12["task-12: Docs, guides, surface docs, ADR banners"]
    T11["task-11: Active evals, skills.yaml, final gate"]

    T1 --> T2 --> T3 --> T4 --> T5
    T5 --> T6
    T5 --> T7
    T5 --> T8
    T6 --> T9
    T7 --> T9
    T8 --> T9
    T6 --> T10
    T7 --> T10
    T8 --> T10
    T6 --> T12
    T7 --> T12
    T8 --> T12
    T9 --> T11
    T10 --> T11
    T12 --> T11
```

## Parallel Groups

| Group | Tasks                   | Can run concurrently because...                                                                                    |
| ----- | ----------------------- | ------------------------------------------------------------------------------------------------------------------ |
| A     | task-1                  | Foundation Go storage, lock, binding, and snapshot modules; trims harness/helpers and deletes retired Go files     |
| B     | task-2                  | Builds parser, transition engine, `--for` formatters, `FuzzFlowParse`, and CLI on top of `task-1` primitives       |
| C     | task-3                  | Wires `cmd/hook` (`main.go`, `startup.go`), `hosttest/env_test.go`, and guard/conformance tests against `task-2`   |
| D     | task-4                  | Cross-compiles all 6 static binaries + `bin/agx.exe` and `hooks/BUILD-SHA256SUMS` from finalized Go source         |
| E     | task-5                  | Authors new canonical contracts (`flow.md`, `native-plan-tracking.md`), deletes 9 retired refs, migrates `routing` |
| F     | task-6, task-7, task-8  | Strictly disjoint skill directories; scoped Prettier/token checks only; zero shared files                          |
| G     | task-9, task-10, task-12 | Disjoint trees (`conformance/`+`scripts/`+`.gitattributes` vs `evals/` vs `docs/`+`hooks/*.md`+root docs); scoped tests |
| H     | task-11                 | Joined final wave: `.github/evals/skills.yaml`, active banks, bank tests, workspace typecheck, and Outcome proof   |

## Risk Notes

| Risk                                                                           | Impact | Mitigation                                                                                                                                                                                               |
| ------------------------------------------------------------------------------ | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Retaining `repo*.go` breaks when deleting retired `internal/flow/*.go` files   | H      | Retain and trim `harness_test.go`, `main_test.go`, and `cost_test.go`, relocate `isDefaultBranch`, `resolvedPath`, `storageCommitted`, `storageLocal` beside `runGit`/`gitText`, keep a compiling `flow.go` stub in `task-1`, and verify `go test -C hooks/go ./internal/flow/...` before `task-2`; recover via `git checkout -- hooks/go/internal/flow/`. |
| Windows `LockFileEx` or atomic `os.Rename` flakes under concurrent worktrees   | H      | Follow `repo_windows.go`'s `syscall.NewLazyDLL("kernel32.dll")` pattern, acquire `bindings.lock` before reading bindings and taking `<folder>.lock`, keep lockfiles never-unlinked, retry `os.Rename` on sharing violations, and run real multi-worktree CLI concurrency tests in `task-1`/`task-2` plus CI Linux/macOS/Windows matrix verification; recover a wedged test lock by killing the test subprocess (kernel auto-releases). |
| Broken inbound links or stale `skills.yaml` digests block `plugin:validate`    | H      | Run `task-12` (fixing inbound links in docs/guides/surfaces/ADRs) in Group G before `task-11`, update `.github/evals/skills.yaml` (`not-run` on all 13 edited `passing` skills) in `task-11`, and scan every owned directory including untracked files via `node -e`; recover by updating the reported link or YAML entry and re-running `plugin:validate`. |
| Accidental edit to `hooks/SHA256SUMS`, plugin versions, or `.github/evals/holdout/` | H      | Check all six plugin/marketplace manifests plus `hooks/SHA256SUMS` and `hooks/go/go.mod` via `git diff --exit-code` against `<base-ref>..HEAD` and `HEAD` in `task-4` and `task-11`; use strictly scoped `npx prettier --write <owned paths>` (never repo-wide `npm run format`); agents never open, list, search, read, or edit `.github/evals/holdout/`, and if repository-owned read-only gates (`plugin:validate`, `format:check`, `index.test.ts`) emit any holdout diagnostic, halt immediately for blinded maintainer-only external resolution; recover accidental edits via `git checkout -- <path>`. |
| SQLite `--for sql`, `WorkspaceSpec.flow`, or safe capture regression           | H      | Execute generated SQL directly in pinned Node `node:sqlite` (`PRAGMA foreign_keys = ON`, failing if unavailable) covering prefix/underscore/case/backslash/sibling-slice/collision/control-char cases in `task-2`, and add negative traversal and untrusted `.git/config` rejection tests in `task-10`; recover by patching formatter/validator/capture and re-running targeted suites. |

## Divergences

- **2026-12-31, execute wave 2, task-2 files** — In `hooks/go/internal/flow/`, the CLI also needed changes to
  `binding.go`, `git.go`, `snapshot.go` and `snapshot_test.go` for consistent branch lookup, batch validation and
  repeatable normalization. `repo.go` now reuses native discovery for the startup hint after tests measured two Git
  processes on a feature branch and three in a linked worktree with local storage. `startup_test.go` covers
  `extensions.worktreeConfig` in linked worktrees. The CLI retains its Git fallback.
- **2026-12-31, execute wave 3, task-3 files** — The hook test that reads five live skill examples
  (`internal/hooks/flow_logging_test.go`) moves to task 9, after those skills migrate. The posture, guard fixture,
  launcher and fetch tests needed no changes. The full Linux hook suite used a temporary rebuild because the build
  record belongs to task 4.
- **2026-12-31, execute wave 6, task-6 files** — Slicing, the policy contract, the plan reviewer prompt and skim rules
  also described the former approval path. They now use the same approval sequence for every intent, including older
  five-section documents. CLI checks confirmed both missing approvals block their downstream phases.
- **2026-12-31, execute wave 6, task-7 files** — Both execution reviewer prompts, Gate's mode detection and the change
  and release indexes also needed updated references. Brief completion uses the task ID the CLI reports.
- **2026-12-31, execute wave 6, task-8 files** — The Spec review instructions in `review/references/axes/spec-axis.md`
  now account for briefs and open divergences. After removing the tracker step, `review/references/security/security-principles.md`
  needed a reference to the current PR checks in place of the old step number. Both scaffold scripts work with the
  new template unchanged. `forging-agents.md` needed no edits.
- **2027-01-01, execute wave 7, task-9 files** — The test runner and its test referenced a deleted test. The question
  format fixtures also pin shared consumers. The shared contract check exposed three missing links in Execute, Arena
  and Gate. They now point to the common task display rules. The provider test deferred from task 3 runs against the
  migrated skills.
- **2027-01-01, execute wave 7, task-12 files** — The guide index and operations page already describe the current
  behavior. Both passed the link and terminology checks without edits.
- **2027-01-01, execute, Go size estimate** — The flow package has 4,328 non-test Go lines, down from 8,928.
  Excluding `repo*.go`, it has 2,630 lines against the design estimate of 500–800. The implementation includes native
  locks, atomic writes, path checks, Markdown parsing, snapshot comparison and all five tracker formats. The two
  skill references are 7,702 and 7,567 bytes, each within the 8,000-byte limit.
- **2027-01-01, integration, Gate examples** — The skill compatibility sweep found two outdated fingerprints in
  `hooks/go/internal/skillcompat/testdata/known-denials.tsv`. The examples now preserve the new planning files and
  exclude historical TSVs when staging. Windows and Linux reported the same `command_parse_limit` verdicts for the
  edited examples. Only their test fingerprints changed.
- **2027-01-01, execute wave 8, task-11 dispatch** — The user restarted the interrupted Gemini Neon implementation
  on GPT-6.3 Astra at high effort. The second run continued from the shared checkout. Both runs covered only the
  deterministic work.
- **2027-01-01, execute wave 8, task-11 files** — Gate now retains the pinned same-commit review wording, and the
  execute conformance baseline drops a resolved cross-reference exception. The tidy workspace seeds a tracked
  `divergences.md` so its preservation check can detect a move or edit. The changed routing boundaries also required
  trigger updates for decompose, spec and gate. The Git and principles banks have no assertions about the retired
  tracking behavior.

## Documentation impact

| Doc                                                 | Affected by | Change needed                                                                        |
| --------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------ |
| `docs/ARCHITECTURE.md`                              | task-12     | Replace `state.tsv` / 7-arg `flow` description and retired skill links with ADR 0028 |
| `docs/AISDLC.md`                                    | task-12     | Update stage-gating, approval, and native progress tracking workflow overview        |
| `docs/guide/02-routing.md`                          | task-12     | Update routing orientation (`agx flow`) and sequential approval/small-fix flow       |
| `docs/guide/03-plan.md`                             | task-12     | Retire routine combined `spec`+`plan` approval wording; document sequential approvals |
| `docs/guide/07-hooks.md`                            | task-12     | Document one-line `SessionStart` `Flow:` hint and safety-only `PreToolUse` posture   |
| `docs/guide/README.md`                              | task-12     | Remove `state.tsv` references in guide index                                         |
| `docs/guide/side-operate.md`                        | task-12     | Remove `state.tsv` / `flow log` mentions in operational guide                        |
| `docs/guide/side-understand.md`                     | task-12     | Replace `state.tsv` inspection with `agx flow` and `git config` binding lookup       |
| `docs/surfaces/antigravity.md`                      | task-12     | Document `--for update_steps` 12-row cap, `SessionStart` `Flow:` hint, fix ref links |
| `docs/surfaces/codex.md`                            | task-12     | Document `--for update_plan`, `.git/` write cadence under `:workspace`, fix ref links |
| `docs/surfaces/copilot-cli.md`                      | task-12     | Document plan-scoped `--for sql`, `update_todo` fallback, retired fleet rule, links  |
| `hooks/README.md`                                   | task-12     | Update `agx flow` CLI overview and `SessionStart` hint notes                         |
| `hooks/REFERENCE.md`                                | task-12     | Replace `agx flow` v2 command/ledger reference and retired skill links with 5 verbs  |
| `hooks/go/verification.md`                          | task-12     | Update Go flow test/verification and `FuzzFlowParse` replay instructions             |
| `CONTEXT.md`                                        | task-12     | Update active architecture summary to ADR 0028 transition engine                     |
| `CONTRIBUTING.md`                                   | task-12     | Replace `state.tsv` / `flow-state` conformance, workflow notes, and retired links    |
| `THIRD_PARTY_NOTICES.md`                            | task-12     | Update any retired flow reference paths/links if cited                               |
| `docs/adr/0008` through `0023` (12 amended records) | task-12     | Add concise `Amended by [0028]` / `Superseded ... by [0028]` banners; fix dead links |

---

## Tasks

### Task 1: Rewrite Go flow storage, locking, containment, bindings, and snapshots

- [x] Complete task-1

**ID:** task-1 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes —
touches trust-boundary path containment, OS-native locking, snapshot atomicity, and `TM-04`/`TM-07` hardening **Covers:**
spec.md Success Criteria 1, 3, 4, 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/flow/lock.go`
- Create: `hooks/go/internal/flow/lock_unix.go`
- Create: `hooks/go/internal/flow/lock_windows.go`
- Create: `hooks/go/internal/flow/binding.go`
- Create: `hooks/go/internal/flow/snapshot.go`
- Create: `hooks/go/internal/flow/lock_test.go`
- Create: `hooks/go/internal/flow/binding_test.go`
- Create: `hooks/go/internal/flow/snapshot_test.go`
- Modify: `hooks/go/internal/flow/doc.go`
- Modify: `hooks/go/internal/flow/flow.go`
- Modify: `hooks/go/internal/flow/git.go`
- Modify: `hooks/go/internal/flow/harness_test.go`
- Modify: `hooks/go/internal/flow/main_test.go`
- Modify: `hooks/go/internal/flow/cost_test.go`
- Modify: `hooks/go/internal/flow/repo_test.go`
- Modify: `hooks/go/internal/flow/repo_native_test.go`
- Delete: `hooks/go/internal/flow/artifact.go`
- Delete: `hooks/go/internal/flow/audit.go`
- Delete: `hooks/go/internal/flow/bind.go`
- Delete: `hooks/go/internal/flow/cells.go`
- Delete: `hooks/go/internal/flow/close.go`
- Delete: `hooks/go/internal/flow/closedcache.go`
- Delete: `hooks/go/internal/flow/commits.go`
- Delete: `hooks/go/internal/flow/entries.go`
- Delete: `hooks/go/internal/flow/evidence.go`
- Delete: `hooks/go/internal/flow/hash.go`
- Delete: `hooks/go/internal/flow/ledger.go`
- Delete: `hooks/go/internal/flow/located.go`
- Delete: `hooks/go/internal/flow/log.go`
- Delete: `hooks/go/internal/flow/lookup.go`
- Delete: `hooks/go/internal/flow/operands.go`
- Delete: `hooks/go/internal/flow/path.go`
- Delete: `hooks/go/internal/flow/planscope.go`
- Delete: `hooks/go/internal/flow/pointer.go`
- Delete: `hooks/go/internal/flow/readiness.go`
- Delete: `hooks/go/internal/flow/rows.go`
- Delete: `hooks/go/internal/flow/state.go`
- Delete: `hooks/go/internal/flow/status.go`
- Delete: `hooks/go/internal/flow/store.go`
- Delete: `hooks/go/internal/flow/trail.go`
- Delete: `hooks/go/internal/flow/usage.go`
- Delete: `hooks/go/internal/flow/where.go`
- Delete: `hooks/go/internal/flow/approval_model_test.go`
- Delete: `hooks/go/internal/flow/artifact_test.go`
- Delete: `hooks/go/internal/flow/audit_e2e_test.go`
- Delete: `hooks/go/internal/flow/audit_test.go`
- Delete: `hooks/go/internal/flow/bind_test.go`
- Delete: `hooks/go/internal/flow/cells_test.go`
- Delete: `hooks/go/internal/flow/commits_test.go`
- Delete: `hooks/go/internal/flow/contract_evidence_test.go`
- Delete: `hooks/go/internal/flow/contract_exclusion_test.go`
- Delete: `hooks/go/internal/flow/contract_forms_test.go`
- Delete: `hooks/go/internal/flow/contract_invalid_test.go`
- Delete: `hooks/go/internal/flow/contract_operands_test.go`
- Delete: `hooks/go/internal/flow/contract_outcome_test.go`
- Delete: `hooks/go/internal/flow/contract_resolve_test.go`
- Delete: `hooks/go/internal/flow/contract_table_test.go`
- Delete: `hooks/go/internal/flow/entries_test.go`
- Delete: `hooks/go/internal/flow/evidence_test.go`
- Delete: `hooks/go/internal/flow/flow_handoff_test.go`
- Delete: `hooks/go/internal/flow/flow_test.go`
- Delete: `hooks/go/internal/flow/harness_path_portability_test.go`
- Delete: `hooks/go/internal/flow/hash_test.go`
- Delete: `hooks/go/internal/flow/history_property_test.go`
- Delete: `hooks/go/internal/flow/ledger_fuzz_test.go`
- Delete: `hooks/go/internal/flow/ledger_test.go`
- Delete: `hooks/go/internal/flow/ledger_worktrees_test.go`
- Delete: `hooks/go/internal/flow/located_test.go`
- Delete: `hooks/go/internal/flow/log_test.go`
- Delete: `hooks/go/internal/flow/lookup_test.go`
- Delete: `hooks/go/internal/flow/mutation_limits_other_test.go`
- Delete: `hooks/go/internal/flow/mutation_limits_unix_test.go`
- Delete: `hooks/go/internal/flow/mutation_test.go`
- Delete: `hooks/go/internal/flow/operands_doc_test.go`
- Delete: `hooks/go/internal/flow/perf_regression_test.go`
- Delete: `hooks/go/internal/flow/planscope_test.go`
- Delete: `hooks/go/internal/flow/readiness_test.go`
- Delete: `hooks/go/internal/flow/rows_test.go`
- Delete: `hooks/go/internal/flow/state_portability_test.go`
- Delete: `hooks/go/internal/flow/state_test.go`
- Delete: `hooks/go/internal/flow/status_test.go`
- Delete: `hooks/go/internal/flow/trail_test.go`
- Delete: `hooks/go/internal/flow/where_test.go`

**Acceptance Criteria:**

- `hooks/go/internal/flow/` contains zero references to `state.tsv`, `ledger.tsv`, `closed.tsv`, or
  `unassigned/state.tsv`, retains `repo.go`, `repo_unix.go`, `repo_windows.go`, `harness_test.go`, `main_test.go`, and
  `cost_test.go` (trimmed to non-`state.tsv` helpers), and keeps `hooks/go/go.mod` free of `require`/`replace`.
- Lexical and physical containment rejects invalid characters (`#`, `\`, whitespace, control chars), `.`/`..`/`.git`,
  symlinks/junctions below `<repo-root>` or `<git-common-dir>`, escapes outside `<repo-root>` (`committed`) or
  `<git-common-dir>/agentics/work` (`local`), and dual-store conflicts with exit `2`.
- Two-level OS-native locking acquires `bindings.lock` first, reads and validates the branch binding while holding
  `bindings.lock`, then acquires `<sha256(lowercase(work-folder))>.lock` using `syscall.Flock` (Unix) and `kernel32.dll`
  `LockFileEx` (Windows), never unlinks lockfiles, auto-releases on crash, enforces POSIX `0700`/`0600` (tightening
  upgraded `agentics/`/`work/` dirs via `os.Chmod`), and verifies Windows ownership via `pathOwnedByCurrentUser`
  (tested with injectable ownership hook).
- `binding.go` handles `branch.<name>.agentics-flow`, default-branch/detached refusal, active `refs/heads/*`
  slice-collision scans (including `git branch -c` duplicate branches), case-folded Windows/macOS collision detection,
  re-validation under lock after a concurrent close/rebind, and non-recursive `close --discard` (deleting direct
  snapshot files first, stopping cleanly at non-empty dirs before unsetting the binding, and succeeding on retry after
  an interrupted discard).
- `snapshot.go` implements fenced-code-block-aware normalization (with `brief.md` preamble status-line + blank-line
  absorption and `## Divergences` exclusion), pure-Go LCS `+A -D` diffs, `startup.go`-equivalent PowerShell curly-quote
  / POSIX `diff:` quoting with `%q` fallback on control chars AND invalid UTF-8 bytes, `spec.superseded.md`
  rename-before-write, first-approval-only `plan.md` retention, and simulated post-target batch pre-validation.
- `go test -C hooks/go -v ./internal/flow/...` passes on the current host (exit `0`, zero failures); OS-specific Unix
  `syscall.Flock`/POSIX `0700`/`0600` vs Windows `LockFileEx`/`pathOwnedByCurrentUser` coverage runs across Linux,
  macOS, and Windows in CI `validate.yml` platform jobs.

**Steps:**

<details>
<summary>Steps 1-4: Delete legacy flow files, build storage/locks/bindings/snapshots, test</summary>

**Step 1: Write failing tests for locks, containment, bindings, and snapshots**

Create `lock_test.go`, `binding_test.go`, and `snapshot_test.go` covering:
- `lock_test.go`: exclusive contention across two helper subprocesses (dispatched via `TestMain` / `os.Args[0]` helper
  mode), lock timeout exit `1` with holder diagnostic, kernel auto-release after subprocess kill, POSIX `0700`/`0600`
  mode enforcement including tightening a pre-existing `0755` `agentics/` dir, Windows `pathOwnedByCurrentUser`
  rejection test (using injectable `ownedByCurrentUser` hook matching `repo_native_test.go`), symlink/junction refusal
  below `<git-common-dir>`, atomic temp+sync+rename replacement leaving target intact on error, and waiting-process
  re-read proving a concurrent close or rebind fails closed once `bindings.lock` is acquired.
- `binding_test.go`: lexical validation rejecting `#`, `\`, `..`, `.git`, absolute paths; symlink/junction containment
  rejection for both `committed` and `local` candidates; `agentics.flowStorage` > `FLOW_STORAGE` > `committed`
  precedence and invalid value exit `2`; dual-store conflict exit `2`; default branch (`origin/HEAD` -> `main` ->
  `master`) and detached `HEAD` exit `2`; `git branch -m` inheritance, `git branch -D` cleanup, `git branch -c`
  slice-collision exit `2`; same-branch competing binds across concurrent worktrees; non-recursive `close --discard`
  preserving sibling bindings and nested descendant snapshot directories, stopping cleanly on non-empty dirs, and
  recovering cleanly on retry after an interrupted discard (direct files deleted before unset).
- `snapshot_test.go`: LF/trailing-space/trailing-blank normalization; `brief.md` preamble status-line + adjacent
  blank-line absorption (proving auto-insertion keeps normalized bytes identical) and `## Divergences` exclusion while
  preserving non-preamble lines; pure-Go LCS `+A -D` counts; `diff:` quoting with apostrophes, PowerShell curly quotes
  (`‘`, `’`, `‚`, `‛`), control-char/newline `%q` fallback, AND invalid UTF-8 byte sequences (`\xff\xfe`) falling back
  to `%q`; `intent` change/undo renaming `spec.md` -> `spec.superseded.md` before write; crash injection between rename
  and write leaving flow fail-closed and recoverable on rerun; `approve plan` retaining original snapshot without
  overwrite; batch pre-validation simulating `approve intent plan` with changed `intent.md` and `approve intent spec
  plan` with invalid final `plan` leaving zero snapshots mutated.

**Step 2: Run tests to verify they fail**

Run: `go test -C hooks/go ./internal/flow/...` Expected: FAIL (new types/functions not yet implemented).

**Step 3: Remove retired `state.tsv` files, preserve/relocate shared helpers, and implement storage/locking/binding/snapshot modules**

- Delete the retired `state.tsv` non-test and test files listed in `**Files:**`.
- Retain `repo.go` (which holds `splitTrimLines`), `repo_unix.go`, `repo_windows.go`, `repo_unix_test.go`,
  `repo_windows_test.go`, and `repo_darwin_test.go`.
- Trim `harness_test.go`, `main_test.go`, and `cost_test.go` to remove retired `state.tsv` helpers while preserving
  `suite`/`TestMain`, `newRepo`, `git`, `gitOut`, `writeFile`, `commitAll`, `runCmd`, `runFlow`, `mustExit`,
  `makeGitObjectsWritable`, `copyTree`, and `countCost` (`gitStarts`).
- Preserve `runGit` and `gitText` in `git.go` (removing `stateReads`/`countStateRead`) and relocate `isDefaultBranch`
  (from `lookup.go`), `resolvedPath` (from `ledger.go`), and `storageCommitted`/`storageLocal` (from `store.go`) into
  `git.go`/`binding.go` before deleting those files.
- Adapt `repo_test.go` (`TestCommandsAskRepositoryFactsOnce`) to verify single-call Git discovery against `newRepoView`
  and `binding.go` helpers, and adapt `repo_native_test.go` (`TestStatusTrustsNoLedgerOfARefusedRepository` and
  `TestWhereReadsATagOfTheDefaultBranchName`) to verify refused-repository snapshot distrust and default-branch tag
  resolution without `state.tsv` or `where`.
- Implement `lock.go`, `lock_unix.go` (`syscall.Flock`), and `lock_windows.go` (`kernel32.dll` `LockFileEx` /
  `UnlockFileEx`, following `hooks/go/internal/flow/repo_windows.go:19-24`) with bounded 25 ms -> 250 ms (5 s max)
  backoff, never-unlinked lockfiles, POSIX `0700`/`0600` tightening (`os.Chmod`), `pathOwnedByCurrentUser` check on
  Windows, symlink/junction checks below `<git-common-dir>`, and atomic write-temp/sync/close/rename (5x 20 ms retry on
  Windows sharing violations).
- Implement `binding.go` and `snapshot.go` per `spec.md` §1.1–1.4 and §2.2, strictly acquiring `bindings.lock` BEFORE
  reading and validating the current branch binding and before taking `<folder>.lock`:

```pseudocode
withFlowLock(commonDir, currentBranch, requestedFolder, fn):
  bLock = lockExclusive(commonDir + "/agentics/locks/bindings.lock")
  defer unlock(bLock)
  binding = readBranchBinding(currentBranch) // fresh read under bindings.lock
  folder = resolveAndValidateFolder(requestedFolder, binding)
  fLock = lockExclusive(commonDir + "/agentics/locks/" + sha256Hex(lowercase(folder)) + ".lock")
  defer unlock(fLock)
  // validate slice collisions across all active refs/heads/* here when binding or entering
  return fn(binding, folder)
```

- Keep a minimal compiling `flow.go` exporting `Run(...) int` and `StartupSummary(wd string, getenv func(string) string)
  string` (returning `""` until `task-2`) and update `doc.go`.

**Step 4: Run tests to verify they pass**

Run: `go test -C hooks/go -v ./internal/flow/...` Expected: PASS (exit `0`, zero failures; cross-platform Unix/Windows
branches verified by CI `validate.yml` Linux, macOS, and Windows matrix jobs).

</details>

---

### Task 2: Implement Go task parser, transition engine, formatters, fuzz target, and CLI

- [x] Complete task-2

**ID:** task-2 **Dependencies:** task-1 **Parallel group:** B **Tier:** Deep **Role:** outcome **Packet review:** yes —
enforces phase transitions, `derived-from:` provenance bypass guards, SQLite scoping, and `TM-02`/`TM-03` sanitization
**Covers:** spec.md Success Criteria 1, 2, 3, 4, 5, 6, 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/flow/tasks.go`
- Create: `hooks/go/internal/flow/transition.go`
- Create: `hooks/go/internal/flow/format.go`
- Create: `hooks/go/internal/flow/tasks_test.go`
- Create: `hooks/go/internal/flow/tasks_fuzz_test.go`
- Create: `hooks/go/internal/flow/transition_test.go`
- Create: `hooks/go/internal/flow/format_test.go`
- Create: `hooks/go/internal/flow/flow_test.go`
- Modify: `hooks/go/internal/flow/flow.go`
- Modify: `hooks/go/internal/flow/doc.go`
- Modify: `hooks/go/internal/flow/repo_test.go`

**Acceptance Criteria:**

- `tasks.go` parses `derived-from:` frontmatter/headers, active vs `Retired:` `## S<n>` slices, `### Task` IDs
  (`**ID:**` or heading fallback prefixing `task-` for pure digits), wrapped single-/multi-line `**Dependencies:**`,
  preamble-only canonical (`- [ ] Complete <id>`) and malformed `Complete` checkboxes (ignoring legacy acceptance
  criteria below the preamble), cycle/duplicate/unknown-ID validation (exit `2`), legacy/standalone auto-insertion on
  `enter execute` (preserving `brief.md` normalized bytes), and `done [--undo]` (blocking unticked in-scope/external
  dependencies with exit `3`, printing reopen warnings for completed dependents).
- `tasks_fuzz_test.go` defines replacement fuzz target `FuzzFlowParse(f *testing.F)` verifying deterministic, panic-free
  parsing and normalization invariants over arbitrary Markdown inputs so CI fuzz discovery and crasher-replay tests stay
  covered after retiring `FuzzFlowRows`.
- `transition.go` enforces the 4-path provenance classifier (including headerless `plan.md` blocking downstream entry),
  independent per-phase `enter <phase>` preconditions (§3.2), missing-file-with-snapshot downstream blocks vs
  owning-phase recovery (§3.1), leftover `approved/.../plan.md` cleanup on `enter decompose` only when zero siblings are
  bound, computed `Next:` (§3.3), dirty-tree warnings (§2.4), and strict allowlist + `<= 160`-byte `StartupSummary`
  (§2.5, `TM-03`).
- `format.go` implements all five `--for <tool>` targets (`plain`, `sql`, `tasks`, `update_plan`, `update_steps`) with
  `TM-02` sanitization (collapse whitespace/newlines first, strip NUL/control chars, cap `title` `<= 200` and summary
  body `<= 500`, SQLite `'`-only escaping preserving literal backslashes `\`), exact binary `=` / `substr(...)` SQL
  ownership with preflight collision guard and FK-safe `todo_deps`/`todos` cleanup, Claude `agentics-flow:<scope>`
  description scoping, Codex single `in_progress` note, and Antigravity `<= 12`-row (`<= 10` ready-first expanded)
  folding.
- `flow.go` implements all five CLI verbs (`agx flow`, `enter`, `approve`, `done`, `close`), closed exit codes
  `0`/`1`/`2`/`3`, normal `stdout` (exit `0`) vs `stderr` (exit `1`/`2`/`3`) separation PLUS the `spec.md` §2.1 partial
  I/O failure exception (printing already-committed receipts to `stdout`, the I/O error to `stderr`, and exiting `1`),
  and `--help`.
- `format_test.go` executes generated `--for sql` statements against real SQLite via Node's built-in `node:sqlite`
  (through the repository's pinned Node version, failing the test if `node` or `node:sqlite` is unavailable) with
  `PRAGMA foreign_keys = ON`, proving zero cross-plan or sibling-slice deletions and intact literal backslashes.
- `flow_test.go` proves real multi-worktree CLI concurrency races (`enter`, `approve`, `done`, `close`), committed-but-
  unapproved refusal, `enter gate` refusal before completion and pass afterward, same-clone second-harness resume
  restoring mixed completed and pending tasks without renewed approval, fresh-clone `enter execute` exit `3` with empty
  `stdout` followed by batch `approve` and hydrated committed progress, invalid final-target batch rollback,
  `spec.superseded.md` crash recovery on rerun, `gate` spec reconciliation retaining `approved/.../plan.md` and
  returning `next: gate`, and clean `git status --porcelain` under `local` storage.
- `go test -C hooks/go -v ./internal/flow/...` passes with exit `0` and zero test failures (cross-platform Linux/macOS/
  Windows verification runs in CI `validate.yml` platform jobs).

**Steps:**

<details>
<summary>Steps 1-4: Write parser/fuzz/transition/formatter/CLI tests, implement modules, verify</summary>

**Step 1: Write failing tests for parser, fuzz target, transitions, formatters, and full CLI**

Create `tasks_test.go`, `tasks_fuzz_test.go`, `transition_test.go`, `format_test.go`, and `flow_test.go` covering:
- `tasks_test.go`: single-line and Prettier-wrapped `**Dependencies:**` (including wrapped bold labels like
  `**Packet\nreview:**`), numeric heading fallback (`### Task 3:` -> `task-3`), preamble-only status detection leaving
  legacy `- [ ] Complete migration documentation` under `**Acceptance Criteria:**` untouched while rejecting
  `- [X] Complete task-1` in the preamble (exit `2`), cyclic/duplicate/unknown deps (exit `2`), legacy `plan.md` and
  `brief.md` auto-insertion (verifying `brief.md` stays approved), partial checkbox state refusal (exit `2`), external
  slice dep satisfaction from resolved active `plan.md` in both `committed` and `local` stores.
- `tasks_fuzz_test.go`: `FuzzFlowParse(f *testing.F)` seeding valid/malformed `plan.md` and `brief.md` inputs and
  checking deterministic repeat-parse equality and panic-free execution.
- `transition_test.go`: all 4 paths, `derived-from: [spec.md]` blocking missing `spec.md` (never downgrading to
  standalone), headerless `plan.md` blocking `execute`/`gate`/`approve plan` while allowing `enter decompose`,
  owning-phase re-entry on missing approved files vs downstream exit `3`, leftover `plan.md` snapshot cleanup with 0 vs
  1 sibling branches, unknown/retired slices (exit `2`) vs active 0-task slices (exit `3`), carried-slice skip when
  `plan.md` is absent on `intent`/`spec`/`decompose`, and `StartupSummary` allowlist/control-char rejection and
  160-byte truncation/fail-open behavior.
- `format_test.go`: exact payloads for all 5 `--for` targets on `enter execute`, `done`, and `done --undo`; `TM-02`
  newline/tab-to-space collapsing before NUL/control-char stripping, 200/500-char caps (preserving line 1 scope header),
  and SQLite apostrophe-only escaping preserving literal backslashes (`\`); `--for update_steps` folding at 1, 12, 13,
  20, and 25 tasks (verifying `<= 12` rows and `<= 10` ready-first expanded tasks); `--for sql` executed through pinned
  Node `node:sqlite` (failing the test if unavailable) with `PRAGMA foreign_keys = ON` testing prefix-similar names
  (`feature-export` vs `feature-export-csv`), `_` names, case variants, literal backslashes, sibling slices, preflight
  conflict abort, reopening `done -> pending`, and preserving another scope's `todo_deps` edge pointing at an obsolete
  todo.
- `flow_test.go`: end-to-end CLI runs in temp Git repos for full-chain, spec-first, brief, standalone, committed-but-
  unapproved artifacts failing `enter` (exit `3`), `enter gate` refusal before all boxes ticked and exit `0` afterward,
  same-clone resume from a second harness (`--for update_steps` and `--for sql`) restoring mixed completed (`[x]`) and
  pending (`[ ]`) tasks without renewed approval, full fresh-clone lifecycle (copied committed repo with no local
  snapshots/bindings -> `enter execute <folder>` binds branch, exits `3`, prints empty `stdout` and unapproved list on
  `stderr` -> batch `approve intent spec plan` succeeds -> `enter execute --for <tool>` exits `0` and hydrates committed
  mixed completed/pending progress), invalid final-target batch rollback (`approve intent spec plan` with invalid `plan`
  and `approve intent plan` with changed `intent`), crash recovery after `spec.superseded.md` rename on rerun, `gate`
  spec reconciliation (`approve spec`) retaining `approved/.../plan.md` and returning `next: gate`, partial I/O failure
  mid-multi-target `approve` printing committed receipts to `stdout` and error to `stderr` with exit `1`, real
  multi-worktree concurrent CLI races (`enter`, `approve`, `done`, `close`, same-branch competing binds, duplicate slice
  claims, `git branch -c` duplicate branch hitting exit `2` on folderless `enter execute`, lost-update prevention and
  clean `git status --porcelain` under `local` storage, and `close --discard` interruption/retry), `done` on unticked
  dep (exit `3`), `done --undo` dependent warning, unbound `enter`/`approve`/`done` (exit `3`), and zero
  `state.tsv`/`ledger.tsv`/`closed.tsv` creation anywhere.
- Expand `repo_test.go` (`TestCommandsAskRepositoryFactsOnce`) to verify all five CLI verbs ask Git discovery facts at
  most once per invocation.

**Step 2: Run tests to verify they fail**

Run: `go test -C hooks/go ./internal/flow/...` Expected: FAIL.

**Step 3: Implement `tasks.go`, `transition.go`, `format.go`, and `flow.go`**

- Implement `tasks.go` per `spec.md` §2.3, §4.1, §4.2 (fenced-code-block-aware scanner, paragraph line joining for
  metadata, preamble boundary detection, atomic checkbox toggle).
- Implement `transition.go` per `spec.md` §2.4, §2.5, §3.1–3.3.
- Implement `format.go` per `spec.md` §5.1 using deterministic folding:

```pseudocode
foldUpdateSteps(tasks):
  if len(tasks) <= 12: return 1:1 rows in plan order
  doneCount = count(t.Done)
  unticked = readyTasksInPlanOrder + waitingTasksInPlanOrder
  rows = []
  if doneCount > 0: rows.append("Done (" + doneCount + ")", status="done")
  maxOpen = 12 - len(rows)
  needsLater = len(unticked) > min(10, maxOpen)
  window = min(10, maxOpen - (1 if needsLater else 0))
  for t in unticked[:window]: rows.append("[" + t.ID + "] " + t.Title, status="pending")
  if len(unticked) > window: rows.append("Later (" + (len(unticked) - window) + ")", status="pending")
  return rows  // always <= 12 rows, <= 10 expanded tasks
```

- Wire complete five-verb CLI dispatch, flag parsing, help text, normal `stdout`/`stderr` routing, and the `spec.md` §2.1
  partial I/O failure output contract in `flow.go`.

**Step 4: Run tests to verify they pass**

Run: `go test -C hooks/go -v ./internal/flow/...` Expected: PASS (exit `0`, zero failures, including `FuzzFlowParse`
seed corpus and real `node:sqlite` tests).

</details>

---

### Task 3: Update Go hook entrypoint, SessionStart hint, and guard/conformance tests

- [x] Complete task-3

**ID:** task-3 **Dependencies:** task-2 **Parallel group:** C **Tier:** Standard **Role:** outcome **Packet review:**
yes — touches `SessionStart` stdin parsing across all 4 provider envelopes, `hosttest/env_test.go` shipped-env audit,
and `command-guardian` shell call-form rules **Covers:** spec.md Success Criteria 7, 8

**Target model:** gemini-4-neon

**Effort:** unbound

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/cmd/hook/main.go`
- Modify: `hooks/go/cmd/hook/startup.go`
- Modify: `hooks/go/cmd/hook/startup_test.go`
- Modify: `hooks/go/cmd/hook/flow_call_form_test.go`
- Modify: `hooks/go/cmd/hook/flow_dispatch_test.go`
- Modify: `hooks/go/cmd/hook/main_test.go`
- Modify: `hooks/go/cmd/hook/posture_test.go`
- Modify: `hooks/go/cmd/hook/script_corpus_test.go`
- Modify: `hooks/go/cmd/hook/testdata/guard-regressions.json`
- Modify: `hooks/go/internal/hosttest/env_test.go`
- Modify: `hooks/go/internal/hooks/flow_logging_test.go`
- Modify: `hooks/go/internal/conformance/launcher_test.go`
- Modify: `hooks/go/internal/conformance/fetch_test.go`

**Acceptance Criteria:**

- `agx help` / `--help` / `-h` prints the five-verb transition engine summary (`enter`, `approve`, `done`, `close`,
  read-only `agx flow`) with zero mention of `log`, `where`, `bind`, `path`, or `audit`.
- `writeStartupHint` reads stdin JSON once (`<= 1 MiB`), preserves `freshCopilotSession` gating, resolves `wd` from
  non-empty absolute stdin `cwd` -> non-empty absolute `workspacePaths[0]` -> `os.Getwd()` (falling back to `os.Getwd()`
  ONLY when neither field supplies a non-empty absolute path; preserving a nonexistent or non-repo absolute payload path
  so `flow.StartupSummary` returns `""` and never leaks an unrelated bound process directory), and appends
  `\nFlow: ...` inside all four provider JSON envelopes only when `flow.StartupSummary` returns a non-empty validated
  line.
- `hooks/go/internal/hosttest/env_test.go` registers `cmd/hook/startup.go` (`FLOW_STORAGE`) and trims `cmd/hook/main.go`
  from retired `FLOW_SESSION`/`CLAUDE_CODE_SESSION_ID`/`FLOW_WORK_ROOT` to `FLOW_STORAGE`, so
  `TestGuardEnvCoversShippedReads` passes cleanly.
- `command-guardian`, `release-guardian`, and `secrets-guardian` stay untouched and decoupled from `internal/flow`;
  `flow_call_form_test.go`, `flow_dispatch_test.go`, `flow_logging_test.go`, and `guard-regressions.json` verify valid
  five-verb `agx flow` calls are allowed and variable/subshell injection forms stay blocked.
- `npm run test:hooks` passes with exit `0` (zero failures, zero unexpected skips).

**Steps:**

<details>
<summary>Steps 1-4: Update startup/help/env/guard tests, implement main.go and startup.go, verify</summary>

**Step 1: Update failing tests in `cmd/hook/`, `internal/hosttest/`, `internal/hooks/`, and `internal/conformance/`**

- Extend `hooks/go/cmd/hook/startup_test.go` with cases verifying all 4 provider envelopes (`claude-code`, `codex`,
  `copilot`, `antigravity`) append `\nFlow: ...` when stdin absolute `cwd` or `workspacePaths[0]` points to a bound
  feature worktree, fall back to `os.Getwd()` ONLY when neither field supplies a non-empty absolute path (absent, empty,
  or relative), keep an unusable/nonexistent/non-repo absolute payload path WITHOUT falling back to a bound process
  working directory (omitting `Flow:` so unrelated worktree state is never leaked), and omit `Flow:` on default branch,
  unbound branch, non-repo dir, or invalid token.
- Update `hooks/go/internal/hosttest/env_test.go` `valueReads` to register `cmd/hook/startup.go` (`FLOW_STORAGE`) and
  narrow `cmd/hook/main.go` to `FLOW_STORAGE`.
- Update `flow_call_form_test.go`, `flow_dispatch_test.go`, `main_test.go`, `posture_test.go`, `script_corpus_test.go`,
  `testdata/guard-regressions.json`, `internal/hooks/flow_logging_test.go`, `internal/conformance/launcher_test.go`, and
  `internal/conformance/fetch_test.go` from retired `agx flow log`/`status`/`where`/`bind`/`audit` invocations to the
  five-verb CLI (`agx flow`, `enter`, `approve`, `done`, `close`).

**Step 2: Run Go test suite to verify updated tests fail before implementation**

Run: `go test -C hooks/go ./cmd/hook/... ./internal/hosttest/... ./internal/hooks/... ./internal/conformance/...`
Expected: FAIL on updated startup hint, help-text, and `env_test.go` assertions.

**Step 3: Update `hooks/go/cmd/hook/main.go` and `hooks/go/cmd/hook/startup.go`**

- Update `commandList` in `hooks/go/cmd/hook/main.go` (lines 58–66) to describe `agx flow [enter|approve|done|close]`.
- Update `writeStartupHint` in `hooks/go/cmd/hook/startup.go` (lines 20–42): read stdin JSON once (capped at `1 MiB`)
  for every provider, check `freshCopilotSession` on parsed bytes for Copilot, resolve `wd` using non-empty absolute
  `cwd`, else non-empty absolute `workspacePaths[0]`, else `os.Getwd()` (never falling back to `os.Getwd()` when a
  non-empty absolute payload path fails repo discovery), call `flow.StartupSummary(wd, os.Getenv)`, and append
  `"\n" + summary` to `hint` when non-empty.

**Step 4: Run full Go hook test suite to verify pass**

Run: `npm run test:hooks` Expected: PASS (exit `0`, zero failures and zero unexpected skips, including
`TestGuardEnvCoversShippedReads`).

</details>

---

### Task 4: Rebuild six static Go hook binaries and update BUILD-SHA256SUMS

- [x] Complete task-4

**ID:** task-4 **Dependencies:** task-3 **Parallel group:** D **Tier:** Light **Role:** outcome **Packet review:** no
**Covers:** spec.md Success Criteria 8

**Target model:** claude-opus-5-6

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/BUILD-SHA256SUMS`
- Generate (gitignored): `hooks/bin/agx-darwin-amd64`, `hooks/bin/agx-darwin-arm64`, `hooks/bin/agx-linux-amd64`,
  `hooks/bin/agx-linux-arm64`, `hooks/bin/agx-windows-amd64.exe`, `hooks/bin/agx-windows-arm64.exe`, `bin/agx.exe`

**Acceptance Criteria:**

- All six cross-compiled Go runtimes in `hooks/bin/`, the Windows launcher `bin/agx.exe`, and `hooks/BUILD-SHA256SUMS`
  are rebuilt reproducibly via `make -C hooks/go build-all`.
- `make -C hooks/go verify` exits `0` confirming source-digest freshness and checksum match across all six binaries and
  the local launcher.
- `hooks/SHA256SUMS`, `hooks/go/go.mod`, and all six plugin/marketplace manifests (`.claude-plugin/plugin.json`,
  `.antigravity-plugin/plugin.json`, `.codex-plugin/plugin.json`, `.github/plugin/plugin.json`,
  `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`) show zero diff.

**Steps:**

<details>
<summary>Steps 1-4: Verify stale binary check fails, rebuild binaries, verify manifests and boundaries</summary>

**Step 1: Confirm pre-rebuild verification fails on stale binaries**

Run: `make -C hooks/go verify` Expected: FAIL (source digest mismatch before rebuilding `hooks/bin/agx-*`).

**Step 2: Rebuild all six platform binaries, `bin/agx.exe`, and `hooks/BUILD-SHA256SUMS`**

Run: `make -C hooks/go build-all` Expected: exits `0`, updating `hooks/bin/agx-*`, `bin/agx.exe`, and
`hooks/BUILD-SHA256SUMS` only.

**Step 3: Verify deterministic build and untouched release/module/manifest files against `<base-ref>` and `HEAD`**

Run: `make -C hooks/go verify && base=$(git merge-base HEAD main) && git diff --exit-code "$base..HEAD" -- hooks/SHA256SUMS hooks/go/go.mod .claude-plugin/plugin.json .antigravity-plugin/plugin.json .codex-plugin/plugin.json .github/plugin/plugin.json .claude-plugin/marketplace.json .agents/plugins/marketplace.json && git diff --exit-code HEAD -- hooks/SHA256SUMS hooks/go/go.mod .claude-plugin/plugin.json .antigravity-plugin/plugin.json .codex-plugin/plugin.json .github/plugin/plugin.json .claude-plugin/marketplace.json .agents/plugins/marketplace.json`
Expected: `make verify` and both `git diff --exit-code` guards exit `0` (empty output; any staged, unstaged, or
committed change to those eight protected files exits non-zero).

**Step 4: Run Go conformance and area boundary checks**

Run: `npm run test:hooks && npm run test:boundaries` Expected: PASS (exit `0`, `area-go-require` clean).

</details>

---

### Task 5: Author flow and native-tracking contracts, retire old refs, migrate routing

- [x] Complete task-5

**ID:** task-5 **Dependencies:** task-4 **Parallel group:** E **Tier:** Deep **Role:** outcome **Packet review:** yes —
defines canonical floor-model contracts for all downstream skills and native tracker sync **Covers:** spec.md Success
Criteria 5, 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `skills/execute/references/flow.md`
- Create: `skills/routing/references/native-plan-tracking.md`
- Delete: `skills/execute/references/flow-state.md`
- Delete: `skills/execute/references/flow-commands.md`
- Delete: `skills/execute/references/flow-approval-and-audit.md`
- Delete: `skills/execute/references/flow-evidence.md`
- Delete: `skills/execute/references/plan-divergence-and-trail.md`
- Delete: `skills/execute/references/run-template.md`
- Delete: `skills/execute/references/plan-readiness.md`
- Delete: `skills/routing/references/native-plan-projection.md`
- Delete: `skills/gate/references/emission.md`
- Modify: `skills/routing/SKILL.md`
- Modify: `skills/routing/references/chain-phases.md`
- Modify: `skills/routing/references/repo-conventions.md`
- Modify: `skills/routing/references/routing-reference.md`
- Modify: `skills/routing/references/session-storage.md`
- Modify: `skills/routing/references/surface-dispatch-hosts.md`
- Modify: `skills/routing/references/copilot-tools.md`
- Modify: `skills/routing/references/forwarding.md`
- Modify: `skills/routing/references/user-authorized-divergence.md`
- Modify: `skills/routing/references/contracts/gates.md`
- Modify: `skills/routing/references/contracts/output-discipline.md`
- Modify: `skills/routing/references/contracts/workflow-steps.md`
- Modify: `skills/routing/references/contracts/approval.md`
- Modify: `skills/routing/references/contracts/severity.md`
- Modify: `skills/routing/references/contracts/vocabulary.md`

**Acceptance Criteria:**

- `skills/execute/references/flow.md` and `skills/routing/references/native-plan-tracking.md` are each strictly under
  `8,000` bytes (after Prettier formatting) and define the complete five-verb CLI, exit codes, `flow unavailable`
  posture, runtime tool detection, four-rule sync protocol, and `--for <tool>` behavior.
- All 9 retired reference files are deleted.
- `skills/routing/` removes the four internal routing session todo entries, retires the Copilot fleet board-of-record
  exception in `surface-dispatch-hosts.md`, moves feature-branch creation before `agx flow enter <phase> <folder>` in
  `chain-phases.md`, updates `workflow-steps.md` to eliminate workflow-step clutter, removes controller-audit mapping in
  `contracts/severity.md` and routine combined-approval / `waive`-row definitions in `contracts/vocabulary.md`, and
  contains zero retired flow tokens or dead links across all tracked and newly created owned files.
- `skills/routing/SKILL.md` stays `<= 24,000` B and every reference under `skills/routing/` stays `<= 30,000` B.

**Steps:**

<details>
<summary>Steps 1-4: Verify baseline legacy tokens exist, write contracts and migrate routing, verify</summary>

**Step 1: Verify baseline check finds retired flow references in `skills/routing/`**

Run: `git grep -n -E 'state\.tsv|agx flow log|agx flow where|agx flow audit|flow-state\.md|native-plan-projection\.md|emission\.md' -- skills/routing/`
Expected: exits `0` with legacy matches (proving migration is needed).

**Step 2: Author `flow.md` and `native-plan-tracking.md`, delete the 9 retired references**

- Write `skills/execute/references/flow.md` (<8,000 B): five-verb CLI table, exit codes `0`/`1`/`2`/`3`, `committed` vs
  `local` storage precedence, launcher fallback & `flow unavailable` posture, fresh-clone recovery, and `--for <tool>`.
- Write `skills/routing/references/native-plan-tracking.md` (<8,000 B): zero workflow-step clutter, retired Copilot
  fleet exception, four-rule floor-model sync protocol (`sql` with `conflicts = 0` check + Copilot `Plan file:`,
  `plain` + `update_todo`, Claude `TaskList`+`TaskGet`+`TaskCreate`+`TaskUpdate` scoped by `agentics-flow:<scope>` or
  `TodoWrite`, Codex `update_plan` single `in_progress`, Antigravity `update_steps` 12-row cap), and session-only plan
  scope `session`.
- Delete all 9 retired reference files listed in `**Files:**`.

**Step 3: Migrate `skills/routing/SKILL.md` and all 14 listed routing references**

- Update `routing/SKILL.md` and `chain-phases.md`: orient bound branches via `agx flow`, drop the 4 routing todo rows,
  create feature branches BEFORE `agx flow enter <phase> <folder>` when starting chain work on default/detached HEAD,
  drop `unassigned/state.tsv` / `pivot fix` / `plan-readiness` / `flow where` rules, keep small-fix classification and
  continuation check.
- Update `workflow-steps.md`, `surface-dispatch-hosts.md` (retiring Copilot fleet exception), `copilot-tools.md`,
  `repo-conventions.md`, `session-storage.md`, `forwarding.md`, `routing-reference.md`, `user-authorized-divergence.md`,
  and `contracts/{gates,output-discipline,approval,severity,vocabulary}.md` (replacing `text=` hashes, controller audit,
  routine combined-approval, and `waive` row wording with `agx flow approve` receipts and active-session confirmation
  rules).

**Step 4: Format owned files and verify sizes and zero retired tokens (including untracked new files)**

Run: `npx prettier --write skills/execute/references/flow.md skills/routing/ && node -e "const fs=require('fs'),path=require('path'); for (const p of ['skills/execute/references/flow.md','skills/routing/references/native-plan-tracking.md']) { const s=fs.statSync(p).size; console.log(p,s); if (s>=8000) process.exit(1); } const re=/state\.tsv|ledger\.tsv|closed\.tsv|agx flow (?:log|where|audit)|flow-state\.md|flow-commands\.md|flow-approval-and-audit\.md|flow-evidence\.md|plan-divergence-and-trail\.md|run-template\.md|plan-readiness\.md|native-plan-projection\.md|emission\.md|controller audit|waive[\s\x60]+row/i; const walk=(p)=>fs.statSync(p).isDirectory()?fs.readdirSync(p).flatMap(e=>walk(path.join(p,e))):[p]; const hits=[]; for (const f of [...walk('skills/routing'),'skills/execute/references/flow.md']) { const t=fs.readFileSync(f,'utf8'); if (re.test(t)) hits.push(f); } if (hits.length) { console.error(hits); process.exit(1); }"`
Expected: PASS (exit `0`, both new files `< 8,000` B, zero retired tokens in tracked or untracked owned files).

</details>

---

### Task 6: Migrate upstream planning skills (intent, spec, decompose)

- [x] Complete task-6

**ID:** task-6 **Dependencies:** task-5 **Parallel group:** F **Tier:** Standard **Role:** outcome **Packet review:**
yes — modifies `intent`/`spec`/`decompose` approval, binding, provenance, and session-plan materialization contracts
**Covers:** spec.md Success Criteria 1, 2, 3, 5, 6, 8

**Target model:** gemini-4-neon

**Effort:** unbound

**Fallbacks:** none

**Files:**

- Modify: `skills/intent/SKILL.md`
- Modify: `skills/intent/references/brief.md`
- Modify: `skills/intent/references/capture-procedures.md`
- Modify: `skills/spec/SKILL.md`
- Modify: `skills/spec/references/draft.md`
- Modify: `skills/spec/references/draft-writing.md`
- Modify: `skills/spec/references/align.md`
- Modify: `skills/decompose/SKILL.md`
- Modify: `skills/decompose/references/approval.md`
- Modify: `skills/decompose/references/chain-artifacts.md`
- Modify: `skills/decompose/references/chain-provenance.md`
- Modify: `skills/decompose/references/coverage-check.md`
- Modify: `skills/decompose/references/plan-template.md`
- Modify: `skills/decompose/references/proportionality-check.md`
- Modify: `skills/decompose/references/save-and-stage.md`
- Modify: `skills/decompose/references/session-plan.md`
- Modify: `skills/decompose/references/step-procedures.md`
- Modify: `skills/decompose/references/worked-examples.md`

**Acceptance Criteria:**

- `intent`, `spec`, and `decompose` each create the feature branch before `enter` when starting on default/detached
  HEAD, call `agx flow enter <phase> [folder]` on entry, call `agx flow approve <artifact>` on explicit user yes, relay
  the printed receipt, and write zero `state.tsv` rows, `waive` rows, or `text=` approval hashes.
- `spec` retires routine combined `spec`+`plan` approval completely (every full-chain `spec.md` is approved separately
  before `decompose`).
- `brief.md` template adds `- [ ] Complete brief` directly under `## Task` (in preamble) and documents excluded
  `## Divergences`; `plan-template.md` adds `- [ ] Complete task-N` directly under `### Task` and converts acceptance
  criteria to plain `- ` bullets; `chain-artifacts.md` allowlists `divergences.md` as a canonical root file and removes
  `state.tsv`; `coverage-check.md` and `proportionality-check.md` remove `agx flow log` / `waive` / `note coverage` /
  `text=` row wording; `session-plan.md` specifies scope `session` tracking and materialization on `execute` handoff
  (§5.2).
- Zero retired flow tokens or dead links remain in `skills/intent/`, `skills/spec/`, or `skills/decompose/`, and all
  files respect `skill-file-size`.

**Steps:**

<details>
<summary>Steps 1-4: Check legacy refs, migrate intent/spec/decompose, format and verify owned paths</summary>

**Step 1: Verify baseline grep finds retired flow references in intent, spec, and decompose**

Run: `git grep -n -E 'state\.tsv|agx flow log|agx flow where|agx flow bind|flow-state\.md|native-plan-projection\.md' -- skills/intent/ skills/spec/ skills/decompose/`
Expected: exits `0` with legacy matches.

**Step 2: Migrate `skills/intent/` and `skills/spec/`**

- Update `intent/SKILL.md`, `references/brief.md`, and `references/capture-procedures.md` to use `agx flow enter intent
  <folder>` and `agx flow approve intent|brief`, add `- [ ] Complete brief` under `## Task`, drop workflow-step todo
  clutter, and remove all `state.tsv` / `flow log` / `waive` row / `text=` hash rules.
- Update `spec/SKILL.md`, `references/draft.md`, `references/draft-writing.md`, and `references/align.md` to use
  `agx flow enter spec [folder]` and `agx flow approve spec` (`--undo` on `align` change), retire routine combined
  approval, remove `Rows` / `state.tsv` / `waive` row staging, and link `../../execute/references/flow.md`.

**Step 3: Migrate `skills/decompose/`**

- Update `decompose/SKILL.md` and all 10 listed references (`approval.md`, `chain-artifacts.md`, `chain-provenance.md`,
  `coverage-check.md`, `plan-template.md`, `proportionality-check.md`, `save-and-stage.md`, `session-plan.md`,
  `step-procedures.md`, `worked-examples.md`): switch to `agx flow enter decompose [folder]` and `agx flow approve plan`,
  update `plan-template.md` (`- [ ] Complete task-1`, plain `- ` acceptance criteria), update `chain-artifacts.md` (add
  `divergences.md`, drop `state.tsv`), update `session-plan.md` (scope `session` tracker + `execute` materialization
  flow per `spec.md` §5.2), remove `waive` / `note coverage` / `text=` row wording, and replace
  `native-plan-projection.md` links with `../../routing/references/native-plan-tracking.md`.

**Step 4: Format owned directories and verify zero retired tokens across all owned files**

Run: `npx prettier --write skills/intent/ skills/spec/ skills/decompose/ && node -e "const fs=require('fs'),path=require('path'); const re=/state\.tsv|ledger\.tsv|closed\.tsv|agx flow (?:log|where|audit)|flow-state\.md|flow-commands\.md|flow-approval-and-audit\.md|flow-evidence\.md|plan-divergence-and-trail\.md|run-template\.md|plan-readiness\.md|native-plan-projection\.md|emission\.md|waive[\s\x60]+row/i; const walk=(p)=>fs.statSync(p).isDirectory()?fs.readdirSync(p).flatMap(e=>walk(path.join(p,e))):[p]; const hits=[]; for (const d of ['skills/intent','skills/spec','skills/decompose']) for (const f of walk(d)) if (re.test(fs.readFileSync(f,'utf8'))) hits.push(f); if (hits.length) { console.error(hits); process.exit(1); }"`
Expected: PASS (exit `0`, zero retired tokens or dead links in owned files).

</details>

---

### Task 7: Migrate delivery skills (execute and gate)

- [x] Complete task-7

**ID:** task-7 **Dependencies:** task-5 **Parallel group:** F **Tier:** Deep **Role:** outcome **Packet review:** yes —
implements completion timing, standing-orders trust boundary, `gate` reconciliation, `divergences.md`, and `TM-05`/`TM-09`
red-commit verification **Covers:** spec.md Success Criteria 1, 4, 5, 6, 7, 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `skills/execute/SKILL.md`
- Modify: `skills/execute/references/aggregate-reviewer-prompt.md`
- Modify: `skills/execute/references/aggregate-wave-review.md`
- Modify: `skills/execute/references/arena-mode.md`
- Modify: `skills/execute/references/controller-example.md`
- Modify: `skills/execute/references/execution-rubrics.md`
- Modify: `skills/execute/references/fix-entry.md`
- Modify: `skills/execute/references/implementer-prompt.md`
- Modify: `skills/execute/references/isolated-packets.md`
- Modify: `skills/execute/references/mode-procedures.md`
- Modify: `skills/execute/references/parallel-lanes.md`
- Modify: `skills/execute/references/plan-artifact-identity.md`
- Modify: `skills/execute/references/review-gated-process.md`
- Modify: `skills/execute/references/stage-1-dispatch-rule.md`
- Modify: `skills/execute/references/standing-orders.md`
- Modify: `skills/execute/references/two-strike-stop.md`
- Modify: `skills/execute/references/verification-preflight.md`
- Modify: `skills/execute/references/wave-execution.md`
- Modify: `skills/execute/references/wave-pauses.md`
- Modify: `skills/execute/references/when-to-pause.md`
- Modify: `skills/gate/SKILL.md`
- Modify: `skills/gate/references/branch/README.md`
- Modify: `skills/gate/references/branch/branch-workflow.md`
- Modify: `skills/gate/references/branch/propose-and-execute.md`
- Modify: `skills/gate/references/branch/review-and-audit.md`
- Modify: `skills/gate/references/branch/stack-handoff.md`
- Modify: `skills/gate/references/branch/tidy.md`
- Modify: `skills/gate/references/branch/watch.md`
- Modify: `skills/gate/references/change/change-workflow.md`
- Modify: `skills/gate/references/change/adapters/github-issue.md`
- Modify: `skills/gate/references/check/check-workflow.md`
- Modify: `skills/gate/references/release/monitor-window.md`
- Modify: `skills/gate/references/release/pre-deploy-checklist.md`
- Modify: `skills/gate/references/release/release-workflow.md`

**Acceptance Criteria:**

- `execute` calls `agx flow enter execute --for <tool>` on start/resume, calls `agx flow done <task-id> --for <tool>`
  only after controller verification + review-group clearance (reopening rejected tasks via `done --undo --for <tool>`),
  commits `plan.md`/`brief.md` checkbox progress at review-group/wave boundaries under `committed` storage (never under
  `local`), materializes approved session-only plans (§5.2), requires current-session confirmation for standing orders /
  rule divergences, removes `state.tsv` union-rule setup from `parallel-lanes.md`, relocates
  `### The stack-base resolver` Bash block from deleted `plan-divergence-and-trail.md` into
  `skills/execute/references/wave-execution.md`, keeps `execute fix` state-free, and writes `Red-Commit:` / redacted
  `Red-Run:` (`TM-09`) / `Test-Declined:` commit-body records for bug fixes.
- `gate` runs `agx flow` + `agx flow enter gate` on bound branches, blocks unbound branches touching an existing work
  folder, re-measures small-fix signals in Step 2 and after Step 3 commits, allowlists `divergences.md` in Step 4 tidy,
  implements two-point reconciliation (Step 5 pre-test and post-Step-8 discovery) with preview, scope-boundary check,
  independent review on scope change, `agx flow approve spec|brief|intent spec`, and fallback `divergences.md`
  (skipped on `#S<n>` lanes), runs Step 9 convergence against both `spec.md` and `brief.md` (with `divergences.md` not
  auto-clearing `G`), retires `Controller audit:`, `Step 14: Write the trail rows`, and `emission.md` links (including
  in `skills/gate/references/branch/README.md`), enforces strict later-edit red commit checks + `Red-Run:` + currently
  confirmed `Test-Declined:` (`TM-05`), and runs `agx flow close --discard` from the feature worktree BEFORE Option 4
  checkout switch/branch deletion.
- Zero retired flow tokens (including any `emission.md` link) remain in `skills/execute/` or `skills/gate/`, and every
  file obeys `skill-file-size`.

**Steps:**

<details>
<summary>Steps 1-4: Check legacy refs, migrate execute and gate skills, format and verify owned paths</summary>

**Step 1: Verify baseline grep finds retired flow references in execute and gate**

Run: `git grep -n -E 'state\.tsv|agx flow log|agx flow audit|Controller audit|flow-state\.md|emission\.md' -- skills/execute/ skills/gate/`
Expected: exits `0` with legacy matches.

**Step 2: Migrate `skills/execute/SKILL.md` and all 19 listed execute references**

- Replace all `agx flow log` / `state.tsv` / `waive` row / `plan-readiness` rules across `execute/SKILL.md`,
  `aggregate-reviewer-prompt.md`, `aggregate-wave-review.md`, `verification-preflight.md`, and the other listed
  references with `agx flow enter execute --for <tool>`, `agx flow done <task-id> [--undo] --for <tool>`, and
  `references/flow.md` + `../routing/references/native-plan-tracking.md`.
- Relocate the exact `### The stack-base resolver` section and Bash fence (previously in `plan-divergence-and-trail.md`)
  into `skills/execute/references/wave-execution.md` so `wave-execution.md` and `template-run.test.ts` preserve the
  verified resolver intact.
- Update `fix-entry.md` (state-free `execute fix` writing zero flow state; `Red-Commit:`, redacted `Red-Run:`, or
  `Test-Declined:` in commit body), `standing-orders.md` (current-session confirmation required for notes in
  `plan.md`/`brief.md`), `parallel-lanes.md` (retire `.gitattributes` `state.tsv merge=union` setup; verify merged lanes
  via Git ancestry / PR state + `plan.md` checkboxes; lane packets run `agx flow enter execute <folder> --slice S<n>`),
  and `mode-procedures.md` / `wave-execution.md` (artifact-only checkpoint commits under `committed`, never under
  `local`; session-only plan materialization).

**Step 3: Migrate `skills/gate/SKILL.md` and all 13 listed gate references (including `branch/README.md`)**

- Update `branch/README.md` (remove `../emission.md` link, controller audit, and trail rows), `branch-workflow.md`,
  `tidy.md`, `review-and-audit.md`, `propose-and-execute.md`, `stack-handoff.md`, `watch.md`, plus `change/`, `check/`,
  and `release/` workflows per `spec.md` §6.1–6.5 (`TM-05`, `TM-09`), retiring `Controller audit:`,
  `Step 14: Write the trail rows`, `escape` rows, and `waive` row emission while keeping active process/safety gates,
  PR body evidence rules (withholding workflow-only waivers and gate status lines), and Option 4
  `agx flow close --discard` before checkout switch / Step 13 removal.

**Step 4: Format owned directories and verify zero retired tokens (matching any `emission.md` form)**

Run: `npx prettier --write skills/execute/ skills/gate/ && node -e "const fs=require('fs'),path=require('path'); const re=/state\.tsv|ledger\.tsv|closed\.tsv|agx flow (?:log|where|audit)|flow-state\.md|flow-commands\.md|flow-approval-and-audit\.md|flow-evidence\.md|plan-divergence-and-trail\.md|run-template\.md|plan-readiness\.md|native-plan-projection\.md|emission\.md|controller audit|waive[\s\x60]+row/i; const walk=(p)=>fs.statSync(p).isDirectory()?fs.readdirSync(p).flatMap(e=>walk(path.join(p,e))):[p]; const hits=[]; for (const d of ['skills/execute','skills/gate']) for (const f of walk(d)) if (re.test(fs.readFileSync(f,'utf8'))) hits.push(f); if (hits.length) { console.error(hits); process.exit(1); }"`
Expected: PASS (exit `0`, zero retired tokens or dead links in `skills/execute/` or `skills/gate/`).

</details>

---

### Task 8: Migrate remaining consumer skills and scaffold planning protection

- [x] Complete task-8

**ID:** task-8 **Dependencies:** task-5 **Parallel group:** F **Tier:** Standard **Role:** outcome **Packet review:**
yes — modifies cross-platform `scaffold/references/planning-protection.gitignore` and `git`/`triage` commit-evidence
boundaries **Covers:** spec.md Success Criteria 1, 5, 6, 8

**Target model:** gemini-4-neon

**Effort:** unbound

**Fallbacks:** none

**Files:**

- Modify: `skills/recall/SKILL.md`
- Modify: `skills/recall/references/recall-procedures.md`
- Modify: `skills/triage/SKILL.md`
- Modify: `skills/triage/references/mode-procedures.md`
- Modify: `skills/triage/references/lifecycle-publish.md`
- Modify: `skills/triage/references/checks/checks-triage.md`
- Modify: `skills/triage/references/rollup-details-and-examples.md`
- Modify: `skills/review/SKILL.md`
- Modify: `skills/review/references/check-weakening.md`
- Modify: `skills/review/references/verdict-synthesis.md`
- Modify: `skills/review/references/axes/axes-mode.md`
- Modify: `skills/review/references/axes/standards-axis.md`
- Modify: `skills/principles/references/never-block-on-the-human.md`
- Modify: `skills/scaffold/references/planning-protection.gitignore`
- Modify: `skills/scaffold/references/planning-protection.md`
- Modify: `skills/scaffold/scripts/planning-protection.sh`
- Modify: `skills/scaffold/scripts/planning-protection.ps1`
- Modify: `skills/tdd/SKILL.md`
- Modify: `skills/tdd/references/tdd-phase-checklists.md`
- Modify: `skills/diagnose/SKILL.md`
- Modify: `skills/gh/references/pull-requests/body.md`
- Modify: `skills/gh/references/pull-requests/linkage.md`
- Modify: `skills/git/SKILL.md`
- Modify: `skills/git/references/commit.md`
- Modify: `skills/hillclimb/SKILL.md`
- Modify: `skills/prototype/SKILL.md`
- Modify: `skills/forge/references/forging/forging-agents.md`
- Modify: `skills/forge/references/quality/skill-hardening-checklist.md`
- Modify: `skills/zealot/references/comments/workflow.md`

**Acceptance Criteria:**

- `recall` is read-only, runs `agx flow` + `git config --local --get-regexp '^branch\..*\.agentics-flow$'`, consults
  `divergences.md`, and drops `flow where` and `mismatch:` repair rules.
- `triage` (including `lifecycle-publish.md`) writes zero flow/triage/escape rows and runs
  `agx flow done <task-id> --undo --for <tool>` + immediate paired native tracker update when an authorized PR fix
  invalidates a previously completed task on a bound branch.
- `review` consults `divergences.md` in its Spec lane and retires `state.tsv` lookup from `check-weakening.md` (using
  Git red-commit / `Red-Run:` evidence); `tdd` (including `tdd-phase-checklists.md`) records `Red-Commit:`, redacted
  `Red-Run:`, or `Test-Declined:` in commit bodies without `waive` rows; `git` (`SKILL.md` and `references/commit.md`),
  `gh` (`body.md` and `linkage.md`), `forge` (`forging-agents.md` and `skill-hardening-checklist.md`), and
  `principles/references/never-block-on-the-human.md` remove all approval-row and `waive`-row wording.
- `skills/scaffold/references/planning-protection.gitignore` (and `planning-protection.md` / scripts) removes
  `unassigned/state.tsv` and `state.tsv` exceptions and adds `brief.md` and `divergences.md` alongside `intent.md`,
  `spec.md`, and `plan.md`.
- Zero retired flow tokens or broken links remain across all 13 owned skill directories (formatting and scanning ONLY
  `task-8`'s owned directories, never touching `task-6` or `task-7` files).

**Steps:**

<details>
<summary>Steps 1-4: Check legacy refs, migrate remaining skills and scaffold template, verify owned dirs only</summary>

**Step 1: Verify baseline grep finds retired flow references across `task-8`'s 13 owned skill directories**

Run: `git grep -n -E 'state\.tsv|agx flow log|agx flow where|agx flow audit|flow-state\.md|waive.*row|approval row' -- skills/recall/ skills/triage/ skills/review/ skills/principles/ skills/scaffold/ skills/tdd/ skills/diagnose/ skills/gh/ skills/git/ skills/hillclimb/ skills/prototype/ skills/forge/ skills/zealot/`
Expected: exits `0` with legacy matches.

**Step 2: Migrate `recall`, `triage`, `review`, `tdd`, `diagnose`, `principles`, `git`, and `gh`**

- Update `recall` (`agx flow`, `git config --local --get-regexp '^branch\..*\.agentics-flow$'`, read `divergences.md`,
  drop workflow-step todo rows and `mismatch:`).
- Update `triage` (`SKILL.md`, `mode-procedures.md`, `lifecycle-publish.md` Phase 5.4, `checks-triage.md`,
  `rollup-details-and-examples.md`): remove `commit triage` and `escape` flow-row logging; run
  `agx flow done <task-id> --undo --for <tool>` + immediate native tracker update when invalidating a completed task.
- Update `review` (Spec lane consults `divergences.md`; `check-weakening.md` inspects Git `Red-Commit:` / `Red-Run:`
  without `state.tsv`), `tdd` (`SKILL.md` and `tdd-phase-checklists.md`: commit-body `Red-Commit:`, redacted `Red-Run:`,
  `Test-Declined:`; drop `waive` rows and workflow-step todo clutter), `diagnose`, `principles/references/never-block-
  on-the-human.md` (process-gate yield without `flow log`), `git` (`SKILL.md` line 150 removing `waive` row wording;
  `references/commit.md` rule 10 removing `together with its approval row`), and `gh` (`body.md` and `linkage.md`
  removing `waive` row wording).

**Step 3: Migrate `scaffold` planning protection and remaining minor consumers**

- Update `skills/scaffold/references/planning-protection.gitignore`: remove `unassigned/` and `state.tsv` allowlist
  lines and add `brief.md` and `divergences.md` (and their trailing `/` directory-ignore guards) beside `intent.md`,
  `spec.md`, and `plan.md`; update `planning-protection.md` and `planning-protection.{sh,ps1}` for any `state.tsv`
  mentions.
- Update `skills/hillclimb/SKILL.md`, `skills/prototype/SKILL.md`, `skills/forge/references/forging/forging-agents.md`,
  `skills/forge/references/quality/skill-hardening-checklist.md` (lines 109–114 removing `waive` row wording), and
  `skills/zealot/references/comments/workflow.md`.

**Step 4: Format ONLY `task-8`'s 13 owned directories and verify zero retired tokens across them**

Run: `npx prettier --write skills/recall/ skills/triage/ skills/review/ skills/principles/ skills/scaffold/ skills/tdd/ skills/diagnose/ skills/gh/ skills/git/ skills/hillclimb/ skills/prototype/ skills/forge/ skills/zealot/ && node -e "const fs=require('fs'),path=require('path'); const re=/state\.tsv|ledger\.tsv|closed\.tsv|agx flow (?:log|where|audit)|flow-state\.md|flow-commands\.md|flow-approval-and-audit\.md|flow-evidence\.md|plan-divergence-and-trail\.md|run-template\.md|plan-readiness\.md|native-plan-projection\.md|emission\.md|controller audit|waive[\s\x60]+row/i; const walk=(p)=>fs.statSync(p).isDirectory()?fs.readdirSync(p).flatMap(e=>walk(path.join(p,e))):[p]; const dirs=['skills/recall','skills/triage','skills/review','skills/principles','skills/scaffold','skills/tdd','skills/diagnose','skills/gh','skills/git','skills/hillclimb','skills/prototype','skills/forge','skills/zealot']; const hits=[]; for (const d of dirs) for (const f of walk(d)) if (re.test(fs.readFileSync(f,'utf8'))) hits.push(f); if (hits.length) { console.error(hits); process.exit(1); }"`
Expected: PASS (exit `0`, zero retired tokens in `task-8`'s owned directories; whole-`skills/` scan runs in `task-11`).

</details>

---

### Task 9: Update conformance families, fuzz scripts, scaffold tests, and .gitattributes

- [x] Complete task-9

**ID:** task-9 **Dependencies:** task-6, task-7, task-8 **Parallel group:** G **Tier:** Deep **Role:** outcome **Packet
review:** yes — enforces structural invariants via negative conformance tests (`CONTRIBUTING.md`) and updates CI fuzz
discovery/crasher-replay tests **Covers:** spec.md Success Criteria 1, 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Delete: `.github/tools/src/conformance/domains/skills/state-tsv.ts`
- Delete: `.github/tools/src/conformance/domains/skills/state-tsv.test.ts`
- Delete: `.github/tools/src/conformance/domains/skills/waive-operands.ts`
- Delete: `.github/tools/src/conformance/domains/skills/waive-operands.test.ts`
- Delete: `.github/tools/src/conformance/domains/skills/record-keeping.ts`
- Delete: `.github/tools/src/conformance/domains/skills/record-keeping.test.ts`
- Delete: `.github/tools/src/conformance/domains/skills/flow-refusal.test.ts`
- Delete: `.github/tools/src/conformance/domains/skills/flow-shell.test.ts`
- Delete: `.github/tools/src/conformance/domains/skills/order-preview.test.ts`
- Delete: `.github/tools/src/conformance/domains/skills/review-events.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/index.ts`
- Modify: `.github/tools/src/conformance/domains/skills/index.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/flow-emission.ts`
- Modify: `.github/tools/src/conformance/domains/skills/flow-emission.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/work-folder.ts`
- Modify: `.github/tools/src/conformance/domains/skills/work-folder.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/legacy-names.ts`
- Modify: `.github/tools/src/conformance/domains/skills/legacy-names.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/lean-cadence.ts`
- Modify: `.github/tools/src/conformance/domains/skills/lean-cadence.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/shared-contracts.ts`
- Modify: `.github/tools/src/conformance/domains/skills/shared-contracts.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/shell-data.ts`
- Modify: `.github/tools/src/conformance/domains/skills/shell-data.test.ts`
- Modify: `.github/tools/src/conformance/checkout-walk.test.ts`
- Modify: `.github/tools/src/conformance/pinned-text.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/independence.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/references.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/standards.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/tree-model.test.ts`
- Modify: `.github/tools/src/conformance/testing/skills-repo.ts`
- Modify: `.github/tools/src/conformance/testing/skills-repo.test.ts`
- Modify: `.github/tools/src/conformance/testing/skills-seeds.ts`
- Modify: `.github/tools/src/conformance/testing/template-run.test.ts`
- Modify: `.github/tools/src/conformance/testing/fixtures/skill-rollups/valid/08-checks-grouped.md`
- Modify: `.github/tools/src/scripts/scaffold-protection.test.ts`
- Modify: `.github/tools/src/scripts/ci-fuzz.ts`
- Modify: `.github/tools/src/scripts/ci-fuzz.test.ts`
- Modify: `.github/tools/src/scripts/ci-crashers.test.ts`
- Modify: `.github/tools/src/scripts/ci-platforms.test.ts`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Modify: `.github/tools/src/scripts/mutation-equivalents.json`
- Modify: `.gitattributes`

**Acceptance Criteria:**

- Retired conformance families (`state-tsv`, `waive-operands`, `record-keeping`, and the 4 retired flow test files) are
  deleted and removed from `index.ts` and `index.test.ts` (`ROSTER`, `PINNED_RULE_FAMILY`).
- `flow-emission.ts` enforces five-verb `agx flow` calls and `execute/references/flow.md` links across `intent`, `spec`,
  `decompose`, `execute`, and `gate`; `work-folder.ts` allowlists `divergences.md` and drops `unassigned/state.tsv`;
  `legacy-names.ts` rejects `state.tsv`, `ledger.tsv`, `closed.tsv`, `agx flow log`, `agx flow audit`, and
  `agx flow where` in `skills/`; `lean-cadence.ts` drops the two `flow-state.md` pins; `shared-contracts.ts` aligns
  `workflow-steps.md` and `native-plan-tracking.md`.
- Every updated conformance rule has negative unit tests that fail when the checked invariant is removed.
- `.github/tools/src/conformance/testing/template-run.test.ts` extracts `"The stack-base resolver"` from
  `execute/references/wave-execution.md` and passes.
- `.github/tools/src/scripts/ci-fuzz.ts`, `ci-fuzz.test.ts`, `ci-crashers.test.ts`, `ci-platforms.test.ts`, and
  `ci-workflow.test.ts` migrate from retired `internal/flow/FuzzFlowRows` (`ledger_fuzz_test.go` / `rows.go`) to
  `internal/flow/FuzzFlowParse` (`tasks_fuzz_test.go` / `tasks.go`), preserving the real negative mutation replay check.
- `.github/tools/src/scripts/scaffold-protection.test.ts` verifies `brief.md` and `divergences.md` are not ignored while
  `state.tsv` and `unassigned/state.tsv` are ignored; `.gitattributes` removes `docs/specs/**/state.tsv merge=union`
  while keeping `*.tsv text eol=lf`.
- Isolated family conformance, template-run, fuzz, and scaffold unit tests exit `0` (checkout-wide `index.test.ts`,
  `npm run test:boundaries`, and workspace-wide `npm run test:typecheck` run once Group G joins in `task-11`).

**Steps:**

<details>
<summary>Steps 1-4: Write negative conformance/fuzz/scaffold tests, update families and .gitattributes, verify</summary>

**Step 1: Write/update failing negative tests for kept conformance rules, template-run, fuzz scripts, and scaffold protection**

- Update `flow-emission.test.ts` (fails if a chain skill omits `agx flow enter`/`approve` or `flow.md` link),
  `work-folder.test.ts` (fails if `divergences.md` is missing from allowlist), `legacy-names.test.ts` (fails if
  `state.tsv`, `ledger.tsv`, `closed.tsv`, `agx flow log`, `agx flow audit`, or `agx flow where` appears in `skills/`),
  `lean-cadence.test.ts`, `shared-contracts.test.ts`, `index.test.ts`, `template-run.test.ts` (pointing stack-base
  resolver at `execute/references/wave-execution.md`), `ci-fuzz.test.ts`/`ci-crashers.test.ts`/`ci-platforms.test.ts`/
  `ci-workflow.test.ts` (migrated to `FuzzFlowParse`), and `scaffold-protection.test.ts` (verifying `brief.md` and
  `divergences.md` unignored, `state.tsv` and `unassigned/state.tsv` ignored).

**Step 2: Run targeted tests to verify they fail before family and script updates**

Run: `node --test .github/tools/src/conformance/domains/skills/flow-emission.test.ts .github/tools/src/conformance/domains/skills/legacy-names.test.ts .github/tools/src/conformance/domains/skills/work-folder.test.ts .github/tools/src/conformance/testing/template-run.test.ts .github/tools/src/scripts/ci-fuzz.test.ts .github/tools/src/scripts/scaffold-protection.test.ts`
Expected: FAIL.

**Step 3: Delete retired families, rewrite kept families and fuzz config, update test seeds, and edit `.gitattributes`**

- Delete the 10 retired conformance files listed in `**Files:**`.
- Rewrite `index.ts`, `flow-emission.ts`, `work-folder.ts`, `legacy-names.ts`, `lean-cadence.ts`, `shared-contracts.ts`,
  `shell-data.ts`, `skills-repo.ts`, `skills-seeds.ts`, and update secondary test files (`checkout-walk.test.ts`,
  `pinned-text.test.ts`, `independence.test.ts`, `references.test.ts`, `standards.test.ts`, `tree-model.test.ts`,
  `skills-repo.test.ts`, `08-checks-grouped.md`, `mutation-equivalents.json`).
- Update `.github/tools/src/scripts/ci-fuzz.ts` required floor from `internal/flow/FuzzFlowRows` to
  `internal/flow/FuzzFlowParse`, and update `ci-crashers.test.ts` replay/mutation test to target `tasks_fuzz_test.go`
  and `tasks.go`.
- Remove `docs/specs/**/state.tsv merge=union` and its comment from `.gitattributes` (retaining `*.tsv text eol=lf`).

**Step 4: Format owned files and run isolated family conformance, fuzz, and scaffold tests**

Run: `npx prettier --write .github/tools/src/conformance/ .github/tools/src/scripts/scaffold-protection.test.ts .github/tools/src/scripts/ci-fuzz.ts .github/tools/src/scripts/ci-fuzz.test.ts .github/tools/src/scripts/ci-crashers.test.ts .github/tools/src/scripts/ci-platforms.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/mutation-equivalents.json && node --test .github/tools/src/conformance/domains/skills/flow-emission.test.ts .github/tools/src/conformance/domains/skills/work-folder.test.ts .github/tools/src/conformance/domains/skills/legacy-names.test.ts .github/tools/src/conformance/domains/skills/lean-cadence.test.ts .github/tools/src/conformance/domains/skills/shared-contracts.test.ts .github/tools/src/conformance/domains/skills/shell-data.test.ts .github/tools/src/conformance/domains/skills/references.test.ts .github/tools/src/conformance/domains/skills/file-size.test.ts .github/tools/src/conformance/checkout-walk.test.ts .github/tools/src/conformance/pinned-text.test.ts .github/tools/src/conformance/testing/template-run.test.ts .github/tools/src/scripts/scaffold-protection.test.ts .github/tools/src/scripts/ci-fuzz.test.ts .github/tools/src/scripts/ci-crashers.test.ts .github/tools/src/scripts/ci-platforms.test.ts .github/tools/src/scripts/ci-workflow.test.ts`
Expected: PASS (exit `0`; checkout-wide `index.test.ts`, `npm run test:boundaries`, and workspace-wide
`npm run test:typecheck` run once Group G joins in `task-11`).

</details>

---

### Task 10: Add declarative WorkspaceSpec.flow seeding, safe capture, and fixtures

- [x] Complete task-10

**ID:** task-10 **Dependencies:** task-6, task-7, task-8 **Parallel group:** G **Tier:** Deep **Role:** outcome **Packet
review:** yes — enforces `TM-06` lexical/symlink/containment boundary in `schema.ts`/`stage.ts` and untrusted
`.git/config` isolation in `git.ts`/`capture.ts` **Covers:** spec.md Success Criteria 1, 7, 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/workspace/types.ts`
- Modify: `.github/tools/src/evals/workspace/schema.ts`
- Modify: `.github/tools/src/evals/workspace/stage.ts`
- Modify: `.github/tools/src/evals/workspace/git.ts`
- Modify: `.github/tools/src/evals/workspace/capture.ts`
- Modify: `.github/tools/src/evals/workspace/schema.test.ts`
- Modify: `.github/tools/src/evals/workspace/topology.test.ts`
- Modify: `.github/tools/src/evals/workspace/stage-capture-checks.test.ts`
- Modify: `.github/tools/src/evals/workspace/bundled-workspace-fixtures.test.ts`
- Modify: `.github/tools/src/evals/workspace/paths.test.ts`
- Modify: `.github/tools/src/evals/reader/coverage.test.ts`
- Modify: `.github/tools/src/evals/reader/server.test.ts`
- Modify: `.github/tools/src/evals/run/run-failures.test.ts`
- Modify: `.github/tools/src/evals/docs/ENGINE.md`
- Delete: `.github/tools/src/evals/fixtures/decompose/approved-spec/files/docs/specs/2026-10/retry-budget/state.tsv`
- Delete: `.github/tools/src/evals/fixtures/execute/cache-ttl/files/docs/specs/2026-09/feature-cache-ttl/state.tsv`
- Delete: `.github/tools/src/evals/fixtures/execute/cache-ttl-run/files/docs/specs/2026-09/feature-cache-ttl/state.tsv`
- Delete: `.github/tools/src/evals/fixtures/execute/single-task-plan/files/docs/specs/2026-10/clamp-limit/state.tsv`
- Delete: `.github/tools/src/evals/fixtures/spec/align-approved/files/docs/specs/2026-09/feature-order-webhooks/state.tsv`
- Modify: `.github/tools/src/evals/fixtures/decompose/approved-spec/workspace.json`
- Modify: `.github/tools/src/evals/fixtures/execute/cache-ttl/workspace.json`
- Modify: `.github/tools/src/evals/fixtures/execute/cache-ttl-run/workspace.json`
- Modify: `.github/tools/src/evals/fixtures/execute/single-task-plan/workspace.json`
- Modify: `.github/tools/src/evals/fixtures/gate/tidy-export-report/workspace.json`
- Modify: `.github/tools/src/evals/fixtures/spec/align-approved/workspace.json`
- Modify: `.github/tools/src/evals/fixtures/spec/align-approved/files/docs/specs/2026-09/feature-order-webhooks/spec.md`
- Modify: `.github/tools/src/evals/fixtures/execute/single-task-plan/files/docs/specs/2026-10/clamp-limit/plan.md`
- Modify: `.github/tools/src/evals/fixtures/execute/cache-ttl/files/docs/specs/2026-09/feature-cache-ttl/plan.md`
- Modify: `.github/tools/src/evals/fixtures/execute/cache-ttl-run/files/docs/specs/2026-09/feature-cache-ttl/plan.md`

**Acceptance Criteria:**

- `WorkspaceManifest` (`schema.ts`) adds optional `base?: string` and `flow?: WorkspaceFlowSeed`, preserves bank-over-
  manifest precedence, enforces post-merge topology validation (`merged.branch !== merged.base` whenever `flow` is
  present), and rejects bank overrides that invalidate seeded flow topology (with negative tests in `schema.test.ts` and
  `topology.test.ts`).
- `schema.ts` and `stage.ts` enforce `TM-06` validation: `flow.folder` matches `^[A-Za-z0-9._/-]+$` with no leading/
  trailing `/`, no empty/`.`/`..` segments, no `#`, not `.git`/`.git/`; `flow.slices` matches `^S[0-9]+$`;
  `flow.approved` is in `{intent, spec, plan, brief}`; `branch !== base`; symlinks rejected; resolved snapshot target
  strictly inside `<staged-repo>/.git/agentics/approved/`; snapshot bytes normalized identically to Go (`spec.md` §1.3);
  `.git/` inside fixture `files/` stays forbidden.
- `snapshotRepoForCapture` (`git.ts`) and `capture.ts` never copy subject `.git/config` verbatim; instead, they parse
  ONLY lexically validated `[branch "<name>"]` `agentics-flow = <value>` entries in memory into `captureRepoDir`'s
  minimal engine-owned `.git/config` and safely copy validated regular snapshot files under `.git/agentics/approved/`
  (rejecting symlinks/irregular files/malicious config keys), enabling post-run `agx flow` and binding checks cleanly.
- All 6 fixtures remove `state.tsv`, update `workspace.json` (feature `branch`/`base` + `flow` where pre-approved state
  is intended), AND update incompatible fixture artifacts (`spec/align-approved/.../spec.md` sets `derived-from: none`;
  `execute/single-task-plan/.../plan.md` adds `derived-from: none`, `### Task 1:`, and `- [ ] Complete task-1`;
  `execute/cache-ttl` and `cache-ttl-run` convert acceptance bullets to plain `- ` with preamble checkboxes;
  `gate/tidy-export-report/workspace.json` provides a valid completed full chain with approved `intent.md`, `spec.md`,
  and checked `plan.md`), with `bundled-workspace-fixtures.test.ts` staying strictly Node-only (zero Go dependency,
  preserving Go-free `test-evals.yml` / `test-evals-native.yml` per `ENGINE.md:113`) and asserting exact seeded
  `git config --local --get branch.<branch>.agentics-flow` values, normalized `.git/agentics/approved/<folder>/*.md`
  snapshot bytes, zero `state.tsv`, and clean sanitized capture for all 6 fixtures (real compiled `agx flow` execution
  against all 6 fixtures lives in Go-provisioned `hooks/go/internal/conformance/flow_fixtures_test.go` in `task-11`).
- Reader/run tests replace retired `skills/execute/references/flow-state.md` test paths with `skills/execute/references/flow.md`.
- Targeted eval workspace, reader, and run test suites exit `0` (workspace-wide `npm run test:typecheck` runs after
  Group G joins in `task-11`).

**Steps:**

<details>
<summary>Steps 1-4: Write TM-06/capture/fixture tests, implement stage/schema/capture and fixture migrations, verify</summary>

**Step 1: Write failing tests for `WorkspaceSpec.flow`, manifest `base` merging, safe capture, and fixtures**

- Add negative tests in `schema.test.ts`, `topology.test.ts`, and `stage-capture-checks.test.ts` rejecting `flow.folder`
  traversal (`..`, `#`, `.git`, leading/trailing `/`), invalid slice IDs, unknown artifact names, `branch === base` with
  `flow`, bank-override topology conflicts (e.g., bank setting `branch` equal to manifest `base`), symlink source/target
  escapes (`TM-06`), and untrusted `.git/config` keys (`core.fsmonitor`, `core.sshCommand`, `include.path`, malformed
  `agentics-flow` values) during capture, plus positive tests proving validated `branch.<name>.agentics-flow` bindings
  and regular `.git/agentics/approved/` snapshots survive sanitized capture so post-run `agx flow` checks observe them.
- Update `bundled-workspace-fixtures.test.ts` (strictly Node-only, zero Go toolchain dependency so Go-free
  `test-evals.yml` and `test-evals-native.yml` stay clean per `ENGINE.md:113`) to assert exact seeded
  `git config --local --get branch.<branch>.agentics-flow` values, byte-exact normalized
  `.git/agentics/approved/<folder>/*.md` snapshot files, zero `state.tsv` files, and clean sanitized capture of bindings
  and snapshots for all 6 migrated fixtures; update `paths.test.ts`, `reader/{coverage,server}.test.ts`, and
  `run/run-failures.test.ts`.

**Step 2: Run targeted eval tests to verify they fail**

Run: `node --test .github/tools/src/evals/workspace/schema.test.ts .github/tools/src/evals/workspace/topology.test.ts .github/tools/src/evals/workspace/stage-capture-checks.test.ts .github/tools/src/evals/workspace/bundled-workspace-fixtures.test.ts`
Expected: FAIL.

**Step 3: Implement `WorkspaceSpec.flow`, manifest `base`, safe capture, and migrate all 6 fixtures**

- Add `WorkspaceFlowSeed` to `types.ts`; extend `WorkspaceManifest` in `schema.ts` with optional `base` and `flow`,
  bank-over-manifest merge precedence, and post-merge `TM-06` + topology validation; implement branch-config +
  normalized snapshot seeding in `stage.ts`.
- Extend `snapshotRepoForCapture` in `git.ts` (and any capture helper wiring in `capture.ts`) to allowlist-parse
  validated `[branch "<name>"]` `agentics-flow` entries from `.git/config` in memory into `captureRepoDir`'s safe
  `.git/config`, while verifying `walkDotGit` safely copies regular `.git/agentics/approved/` files under existing
  symlink/irregular-file/byte-budget checks.
- Delete the 5 committed fixture `state.tsv` files, update all 6 `workspace.json` files (including
  `gate/tidy-export-report/workspace.json` inline chain artifacts), update the 4 fixture Markdown files listed in
  `**Files:**`, and update `.github/tools/src/evals/docs/ENGINE.md`.

**Step 4: Format owned files and run targeted eval tests**

Run: `npx prettier --write .github/tools/src/evals/workspace/ .github/tools/src/evals/reader/coverage.test.ts .github/tools/src/evals/reader/server.test.ts .github/tools/src/evals/run/run-failures.test.ts .github/tools/src/evals/docs/ENGINE.md .github/tools/src/evals/fixtures/ && node --test .github/tools/src/evals/workspace/schema.test.ts .github/tools/src/evals/workspace/topology.test.ts .github/tools/src/evals/workspace/stage-capture-checks.test.ts .github/tools/src/evals/workspace/bundled-workspace-fixtures.test.ts .github/tools/src/evals/workspace/paths.test.ts .github/tools/src/evals/reader/coverage.test.ts .github/tools/src/evals/reader/server.test.ts .github/tools/src/evals/run/run-failures.test.ts`
Expected: PASS (exit `0`; workspace-wide `npm run test:typecheck` runs once Group G joins in `task-11`).

</details>

---

### Task 12: Update repository docs, guides, surface docs, and ADR amendment banners

- [x] Complete task-12

**ID:** task-12 **Dependencies:** task-6, task-7, task-8 **Parallel group:** G **Tier:** Standard **Role:** outcome
**Packet review:** no **Covers:** spec.md Success Criteria 8

**Target model:** claude-sonnet-5-6

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `docs/ARCHITECTURE.md`
- Modify: `docs/AISDLC.md`
- Modify: `docs/guide/02-routing.md`
- Modify: `docs/guide/03-plan.md`
- Modify: `docs/guide/07-hooks.md`
- Modify: `docs/guide/README.md`
- Modify: `docs/guide/side-operate.md`
- Modify: `docs/guide/side-understand.md`
- Modify: `docs/surfaces/antigravity.md`
- Modify: `docs/surfaces/codex.md`
- Modify: `docs/surfaces/copilot-cli.md`
- Modify: `hooks/README.md`
- Modify: `hooks/REFERENCE.md`
- Modify: `hooks/go/verification.md`
- Modify: `CONTEXT.md`
- Modify: `CONTRIBUTING.md`
- Modify: `THIRD_PARTY_NOTICES.md`
- Modify: `docs/adr/0008-every-intent-gets-an-approved-spec.md`
- Modify: `docs/adr/0009-size-decides-only-the-small-fix-path.md`
- Modify: `docs/adr/0012-flow-state-is-a-verb-on-the-hook-binary.md`
- Modify: `docs/adr/0013-proportional-delivery-paths.md`
- Modify: `docs/adr/0014-approval-and-pushback.md`
- Modify: `docs/adr/0015-ownership-and-forwarding.md`
- Modify: `docs/adr/0016-git-write-ownership.md`
- Modify: `docs/adr/0017-flow-state-v2.md`
- Modify: `docs/adr/0019-output-and-skill-structure.md`
- Modify: `docs/adr/0020-environment-and-platform.md`
- Modify: `docs/adr/0021-delegation-and-severity.md`
- Modify: `docs/adr/0023-agx-is-the-agentics-command-line-tool.md`

**Acceptance Criteria:**

- All listed repository docs, guides (including `docs/guide/03-plan.md` retiring routine combined `spec`+`plan`
  approval), surface docs (preserving existing `Verified on ...` probe stamps checked by `docs/ledger.ts`),
  `hooks/README.md`, `hooks/REFERENCE.md`, `hooks/go/verification.md` (updated to `FuzzFlowParse`), `CONTEXT.md`,
  `CONTRIBUTING.md`, and `THIRD_PARTY_NOTICES.md` describe the ADR 0028 five-verb transition engine and native tracker
  integration accurately with zero retired `state.tsv` / `agx flow log` operational descriptions.
- All 12 amended/superseded earlier ADRs (`0008`, `0009`, `0012`, `0013`, `0014`, `0015`, `0016`, `0017`, `0019`,
  `0020`, `0021`, `0023`) carry concise amendment/supersession banners pointing to sibling
  `0028-flow-is-a-transition-engine-without-state-tsv.md` (linked from this plan as
  [0028](../../../adr/0028-flow-is-a-transition-engine-without-state-tsv.md)).
- Every tracked Markdown file owned by `task-12` (including ADRs `0008`–`0023`, `CONTRIBUTING.md`,
  `docs/ARCHITECTURE.md`, `hooks/REFERENCE.md`, and `docs/surfaces/`) has zero relative Markdown links pointing to any
  of the 9 deleted skill reference files, so `skill-inbound-anchor` passes when `task-11` runs `npm run plugin:validate`.
- Scoped Prettier check and inbound-link / legacy-doc verification over `task-12`'s owned files exit `0`.

**Steps:**

<details>
<summary>Steps 1-4: Inspect stale doc refs and inbound links, update docs/guides/ADRs, format and verify owned files</summary>

**Step 1: Verify stale `state.tsv`, combined-approval, and deleted-skill-ref links exist before update**

Run: `git grep -n -E 'state\.tsv|agx flow log|agx flow where|agx flow audit|flow-state\.md|flow-commands\.md|native-plan-projection\.md|emission\.md|FuzzFlowRows|approve the spec and start the plan in one reply' -- docs/ARCHITECTURE.md docs/AISDLC.md docs/guide/ docs/surfaces/ hooks/README.md hooks/REFERENCE.md hooks/go/verification.md CONTEXT.md CONTRIBUTING.md THIRD_PARTY_NOTICES.md docs/adr/0008* docs/adr/0009* docs/adr/0012* docs/adr/0013* docs/adr/0014* docs/adr/0015* docs/adr/0016* docs/adr/0017* docs/adr/0019* docs/adr/0020* docs/adr/0021* docs/adr/0023*`
Expected: exits `0` with legacy doc lines and inbound skill links to update.

**Step 2: Update architecture, guides, surface pages, hook docs, and contributor docs**

- Update `docs/ARCHITECTURE.md`, `docs/AISDLC.md`, `docs/guide/{02-routing,03-plan,07-hooks,README,side-operate,
  side-understand}.md` (retiring combined `spec`+`plan` approval in `03-plan.md`), `hooks/README.md`,
  `hooks/REFERENCE.md`, `hooks/go/verification.md` (replacing `FuzzFlowRows` replay instructions with `FuzzFlowParse`),
  `CONTEXT.md`, `CONTRIBUTING.md`, and `THIRD_PARTY_NOTICES.md` to document the five-verb `agx flow` engine, clone-local
  snapshots, `plan.md`/`brief.md` checkboxes, `--for <tool>`, and `SessionStart` flow hint, replacing every link to the
  9 deleted skill references with links to `skills/execute/references/flow.md` or
  `skills/routing/references/native-plan-tracking.md`.
- Update `docs/surfaces/{antigravity,codex,copilot-cli}.md` (fixing links to `native-plan-projection.md` ->
  `native-plan-tracking.md` and `flow-state.md` -> `flow.md`) without altering existing inline `Verified on ...` probe
  stamps or `docs/surfaces/README.md` review dates.

**Step 3: Add ADR 0028 amendment/supersession banners and repair dead inbound links in the 12 earlier ADRs**

- Add a concise top banner below the `# ` heading of ADRs `0008`, `0009`, `0012`, `0013`, `0014`, `0015`, `0016`,
  `0019`, `0020`, `0021`, and `0023` (`Amended by [0028](0028-flow-is-a-transition-engine-without-state-tsv.md) ...`),
  and on ADR `0017` (`Superseded, except for retained storage, formatting, slice-ownership, and session-budget rules, by
  [0028](0028-flow-is-a-transition-engine-without-state-tsv.md).`), matching existing ADR banner style.
- Replace or de-link (inline code) any Markdown link `](...skills/...)` inside those 12 ADRs pointing to the 9 deleted
  skill reference files so `skill-inbound-anchor` passes without erasing historical prose.

**Step 4: Format ONLY `task-12`'s owned files and verify zero dead inbound links or stale active-doc tokens**

Run: `npx prettier --write docs/ARCHITECTURE.md docs/AISDLC.md docs/guide/02-routing.md docs/guide/03-plan.md docs/guide/07-hooks.md docs/guide/README.md docs/guide/side-operate.md docs/guide/side-understand.md docs/surfaces/antigravity.md docs/surfaces/codex.md docs/surfaces/copilot-cli.md hooks/README.md hooks/REFERENCE.md hooks/go/verification.md CONTEXT.md CONTRIBUTING.md THIRD_PARTY_NOTICES.md docs/adr/0008-every-intent-gets-an-approved-spec.md docs/adr/0009-size-decides-only-the-small-fix-path.md docs/adr/0012-flow-state-is-a-verb-on-the-hook-binary.md docs/adr/0013-proportional-delivery-paths.md docs/adr/0014-approval-and-pushback.md docs/adr/0015-ownership-and-forwarding.md docs/adr/0016-git-write-ownership.md docs/adr/0017-flow-state-v2.md docs/adr/0019-output-and-skill-structure.md docs/adr/0020-environment-and-platform.md docs/adr/0021-delegation-and-severity.md docs/adr/0023-agx-is-the-agentics-command-line-tool.md && node -e "const fs=require('fs'); const deadLink=/\]\([^)]*(?:flow-state|flow-commands|flow-approval-and-audit|flow-evidence|plan-divergence-and-trail|run-template|plan-readiness|native-plan-projection|emission)\.md/i; const active=['docs/ARCHITECTURE.md','docs/AISDLC.md','docs/guide/02-routing.md','docs/guide/03-plan.md','docs/guide/07-hooks.md','docs/guide/README.md','docs/guide/side-operate.md','docs/guide/side-understand.md','docs/surfaces/antigravity.md','docs/surfaces/codex.md','docs/surfaces/copilot-cli.md','hooks/README.md','hooks/REFERENCE.md','hooks/go/verification.md','CONTEXT.md','CONTRIBUTING.md','THIRD_PARTY_NOTICES.md']; const adrs=['docs/adr/0008-every-intent-gets-an-approved-spec.md','docs/adr/0009-size-decides-only-the-small-fix-path.md','docs/adr/0012-flow-state-is-a-verb-on-the-hook-binary.md','docs/adr/0013-proportional-delivery-paths.md','docs/adr/0014-approval-and-pushback.md','docs/adr/0015-ownership-and-forwarding.md','docs/adr/0016-git-write-ownership.md','docs/adr/0017-flow-state-v2.md','docs/adr/0019-output-and-skill-structure.md','docs/adr/0020-environment-and-platform.md','docs/adr/0021-delegation-and-severity.md','docs/adr/0023-agx-is-the-agentics-command-line-tool.md']; const hits=[]; for (const f of [...active,...adrs]) if (deadLink.test(fs.readFileSync(f,'utf8'))) hits.push('dead-link:'+f); const stale=/state\.tsv|agx flow (?:log|status|where|bind|path|audit)|FLOW_WORK_ROOT|FuzzFlowRows|approve the spec and start the plan in one reply/i; const histNote=/\b(?:archived|historical|retired|replaced|superseded|pre-0028)\b/i; for (const f of active) { const lines=fs.readFileSync(f,'utf8').split(/\r?\n/); lines.forEach((l,i)=>{ if (stale.test(l) && !histNote.test(l)) hits.push('stale:'+f+':'+(i+1)); }); } if (hits.length) { console.error(hits); process.exit(1); }"`
Expected: PASS (exit `0`, zero dead inbound links and zero stale operational doc descriptions, allowing only explicitly
annotated historical/archived notes).

</details>

---

### Task 11: Migrate active eval banks, skills.yaml, bank tests, and run final gate

- [ ] Complete task-11

**ID:** task-11 **Dependencies:** task-9, task-10, task-12 **Parallel group:** H **Tier:** Standard **Role:** outcome
**Packet review:** no **Covers:** spec.md Success Criteria 1, 6, 7, 8

**Target model:** gemini-4-neon

**Effort:** unbound

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/conformance/flow_fixtures_test.go`
- Modify: `.github/evals/skills.yaml`
- Modify: `.github/evals/skills/decompose.md`
- Modify: `.github/evals/skills/diagnose.md`
- Modify: `.github/evals/skills/execute.md`
- Modify: `.github/evals/skills/forge.md`
- Modify: `.github/evals/skills/gate.md`
- Modify: `.github/evals/skills/gh.md`
- Modify: `.github/evals/skills/hillclimb.md`
- Modify: `.github/evals/skills/intent.md`
- Modify: `.github/evals/skills/prototype.md`
- Modify: `.github/evals/skills/recall.md`
- Modify: `.github/evals/skills/review.md`
- Modify: `.github/evals/skills/routing.md`
- Modify: `.github/evals/skills/routing.trigger.json`
- Modify: `.github/evals/skills/scaffold.md`
- Modify: `.github/evals/skills/spec.md`
- Modify: `.github/evals/skills/tdd.md`
- Modify: `.github/evals/skills/triage.md`
- Modify: `.github/evals/skills/zealot.md`
- Modify: `.github/evals/skills/subjects/decompose.md`
- Modify: `.github/evals/skills/subjects/execute.md`
- Modify: `.github/evals/skills/subjects/forge.md`
- Modify: `.github/evals/skills/subjects/gate.md`
- Modify: `.github/evals/skills/subjects/intent.md`
- Modify: `.github/evals/skills/subjects/recall.md`
- Modify: `.github/evals/skills/subjects/review.md`
- Modify: `.github/evals/skills/subjects/routing.md`
- Modify: `.github/evals/skills/subjects/scaffold.md`
- Modify: `.github/evals/skills/subjects/spec.md`
- Modify: `.github/evals/skills/subjects/tdd.md`
- Modify: `.github/evals/skills/subjects/triage.md`
- Modify: `.github/evals/workspace/README.md`
- Modify: `.github/evals/workspace/decompose.md`
- Modify: `.github/evals/workspace/diagnose.md`
- Modify: `.github/evals/workspace/execute.md`
- Modify: `.github/evals/workspace/gate.md`
- Modify: `.github/evals/workspace/intent.md`
- Modify: `.github/evals/workspace/spec.md`
- Modify: `.github/evals/workspace/tdd.md`
- Modify: `.github/evals/consistency/t18/prompt.md`
- Modify: `.github/evals/consistency/t18/graders/behavior.md`
- Modify: `.github/evals/consistency/t21/prompt.md`
- Modify: `.github/tools/src/evals/bank/subject-dev-banks.test.ts`
- Modify: `.github/tools/src/evals/workspace/workspace-bank-checks.test.ts`

**Acceptance Criteria:**

- `.github/evals/skills.yaml` marks every edited skill that was previously `passing` (`diagnose`, `forge`, `gh`, `git`,
  `hillclimb`, `principles`, `prototype`, `recall`, `review`, `scaffold`, `tdd`, `triage`, `zealot`) as `eval-status:
  not-run` and removes `grading-method`, so `eval-digest` conformance passes honestly until behavioral evals are re-run
  and stamped.
- Active skill banks (including `gh.md`, `hillclimb.md`, `prototype.md`), subject files, workspace banks (including
  `workspace/decompose.md`, `execute.md` `happy`, and `spec.md` `align-approved` updated from `branch: main` to feature
  branches matching their migrated fixtures), and `consistency/{t18,t21}` bump their bank versions with dated
  comparability-reset headers (updating `Identity:` where present) and bump trigger-set versions (`routing.trigger.json`
  and any other `<skill>.trigger.json` whose description/`Don't use when`/jobs changed) BEFORE freezing for Step 5
  evaluation, while explicitly documenting why unchanged banks (`git.md`, `principles.md`) and unchanged trigger sets do
  not assert the changed flow-tracking behavior (per `.github/evals/skills/README.md` Change rule); all updated banks
  assert the five-verb `agx flow` engine, canonical `- [ ] Complete <task-id>` checkboxes, `--for <tool>` paired native
  tracker updates, sequential full-chain approvals, state-free `execute fix` (including post-Step-3 small-fix
  reassessment failure in `gate.md`), `gate` reconciliation and `divergences.md` surviving Step 4 tidy, rejecting
  unconfirmed prior-session or other-author `Test-Declined:` records in `gate` Step 8 (`TM-05`), and redacting
  secrets/internal URLs/personal paths from `Red-Run:` `Output:` excerpts (`TM-09`), with zero assertions expecting
  `state.tsv`, `waive` rows, combined `spec`+`plan` approval, or `agx flow log`.
- `.github/tools/src/evals/bank/subject-dev-banks.test.ts` and
  `.github/tools/src/evals/workspace/workspace-bank-checks.test.ts` stay strictly Go-free Node tests (preserving Go-free
  `test-evals.yml` and `test-evals-native.yml` per `ENGINE.md:113`), migrated off retired `text=` approval hashes,
  controller-audit assertions, and `state.tsv` intent rows while preserving meaningful negative test assertions (with
  the `intent` coverage bank checking `git config --local --get branch.feat/shift-export.agentics-flow`, absence of
  `state.tsv`, and absence of unapproved snapshots via pure `git`/POSIX checks); `workspace-bank-checks.test.ts`
  explicitly scrubs any directory containing `agx`/`agx.exe` from `PATH` and verifies `command -v agx` returns non-zero
  for `agx: absent` scenarios, AND loads/merges/stages every scenario bank under `.github/evals/workspace/*.md`
  (excluding `README.md`) against its bundled fixture.
- `hooks/go/internal/conformance/flow_fixtures_test.go` (running in Go-provisioned `npm run test:hooks`,
  `plugin:validate`, and CI `validate.yml` jobs across Linux/macOS/Windows, resolving the repo root via
  `hosttest.Checkout(t)` independently of CWD) builds an isolated native `agx` binary from this checkout into
  `t.TempDir()`, seeds temp Git repos from all 6 bundled fixtures' `files/` and `workspace.json`, and asserts exact
  intended `agx flow` phase, branch binding, and approval status (never relying on ambient `PATH`).
- Holdout blinding boundary: agents never open, list, search, read, format (`npm run format`), or modify
  `.github/evals/holdout/`; repository-owned read-only gates (`npm run plugin:validate`, `npm run format:check`, and
  `index.test.ts`, required by `AGENTS.md`) run as read-only validators and if any diagnostic mentions
  `.github/evals/holdout/`, execution halts immediately for blinded maintainer-only external resolution without opening
  holdout files.
- Full deterministic gate passes (including checkout-wide `index.test.ts`, `flow_fixtures_test.go`, `npm run
  test:boundaries`, `npm run test:typecheck`, `git diff --exit-code` on all eight protected release/module/manifest
  files, whole-`skills/` retired-token scan, `make -C hooks/go build-all && make -C hooks/go verify && npm run
  test:hooks && npm run plugin:validate && npm run test:evals && npm run format:check`).
- Release-blocking behavioral skill eval cycles (`evals cycle --baseline <main-snapshot-dir>`, verified via `evals
  decide` reaching `verdict: keep` and `passing` current classifications, running confirmation cycles on `run again` and
  revising/rerunning on `revert` or failing classifications) and workspace smoke runs (`evals workspace`, inspected via
  `evals report` confirming `outcome: complete`, passing checks, and passing scorecards) run under the maintainer/user
  with provider credentials BEFORE ticking `task-11` / entering `gate`, followed by maintainer-only `evals stamp` from
  each `decide`-printed `stamp from:` directory and re-running `npm run plugin:validate && npm run format:check` on the
  final post-stamp tree (reported in PR `## Verification`).

**Steps:**

<details>
<summary>Steps 1-5: Update bank tests to fail red, migrate skills.yaml and active banks, run full deterministic gate and behavioral evals</summary>

**Step 1: Update `subject-dev-banks.test.ts` and `workspace-bank-checks.test.ts`, add `flow_fixtures_test.go`, and verify red failure**

- Migrate `.github/tools/src/evals/bank/subject-dev-banks.test.ts` (replacing retired `hashes: spec.md text=` and
  controller-audit checks with `agx flow` receipt / sequential-approval / negative checks) and
  `.github/tools/src/evals/workspace/workspace-bank-checks.test.ts` (strictly Go-free Node tests: replacing `state.tsv`
  intent row checks with pure `git`/POSIX checks for `branch.feat/shift-export.agentics-flow`, absence of `state.tsv`,
  and absence of unapproved snapshots; isolating `agx: absent` scenarios by scrubbing every directory containing `agx`
  or `agx.exe` from `PATH` and asserting `command -v agx` fails; and adding a test that loads, merges, and stages every
  scenario bank under `.github/evals/workspace/*.md`, explicitly excluding `README.md`, against its bundled fixture).
- Create `hooks/go/internal/conformance/flow_fixtures_test.go` using `hosttest.Checkout(t)` (CWD-independent) to build
  an isolated native `agx` binary from `hooks/go/cmd/hook` into `t.TempDir()`, seed temp repos for all 6 bundled
  fixtures from `workspace.json` + `files/`, and assert exact intended `agx flow` phase, branch binding, and approval
  status (running in Go-provisioned `npm run test:hooks` and `validate.yml` without requiring Go in `test-evals.yml`).
- Run: `node --test .github/tools/src/evals/bank/subject-dev-banks.test.ts .github/tools/src/evals/workspace/workspace-bank-checks.test.ts`
  Expected: FAIL against the unmigrated active banks (proving real red tests before bank edits).

**Step 2: Update `.github/evals/skills.yaml`, version/migrate the 17 skill banks, `routing.trigger.json`, and 12 subjects**

- In `.github/evals/skills.yaml`, set `eval-status: not-run` and remove `grading-method` for all 13 edited skills
  previously marked `passing` (`diagnose`, `forge`, `gh`, `git`, `hillclimb`, `principles`, `prototype`, `recall`,
  `review`, `scaffold`, `tdd`, `triage`, `zealot`).
- For each of the 17 edited skill banks in `.github/evals/skills/` (including `gh.md`, `hillclimb.md`, and
  `prototype.md`, never touching `.github/evals/holdout/`): bump the bank version, add the dated comparability-reset
  header line (and update `Identity:` if present) per `.github/evals/skills/README.md` Change rule, and replace
  `state.tsv`, `agx flow log`, `agx flow where`, `text=` hashes, routine combined approval, `waive` row assertions, and
  `Controller audit:` with the ADR 0028 five-verb transition engine, sequential approvals, checkbox progress, paired
  native tracker updates, state-free `execute fix`, post-Step-3 small-fix reassessment failure, `divergences.md`
  surviving Step 4 tidy, unconfirmed prior-session/other-author `Test-Declined:` rejection (`TM-05`), and redacted
  `Red-Run:` `Output:` excerpts (`TM-09`); update the 12 paired subjects; bump `routing.trigger.json`'s version (and
  update/bump any other `<skill>.trigger.json` whose description/`Don't use when`/jobs changed), and record in the task
  report and PR description why unchanged banks (`git.md`, `principles.md`) and unchanged trigger sets do not assert
  the changed flow-tracking behavior.

**Step 3: Version/migrate the 7 workspace banks, `workspace/README.md`, and `consistency/{t18,t21}`**

- For each of the 7 edited workspace banks (`.github/evals/workspace/{decompose,diagnose,execute,gate,intent,spec,
  tdd}.md`): bump the bank version with a dated comparability-reset header, switch `branch: main` to the fixture feature
  branch in `decompose.md`, `execute.md` (`happy` / `single-task-plan`), and `spec.md` (`align-approved`), and update
  workspace checks to assert absence of `state.tsv`, presence of captured clone-local bindings/snapshots (pure `git`/
  POSIX checks in `intent.md` coverage bank; mounted `agx flow` checks in containerized `evals workspace` banks),
  canonical checkboxes, `divergences.md`, and `Red-Commit:` / redacted `Red-Run:` / confirmed `Test-Declined:`; update
  `.github/evals/workspace/README.md`.
- Update `.github/evals/consistency/t18/{prompt,graders/behavior}.md` (replacing retired combined `spec`+`plan` offer,
  text hash, and approval row with sequential spec-approved + changed-unapproved-plan handoff) and
  `.github/evals/consistency/t21/prompt.md` (dropping the `unassigned/state.tsv` premise while preserving the execute
  small-fix repair-ladder scenario).

**Step 4: Format owned files only and run whole-`skills/` scan, protected-file guard, and full deterministic gate**

Run: `npx prettier --write .github/evals/skills.yaml .github/evals/skills/ .github/evals/workspace/ .github/evals/consistency/t18/ .github/evals/consistency/t21/prompt.md .github/tools/src/evals/bank/subject-dev-banks.test.ts .github/tools/src/evals/workspace/workspace-bank-checks.test.ts && node -e "const fs=require('fs'),path=require('path'); const re=/state\.tsv|ledger\.tsv|closed\.tsv|agx flow (?:log|where|audit)|flow-state\.md|flow-commands\.md|flow-approval-and-audit\.md|flow-evidence\.md|plan-divergence-and-trail\.md|run-template\.md|plan-readiness\.md|native-plan-projection\.md|emission\.md|controller audit|waive[\s\x60]+row/i; const walk=(p)=>fs.statSync(p).isDirectory()?fs.readdirSync(p).flatMap(e=>walk(path.join(p,e))):[p]; const hits=walk('skills').filter(f=>re.test(fs.readFileSync(f,'utf8'))); if (hits.length) { console.error(hits); process.exit(1); }" && base=$(git merge-base HEAD main) && git diff --exit-code "$base..HEAD" -- hooks/SHA256SUMS hooks/go/go.mod .claude-plugin/plugin.json .antigravity-plugin/plugin.json .codex-plugin/plugin.json .github/plugin/plugin.json .claude-plugin/marketplace.json .agents/plugins/marketplace.json && git diff --exit-code HEAD -- hooks/SHA256SUMS hooks/go/go.mod .claude-plugin/plugin.json .antigravity-plugin/plugin.json .codex-plugin/plugin.json .github/plugin/plugin.json .claude-plugin/marketplace.json .agents/plugins/marketplace.json && make -C hooks/go build-all && make -C hooks/go verify && npm run test:hooks && node --test .github/tools/src/conformance/domains/skills/index.test.ts && npm run plugin:validate && npm run test:evals && npm run format:check`
Expected: PASS (exit `0`, zero retired tokens anywhere in `skills/`, zero diff on protected files, all 6 binaries
verified, `flow_fixtures_test.go` passing in `npm run test:hooks`, zero conformance/typecheck/boundary/tool/eval/
formatting failures; if `plugin:validate`, `index.test.ts`, or `format:check` reports a diagnostic referencing
`.github/evals/holdout/`, halt immediately without opening holdout files and hand off to the maintainer for blinded
external resolution).

**Step 5: Run release-blocking behavioral eval cycles and workspace smoke runs before ticking `task-11` (runner: maintainer/user with provider credentials)**

Run (maintainer/user with provider CLI credentials — no CI job runs models — BEFORE ticking `- [x] Complete task-11` or
entering `gate`, with all Step 2–3 revised banks frozen and a baseline snapshot of `main` captured in
`<main-snapshot-dir>`):
- For each edited skill (`routing`, `intent`, `spec`, `decompose`, `execute`, `gate`, `recall`, `triage`, `review`,
  `tdd`, `diagnose`, `scaffold`, `forge`, `gh`, `git`, `hillclimb`, `principles`, `prototype`, `zealot`):
  `node .github/tools/src/evals/cli/main.ts cycle --skill <name> --baseline <main-snapshot-dir> --claude claude-haiku-5-5 --out .github/evals/runs/<name>`
  (plus `node .github/tools/src/evals/cli/main.ts trigger --skill routing --claude claude-haiku-5-5 --out .github/evals/runs/routing-trigger`
  for `routing` and any other skill with a bumped `.trigger.json`), followed by
  `node .github/tools/src/evals/cli/main.ts aggregate --results .github/evals/runs/<name>` and
  `node .github/tools/src/evals/cli/main.ts decide --results .github/evals/runs/<name>`.
  - **Verdict handling (`ENGINE.md:2234-2246`):** `decide` exits `0` for `keep`, `run again`, and `revert`. Inspect the
    `classification:` line printed by `evals cycle` together with `verdict:` and `stamp from:` printed by `evals decide`:
    - On `verdict: run again`: run a confirmation cycle on the unchanged content into `.github/evals/runs/<name>-confirm`
      and re-run `node .github/tools/src/evals/cli/main.ts decide --results .github/evals/runs/<name> --confirm .github/evals/runs/<name>-confirm`.
    - On `verdict: revert` or any non-`passing` current lane `classification:` from `cycle` (`needs-revision`,
      `provider-divergent`, incomplete): hold stamping and `gate`, revise the offending skill against the frozen bank
      (per `CONTRIBUTING.md`), and re-run the cycle until `verdict: keep` and `classification: passing` hold (or
      escalate a documented reviewer decision in PR `## Verification`).
    - On `verdict: keep` (from `decide`) and `classification: passing` (from `cycle`): record the exact
      `stamp from: <dir>` path printed by `decide`.
- For each updated workspace bank scenario (`decompose`, `intent`, `spec`, `execute`, `gate`, `diagnose`, `tdd`; using
  Docker `--image` for Claude subjects as documented in each bank):
  `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill <skill> --scenario "<heading>" --claude claude-haiku-5-5 [--image <docker-image>] --out .github/evals/runs/ws-<skill>-<scenario>`
  followed by `node .github/tools/src/evals/cli/main.ts report --results .github/evals/runs/ws-<skill>-<scenario>`
  (because `workspace` exits `0` regardless of rubric verdict per `ENGINE.md:1605`, inspect the `report` output,
  `terminal.json` `outcome: complete`, deterministic checks, and workspace scorecards to confirm every required
  assertion passes; fix and re-run if any required check or assertion fails).
- Maintainer-only stamping after reading complete retained cycle evidence (never from standalone `run`, workspace smoke
  roots, or incomplete cycles, per `ENGINE.md` and `CONTRIBUTING.md`):
  `node .github/tools/src/evals/cli/main.ts stamp --results <stamp-from-dir> --skill <name>`
  followed by final post-stamp verification: `npx prettier --write .github/evals/skills.yaml && npm run plugin:validate && npm run format:check`.
Expected: PASS (`evals cycle` prints `classification: passing`, `evals decide` prints `verdict: keep` and
`stamp from: <dir>`, `evals report` confirms `outcome: complete` and passing checks/scorecards on all workspace runs,
final post-stamp `plugin:validate && format:check` exits `0`, and tool, model, revision, base/head scores, and any
criterion below the bar are recorded in PR `## Verification`).

</details>

---

## Acceptance Criteria

- Running a full-chain flow, brief flow, and small fix creates zero `state.tsv`, `unassigned/state.tsv`, `ledger.tsv`,
  or `closed.tsv` files anywhere in the worktree or `<git-common-dir>`.
- All 8 `spec.md` Success Criteria and all 7 accepted threat-model mitigations (`TM-02`–`TM-07`, `TM-09`) are verified
  by passing Go and TypeScript tests plus the release-blocking behavioral skill eval cycles and workspace runs
  (maintainer/user with provider credentials).
- Complete deterministic Outcome proof command (`make -C hooks/go build-all && make -C hooks/go verify && npm run
  test:hooks && npm run plugin:validate && npm run test:evals && npm run format:check`) exits `0`, and updated
  behavioral skill evals (`evals cycle` and `evals workspace`) pass cleanly under maintainer/user execution (with final
  post-stamp `plugin:validate && format:check` clean before ticking `task-11`).

## Constraints

- **Implementation targets:** The planning driver was `gemini-4-neon` on Antigravity at `thought_level: xhigh`.
  Unpinned Standard tasks (`task-3`, `task-6`, `task-8`, `task-11`) retain `gemini-4-neon` with unbound effort.
  All Deep tasks (`task-1`, `task-2`, `task-5`, `task-7`, `task-9`, `task-10`) use `gpt-6.3-astra` on `codex` with
  `reasoningEffort: high`. On `claudeAgent`, `task-4` uses `claude-opus-5-6` with `effort: high` and `task-12` uses
  `claude-sonnet-5-6` with `effort: medium`. Use T3 Code `delegate_task` for the pinned targets. No fallbacks.
- **Performance:** Retain pure-Go fast repository discovery (`hooks/go/internal/flow/repo.go`) and zero-spawn
  `SessionStart` fail-open path so hook startup latency remains within the existing `hooks/go` latency budget.
- **Compatibility:** Identical behavior on Linux, macOS, and Windows (Bash and PowerShell), including concurrent Git
  worktrees (local host verified during execution; Linux, macOS, and Windows matrix verified by CI `validate.yml` jobs);
  historical `state.tsv` files in archived `docs/specs/` folders stay untouched; zero dual compatibility shim.
- **Dependencies:** Go `1.27.4` (`hooks/go/go.mod`, zero external `require`/`replace` directives per `area-go-require`),
  Node `>=26.13.1` (including built-in `node:sqlite`), npm `>=12.2.2`, existing pinned devDependencies in `package.json`
  (`prettier` `3.10.3`, `typescript` `7.1.2`); no new packages added.
- **Non-goals:** Modifying `command-guardian`/`release-guardian`/`secrets-guardian`, adding a `PreToolUse` approval or
  edit-blocking hook in v1, direct agent inspection/formatting/modification of `.github/evals/holdout/`, editing
  `hooks/SHA256SUMS` or plugin/marketplace version fields, or adding a sixth top-level `agx flow` verb / `--json` output.
- **Verification stop:** Release-blocking verification ends when (1) `task-1` through `task-12` pass locally and the
  deterministic Outcome proof command (`make -C hooks/go build-all && make -C hooks/go verify && npm run test:hooks &&
  npm run plugin:validate && npm run test:evals && npm run format:check`) exits `0`, (2) CI `validate.yml` platform
  jobs confirm Linux, macOS, and Windows locking/permission/path behavior and `flow_fixtures_test.go`, and (3)
  maintainer/user behavioral skill eval cycles (`evals cycle --baseline <main-snapshot-dir>`, verified via `evals
  decide` reaching `verdict: keep` and `passing` current classifications, running confirmation runs on `run again` and
  revising/rerunning on `revert` or non-`passing` lanes) and workspace smoke runs (`evals workspace`, inspected via
  `evals report` confirming `outcome: complete`, passing checks, and passing scorecards) pass before ticking `task-11` /
  entering `gate`, followed by maintainer-only `evals stamp` from each `decide`-printed `stamp from:` directory and a
  final post-stamp `npm run plugin:validate && npm run format:check` pass on the final tree (reported in PR
  `## Verification`).
- **Optional confidence work:** `make -C hooks/go bench` hook latency comparison against baseline, and mutation testing
  (`make -C hooks/go mutation PKG=./internal/flow`, `npm run test:mutation`).
- **User-environment effects:** none for deterministic execution (`task-1` through `task-12` and `task-11` Step 4 run
  strictly inside this worktree and isolated temp directories with zero browser launches, authentication prompts, global
  config edits, or installed-plugin mutations); release-blocking `task-11` Step 5 executes paid provider CLIs using the
  maintainer's own credentials and Docker containers (`--image`) on the maintainer's host.
