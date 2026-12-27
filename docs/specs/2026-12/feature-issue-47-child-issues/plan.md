---
derived-from: [spec.md]
---

# Plan: Consistent Command Guardian policy and parsing across routes

> **For execution:** Use the `execute` skill. It implements tasks one at a time and parallelizes verified-independent
> groups.

**Goal:** Command Guardian, Release Guardian, Secrets Guardian, and the Codex hook adapter enforce one shared, fail-closed parsing and policy contract across all eight sub-issues of [#47](https://github.com/muehz/agentics/issues/47) with verified cross-surface tests, updated docs, and a reproducible `hooks/SHA256SUMS` manifest.

**Why now:** Divergent parsers and partial rules across the Go guardians leave active policy bypasses alongside false positives on ordinary developer commands.

**Biggest risk:** Tightening ambiguous syntax (`--dry-run`, CR/CRLF heredocs, dynamic operands, Codex `permission_mode` NUL) or migrating shared tables can break existing commands or surface tests unless every task pairs positive and negative controls and `task-16` verifies `skillcompat`, ≥90% Go coverage, and `npm run plugin:validate`.

**Size:** 6 slices, 16 tasks (16 outcome, 0 support) in 13 parallel groups, with the skeleton path task-1 to task-16.

**Outcome proof:** Run `make -C hooks/go build-all && make -C hooks/go verify && COVERAGE=1 RUNNER_TEMP="$(mktemp -d)" sh -c 'node .github/tools/src/scripts/ci-hooks-test.ts test && node .github/tools/src/scripts/ci-hooks-test.ts floor' && npm run plugin:validate` from the repository root (PowerShell equivalent: `make -C hooks/go build-all; if ($LASTEXITCODE -eq 0) { make -C hooks/go verify }; if ($LASTEXITCODE -eq 0) { $env:COVERAGE='1'; $env:RUNNER_TEMP=[IO.Path]::GetTempPath(); node .github/tools/src/scripts/ci-hooks-test.ts test; if ($LASTEXITCODE -eq 0) { node .github/tools/src/scripts/ci-hooks-test.ts floor } }; if ($LASTEXITCODE -eq 0) { npm run plugin:validate }`); observable result: every Go package test (including `cmd/hook` cross-surface synthetic payload regressions, `internal/skillcompat`, and negative tests for #26, #32, #36–#41) passes, `ci-hooks-test.ts floor` confirms ≥90% module statement coverage, all six platform binaries verify `IDENTICAL` against `hooks/SHA256SUMS` (and `bin/agx.exe` verifies `IDENTICAL` or `BUILT`), and `npm run plugin:validate` exits `0`.

**Skeleton path:** Topological listing of all 16 `outcome` tasks (Groups B and C execute in parallel, and S1/S2/S3 qualify as parallel lanes): `task-1` → `task-2` → `task-6` → `task-3` → `task-7` → `task-8` → `task-4` → `task-5` → `task-11` → `task-9` → `task-10` → `task-12` → `task-13` → `task-14` → `task-15` → `task-16`.

**Dispatch surface:** Antigravity

**Scope:**

- **In scope:** All eight sub-issues of #47 (#26, #32, #36, #37, #38, #39, #40, #41), shared stdlib-only Go parsers under `hooks/go/internal/`, cross-surface synthetic tests in `hooks/go/cmd/hook/`, `hooks/README.md`, `docs/surfaces/codex.md`, and `hooks/SHA256SUMS`.
- **Out of scope:** Pull request merges, forced pushes to `main`/`master`, GitHub release publishing, non-shell interpreter script files (`python`, `node`, `perl`, `ruby`, `awk`, `make`), ordinary GitHub MCP `delete_file` outside protected settings/hook paths, Antigravity `transcriptPath`/`modelName` `NULOnly` deferral changes, and unrelated workflow skills.
- **Non-negotiables:** Standard-library Go `1.27.4` only in `hooks/go` (`CGO_ENABLED=0`, zero external `require`/`replace`), byte-for-byte reproducible builds against `hooks/SHA256SUMS`, inert synthetic fixtures that never execute commands, preserved per-guard escape hatches (`COMMAND_GUARD_MODE=warn`, `COMMAND_GUARD_ALLOWLIST`, `AGX_RELEASE_RECORD`), and public-repository hygiene.

## Task index

| ID      | Slice | Task                                                                  | Role    | Tier     | Target model      | Effort    | Dependencies                     | Parallel group |
| ------- | ----- | --------------------------------------------------------------------- | ------- | -------- | ----------------- | --------- | -------------------------------- | -------------- |
| task-1  | S1    | Move Codex `permission_mode` NUL validation into `codexNormalize`     | outcome | Standard | `gemini-4-neon`   | `unbound` | none                             | A              |
| task-2  | S2    | Add hyphen namespace separator to `toolname.Base`                     | outcome | Light    | `gemini-helium`   | `unbound` | none                             | B              |
| task-3  | S2    | Enforce strict GitHub MCP `draft` checks and catalog isolation        | outcome | Deep     | `gemini-4-carbon` | `unbound` | task-2                           | C              |
| task-4  | S2    | Add fixed-safety CLI parity rule for `gh repo delete`                 | outcome | Standard | `gemini-4-neon`   | `unbound` | task-3                           | D              |
| task-5  | S2    | Apply settings and Git-hook protections to GitHub MCP file tools      | outcome | Deep     | `gemini-4-carbon` | `unbound` | task-4                           | E              |
| task-6  | S3    | Define shared `kubectl` v1.32 and `helm` v3.17 grammars in `argv`     | outcome | Standard | `gemini-4-neon`   | `unbound` | none                             | B              |
| task-7  | S3    | Migrate Release Guardian to shared grammars and `--dry-run=client`    | outcome | Deep     | `gemini-4-carbon` | `unbound` | task-6                           | C              |
| task-8  | S3    | Migrate Secrets Guardian to shared `kubectl` and `helm` grammars      | outcome | Deep     | `gemini-4-carbon` | `unbound` | task-6                           | C              |
| task-9  | S4    | Unify POSIX here-document parsing and boundary provability            | outcome | Deep     | `gemini-4-carbon` | `unbound` | none                             | G              |
| task-10 | S4    | Align Git commit-message blanking and commit-heredoc stripping        | outcome | Deep     | `gemini-4-carbon` | `unbound` | task-5, task-9                   | H              |
| task-11 | S5    | Add shared `curl` and POSIX destination parsers to `internal/argv`    | outcome | Standard | `gemini-4-neon`   | `unbound` | task-6                           | F              |
| task-12 | S5    | Close local shell and PowerShell script inspection blind spots        | outcome | Deep     | `gemini-4-carbon` | `unbound` | task-9                           | I              |
| task-13 | S5    | Export unified PowerShell binder and migrate `script_chain` targets   | outcome | Standard | `gemini-4-neon`   | `unbound` | task-11, task-12                 | J              |
| task-14 | S5    | Migrate Command Guardian destination rules and delete legacy loops    | outcome | Deep     | `gemini-4-carbon` | `unbound` | task-5, task-10, task-13         | K              |
| task-15 | S6    | Add cross-surface synthetic regressions and update hook documentation | outcome | Standard | `gemini-4-neon`   | `unbound` | task-1, task-7, task-8, task-14  | L              |
| task-16 | S6    | Rebuild `hooks/SHA256SUMS` and execute full Outcome proof             | outcome | Standard | `gemini-4-neon`   | `unbound` | task-15                          | M              |

---

## Provenance

- **Challenged:** yes 2026-12-26
- **Result:** pass
- **Coverage:** 9 items, 0 uncovered, 0 partial, 0 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.1
- **Validated:** 2026-12-26, rows 1-10 all run
- **Plan review:** READY — 0 critical, 0 important, 10 minor, 4 informational, rev 1, run 1
- **Review scope:** every task (6 slices, 16 tasks, full delivery approach and implementation targets); all 10 Minor findings resolved in place without altering scope
- **Proportionality:** pass — skeleton `task-1`→`task-16`, 0 tasks ahead of it (0 support); 16 outcome / 0 support tasks; signals fired: none

</details>

---

## Plan challenge

**Challenge record:**

1. Target `plan.md`, scope delivery boundaries, task dependencies, parallel lanes, Outcome proof, verification seams, and implementation target bindings for issue #47 and its eight sub-issues (source `spec.md` approved 2026-12-26, `challenge spec.md` ok 2026-12-25, `intent.md` approved 2026-12-25).
2. Executed 2026-12-26, 1 round asked and answered, Q1 to Q2.
3. Resolutions: Q1 — user accepted the recommendation to keep `**Lane:** yes` on S1, S2, and S3 (disjoint file sets; enables parallel lane worktrees targeting `feat/issue-47-child-issues` while single-checkout waves remain valid); Q2 — user accepted the recommendation to keep the default Antigravity ladder targets (`gemini-helium` / `gemini-4-neon` / `gemini-4-carbon`, effort `unbound`, `Fallbacks: none`).
4. Remaining questions: none.
5. Concerns weighed and set aside: `hooks/README.md` and `docs/surfaces/codex.md` consolidation in S6 (`task-15`) keeps S1, S2, and S3 file sets strictly disjoint for parallel lanes (`resolved-by-answer`, Q1); single-checkout Go compile isolation across `internal/argv`, `internal/shellwords`, and `cmd/hook` is handled structurally via Parallel Groups A–M (`judged-not-worth-acting` beyond explicit group serialization); local toolchain check confirmed Go `1.27.4` and GNU `make` installed while Node `v26.12.1` vs `>=26.13.1` is captured in `## Risk Notes`.

## Approaches considered

**Architecture:** Consolidate all duplicated command-option tables (`kubectl` v1.32, `helm` v3.17, `curl`, POSIX file destinations) into pure zero-dependency grammars in `hooks/go/internal/argv`, unify POSIX here-document parsing and PowerShell provider parameter binding inside `hooks/go/internal/shellwords`, enforce Codex `permission_mode` NUL validation at the `internal/provider` normalization boundary, and migrate all guard consumers (`commandguard`, `releaseguard`, `secretsguard`) in the same tasks that delete the superseded guard-local tables and loops.

**Tech Stack:** Go `1.27.4` standard library only (`CGO_ENABLED=0`, `GOAMD64=v1`, `GOARM64=v8.0`, `-trimpath -buildvcs=false`), GNU `make`, Node.js tooling (`.github/tools/src/scripts/ci-hooks-test.ts`, `npm run plugin:validate`).

**Existing tools checked:**

- **Shared `kubectl`, `helm`, `curl`, and POSIX destination option grammars (`task-6`, `task-11`):** Checked `spf13/pflag` and existing `hooks/go/internal/argv` (`argv.Spec`/`argv.Scan`); external modules such as `spf13/pflag` violate the stdlib-only zero-dependency constraint of `hooks/go/go.mod`, so these grammars extend the existing in-repo `internal/argv` package directly.
- **Unified PowerShell provider parameter binder (`task-13`):** Checked PowerShell's native AST host (`pwsh`) and existing `hooks/go/internal/shellwords/ps_script.go` (`bindPSProviderOptions`); invoking `pwsh` violates the inert non-executing fixture and cross-OS latency contract, so `task-13` exports and generalizes the existing `ps_script.go` binder instead of building a new parser.
- **Unified POSIX here-document parser (`task-9`):** Checked existing `hooks/go/internal/shellwords/heredoc.go` (`readHeredocExtentsMode`) vs. `identifierDelimiters` (`readIdentifierOperator`); rather than building a third parser, `task-9` consolidates both callers onto the existing `heredoc.go` grammar and deletes the duplicate readers.
- **Multi-layer GitHub MCP file-write extractor (`task-5`):** Checked existing `hooks/go/internal/toolcall/writes.go` and `Call.ProofLayers()`; `task-5` extends the existing `toolcall` boundary layer rather than introducing a parallel envelope parser inside `commandguard`.

**Principles applied (checked against `spec.md` and this plan):**

- **`sequence-verifiable-units`:** Ordered S1–S6 into 16 single-turn tasks where each task starts with a failing test and ends with a passing package-scoped `go test` check, deferring full binary rebuild and `plugin:validate` to `task-16`; code-level commit-build and red-run self-test checks remain open until each `execute` task commit diff.
- **`separate-before-serializing-shared-state`:** Separated mutually independent packages into parallel lanes (S1, S2, S3 have zero overlapping files) and compile-safe parallel groups (Group B: `internal/toolname` + `internal/argv`; Group C: `internal/commandguard` + `internal/releaseguard` + `internal/secretsguard`), while structurally serializing tasks sharing `commandguard.go`, `settingsedit.go`, `internal/argv`, `internal/shellwords`, or `cmd/hook` into sequential groups and explicit dependency edges.
- **`migrate-callers-then-delete-legacy-apis`:** Paired every caller migration with deletion of its superseded helper or table in the exact same task (`task-7` deletes `kubectlValueFlagsRows`/`helmValueFlagsRows`; `task-8` deletes `kubectlSecretOptionRows`/`helmSecretOptionRows`/`kubectlRawSpec`; `task-9` deletes `identifierDelimiters`/`readParserOperator`/`walkHeredocBodies`; `task-10` deletes `commitMessageStart`; `task-14` deletes ad-hoc destination/PowerShell loops and duplicated `curlOptions`); grep-for-zero-remaining-callers self-test checks remain open until each migration task diff (`task-7`, `task-8`, `task-9`, `task-10`, `task-14`).

All solution choices trace directly to [spec.md](spec.md) `## Solution` and `## Scope Decisions` (rejected alternatives: special-casing only `github-mcp-server-`, keeping guard-local tables behind shims, and moving Antigravity `transcriptPath`/`modelName` NUL checks).

## Dependency Graph

```mermaid
flowchart TD
    T1["task-1: Codex permission_mode NUL (S1)"]
    T2["task-2: toolname hyphen separator (S2)"]
    T3["task-3: GitHub MCP rules & catalog (S2)"]
    T4["task-4: gh repo delete CLI parity (S2)"]
    T5["task-5: GitHub MCP protected files (S2)"]
    T6["task-6: argv kubectl/helm grammars (S3)"]
    T7["task-7: releaseguard dry-run=client (S3)"]
    T8["task-8: secretsguard kubectl/helm (S3)"]
    T9["task-9: shellwords unified heredocs (S4)"]
    T10["task-10: commandguard commit & heredocs (S4)"]
    T11["task-11: argv curl & POSIX dests (S5)"]
    T12["task-12: shellwords local scripts (S5)"]
    T13["task-13: shellwords PS binder & chain (S5)"]
    T14["task-14: commandguard destination rules (S5)"]
    T15["task-15: cross-surface tests & docs (S6)"]
    T16["task-16: SHA256SUMS & Outcome proof (S6)"]

    T2 --> T3 --> T4 --> T5
    T6 --> T7
    T6 --> T8
    T6 --> T11
    T5 --> T10
    T9 --> T10
    T9 --> T12
    T11 --> T13
    T12 --> T13
    T5 --> T14
    T10 --> T14
    T13 --> T14
    T1 --> T15
    T7 --> T15
    T8 --> T15
    T14 --> T15
    T15 --> T16
```

## Parallel Groups

| Group | Tasks                  | Can run concurrently because...                                                                                                                                    |
| ----- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A     | task-1                 | Single task (S1); compiles `cmd/hook` across internal packages so it runs against a quiescent tree in a single checkout while S1 remains an independent lane.      |
| B     | task-2, task-6         | Different files, mutually independent stdlib-only packages (`internal/toolname`, `internal/argv`), zero shared state, independent `go test` verification.          |
| C     | task-3, task-7, task-8 | Different files, mutually independent guard packages (`internal/commandguard`, `internal/releaseguard`, `internal/secretsguard`), zero mutual imports, clean `go test`. |
| D     | task-4                 | Serial inside S2 on `internal/commandguard/commandguard.go`; depends on `task-3`.                                                                                  |
| E     | task-5                 | Serial inside S2 on `commandguard.go`, `toolcall/writes.go`, and `cmd/hook/mcp_test.go`; depends on `task-4`.                                                      |
| F     | task-11                | Writes new files in `internal/argv`; depends on `task-6` and runs outside guard/`cmd/hook` groups so no concurrent test compiles `internal/argv` mid-edit.         |
| G     | task-9                 | Edits `internal/shellwords` heredoc files; serialized in a single checkout so no concurrent guard tests compile `internal/shellwords` mid-edit.                    |
| H     | task-10                | Edits `internal/commandguard` commit/heredoc paths and `cmd/hook/heredoc_dialect_test.go`; depends on `task-5` and `task-9`.                                       |
| I     | task-12                | Edits `internal/shellwords` local-script files; depends on `task-9`.                                                                                               |
| J     | task-13                | Exports `ps_script.go` binder and migrates `script_chain.go`; depends on `task-11` and `task-12`.                                                                  |
| K     | task-14                | Migrates all four `internal/commandguard` destination rules and deletes legacy loops; depends on `task-5`, `task-10`, and `task-13`.                               |
| L     | task-15                | Writes `cmd/hook` cross-surface regressions and updates `hooks/README.md` and `docs/surfaces/codex.md`; depends on `task-1`, `task-7`, `task-8`, and `task-14`.    |
| M     | task-16                | Rebuilds `hooks/SHA256SUMS` and runs the release-blocking Outcome proof; depends on `task-15`.                                                                     |

## Risk Notes

| Risk                                                                                                   | Impact | Mitigation                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kubectl` v1.32 / `helm` v3.17 missing a standard boolean flag causes false denials under `RoleUnknown` | H      | Transcribe complete global and per-subcommand value and boolean tables in `task-6`, verify exact-case `-r`/`-R` coexistence in `task-7`, and run `internal/skillcompat` in `task-15`/`task-16`; recover from any missed flag by adding the verified upstream v1.32/v3.17 flag row in `internal/argv` and rerunning `go test`. |
| `stripHeredocBodies` boundary gate accidentally breaks valid `git commit -m "$(cat <<'EOF'...)"` prose  | H      | Track boundary provability separately from `isReliable`'s `` `() `` check in `task-9`, verify apostrophes and prose in both `shellwords.Parse` and `commandguard.Run` (`task-10`), and recover by reverting the affected commit (`git revert`) before re-testing if a commit-substitution regression appears. |
| Pre-I/O `AllowsNewProof()` check breaks extensionless binaries or non-shell scripts (`./agx`, `./tool`) | H      | Place check strictly after `switch ext` (`script_path.go:678-683`) and gate only on `.sh`/`.bash`/`.dash`/`.ksh`/`.ps1` in `task-12`, pinning binary and `.py` pass controls; recover by reverting `task-12`'s `script_path.go` edit if unqualified non-shell tools regress.                             |
| `Move-Item` migration drops source protection on `.agentics/hooks.json` or misbinds `-Recurse`          | H      | Pin both `Move-Item .agentics/hooks.json /tmp/x.json` and `Move-Item -Destination .agentics -Path hooks.json` denials plus cmdlet-scoped switches (`psProviderOptions`) in `task-13` and `task-14`; recover by reverting `task-14` and re-running `settingsedit_shell_test.go` if source/switch behavior drifts. |
| Moving Codex `permission_mode` NUL check breaks legacy `event_compat_test.go` assertions                | M      | Update `TestEventBoundaryUnreadFieldNULSkipAndDeny` (`event_compat_test.go:152-200`) in `task-1` to pin all four Codex entry points while leaving Antigravity `NULOnly` tests untouched; recover by reverting `task-1` if Antigravity or non-Codex adapters regress.                                         |
| Go statement coverage drops below 90% floor or `hooks/SHA256SUMS` drifts after Go edits                | M      | Pair positive and negative table-driven tests in every task; recover a coverage drop by inspecting uncovered branches with `go tool cover -func` and adding targeted tests, and recover a `hooks/SHA256SUMS` or `hooks/bin/*` mismatch by running `git checkout -- hooks/SHA256SUMS` and rebuilding cleanly with pinned Go `1.27.4` (`make -C hooks/go build-all && make -C hooks/go verify`). |
| Local Node.js version mismatch (`v26.12.1` vs `package.json` `>=26.13.1`) or Windows sandbox git paths | L      | Run `git` commands outside the sandbox when accessing worktree common-dir refs, and run `npm run plugin:validate` / `ci-hooks-test.ts` on the host; recover from a local Node engine failure by upgrading Node to `>=26.13.1` or running final validation in CI before merge.                             |

## Divergences

- **2026-12-26, execute S2 Stage 1, task-3 files** — add `hooks/go/internal/commandguard/rule_inputs_test.go` to `task-3`'s file scope. Reason: `rule_inputs_test.go:392` calls `checkMCP` directly and must update when `checkMCP` moves to strict `toolcall.Call` / `ProofLayers` envelope validation.
- **2026-12-26, execute S2 Stage 1, task-4 files** — add `hooks/go/internal/commandguard/rules_test.go` and `hooks/go/internal/commandguard/rule_inputs_test.go` to `task-4`'s file scope. Reason: `TestRuleTableIsClosed` pins `parsedRuleCount`, and `TestRuleInputsCoverEveryRule` and `TestEveryRuleHonoursItsDeclaredSetting` require an entry in `ruleInputs` for every declared rule including `ruleGhRepoDelete`.
- **2026-12-26, execute S3 stage-1, task-8 files** — added `hooks/go/internal/secretsguard/secretsguard_test.go`, which the packet did not name. Reason: `TestSecretsGrammarRows` (`secretsguard_test.go:938,949-950`) directly references `helmSecretGrammar`, `helmSecretOptionRows`, `kubectlSecretGrammar`, and `kubectlSecretOptionRows`, which `task-8` deletes when migrating to `internal/argv`.
- **2026-12-26, execute S3 wave 2, task-7 files** — added `hooks/go/cmd/hook/hardening_test.go` (commit `e6e79b65`), which the packet did not name. Reason: `testTask14Releaseguard` (`hardening_test.go:335`) carried a legacy pre-#37 pin asserting space-separated `helm upgrade app ./chart --dry-run client --hide-secret=true` passed across all four surfaces; moved it to `mutatingButUnsafePreview` and pinned attached `--dry-run=client --hide-secret=true` in `safe`.
- **2026-12-26, execute S3 gate-fix, run rule** — require attached --dry-run=false in secrets-guardian instead of space-separated --dry-run false (spec.md §3). User: "Fix via rule divergence (require --dry-run=false in secrets-guardian; deny space-separated --dry-run false without --hide-secret)". Reason: close CWE-436 Helm v3.17 pflag NoOptDefVal bypass where space-separated --dry-run false prints Kubernetes Secret data unredacted. Reconciled: 2026-12-26.
- **2026-12-26, execute S3 gate-fix, task-7 files** — added `hooks/go/internal/releaseguard/shared_grammar_test.go`, which the packet did not name. Reason: add end-to-end `run` negative tests with distinctive messages for Gate Standards finding Q4 without modifying `red-task-7` test files (`releaseguard_test.go`, `matchers_edge_test.go`).
- **2026-12-26, execute S3 gate-fix, task-8 files** — added `hooks/go/internal/secretsguard/shared_grammar_test.go`, which the packet did not name. Reason: add end-to-end `run` negative tests with distinctive messages for Gate Standards finding Q3 (and `helm --mystery upgrade` coverage) while limiting edits in `commands_test.go` strictly to the user-authorized A1 `--dry-run false` tightening.
- **2026-12-26, execute S4 wave 1, task-9 files** — did not modify `hooks/go/internal/shellwords/script_line.go`, which `task-9`'s packet named (commit `7344639c`). Reason: `newScriptLines` already delegates to `readHeredocExtentsMode(source, false)`, `h.stripBodies(source)`, `h.oddLine()`, `h.complete()`, and `h.reliable()`, so unified heredoc semantics took effect without touching `script_line.go`.
- **2026-12-26, execute S4 wave 2, task-9 files** — add `hooks/go/internal/shellwords/perf_regression_test.go` to `task-9`'s file scope. Reason: `TestIsPlainDelimiterMatchesRegex` mirrors `isPlainDelimiter`'s regex and must update alongside `heredoc.go` to allow `/` inside single-quoted plain delimiters (`'[A-Za-z0-9_./-]+'`) for `skills/zealot/references/tests/workflow.md:286` (`<<'//PATHSPECS'`).
- **2026-12-26, execute S4 wave 2, task-9 rule** — allow `/` inside single-quoted plain here-document delimiters (`'[A-Za-z0-9_./-]+'`) in `isPlainDelimiter` (`spec.md` §6). User: "Allow '/' in single-quoted plain heredoc delimiters ('[A-Za-z0-9_./-]+') in heredoc.go + perf_regression_test.go (keeps skills/zealot untouched)". Reason: PR #323 on `main` added `<<'//PATHSPECS'` in `skills/zealot/references/tests/workflow.md:286`, and `/` has no special shell meaning inside single quotes. Reconciled: 2026-12-26.
- **2026-12-26, execute S4 aggregate-fix, task-9 files** — add `hooks/go/internal/shellwords/script_pinned_test.go` to `task-9`'s file scope (and modify `hooks/go/internal/shellwords/script_line.go` for attached `for((` arithmetic, superseding the wave-1 unused-file note). Reason: fixing standalone `((...))` and `for ((...))` arithmetic `<<` shifts in `heredoc.go` resolves the historical lexer-vs-bash disagreement tested by 7 legacy rows in `TestScriptOddHeredocDelimiterIsRefused` (`script_pinned_test.go:752-763`), exposing `rm -rf /tmp/zz` directly to `Parse`/`ParseScripts` instead of failing on `heredoc-delimiter`.
- **2026-12-26, execute S5 stage-1, task-12 rule** — narrow typed-mode POSIX `trap` refusal to allow only single-assignment `mktemp` `EXIT` cleanup (`trap 'rm -f -- "$var"' EXIT` after `var=$(mktemp)` with no other assignment to `var`), refusing all other typed-mode `trap` calls and keeping all script-mode `trap` calls refused (`spec.md` §2). User: "(Recommended) Narrow typed-mode trap refusal via rule divergence to allow only single-assignment mktemp EXIT cleanup (trap 'rm -f -- \"$var\"' EXIT after var=$(mktemp) with no other assignment to var), refusing all other typed-mode traps and keeping all script-mode traps refused". Reason: keeps `skills/git`'s three canonical temp-file cleanup blocks (`commit.md:324,377`, `history-operations.md:302`) passing `skillcompat` and runnable without out-of-scope edits to `skills/git`. Reconciled: 2026-12-26.
- **2026-12-26, execute S5 stage-1, task-12 files** — add `hooks/go/internal/argv/vocabulary.go`, `hooks/go/internal/argv/vocabulary_test.go`, `hooks/go/internal/shellwords/ps_normalize.go`, `hooks/go/internal/shellwords/words.go`, `hooks/go/internal/shellwords/script_chain.go`, `hooks/go/internal/shellwords/script_chain_test.go`, `hooks/go/internal/shellwords/script_chain_more_test.go`, `hooks/go/internal/releaseguard/releaseguard_test.go`, `hooks/go/internal/secretsguard/secretsguard_test.go`, and `hooks/go/cmd/hook/script_corpus_test.go` to `task-12`'s file scope. Reason: `script_opacity.go` delegates `OtherShell` checks to `argv.Lookup` (`vocabulary.go`/`vocabulary_test.go`); `ps_normalize.go` pins `psStartProcessBlockedHosts`; `words.go:ParseScripts` invokes full-command typed-mode POSIX opacity (catching post-`trap` reassignments while keeping `ParseContext` unchanged); `script_chain.go:715` and `script_chain_more_test.go:227` must drop `shopt -u expand_aliases` from `shoptOff` per `spec.md` §2 (user A2); `script_chain_test.go`, `releaseguard_test.go`, `secretsguard_test.go`, and `cmd/hook/script_corpus_test.go` pin legacy pre-#32 behavior (`alias`/`trap` returning `script-predecessor-state` / `inspection authority unavailable` and spoofed `native.exe` passing).
- **2026-12-26, execute S6 stage-1, task-15 files** — add `hooks/REFERENCE.md` to `task-15`'s file scope. Reason: PR #322 on `main` split `hooks/README.md` into a 107-line overview (`hooks/README.md`) and a 2,336-line technical reference (`hooks/REFERENCE.md`), so detailed rule sections (D01/D02/R06, GitHub MCP table, `source`/`.`/`trap`/`alias`/`heredoc-delimiter`, `-WhatIf`, commit-heredoc, provider output matrices) now live in `hooks/REFERENCE.md`.
- **2026-12-26, execute task-12 files** — Include hooks/go/internal/shellwords/script_set_oracle_test.go to assert the approved alias refusal alongside the Bash export oracle.
- **2026-12-26, execute task-14 files** — Include hooks/go/internal/commandguard/dispatch.go so the cached delete checks cover erase alongside del.
- **2026-12-26, execute task-12 files** — Audit path for the Bash oracle change in 1303f7d0 is `hooks/go/internal/shellwords/script_set_oracle_test.go`.
- **2026-12-26, execute task-14 files** — Audit path for the cached delete checks is `hooks/go/internal/commandguard/dispatch.go`.
- **2026-12-26, execute task-14 files** — Expose the shared provider path-list reader in `hooks/go/internal/shellwords/script_chain.go` so settings and hook checks inspect every move source.
- **2026-12-27, PR 337, task-11 rule** — Treat curl `-J` as an unnamed write only when remote-name mode is active in the same operation. Keep uninspected `-K` configurations conservative (spec.md §4). User: "fix". Reason: standalone header naming leaves the response on stdout. Reconciled: 2026-12-27.

## Documentation impact

| Doc                         | Affected by | Change needed                                                                                                                                                                           |
| --------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hooks/go/internal/argv/doc.go` | task-6  | Document `kubectl` v1.32 and `helm` v3.17 shared grammars and per-guard case-folding, `--`, and unknown-option postures.                                                               |
| `hooks/README.md`           | task-15     | Document #26 GitHub CLI/MCP parity & catalog isolation, #32 `source`/`.` extensionless local files & `shopt`/`expand_aliases`, #36/#37 D01/D02/R06 options & `--dry-run=client`, #38 destination/`-WhatIf` rules, #39 commit `-m`/heredoc rules, and #41 Codex `permission_mode` contract (plus Antigravity `NULOnly` note). |
| `docs/surfaces/codex.md`    | task-15     | Document uniform Codex `permission_mode` malformed-payload behavior across grouped `pre-tool` and all single-check entry points, retiring the single-check `SKIP_*` NUL carve-out.      |

---

## S1

**Title:** Codex `permission_mode` NUL validation at event normalization

**Outcome:** `codexNormalize` rejects embedded NUL in `permission_mode` with a malformed-payload error (`NULOnly: nil`), unifying grouped `pre-tool` and all three single-check guard entry points while preserving Antigravity's separate `NULOnly` path.

**Scope:** Delivers `spec.md` §7 and `spec.md` Success Criteria 8; independent of all sibling slices.

**Dependencies:** none

**Lane:** yes

### Task 1: Move Codex `permission_mode` NUL validation into `codexNormalize`

**ID:** task-1 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes — changes Codex event normalization trust boundary and retires single-check `SKIP_*` NUL carve-out **Covers:** `spec.md Success Criteria 8` **Reproduction:** Codex `PreToolUse` payload with embedded `\u0000` in `permission_mode` currently passes `codexNormalize` via `EventParts.NULOnly` and behaves differently across grouped `pre-tool`, active single-check guards, and `SKIP_*` single-check guards.

**Target model:** `gemini-4-neon`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/provider/codex.go`
- Test: `hooks/go/internal/provider/codex_test.go`
- Test: `hooks/go/cmd/hook/event_compat_test.go`

**Acceptance Criteria:**

- [ ] `codexNormalize` rejects embedded `0x00` in `permission_mode` with `codex: malformed PreToolUse payload: permission_mode contains NUL` and emits `NULOnly: nil`.
- [ ] Non-NUL `permission_mode` strings and Codex's other five optional unread string fields (`model`, `transcript_path`, `tool_use_id`, `agent_id`, `agent_type`) keep existing behavior; Antigravity `transcriptPath`/`modelName` tests stay unchanged.
- [ ] All four Codex entry points (grouped `pre-tool` with/without `SKIP_COMMAND_GUARD`/`SKIP_SECRETS_GUARD`, single-check `command-guardian` active & `SKIP_COMMAND_GUARD=true`, single-check `secrets-guardian` active & `SKIP_SECRETS_GUARD=true`, single-check `release-guardian`) are pinned for both wrong-type and embedded-NUL `permission_mode`.
- [ ] Tests pass: `go test -C hooks/go ./internal/provider/... ./cmd/hook/... -run 'TestCodex|TestAntigravity|TestEventBoundary|TestEventCompat'`

**Steps:**

<details>
<summary>Steps 1-4: failing Codex NUL tests, verify fail, update codexNormalize, verify pass</summary>

**Step 1: Write the failing tests**

Test files: `hooks/go/internal/provider/codex_test.go` and `hooks/go/cmd/hook/event_compat_test.go`. Add unit cases asserting `codexNormalize` returns a malformed-payload error on `permission_mode` containing `\u0000` and populates `NULOnly == nil`, plus a passing control for opaque non-NUL `permission_mode` strings. In `event_compat_test.go`, update `TestEventBoundaryUnreadFieldNULSkipAndDeny` (`hooks/go/cmd/hook/event_compat_test.go:152-200`) to remove Codex `permission_mode` from the deferred `NULOnly` skip-carve-out table (leaving Antigravity `transcriptPath` and `modelName` intact there), and add synthetic Codex payload cases pinning both wrong-type and embedded-NUL `permission_mode` across grouped `pre-tool` (active and with `SKIP_COMMAND_GUARD=true` / `SKIP_SECRETS_GUARD=true`, denying with exit 0 and `permissionDecision: "deny"`), single-check `command-guardian` (active and `SKIP_COMMAND_GUARD=true`), single-check `secrets-guardian` (active and `SKIP_SECRETS_GUARD=true`), and single-check `release-guardian` (emitting `{}` on stdout, malformed-payload diagnostic on stderr, exit 0).

**Step 2: Run tests to verify they fail**

Run: `go test -C hooks/go ./internal/provider/... ./cmd/hook/... -run 'TestCodex|TestEventBoundary|TestEventCompat'` Expected: FAIL on embedded-NUL `permission_mode` tests because `codexNormalize` currently defers NUL checks to `EventParts.NULOnly`.

**Step 3: Write minimal implementation**

Follow `hooks/go/internal/provider/codex.go:103-140`. Immediately after `optionalStringInto` validates `permission_mode` as a JSON string, check `strings.IndexByte(permissionMode, 0) >= 0` and return the `codex: malformed PreToolUse payload: permission_mode contains NUL` error through `codexTraits`. Remove `permission_mode` from `EventParts.NULOnly` so `codexNormalize` emits `NULOnly: nil`.

**Step 4: Run tests to verify they pass**

Run: `go test -C hooks/go ./internal/provider/... ./cmd/hook/...` Expected: PASS (`ok github.com/muehz/agentics/hooks/go/internal/provider` and `ok github.com/muehz/agentics/hooks/go/cmd/hook`).

</details>

---

## S2

**Title:** GitHub CLI and MCP policy parity

**Outcome:** Hyphenated MCP tool prefixes resolve through `toolname.Base`, typed GitHub MCP gates enforce strict multi-layer `draft` and envelope validation, `gh repo delete` denies on CLI as `destructive_git_ops`/`critical`, protected-file `.agentics/hooks.json` and C11 checks cover `create_or_update_file`/`push_files`/`delete_file` across root and `value` layers, and recognized `github/github-mcp-server` v1.10.1 tools (including the four remote-only tools) are isolated from shell/SQL text scans.

**Scope:** Delivers `spec.md` §1 and `spec.md` Success Criteria 1; does not change shell/PowerShell destination loops (S5) or commit-message/heredoc handling (S4).

**Dependencies:** none

**Lane:** yes

### Task 2: Add hyphen namespace separator to `toolname.Base`

**ID:** task-2 **Dependencies:** none **Parallel group:** B **Tier:** Light **Role:** outcome **Packet review:** yes — changes MCP tool-name namespace extraction shared by `command-guardian` and `secrets-guardian` **Covers:** `spec.md Success Criteria 1`

**Target model:** `gemini-helium`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/toolname/toolname.go`
- Test: `hooks/go/internal/toolname/toolname_test.go`

**Acceptance Criteria:**

- [ ] `toolname.Base` extracts the trailing server tool name from hyphenated prefixes (`github-mcp-server-create_pull_request` → `create_pull_request`, `my-github-delete_repository` → `delete_repository`) alongside `__`, `.`, `/`, and `:`.
- [ ] Single `_` remains excluded so `create_pull_request_with_copilot` and `force_create_pull_request` keep their full base names, trailing `"-"` returns `""`, and local built-in tool names (`Bash`, `PowerShell`, `Write`, `Edit`, `MultiEdit`) return unchanged.
- [ ] Tests pass: `go test -C hooks/go ./internal/toolname/...`

**Steps:**

<details>
<summary>Steps 1-4: failing hyphen tests, verify fail, add separator, verify pass</summary>

**Step 1: Write the failing test**

Test file: `hooks/go/internal/toolname/toolname_test.go`. Add cases for `github-mcp-server-create_pull_request`, `github-mcp-server-get_file_contents`, `my-github-delete_repository`, trailing hyphen `"github-"`, neighbor preservation (`github-mcp-server-create_pull_request_with_copilot`, `force_create_pull_request`), and local built-in names (`Bash`, `PowerShell`, `Write`, `Edit`).

**Step 2: Run test to verify it fails**

Run: `go test -C hooks/go ./internal/toolname/...` Expected: FAIL on hyphenated prefixes returning the full unsplit string.

**Step 3: Write minimal implementation**

Follow `hooks/go/internal/toolname/toolname.go:1-59`. Extend `separators` from `{"__", ".", "/", ":"}` to `{"__", ".", "/", ":", "-"}` and update the package comment to document hyphenated host prefixes while preserving single-underscore exclusion.

**Step 4: Run test to verify it passes**

Run: `go test -C hooks/go ./internal/toolname/...` Expected: PASS (`ok github.com/muehz/agentics/hooks/go/internal/toolname`).

</details>

### Task 3: Enforce strict GitHub MCP `draft` checks and catalog isolation

**ID:** task-3 **Dependencies:** task-2 **Parallel group:** C **Tier:** Deep **Role:** outcome **Packet review:** yes — enforces GitHub MCP policy boundary and isolates recognized tools from generic text scans **Covers:** `spec.md Success Criteria 1` **Reproduction:** `update_pull_request_draft_state` without `draft`, malformed/non-boolean/conflicting `draft` across root and `value`, or undecodable envelopes pass lenient `boolField`; recognized tools such as `search_code` and draft `create_pull_request` trip shell/SQL regex scans.

**Target model:** `gemini-4-carbon`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/commandguard/mcp.go`
- Modify: `hooks/go/internal/commandguard/commandguard.go`
- Test: `hooks/go/internal/commandguard/mcp_test.go`

**Acceptance Criteria:**

- [ ] `create_pull_request`, `update_pull_request`, and `update_pull_request_draft_state` validate envelopes strictly via `ProofLayers`: undecodable envelopes deny with `command_parse_limit` (`high`, fixed safety); `create_pull_request` and `update_pull_request_draft_state` pass only when `draft` is cleanly boolean `true` with no root/`value` conflict; `update_pull_request` passes only when `draft` is absent or cleanly boolean `true` with no conflict.
- [ ] Closed recognized `github/github-mcp-server` v1.10.1 catalog in `mcp.go` includes all default, consolidated, granular feature-flagged, and the four remote-only tools (`create_pull_request_with_copilot`, `get_copilot_space`, `list_copilot_spaces`, `github_support_docs_search`, matching `skills/gh/references/github-mcp-tools.md`).
- [ ] In `commandguard.Run`, recognized GitHub MCP tools (when not local shell/file-write tools) evaluate allowlist + `checkMCP` and return without running shell parsing, `scanThreatPatternBankTexts`, or `sql.go` `"query"` scanning, while unrecognized non-GitHub MCP tools retain existing text scanning.
- [ ] Stale "three surfaces" comment in `mcp.go` is updated to cover all four surfaces.
- [ ] Tests pass: `go test -C hooks/go ./internal/commandguard/... -run 'TestMCP|TestGitHubMCP|TestSQL'`

**Steps:**

<details>
<summary>Steps 1-4: failing MCP draft/catalog tests, verify fail, implement strict validation and isolation, verify pass</summary>

**Step 1: Write the failing tests**

Test file: `hooks/go/internal/commandguard/mcp_test.go`. Add table-driven cases covering: (a) absent, `false`, non-boolean (`"true"`, `1`, `null`), and root-vs-`value` conflicting `draft` on `create_pull_request`, `update_pull_request`, and `update_pull_request_draft_state` (including absent `draft` passing on `update_pull_request` and denying on `update_pull_request_draft_state`); (b) undecodable envelopes (`non-object value`, nested `value.value`, unparseable Copilot `toolArgs`) denying with `command_parse_limit`; (c) hyphenated Copilot names (`github-mcp-server-create_pull_request`); (d) recognized catalog isolation (`search_code` and `github_support_docs_search` with `DROP TABLE users` in `query`, draft `create_pull_request`, `issue_write`, `add_issue_comment`, and `create_pull_request_with_copilot` containing shell/SQL prose or lifted `"command"` keys passing `command-guardian`); and (e) negative control proving an unrecognized non-GitHub MCP tool carrying destructive SQL/shell text still denies.

**Step 2: Run tests to verify they fail**

Run: `go test -C hooks/go ./internal/commandguard/... -run 'TestMCP|TestGitHubMCP'` Expected: FAIL on strict `draft`/envelope denials and catalog text-scan false positives.

**Step 3: Write minimal implementation**

Follow `hooks/go/internal/commandguard/mcp.go:1-164` and `hooks/go/internal/commandguard/commandguard.go:200-310`. Replace lenient `boolField` on draft-checked rules with strict envelope inspection using `call.ProofLayers()`: fail closed with `command_parse_limit` when `!ok` (or `write_parse_error`/malformed envelope); inspect both root and `value` layers so any non-boolean `draft` or conflicting root vs. `value` value denies under the tool's `policy.draft_prs` rule; make `update_pull_request_draft_state` require explicit boolean `true` (denying absent `draft`). Add the closed `github/github-mcp-server` v1.10.1 base-name roster matching `skills/gh/references/github-mcp-tools.md` (including the four remote-only tools at lines 311–321, kept ungated by `mcpRules` per `mcp.go:83-87`). In `commandguard.Run`, when `isRecognizedGitHubMCPTool(base)` holds and the call is not a local shell/file-write tool, evaluate `checkMCP` (after allowlist) and return immediately before shell parsing, threat-pattern bank scans, and `checkDestructiveSQLWithCache`. Update the stale "three surfaces" comment in `mcp.go`.

**Step 4: Run tests to verify they pass**

Run: `go test -C hooks/go ./internal/commandguard/...` Expected: PASS (`ok github.com/muehz/agentics/hooks/go/internal/commandguard`).

</details>

### Task 4: Add fixed-safety CLI parity rule for `gh repo delete`

**ID:** task-4 **Dependencies:** task-3 **Parallel group:** D **Tier:** Standard **Role:** outcome **Packet review:** yes — adds fixed-safety critical CLI destructive gate matching `ruleMCPDeleteRepository` **Covers:** `spec.md Success Criteria 1`

**Target model:** `gemini-4-neon`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/commandguard/rules.go`
- Modify: `hooks/go/internal/commandguard/gh_invocation.go`
- Modify: `hooks/go/internal/commandguard/commandguard.go`
- Test: `hooks/go/internal/commandguard/gh_invocation_test.go`
- Test: `hooks/go/internal/commandguard/commandguard_test.go`

**Acceptance Criteria:**

- [ ] `ruleGhRepoDelete` (`category: "destructive_git_ops"`, `severity: "critical"`, ungoverned fixed safety) denies `gh repo delete` (including leading global flags such as `-R`/`--repo`, quoted executables, `.exe` suffix, `--yes`/`-y`, and incomplete invocations) through both `checkGhVerbInvocation` and `ghScanner` with dedup.
- [ ] Standalone help (`gh repo delete --help`, `gh repo delete -h` effective before `--` on a complete invocation) and unrelated verbs (`gh repo view`, `gh repo list`, `gh repo clone`) pass.
- [ ] Suggestion directs the agent that repository deletion is human-only and asks the user to perform it if intended; disabling all `.agentics/hooks.json` policy toggles does not disable `ruleGhRepoDelete`.
- [ ] Tests pass: `go test -C hooks/go ./internal/commandguard/... -run 'TestGh|TestRepoDelete|TestCommandGuard'`

**Steps:**

<details>
<summary>Steps 1-4: failing gh repo delete tests, verify fail, add rule and scanner wiring, verify pass</summary>

**Step 1: Write the failing tests**

Test files: `hooks/go/internal/commandguard/gh_invocation_test.go` and `hooks/go/internal/commandguard/commandguard_test.go`. Add negative and positive cases: `gh repo delete owner/repo --yes`, `gh -R owner/repo repo delete`, `gh.exe repo delete foo/bar`, `"gh" repo delete foo/bar`, incomplete `gh repo delete $REPO` (all denying with `destructive_git_ops`, `critical`, even with policy toggles off); `gh repo delete --help`, `gh repo delete -h`, `gh repo view owner/repo`, and `echo "gh repo delete owner/repo"` (all passing); `gh repo delete -- --help` and `gh repo delete --yes $X --help` (denying).

**Step 2: Run tests to verify they fail**

Run: `go test -C hooks/go ./internal/commandguard/... -run 'TestGh|TestRepoDelete'` Expected: FAIL because `gh repo delete` is not yet gated.

**Step 3: Write minimal implementation**

Follow `hooks/go/internal/commandguard/rules.go`, `gh_invocation.go`, and `commandguard.go` patterns for `pr create` and `pr ready`. Declare `ruleGhRepoDelete` (`category: "destructive_git_ops"`, `severity: "critical"`, empty settings key for ungoverned fixed safety) and its agent-directed suggestion. Wire `repo delete` into `checkGhVerbInvocation` (handling leading global flags, quoted/exe names, incomplete invocations, and standalone `--help`/`-h` before `--`) and `ghScanner` with dedup matching `pr create`/`pr ready`.

**Step 4: Run tests to verify they pass**

Run: `go test -C hooks/go ./internal/commandguard/...` Expected: PASS (`ok github.com/muehz/agentics/hooks/go/internal/commandguard`).

</details>

### Task 5: Apply settings and Git-hook protections to GitHub MCP file tools

**ID:** task-5 **Dependencies:** task-4 **Parallel group:** E **Tier:** Deep **Role:** outcome **Packet review:** yes — enforces fixed-safety `.agentics/hooks.json` and C11 protections on MCP file writes/deletes ahead of allowlist **Covers:** `spec.md Success Criteria 1` **Reproduction:** GitHub MCP `create_or_update_file`, `push_files`, and `delete_file` can currently target `.agentics/hooks.json`, `.git/config`, `.git/hooks/*`, `.husky/*`, or `.pre-commit-config.yaml` without triggering `hook_settings_edit` or `git_hook_bypass`, or pass on missing/null `content` or conflicting root/`value` layers.

**Target model:** `gemini-4-carbon`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/toolcall/toolcall.go`
- Modify: `hooks/go/internal/toolcall/writes.go`
- Modify: `hooks/go/internal/commandguard/settingsedit.go`
- Modify: `hooks/go/internal/commandguard/hookedit.go`
- Modify: `hooks/go/internal/commandguard/commandguard.go`
- Test: `hooks/go/internal/toolcall/writes_test.go`
- Test: `hooks/go/internal/commandguard/settingsedit_test.go`
- Test: `hooks/go/internal/commandguard/hookedit_test.go`
- Test: `hooks/go/internal/commandguard/mcp_test.go`
- Test: `hooks/go/cmd/hook/mcp_test.go`

**Acceptance Criteria:**

- [ ] Ahead of `COMMAND_GUARD_ALLOWLIST`, `create_or_update_file`, `push_files` (evaluated per item, not top-level `WholeFileTexts`), and `delete_file` (matched by `toolname.Base`, including hyphenated prefixes) deny `hook_settings_edit` on `.agentics/hooks.json` and `git_hook_bypass` on `.git/config` adding `hooksPath`, empty/whitespace-only writes to protected hook paths, and `delete_file` targeting protected Git hook paths.
- [ ] Multi-layer envelope inspection across root and `value` denies with `command_parse_limit` (`high`, fixed safety) on undecodable envelopes, conflicting `path`/`content`/`files` across root and `value`, missing/null/non-string `path`, missing/null/non-string `content` on `create_or_update_file` or any `push_files` item, or non-list/non-object `files` items.
- [ ] Ordinary non-protected `delete_file` calls (`README.md`, `src/old.go`) and non-empty hook edits (`.husky/pre-commit` with non-whitespace content) pass across all four providers (Claude Code, Copilot CLI, Codex, Antigravity).
- [ ] Stale "three surfaces" comment in `hooks/go/internal/toolcall/toolcall.go` is updated to cover all four surfaces.
- [ ] Tests pass: `go test -C hooks/go ./internal/toolcall/... ./internal/commandguard/... ./cmd/hook/... -run 'TestWrite|TestSettings|TestHookEdit|TestMCP'`

**Steps:**

<details>
<summary>Steps 1-4: failing MCP protected-file tests, verify fail, implement envelope-validated checks, verify pass</summary>

**Step 1: Write the failing tests**

Test files: `hooks/go/internal/toolcall/writes_test.go`, `hooks/go/internal/commandguard/settingsedit_test.go`, `hooks/go/internal/commandguard/hookedit_test.go`, `hooks/go/internal/commandguard/mcp_test.go`, and `hooks/go/cmd/hook/mcp_test.go`. Add cases across Claude Code, Copilot CLI (`github-mcp-server-*`), Codex, and Antigravity covering: `create_or_update_file`, `push_files` (multi-file batch where one item targets `.agentics/hooks.json`, `.git/config` with `hooksPath`, or `.husky/pre-commit` with whitespace-only `content` while another item has non-empty content), and `delete_file` targeting `.agentics/hooks.json` or `.git/hooks/pre-commit`/`.husky/pre-commit`/`.pre-commit-config.yaml`/`.git/config`; root-vs-`value` conflicts (benign `path` in root, protected `path` in `value`, or differing `content`/`files`); malformed envelopes (missing/null/non-string `path` or `content`, non-list `files`, non-object `value`); allowlist bypass proof (`COMMAND_GUARD_ALLOWLIST` does not exempt these fixed-safety rules); and passing controls for ordinary `delete_file` (`docs/old.md`) and non-empty `.husky/pre-commit` writes.

**Step 2: Run tests to verify they fail**

Run: `go test -C hooks/go ./internal/toolcall/... ./internal/commandguard/... ./cmd/hook/... -run 'TestWrite|TestSettings|TestHookEdit|TestMCP'` Expected: FAIL because MCP file-mutating tools are not yet wired into strict multi-layer settings/C11 checks.

**Step 3: Write minimal implementation**

Follow `hooks/go/internal/toolcall/writes.go`, `hooks/go/internal/commandguard/settingsedit.go`, `hookedit.go`, and `commandguard.go`. Add structured multi-layer extraction for GitHub MCP `create_or_update_file`, `push_files`, and `delete_file` checking both root and `value` layers via `ProofLayers()` without letting raw `value` envelopes leak past the boundary helper: return a parse-limit fault on undecodable envelopes, cross-layer key conflicts, missing/null/non-string `path` or `content`, or malformed `files` arrays; otherwise return per-file `{path, content, isDelete}` entries. Run the settings (`hook_settings_edit`) and C11 (`git_hook_bypass`) checks in `commandguard.Run` ahead of `COMMAND_GUARD_ALLOWLIST` for recognized GitHub MCP file tools, inspecting each `push_files` entry's own `path` and `content` individually. Update the stale "three surfaces" comment in `toolcall/toolcall.go`.

**Step 4: Run tests to verify they pass**

Run: `go test -C hooks/go ./internal/toolcall/... ./internal/commandguard/... ./cmd/hook/...` Expected: PASS across all three packages.

</details>

---

## S3

**Title:** Shared `kubectl`/`helm` option grammars and Release Guardian `--dry-run` semantics

**Outcome:** `internal/argv` owns the complete `kubectl` v1.32 and `helm` v3.17 persistent global and per-subcommand value/boolean option tables (zero guard-local duplicates), `release-guardian` enforces exact-case `pflag` matching and explicit attached `--dry-run=client` previews only, and `secrets-guardian` adopts the shared grammars with `FoldNames`, `AttachedShort`, `helm` `leadingCommandScan` + conservative unknown-pre-verb posture, and preserved `kubectl` post-`--` / redacted-output / `helm --dry-run false` postures.

**Scope:** Delivers `spec.md` §3 and `spec.md` Success Criteria 3 and 4; zero file overlap with S1 or S2.

**Dependencies:** none

**Lane:** yes

### Task 6: Define shared `kubectl` v1.32 and `helm` v3.17 grammars in `argv`

**ID:** task-6 **Dependencies:** none **Parallel group:** B **Tier:** Standard **Role:** outcome **Packet review:** yes — defines shared zero-dependency `kubectl` v1.32 and `helm` v3.17 option contracts consumed by both Release Guardian and Secrets Guardian **Covers:** `spec.md Success Criteria 3, spec.md Success Criteria 4`

**Target model:** `gemini-4-neon`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/argv/kubectl.go`
- Create: `hooks/go/internal/argv/helm.go`
- Modify: `hooks/go/internal/argv/doc.go`
- Test: `hooks/go/internal/argv/kubectl_helm_test.go`

**Acceptance Criteria:**

- [ ] `internal/argv/kubectl.go` defines `kubectl` v1.32 persistent global value and boolean options (transcribed from upstream `k8s.io/cli-runtime/pkg/genericclioptions` v0.32 / `kubernetes/kubectl` v1.32 persistent flags: `--as`, `--as-group`, `--as-uid`, `--as-user-extra`, `--cache-dir`, `--certificate-authority`, `--client-certificate`, `--client-key`, `--cluster`, `--context`, `--kubeconfig`, `--kuberc`, `--namespace`/`-n`, `--password`, `--profile`, `--profile-output`, `--proxy-url`, `--request-timeout`, `--server`/`-s`, `--tls-server-name`, `--token`, `--user`, `--username`, `--v`/`-v` as `ArityValue`; `--disable-compression`, `--insecure-skip-tls-verify`, `--match-server-version`, `--warnings-as-errors` as `ArityFlag`) and per-subcommand value + boolean specs (transcribed from `kubernetes/kubectl` v1.32 `pkg/cmd/<verb>` flag registrations) for `apply`, `create` (including `-r`/`--replicas` `ArityValue` and `-R`/`--recursive` `ArityFlag`), `delete`, `patch` (including `-p`/`--patch`), `replace`, `scale`, `set image`, `set env`, `rollout restart`, `rollout undo`, `get` (`--raw` `ArityValue`, `-A`/`--all-namespaces`, `-R`/`--recursive`, `-L`/`-l`, `-w`/`--watch`, `--watch-only`, `--show-labels`, `--show-kind`, `--show-managed-fields`, `--no-headers`, `--output-watch-events`, `--ignore-not-found`, `--allow-missing-template-keys`, `--server-print`), and `config view` (`--raw` `ArityFlag`, `--minify`, `--flatten`, `--merge`, `-o`/`--output`, `--template`, `--allow-missing-template-keys`, `--show-managed-fields`), with `--dry-run` as `ArityOptional` (empty `Spellings`).
- [ ] `internal/argv/helm.go` defines `helm` v3.17 persistent global value and boolean options (transcribed from upstream `helm/helm` v3.17 `cmd/helm/root.go`: `--burst-limit`, `--content-cache`, `--kube-apiserver`, `--kube-as-group`, `--kube-as-user`, `--kube-ca-file`, `--kube-context`, `--kube-tls-server-name`, `--kube-token`, `--kubeconfig`, `--namespace`/`-n`, `--qps`, `--registry-config`, `--repository-cache`, `--repository-config` as `ArityValue`; `--debug`, `--kube-insecure-skip-tls-verify` as `ArityFlag`) and per-subcommand value + boolean specs (transcribed from `helm/helm` v3.17 `cmd/helm/{install,upgrade,rollback,uninstall}.go`) for `install`, `upgrade`, `rollback`, and `uninstall` (retaining every existing value flag from `releaseguard.go:785-795` and `secretsguard/commands.go:135-166`, adding `-o` AND `--output` `ArityValue`, `--release-name`, `--hide-secret` `ArityFlag`, `--dry-run` `ArityOptional` with `Spellings: ["client", "server", "true", "false"]`, and v3.17 boolean flags `--wait`, `--wait-for-jobs`, `--atomic`, `--install`/`-i`, `--create-namespace`, `--force`, `--cleanup-on-fail`, `--reset-values`, `--reuse-values`, `--reset-then-reuse-values`, `--skip-crds`, `--no-hooks`, `--disable-openapi-validation`, `--dependency-update`, `--devel`, `--verify`, `--insecure-skip-tls-verify`, `--plain-http`, `--pass-credentials`, `--take-ownership`, `--enable-dns`, `--render-subchart-notes`, `--replace`, `--generate-name`/`-g`, `--keep-history`, `--ignore-not-found`, `--recreate-pods`).
- [ ] `TestArgvImportsNothingInternal` continues to pass; exact-case `kubectl` mutation specs construct without `FoldNames` panic on `-r`/`-R`, and `secrets-guardian`'s `FoldNames` specs (`get`, `config view`, `helm`) construct without any case-arity collision.
- [ ] `hooks/go/internal/argv/doc.go` documents the `kubectl` v1.32 / `helm` v3.17 baseline and deliberate per-guard case-folding, `--`, and unknown-option postures.
- [ ] Tests pass: `go test -C hooks/go ./internal/argv/...`

**Steps:**

<details>
<summary>Steps 1-4: failing argv kubectl/helm tests, verify fail, create shared grammars and doc updates, verify pass</summary>

**Step 1: Write the failing test**

Test file: `hooks/go/internal/argv/kubectl_helm_test.go`. Add table-driven tests verifying: (a) every `kubectl` v1.32 global and per-subcommand spec and every `helm` v3.17 global and per-subcommand spec builds without panic (both exact-case and `secrets-guardian` `FoldNames` + `AttachedShort` variants); (b) `kubectl get --raw /api/v1` reads `/api/v1` as `RoleValue` while `kubectl config view --raw --minify` reads `--raw` and `--minify` as `ArityFlag`; (c) `kubectl create -r --help` consumes `--help` as `-r`'s value while `kubectl apply -R --dry-run=client -f dir/` reads `-R` as `ArityFlag`; (d) bare `--dry-run -f --help` never swallows `-f` on `kubectl` or `--set` on `helm`, while `helm` `--dry-run false` matches `ArityOptional` spelling `"false"`; and (e) `-oyaml`, `-nprod`, `-v4` scan cleanly under `AttachedShort`.

**Step 2: Run test to verify it fails**

Run: `go test -C hooks/go ./internal/argv/...` Expected: FAIL with undefined `kubectl`/`helm` grammar symbols.

**Step 3: Write minimal implementation**

Follow `hooks/go/internal/argv/scan.go`, `git.go`, and `doc.go`, keeping zero internal module imports (`imports_test.go`). Create `hooks/go/internal/argv/kubectl.go` and `hooks/go/internal/argv/helm.go` exposing the global option rows/specs and per-subcommand spec builders/accessors anchored to `kubectl` v1.32 (`kubernetes/kubectl` v1.32 `pkg/cmd/*` and `k8s.io/cli-runtime/pkg/genericclioptions` v0.32) and `helm` v3.17 (`helm/helm` v3.17 `cmd/helm/{root,install,upgrade,rollback,uninstall}.go`) `spf13/pflag` registrations — retaining every existing value option from `releaseguard.go:722-732,785-795` and `secretsguard/commands.go:135-198` plus the closed v1.32/v3.17 boolean and value flag sets named in ACs #1–#2 (recording the pinned upstream version in package comments so future bumps have a clear diff anchor). Update `hooks/go/internal/argv/doc.go` to document per-guard postures (`release-guardian` exact-case + stop at `--`, `secrets-guardian` `FoldNames` on `get`/`config view`/`helm` + `AttachedShort` + conservative post-`--` `kubectl` scans + `helm` `--dry-run` `Spellings`).

**Step 4: Run test to verify it passes**

Run: `go test -C hooks/go ./internal/argv/...` Expected: PASS (`ok github.com/muehz/agentics/hooks/go/internal/argv`, including `TestArgvImportsNothingInternal`).

</details>

### Task 7: Migrate Release Guardian to shared grammars and `--dry-run=client`

**ID:** task-7 **Dependencies:** task-6 **Parallel group:** C **Tier:** Deep **Role:** outcome **Packet review:** yes — enforces Release Guardian deploy-preview safety boundary and deletes duplicated option tables **Covers:** `spec.md Success Criteria 3, spec.md Success Criteria 4` **Reproduction:** `kubectl apply --dry-run -f --help` and `helm upgrade app ./chart --dry-run --set --help` currently let bare `--dry-run` swallow `-f`/`--set` and pass via `--help`; space-separated `--dry-run client` and `--dry-run=CLIENT` currently pass; `kubectl -v 2 apply` and `helm --burst-limit 50 upgrade` fail on missing global flags.

**Target model:** `gemini-4-carbon`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/releaseguard/releaseguard.go`
- Test: `hooks/go/internal/releaseguard/releaseguard_test.go`
- Test: `hooks/go/internal/releaseguard/matchers_edge_test.go`

**Acceptance Criteria:**

- [ ] Duplicated `kubectlValueFlagsRows`, `kubectlOptionRows`, `kubectlGrammar`, `helmValueFlagsRows`, `helmOptionRows`, and `helmGrammar` are deleted from `releaseguard.go` and replaced by `internal/argv`'s exact-case `kubectl` v1.32 and `helm` v3.17 global and per-subcommand specs (no `FoldNames` on pre-verb or post-verb `kubectl`/`helm`).
- [ ] Exemption scanners (`hasHelpScan`, `helpConflictScan`, `exactValueScan`, `exactBoolScan`) distinguish missing `ArityValue` operands from valid `ArityFlag`/`ArityOptional` options, reject `RoleUnknown` before `--` on `kubectl`/`helm`, and select per-subcommand specs once the verb is known.
- [ ] `kubectl apply` passes only on explicit attached lowercase `--dry-run=client` (complete, before `--`, no conflict, no unknown flag) and `helm install`/`upgrade` passes only on attached lowercase `--dry-run=client` paired with effective `--hide-secret`; bare `--dry-run`, `kubectl apply --dry-run -f --help`, `helm upgrade app ./chart --dry-run --set --help`, space-separated `--dry-run client`, `--dry-run=server`/`none`/`true`/`false`/`CLIENT`, conflicting `--dry-run`, pre-verb or post-`--` `--dry-run=client`, `-dry-run`, `--server-dry-run`, `--client`, and all other deploy verbs deny.
- [ ] Standard v1.32/v3.17 boolean flags pass exemption scans (`kubectl apply --server-side -R --dry-run=client -f app.yaml`, `helm upgrade --install --wait --atomic --dry-run=client --hide-secret app ./chart`) while `kubectl create deployment review-probe -r --help` continues to deny.
- [ ] Tests pass: `go test -C hooks/go ./internal/releaseguard/...`

**Steps:**

<details>
<summary>Steps 1-4: failing releaseguard dry-run/option tests, verify fail, migrate and delete tables, verify pass</summary>

**Step 1: Write the failing tests**

Test files: `hooks/go/internal/releaseguard/releaseguard_test.go` and `hooks/go/internal/releaseguard/matchers_edge_test.go`. Add cases proving: (a) `kubectl apply --dry-run -f --help` and `helm upgrade app ./chart --dry-run --set --help` deny; (b) space-separated `kubectl apply --dry-run client -f app.yaml` and `helm install app ./chart --dry-run client --hide-secret` deny; (c) `--dry-run=server`, `--dry-run=none`, `--dry-run=true`, `--dry-run=false`, `--dry-run=CLIENT`, conflicting `--dry-run=client --dry-run=server`, `--dry-run=client --dry-run`, pre-verb `kubectl --dry-run=client apply`, post-`--` `--dry-run=client`, `-dry-run`, `--server-dry-run`, `--client`, and non-exempt verbs (`kubectl create/delete/patch/replace/scale/set/rollout`, `helm rollback/uninstall`) deny; (d) `kubectl apply --server-side -R --dry-run=client -f app.yaml`, `kubectl -v 2 apply --dry-run=client -f app.yaml`, and `helm --burst-limit 50 upgrade --install --wait --atomic --dry-run=client --hide-secret app ./chart` pass; (e) unknown post-verb flag (`kubectl apply --mystery --dry-run=client -f app.yaml`, `helm upgrade --mystery --dry-run=client --hide-secret app ./chart`) denies; and (f) `kubectl create deployment review-probe -r --help` denies.

**Step 2: Run tests to verify they fail**

Run: `go test -C hooks/go ./internal/releaseguard/...` Expected: FAIL on `--dry-run -f --help`, space-separated `--dry-run client`, uppercase `--dry-run=CLIENT`, `-v`, `--burst-limit`, and unknown-flag exemption checks.

**Step 3: Write minimal implementation**

Follow `hooks/go/internal/releaseguard/releaseguard.go:720-975`. Delete `kubectlValueFlagsRows`, `kubectlOptionRows`, `kubectlGrammar`, `helmValueFlagsRows`, `helmOptionRows`, and `helmGrammar`. Wire `matchKubectl` and `matchHelm` to `internal/argv`'s exact-case global and per-subcommand specs (pre-verb help check against global spec, post-verb help and preview checks against the matched subcommand spec). Update `hasHelpScan`, `helpConflictScan`, `exactValueScan`, and `exactBoolScan` to use `valueMissing(scan, arg)` for missing `ArityValue` operands (so valid `ArityFlag`/`ArityOptional` options pass cleanly), reject `RoleUnknown` on `kubectl`/`helm` exemptions, read `--hide-secret` as an `ArityFlag` row (plus `--no-hide-secret` conflict handling), and enforce `arg.Joined && arg.Value.Literal && arg.Value.Text == "client"` for `--dry-run` in `release-guardian`. Keep `terraform`, `pulumi`, `aws`, `gcloud`, and `vercel` matchers untouched.

**Step 4: Run tests to verify they pass**

Run: `go test -C hooks/go ./internal/releaseguard/...` Expected: PASS (`ok github.com/muehz/agentics/hooks/go/internal/releaseguard`).

</details>

### Task 8: Migrate Secrets Guardian to shared `kubectl` and `helm` grammars

**ID:** task-8 **Dependencies:** task-6 **Parallel group:** C **Tier:** Deep **Role:** outcome **Packet review:** yes — aligns Secrets Guardian `kubectl`/`helm` scanning with shared grammars while preserving conservative secret-read postures **Covers:** `spec.md Success Criteria 3` **Reproduction:** `secretsguard/commands.go` maintains duplicated `kubectlSecretOptionRows`, `helmSecretOptionRows`, and 1-row `kubectlRawSpec`, silently skips `RoleUnknown` in `standaloneHelpProbeScan` and `helm` `--hide-secret`, omits `AttachedShort` (`kubectl get -oyaml pods`), and uses blind `firstOperation` on `helm` (misreading `helm template install ./chart`).

**Target model:** `gemini-4-carbon`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/secretsguard/commands.go`
- Test: `hooks/go/internal/secretsguard/commands_test.go`

**Acceptance Criteria:**

- [ ] Duplicated `kubectlSecretOptionRows`, `helmSecretOptionRows`, and `kubectlRawSpec` are deleted from `commands.go` and replaced by `internal/argv`'s shared `kubectl` global/`get`/`config view` and `helm` global/`install`/`upgrade` specs with `FoldNames`, `ReadNonLiteral`, and `AttachedShort`, leaving `awsDecryptionSpec` untouched.
- [ ] `standaloneHelpProbeScan` and `helm`'s `--hide-secret` exemption reject `RoleUnknown` before `--` with verb-aware subcommand spec selection (`kubectl config view --raw --help` treats `--raw` as `ArityFlag`; `kubectl get --raw --help` lets `--raw` consume `--help` and denies; `kubectl config view --minify --flatten` and `helm upgrade --wait --atomic --dry-run=client --hide-secret app ./chart` pass).
- [ ] `helm` verb discovery replaces blind `firstOperation` with `leadingCommandScan` over the shared `helm` global grammar (`helm template install ./chart` and `helm --namespace upgrade list` pass; when `leadingCommandScan` returns a non-empty `reason`, mirror `kubectl` at `commands.go:605-606`: pass unrelated commands like `helm --mystery list`, and deny conservatively whenever `"install"` or `"upgrade"` appears in `words[1:]` alongside `--dry-run` not proven `flagFalse`, never granting `--hide-secret`).
- [ ] `kubectl get -oyaml pods` passes via `AttachedShort`; `secrets-guardian` preserves post-`--` `kubectl` raw/get/resource scanning (`kubectl get -- --raw /api/v1/secrets` denies), `kubectl get` redacted-output pass posture (`kubectl get --unknown x pods -o name`, `kubectl get --mystery synthetic pods -o name`), and `helm install api chart --dry-run false` pass (`commands_test.go:17`).
- [ ] Tests pass: `go test -C hooks/go ./internal/secretsguard/...`

**Steps:**

<details>
<summary>Steps 1-4: failing secretsguard option tests, verify fail, migrate and delete tables, verify pass</summary>

**Step 1: Write the failing tests**

Test file: `hooks/go/internal/secretsguard/commands_test.go`. Add table-driven tests covering: (a) `kubectl get -oyaml pods` passing while `kubectl get -oyaml secret/api` denies; (b) `kubectl config view --minify --flatten` passing, `kubectl config view --minify --raw` denying, `kubectl config view --context --raw` passing, `kubectl config view --raw --help` passing, and `kubectl get --raw --help` denying; (c) `kubectl get --unknown-flag secret/api -o yaml --help` and `helm upgrade app ./chart --unknown-flag --dry-run=client --hide-secret` denying (unknown flag withholds exemptions); (d) `helm template install ./chart --dry-run`, `helm --namespace upgrade list --dry-run`, `helm --mystery list --dry-run`, and `helm upgrade --wait --atomic --dry-run=client --hide-secret app ./chart` passing; (e) `helm --mystery install app ./chart --dry-run` and `helm --mystery install app ./chart --dry-run=client --hide-secret` denying; and (f) preserved controls (`kubectl get -- --raw /api/v1/secrets` deny, `kubectl get --unknown x pods -o name` pass, `kubectl get --mystery synthetic pods -o name` pass, `helm install api chart --dry-run false` pass, `aws ssm get-parameter --name /app/key` pass).

**Step 2: Run tests to verify they fail**

Run: `go test -C hooks/go ./internal/secretsguard/...` Expected: FAIL on `kubectl get -oyaml pods`, `helm template install`, `helm --mystery` unknown pre-verb posture, and `RoleUnknown` withholding exemptions.

**Step 3: Write minimal implementation**

Follow `hooks/go/internal/secretsguard/commands.go:130-620`. Delete `kubectlSecretOptionRows`, `helmSecretOptionRows`, `kubectlSecretGrammar`, `helmSecretGrammar`, and `kubectlRawSpec` (keep `awsDecryptionSpec` intact). Wire `kubectl` (`global`, `get`, `config view`) and `helm` (`global`, `install`, `upgrade`) to `internal/argv`'s shared specs with `argv.FoldNames`, `argv.ReadNonLiteral`, and `argv.AttachedShort`. Update `standaloneHelpProbeScan` and `helm`'s `--hide-secret` check to select the verb-appropriate subcommand spec and reject `RoleUnknown` (distinguishing `ArityValue` missing values from valid `ArityFlag`/`ArityOptional` options). Replace `firstOperation` on `helm` with `leadingCommandScan` over the shared `helm` global grammar and implement the unknown-pre-verb conservative posture mirroring `commands.go:605-606`. Preserve `scanPastEnds` and `kubernetesRawReadScan` past `--`, `TestSecretsScanPosture` redacted-output passes, and `helm` `--dry-run false`.

**Step 4: Run tests to verify they pass**

Run: `go test -C hooks/go ./internal/secretsguard/...` Expected: PASS (`ok github.com/muehz/agentics/hooks/go/internal/secretsguard`).

</details>

---

## S4

**Title:** Unified POSIX here-document parsing and Git commit-message data handling

**Outcome:** One shared POSIX here-document grammar serves both executable-text and parameter scans (with `identifierDelimiters`, `readParserOperator`, and `walkHeredocBodies` deleted), handling `<<-` tab stripping, `$((…))` + standalone `((…))` arithmetic exclusions, and fail-closed CR/CRLF and non-plain delimiter boundary provability while preserving validated `git commit -m "$(cat <<'EOF'...)"`; `commandguard` handles `git commit -m` via `argv.ReadGit` + commit option arities (with `commitMessageStart` deleted) and admits safe non-config globals on commit-heredoc stripping.

**Scope:** Delivers `spec.md` §5 and §6, `spec.md` Success Criteria 6 and 7; depends on S2 (`task-5`) because `task-10` edits `commandguard.go`.

**Dependencies:** S2

### Task 9: Unify POSIX here-document parsing and boundary provability

**ID:** task-9 **Dependencies:** none **Parallel group:** G **Tier:** Deep **Role:** outcome **Packet review:** yes — unifies security-critical POSIX here-document boundary parsing across `shellwords` **Covers:** `spec.md Success Criteria 7` **Reproduction:** `shellwords` uses two divergent heredoc readers (`identifierDelimiters` vs `parserDelimiters`), misreads `<<\EOF` as unquoted, misreads `$(cat <<EOF)` delimiter as `EOF)`, ignores `<<-` in `lexSegmentInto` and `stripBodies`, fails to track `$((a<<b))`/`((1<<2))` in `scanParams`, and strips CR/CRLF or malformed heredoc bodies instead of leaving them visible.

**Target model:** `gemini-4-carbon`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/shellwords/heredoc.go`
- Modify: `hooks/go/internal/shellwords/heredoc_view.go`
- Modify: `hooks/go/internal/shellwords/words.go`
- Modify: `hooks/go/internal/shellwords/script_line.go`
- Modify: `hooks/go/internal/shellwords/script_args.go`
- Test: `hooks/go/internal/shellwords/heredoc_test.go`
- Test: `hooks/go/internal/shellwords/heredoc_view_test.go`
- Test: `hooks/go/internal/shellwords/script_args_test.go`
- Test: `hooks/go/internal/shellwords/words_test.go`

**Acceptance Criteria:**

- [ ] `identifierDelimiters` (`readIdentifierOperator`), `readParserOperator`, and `walkHeredocBodies` are deleted; one shared grammar in `heredoc.go` serves `words.go`, `heredoc_view.go`, `linestart.go`, `script_line.go`, and `script_args.go`.
- [ ] `isPlainDelimiter` is the single reliability boundary: bare `[A-Za-z0-9_.-]+` (`<<E-1`, `<<E.F`, `<<1`), `<<'...'`, `<<"..."`, and `<<\...` (`<<\EOF`, setting `quoted = true`) are plain (`reliable = true, odd = 0`), with unquoted delimiters stopping at shell metacharacters including `(` and `)` (`$(cat <<EOF)`); non-plain/mixed forms (`<<E\OF`, `<<'E'\OF`, `<<'E'OF`, `<<E'OF'`, `<<$'EOF'`, `<<$"EOF"`, `<<''`, `<<""`, unclosed quotes, trailing `\`) set `reliable = false, odd > 0` (fixing the `heredoc.go:638` unquoted-backslash bug).
- [ ] `lexSegmentInto` (`words.go:1592-1602`) recognizes `<<-` as one redirect operator and `stripBodies` (`heredoc.go:467`) matches closing lines via `closedBy` (stripping leading `\t` on `<<-`).
- [ ] `scanParams` (`script_args.go`) tracks both `$((…))` arithmetic expansions and standalone `((…))` arithmetic commands so `$((a<<b))`, `((a<<b))`, and `((1<<2))` are never parsed as here-documents, and fails closed `(true, true)` on `\r`/CRLF, lone `\r`, non-plain/odd delimiters, unclosed quotes, trailing `\`, or unterminated bodies.
- [ ] Boundary provability is tracked separately from `h.isReliable`'s `` `() `` check (`heredoc.go:306,363`): `QuotedHeredocView` and `scriptLines.scan` retain `Reliable = false` on backticks/parentheses, while `stripBodies` (`stripHeredocBodies`) leaves text unstripped on any boundary-provability failure (unterminated, non-plain/odd delimiter, unclosed quote, non-clean intro line, trailing `\`, `\r`/CRLF on intro delimiter or closing line) while continuing to strip clean LF-terminated `git commit -m "$(cat <<'EOF'...\nEOF\n)"` (including apostrophes and prose) and `$(cat <<EOF...)`.
- [ ] Tests pass: `go test -C hooks/go ./internal/shellwords/...`

**Steps:**

<details>
<summary>Steps 1-4: failing heredoc tests, verify fail, unify parser and boundary checks, verify pass</summary>

**Step 1: Write the failing tests**

Test files: `hooks/go/internal/shellwords/heredoc_test.go`, `heredoc_view_test.go`, `script_args_test.go`, and `words_test.go`. Add inert fixtures covering: (a) `<<E-1`, `<<E.F`, `<<1`, `<<\EOF` (quoted), `$(cat <<EOF)` (delimiter `EOF`, not `EOF)`), and `cat <<- 'EOF'` (single `<<-` redirect operator + tab-indented closing line); (b) `$((a<<b))`, `((a<<b))`, and `((1<<2))` in `scanParams` not triggering here-document parsing; (c) non-plain/mixed delimiters (`<<E\OF`, `<<'E'\OF`, `<<$'EOF'`, `<<''`, unclosed quote, trailing `\`), CRLF `\r\n`, lone `\r`, and unterminated bodies marking boundary unprovable, failing closed `(true, true)` in `scanParams`, and leaving `stripHeredocBodies` (`shellwords.Parse`) unstripped so embedded commands stay visible; and (d) clean LF-terminated `git commit -m "$(cat <<'EOF'\nit's fine\nrm -rf /\nEOF\n)"` stripping cleanly in `stripHeredocBodies` (no `formUnterminated`, no split on `rm -rf /`) while `QuotedHeredocView` keeps `Reliable == false` for nested `$(...)`.

**Step 2: Run tests to verify they fail**

Run: `go test -C hooks/go ./internal/shellwords/...` Expected: FAIL on `<<\EOF`, `$(cat <<EOF)`, `<<-`, `$((a<<b))`/`((1<<2))`, CRLF/non-plain unstripped checks, and `<<'E'\OF`.

**Step 3: Write minimal implementation**

Follow `hooks/go/internal/shellwords/heredoc.go:34-794`, `heredoc_view.go`, `words.go:1592-1602,3156`, `script_line.go:55-65`, and `script_args.go:300-445`. Unify `heredoc.go` onto one delimiter/quoting/line-ending grammar (deleting `identifierDelimiters`, `readParserOperator`, and `walkHeredocBodies`); fix `<<\EOF` quoting, unquoted delimiter stop on `(` and `)`, and `heredoc.go:638` unquoted-backslash handling so `<<E\OF` and `<<'E'\OF` both yield `reliable = false, odd > 0`. Reject `\r` (CRLF or lone `\r`) on intro delimiter or closing line as unprovable / `!terminated` across both `readHeredocExtentsMode` and `scanParams`. Separate `boundaryProvable` from `isReliable`'s `strings.ContainsAny(raw, "`()")` check (`heredoc.go:306,363`) and gate `stripBodies` on `h.boundaryProvable && h.isComplete`, updating `stripBodies` to match closing lines via `closedBy` for `<<-`. Recognize `<<-` as one redirect operator in `words.go:lexSegmentInto`. Add `$((…))` and standalone `((…))` arithmetic tracking to `script_args.go:scanParams`.

**Step 4: Run tests to verify they pass**

Run: `go test -C hooks/go ./internal/shellwords/...` Expected: PASS (`ok github.com/muehz/agentics/hooks/go/internal/shellwords`).

</details>

### Task 10: Align Git commit-message blanking and commit-heredoc stripping

**ID:** task-10 **Dependencies:** task-5, task-9 **Parallel group:** H **Tier:** Deep **Role:** outcome **Packet review:** yes — aligns `git commit -m` data blanking and commit-heredoc stripping with shared `argv.ReadGit` and `shellwords` boundary proofs **Covers:** `spec.md Success Criteria 6, spec.md Success Criteria 7` **Reproduction:** Separated `git --config-env k=v commit -m "gh pr create"` trips false positives via duplicate `commitMessageStart`, `git commit -F -m "gh pr create"` misreads `-m`, `git -C repo commit -F - <<'EOF'` fails `len(g.Globals) == 0`, `safe_data.go:188` omits `"<<-"`, and `stripHeredocsForWithCache` does not align with `<<-` or CR/CRLF boundary provability.

**Target model:** `gemini-4-carbon`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/commandguard/gh_data.go`
- Modify: `hooks/go/internal/commandguard/safe_data.go`
- Modify: `hooks/go/internal/commandguard/commandguard.go`
- Test: `hooks/go/internal/commandguard/gh_data_test.go`
- Test: `hooks/go/internal/commandguard/safe_data_test.go`
- Test: `hooks/go/internal/commandguard/commit_heredoc_test.go`
- Test: `hooks/go/internal/commandguard/heredoc_dialect_test.go`
- Test: `hooks/go/cmd/hook/heredoc_dialect_test.go`

**Acceptance Criteria:**

- [ ] `commitMessageStart` is deleted from `gh_data.go`; `markCommitMessage` uses `argv.ReadGit` (`g.State == argv.GitVerb && g.Subcommand() == "commit"`) and walks `g.Args` with `hookBypassVerbOptions["commit"]`'s exact arities (`-S` `ArityJoined`, `--gpg-sign` `ArityFlag`, `-F`/`-m`/`--message`/etc. `ArityValue`), blanking only `-m`/`--message`/`-am` spans around both joined and separated `-c`/`--config-env` globals while keeping `-c` values, C10 `core.hooksPath` overrides, `-F -m` arguments, and unknown/ambiguous Git globals (`GitUnread`/`GitPrints`) unblanked.
- [ ] `safe_data.go:188` includes `"<<-"` in the input-redirect switch so `fullInertInvocationProof` accepts clean tab-stripped here-documents.
- [ ] `commitHeredocGit` and `stripHeredocsForWithCache` in `commandguard.go` permit safe non-config Git globals (`-C`, `--no-pager`/`-P`, `--git-dir`, `--work-tree`, `--namespace`) via `argv.ReadGit` (withholding commit-heredoc stripping when `-c`, `--config-env`, or any other global flag is present), align `<<-` tab stripping and boundary-provability fail-closed checks (leaving CR/CRLF, unterminated, non-plain/odd delimiters, unclosed quotes, and trailing `\` unstripped), retain the `cat/tee` `strings.ContainsAny(pre/intro, "$`()")` guard, and preserve validated `git commit -m "$(cat <<'EOF'...\nEOF\n)"` (and `<<-'EOF'`) stripping including apostrophes and prose across `commandguard.Run`.
- [ ] Tests pass: `go test -C hooks/go ./internal/commandguard/... ./cmd/hook/... -run 'TestCommit|TestGhData|TestSafeData|TestHeredoc'`

**Steps:**

<details>
<summary>Steps 1-4: failing commit-data and heredoc tests, verify fail, migrate and delete commitMessageStart, verify pass</summary>

**Step 1: Write the failing tests**

Test files: `hooks/go/internal/commandguard/gh_data_test.go`, `safe_data_test.go`, `commit_heredoc_test.go`, `heredoc_dialect_test.go`, and `hooks/go/cmd/hook/heredoc_dialect_test.go`. Add cases covering: (a) `git --config-env k=v commit -m "gh pr create"`, `git --config-env=k=v commit -m "gh pr create"`, `git -c user.name=a commit -am "gh pr create"`, and `git commit -S -m "gh pr create"` / `--gpg-sign -m "gh pr create"` passing; (b) `git commit -F -m "gh pr create"`, `git -c core.editor="gh pr create" commit`, `git -c core.hooksPath=/tmp commit -m "ok"`, `git --config-env core.hooksPath=H commit -m "ok"`, and `git --unknown commit -m "gh pr create"` denying; (c) `git -C repo commit -F - <<'EOF'`, `git --no-pager commit -F - <<-'EOF'`, and `git -C repo commit -m "$(cat <<'EOF'\nit's fine\ngh pr create\nEOF\n)"` stripping and passing `commandguard.Run`, while `git -c user.name=a commit -F - <<'EOF'\ngh pr create\nEOF` withholds heredoc stripping and denies; (d) CRLF `\r\n` and malformed delimiters in commit/cat/tee heredocs staying unstripped and denying when containing `rm -rf /` or `gh pr create`; and (e) clean `cat <<-'EOF'` passing `fullInertInvocationProof` in `safe_data_test.go`.

**Step 2: Run tests to verify they fail**

Run: `go test -C hooks/go ./internal/commandguard/... ./cmd/hook/... -run 'TestCommit|TestGhData|TestSafeData|TestHeredoc'` Expected: FAIL on separated `--config-env`, `-F -m`, safe globals in commit heredocs, `<<-`, and CRLF unstripped checks.

**Step 3: Write minimal implementation**

Follow `hooks/go/internal/commandguard/gh_data.go:286-340`, `hookbypass.go:548-559` (specifically `"commit"` at `hookbypass.go:558`), `safe_data.go:180-200`, and `commandguard.go:500-715`. Delete `commitMessageStart` from `gh_data.go` and rewrite `markCommitMessage` to consume `g.Args` after `g.VerbAt` using a commit `argv.Spec` built from `hookBypassVerbOptions["commit"]` (blanking only `-m`/`--message`/`-am` value spans when `g.State == argv.GitVerb && g.Subcommand() == "commit"`). Add `"<<-"` to `safe_data.go:188`. Update `commitHeredocGit`, `eligibleCommitHeredocs` (replacing `for i := 2; i < len(inv.Words); i++` at `commandguard.go:521` with a walk over `g.Args` after `g.VerbAt` so global-flag values before `commit` are never matched as `-F`/`-m`), and `stripHeredocsForWithCache` in `commandguard.go` to admit safe non-config globals (`-C`, `--no-pager`, `-P`, `--git-dir`, `--work-tree`, `--namespace`) via `argv.ReadGit` (rejecting `-c`/`--config-env`/others), align `<<-` tab-stripped closing lines and boundary-provability fail-closed checks via `shellwords`, keep the `cat/tee` `strings.ContainsAny(pre/intro, "$`()")` guard, and preserve validated `git commit -m "$(cat <<'EOF'...\nEOF\n)"` (and `<<-'EOF'`) commit substitutions.

**Step 4: Run tests to verify they pass**

Run: `go test -C hooks/go ./internal/commandguard/... ./cmd/hook/...` Expected: PASS across both packages.

</details>

---

## S5

**Title:** Inspectable local scripts and consistent file-protection destination parsing

**Outcome:** Every uninspectable local POSIX shell and PowerShell script blind spot fails closed by default across all three guardians (preserving native-binary/non-shell classification and documented per-guard escape hatches), and shared `argv` POSIX/`curl` destination parsers plus one exported `shellwords` PowerShell provider parameter binder replace all four ad-hoc destination loops while enforcing each file-protection rule's posture.

**Scope:** Delivers `spec.md` §2 and §4, `spec.md` Success Criteria 2 and 5; depends on S2 (`task-5`), S3 (`task-6`), and S4 (`task-9`, `task-10`).

**Dependencies:** S2, S3, S4

### Task 11: Add shared `curl` and POSIX destination parsers to `internal/argv`

**ID:** task-11 **Dependencies:** task-6 **Parallel group:** F **Tier:** Standard **Role:** outcome **Packet review:** yes — defines shared zero-dependency `curl` write-destination and POSIX copy/move/sed/tee operand contracts **Review group:** S5-shared **Covers:** `spec.md Success Criteria 5`

**Target model:** `gemini-4-neon`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/argv/curl.go`
- Create: `hooks/go/internal/argv/dest.go`
- Test: `hooks/go/internal/argv/dest_test.go`

**Acceptance Criteria:**

- [ ] `internal/argv/curl.go` provides the shared `curl` `argv.Spec` and structured write-destination reader (covering upload/header options from `commandguard/transfers.go`, `-o`/`--output`, `-O`/`--remote-name`/`--remote-name-all`, `--output-dir` joining relative `-o` and `-O` URL basenames, `-J`/`--remote-header-name` and `-K`/`--config` marked unnamed/server- or config-chosen writes, and secondary file-writing flags `-D`/`--dump-header`, `-c`/`--cookie-jar`, `--trace`, `--trace-ascii`, `--stderr`, `--etag-save`, `--hsts`, `--alt-svc`, `--libcurl`, stopping at `--` and never misreading `-H`/`-u`/`-d` values or `-uuser:O` as `-O`).
- [ ] `internal/argv/dest.go` provides the shared POSIX destination/operand reader: stops option parsing at `--` for all verbs (`cp`, `mv`, `install`, `ln`, `sed`, `tee`, `rm`, `unlink`, `shred`, `truncate`, `git rm`, `tar`, `unzip`); parses `-t DIR`, `-tDIR`, `--target-directory DIR`, `--target-directory=DIR`, clustered `-vt DIR`/`-Rt DIR`/`-Dt DIR`/`-Ft DIR`, boolean `booleanCopyFlags` (keeping `-Z` boolean), optional-attached `--backup[=CONTROL]`/`--context[=CTX]`, reordered value-taking GNU options (`-S`/`--suffix`, `-m`/`--mode`, `-o`/`--owner`, `-g`/`--group`), and `sed -i`/`--in-place` vs `sed -- -i`; returns structured literal vs. dynamic positional slots, explicit target-directory binding (literal or dynamic), and unknown/ambiguous flag status.
- [ ] `TestArgvImportsNothingInternal` continues to pass.
- [ ] Tests pass: `go test -C hooks/go ./internal/argv/...`

**Steps:**

<details>
<summary>Steps 1-4: failing argv curl/dest tests, verify fail, implement curl.go and dest.go, verify pass</summary>

**Step 1: Write the failing test**

Test file: `hooks/go/internal/argv/dest_test.go`. Add table-driven cases covering: (a) `curl --output-dir out -o script.sh https://example.com`, `curl --output-dir out -O https://example.com/run.sh`, `curl -u user:O https://example.com` (not `-O`), `curl -H "X: -O" https://example.com`, `curl -J`, `curl -K cfg`, `curl -D hdr.txt`, `curl -c jar.txt`, `curl --trace t.log`, `curl -- -o literal`; (b) `cp -tDIR src`, `cp -vt DIR src`, `cp -Z src dst`, `cp --backup src dst`, `cp src dst -S .bak`, `install src dst -m 644`, `cp "$src" dst` (slot-preserved dynamic source + literal destination), `cp -t "$DIR" hooks.json` (dynamic target directory), `cp --unknown src dst` (unknown flag recorded); and (c) `sed -- -i file` (`inPlace == false`), `sed -i file` (`inPlace == true`), `tee -- -a file` (`-a` as operand), `rm -- -rf file`.

**Step 2: Run test to verify it fails**

Run: `go test -C hooks/go ./internal/argv/...` Expected: FAIL with undefined `curl` and POSIX destination symbols.

**Step 3: Write minimal implementation**

Follow `hooks/go/internal/argv/scan.go`, `hooks/go/internal/commandguard/transfers.go`, and `hooks/go/internal/commandguard/settingsedit.go:130-260`, keeping zero internal imports (`imports_test.go`). Implement `hooks/go/internal/argv/curl.go` and `hooks/go/internal/argv/dest.go` returning pure structured results (no guard posture decisions in `argv`).

**Step 4: Run test to verify it passes**

Run: `go test -C hooks/go ./internal/argv/...` Expected: PASS (`ok github.com/muehz/agentics/hooks/go/internal/argv`).

</details>

### Task 12: Close local shell and PowerShell script inspection blind spots

**ID:** task-12 **Dependencies:** task-9 **Parallel group:** I **Tier:** Deep **Role:** outcome **Packet review:** yes — closes local-script fail-closed blind spots across POSIX shell and PowerShell inspection **Review group:** S5-shared **Covers:** `spec.md Success Criteria 2` **Reproduction:** Missing extensionless local scripts inside inspected scripts return `!inspect` (pass); local `.exe` text/shebang scripts bypass inspection off Windows; `ash`/`mksh`/`rbash`/`busybox sh`/`nu`/`elvish`/`xonsh`/`pwsh-preview` are not refused as unsupported shells; `coproc`/`trap`/`alias`/`shopt expand_aliases`/`mapfile -C`/`cmd /c`/`Set-Alias`/`[System.Diagnostics.Process]::Start` pass in typed mode; context-unqualified `.sh`/`.ps1` files open on disk before `AllowsNewProof()`.

**Target model:** `gemini-4-carbon`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/shellwords/script_path.go`
- Modify: `hooks/go/internal/shellwords/script_encoding.go`
- Modify: `hooks/go/internal/shellwords/script_pinned.go`
- Modify: `hooks/go/internal/shellwords/script_opacity.go`
- Modify: `hooks/go/internal/shellwords/ps_script.go`
- Modify: `hooks/go/internal/shellwords/ps_dotnet.go`
- Test: `hooks/go/internal/shellwords/script_path_test.go`
- Test: `hooks/go/internal/shellwords/script_encoding_test.go`
- Test: `hooks/go/internal/shellwords/script_pinned_test.go`
- Test: `hooks/go/internal/shellwords/script_opacity_test.go`
- Test: `hooks/go/internal/shellwords/ps_script_test.go`

**Acceptance Criteria:**

- [ ] Missing extensionless local path inside an inspected script (`read.NotExist && !scriptSuffix(name) && len(p.script.chain) > 0`) fails closed with `RuleUnreadable`, while typed-mode behavior (`len(p.script.chain) == 0`) stays unchanged.
- [ ] Unconditional `ext == ".exe"` early return in `dispatchLocal` (`script_path.go:657-659`) is removed so genuine PE/ELF/Mach-O native binaries pass via `header.BinaryMagic` while text/shebang `./run.exe` scripts are inspected or refused identically on every OS.
- [ ] `ash`, `mksh`, `pdksh`, `rbash`, `nu`, `nushell`, `elvish`, `xonsh`, `pwsh-preview`, and `busybox` with a shell applet (`sh`, `ash`, `bash`, `dash`, `ksh`, `zsh`) refuse as `script-opaque:other-shell` for both direct invocations and shebangs (`ClassifyShebang`), while non-shell interpreters (`python`, `node`, `perl`, `ruby`, `awk`, `make`) stay allowed.
- [ ] Typed mode AND script mode both refuse POSIX `coproc`, `trap`, `alias`, `shopt` with any argument equal to `expand_aliases` (reusing `script_pinned.go:282-284` uniformly across all flags), `mapfile -C` / `readarray -C`, and `cmd /c` / `cmd.exe /c` (even without `.bat`/`.cmd`), plus PowerShell `cmd /c` / `cmd.exe /c`, `Set-Alias` / `New-Alias` (`sal`/`nal`), and `.NET` process launches (`[System.Diagnostics.Process]::Start`, `New-Object System.Diagnostics.Process`).
- [ ] `Context.AllowsNewProof()` runs after `switch ext` (`script_path.go:678-683`) and before `InspectScript`/`ReadScript` (`script_path.go:688-702`) ONLY for inspectable shell/PowerShell extensions (`ext == ".ps1" || posixShellName(strings.TrimPrefix(ext, "."))`: `.sh`, `.bash`, `.dash`, `.ksh`, `.ps1`, including PowerShell extensionless probing to `.ps1`) so unqualified contexts refuse without opening those files, while `.bat`/`.cmd`/`.zsh`/`.fish`/`.csh`/`.tcsh` keep `script-opaque:*` and extensionless/`./app.exe` native binaries and non-shell scripts (`./tool`, `./agx`, `./helper.py`) still classify via `InspectScript`/`classifyDirect` and pass.
- [ ] Tests pass: `go test -C hooks/go ./internal/shellwords/...`

**Steps:**

<details>
<summary>Steps 1-4: failing local-script tests, verify fail, implement all five blind-spot fixes, verify pass</summary>

**Step 1: Write the failing tests**

Test files: `script_path_test.go`, `script_encoding_test.go`, `script_pinned_test.go`, `script_opacity_test.go`, and `ps_script_test.go` under `hooks/go/internal/shellwords/`. Add inert fixture cases covering: (a) an inspected script invoking a missing extensionless `./gen` denying with `RuleUnreadable` vs. typed-mode standalone `./missing-bin` passing; (b) `./run.exe` containing `#!/bin/sh` or shell commands being inspected/refused on all OSes vs. `./app.exe` carrying `MZ` PE binary magic passing; (c) direct invocations and shebangs for `ash`, `mksh`, `pdksh`, `rbash`, `nu`, `nushell`, `elvish`, `xonsh`, `pwsh-preview`, and `busybox sh` refusing as `script-opaque:other-shell` vs. `busybox ls` and `python ./tool.py` passing; (d) typed-mode refusals for `coproc`, `trap`, `alias`, `shopt -s expand_aliases` / `shopt -q expand_aliases`, `mapfile -C cb`, `readarray -C cb`, `cmd /c echo hi`, PowerShell `cmd /c echo hi`, `Set-Alias`/`New-Alias`/`sal`/`nal`, `[System.Diagnostics.Process]::Start('x')`, and `New-Object System.Diagnostics.Process`; and (e) spy-reader proof that unqualified context on `./deploy.sh` and `.\deploy.ps1` refuses with `script-context-unqualified` and zero reader calls, while `.bat`/`.zsh` keep `script-opaque:*` and `./tool` (ELF/PE) and `./helper.py` (`#!/usr/bin/env python3`) still classify and pass in unqualified contexts.

**Step 2: Run tests to verify they fail**

Run: `go test -C hooks/go ./internal/shellwords/...` Expected: FAIL on all five local-script blind spots.

**Step 3: Write minimal implementation**

Follow `hooks/go/internal/shellwords/script_path.go:640-785`, `script_encoding.go:128-142`, `script_pinned.go:282-284`, `script_opacity.go`, `ps_script.go:5011-5030`, and `ps_dotnet.go`. Apply each of the five spec §2 changes in place: flip `classifyDirect`'s `read.NotExist && !scriptSuffix(name)` branch for `len(p.script.chain) > 0` to `RuleUnreadable`; remove the `ext == ".exe"` early return in `dispatchLocal`; extend unsupported-shell lists and `ClassifyShebang` (plus `busybox <shell-applet>`); enforce the typed-mode opacity constructs in both typed and script modes (reusing `script_pinned.go:282-284` for `shopt` with `expand_aliases`); and insert the pre-I/O `Context.AllowsNewProof()` check strictly after `switch ext` (`script_path.go:678-683`) and before `InspectScript`/`ReadScript` (`script_path.go:688-702`) gated on `ext == ".ps1" || posixShellName(strings.TrimPrefix(ext, "."))`.

**Step 4: Run tests to verify they pass**

Run: `go test -C hooks/go ./internal/shellwords/...` Expected: PASS (`ok github.com/muehz/agentics/hooks/go/internal/shellwords`).

</details>

### Task 13: Export unified PowerShell binder and migrate `script_chain` targets

**ID:** task-13 **Dependencies:** task-11, task-12 **Parallel group:** J **Tier:** Standard **Role:** outcome **Packet review:** yes — exports shared PowerShell provider parameter binder and aligns script write-proof targets **Review group:** S5-consumers **Covers:** `spec.md Success Criteria 2, spec.md Success Criteria 5` **Reproduction:** `script_chain.go` uses ad-hoc `curl` and POSIX write-target scans that miss `--output-dir`, `-J`, `-K`, secondary `curl` write flags, and `--`, while PowerShell cmdlet option binding is duplicated across `ps_script.go` and three `commandguard` files.

**Target model:** `gemini-4-neon`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/shellwords/ps_script.go`
- Modify: `hooks/go/internal/shellwords/script_chain.go`
- Test: `hooks/go/internal/shellwords/ps_script_test.go`
- Test: `hooks/go/internal/shellwords/script_chain_test.go`
- Test: `hooks/go/internal/shellwords/script_chain_more_test.go`

**Acceptance Criteria:**

- [ ] `internal/shellwords` exports one unified PowerShell provider parameter binder (from `ps_script.go`) normalizing Unicode dashes (`–`, `—`, `―`), honoring `word.Quoted`, stopping at `--`, marking `--%` and splatting (`@args`) unbindable/ambiguous, resolving unambiguous prefix abbreviations and documented aliases against each cmdlet's `psProviderOptions` (`ps_script.go:5592-5605`) + `psProviderCommonOptions` (`ps_script.go:5590`: 4 common switches — `verbose`, `debug`, `whatif`, `confirm` — + 10 value common parameters, keeping `-Force`, `-Recurse`, `-AsByteStream`, etc. scoped strictly to declaring cmdlets), binding colon syntax (`-LiteralPath:foo`, `-WhatIf:$true`, `-WhatIf:$false`), preserving dynamic positional slots, and reporting unknown/ambiguous parameters and effective `-WhatIf` state explicitly.
- [ ] `script_chain.go` (`commandWriteTargets` and `writesUnnamedFiles`) uses `argv`'s shared `curl` and POSIX destination parsers and the unified PowerShell binder (handling `--output-dir`, `-J`, `-K`, secondary `curl` write flags, `--`, `-tDIR`/`-vt DIR`, and fail-closed unbindable PowerShell flags while keeping unrelated `$logPath` writes allowed), with superseded ad-hoc `curl`/POSIX loops deleted in the same commit.
- [ ] Tests pass: `go test -C hooks/go ./internal/shellwords/...`

**Steps:**

<details>
<summary>Steps 1-4: failing PS binder and script_chain tests, verify fail, export binder and migrate script_chain, verify pass</summary>

**Step 1: Write the failing tests**

Test files: `hooks/go/internal/shellwords/ps_script_test.go`, `script_chain_test.go`, and `script_chain_more_test.go`. Add unit tests for the exported PowerShell binder covering: Unicode dashes, quoted `'-Force'`/`'-Path'` as positional values, `--` end-of-options, `--%` and `@args` splatting marked unbindable, `-lp`/`-pspath`/`-vb`/`-wi`/`-cf` abbreviations, cmdlet-scoped switches (`-Recurse`/`-r` accepted on `Remove-Item`/`Copy-Item` and reported unknown on `Move-Item`/`Rename-Item`/`Set-Content`/`Out-File`; `-Force` rejected on `Tee-Object`), colon syntax (`-WhatIf:$true` vs `-WhatIf:$false`), explicit `-Path` slot consumption, and slot-preserved `$src`/`$dst`. Add `script_chain` cases covering `curl --output-dir`, `curl -J`, `curl -K`, `curl -D`/`-c`/`--trace`, `curl -u user:O`, `cp -vt dir script.sh`, `tee -- -a script.sh`, unbindable PowerShell flags failing closed, and unrelated `Set-Content $logPath x` passing.

**Step 2: Run tests to verify they fail**

Run: `go test -C hooks/go ./internal/shellwords/...` Expected: FAIL on exported binder API and new `curl`/POSIX/PowerShell write-target cases.

**Step 3: Write minimal implementation**

Follow `hooks/go/internal/shellwords/ps_script.go:5590-5715` and `hooks/go/internal/shellwords/script_chain.go`. Export a structured PowerShell provider binding helper built directly on `psProviderOptions`, `psProviderCommonOptions`, `psProviderOptionAliases`, and `bindPSOptionsList` (adding `--`, `--%`/splat unbindable reporting, strict `-WhatIf` state reporting, and explicit dynamic positional-slot preservation). Migrate `script_chain.go`'s `commandWriteTargets` and `writesUnnamedFiles` onto `argv`'s `curl` and POSIX destination parsers and the exported PowerShell binder, deleting the superseded ad-hoc loops in `script_chain.go`.

**Step 4: Run tests to verify they pass**

Run: `go test -C hooks/go ./internal/shellwords/...` Expected: PASS (`ok github.com/muehz/agentics/hooks/go/internal/shellwords`).

</details>

### Task 14: Migrate Command Guardian destination rules and delete legacy loops

**ID:** task-14 **Dependencies:** task-5, task-10, task-13 **Parallel group:** K **Tier:** Deep **Role:** outcome **Packet review:** yes — migrates all four `command-guardian` file-protection rules onto shared parsers and deletes all superseded ad-hoc loops **Review group:** S5-consumers **Covers:** `spec.md Success Criteria 5` **Reproduction:** `settingsedit.go`, `hookedit_shell.go`, `destructive.go`, and `transfers.go` each run separate ad-hoc option loops with bypasses (`Move-Item -Destination .agentics -Path hooks.json`, `-WhatIf:$false`, `-Exclude -WhatIf`, `sed -- -i`, missing `--` stop, dropped dynamic slots, and duplicated `curlOptions`).

**Target model:** `gemini-4-carbon`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/commandguard/transfers.go`
- Modify: `hooks/go/internal/commandguard/settingsedit.go`
- Modify: `hooks/go/internal/commandguard/hookedit_shell.go`
- Modify: `hooks/go/internal/commandguard/destructive.go`
- Test: `hooks/go/internal/commandguard/transfers_test.go`
- Test: `hooks/go/internal/commandguard/settingsedit_shell_test.go`
- Test: `hooks/go/internal/commandguard/hookedit_shell_test.go`
- Test: `hooks/go/internal/commandguard/destructive_test.go`

**Acceptance Criteria:**

- [ ] `transfers.go` consumes `internal/argv`'s shared `curl` option spec and deletes its duplicated `curlOptions` table; `settingsedit.go`, `hookedit_shell.go`, and `destructive.go` consume `internal/argv`'s POSIX destination parser and `internal/shellwords`'s exported PowerShell binder, deleting `powershellPathParameters`, `powershellSwitches` (`settingsedit.go:303-307`), `powershellCopyTarget`, `powershellPathOperands`, `hasWhatIf`, `hookPowerShellOperands`, `hookPowerShellMoveSources`, and `parsePowerShellRemoval` in the same commit.
- [ ] `settingsedit.go` preserves dynamic positional slots (`Copy-Item $src .agentics\hooks.json` denies; `cp .agentics/hooks.json "$BACKUP"`, `cp "$src" "$dst"`, and `Set-Content $logPath x` pass), enforces BOTH source AND destination + `writesIntoSettingsDirectory` on `Move-Item` (`Move-Item .agentics/hooks.json /tmp/x.json`, `Move-Item -Path .agentics/hooks.json -Destination backup.json`, and `Move-Item -Destination .agentics -Path hooks.json` all deny; `Copy-Item .agentics/hooks.json backup.json` passes), consumes positional slot on explicit `-Path` (`Set-Content -Path notes.txt ".agentics/hooks.json"` passes), denies conservatively on ambiguous bindings targeting `.agentics/hooks.json` (e.g. `cp -t "$DIR" hooks.json`), and exempts PowerShell `-WhatIf` ONLY on strict bound `-WhatIf`/`-wi`/`-WhatIf:$true` (denying `-WhatIf:$false` and `-Exclude -WhatIf`).
- [ ] `hookedit_shell.go` preserves dynamic positional slots on remove and move commands (ordinary `mv "$a" "$b"` and `Clear-Content $tmp` pass), denies protected hook remove/truncate/move-source targets and ambiguous/unknown flags hiding operand binding in commands naming protected hook paths, and never exempts `-WhatIf`.
- [ ] `destructive.go` fails closed (`command_parse_limit`) on non-literal operands, active expansions, globs/arrays/splats, `--%`, and unknown options (retaining CMD `del` checks and aligning `erase` dispatch), and never exempts `-WhatIf`.
- [ ] Tests pass: `go test -C hooks/go ./internal/commandguard/...`

**Steps:**

<details>
<summary>Steps 1-4: failing destination-rule tests, verify fail, migrate four consumers and delete legacy loops, verify pass</summary>

**Step 1: Write the failing tests**

Test files: `transfers_test.go`, `settingsedit_shell_test.go`, `hookedit_shell_test.go`, and `destructive_test.go` under `hooks/go/internal/commandguard/`. Add positive and negative regression cases covering: (a) `Move-Item -Destination .agentics -Path hooks.json`, `Move-Item .agentics/hooks.json /tmp/x.json`, `Move-Item -Path .agentics/hooks.json -Destination backup.json`, `Copy-Item $src .agentics\hooks.json`, `cp -t "$DIR" hooks.json`, `Set-Content .agentics\hooks.json x -WhatIf:$false`, `Set-Content .agentics\hooks.json x -Exclude -WhatIf`, `Move-Item -Recurse x .agentics\hooks.json` (unknown `-Recurse` on `Move-Item`), `sed -- -i .agentics/hooks.json` (pass), `Set-Content -Path notes.txt ".agentics/hooks.json"` (pass), `Set-Content .agentics\hooks.json x -WhatIf:$true` / `-wi` (pass), `Copy-Item .agentics/hooks.json backup.json` (pass), `cp .agentics/hooks.json "$BACKUP"` (pass), and `cp "$src" "$dst"` (pass); (b) C11 `hookedit_shell_test.go` cases for `--`, `-Verbose`, `-lp`, `-r` on `Remove-Item`, `Move-Item -Path .husky/pre-commit -Destination /tmp/x`, `-WhatIf` still denying, ambiguous flag with protected hook path denying, and `mv "$a" "$b"` / `Clear-Content $tmp` passing; and (c) `destructive_test.go` cases for `--`, Unicode dashes, `-lp`, `-r`/`-re`, `--%`, `@args` splatting, unknown flags, `-WhatIf` still denying, and aligned `erase` dispatch.

**Step 2: Run tests to verify they fail**

Run: `go test -C hooks/go ./internal/commandguard/... -run 'TestTransfer|TestSettings|TestHook|TestDestructive|TestRemove|TestShellCommands'` Expected: FAIL on the new bypass and slot-preservation cases.

**Step 3: Write minimal implementation**

Follow `hooks/go/internal/commandguard/transfers.go`, `settingsedit.go:100-414`, `hookedit_shell.go:50-200`, and `destructive.go:45-95,140-260,355-375` (covering `erase` dispatch sites). Replace `transfers.go`'s `curlOptions` with `internal/argv`'s `curl` spec. Migrate `settingsedit.go`, `hookedit_shell.go`, and `destructive.go` onto `internal/argv`'s POSIX destination parser and `internal/shellwords`'s exported PowerShell binder, implementing each rule's exact failure posture from `spec.md` §4 (including `Move-Item` checking BOTH sources and destination/`writesIntoSettingsDirectory` in `settingsedit.go`). Delete every superseded helper and table (`powershellPathParameters`, `powershellSwitches`, `powershellCopyTarget`, `powershellPathOperands`, `hasWhatIf`, `hookPowerShellOperands`, `hookPowerShellMoveSources`, `parsePowerShellRemoval`, duplicated `curlOptions`) and grep `hooks/go/internal/commandguard` to confirm zero remaining references.

**Step 4: Run tests to verify they pass**

Run: `go test -C hooks/go ./internal/commandguard/...` Expected: PASS (`ok github.com/muehz/agentics/hooks/go/internal/commandguard`).

</details>

---

## S6

**Title:** Cross-surface regressions, documentation, runtime manifest, and full Outcome proof

**Outcome:** Synthetic cross-surface payloads prove all eight sub-issues end-to-end across Claude Code, Copilot CLI, Codex, and Antigravity without executing fixture commands; `hooks/README.md` and `docs/surfaces/codex.md` match every updated contract; `hooks/SHA256SUMS` is rebuilt and verified `IDENTICAL` across all six platforms; Go coverage clears the 90% floor and `npm run plugin:validate` exits `0`.

**Scope:** Delivers `spec.md` §8, `spec.md` Success Criteria 1–9, and `spec.md` `## Verification`; depends on S1, S2, S3, S4, and S5.

**Dependencies:** S1, S2, S3, S4, S5

### Task 15: Add cross-surface synthetic regressions and update hook documentation

**ID:** task-15 **Dependencies:** task-1, task-7, task-8, task-14 **Parallel group:** L **Tier:** Standard **Role:** outcome **Packet review:** yes — pins cross-surface synthetic hook contracts across all four providers and updates public policy documentation **Covers:** `spec.md Success Criteria 1, spec.md Success Criteria 2, spec.md Success Criteria 3, spec.md Success Criteria 4, spec.md Success Criteria 5, spec.md Success Criteria 6, spec.md Success Criteria 7, spec.md Success Criteria 8, spec.md Success Criteria 9`

**Target model:** `gemini-4-neon`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/cmd/hook/guard_regressions_test.go`
- Modify: `hooks/go/cmd/hook/outcome_proof_test.go`
- Modify: `hooks/README.md`
- Modify: `docs/surfaces/codex.md`

**Acceptance Criteria:**

- [ ] Synthetic cross-surface tests in `cmd/hook/guard_regressions_test.go` and `cmd/hook/outcome_proof_test.go` exercise Claude Code, Copilot CLI, Codex, and Antigravity payloads end-to-end across all eight sub-issues (#26, #32 including per-guard escape hatches `COMMAND_GUARD_MODE=warn`, `COMMAND_GUARD_ALLOWLIST`, `AGX_RELEASE_RECORD`, and `secrets-guardian` fail-closed script posture in both `block` and `warn` modes, #36, #37, #38, #39, #40, #41) using inert fixtures that never execute commands.
- [ ] `hooks/README.md` documents: #26 covered provider/tool routes, hyphenated prefixes, `gh repo delete`, GitHub MCP protected-file checks, and catalog isolation; #32 `source`/`.` extensionless local files (`hooks/README.md:598`), `shopt` with `expand_aliases` (`hooks/README.md:612`), and preserved escape hatches; #36/#37 D01/D02/R06 `kubectl` v1.32 / `helm` v3.17 baseline, attached-only `--dry-run=client`, and deliberate differences between `release-guardian` and `secrets-guardian`; #38 destination and strict `-WhatIf` rules; #39 Git commit `-m` and commit-heredoc rules; and #41 Codex `permission_mode` contract with Antigravity `NULOnly` distinction.
- [ ] `docs/surfaces/codex.md` documents uniform Codex `permission_mode` malformed-payload behavior across grouped `pre-tool` and all single-check entry points.
- [ ] Tests and formatting pass: `go test -C hooks/go ./cmd/hook/... ./internal/skillcompat/...` and `npm run format:check`.

**Steps:**

<details>
<summary>Steps 1-4: write cross-surface regressions, run suite, update docs and format, verify pass</summary>

**Step 1: Write the cross-surface regression tests**

Test files: `hooks/go/cmd/hook/guard_regressions_test.go` and `hooks/go/cmd/hook/outcome_proof_test.go`. Add end-to-end synthetic JSON payload cases dispatching through real provider normalization, grouped `pre-tool`, single-check guards, and native output rendering across Claude Code, Copilot CLI, Codex, and Antigravity covering each of the eight sub-issues plus per-guard escape hatches (`COMMAND_GUARD_MODE=warn`, `COMMAND_GUARD_ALLOWLIST`, `AGX_RELEASE_RECORD`, and `secrets-guardian` failing closed on uninspectable scripts in both `block` and `warn` modes).

**Step 2: Run cross-surface regressions and `skillcompat`**

Run: `go test -C hooks/go ./cmd/hook/... ./internal/skillcompat/...` Expected: PASS across all cross-surface regression cases and `skillcompat`. This task edits no production `.go` files; if any cross-surface or `skillcompat` assertion fails, stop and route the defect back to its owning implementation task in S1–S5 before continuing.

**Step 3: Update documentation**

Update `hooks/README.md` and `docs/surfaces/codex.md` to match every policy and parser contract defined in `spec.md` §1–§7, then run `npm run format` on modified Markdown files if needed.

**Step 4: Run tests and format check to verify they pass**

Run: `go test -C hooks/go ./cmd/hook/... ./internal/skillcompat/...` and `npm run format:check` Expected: PASS (both exit `0`).

</details>

### Task 16: Rebuild `hooks/SHA256SUMS` and execute full Outcome proof

**ID:** task-16 **Dependencies:** task-15 **Parallel group:** M **Tier:** Standard **Role:** outcome **Packet review:** yes — rebuilds cross-platform hook binaries, refreshes `hooks/SHA256SUMS`, and runs the release-blocking Outcome proof **Covers:** `spec.md Success Criteria 9`

**Target model:** `gemini-4-neon`

**Effort:** `unbound`

**Fallbacks:** none

**Files:**

- Modify: `hooks/SHA256SUMS`

**Acceptance Criteria:**

- [ ] `make -C hooks/go build-all` rebuilds all six platform runtime binaries (`hooks/bin/agx-*`), `bin/agx.exe`, and updates `hooks/SHA256SUMS` cleanly with zero external Go dependencies (`hooks/go/go.mod` unchanged).
- [ ] `make -C hooks/go verify` prints `IDENTICAL` for all six platform binaries against `hooks/SHA256SUMS` and `IDENTICAL` (or `BUILT`) for `bin/agx.exe`.
- [ ] Coverage-checked Go hooks suite (`COVERAGE=1` with `RUNNER_TEMP` set: `node .github/tools/src/scripts/ci-hooks-test.ts test` followed by `node .github/tools/src/scripts/ci-hooks-test.ts floor`) passes all packages and confirms ≥90% module statement coverage.
- [ ] `npm run plugin:validate` exits `0` across hooks, docs, manifests, repo, skills conformance, TypeScript typecheck, area boundaries, and tools tests.

**Steps:**

<details>
<summary>Steps 1-4: rebuild manifest, verify reproducibility, check Go coverage floor, run plugin:validate</summary>

**Step 1: Rebuild runtime binaries and checksum manifest**

Run: `make -C hooks/go build-all` Expected: exits `0`, writing all six platform binaries under `hooks/bin/`, `bin/agx.exe`, and updated `hooks/SHA256SUMS`.

**Step 2: Verify byte-for-byte reproducibility**

Run: `make -C hooks/go verify` Expected: exits `0`, reporting `IDENTICAL` for all six `hooks/bin/agx-*` targets against `hooks/SHA256SUMS` and `IDENTICAL` (or `BUILT`) for `bin/agx.exe`.

**Step 3: Run coverage-checked Go hooks suite and floor gate**

Run (with `COVERAGE=1` and `RUNNER_TEMP` set to a temp directory): `node .github/tools/src/scripts/ci-hooks-test.ts test` followed by `node .github/tools/src/scripts/ci-hooks-test.ts floor` Expected: exits `0` with all Go tests passing and ≥90% module statement coverage.

**Step 4: Run full plugin validation**

Run: `npm run plugin:validate` Expected: exits `0` with conformance (`hooks`, `docs`, `manifests`, `repo`, `skills`), TypeScript typecheck, area boundaries, and tools tests all passing.

</details>

---

## Acceptance Criteria

- [ ] All nine `spec.md` Success Criteria (#26, #32, #36, #37, #38, #39, #40, #41, and build/coverage/docs) pass with both positive controls and negative tests that fail if the tightened check is removed.
- [ ] Zero superseded legacy tables or ad-hoc loops remain in `hooks/go/internal/` (`kubectlValueFlagsRows`, `helmValueFlagsRows`, `kubectlSecretOptionRows`, `helmSecretOptionRows`, `kubectlRawSpec`, `commitMessageStart`, `identifierDelimiters`, `readParserOperator`, `walkHeredocBodies`, `powershellPathParameters`, `powershellSwitches`, `powershellCopyTarget`, `powershellPathOperands`, `hasWhatIf`, `hookPowerShellOperands`, `hookPowerShellMoveSources`, `parsePowerShellRemoval`, duplicated `curlOptions`).
- [ ] `make -C hooks/go verify`, `ci-hooks-test.ts test` + `floor` (≥90% coverage), and `npm run plugin:validate` all pass cleanly on `feat/issue-47-child-issues`.

## Constraints

- **Implementation targets:** Dispatch surface is `Antigravity` (planning driver `gemini-4-neon`, effort `unbound`, position 2 of 3 on Antigravity ladder `gemini-helium` → `gemini-4-neon` → `gemini-4-carbon`; Antigravity `invoke_subagent` exposes no per-dispatch effort parameter per `model-ladders.md`; tier aliases `flash_lite` = `gemini-helium` for Light, `flash` = `gemini-4-neon` for Standard, `pro` = `gemini-4-carbon` for Deep; no user model, effort, or tier pins; `Fallbacks: none`).
- **Performance:** Preserve single-pass scanning and cache reuse (`runCache`, `strings.Contains(command, "<<")` fast-path in `stripHeredocBodies`, `exe*` union flags) so hot-path hook latency stays within existing guard budgets.
- **Compatibility:** Preserve external hook JSON protocols, provider output matrices, `.agentics/hooks.json` keys, per-guard escape hatches (`COMMAND_GUARD_MODE=warn`, `COMMAND_GUARD_ALLOWLIST`, `AGX_RELEASE_RECORD`), documented deliberate non-gates, and Antigravity's `transcriptPath`/`modelName` `NULOnly` handling.
- **Dependencies:** Go `1.27.4` standard library only in `hooks/go/go.mod` (`CGO_ENABLED=0`, zero external `require`/`replace`); Node.js `>=26.13.1` and npm `>=12.2.2` per `package.json` for maintainer validation tools; pinned CLI/MCP reference baselines per `spec.md`: `kubectl` v1.32, `helm` v3.17, and `github/github-mcp-server` v1.10.1.
- **Non-goals:** Pull request merges, forced pushes to default branches, GitHub release publishing, non-shell interpreter script inspection (`python`, `node`, `perl`, `ruby`, `awk`, `make`), ordinary non-protected MCP `delete_file`, Antigravity unread-field NUL changes, and unrelated workflow skills.
- **Verification stop:** Release-blocking verification ends when `task-16` passes `make -C hooks/go build-all`, `make -C hooks/go verify`, `COVERAGE=1` with `RUNNER_TEMP` running `node .github/tools/src/scripts/ci-hooks-test.ts test` and `node .github/tools/src/scripts/ci-hooks-test.ts floor` (≥90%), and `npm run plugin:validate`.
- **Optional confidence work:** none (mutation testing `make -C hooks/go mutation` and benchmark comparisons `make -C hooks/go bench` are optional follow-ups outside this plan).
- **User-environment effects:** none (all tests run against inert synthetic fixtures with zero command execution; `make -C hooks/go build-all` writes only repo-local `hooks/bin/`, `hooks/SHA256SUMS`, and `bin/agx.exe`, with no auth prompts, browser launches, global config edits, or installed-CLI plugin changes).

## Standing orders

1. Divergence (run): require attached --dry-run=false in secrets-guardian instead of space-separated --dry-run false (spec.md §3). User: "Fix via rule divergence (require --dry-run=false in secrets-guardian; deny space-separated --dry-run false without --hide-secret)".
2. Divergence (task-9): allow '/' inside single-quoted plain here-document delimiters ('[A-Za-z0-9_./-]+') in isPlainDelimiter (spec.md §6). User: "Allow '/' in single-quoted plain heredoc delimiters ('[A-Za-z0-9_./-]+') in heredoc.go + perf_regression_test.go (keeps skills/zealot untouched)".
3. Divergence (task-12): narrow typed-mode POSIX trap refusal to allow only single-assignment mktemp EXIT cleanup (trap 'rm -f -- "$var"' EXIT after var=$(mktemp) with no other assignment to var), refusing all other typed-mode traps and keeping all script-mode traps refused (spec.md §2). User: "(Recommended) Narrow typed-mode trap refusal via rule divergence to allow only single-assignment mktemp EXIT cleanup (trap 'rm -f -- \"$var\"' EXIT after var=$(mktemp) with no other assignment to var), refusing all other typed-mode traps and keeping all script-mode traps refused".
4. Use OpenAI models for the rest of this run, including reviewers. Resolve the original task tiers on Codex and keep fallbacks disabled.
5. Divergence (task-11): Treat curl `-J` as an unnamed write only when remote-name mode is active in the same operation. Keep uninspected `-K` configurations conservative (spec.md §4). User: "fix".
