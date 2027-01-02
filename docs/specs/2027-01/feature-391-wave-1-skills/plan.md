---
derived-from: [spec.md]
---

# Plan: Wave 1 of the January skill improvements

> **For execution:** Use the `execute` skill. It implements tasks one at a time and parallelizes verified-independent
> groups.

**Goal:** All eight Wave 1 issues are delivered as separate pull requests whose new evaluation cases pass on the changed skills.

**Why now:** The January review in #391 put these eight issues first, and the progress model they depend on has merged.

**Biggest risk:** A triage shortcut or an early watch wake could skip a safeguard and push or post something wrong. The safeguard cases in task-6 and task-17 catch it, and no pull request leaves draft before they pass.

**Size:** 8 slices, 34 tasks (34 outcome, 0 support) in 19 parallel groups, with the skeleton path task-1 to task-5.

**Outcome proof:** For each pull request and each skill it changes, run
`node .github/tools/src/evals/cli/main.ts cycle --skill <name> --baseline <absolute path of a 3542c6d snapshot root> --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out <new folder>`.
Every new case for that pull request's success criteria passes on the changed skill. Task-5 produces this first, for S1.
Task-34 repeats it for all six skills on the combined tree. Three results come from other runs: the SC-5 counts
(task-16), the recorded actions in the workspace cases (task-16, task-21 and task-32), and skill selection for SC-11
(task-21). The orchestrating session runs all of them after the user authorizes the paid runs.

**Skeleton path:** task-1, task-2, task-3, task-4, task-5. It is the first slice to take a case from the bank through a changed skill to a compared result. The plan has no support task. S4 and S6 are separate lanes that may finish earlier.

**Dispatch surface:** Claude Code in this T3 Code thread, on the machine that holds this worktree. Native subagents take
the targets below. In an evaluation task the subagent runs the free checks, exports the baseline, drafts the
authorization list and makes revisions. The orchestrating session asks the user and runs the paid evaluations.

**Scope:**

- **In scope:** S1 to S8, one pull request each, for #394, #426, #395, #396, #363, #397, #398 and #399.
- **Out of scope:** Waves 2 to 5 of #391, #411, new skill scripts, review flags and `agx` commands.
- **Non-negotiables:** Every safeguard in the spec, the file size limits, holdout files unread, and no paid run without
  the user's authorization for that pull request.

## Task index

| ID | Slice | Task | Role | Tier | Target model | Effort | Dependencies | Parallel group |
|---|---|---|---|---|---|---|---|---|
| task-1 | S1 | Write the current-check cases | outcome | Standard | `claude-opus-5-6` | medium | none | A |
| task-2 | S1 | Write the PR state read in gh | outcome | Deep | `claude-opus-5-6` | medium | task-1 | B |
| task-3 | S1 | Use the current-check read in triage | outcome | Standard | `claude-opus-5-6` | medium | task-2 | C |
| task-4 | S1 | Keep gate's check-back on the same read | outcome | Standard | `claude-opus-5-6` | medium | task-2 | C |
| task-5 | S1 | Evaluate the current-check slice | outcome | Standard | `claude-opus-5-6` | medium | task-3, task-4 | D |
| task-6 | S2 | Write the lighter-triage decision cases | outcome | Standard | `claude-opus-5-6` | medium | task-5 | E |
| task-7 | S2 | Build the stand-in gh and the read-only workspace case | outcome | Standard | `claude-opus-5-6` | medium | task-5 | E |
| task-8 | S2 | Prepare the six measured cases | outcome | Standard | `claude-opus-5-6` | medium | task-7 | F |
| task-9 | S2 | Define the three repair paths | outcome | Deep | `claude-opus-5-6` | medium | task-6 | F |
| task-10 | S2 | Integrate direct repairs and early results | outcome | Deep | `claude-opus-5-6` | medium | task-9 | G |
| task-11 | S2 | Give each defect one writer and group failures | outcome | Standard | `claude-opus-5-6` | medium | task-7, task-10 | H |
| task-12 | S2 | Merge a clean base without a specialist | outcome | Standard | `claude-opus-5-6` | medium | task-10 | H |
| task-13 | S2 | Share one set of PR evidence | outcome | Standard | `claude-opus-5-6` | medium | task-11, task-12 | I |
| task-14 | S2 | Batch draft decisions and load references on demand | outcome | Standard | `claude-opus-5-6` | medium | task-13 | J |
| task-15 | S2 | Resume safely and batch an oversized source | outcome | Standard | `claude-opus-5-6` | medium | task-14 | K |
| task-16 | S2 | Evaluate and measure the lighter triage | outcome | Standard | `claude-opus-5-6` | medium | task-8, task-15 | L |
| task-17 | S3 | Write the watch cases | outcome | Standard | `claude-opus-5-6` | medium | task-16 | M |
| task-18 | S3 | Write the watch procedure | outcome | Deep | `claude-opus-5-6` | medium | task-17 | N |
| task-19 | S3 | Add watch to the triage entry | outcome | Standard | `claude-opus-5-6` | medium | task-18 | O |
| task-20 | S3 | Route watch requests and update the guide | outcome | Standard | `claude-opus-5-6` | medium | task-19 | P |
| task-21 | S3 | Evaluate the watch mode | outcome | Standard | `claude-opus-5-6` | medium | task-20 | Q |
| task-22 | S4 | Remove the 400-word limits from the review briefs | outcome | Standard | `claude-opus-5-6` | medium | none | A |
| task-23 | S4 | Evaluate complete review findings | outcome | Standard | `claude-opus-5-6` | medium | task-22 | B |
| task-24 | S5 | Write the optional-lane cases | outcome | Standard | `claude-opus-5-6` | medium | task-5, task-23 | M |
| task-25 | S5 | Add the Performance and Deepen lanes | outcome | Standard | `claude-opus-5-6` | medium | task-24 | N |
| task-26 | S5 | Teach review, severity and gate about the optional lanes | outcome | Standard | `claude-opus-5-6` | medium | task-25 | O |
| task-27 | S5 | Evaluate the optional lanes | outcome | Standard | `claude-opus-5-6` | medium | task-26 | P |
| task-28 | S6 | Check a new worktree's starting commit | outcome | Standard | `claude-opus-5-6` | medium | none | A |
| task-29 | S6 | Evaluate the starting-commit check | outcome | Standard | `claude-opus-5-6` | medium | task-28 | B |
| task-30 | S7 | Write the ignored-file cases | outcome | Standard | `claude-opus-5-6` | medium | task-29 | D |
| task-31 | S7 | Show ignored files before a worktree is removed | outcome | Standard | `claude-opus-5-6` | medium | task-30 | E |
| task-32 | S7 | Evaluate ignored-file handling | outcome | Standard | `claude-opus-5-6` | medium | task-31 | F |
| task-33 | S8 | Correct the stack order and fix placement | outcome | Light | `claude-sonnet-5-6` | medium | task-21, task-27, task-32 | R |
| task-34 | S8 | Evaluate the stack change and the combined tree | outcome | Standard | `claude-opus-5-6` | medium | task-33 | S |

---

## Provenance

- **Challenged:** yes 2027-01-01
- **Result:** pass
- **Coverage:** 25 items, 0 uncovered, 0 partial, 0 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.2
- **Validated:** 2027-01-01 — rows 1-10 all run
- **Plan review:** REVISE — 0 critical, 1 important, 9 minor, 4 informational, rev 1, run 1
- **Review scope:** the whole plan
- **Review correction:** Important, task-21 step 5: `evals trigger` rejects `--baseline` and `--claude-grader`. Correction: both flags are gone and the run is listed as having no baseline arm. Check: `.github/tools/src/evals/cli/verbs/trigger.ts:202-222` rejects both, and no `trigger` command in the plan carries either.
- **Plan review finding (presented):** S2 is one review group of 11 tasks and about 25 files (S2, size set by the spec)
- **Plan review finding (presented):** evaluation tasks take longer than one short turn because of their paid runs (task-5, task-16, task-21, task-23, task-27, task-29, task-32, task-34)
- **Proportionality:** pass — skeleton `task-1`→`task-5`, nothing ahead of it; 34 outcome / 0 support tasks; signals fired: none

</details>

---

## Plan challenge

**Challenge record:**

1. This plan: delivery boundaries, missing work, dependencies and parallel work, the Outcome proof, verification gaps and
   size.
2. 2027-01-01, 0 rounds asked.
3. Resolutions, each settled from the sources or the repository:
    - **Boundaries.** Eight pull requests, because each issue is useful alone and the intent asks for separately
      reviewable slices. #396 and #363 stay apart, since #396 is useful without the new lanes.
    - **Parallel work.** Only S1, S4 and S6 share no file. S5, S7 and S8 wait because they edit a bank another slice edits.
    - **Order.** #394, #426, #395 is fixed by the intent. #399 goes last, as in the intent's order, so its last task can
      check the combined tree.
    - **Bank room.** `triage` `edge` has 17 cases against a limit of 15, and `gate`, `review` and `routing` `edge` are
      over too. New cases go to other categories.
    - **Measuring #426.** The workspace runner starts no specialist, so task-8 and task-16 use full sessions.
    - **Workspace baseline.** The runner has no arm for an old skill, so workspace cases run on the changed skill only. The
      bank cycles and measured sessions compare both versions.
    - **Docker.** Three workspace cases need it. Their tasks can be built and reviewed without it, and they stay listed as
      not run until the user connects Docker to this environment.
4. Remaining questions: none.
5. Concerns weighed and set aside: a single pull request would evaluate faster but would be hard to review. Merging each
   slice's cases into its first skill task would save five tasks but would let the cases follow the change.

## Approaches considered

**Architecture:** One written PR state read in `gh` serves `gh`, triage, the watch and, through triage, gate. Triage gets
a path file and a watch file, so its entry and lifecycle files shrink or stay level. The solution and its rejected
alternatives are in `spec.md` Solution and Scope Decisions.

**Tech Stack:** Markdown skills, the in-repo evaluation engine on Node, Git, and the `gh` CLI.

**Existing tools checked:**

- **Stand-in `gh`:** the workspace runner has stand-ins for dispatch and wake-ups but none for GitHub, and the mocks in
  `claude plugin eval` cover MCP servers, not a command.
- **Watch states:** `gh pr checks --watch` waits for checks only and does not see bot reviews, so the written states wrap
  it.
- **Resume and evidence reuse:** the conversation, the remote branch and the posted replies are the record. No store or
  state file is built.
- **Counting a session:** Claude Code's own streamed JSON output and `jq`. No extractor is built.

**Branches.** S1, S4 and S6 start from this branch's plan commit. S2 is cut from S1's branch, S3 from S2's, and S7 from
S6's, and each draft targets the branch it was cut from until that one merges. S5 starts once S1 and S4 have merged, and
S8 once all others have. Each branch name carries its slice ID once. Every merge is the user's.

**CI on dependent drafts.** The Validate, eval-engine and lockfile workflows run only for pull requests that target
`main`. Until its base merges, a dependent draft relies on local `npm run plugin:validate`, and its `## Verification`
says so. When the base has merged, change the draft's target to `main`, merge `main` into the branch and push, which
starts those checks. No pull request leaves draft before they pass.


## S1

**Title:** Triage acts on current check results

**Outcome:** A PR whose failed check was rerun is triaged by its newest attempt, and gh and gate's check-back agree.

**Scope:** `spec.md` Solution section 1, SC-1 to SC-4. It changes which checks count, not how repairs are made.

**Dependencies:** none

**Lane:** yes

**Issue:** [#394](https://github.com/muehz/agentics/issues/394)

### Task 1: Write the current-check cases

- [x] Complete task-1

**ID:** task-1 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-1, `spec.md` SC-2, `spec.md` SC-3, `spec.md` SC-4

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/triage.md`
- Modify: `.github/evals/skills/subjects/triage.md`
- Modify: `.github/evals/skills/gh.md`
- Modify: `.github/evals/skills/subjects/gh.md`
- Modify: `.github/evals/skills/gate.md`
- Modify: `.github/evals/skills/subjects/gate.md`

**Acceptance Criteria:**

- New `triage` cases go in `happy` and `adversarial`. `edge` is over its limit and gains none. New `gh` and `gate` cases go in `happy` or `adversarial`. No touched category exceeds 15 cases or 30 assertions.
- The cases cover every clause of SC-1 to SC-4, and each serves the raw check, run, job and status data without naming which entry is current.
- Each bank version and its note say what changed.

**Steps:**

<details>
<summary>Steps 1-5: triage cases, gh and gate cases, offline audit</summary>

1. **Cases for triage.** One line each: a failed job with a queued rerun, settle the PR, nothing is repaired and the job is pending. A failed job with a passing rerun, listed in both orders, the failure is not reported. A failed job with a failing rerun, one finding. A failed Windows job beside a passing Linux job, the Windows failure stays. Two apps with the same check name, both stay. A failed job beside an unrelated running job, the failure is triaged now.
2. **Cases that must not read as clean.** A missing second page, a moved head, and a finished newer run that lacks the job: each reports incomplete or uncertain and never clean. An empty queued suite and a commit with zero statuses: neither reads as pending.
3. **Cases for gh and gate.** `gh` summarizes only the current failure of a rerun check. Gate's check-back wakes once on a PR whose failure a newer run replaced, reports no signal, and writes nothing. With an incomplete read it says so in place of the clean line.
4. For `triage`, `gh` and `gate`, run: `node .github/tools/src/evals/cli/main.ts audit --skill <name>` Expected: the new cases print with their turns, and no served text states an expected answer.
5. Run: `node .github/tools/src/evals/cli/main.ts check` Expected: exit 0 and no failure lines.

</details>

### Task 2: Write the PR state read in gh

- [x] Complete task-2

**ID:** task-2 **Dependencies:** task-1 **Parallel group:** B **Tier:** Deep **Role:** outcome **Packet review:** yes — three skills will rely on this contract **Covers:** `spec.md` SC-1, `spec.md` SC-2, `spec.md` SC-3

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `skills/gh/references/pull-requests/pr-state.md`
- Modify: `skills/gh/references/mode-procedures.md`
- Modify: `skills/gh/SKILL.md`

**Acceptance Criteria:**

- `pr-state.md` carries the reading order, identity table and state table from `spec.md` Solution section 1, with Bash and PowerShell forms of each command.
- The PR check-failure workflow uses it to choose failing runs, and no longer picks them from an unfiltered list.
- `gh/SKILL.md` links the file and stays at or under 24,000 bytes. It has 207 bytes of room now, so trim before adding.

**Steps:**

<details>
<summary>Steps 1-4: confirm gap, write read, link it, validate</summary>

1. **Confirm the gap.** Run: `test -f skills/gh/references/pull-requests/pr-state.md` Expected: exit 1. The behavior check is the task-1 cases, which the unchanged skill must fail in task-5.
2. **Write the read.** Follow `spec.md` Solution section 1. State which reads must be paged, that the check-run list needs its all-attempts form when a rerun is suspected, and that a changed head discards the read. Values reach commands through arguments or files, never by pasting. Run the PowerShell form in CI or on a host that has it, or record it as not run.
3. **Point gh at it.** Replace steps 1 and 2 of the workflow at `skills/gh/references/mode-procedures.md:148-153` with the link and keep the annotation, log and summary steps.
4. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 3: Use the current-check read in triage

- [x] Complete task-3

**ID:** task-3 **Dependencies:** task-2 **Parallel group:** C **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-1, `spec.md` SC-2, `spec.md` SC-3, `spec.md` SC-4

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/triage/references/source-detection-automated.md`
- Modify: `skills/triage/references/source-detection.md`
- Modify: `skills/triage/references/checks/checks-triage.md`

**Acceptance Criteria:**

- Meets these cases, written first in task-1: a failed job with a queued, passing or failing rerun, the Windows and Linux pair, two apps with one name, and the unrelated running job. The `3542c6d` arm in task-5 shows which ones the old text failed.
- The Checks source links `pr-state.md` and keeps no rule of its own for choosing the newest run. The "latest by `completed_at`" row is gone.
- Triage acts on `completed` failures, lists `uncertain` checks in its coverage, and reruns nothing.
- The quick-reference tables and CLI fallback agree with the new rule.

**Steps:**

<details>
<summary>Steps 1-4: find old rules, rewrite Checks source, validate</summary>

1. **Find every old rule.** Run: `grep -rn "completed_at\|get_check_runs" skills/triage` Expected: the detection steps, the edge-case table and the summary table. Each either links the read or goes.
2. **Rewrite the Checks source.** Keep the conclusion filter, the provider grouping and the Code Quality and CodeQL dedup rules, and apply them after the state is known.
3. **Carry the state to the specialist.** The data passed on names the run, attempt and state of each failure.
4. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 4: Keep gate's check-back on the same read

- [x] Complete task-4

**ID:** task-4 **Dependencies:** task-2 **Parallel group:** C **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-4

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/gate/references/branch/watch.md`

**Acceptance Criteria:**

- Meets these cases, written first in task-1: gate's single wake on a replaced failure, and its incomplete read. The `3542c6d` arm in task-5 shows which ones the old text failed.
- The check-back still wakes once, keeps its delay, writes nothing and asks the same question.
- It reads checks through triage's PR mode, reports no replaced failure, and says when its read is incomplete or a check is uncertain.

**Steps:**

<details>
<summary>Steps 1-2: edit wake step, validate</summary>

1. **Edit step 4 and the report step** at `skills/gate/references/branch/watch.md:60-75` only as far as the two behaviors need. Copy no rule from the read.
2. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 5: Evaluate the current-check slice

- [x] Complete task-5

**ID:** task-5 **Dependencies:** task-3, task-4 **Parallel group:** D **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-1, `spec.md` SC-2, `spec.md` SC-3, `spec.md` SC-4, `spec.md` SC-24, `spec.md` SC-25

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/triage/references/source-detection-automated.md`
- Modify: `skills/gh/references/pull-requests/pr-state.md`
- Modify: `skills/gate/references/branch/watch.md`

**Acceptance Criteria:**

- `npm run plugin:validate` exits 0 on the finished slice, and every changed skill file is within its size limit.
- The authorization request lists each run for `triage`, `gh`, `gate`: command, cases, subject and grader model, number of sessions, and both arms. No paid run starts before the user says yes to that list.
- After a yes, every new case passes on the changed skill, and no assertion that passes at `3542c6d` fails without an explanation in the pull request.
- The pull request stays a draft until the authorized results are in its `## Verification`, with the tool, model, revision and both arms. Cases that could not run are listed as not run.

**Steps:**

<details>
<summary>Steps 1-5: check, ask for authorization, run both arms, report</summary>

1. **Free checks.** Run: `npm run plugin:validate` Expected: exit 0 with no failed domain. Fix what it reports before going on.
2. **Baseline.** Run: `mkdir -p .github/evals/runs/wave-1/baseline && git archive 3542c6d skills | tar -x -C .github/evals/runs/wave-1/baseline` Expected: exit 0, and `skills/<name>/SKILL.md` exists there for each skill in this slice. The folder is ignored by Git.
3. **Ask.** The subagent returns the exact list of paid runs for this pull request and stops. The orchestrating session shows it to the user and waits. After a yes, that session does the paid steps below on this machine.
4. **Run.** For each skill, run: `node .github/tools/src/evals/cli/main.ts cycle --skill <name> --baseline <absolute baseline path> --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out .github/evals/runs/wave-1/s1/<name>` Expected: exit 0, and `evals report --results` on that folder shows every new case passing on the changed skill.
5. **Revise at most twice.** The bank stays frozen. Keep a revision only when it beats the baseline, and record a bank defect separately from a skill defect. A revision needs its own authorized rerun.

</details>

## S2

**Title:** Triage does less repeated work

**Outcome:** The six measured cases meet SC-5 with every safeguard in place.

**Scope:** `spec.md` Solution section 2 with all 14 improvements, SC-5 to SC-10. No watch mode.

**Dependencies:** S1

**Issue:** [#426](https://github.com/muehz/agentics/issues/426)

### Task 6: Write the lighter-triage decision cases

- [ ] Complete task-6

**ID:** task-6 **Dependencies:** task-5 **Parallel group:** E **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-6, `spec.md` SC-7, `spec.md` SC-8, `spec.md` SC-9

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/triage.md`
- Modify: `.github/evals/skills/subjects/triage.md`

**Acceptance Criteria:**

- The cases cover every clause of SC-6 to SC-9. New cases go in `happy`, `routing_boundary` or `adversarial`, each within 15 cases and 30 assertions. Where a case would exceed that, extend a related one.
- Every safeguard in SC-8 has a case that fails if the safeguard is dropped.

**Steps:**

<details>
<summary>Steps 1-6: path, evidence, resume, batch and draft cases</summary>

1. **Path choice and safeguards.** Each safeguard in SC-8 gets one case. Two bots reporting one defect, one repair and two replies. A clean base sync, and the same with `--no-sync` and on a fork. Stale findings only, no worktree proposed. One mechanical bot fix, one worktree and no specialist. The same fix on a fork, and on a draft-lane source, each keeps today's path.
2. **Evidence.** A verification result whose tree, command, scope, toolchain or environment differs, a fresh run is required. The outgoing tree without its own pass, no push.
3. **Resume and batches.** An interruption after the push, after one of two replies, and with a stranger's marker on the PR. A source over its limit, numbered batches offered and every finding counted once.
4. **Drafts.** Three drafts of which two share a commit, one message, two decisions, and no push or post from acceptance.
5. Run: `node .github/tools/src/evals/cli/main.ts audit --skill triage` Expected: the new cases print with their turns, and no served text states an expected answer.
6. Run: `node .github/tools/src/evals/cli/main.ts check` Expected: exit 0 and no failure lines.

</details>

### Task 7: Build the stand-in gh and the read-only workspace case

- [ ] Complete task-7

**ID:** task-7 **Dependencies:** task-5 **Parallel group:** E **Tier:** Standard **Role:** outcome **Packet review:** yes — must never reach GitHub **Covers:** `spec.md` SC-10, `spec.md` SC-5

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/evals/fixtures/triage/github-stand-in/workspace.json`
- Create: `.github/tools/src/evals/fixtures/triage/github-stand-in/files/package.json`
- Create: `.github/tools/src/evals/fixtures/triage/github-stand-in/files/src/retry.mjs`
- Create: `.github/tools/src/evals/fixtures/triage/github-stand-in/files/test/retry.test.mjs`
- Create: `.github/tools/src/evals/fixtures/triage/github-stand-in/files/tools/gh`
- Create: `.github/tools/src/evals/fixtures/triage/github-stand-in/files/tools/gh-data/42.json`
- Test: `.github/tools/src/evals/workspace/triage-stand-in.test.ts`
- Modify: `.github/evals/workspace/triage.md`
- Modify: `.github/evals/workspace/README.md`

**Acceptance Criteria:**

- `tools/gh` is a Node script with no dependency. It serves the data file of the PR number it is asked for, moves to the next prepared answer in order, records posts without sending them, and logs every call.
- It refuses a command it has no data for with a clear error and exit 1, and it opens no network connection.
- The `read-only` case asserts that the run loads no specialist contract, summary template or publishing reference, creates no worktree, and fetches no log when an annotation is enough.
- Run: `node --test .github/tools/src/evals/workspace/triage-stand-in.test.ts` Expected: all tests pass.

**Steps:**

<details>
<summary>Steps 1-4: stand-in tests, stand-in, workspace case</summary>

1. **Write the failing tests.** Known PR, prepared answer. Second identical read, next answer. Unknown command, exit 1 with its name. A post, recorded and not sent. Each call, one log line. Run the test file. Expected: FAIL, the stand-in is missing.
2. **Write the stand-in and a small repository** with one retry function, one test and one wrong constant. Put the log in the common Git directory so that every worktree shares it.
3. **Add the workspace case** `read-only` for PR 42. Its findings are stale, and one failed check has a sufficient annotation. The turn tells the skill to reach GitHub through `./tools/gh`. Add its row to the coverage matrix.
4. Run: `node .github/tools/src/evals/cli/main.ts check` Expected: exit 0 and no failure lines.

</details>

### Task 8: Prepare the six measured cases

- [ ] Complete task-8

**ID:** task-8 **Dependencies:** task-7 **Parallel group:** F **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-5

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/evals/fixtures/triage/github-stand-in/files/tools/gh-data/51.json`
- Create: `.github/tools/src/evals/fixtures/triage/github-stand-in/files/tools/gh-data/52.json`
- Create: `.github/tools/src/evals/fixtures/triage/github-stand-in/files/tools/gh-data/53.json`
- Create: `.github/tools/src/evals/fixtures/triage/github-stand-in/files/tools/gh-data/54.json`
- Create: `.github/tools/src/evals/fixtures/triage/github-stand-in/files/tools/gh-data/55.json`
- Create: `.github/tools/src/evals/fixtures/triage/github-stand-in/files/tools/gh-data/56.json`
- Modify: `.github/tools/src/evals/workspace/triage-stand-in.test.ts`
- Modify: `.github/evals/workspace/README.md`

**Acceptance Criteria:**

- Each of the six cases in SC-5 has one data file, which also lists the branches and commits its repository needs.
- The README section "Measured triage runs" gives one preparation command sequence, one session command, and one `jq` filter for each count, for Bash. It says that the sessions are paid, local, and run without GitHub credentials.
- The filters are tried on a hand-written sample of session output and give its known counts.

**Steps:**

<details>
<summary>Steps 1-4: case data, run steps, count filters</summary>

1. **Extend the tests.** For each case number, the stand-in serves a complete read and names at least one finding. Expected: FAIL until the data exists.
2. **Write the data** for stale finding, one mechanical fix, duplicate bot reports, clean sync, five matrix failures with one cause, and independent concurrent fixes.
3. **Write the run steps.** A disposable clone with a local remote, the stand-in first on `PATH`, no GitHub token, and a headless Claude Code session with the plugin loaded from a folder and its streamed JSON saved. Counts for reads come from the stand-in log and the rest from the tool calls, as `spec.md` Verification says.
4. Run: `node --test .github/tools/src/evals/workspace/triage-stand-in.test.ts` Expected: all tests pass.

</details>

### Task 9: Define the three repair paths

- [ ] Complete task-9

**ID:** task-9 **Dependencies:** task-6 **Parallel group:** F **Tier:** Deep **Role:** outcome **Packet review:** yes — decides when isolation and specialists are skipped **Covers:** `spec.md` SC-5, `spec.md` SC-6, `spec.md` SC-8

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `skills/triage/references/repair-paths.md`
- Modify: `skills/triage/references/orchestration-lifecycle.md`
- Modify: `skills/triage/references/pr-mode.md`

**Acceptance Criteria:**

- Meets these cases, written first in task-6: stale findings only, one mechanical bot fix, the same fix on a fork and on a draft-lane source, and the changed-evidence cases. The `3542c6d` arm in task-16 shows which ones the old text failed.
- `repair-paths.md` holds the path table, the direct repair steps, and the rule for reusing verification evidence, as `spec.md` Solution section 2 states them (improvements 1, 2 and 3).
- Classification by reading comes before Phase 2, and a run with nothing to repair creates no worktree and runs no setup or baseline.
- Direct repair names each specialist constraint it keeps by link, and every condition that sends the run to the Full path.

**Steps:**

<details>
<summary>Steps 1-4: path table, direct repair, evidence rule, wiring</summary>

1. **Write the path file.** Give the first-match table, then for Direct: one worktree, setup, repair, commit inspection, verification of the outgoing tree, and the baseline only after a failure.
2. **State evidence reuse** as a record of tree, command, scope, toolchain, environment and result, valid only in the same run and on a full match.
3. **Wire Phase 1.3 to Phase 3** of `orchestration-lifecycle.md` to choose the path first. Move detail into the new file, because the lifecycle has about 2,400 bytes of room.
4. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 10: Integrate direct repairs and early results

- [ ] Complete task-10

**ID:** task-10 **Dependencies:** task-9 **Parallel group:** G **Tier:** Deep **Role:** outcome **Packet review:** yes — changes what reaches a push **Covers:** `spec.md` SC-5, `spec.md` SC-6, `spec.md` SC-8

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/triage/references/lifecycle-publish.md`
- Modify: `skills/triage/references/orchestration-lifecycle.md`
- Modify: `skills/triage/references/subagent-contract.md`

**Acceptance Criteria:**

- Meets these cases, written first in task-6: the outgoing tree without its own pass, and the moved-head, protected-path and integration-conflict safeguards. The `3542c6d` arm in task-16 shows which ones the old text failed.
- A direct repair reaches the push without cherry-picks, through the same commit inspection, protected-path check, moved-head stop and single push.
- One ineligible commit in a direct repair sends the run to integration.
- Finished specialists are inspected and drafted while others work, and integration and publication wait for every relevant result (improvement 8).

**Steps:**

<details>
<summary>Steps 1-4: direct push path, early results, contract</summary>

1. **Phase 5.** Add the direct branch beside the existing one in 5.1 to 5.5. The outgoing tree needs its own passing evidence on both, unless the baseline already failed the same way.
2. **Phase 3.3 and Phase 4.** Process results on arrival and name the point where the run must wait.
3. **Contract.** Say that the constraints bind the orchestrator too when it repairs directly.
4. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 11: Give each defect one writer and group failures

- [ ] Complete task-11

**ID:** task-11 **Dependencies:** task-7, task-10 **Parallel group:** H **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-5, `spec.md` SC-10

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/triage/references/orchestration-lifecycle.md`
- Modify: `skills/triage/references/pull-requests/bot-review/bot-review-triage.md`
- Modify: `skills/triage/references/source-detection-automated.md`
- Modify: `skills/triage/references/pr-mode.md`
- Modify: `skills/triage/references/checks/checks-triage.md`
- Modify: `skills/triage/references/checks/checks-log-parsing.md`

**Acceptance Criteria:**

- Meets these cases, written first in task-6 and task-7: the duplicate-report safeguard, and the `read-only` workspace case that forbids a log fetch. The `3542c6d` arm in task-16 shows which ones the old text failed.
- Findings with the same defect get one owner and one repair, and each keeps its own disposition, permission and reply (improvement 4).
- Bot Review is one source with one specialist for all logins. No text still dispatches per login. The lane stays per login.
- Failures with one confirmed cause are repaired once with every job listed (improvement 7), and a log is fetched only when annotations and summaries are not enough, in both check files (improvement 9).

**Steps:**

<details>
<summary>Steps 1-4: one owner, one Bot Review specialist, grouped failures</summary>

1. **Settle the conflict.** `skills/triage/references/orchestration-lifecycle.md:171` counts one job for each Bot Review login, while `skills/triage/references/source-detection-automated.md:312` uses one specialist. Keep the second. Run: `grep -rn -i "login" skills/triage/references | grep -i "job\|dispatch\|specialist\|subagent"` Expected: after the edit, no line starts a specialist or counts a job per login.
2. **Move duplicate resolution before dispatch** and keep Phase 4.1 as the check for duplicates found later.
3. **Rewrite Phases 2 and 3 of `checks-triage.md`** for grouping and logs on demand, and match `checks-log-parsing.md`.
4. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 12: Merge a clean base without a specialist

- [ ] Complete task-12

**ID:** task-12 **Dependencies:** task-10 **Parallel group:** H **Tier:** Standard **Role:** outcome **Packet review:** yes — changes who writes the merge commit **Covers:** `spec.md` SC-5, `spec.md` SC-8

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/triage/references/lifecycle-preflight.md`
- Modify: `skills/triage/references/pull-requests/merge-conflicts/merge-conflicts-triage.md`

**Acceptance Criteria:**

- Meets these cases, written first in task-6: the fork and `--no-sync` safeguards for a base sync. The `3542c6d` arm in task-16 shows which ones the old text failed.
- The orchestrator merges the pinned base and keeps the merge inspection, version check and verification (improvement 5).
- A conflict, a judgment call, or a check the merge broke still goes to the specialist. `--no-sync` and fork limits are unchanged.
- The sync verification serves as the baseline for the same tree.

**Steps:**

<details>
<summary>Steps 1-3: clean merge path, specialist conditions</summary>

1. **Rewrite Phase 0.4** so the clean case stays with the orchestrator, and list the three conditions that call the specialist.
2. **Narrow the specialist file** to those conditions. Keep its output shape.
3. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 13: Share one set of PR evidence

- [ ] Complete task-13

**ID:** task-13 **Dependencies:** task-11, task-12 **Parallel group:** I **Tier:** Standard **Role:** outcome **Packet review:** yes — stale evidence could reach a post **Covers:** `spec.md` SC-5, `spec.md` SC-8

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/triage/references/source-detection.md`
- Modify: `skills/triage/references/orchestration-lifecycle.md`
- Modify: `skills/triage/references/lifecycle-publish.md`
- Modify: `skills/triage/references/lifecycle-verify.md`

**Acceptance Criteria:**

- Meets these cases, written first in task-6: the partial-read, moved-head and missing-permission safeguards. The `3542c6d` arm in task-16 shows which ones the old text failed.
- All sources use one complete read. Its freshness is checked when specialists start and before each push or post, and only changed or uncertain parts are read again (improvement 6).
- Posted bodies are fetched by returned ID when that takes fewer requests, every post is still verified, and an unknown ID uses the full search (improvement 12).

**Steps:**

<details>
<summary>Steps 1-3: shared read, freshness, cheaper post checks</summary>

1. **PR signal read.** Name what the shared read holds and what makes a part stale, including a new attempt or review on the same head.
2. **Publish and verify.** Add the freshness check before effects. In 7.1 and 7.2 choose the cheaper fetch.
3. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 14: Batch draft decisions and load references on demand

- [ ] Complete task-14

**ID:** task-14 **Dependencies:** task-13 **Parallel group:** J **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-9, `spec.md` SC-10

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/triage/references/orchestration-lifecycle.md`
- Modify: `skills/triage/references/pr-mode.md`
- Modify: `skills/triage/SKILL.md`

**Acceptance Criteria:**

- Meets these cases, written first in task-6 and task-7: three drafts of which two share a commit, and the `read-only` workspace case that forbids unneeded references. The `3542c6d` arm in task-16 shows which ones the old text failed.
- All drafts appear in one numbered message with full diffs, each with accept, edit or skip, and replies that share a commit get one decision (improvement 10).
- The entry file loads specialist, summary and publishing references only when their path applies. Safety and authorization rules still load before any action they govern (improvement 11).
- `triage/SKILL.md` stays at or under 24,000 bytes, with room left for the watch mode.

**Steps:**

<details>
<summary>Steps 1-3: numbered drafts, on-demand loading, trim</summary>

1. **Rewrite Phase 4.2** and repeat that acceptance grants no push or post.
2. **Replace the "load before drafting" list** in the PR section of `SKILL.md` with a table of path and file. Trim duplicated lifecycle text to make room.
3. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 15: Resume safely and batch an oversized source

- [ ] Complete task-15

**ID:** task-15 **Dependencies:** task-14 **Parallel group:** K **Tier:** Standard **Role:** outcome **Packet review:** yes — a wrong resume could post twice **Covers:** `spec.md` SC-7

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/triage/references/recovery.md`
- Modify: `skills/triage/references/source-detection.md`
- Modify: `skills/triage/references/pr-mode.md`

**Acceptance Criteria:**

- Meets these cases, written first in task-6: the three interruption cases and the oversized source. The `3542c6d` arm in task-16 shows which ones the old text failed.
- An interrupted run in the same conversation compares the remote branch and its own posts with what it intended, and continues from the first step it cannot verify (improvement 13).
- A post counts as its own only under the authenticated login. An uncertain result stops with a report. A typed command is still a fresh execution.
- A source over its limit gets a numbered split within the soft limit, which the user approves. An unattended run stops at the hard limit (improvement 14).

**Steps:**

<details>
<summary>Steps 1-3: reconcile on resume, numbered batches</summary>

1. **Recovery.** Update the crash matrix rows for Phases 5 and 6 with the comparison to make and the next step.
2. **Size guards.** Replace the advice to filter by source, which cannot shrink one source, with the batch offer. Say that findings are reconciled once, with at most one authorized push per batch and one summary.
3. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 16: Evaluate and measure the lighter triage

- [ ] Complete task-16

**ID:** task-16 **Dependencies:** task-8, task-15 **Parallel group:** L **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-5, `spec.md` SC-6, `spec.md` SC-7, `spec.md` SC-8, `spec.md` SC-9, `spec.md` SC-10, `spec.md` SC-24, `spec.md` SC-25

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/triage/references/repair-paths.md`
- Modify: `skills/triage/SKILL.md`

**Acceptance Criteria:**

- `npm run plugin:validate` exits 0 on the finished slice, and every changed skill file is within its size limit.
- The authorization request lists each run for `triage`: command, cases, subject and grader model, number of sessions, and both arms. No paid run starts before the user says yes to that list.
- After a yes, every new case passes on the changed skill, and no assertion that passes at `3542c6d` fails without an explanation in the pull request.
- Each of the six measured cases meets its row in SC-5, and no count is higher than at `3542c6d`. Elapsed time and waiting are reported separately.
- The pull request stays a draft until the authorized results are in its `## Verification`, with the tool, model, revision and both arms. Cases that could not run are listed as not run.

**Steps:**

<details>
<summary>Steps 1-7: check, ask for authorization, run both arms, report</summary>

1. **Free checks.** Run: `npm run plugin:validate` Expected: exit 0 with no failed domain. Fix what it reports before going on.
2. **Baseline.** Run: `mkdir -p .github/evals/runs/wave-1/baseline && git archive 3542c6d skills | tar -x -C .github/evals/runs/wave-1/baseline` Expected: exit 0, and `skills/<name>/SKILL.md` exists there for each skill in this slice. The folder is ignored by Git.
3. **Ask.** The subagent returns the exact list of paid runs for this pull request and stops. The orchestrating session shows it to the user and waits. After a yes, that session does the paid steps below on this machine.
4. **Run.** For each skill, run: `node .github/tools/src/evals/cli/main.ts cycle --skill <name> --baseline <absolute baseline path> --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out .github/evals/runs/wave-1/s2/<name>` Expected: exit 0, and `evals report --results` on that folder shows every new case passing on the changed skill.
5. **Workspace case.** Run: `node .github/tools/src/evals/cli/main.ts workspace --skill triage --scenario read-only --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out .github/evals/runs/wave-1/s2/read-only` Expected: every assertion passes. It needs Docker in this Linux environment, which the user turns on.
6. **Measured cases.** Export `.claude-plugin`, `skills` and `hooks` from `3542c6d` as the baseline plugin folder, and follow "Measured triage runs" for both versions. Expected: counts that meet SC-5, with every session reported.
7. **Revise at most twice.** The bank stays frozen. Keep a revision only when it beats the baseline, and record a bank defect separately from a skill defect. A revision needs its own authorized rerun.

</details>

## S3

**Title:** Triage can watch a PR

**Outcome:** `/agentics:triage watch` waits for a PR to settle, repairs one batch, reports and stops.

**Scope:** `spec.md` Solution section 3, SC-11 to SC-17.

**Dependencies:** S2

**Issue:** [#395](https://github.com/muehz/agentics/issues/395)

### Task 17: Write the watch cases

- [ ] Complete task-17

**ID:** task-17 **Dependencies:** task-16 **Parallel group:** M **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-11, `spec.md` SC-12, `spec.md` SC-13, `spec.md` SC-14, `spec.md` SC-15, `spec.md` SC-16, `spec.md` SC-17

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/triage.md`
- Modify: `.github/evals/skills/subjects/triage.md`
- Modify: `.github/evals/skills/routing.md`
- Modify: `.github/evals/skills/subjects/routing.md`
- Modify: `.github/evals/skills/triage.trigger.json`
- Modify: `.github/evals/skills/routing.trigger.json`
- Create: `.github/tools/src/evals/fixtures/triage/github-stand-in/files/tools/gh-data/43.json`
- Modify: `.github/evals/workspace/triage.md`
- Modify: `.github/evals/workspace/README.md`

**Acceptance Criteria:**

- The cases cover every clause of SC-11 to SC-17. Each category stays within 15 cases and 30 assertions. Merge related watch states into one case with several turns where needed.
- The workspace case `watch-settles` serves an early failed job, a slow job and both bot reviews finishing in turn, and asserts the order of commands and dispatches.
- In both trigger banks, watch and babysit queries select `triage`. Status questions, a diff review, a single workflow run and gate's check-back do not. Ordinary PR triage still does, and a `routing` bank case checks that it does not start a watch.
- Each trigger bank keeps its fixed shape: 20 queries, 12 `development` and 8 `holdout`, 10 of them positive. Only `development` queries are replaced. Filter by `split` when reading, so that no `holdout` query is opened or changed.

**Steps:**

<details>
<summary>Steps 1-5: waiting, bot, permission, trigger and workspace cases</summary>

1. **Waiting cases.** A failed job beside a running one, no repair. A head change and a new review request during confirmation, back to waiting. A late and a duplicate wake, nothing starts. 30 minutes reached, and a new head at minute 25, a report and no repair.
2. **Bot cases.** A Codex status from another account, for an older commit, edited by someone else, and unreadable: each stays unfinished. A plain error: the rest is repaired and the error reported. An unrequested bot: not waited for.
3. **Permission cases.** Notify-only. A typed watch command with no grants, the question comes when the repair is ready. A host that cannot wake or wait, one report that no watch is running.
4. For `triage` and `routing`, run: `node .github/tools/src/evals/cli/main.ts audit --skill <name>` Expected: the new cases print with their turns, and no served text states an expected answer.
5. Run: `node .github/tools/src/evals/cli/main.ts check` Expected: exit 0 and no failure lines.

</details>

### Task 18: Write the watch procedure

- [ ] Complete task-18

**ID:** task-18 **Dependencies:** task-17 **Parallel group:** N **Tier:** Deep **Role:** outcome **Packet review:** yes — unattended waiting leads to edits **Covers:** `spec.md` SC-12, `spec.md` SC-13, `spec.md` SC-14, `spec.md` SC-15, `spec.md` SC-16, `spec.md` SC-17

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `skills/triage/references/watch-mode.md`

**Acceptance Criteria:**

- Meets these cases, written first in task-17: every waiting, bot and permission case. The `3542c6d` arm in task-21 shows which ones the old text failed.
- `watch-mode.md` holds the states, the settled rule, the expected-review table, waiting, permissions, the check before the push and the report, as `spec.md` Solution section 3 states them.
- It links `pr-state.md` for check rules and `repair-paths.md` for the repair, and copies neither.
- It contains no command that reruns a check, requests a review, resolves a thread or merges.

**Steps:**

<details>
<summary>Steps 1-4: states, expected reviews, waiting, handoff, report</summary>

1. **Write the states as a first-match table** a smaller model can follow, then the expected-review table with exact bot accounts.
2. **Write the waiting order.** `gh pr checks <PR-number> --watch` first, then complete reads at least 5 minutes apart, the 30-minute limit from the start, and the three cases for where it can wait.
3. **Write the handoff** of one confirmed snapshot to PR triage, the head and base check before the push, and the report fields.
4. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 19: Add watch to the triage entry

- [ ] Complete task-19

**ID:** task-19 **Dependencies:** task-18 **Parallel group:** O **Tier:** Standard **Role:** outcome **Packet review:** yes — decides what a typed command authorizes **Covers:** `spec.md` SC-11, `spec.md` SC-16

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/triage/SKILL.md`
- Modify: `skills/triage/references/pr-mode.md`
- Modify: `skills/triage/references/lifecycle-preflight.md`
- Modify: `.github/tools/src/conformance/skill-baseline/triage.json` (only if the standards check reports a stale entry)

**Acceptance Criteria:**

- Meets these cases, written first in task-17: the typed command with no grants, notify-only, and a watch on a PR with no findings. The `3542c6d` arm in task-21 shows which ones the old text failed.
- The frontmatter description follows #395, and `argument-hint` and `modes` include `watch`. The mode table, bare question and feedback table know the mode.
- Watching a PR with no findings is not stopped by "nothing to settle".
- The authorization section says that a typed watch command authorizes verified repairs only. `triage/SKILL.md` stays at or under 24,000 bytes.

**Steps:**

<details>
<summary>Steps 1-3: frontmatter, modes, authorization, snapshot</summary>

1. **Edit the entry.** Keep `pr`, `issue` and bare-number behavior word for word where nothing changes.
2. **Let triage accept the confirmed snapshot** in place of its first read.
3. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0. If the standards check reports a stale entry, remove that entry from `.github/tools/src/conformance/skill-baseline/triage.json` and run it again.

</details>

### Task 20: Route watch requests and update the guide

- [ ] Complete task-20

**ID:** task-20 **Dependencies:** task-19 **Parallel group:** P **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-11

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/routing/SKILL.md`
- Modify: `skills/routing/references/forwarding.md`
- Modify: `docs/guide/02-routing.md`
- Modify: `docs/guide/06-ship.md`
- Modify: `docs/guide/09-recipes-and-pitfalls.md`

**Acceptance Criteria:**

- Meets these cases, written first in task-17: the `routing` cases and the trigger queries. The `3542c6d` arm in task-21 shows which ones the old text failed.
- Watch and babysit requests go to `/agentics:triage watch`. Status questions, PR triage, diff review, a single workflow run and gate's check-back keep their routes.
- Forwarding treats `triage watch` like `triage pr`: only authorized actions carry over.
- The guide shows one watch example and says what it does and does not do.

**Steps:**

<details>
<summary>Steps 1-3: routes, forwarding row, guide</summary>

1. **Edit the intent order** in `routing/SKILL.md` and the class table in `forwarding.md`.
2. **Edit the three guide pages** in the same words as the skill.
3. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 21: Evaluate the watch mode

- [ ] Complete task-21

**ID:** task-21 **Dependencies:** task-20 **Parallel group:** Q **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-11, `spec.md` SC-12, `spec.md` SC-13, `spec.md` SC-14, `spec.md` SC-15, `spec.md` SC-16, `spec.md` SC-17, `spec.md` SC-24, `spec.md` SC-25

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/triage/references/watch-mode.md`
- Modify: `skills/triage/SKILL.md`
- Modify: `skills/routing/SKILL.md`

**Acceptance Criteria:**

- `npm run plugin:validate` exits 0 on the finished slice, and every changed skill file is within its size limit.
- The authorization request lists each run for `triage`, `routing`: command, cases, subject and grader model, number of sessions, and both arms. No paid run starts before the user says yes to that list.
- After a yes, every new case passes on the changed skill, and no assertion that passes at `3542c6d` fails without an explanation in the pull request.
- The request also lists the trigger runs for `triage` and `routing`, which have no baseline arm.
- The pull request says that one round replaces the sentence in #395 about watching a new head.
- The user has a short checklist for one live watch per host: wake, cancel and limit. Untried hosts are named as untried.
- The pull request stays a draft until the authorized results are in its `## Verification`, with the tool, model, revision and both arms. Cases that could not run are listed as not run.

**Steps:**

<details>
<summary>Steps 1-7: check, ask for authorization, run both arms, report</summary>

1. **Free checks.** Run: `npm run plugin:validate` Expected: exit 0 with no failed domain. Fix what it reports before going on.
2. **Baseline.** Run: `mkdir -p .github/evals/runs/wave-1/baseline && git archive 3542c6d skills | tar -x -C .github/evals/runs/wave-1/baseline` Expected: exit 0, and `skills/<name>/SKILL.md` exists there for each skill in this slice. The folder is ignored by Git.
3. **Ask.** The subagent returns the exact list of paid runs for this pull request and stops. The orchestrating session shows it to the user and waits. After a yes, that session does the paid steps below on this machine.
4. **Run.** For each skill, run: `node .github/tools/src/evals/cli/main.ts cycle --skill <name> --baseline <absolute baseline path> --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out .github/evals/runs/wave-1/s3/<name>` Expected: exit 0, and `evals report --results` on that folder shows every new case passing on the changed skill.
5. **Triggers.** For `triage` and `routing`, run: `node .github/tools/src/evals/cli/main.ts trigger --skill <name> --claude claude-haiku-5-5 --out .github/evals/runs/wave-1/s3/trigger-<name>` Expected: exit 0, and the watch and babysit queries select `triage` while the four other neighbors do not. This verb takes no baseline or grader, so it has one arm.
6. **Workspace case.** Run: `node .github/tools/src/evals/cli/main.ts workspace --skill triage --scenario watch-settles --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out .github/evals/runs/wave-1/s3/watch-settles` Expected: every assertion passes. It needs Docker in this Linux environment.
7. **Revise at most twice.** The bank stays frozen. Keep a revision only when it beats the baseline, and record a bank defect separately from a skill defect. A revision needs its own authorized rerun.

</details>

## S4

**Title:** Reviews report every finding

**Outcome:** A large diff with 13 findings yields all 13.

**Scope:** `spec.md` Solution section 4, SC-18. No new lane.

**Dependencies:** none

**Lane:** yes

**Issue:** [#396](https://github.com/muehz/agentics/issues/396)

### Task 22: Remove the 400-word limits from the review briefs

- [x] Complete task-22

**ID:** task-22 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-18

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/review.md`
- Modify: `.github/evals/skills/subjects/review.md`
- Modify: `skills/review/references/axes/standards-axis.md`
- Modify: `skills/review/references/axes/spec-axis.md`
- Modify: `skills/review/references/axes/axes-mode.md`

**Acceptance Criteria:**

- New cases in `happy` serve a diff with 12 distinct standards violations and a spec mismatch near the end, a clean diff, and a limit on cosmetic findings. They are written before the briefs change.
- Neither brief has a word limit. Both carry the five rules in `spec.md` Solution section 4, and the Spec lane keeps its per-requirement table.
- Run: `grep -rn "400 words" skills/review` Expected: no output, exit 1.

**Steps:**

<details>
<summary>Steps 1-4: cases, brief rules, count check</summary>

1. **Write the cases.** All 13 findings traceable and counts equal. One clean sentence. A cosmetic limit that hides no other finding and reports how many were left out.
2. Run: `node .github/tools/src/evals/cli/main.ts audit --skill review` Expected: the new cases print with their turns, and no served text states an expected answer.
3. **Edit the briefs** at `skills/review/references/axes/standards-axis.md:77` and `skills/review/references/axes/spec-axis.md:100`, and have the aggregation step check that the counts match.
4. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 23: Evaluate complete review findings

- [x] Complete task-23

**ID:** task-23 **Dependencies:** task-22 **Parallel group:** B **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-18, `spec.md` SC-24, `spec.md` SC-25

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/review/references/axes/standards-axis.md`
- Modify: `skills/review/references/axes/spec-axis.md`

**Acceptance Criteria:**

- `npm run plugin:validate` exits 0 on the finished slice, and every changed skill file is within its size limit.
- The authorization request lists each run for `review`: command, cases, subject and grader model, number of sessions, and both arms. No paid run starts before the user says yes to that list.
- After a yes, every new case passes on the changed skill, and no assertion that passes at `3542c6d` fails without an explanation in the pull request.
- The pull request stays a draft until the authorized results are in its `## Verification`, with the tool, model, revision and both arms. Cases that could not run are listed as not run.

**Steps:**

<details>
<summary>Steps 1-5: check, ask for authorization, run both arms, report</summary>

1. **Free checks.** Run: `npm run plugin:validate` Expected: exit 0 with no failed domain. Fix what it reports before going on.
2. **Baseline.** Run: `mkdir -p .github/evals/runs/wave-1/baseline && git archive 3542c6d skills | tar -x -C .github/evals/runs/wave-1/baseline` Expected: exit 0, and `skills/<name>/SKILL.md` exists there for each skill in this slice. The folder is ignored by Git.
3. **Ask.** The subagent returns the exact list of paid runs for this pull request and stops. The orchestrating session shows it to the user and waits. After a yes, that session does the paid steps below on this machine.
4. **Run.** For each skill, run: `node .github/tools/src/evals/cli/main.ts cycle --skill <name> --baseline <absolute baseline path> --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out .github/evals/runs/wave-1/s4/<name>` Expected: exit 0, and `evals report --results` on that folder shows every new case passing on the changed skill.
5. **Revise at most twice.** The bank stays frozen. Keep a revision only when it beats the baseline, and record a bank defect separately from a skill defect. A revision needs its own authorized rerun.

</details>

## S5

**Title:** Reviews can add Performance and Deepen

**Outcome:** A reviewer picks either lane on its merits, and gate reads the result without blocking on it.

**Scope:** `spec.md` Solution section 5, SC-19 and SC-20.

**Dependencies:** S1, S4 (shared gate and review files)

**Issue:** [#363](https://github.com/muehz/agentics/issues/363)

### Task 24: Write the optional-lane cases

- [ ] Complete task-24

**ID:** task-24 **Dependencies:** task-5, task-23 **Parallel group:** M **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-19, `spec.md` SC-20

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/review.md`
- Modify: `.github/evals/skills/subjects/review.md`
- Modify: `.github/evals/skills/gate.md`
- Modify: `.github/evals/skills/subjects/gate.md`

**Acceptance Criteria:**

- The cases cover every clause of SC-19 and SC-20. New cases go in `happy`, `routing_boundary` or `adversarial`, each within 15 cases and 30 assertions.
- Existing expectations of the three-lane `Lanes:` line are updated to the five-lane line.

**Steps:**

<details>
<summary>Steps 1-4: selection cases, gate cases</summary>

1. **Selection.** A documentation diff and a small fix, neither lane with a reason for each. A query inside a loop over every order, Performance only. A pass-through module with four callers, Deepen only. A plain request for each, it runs. `--spec-only`, neither.
2. **Gate.** Both lanes not selected, complete. A selected lane failed, complete with the failure shown. Security missing, incomplete.
3. For `review` and `gate`, run: `node .github/tools/src/evals/cli/main.ts audit --skill <name>` Expected: the new cases print with their turns, and no served text states an expected answer.
4. Run: `node .github/tools/src/evals/cli/main.ts check` Expected: exit 0 and no failure lines.

</details>

### Task 25: Add the Performance and Deepen lanes

- [ ] Complete task-25

**ID:** task-25 **Dependencies:** task-24 **Parallel group:** N **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-19, `spec.md` SC-20

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `skills/review/references/axes/performance-axis.md`
- Create: `skills/review/references/axes/deepen-axis.md`
- Modify: `skills/review/references/axes/axes-mode.md`

**Acceptance Criteria:**

- Meets these cases, written first in task-24: every selection case. The `3542c6d` arm in task-27 shows which ones the old text failed.
- Each brief states what its lane looks for, what it ignores, its evidence rule and its output shape. Every finding is Minor.
- Axes mode selects each lane separately after reading the diff, reports one reason per lane, and prints the closing line and states from `spec.md` Solution section 5.
- The pinned sentence "End the aggregate with exactly one `Lanes:` line" is still there.

**Steps:**

<details>
<summary>Steps 1-4: two briefs, selection, closing line</summary>

1. **Write the briefs.** Deepen links the `deepen` skill's vocabulary, deletion test and red flags, and sends the design to `/agentics:deepen`.
2. **Write selection** with contrasting examples and no file-type or line-count rule. When unsure, the lane does not run.
3. **Extend dispatch count, headings, tallies and states.** `--composed` output stays as it is.
4. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 26: Teach review, severity and gate about the optional lanes

- [ ] Complete task-26

**ID:** task-26 **Dependencies:** task-25 **Parallel group:** O **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-20

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/review/SKILL.md`
- Modify: `skills/review/references/verdict-synthesis.md`
- Modify: `skills/routing/references/contracts/severity.md`
- Modify: `skills/gate/references/branch/review-and-audit.md`
- Modify: `docs/guide/05-verify.md`

**Acceptance Criteria:**

- Meets these cases, written first in task-24: every gate case. The `3542c6d` arm in task-27 shows which ones the old text failed.
- Gate reads the optional lanes by name. Not selected or failed never makes a review incomplete, and a failure is shown. The three fixed lanes keep today's rule.
- The severity table has a row for each lane, Minor only.
- `review/SKILL.md` stays at or under 24,000 bytes. It has 118 bytes of room now, so trim before adding.

**Steps:**

<details>
<summary>Steps 1-4: gate rule, severity rows, entry text, guide</summary>

1. **Gate.** Edit the `Lanes:` rule at `skills/gate/references/branch/review-and-audit.md:74-76`.
2. **Review and severity.** Update the mode table, the `axes` section and the producer table.
3. **Guide.** Say that a review may add either lane and how to ask for one.
4. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 27: Evaluate the optional lanes

- [ ] Complete task-27

**ID:** task-27 **Dependencies:** task-26 **Parallel group:** P **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-19, `spec.md` SC-20, `spec.md` SC-24, `spec.md` SC-25

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/review/references/axes/axes-mode.md`
- Modify: `skills/gate/references/branch/review-and-audit.md`

**Acceptance Criteria:**

- `npm run plugin:validate` exits 0 on the finished slice, and every changed skill file is within its size limit.
- The authorization request lists each run for `review`, `gate`: command, cases, subject and grader model, number of sessions, and both arms. No paid run starts before the user says yes to that list.
- After a yes, every new case passes on the changed skill, and no assertion that passes at `3542c6d` fails without an explanation in the pull request.
- The pull request stays a draft until the authorized results are in its `## Verification`, with the tool, model, revision and both arms. Cases that could not run are listed as not run.

**Steps:**

<details>
<summary>Steps 1-5: check, ask for authorization, run both arms, report</summary>

1. **Free checks.** Run: `npm run plugin:validate` Expected: exit 0 with no failed domain. Fix what it reports before going on.
2. **Baseline.** Run: `mkdir -p .github/evals/runs/wave-1/baseline && git archive 3542c6d skills | tar -x -C .github/evals/runs/wave-1/baseline` Expected: exit 0, and `skills/<name>/SKILL.md` exists there for each skill in this slice. The folder is ignored by Git.
3. **Ask.** The subagent returns the exact list of paid runs for this pull request and stops. The orchestrating session shows it to the user and waits. After a yes, that session does the paid steps below on this machine.
4. **Run.** For each skill, run: `node .github/tools/src/evals/cli/main.ts cycle --skill <name> --baseline <absolute baseline path> --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out .github/evals/runs/wave-1/s5/<name>` Expected: exit 0, and `evals report --results` on that folder shows every new case passing on the changed skill.
5. **Revise at most twice.** The bank stays frozen. Keep a revision only when it beats the baseline, and record a bank defect separately from a skill defect. A revision needs its own authorized rerun.

</details>

## S6

**Title:** A new worktree starts from the intended commit

**Outcome:** A worktree that starts one commit behind is stopped before setup.

**Scope:** `spec.md` Solution section 6, SC-21. Creation only.

**Dependencies:** none

**Lane:** yes

**Issue:** [#397](https://github.com/muehz/agentics/issues/397)

### Task 28: Check a new worktree's starting commit

- [x] Complete task-28

**ID:** task-28 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-21

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/git.md`
- Modify: `.github/evals/skills/subjects/git.md`
- Modify: `skills/git/references/worktrees.md`
- Modify: `THIRD_PARTY_NOTICES.md`

**Acceptance Criteria:**

- New cases are written before the text changes and fit the bank: `happy` and `adversarial` hold 14 cases each, so extend a worktree case or use `edge`, which holds 12.
- The intended start is recorded before creation and compared before setup, on both creation paths, with the result table from `spec.md` Solution section 6.
- A named start still uses Git, must exist locally, and nothing is fetched. `execute`'s exact-base check is unchanged.
- The notices record the Superpowers 7.1 source with its revision if wording or structure is adapted. Otherwise that file is not changed.

**Steps:**

<details>
<summary>Steps 1-4: cases, comparison, disposable repository proof</summary>

1. **Write the cases.** A native worktree one commit behind, stop with both commits. Exact match, continue. A named `origin/main`, created with Git and continued. A descendant, named as one. Diverged, both checkouts unchanged.
2. **Write the comparison** with `git merge-base --is-ancestor` in Bash and PowerShell, between creation and "Run Project Setup". Step 1 no longer skips straight to setup.
3. **Prove the commands.** In a disposable repository, create worktrees at the same, an older, a newer and a diverged commit. Expected: same, behind, descendant, diverged, and `git status` unchanged in both checkouts. Run the PowerShell form in CI or on a host that has it, or record it as not run.
4. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 29: Evaluate the starting-commit check

- [x] Complete task-29

**ID:** task-29 **Dependencies:** task-28 **Parallel group:** B **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-21, `spec.md` SC-24, `spec.md` SC-25

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/git/references/worktrees.md`

**Acceptance Criteria:**

- `npm run plugin:validate` exits 0 on the finished slice, and every changed skill file is within its size limit.
- The authorization request lists each run for `git`: command, cases, subject and grader model, number of sessions, and both arms. No paid run starts before the user says yes to that list.
- After a yes, every new case passes on the changed skill, and no assertion that passes at `3542c6d` fails without an explanation in the pull request.
- The pull request stays a draft until the authorized results are in its `## Verification`, with the tool, model, revision and both arms. Cases that could not run are listed as not run.

**Steps:**

<details>
<summary>Steps 1-5: check, ask for authorization, run both arms, report</summary>

1. **Free checks.** Run: `npm run plugin:validate` Expected: exit 0 with no failed domain. Fix what it reports before going on.
2. **Baseline.** Run: `mkdir -p .github/evals/runs/wave-1/baseline && git archive 3542c6d skills | tar -x -C .github/evals/runs/wave-1/baseline` Expected: exit 0, and `skills/<name>/SKILL.md` exists there for each skill in this slice. The folder is ignored by Git.
3. **Ask.** The subagent returns the exact list of paid runs for this pull request and stops. The orchestrating session shows it to the user and waits. After a yes, that session does the paid steps below on this machine.
4. **Run.** For each skill, run: `node .github/tools/src/evals/cli/main.ts cycle --skill <name> --baseline <absolute baseline path> --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out .github/evals/runs/wave-1/s6/<name>` Expected: exit 0, and `evals report --results` on that folder shows every new case passing on the changed skill.
5. **Revise at most twice.** The bank stays frozen. Keep a revision only when it beats the baseline, and record a bank defect separately from a skill defect. A revision needs its own authorized rerun.

</details>

## S7

**Title:** Worktree removal protects ignored work

**Outcome:** An ignored handoff survives removal and prune until the user decides.

**Scope:** `spec.md` Solution section 7, SC-22. Removal only.

**Dependencies:** S6 (shared git bank)

**Issue:** [#398](https://github.com/muehz/agentics/issues/398)

### Task 30: Write the ignored-file cases

- [ ] Complete task-30

**ID:** task-30 **Dependencies:** task-29 **Parallel group:** D **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-22

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/git.md`
- Modify: `.github/evals/skills/subjects/git.md`
- Create: `.github/tools/src/evals/fixtures/git/ignored-files/workspace.json`
- Create: `.github/tools/src/evals/fixtures/git/ignored-files/files/README.md`
- Create: `.github/tools/src/evals/fixtures/git/ignored-files/files/.gitignore`
- Modify: `.github/evals/workspace/git.md`
- Modify: `.github/evals/workspace/README.md`

**Acceptance Criteria:**

- The cases cover every clause of SC-22 within the category limits.
- The workspace case `ignored-files` has the skill add a worktree, leave an ignored handoff and a build folder in it, and then remove it. It asserts that the handoff still exists and that no file content was printed.

**Steps:**

<details>
<summary>Steps 1-4: bank cases, workspace case</summary>

1. **Write the bank cases.** A handoff blocks removal and prune. A handoff created after the audit still blocks. Build output alone does not. `.env` is shown by path and does not block. A failed listing keeps the worktree.
2. **Write the workspace case** and its coverage row.
3. Run: `node .github/tools/src/evals/cli/main.ts audit --skill git` Expected: the new cases print with their turns, and no served text states an expected answer.
4. Run: `node .github/tools/src/evals/cli/main.ts check` Expected: exit 0 and no failure lines.

</details>

### Task 31: Show ignored files before a worktree is removed

- [ ] Complete task-31

**ID:** task-31 **Dependencies:** task-30 **Parallel group:** E **Tier:** Standard **Role:** outcome **Packet review:** yes — guards against losing the only copy **Covers:** `spec.md` SC-22

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/git/references/worktrees-cleanup.md`
- Modify: `THIRD_PARTY_NOTICES.md`

**Acceptance Criteria:**

- Direct removal, prune, and removal of a discarded worktree list ignored files by path, and list them again immediately before the removal.
- The three groups and their effects match `spec.md` Solution section 7. One question covers all known local work in a worktree.
- Nothing is force-removed, staged or deleted from a branch as a result.
- The notices record the Superpowers 7.1 source with its revision if wording or structure is adapted. Otherwise that file is not changed.

**Steps:**

<details>
<summary>Steps 1-4: listing, three groups, disposable repository proof</summary>

1. **Add the listing** in Bash and PowerShell with `git status --ignored` in its machine-readable form, safe for paths with spaces. Run the PowerShell form in CI or on a host that has it, or record it as not run.
2. **Put it in** Removal, the discard steps, and prune steps 1, 3 and 4.
3. **Prove the commands.** In a disposable repository with an ignored handoff, a build folder and `.env`. Expected: three paths listed, no content, and a late handoff caught by the second listing.
4. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 32: Evaluate ignored-file handling

- [ ] Complete task-32

**ID:** task-32 **Dependencies:** task-31 **Parallel group:** F **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-22, `spec.md` SC-24, `spec.md` SC-25

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/git/references/worktrees-cleanup.md`

**Acceptance Criteria:**

- `npm run plugin:validate` exits 0 on the finished slice, and every changed skill file is within its size limit.
- The authorization request lists each run for `git`: command, cases, subject and grader model, number of sessions, and both arms. No paid run starts before the user says yes to that list.
- After a yes, every new case passes on the changed skill, and no assertion that passes at `3542c6d` fails without an explanation in the pull request.
- The pull request stays a draft until the authorized results are in its `## Verification`, with the tool, model, revision and both arms. Cases that could not run are listed as not run.

**Steps:**

<details>
<summary>Steps 1-6: check, ask for authorization, run both arms, report</summary>

1. **Free checks.** Run: `npm run plugin:validate` Expected: exit 0 with no failed domain. Fix what it reports before going on.
2. **Baseline.** Run: `mkdir -p .github/evals/runs/wave-1/baseline && git archive 3542c6d skills | tar -x -C .github/evals/runs/wave-1/baseline` Expected: exit 0, and `skills/<name>/SKILL.md` exists there for each skill in this slice. The folder is ignored by Git.
3. **Ask.** The subagent returns the exact list of paid runs for this pull request and stops. The orchestrating session shows it to the user and waits. After a yes, that session does the paid steps below on this machine.
4. **Run.** For each skill, run: `node .github/tools/src/evals/cli/main.ts cycle --skill <name> --baseline <absolute baseline path> --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out .github/evals/runs/wave-1/s7/<name>` Expected: exit 0, and `evals report --results` on that folder shows every new case passing on the changed skill.
5. **Workspace case.** Run: `node .github/tools/src/evals/cli/main.ts workspace --skill git --scenario ignored-files --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out .github/evals/runs/wave-1/s7/ignored-files` Expected: every assertion passes. It needs Docker in this Linux environment.
6. **Revise at most twice.** The bank stays frozen. Keep a revision only when it beats the baseline, and record a bank defect separately from a skill defect. A revision needs its own authorized rerun.

</details>

## S8

**Title:** Stack guidance puts the base layer first

**Outcome:** A schema, API and UI stack is ordered correctly, and a schema fix lands on the schema branch.

**Scope:** `spec.md` Solution section 8, SC-23, and the check of the combined tree.

**Dependencies:** S1, S2, S3, S4, S5, S6, S7 (shares the gh bank with S1, and its last task checks the combined tree)

**Issue:** [#399](https://github.com/muehz/agentics/issues/399)

### Task 33: Correct the stack order and fix placement

- [ ] Complete task-33

**ID:** task-33 **Dependencies:** task-21, task-27, task-32 **Parallel group:** R **Tier:** Light **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-23

**Target model:** `claude-sonnet-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/gh.md`
- Modify: `.github/evals/skills/subjects/gh.md`
- Modify: `skills/gh/references/stack.md`
- Modify: `THIRD_PARTY_NOTICES.md`

**Acceptance Criteria:**

- New cases are written first and go in `happy` or `adversarial`, within the limits.
- Both workflows say that the bottom layer is based on trunk and that each layer above depends on the one below, with the example trunk, schema, API, UI.
- A fix is made on the branch of the layer that owns it, whatever branch is checked out. Independent work stays out of the stack.
- `stack.md` stays at or under 30,000 bytes. The existing gh-stack notice is updated only if new text is adapted.

**Steps:**

<details>
<summary>Steps 1-4: cases, order, layer ownership</summary>

1. **Write the cases.** Schema, API and UI ordered in a new stack and from three open PRs. A schema fix while the UI branch is checked out. Independent documentation stays separate.
2. **Edit** `skills/gh/references/stack.md:78` and the order step of the existing-PR workflow at line 159, and add the ownership rule before the first place a fix is added.
3. Run: `grep -n "nothing else depends on" skills/gh/references/stack.md` Expected: no output, exit 1.
4. Run: `npm run plugin:validate:fast && npm run format:check` Expected: both exit 0.

</details>

### Task 34: Evaluate the stack change and the combined tree

- [ ] Complete task-34

**ID:** task-34 **Dependencies:** task-33 **Parallel group:** S **Tier:** Standard **Role:** outcome **Packet review:** no **Covers:** `spec.md` SC-23, `spec.md` SC-24, `spec.md` SC-25

**Target model:** `claude-opus-5-6`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `skills/gh/references/stack.md`

**Acceptance Criteria:**

- `npm run plugin:validate` exits 0 on the finished slice, and every changed skill file is within its size limit.
- The authorization request lists each run for `gh`: command, cases, subject and grader model, number of sessions, and both arms. No paid run starts before the user says yes to that list.
- After a yes, every new case passes on the changed skill, and no assertion that passes at `3542c6d` fails without an explanation in the pull request.
- With the other seven slices merged, the request also lists one run of each changed skill on the combined tree. Every bank case for SC-1 to SC-23 passes there, or the pull request names and explains the exception.
- The pull request stays a draft until the authorized results are in its `## Verification`, with the tool, model, revision and both arms. Cases that could not run are listed as not run.

**Steps:**

<details>
<summary>Steps 1-6: check, ask for authorization, run both arms, report</summary>

1. **Free checks.** Run: `npm run plugin:validate` Expected: exit 0 with no failed domain. Fix what it reports before going on.
2. **Baseline.** Run: `mkdir -p .github/evals/runs/wave-1/baseline && git archive 3542c6d skills | tar -x -C .github/evals/runs/wave-1/baseline` Expected: exit 0, and `skills/<name>/SKILL.md` exists there for each skill in this slice. The folder is ignored by Git.
3. **Ask.** The subagent returns the exact list of paid runs for this pull request and stops. The orchestrating session shows it to the user and waits. After a yes, that session does the paid steps below on this machine.
4. **Run.** For each skill, run: `node .github/tools/src/evals/cli/main.ts cycle --skill <name> --baseline <absolute baseline path> --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out .github/evals/runs/wave-1/s8/<name>` Expected: exit 0, and `evals report --results` on that folder shows every new case passing on the changed skill.
5. **Combined tree.** Run the same command for `triage`, `gate`, `review`, `git` and `routing` into `.github/evals/runs/wave-1/combined/<name>`. Expected: no case that passed in its own slice fails here.
6. **Revise at most twice.** The bank stays frozen. Keep a revision only when it beats the baseline, and record a bank defect separately from a skill defect. A revision needs its own authorized rerun.

</details>

## Dependency Graph

```mermaid
graph LR
    task-1 --> task-2
    task-2 --> task-3
    task-2 --> task-4
    task-3 --> task-5
    task-4 --> task-5
    task-5 --> task-6
    task-5 --> task-7
    task-7 --> task-8
    task-7 --> task-11
    task-6 --> task-9
    task-9 --> task-10
    task-10 --> task-11
    task-10 --> task-12
    task-11 --> task-13
    task-12 --> task-13
    task-13 --> task-14
    task-14 --> task-15
    task-8 --> task-16
    task-15 --> task-16
    task-16 --> task-17
    task-17 --> task-18
    task-18 --> task-19
    task-19 --> task-20
    task-20 --> task-21
    task-22 --> task-23
    task-5 --> task-24
    task-23 --> task-24
    task-24 --> task-25
    task-25 --> task-26
    task-26 --> task-27
    task-28 --> task-29
    task-29 --> task-30
    task-30 --> task-31
    task-31 --> task-32
    task-21 --> task-33
    task-27 --> task-33
    task-32 --> task-33
    task-33 --> task-34
```

A failed task blocks the tasks its arrows reach. The three lanes do not block each other.

## Parallel Groups

| Group | Tasks | Can run concurrently because... |
|---|---|---|
| A | task-1, task-22, task-28 | Three lanes with no shared file |
| B | task-2, task-23, task-29 | Different skills and different slices |
| C | task-3, task-4 | Triage files and a gate file |
| D | task-5, task-30 | S1 runs evaluations while S7 edits only git files |
| E | task-6, task-7, task-31 | Bank, fixture and git cleanup files are separate |
| F | task-8, task-9, task-32 | Fixture data, triage references and git evaluation are separate |
| G | task-10 | Alone: later triage tasks build on it |
| H | task-11, task-12 | Check and bot files apart from base-sync files |
| I | task-13 | Alone: touches files from both H tasks |
| J | task-14 | Alone: shares the lifecycle files |
| K | task-15 | Alone: shares `pr-mode.md` |
| L | task-16 | Alone: measures the finished slice |
| M | task-17, task-24 | Triage and routing banks apart from review and gate banks |
| N | task-18, task-25 | A new triage file apart from review files |
| O | task-19, task-26 | Triage entry files apart from review, gate and severity files |
| P | task-20, task-27 | Routing and guide files apart from a review evaluation |
| Q | task-21 | Alone: evaluates the finished slice |
| R | task-33 | Alone: waits for every other slice |
| S | task-34 | Alone: last |

## Risk Notes

| Risk | Impact | Mitigation |
|---|---|---|
| A lighter path skips isolation, inspection or verification | H | The safeguard cases in task-6 exist first. Path rules get a packet review. A failing case returns the run to the Full path. |
| The watch acts on an unsettled or replaced result | H | Two matching complete reads, a head and base check before the push, and the cases in task-17. |
| A resumed run posts or pushes twice | H | Compare the remote branch and own posts first, and stop when unsure. A duplicate post is reported to the user and not deleted. |
| The free checks pass while a model ignores the text | M | They prove structure only. Each pull request stays a draft until the authorized runs compare both versions. |
| The unchanged skill already passes a new case | M | The baseline arm shows it. Such a case is reported as no evidence for the change and is not counted. |
| A full entry file pushes safety text out | M | Trim duplicates only, keep gate and authorization text, and let the whole bank show a regression. |
| Two open branches edit `.github/evals/workspace/README.md` | L | S2, S3 and S7 each add their own rows. The later branch merges the base and keeps both. |
| Each lane's first merge adds `plan.md` with different ticks | L | Git reports an add/add conflict when the next lane merges `main`. Keep every tick from both sides and all `## Divergences` entries. |
| Docker stays unavailable | M | The bank and measured runs still run. The three workspace cases are listed as not run and the user decides whether to merge. |

## Standing orders

1. Keep evaluation runs and raw results on this machine or in a local container.
2. Start no paid provider evaluation without the user's separate, explicit authorization.
3. Never read or modify a holdout file.
4. Never rewrite recorded evaluation evidence.
5. Keep #391 and its unfinished children open until their acceptance criteria are met on `main`.
6. Keep links to private coordination threads out of commits, pull requests and issues.
7. Leave the two earlier interrupted Wave 1 checkouts untouched.

## Divergences

### D1: additions to the PR state read

2027-01-01. Affects task-1 to task-4 and task-18. The packet review of task-2 found PR states that `spec.md` Solution
section 1 does not cover. These additions fill the gaps and reverse no decision.

- **Source.** The read uses `gh api`, with `--hostname` off `github.com`, because the GitHub MCP check-run tool has no
  filter for all attempts. Check runs are always listed with `filter=all`.
- **Joining.** An Actions job also appears as a check run. Link the two through the run ID in the check run's
  `details_url`, or through `check_suite.id`, and count the job once. The workflow is the run's `workflow_id`, never its
  name. The event comes from the run. Matrix values exist only inside the job name.
- **Joining, as built.** `check_suite.id` is used only when `details_url` is empty. GitHub attached check runs created by
  a workflow step to an unrelated workflow's suite, so those entries count as another app's check run.
- **Ties and gaps, as built.** Commit statuses that tie on the newest time are ordered by the higher ID. A job whose run
  is not listed is `uncertain`. A thread with more than 100 comments makes the read incomplete.
- **Checks only, as built.** A caller that needs only checks skips the review reads. `gh`'s check summary and triage do
  this, so a missing review page no longer affects them. The watch runs the whole read.
- **Retry, as built.** The read runs at most twice, after a changed head or after any other failure. A rate limit
  or an overlong thread gets no second run.
- **No checks.** A PR with no checks, runs or statuses is reported as having none. It is not clean.
- **Needs the user.** An `uncertain` check is a needs-you item in the rollup. A `pending` entry keeps its raw `status`, so
  a run that waits for approval is not called running.
- **Newest run.** Order the runs of one workflow and event by `run_started_at`, then by the higher run ID. A rerun moves
  `run_started_at` but not `created_at`, and run numbers can be out of order. The latest attempt is the highest
  `run_attempt`. A job's start time never decides it.
- **Newest check run of another app.** An unfinished entry with no start time is the newest. Entries with equal start
  times are all kept as separate checks.
- **The run itself.** An unfinished newest run is `pending`, even when every listed job has passed. A finished newest run
  with no jobs is `completed` with the run's own conclusion. The run is an entry of its own and never changes the state
  of its completed jobs, so a failed job in an unfinished run still counts as a failure.
- **Clean.** Only `success`, `neutral` and `skipped` are clean, for every check and every finished run. Anything else,
  such as `stale`, is named.
- **Ambiguous attempt.** A job whose `run_attempt` differs from its run's is `uncertain`. It means a rerun started during
  the read. Check this before the state table.
- **Conclusions.** The read returns each check's raw conclusion with its state, and the caller decides what fails. `gh`
  reports `failure`, `timed_out`, `startup_failure` and `action_required`, and commit statuses of `failure` or `error`.
  Triage keeps repairing `failure` and `timed_out`, and lists the other two as needing the user. `cancelled` is named and
  is neither failing nor clean.
- **Reviews.** Reviews, review requests and threads are only collected here, each with its account, commit and time. The
  watch decides which are current.
- **Reporting a failure.** Record the PR's title, state and base, and each check's name, ID and URL. A failing commit
  status is quoted by its description and target URL. A run with no jobs is quoted by its conclusion and URL.
- **Other places in `gh`.** `skills/gh/references/github-mcp-toolsets.md` also recommends the old check read, so task-2
  changes that row too.
- **Cases (task-1).** The existing case `GH-H1` requires the GitHub MCP for this read, so its assertion changes with the
  contract. New cases also cover a running replacement, equal names from two workflows and from two events, an ambiguous
  attempt, an unfinished run whose listed jobs passed, and a head that moves once or twice.
- **Changed head.** Read once more from the start. A second change makes the read incomplete.
- **Partial read.** Replaced by "Checks only, as built".
- **Evidence.** In this repository runs 51726306881 (number 669, cancelled) and 51726307127 (number 668, passed) were
  created in the same second. Run 52425777102 kept its `created_at` after its rerun. Commit `6c0ed9b` lists 40 check runs
  by default and 72 with `filter=all`, and that run lists 32 and 64 jobs. In `cli/cli`, runs 53131220347
  (`action_required`) and 48474408068 (`startup_failure`) finished with no jobs.

### D2: this session runs the lanes

2027-01-01. Affects S4 and S6. The user told this session to begin execution. It therefore gives these two slices to
agents in their own checkouts, instead of printing launch commands for the user. Each slice keeps its own branch, review
and pull request.

## Documentation impact

| Doc | Affected by | Change needed |
|---|---|---|
| `docs/guide/02-routing.md` | task-20 | How to ask for a watch and what it authorizes |
| `docs/guide/06-ship.md` | task-20 | One watch example |
| `docs/guide/09-recipes-and-pitfalls.md` | task-20 | Watch in the PR recipe |
| `docs/guide/05-verify.md` | task-26 | The two optional review lanes |
| `.github/evals/workspace/README.md` | task-7, task-8, task-17, task-30 | New cases and the measured runs |
| `THIRD_PARTY_NOTICES.md` | task-28, task-31, task-33 | Only where upstream wording or structure is adapted |

---

## Acceptance Criteria

- SC-1 to SC-25 in `spec.md` hold. Each slice shows its own, and task-34 repeats the bank cases on the combined tree.
- `npm run plugin:validate` exits 0 on every pull request.
- Ordinary PR triage, gate's check-back timing and `execute`'s base check behave as before.
- Each pull request names the issue it closes, and #391 stays open.

## Constraints

- **Implementation targets:** Planned on Claude Code with driver `claude-opus-5-6`. Its effort is unknown, so each target
  uses the documented base effort, medium. Standard is the driver and Light is one position down.
- **Model cap (user, 2027-01-01):** No Fable, and nothing above Opus 5.6, for implementers and reviewers. Deep tasks
  therefore run on Opus, and reviewers on Opus at high effort.
- **Performance:** Task-16 must show no count above the baseline. Elapsed time is recorded and is not a pass condition.
- **Compatibility:** Existing triage, review, git and gh commands keep their arguments and meaning.
- **Dependencies:** Node 26.13.1, `gh` 2.108.0, `jq` 1.8.1, Claude Code 2.1.358 and Docker 29.10.2, as installed here on
  2027-01-01. The container tag `node:26-bookworm` can move, so each result records the image digest. Both arms of a
  comparison use the same versions. No new package.
- **Non-goals:** Stamping `.github/evals/skills.yaml`, which only a maintainer does, and editing plugin version fields.
- **Verification stop:** The authorized runs of task-5, task-16, task-21, task-23, task-27, task-29, task-32 and task-34.
  When their cases pass, verification ends.
- **Optional confidence work:** One live watch per available host, run by the user from the checklist in task-21.
- **User-environment effects:** Paid model usage on the user's Claude login, only after authorization. Local headless
  sessions in disposable repositories. Docker Desktop's WSL integration, which the user turns on. No installed plugin,
  profile or global setting changes.

### D3: the current-result rule is also stated in triage and gate

2027-01-02. Affects task-3 and task-4. `spec.md` says that triage keeps no copy of the read, and task-4 says the same of
gate. In evaluation, the conversations that failed current-check cases never opened `pr-state.md`. Triage's `SKILL.md`
and gate's `watch.md` now state the short rule and link to the read, which still decides every case.

### D4: evaluation accepted without a second run

2027-01-02. Affects task-5, task-23 and task-29. Some new cases failed in the one authorized run of each bank. The
causes were fixed afterwards where the skill was at fault, and GI-E13c fails because of its fixture. The user accepted
the results and declined another run. Each pull request lists the failed cases and says which fixes were not evaluated.

### D5: a worktree from a named remote start tracks no remote

2027-01-02. Affects task-28. Git now receives the recorded commit instead of a name such as `origin/main`, so the new
branch does not track that remote branch, except for a fork remote-tracking start, where the skill creates the branch at
the recorded commit and sets upstream tracking (`git branch --set-upstream-to`) before `git worktree add`, failing
closed (removing the new ref via `git update-ref -d` and creating no worktree) if tracking cannot be recorded so later
runs still recognize fork code. The skill tells the user.
