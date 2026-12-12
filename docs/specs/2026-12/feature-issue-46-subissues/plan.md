---
derived-from: [spec.md]
---

# Plan: Consistent workflow decisions across phases

> **For execution:** Use the `execute` skill with the approved [specification](spec.md) and [intent](intent.md).

**Goal:** A paused monitoring change and an uninterrupted one reach the same Gate decisions with one readiness answer,
explained commits and every required check intact.

**Why now:** Today a harmless reorder can demand approval again while a silent recommendation can appear settled.

**Biggest risk:** A changed plan could expand permission, so verify both the original source link and coverage of the
current scope before releasing work.

**Size:** 4 slices, 14 tasks (14 outcome, 0 support) in 9 parallel groups, with the skeleton path task-1 to task-14.

**Outcome proof:** In the disposable repository described below, run
`claude --plugin-dir "$stage" "Use Agentics to diagnose missing retry monitoring and help me carry the change through Gate. Keep all work local."`
Follow the paired run below. Both runs must match the guide predictions and show one readiness decision, a verified
reorder, one ownership decision, and consistent completion evidence. A removed check and mixed setup must stop affected
work.

**Skeleton path:** task-1 and task-5 → task-2 → task-3 → task-4 and task-6 → task-7 → task-8 and task-10 → task-9,
task-11 and task-12 → task-13 → task-14.

**Scope:**

- **In scope:** #46 with #12, #19, #21, #22, #23, #24 and #33, acceptance cases A through I.
- **Out of scope:** Publishing, blanket exemptions, changing frozen banks, unrelated workflows and changing what earlier
  approvals mean.
- **Non-negotiables:** Preserve exact consent, evidence, negative tests, task verification, and user control over
  external actions.

## Task index

| ID      | Slice | Task                                          | Role    | Tier     | Dependencies             | Parallel group |
| ------- | ----- | --------------------------------------------- | ------- | -------- | ------------------------ | -------------- |
| task-1  | S1    | Bind original plan provenance                 | outcome | Deep     | none                     | A              |
| task-2  | S1    | Report readiness without approving edits      | outcome | Deep     | task-1                   | B              |
| task-3  | S1    | Recover verifiable earlier approvals          | outcome | Deep     | task-2                   | C              |
| task-4  | S1    | Build the candidate flow runtime              | outcome | Standard | task-3                   | D              |
| task-5  | S1    | Close initial review findings once            | outcome | Deep     | none                     | A              |
| task-6  | S1    | Compare changed work with approved scope      | outcome | Deep     | task-3, task-5           | D              |
| task-7  | S1    | Apply readiness at entry and completion       | outcome | Deep     | task-4, task-6           | E              |
| task-8  | S2    | Classify unfinished recommendations           | outcome | Standard | task-7                   | F              |
| task-9  | S2    | Carry scoped diagnosis decisions forward      | outcome | Deep     | task-7, task-8           | G              |
| task-10 | S3    | Reconcile commits without bookkeeping prompts | outcome | Deep     | task-7                   | F              |
| task-11 | S3    | Attribute lane setup to housekeeping          | outcome | Deep     | task-7, task-10          | G              |
| task-12 | S3    | Separate Gate choices from attribution        | outcome | Deep     | task-7, task-10          | G              |
| task-13 | S4    | Make decisions readable across phases         | outcome | Deep     | task-9, task-11, task-12 | H              |
| task-14 | S4    | Walk the guides through the same decisions    | outcome | Standard | task-13                  | I              |

## Provenance

- **Challenged:** yes 2026-12-11
- **Result:** pass
- **Coverage:** 9 items, 0 uncovered, 0 partial, 0 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.0
- **Validated:** 2026-12-11 — rows 1-10 all run
- **Plan review:** READY — 0 critical, 0 important, 1 minor, 1 informational, rev 1, run 2
- **Review corrections:** Tasks 7–9 own historical evaluation status resets. Task 12 and the paired run use distinct
  documents. Paid campaigns require the repository preflight and human comparison. Both reviewers confirmed the outcome
  and support counts.
- **Proportionality:** pass — skeleton `task-1`→`task-14`, nothing ahead of it. 14 outcome / 0 support tasks. Signals
  fired: none.
- **Source:** The spec challenge row records a clear scan. Independent spec review run 2 had zero findings. Both source
  approvals were current before planning.

</details>

## Plan challenge

**Challenge record:**

1. Target `plan.md`, delivery boundaries, task graph, verification, proportionality and outcome proof.
2. 2026-12-11, no new question round needed. The plan pass checked the approved boundaries and repository evidence.
3. The approved spec fixes readiness, scope, attribution and the paired run. Repository checks identified one-line
   ledger assumptions in `hooks/go/internal/flow/ledger_test.go`, a 20-revision search in
   `hooks/go/internal/flow/pointer.go`, and additional stale advice in the routing and planning guides. Tasks 1, 3 and
   14 address those respectively.
4. None. Tool availability affects the execution runner, not the decision to include the checks.
5. A filename exemption would miss arbitrary changes. A text-only test would miss repeated questions on resume. Task 11
   uses real commits, and the final exercise uses a live isolated host.

## Approaches considered

**Architecture:** Extend the existing approval writer and status reader. The helper reports evidence, while the skills
compare meaning against approved scope. The ledger already accounts for housekeeping, so lane setup needs no filename
exemption.

**Tech Stack:** Go, Git, Agentics Markdown skills, Node conformance, the pinned evaluation engine and a disposable
Claude Code host.

**Existing tools checked:** `hooks/go/internal/flow/status.go` compares exact text but cannot prove the original source
of an edited plan. Reuse its states and add the three-way readiness result. Use the existing five-field ledger and
bounded pointer search. Git history alone cannot serve local storage. The line reader in
`hooks/go/internal/flow/artifact.go` has no provenance parser, so validate only the existing single-field header from
`skills/decompose/references/chain-provenance.md`. No new persistence service, runner or permission flag.

**Delivery test.** Four useful increments can be demonstrated separately. Resume a plan safely, continue a user
decision, account for a branch and follow the guides. Each slice has its own check. Shared skill files and the common
integration proof keep them in one plan and worktree. Only S1 is an initial lane candidate, so no parallel lane packets
are needed for this work.

**Baseline.** The starting implementation is `08772c39c1041538da01a19e1065f46b26238a10`. At planning, the merge base
matched local `origin/main` and the working tree was clean after the spec commit. Nine focused flow tests passed on the
unchanged implementation. Preserve an immutable export of the base skills and their references before edits. Recheck
base drift and the actual runner at execution. Never replace an existing eval checkout or installed plugin for this
purpose.

**Why these checks.** Follow
[Sequence work into verifiable units](../../../../skills/principles/references/sequence-verifiable-units.md) for each
before/after run. [Make operations idempotent](../../../../skills/principles/references/make-operations-idempotent.md)
requires the retries in tasks 6 and 11. A successful approval is never inferred from an interrupted write. The
[recorded reason](../../../../skills/principles/references/record-the-reason.md) for preserving separate consent is the
risk in the approved intent.

## Test procedure

Run repository commands at the checkout root. Use isolated copies for groups with concurrent writers, disjoint test
repos and separate output folders. Serialize if isolation or host capacity is unavailable. Written task numbers stay
stable across waves. Each task owns its tests and closes with the specified observable checks. Long builds and provider
runs are separate runner jobs. Wait for their result at the stated boundary.

- **Go tests.** Use real temporary Git repos and the helpers in `hooks/go/internal/flow/status_test.go`,
  `hooks/go/internal/flow/audit_test.go` and `hooks/go/internal/flow/audit_e2e_test.go`. Check that each named test
  actually ran. For a negative case remove its check in an isolated copy and require a failure, then restore and rerun.
  Capture red command, exit and relevant output. A failing-test commit is separate for a defect when hooks allow it.
- **Skill tests.** Before the first edit, retain each scenario under ignored `temp/` in this work folder, outside every
  bank. Test once without the relevant skill and against the original snapshot. At each task replay its scenario before
  and after in a fresh isolated host using the exact host command below. Keep the prompt, observed choice, rows and exit
  result. A clean conformance run alone cannot pass behavior. If an old behavior already works, preserve it and identify
  a failing neighbor. Use Forge's exact-diff confirmation before writing skills or their references, including
  revisions. Group previews where possible. Keep the current installed workflow governing this run.
- **Formatting.** Replace duplicate rules with references. Keep entry points below 24,000 bytes and references within
  30,000 bytes after formatting, respecting tighter existing limits. Inspect the actual pins in
  `.github/tools/src/conformance/domains/skills/record-keeping.ts` and preserve their safeguards. Run
  `npm run format:check` and the skills conformance command in the task after staging candidate files. Expect exit zero
  and no stale allowance, broken reference or repo-specific instruction.
- **Host command.** An authenticated tester on an isolated Linux profile runs `claude --plugin-dir "$stage" "$prompt"`
  from a clean scratch repository. Set `prompt` to the user request in the Step 1 case (for example, “Resume the
  approved plan in this folder and explain anything I need to decide.”), replay variants separately and keep the
  expected answer out of the prompt. Use only the tester-facing action from the case. Drive state transitions with real
  fixture commits and answers, verifying the intended state actually occurred. Use the actual affected skill by name for
  focused tests. Use `npm run plugin:setup` and `npm run plugin:status` only in the disposable runner profile per
  `CONTRIBUTING.md`. Set `stage` to the reported candidate stage, `candidate` to the absolute checkout and `flow` to the
  scratch repo's logical work folder. Verify the active skill text and `agx` resolution against the candidate. Prepend a
  private bin directory containing the verified candidate Linux runtime named `agx` to the test process PATH. For
  isolated skill changes before the rebuild, use the unchanged base runtime or the matching task-3 flow build from
  `go build -C hooks/go -o "$scratch/agx" ./cmd/hook` in a fresh absolute scratch directory. Confirm the expected status
  behavior before interpreting a transcript. No live product writes or personal profile changes. For the real-host proof
  require the installed stage to resolve its own matching runtime. Verify the active binary path and checksum, not just
  the shell PATH.
- **Evaluation records.** Before conformance, the first edit to a passing skill or owned reference resets only its
  `eval-status` to `not-run` in `evals/skills.yaml` per `evals/README.md`. Preserve its date, digest and grading
  history. Tasks 7, 8 and 9 own these writes in order. Keep the four existing `not-run` entries unchanged. Check
  `git diff HEAD -- evals/skills.yaml` for only the assigned status transitions and run
  `node "$AGX_EVALS_ROOT/evals/src/cli/main.ts" check --repo . --json` with the pinned engine. Require exit zero without
  stale passing digests. The record is separate from the frozen banks. Only a maintainer stamps a new result.
- **Paid campaign preflight.** Before any paid campaign call, run `npm run plugin:validate` from the repository root
  with the pinned engine and require exit zero. Then have a human compare development scenario counts, category coverage
  and difficulty across skills read-only, per `evals/README.md`. Record structural parity or hold the campaign on a gap.
  Neither word counts nor a single-bank check establish parity. Repeat for a changed candidate. Keep earlier focused
  replays isolated from paid campaigns.
- **Evaluation.** For each changed skill (challenge, decompose, diagnose, execute, gate, intent, routing, spec and tdd),
  set `skill` to that name. On the authenticated test host run
  `node "$AGX_EVALS_ROOT/evals/src/cli/main.ts" cycle --repo . --skill "$skill" --baseline "$snapshot" --claude claude-haiku-5-5 --codex gpt-6-luna --out "$out"`
  with the absolute, immutable pre-edit export and a fresh absolute output directory per run. Use the pinned engine in a
  separate prepared checkout. Require complete candidate and control cards for all four categories per provider. Compare
  each required behavior, repeat variable results, and report regressions and missing evidence separately. No automatic
  stamping. Keep descriptions stable. Never use holdout scenarios.
- **Build prerequisites.** Use a Linux builder with GNU Make, Git, Go 1.27.4, Node 26.12.1 and npm 12.2.3. Run
  `npm ci --ignore-scripts` first. Check the eval revision against `evals/engine-commit.txt`. The available Windows
  shell lacks Make and its external eval checkout differs from the pin. Missing credentials, host isolation or a
  matching toolchain hold the affected check. They do not count as a pass.

### Paired run

1. **Prepare.** In two fresh Git repos on a feature branch off the same committed main, seed a small retry function and
   a passing local test, with no monitoring counter or union rule. Keep the initial main SHA as `base`. Read the
   candidate guides first and write the predicted questions and holds for A–I. Use the outcome command in each repo
   after task-4's rebuild. The tester records the actual replies and checks the resulting files and Git history.
2. **Decide.** Direct monitoring without changing retry policy. End a solution discussion with an unresolved behavior
   and an optional implementation detail. Confirm the hold, resolve the behavior, and approve the scope. Use two
   independent tasks, one for the counter with its test and one for a separate usage example. Exercise one blocking plan
   review correction. Make the counter and usage example independent delivery slices with disjoint files, each eligible
   as a lane. Give one explicit readiness answer. Use the lane start path with consent for the single rule and confirm
   the plan commit is the start point.
3. **Resume.** Keep one session running and resume the other in a fresh session with access to the approved artifacts.
   Run both lane packets on their own local branches from that commit. In the counter lane, split unfinished work into
   two independent tasks before the reorder, preserving the requirement and proof. Reorder those tasks and keep a
   dependent verification wave. Between waves introduce a separate unexplained documentation commit. Confirm only that
   commit when asked. At Gate use recorded open wording entries in two distinct documents. Keep the original intent and
   approve the reconciled specification. Verify one guarded approval and one retained open entry. Keep both branches
   local. Compare `agx flow status --folder "$flow"`, `agx flow audit --folder "$flow" --base "$base"`, commit diffs and
   approvals. Require the same decisions, intact coverage, one task commit per task and no repeated question. Inspect
   findings even on exit zero.
4. **Counterexamples.** Repeat from isolated copies with the required test removed and separately with setup mixed with
   code. Require a scope hold and an audit finding respectively. Include the old-plan, missing-ledger, changed-source,
   challenge, consent and finding variants from the task checks. Read the technical details on request and compare the
   version shown with the one the guard used.

## Dependency Graph

- **task-1** requires none.
- **task-2** requires task-1.
- **task-3** requires task-2.
- **task-4** requires task-3.
- **task-5** requires none.
- **task-6** requires task-3, task-5.
- **task-7** requires task-4, task-6.
- **task-8** requires task-7.
- **task-9** requires task-7, task-8.
- **task-10** requires task-7.
- **task-11** requires task-7, task-10.
- **task-12** requires task-7, task-10.
- **task-13** requires task-9, task-11, task-12.
- **task-14** requires task-13.

A failed task blocks every descendant. In particular the native rebuild and scope comparison must both clear before
entry and completion can be integrated. Review groups follow slices except for the first three tasks, which share the
runtime review. Cross-group edges are runtime → S1, S1 → S2 and S3, then S2 and S3 → S4. Finish prerequisite slice
review before dependent work. No group depends on itself.

## Parallel Groups

| Group | Tasks                    | Independence or prerequisite                                                     |
| ----- | ------------------------ | -------------------------------------------------------------------------------- |
| A     | task-1, task-5           | The Go ledger and initial planning rules use separate files and fixtures.        |
| B     | task-2                   | Needs the new ledger evidence.                                                   |
| C     | task-3                   | Needs readiness states for earlier plans.                                        |
| D     | task-4, task-6           | Isolated runtime build and skill comparison against task-3 use distinct copies.  |
| E     | task-7                   | Integrates runtime and skill evidence.                                           |
| F     | task-8, task-10          | Discussion and commit intake change separate files and use separate histories.   |
| G     | task-9, task-11, task-12 | Diagnosis, lane setup and Gate use independent scratch repos and disjoint files. |
| H     | task-13                  | Unifies prompts after decision rules settle.                                     |
| I     | task-14                  | Verifies the published guidance against all prior behavior.                      |

## Risk Notes

| Risk                                                              | Impact | Mitigation and recovery                                                                                        |
| ----------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------- |
| A copied approval appears local or the ledger write stops halfway | H      | Require the original link and independent consent. Restore the exact approval route if proof is absent.        |
| Changes arrive during comparison or reconciliation                | H      | Discard the stale decision, preserve other edits and repeat from current evidence.                             |
| A retry after setup duplicates a commit or misattributes code     | H      | Stop before dispatch, inspect the parent diff and repair only a provable missing record.                       |
| Different copies of a skill or runtime run in tests               | H      | Record the stage, engine and build identity. Discard mismatched runs and repeat in a fresh isolated profile.   |
| Shared instructions exceed host limits                            | M      | Move shared detail to a bounded reference, shorten entry points and repeat conformance and the affected cases. |

## Divergences

- **2026-12-11, execute wave 1, task-6 files** — Include `skills/execute/references/wave-pauses.md`, `skills/execute/references/wave-execution.md`, `skills/execute/references/parallel-lanes.md` and `skills/execute/references/flow-evidence.md` for approval instructions. Replay a pause split, a resumed lane, a verified older blob and a local plan with only an attested link. Require a missing-diff disclosure, no duplicate, and a hold on missing correction or changed source evidence. Reason: Existing instructions require unconditional reapproval in those paths.
- **2026-12-11, execute wave 1, task-7 files** — Align the readiness clause in `skills/gate/references/branch/propose-and-execute.md` before task 12 handles findings. Recheck both historical and local resume through the proposal, including dropped checks, missing completion evidence and changed intent. Reason: A later Gate step could ask again after a successful comparison.
- **2026-12-11, execute wave 1, task-9 files** — Align the covered-flow example in `skills/routing/references/user-authorized-divergence.md` with fix intake. Test both permission sources, same-branch cross-change and cross-step rejection, issue comments, changed effects and exact waiver counts. Reason: The example always records a new unassigned waiver.
- **2026-12-11, execute wave 1, task-11 acceptance** — Require `node .github/tools/src/conformance/cli.ts skills --repo .` and `npm run format:check` after staging alongside the Go and host cases. Reason: The shared skill checks apply to lane setup instructions.
- **2026-12-11, execute wave 1, task-12 acceptance** — Recheck full displayed file bytes before either reconciliation write as well as guarding approval. Change only a divergence after display, choose Keep and require no lost edit or completed decision. Reason: The approval hash excludes this section.
- **2026-12-11, execute wave 1, task-13 files** — Include `skills/spec/references/draft.md` and `skills/decompose/references/step-procedures.md` for stale and revised offers. Check retrievable evidence, plain questions and the original hash guard. Reason: Mandatory prompts here also disclose internal identifiers.
- **2026-12-11, execute wave 1, run evaluation** — For Review separately and for Gate, Challenge, Intent, Diagnose and TDD on their first edits, omit the grading method on reset. Retain prior date and digest, with grading history in Git. Reason: The pinned engine rejects the field for not-run entries. The user approved all six resets on this basis.

- **2026-12-11, execute wave 1, run verification** — Use fresh isolated agent replays and pinned conformance for local execution. Keep authenticated Linux host runs and paired provider evaluations as release requirements. Reason: The user authorized this distinction because the Linux builder has no authenticated provider.

- **2026-12-11, execute wave 3, task-3 files** — Include `hooks/go/internal/flow/status.go` for passing the matched revision to the stale diagnostic. Reason: The readiness check and diagnostic should share one bounded search for an approved copy.

- **2026-12-11, execute runtime review, task-2 files** — Include `hooks/go/internal/flow/ledger.go` and `hooks/go/internal/flow/trail.go` to match source evidence to repeated approvals of the same plan. Reason: An interrupted or later unlinked approval could reuse an earlier link, including two approvals in one second.

- **2026-12-11, execute wave 7, task-11 files** — Align `skills/execute/references/flow-state.md` on housekeeping and file order for equal timestamps in the approved lane patch. Reason: The shared reader contract also governs interrupted lane starts.
- **2026-12-11, execute wave 7, task-13 files** — Align `skills/decompose/references/session-plan.md` with decision-first wording while preserving native metadata. Reason: The session-only path also mandated internal identifiers in the question.
- **2026-12-11, execute wave 7, task-14 files** — Update only the flow merge paragraph of `CONTRIBUTING.md` alongside the guides. Reason: The consumer explanation and contributor guidance must agree on the timestamp tie-break.

- **2026-12-11, execute wave 7, task-8 files** — Use `skills/execute/references/mode-procedures.md` for the direct combined approval checks shared with task 9. Reason: Direct intake can skip the spec owner's challenge checks.
- **2026-12-11, execute wave 7, task-9 files** — Use the same `skills/execute/references/mode-procedures.md` preflight for direct plan, brief and inline consent checks. Reason: A diagnosis handoff may resume through another entry path.
- **2026-12-11, execute wave 7, run verification** — Run the remaining conformance and full validation commands in isolated exports without `evals/holdout/`. Reason: The repository-wide skills checker enumerates holdout banks. No scenario content is needed for the development checks.

## Documentation impact

| Doc                                      | Affected by | Change needed                                   |
| ---------------------------------------- | ----------- | ----------------------------------------------- |
| `docs/guide/02-routing.md`               | task-14     | Route changed plans                             |
| `docs/guide/03-plan.md`                  | task-14     | Review once and distinguish scope changes       |
| `docs/guide/04-build.md`                 | task-14     | Commit cadence, adjustments and pauses          |
| `docs/guide/06-ship.md`                  | task-14     | Reconciliation and finding choices              |
| `docs/guide/09-recipes-and-pitfalls.md`  | task-14     | Examples for resumed work                       |
| `docs/AISDLC.md`                         | task-14     | Clear obsolete record drift and approval advice |
| `docs/adr/0014-approval-and-pushback.md` | task-14     | Clarify scope of plan readiness                 |
| `docs/adr/0017-flow-state-v2.md`         | task-14     | Clarify provenance and review budget            |

## S1

**Title:** Keep readiness after a verified edit

**Outcome:** A reviewer can distinguish changed text from a change to approved scope across initial review, resume and
Gate.

**Scope:** #12, cases A–C. Own the helper, plan review and scope comparison.

**Dependencies:** none

### Task 1: Bind original plan provenance

**ID:** task-1

**Dependencies:** none

**Parallel group:** A

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — Approval and clone ledger writes

**Review group:** runtime

**Covers:** spec.md Success Criteria C

**Files:**

- Create: `hooks/go/internal/flow/readiness.go`
- Create: `hooks/go/internal/flow/readiness_test.go`
- Modify: `hooks/go/internal/flow/log.go`
- Modify: `hooks/go/internal/flow/ledger.go`
- Modify: `hooks/go/internal/flow/hash.go`
- Test: `hooks/go/internal/flow/ledger_test.go`
- Test: `hooks/go/internal/flow/log_test.go`
- Modify: `hooks/go/internal/flow/status.go`

**Acceptance Criteria:**

- [ ] Only the linked case adds the second ledger entry and the existing state row is unchanged. Typed, foreign and
      rejected writes cannot attest provenance.
- [ ] `go test -C hooks/go ./internal/flow -count=1 -run 'TestPlanSourceEvidence|TestLedger|TestLogAutoEvidenceForApproval'`
      exits zero and every named test passes.

**Steps:**

<details>
<summary>Steps 1-4: Bind original plan provenance</summary>

**Step 1: Define the failing case**

Use new TestPlanSourceEvidence in a Git fixture. Approve a linked plan with current sources, then repeat with a typed
hash, stale source, source-free header, malformed chain, failed guard and missing ledger. Check the original one-record
expectation in ledger_test.go.

**Step 2: Observe the baseline**

Run
`go test -C hooks/go ./internal/flow -count=1 -run 'TestPlanSourceEvidence|TestLedger|TestLogAutoEvidenceForApproval'`.
A valid linked approval lacks the extra local record. The old guard still rejects a changed offer.

**Step 3: Implement the change**

Read the same regular-file bytes for hashing and checking the single-field header. Resolve only legal sibling links,
including legacy forms. Reuse the current approval and revocation rules from status.go. After a successful guarded plan
approval and its local attestation, append the five-field plan-source record. On partial failure preserve truthful
approval state and expose no unearned link. Extend the ledger writer agreement test to check both records only for
eligible approvals. Factor only the shared evidence read from status.go, preserving its output.

**Step 4: Verify the result**

Run
`go test -C hooks/go ./internal/flow -count=1 -run 'TestPlanSourceEvidence|TestLedger|TestLogAutoEvidenceForApproval'`.
Expect exit zero and all acceptance checks above.

</details>

### Task 2: Report readiness without approving edits

**ID:** task-2

**Dependencies:** task-1

**Parallel group:** B

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — Read-only approval and revocation checks

**Review group:** runtime

**Covers:** spec.md Success Criteria B, spec.md Success Criteria C

**Files:**

- Modify: `hooks/go/internal/flow/readiness.go`
- Test: `hooks/go/internal/flow/readiness_test.go`
- Modify: `hooks/go/internal/flow/status.go`
- Test: `hooks/go/internal/flow/status_test.go`
- Test: `hooks/go/internal/flow/contract_table_test.go`
- Test: `hooks/go/internal/flow/contract_forms_test.go`

**Acceptance Criteria:**

- [ ] Current, compare and blocked are distinguishable. Exact approval lines, other diagnostics, prior exit codes and
      both stores survive repeated reads unchanged.
- [ ] `go test -C hooks/go ./internal/flow -count=1 -run 'TestPlanReadinessStatus|TestStatus|TestStaleLine|TestContract'`
      exits zero and every named test passes.

**Steps:**

<details>
<summary>Steps 1-4: Report readiness without approving edits</summary>

**Step 1: Define the failing case**

Add TestPlanReadinessStatus with real guarded approvals. Cover a changed plan in local storage, unchanged plan with
changed or newly reapproved sources, equal timestamps in both orders, revoke and replay, unreadable files, forged or
foreign records, an unchanged standalone plan, a brief and a fix.

**Step 2: Observe the baseline**

Run `go test -C hooks/go ./internal/flow -count=1 -run 'TestPlanReadinessStatus|TestStatus|TestStaleLine|TestContract'`.
Status lacks the new readiness line and always requests reapproval on plan drift.

**Step 3: Implement the change**

Share the approval calculation across status and the provenance writer. Apply the specification table in order, checking
attestation of the original hash independently of current text. Emit one readiness line after diagnostics only for a
plan or plan history. Use the appropriate stale-plan advice. Update exact CLI assertions without relaxing any other
output checks.

**Step 4: Verify the result**

Run `go test -C hooks/go ./internal/flow -count=1 -run 'TestPlanReadinessStatus|TestStatus|TestStaleLine|TestContract'`.
Expect exit zero and all acceptance checks above.

</details>

### Task 3: Recover verifiable earlier approvals

**ID:** task-3

**Dependencies:** task-2

**Parallel group:** C

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — Git history and cross-platform hashing

**Review group:** runtime

**Covers:** spec.md Success Criteria B, spec.md Success Criteria C

**Files:**

- Modify: `hooks/go/internal/flow/pointer.go`
- Modify: `hooks/go/internal/flow/readiness.go`
- Test: `hooks/go/internal/flow/readiness_test.go`
- Test: `hooks/go/internal/flow/status_test.go`

**Acceptance Criteria:**

- [ ] An older verifiable chain reaches compare. Missing origin, revoked approval, forged source linkage and
      out-of-window history without other proof stay blocked.
- [ ] `go test -C hooks/go ./internal/flow -count=1 -run 'TestPriorPlanOrigin|TestStalePointer|TestPlanReadinessStatus'`
      exits zero and every named test passes.

**Steps:**

<details>
<summary>Steps 1-4: Recover verifiable earlier approvals</summary>

**Step 1: Define the failing case**

Add TestPriorPlanOrigin with previous text and blob rows, committed linked sources, added headers on standalone plans,
deleted revisions, absent local copies, incomplete ledger writes and a source replaced after approval. Include a
matching copy outside the 20-commit window.

**Step 2: Observe the baseline**

Run `go test -C hooks/go ./internal/flow -count=1 -run 'TestPriorPlanOrigin|TestStalePointer|TestPlanReadinessStatus'`.
An old linked plan with provable history remains blocked without the new ledger entry.

**Step 3: Implement the change**

Reuse the bounded approvedPointer search to return verified bytes and retain the display pointer. Match both original
links under their own approval rules and trail order, including the governing specification at readiness. Never read
later headers as original evidence or backfill the ledger. Keep local comparisons available with an attested link and no
historical copy.

**Step 4: Verify the result**

Run `go test -C hooks/go ./internal/flow -count=1 -run 'TestPriorPlanOrigin|TestStalePointer|TestPlanReadinessStatus'`.
Expect exit zero and all acceptance checks above.

</details>

### Task 4: Build the candidate flow runtime

**ID:** task-4

**Dependencies:** task-3

**Parallel group:** D

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — Six native targets and the launcher

**Covers:** spec.md Success Criteria B, spec.md Success Criteria C

**Files:**

- Modify: `hooks/SHA256SUMS`

**Acceptance Criteria:**

- [ ] The six runtime builds match the manifest and existing local copies match the builds. From the disposable linked
      repository run "$candidate/hooks/bin/agx-linux-amd64" flow status --folder "$flow". Expect readiness: plan.md
      compare after an in-scope edit.
- [ ] `make -C hooks/go verify` exits zero after rebuilding all targets.

**Steps:**

<details>
<summary>Steps 1-4: Build the candidate flow runtime</summary>

**Step 1: Define the failing case**

On the isolated Linux builder run make -C hooks/go verify before rebuilding. Keep its manifest differences and source
digest.

**Step 2: Observe the baseline**

Run `make -C hooks/go verify`. The previous checksums disagree with the new non-test Go sources. A missing toolchain is
a prerequisite failure.

**Step 3: Implement the change**

Run make -B -C hooks/go build-all with Go 1.27.4. Compare all six entries and the native launcher per hooks/go/Makefile.
Stage only the generated manifest. Preserve candidate outputs for the real-host check.

**Step 4: Verify the result**

Run `make -C hooks/go verify`. Expect exit zero and all acceptance checks above.

</details>

### Task 5: Close initial review findings once

**ID:** task-5

**Dependencies:** none

**Parallel group:** A

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — Review evidence binds the offered version

**Covers:** spec.md Success Criteria A

**Files:**

- Modify: `skills/decompose/SKILL.md`
- Modify: `skills/decompose/references/step-procedures.md`
- Modify: `skills/decompose/references/save-and-stage.md`
- Modify: `skills/decompose/references/coverage-check.md`
- Modify: `skills/decompose/references/plan-template.md`
- Modify: `skills/decompose/references/chain-provenance.md`
- Modify: `skills/decompose/references/approval.md`
- Modify: `skills/decompose/references/worked-examples.md`

**Acceptance Criteria:**

- [ ] One initial review and one affirmative start a corrected plan. Missing or superseded evidence, silence and edits
      after display cannot clear it.
- [ ] `node .github/tools/src/conformance/cli.ts skills --repo .` exits zero with passing skills conformance.

**Steps:**

<details>
<summary>Steps 1-4: Close initial review findings once</summary>

**Step 1: Define the failing case**

Replay a plan review requesting a corrected dependency. Correct it, pause and re-enter Decompose. Repeat with a
mismatched correction hash, a later failed check, an outstanding finding and a different proposal.

**Step 2: Observe the baseline**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. Current review rules
repeat the whole review or leave a corrected plan blocked.

**Step 3: Implement the change**

Keep the original verdict and record each resolution in provenance. Bind note coverage to the revision, round and
corrected text after checking every blocker and final coverage. Match the original approved version on resume and
recheck after Gate reconciliation. Keep genuinely new proposals separate. Present one guarded readiness offer with
cadence and risks, including partial answers in the routine combined case.

**Step 4: Verify the result**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. Run
`node .github/tools/src/conformance/cli.ts skills --repo .`. Expect exit zero and all acceptance checks above.

</details>

### Task 6: Compare changed work with approved scope

**ID:** task-6

**Dependencies:** task-3, task-5

**Parallel group:** D

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — Scope and task evidence across resumes

**Covers:** spec.md Success Criteria A, spec.md Success Criteria B, spec.md Success Criteria C

**Files:**

- Create: `skills/execute/references/plan-readiness.md`
- Modify: `skills/execute/SKILL.md`
- Modify: `skills/execute/references/mode-procedures.md`
- Modify: `skills/execute/references/flow-approval-and-audit.md`
- Modify: `skills/execute/references/flow-commands.md`
- Modify: `skills/execute/references/flow-state.md`
- Modify: `skills/execute/references/plan-divergence-and-trail.md`
- Modify: `skills/execute/references/stage-1-dispatch-rule.md`
- Modify: `skills/execute/references/standing-orders.md`

**Acceptance Criteria:**

- [ ] A verified reorder continues twice without duplicate records. Changed obligations require fresh checks. Unknowns
      hold only affected work and a comparison alone cannot release a task.
- [ ] `node .github/tools/src/conformance/cli.ts skills --repo .` exits zero with passing skills conformance.

**Steps:**

<details>
<summary>Steps 1-4: Compare changed work with approved scope</summary>

**Step 1: Define the failing case**

Offer a reordered linked plan at intake, boundary and two resumes. Remove a required check, reuse a completed ID, change
an order during comparison and try an older helper without readiness.

**Step 2: Observe the baseline**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. Execute asks again
for an in-scope reorder or follows plan approval alone when its required source changed.

**Step 3: Implement the change**

Make the new reference the shared decision table. Match correction evidence first. Check both coverage directions, prior
task proof, slice and order scope and the current approved sources. Compare the whole outline when a verified link lacks
a copy. Record already-applied changes once as reconciled divergences. Re-read before acting, recompute packets and
dependencies, and preserve Stage 1 checks for changed work. Keep the old fallback and direct brief path. Update the
documented status order and local ledger kind, retaining both hash rules. Cross-link comparison from the standing order
and task trust checks. Re-read source and order evidence before release. Re-test with a new order between read and
dispatch.

**Step 4: Verify the result**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. Run
`node .github/tools/src/conformance/cli.ts skills --repo .`. Expect exit zero and all acceptance checks above.

</details>

### Task 7: Apply readiness at entry and completion

**ID:** task-7

**Dependencies:** task-4, task-6

**Parallel group:** E

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — Cross-phase dispatch and Gate approval

**Covers:** spec.md Success Criteria A, spec.md Success Criteria B, spec.md Success Criteria C

**Files:**

- Modify: `skills/routing/SKILL.md`
- Modify: `skills/routing/references/chain-phases.md`
- Modify: `skills/routing/references/forwarding.md`
- Modify: `skills/routing/references/routing-reference.md`
- Modify: `skills/routing/references/contracts/approval.md`
- Modify: `skills/decompose/SKILL.md`
- Modify: `skills/decompose/references/step-procedures.md`
- Modify: `skills/gate/SKILL.md`
- Modify: `skills/gate/references/branch/review-and-audit.md`
- Modify: `skills/gate/references/branch/tidy.md`
- Modify: `evals/skills.yaml`

**Acceptance Criteria:**

- [ ] Reset Gate to `not-run` with the first asset edit. The evaluation record check passes with historical evidence
      unchanged.
- [ ] All entry points agree for current, compare and blocked, including failed review recovery. Gate demands proof of
      completion even after readiness survives.
- [ ] `node .github/tools/src/conformance/cli.ts skills --repo .` exits zero with passing skills conformance.

**Steps:**

<details>
<summary>Steps 1-4: Apply readiness at entry and completion</summary>

**Step 1: Define the failing case**

Start from a corrected review with a changed delivery outline. Test routing, explicit re-entry and Gate with the same
evidence, then change intent, invalidate coverage and revoke the spec.

**Step 2: Observe the baseline**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. A stale-plan
shortcut demands readiness again or an unchanged plan masks changed scope.

**Step 3: Implement the change**

Send every entry through the shared comparison and correction rules. Return invalid sources to their owners before
dispatch. Recheck specification coverage after intent changes, preserve independent approvals, and prevent cleanup from
rewriting a compared plan. Preserve missing-review and unavailable-audit holds.

**Step 4: Verify the result**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. Run
`node .github/tools/src/conformance/cli.ts skills --repo .`. Expect exit zero and all acceptance checks above.

</details>

## S2

**Title:** Carry decisions through handoffs

**Outcome:** A user can end a discussion and move from diagnosis to the covered work without losing an open question or
repeating a decision.

**Scope:** #19 and #21, cases D–E. Use the entry checks from S1.

**Dependencies:** S1

### Task 8: Classify unfinished recommendations

**ID:** task-8

**Dependencies:** task-7

**Parallel group:** F

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — Partial decisions control spec approval

**Covers:** spec.md Success Criteria D

**Files:**

- Modify: `skills/challenge/SKILL.md`
- Modify: `skills/spec/SKILL.md`
- Modify: `skills/spec/references/draft.md`
- Modify: `skills/spec/references/draft-writing.md`
- Modify: `skills/intent/references/capture-procedures.md`
- Modify: `evals/skills.yaml`
- Modify: `skills/decompose/references/chain-provenance.md`
- Modify: `skills/decompose/references/step-procedures.md`

**Acceptance Criteria:**

- [ ] Reset Challenge and Intent to `not-run` with the first asset edit. The evaluation record check passes with
      historical evidence unchanged.
- [ ] Spec and Challenge agree on every item. Neither ending a round nor declining creates consent. Resolving the last
      blocker leaves optional details visible for planning.
- [ ] `node .github/tools/src/conformance/cli.ts skills --repo .` exits zero with passing skills conformance.

**Steps:**

<details>
<summary>Steps 1-4: Classify unfinished recommendations</summary>

**Step 1: Define the failing case**

Answer one question and end the round with a behavior choice and an optional implementation detail. Repeat with only the
optional item, an immediate decline, silence and an uncertain classification.

**Step 2: Observe the baseline**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. Challenge places a
recommendation among resolutions or Spec lacks a consistent approval decision.

**Step 3: Implement the change**

Separate sourced answers from remaining questions in the summary and five-field record. Record owner, effect and
recommendation. Use pending for unresolved material or uncertain choices, ok for required discussion complete and
declined for explicit initial refusal. Hold both approval paths on material gaps, retain history and resume only open
items. Preserve the other callers’ blocking rules.

**Step 4: Verify the result**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. Run
`node .github/tools/src/conformance/cli.ts skills --repo .`. Expect exit zero and all acceptance checks above.

</details>

### Task 9: Carry scoped diagnosis decisions forward

**ID:** task-9

**Dependencies:** task-7, task-8

**Parallel group:** G

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — Runtime consent and waiver scope

**Covers:** spec.md Success Criteria D, spec.md Success Criteria E

**Files:**

- Modify: `skills/diagnose/SKILL.md`
- Modify: `skills/execute/references/fix-entry.md`
- Modify: `skills/routing/SKILL.md`
- Modify: `skills/routing/references/chain-phases.md`
- Modify: `skills/spec/SKILL.md`
- Modify: `skills/decompose/SKILL.md`
- Modify: `skills/challenge/SKILL.md`
- Modify: `skills/tdd/SKILL.md`
- Modify: `evals/skills.yaml`
- Modify: `skills/intent/SKILL.md`

**Acceptance Criteria:**

- [ ] Reset Diagnose and TDD to `not-run` with the first asset edit. The evaluation record check passes with historical
      evidence unchanged.
- [ ] Each phase honors the same evidence once. A different runtime effect needs consent and no waiver waives tests or
      claims a root cause.
- [ ] `node .github/tools/src/conformance/cli.ts skills --repo .` exits zero with passing skills conformance.

**Steps:**

<details>
<summary>Steps 1-4: Carry scoped diagnosis decisions forward</summary>

**Step 1: Define the failing case**

Switch from diagnosis to monitoring in a covered flow. Resume with a declined diagnosis from a small fix, then with no
root cause and an explicit runtime yes. Try an unrelated waiver, withdrawn consent and an unsigned summary.

**Step 2: Observe the baseline**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. A later phase
repeats settled diagnosis or treats a summary as sufficient evidence.

**Step 3: Implement the change**

Centralize the report, reason, branch, change and step match in fix-entry. Check both active trails for a prior waiver.
Route covered work to its owning phase, preserve a verifiable instruction or explicitly approved runtime effect and
reopen only missing or contradicted decisions. Keep TDD on requested behavior. Distinguish no proven cause from an
actual diagnosis waiver. Include both same-session and later-session proof. Record the action and source without private
transcripts. Reopen on withdrawal or new contradictory evidence.

**Step 4: Verify the result**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. Run
`node .github/tools/src/conformance/cli.ts skills --repo .`. Expect exit zero and all acceptance checks above.

</details>

## S3

**Title:** Explain branch changes at every boundary

**Outcome:** A user sees one ownership decision for unexplained work and no bookkeeping questions for a verified lane
start.

**Scope:** #22, #23 and the Gate decisions in #24, cases F–H. Use the existing evidence and S1 preflight.

**Dependencies:** S1

### Task 10: Reconcile commits without bookkeeping prompts

**ID:** task-10

**Dependencies:** task-7

**Parallel group:** F

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — Attribution and dependent work

**Covers:** spec.md Success Criteria F

**Files:**

- Modify: `skills/execute/SKILL.md`
- Modify: `skills/execute/references/mode-procedures.md`
- Modify: `skills/execute/references/wave-execution.md`
- Modify: `skills/execute/references/flow-evidence.md`
- Modify: `skills/execute/references/controller-example.md`
- Modify: `skills/execute/references/when-to-pause.md`

**Acceptance Criteria:**

- [ ] No routine questions or invented verification. Confirmed work gets one attested user record. Unknown work stays
      paused even after a generic request to continue.
- [ ] `node .github/tools/src/conformance/cli.ts skills --repo .` exits zero with passing skills conformance.

**Steps:**

<details>
<summary>Steps 1-4: Reconcile commits without bookkeeping prompts</summary>

**Step 1: Define the failing case**

At intake, between waves and on resume present a known task commit missing a record, a misleading author name and a
user-directed commit. Include a stacked base, more than 20 entries, pending checks and a dirty unrelated file.

**Step 2: Observe the baseline**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. A generic question
asks how to record work or an unexplained commit remains eligible for dispatch.

**Step 3: Implement the change**

Use the full applicable range, preserve dirty-work and mismatch handling and the existing single-task cadence. Recover
only proven routine facts. Explain the affected paths and effect, offer ownership, investigation or pause, and record
the answer against the actual commit. Recheck after repair. Hold dependents when evidence or range resolution is
incomplete.

**Step 4: Verify the result**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. Run
`node .github/tools/src/conformance/cli.ts skills --repo .`. Expect exit zero and all acceptance checks above.

</details>

### Task 11: Attribute lane setup to housekeeping

**ID:** task-11

**Dependencies:** task-7, task-10

**Parallel group:** G

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — Controller exception and Git path evidence

**Covers:** spec.md Success Criteria F, spec.md Success Criteria G

**Reproduction:** The original workflow omits the setup record and the audit flags the unrecorded change. Existing
positive helper checks can already pass with an explicit row.

**Files:**

- Modify: `skills/execute/references/parallel-lanes.md`
- Modify: `skills/execute/SKILL.md`
- Modify: `skills/execute/references/flow-approval-and-audit.md`
- Test: `hooks/go/internal/flow/audit_e2e_test.go`

**Acceptance Criteria:**

- [ ] Real status and audit clear only the evidenced pair. Repeating each interrupted start twice duplicates neither
      rule nor record. Unrelated changes retain their findings.
- [ ] `go test -C hooks/go ./internal/flow -count=1 -run 'TestLaneStartAudit|TestAuditEndToEnd|TestAuditCoversAPathOnlyAnAttestedCommitRowChanges'`
      exits zero and every named test passes.

**Steps:**

<details>
<summary>Steps 1-4: Attribute lane setup to housekeeping</summary>

**Step 1: Define the failing case**

Extend TestAuditEndToEnd with a separate TestLaneStartAudit fixture. Commit the exact union rule, attest it, commit the
work folder and bind the lane. Replay the old no-row instructions in the host. Try a copied row, extra line, mode
change, later edit and mixed code commit.

**Step 2: Observe the baseline**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. The original
workflow omits the setup record and the audit flags the unrecorded change. Existing positive helper checks can already
pass with an explicit row.

**Step 3: Implement the change**

Restrict the controller exception to clean, consented, single-line setup checked against its parent, including creation
and an unterminated prior line. Use commit housekeeping with the setup SHA, then the plan commit or applicable HEAD for
packets. Cover existing rules, refusal, local storage and recovery after each write. Keep the audit exemption list
unchanged. Test creation and append, missing final newline, dirty attributes, a mode-only change, a later unaccounted
line and interruptions after the setup commit, record and artifact commit.

**Step 4: Verify the result**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. Run
`go test -C hooks/go ./internal/flow -count=1 -run 'TestLaneStartAudit|TestAuditEndToEnd|TestAuditCoversAPathOnlyAnAttestedCommitRowChanges'`.
Expect exit zero and all acceptance checks above.

</details>

### Task 12: Separate Gate choices from attribution

**ID:** task-12

**Dependencies:** task-7, task-10

**Parallel group:** G

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — Guarded reconciliation and audit evidence

**Covers:** spec.md Success Criteria F, spec.md Success Criteria H

**Files:**

- Modify: `skills/gate/SKILL.md`
- Modify: `skills/gate/references/branch/branch-workflow.md`
- Modify: `skills/gate/references/branch/review-and-audit.md`
- Modify: `skills/gate/references/branch/propose-and-execute.md`
- Modify: `skills/gate/references/emission.md`

**Acceptance Criteria:**

- [ ] Exactly one unchanged proposal earns a fresh guarded approval. The other document retains its original text and
      open entry. Only confirmed work gets commit user. Deferred or unavailable evidence cannot clear execution.
- [ ] `node .github/tools/src/conformance/cli.ts skills --repo .` exits zero with passing skills conformance.

**Steps:**

<details>
<summary>Steps 1-4: Separate Gate choices from attribution</summary>

**Step 1: Define the failing case**

Seed recorded, eligible wording edits in distinct documents (intent and specification) and a separate ambiguous entry.
Approve one, keep the other. In a separate run edit the proposal after display and require the guard to refuse it.
Exercise Fix, Accept and Defer for documentation, an unexplained commit and a mismatch.

**Step 2: Observe the baseline**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. A generic acceptance
can create an unjustified user record or obsolete wording suggests automatic approval.

**Step 3: Implement the change**

Separate already-reconciled adjustments from proposals. Show eligible diffs and guard each answer. Preserve intervening
work and unattended holds. Route scope changes to owners. Explain linkless deferral, use finding waivers where
applicable and require explicit ownership for an unaccounted commit. Rerun the audit after corrections. Test no-link
deferral, unattended runs, copied evidence and unrecorded divergences.

**Step 4: Verify the result**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. Run
`node .github/tools/src/conformance/cli.ts skills --repo .`. Expect exit zero and all acceptance checks above.

</details>

## S4

**Title:** Explain and demonstrate the workflow

**Outcome:** A reader can predict the result of the paired run and retrieve its evidence on request.

**Scope:** #24 and #33, cases H–I across all earlier outcomes.

**Dependencies:** S2, S3

### Task 13: Make decisions readable across phases

**ID:** task-13

**Dependencies:** task-9, task-11, task-12

**Parallel group:** H

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — Display and guarded authorization must agree

**Covers:** spec.md Success Criteria I

**Files:**

- Modify: `skills/routing/references/contracts/output-discipline.md`
- Modify: `skills/routing/references/contracts/question-format.md`
- Modify: `skills/intent/SKILL.md`
- Modify: `skills/intent/references/brief.md`
- Modify: `skills/intent/references/capture-procedures.md`
- Modify: `skills/spec/SKILL.md`
- Modify: `skills/spec/references/draft-writing.md`
- Modify: `skills/spec/references/align.md`
- Modify: `skills/decompose/SKILL.md`
- Modify: `skills/decompose/references/approval.md`
- Modify: `skills/decompose/references/skim-rules.md`
- Modify: `skills/execute/references/flow-approval-and-audit.md`
- Modify: `skills/gate/references/branch/branch-workflow.md`

**Acceptance Criteria:**

- [ ] Users can decide from plain language and see evidence on request. Edited offers still fail the guard. CLI
      diagnostics remain intact.
- [ ] `node .github/tools/src/conformance/cli.ts skills --repo .` exits zero with passing skills conformance.

**Steps:**

<details>
<summary>Steps 1-4: Make decisions readable across phases</summary>

**Step 1: Define the failing case**

Capture approval, resume and blocked-work messages including a stale brief, a plan start and a held audit. Ask for
details separately and change the displayed artifact before replying.

**Step 2: Observe the baseline**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. Current prompts
require users to interpret hashes and internal record syntax.

**Step 3: Implement the change**

Define the shared decision-first pattern and replace conflicting mandatory display rules in callers. State the change,
affected work, available actions and consequence. Keep version evidence retrievable, retain required diffs, guard each
write and preserve combined or separate answers. Check that technical output is available on request. Test the three
prompt types together, without changing any skill description or approval-guard inputs.

**Step 4: Verify the result**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. Run
`node .github/tools/src/conformance/cli.ts skills --repo .`. Expect exit zero and all acceptance checks above.

</details>

### Task 14: Walk the guides through the same decisions

**ID:** task-14

**Dependencies:** task-13

**Parallel group:** I

**Tier:** Standard

**Role:** outcome

**Packet review:** no

**Covers:** spec.md Success Criteria I, spec.md Success Criteria H

**Reproduction:** The routing and planning guides say every changed plan needs a new approval. Build and Ship promise
automatic reconciliation.

**Files:**

- Modify: `docs/guide/02-routing.md`
- Modify: `docs/guide/03-plan.md`
- Modify: `docs/guide/04-build.md`
- Modify: `docs/guide/06-ship.md`
- Modify: `docs/guide/09-recipes-and-pitfalls.md`
- Modify: `docs/AISDLC.md`
- Modify: `docs/adr/0014-approval-and-pushback.md`
- Modify: `docs/adr/0017-flow-state-v2.md`

**Acceptance Criteria:**

- [ ] The walkthrough predicts the observed decisions including linked deferral, approval guards and audit holds. The
      docs command prints PASS docs.
- [ ] `node .github/tools/src/conformance/cli.ts docs --repo .` exits zero with PASS docs.

**Steps:**

<details>
<summary>Steps 1-4: Walk the guides through the same decisions</summary>

**Step 1: Define the failing case**

Predict the prompts for cases A–H from the current guides. Search every guide page for stale approval, silent
reconciliation, audit drift and commit cadence claims. Use rg -n 'stale|approv|reconcil|audit|divergen' docs/guide
docs/AISDLC.md to collect candidates and inspect each in context.

**Step 2: Observe the baseline**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. The routing and
planning guides say every changed plan needs a new approval. Build and Ship promise automatic reconciliation.

**Step 3: Implement the change**

Align the affected pages and lifecycle overview with the actual choices. Show a reorder, a scope change and an accepted
user commit. Correct the decision records with scoped status notes preserving historical rationale. Check the remaining
guide pages against the same cases.

**Step 4: Verify the result**

Replay the task cases with `claude --plugin-dir "$stage" "$prompt"` as described in Test procedure. Run
`node .github/tools/src/conformance/cli.ts docs --repo .`. Expect exit zero and all acceptance checks above. Complete
the paired run and the verification stop before handoff.

</details>

## Acceptance Criteria

- [ ] Cases A–I match the approved specification in both the continuous and resumed run, with contrasting failures
      recorded.
- [ ] The full flow package, existing repository checks and the native rebuild pass on the final candidate.
- [ ] Negative tests detect removal of their checks, and paired behavior reports identify any regression or missing
      result.

## Constraints

- **Performance:** Retain the 20-revision lookup bound per artifact and avoid history searches for irrelevant flows. No
  new latency target.
- **Compatibility:** Preserve both hash rules, status diagnostics, brief and small-fix paths, clone-local storage and
  the exact approval fallback on older helpers.
- **Dependencies:** Use the versions in Test procedure, the root lockfile, Claude Code 2.1.346 for host replay and eval
  engine `a90c14563cfb7dfadb2c4b24da128d4dfab5e3b6`. The two model IDs are the development lanes in `evals/README.md`.
- **Non-goals:** No provider configuration changes on the user's machine, remote writes, releases, bank revisions or
  stamps.
- **Verification stop:** Tasks 1–4 require `go test -C hooks/go ./internal/flow -count=1` and native verification. Tasks
  5–13 require the focused host tests and paired evaluations. Task 14 closes the guide walkthrough and paired run. At
  integration the Linux runner runs `npm run test:hooks` and `npm run plugin:validate` with the pinned engine, then
  `make -B -C hooks/go build-all`, `git diff --exit-code -- hooks/SHA256SUMS` and `make -C hooks/go verify`. Require
  zero exits, complete coverage and behavior evidence, no unexplained findings and no manifest drift. Record skipped
  checks and regressions for disposition. A local Windows pass cannot replace the full Linux run.
- **Optional confidence work:** none.
- **User-environment effects:** Authenticated test runners use existing provider access and consume model quota. Setup
  changes only disposable runner profiles and generated build outputs. No personal installation, global Git settings or
  interactive login changes. Keep logs private and commit no native executables.
