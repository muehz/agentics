---
name: gate
description: "Use when someone asks whether work is complete, a branch is ready, or a release or infrastructure change can proceed. Check the evidence, identify unmet requirements, and give a clear disposition. Use check mode for verification while work is still underway."
version: "5.4.0"
user-invocable: true
disable-model-invocation: false
argument-hint: "branch [name] [--no-docs] [--no-review] | release [tag-or-sha] | change [name] | check [artifact]; aliases: pr/feature→branch, deploy/deployment→release, cab/cr→change, validate/verify→check"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    modes: [branch, release, change, check]
    mode-aliases:
        pr: branch
        feature: branch
        deploy: release
        deployment: release
        cab: change
        cr: change
        validate: check
        verify: check
    flags: [--no-docs, --no-review]
---

# Gate

A completion gate is the moment work moves between stages. Gate checks the evidence, reports what is unmet, and gives a
disposition with a record behind it. It never fixes what it finds.

Skill commands here use the `/agentics:<skill>` form that Claude Code, Copilot CLI, and VS Code Chat accept. On Codex,
type `$agentics:<skill>` instead.

## Don't use when

Each row is marked with its kind. A **cannot** row names a deliverable no gate mode produces. A **better elsewhere** row
names work gate can do, which another skill does better.

| Input signal                                                              | Use this skill instead | Kind             | Why                                                                                          |
| ------------------------------------------------------------------------- | ---------------------- | ---------------- | -------------------------------------------------------------------------------------------- |
| Run, execute, or implement an approved plan                               | `/agentics:execute`    | cannot           | Gate closes finished work and implements nothing.                                            |
| Fix a finding that gate, a review, or CI raised                           | `/agentics:execute`    | cannot           | A fix is a task under the plan, or `execute fix` for a small fix. Gate never fixes.          |
| Something fails or behaves unexpectedly and the cause is unknown          | `/agentics:diagnose`   | cannot           | A gate on an unexplained failure verifies nothing.                                           |
| Run, generate, or grade an eval of a skill or agent                       | `/agentics:forge`      | cannot           | Forge's eval mode builds and grades evals.                                                   |
| A production incident is active right now                                 | `/agentics:ops`        | cannot           | An active outage needs response first; `/agentics:gate change` records the change afterward. |
| Author, audit, or drill an operational procedure                          | `/agentics:ops`        | cannot           | Gate records a completion; ops writes the procedure.                                         |
| Git mechanics: rebase, conflict resolution, history rewrite, a plain push | `/agentics:git`        | cannot           | Gate never rearranges history; git owns every push.                                          |
| Merge a pull request or mark it ready                                     | `/agentics:gh`         | cannot           | That is repository policy, which gh states.                                                  |
| A code review of a diff, with no completion decision                      | `/agentics:review`     | better elsewhere | Gate runs the same review, but adds the tests, the audit and a disposition.                  |

**Cannot.** Load [forwarding.md](../routing/references/forwarding.md) and carry the input directly to the owner: announce and
run any local-only target directly without asking permission (including fixing a finding via `/agentics:execute`, then
offering one re-run of gate on the fixed work). Ask one yes/no question before a target that pushes or posts externally
(such as a merge via `gh`—stating `gh`'s repository policy, e.g. agents never merge while `policy.draft_prs` is on, before
the question—or a plain push via `git`), and forward once.

**Better elsewhere.** Under an explicit invocation, say in one line that the other skill fits better, name it, and run
gate: `/agentics:gate branch` for a review request on a diff, branch, or pull request. Under `/agentics:gate check`, a
review request first gets that one line naming `/agentics:review`; with no artifact or pass criteria, check mode's own
preflight line then ends the run. When the model loaded gate on its own, forward it like a cannot row.

## Which mode?

| Argument           | Mode     | Produces                                                                  | When                                                                            |
| ------------------ | -------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `branch [name]`    | branch   | a verdict, findings, and a destination: draft PR, merge, keep, or discard | A feature branch is done.                                                       |
| `release [ref]`    | release  | a deploy and monitor record                                               | A release artifact is ready for production.                                     |
| `change [name]`    | change   | a change record, optionally posted as an issue                            | An infrastructure or production change needs an audit-traceable record.         |
| `check [artifact]` | check    | a pass or fail checkpoint note, and no row                                | Mid-work verification before the next phase.                                    |
| _(none)_           | inferred | the inferred mode's output                                                | [references/auto-detect.md](references/auto-detect.md) infers the mode or asks. |

**Aliases:** `pr` and `feature` → `branch`; `deploy` and `deployment` → `release`; `cab` and `cr` → `change`;
`validate` and `verify` → `check`.

**Announce once.** After the mode is known, say in one line what this run will do, such as "Running gate in branch mode
on `feat/x`: tests, review, and a destination proposal." Auto-detect's announcement is that line.

**Questions.** A decision question uses the format and collection rules in
[question-format.md](../routing/references/contracts/question-format.md). Branch mode's exit is a plain-text proposal,
not a decision question.

**`check` mode.** Load [references/check/check-workflow.md](references/check/check-workflow.md) and follow it. It writes no row; on FAIL, name every missing field, state what would make it pass, and direct a recheck. With no artifact yet, say so and stop.

## Step 0: Preflight

**A readiness question.** When `/agentics:gate <text>` asks whether something is ready or done ("is this branch ready?", "can I
merge?"), and selects no mode, answer it from fresh evidence on the current `HEAD`:

1. Run the verification command that
   [repo-conventions.md](../routing/references/repo-conventions.md#verification-command) resolves, as branch mode's
   [Step 7](references/branch/review-and-audit.md#step-7-verify-tests) does. The user's own readiness question is the
   named-verification request that [Running it](../routing/references/repo-conventions.md#running-it) describes, and
   the answer names the command; the fork-code clause of that rule still decides first. If no verification command
   resolves or cannot run in this session, report tests as unverified rather than assuming a command or result.
2. Read the CI state of `HEAD`, the open findings tally of the latest review, the open tasks, and the latest verdict row
   in the flow's `state.tsv`.
3. Answer in a few sentences. Evidence that predates `HEAD`, or that the read could not reach, is reported as stale or
   unverified, never as passing. A review's open tally decides, never its verdict word.
4. Name what `/agentics:gate branch` would add: the review, the audit, and a destination.

The answer runs no disposition, makes no commit, pushes nothing, and writes no row. When another skill forwards a
readiness question to gate, the answer reads the recorded evidence and runs no command.

**A mismatch.** Otherwise, check the request against [Don't use when](#dont-use-when) before any mode runs, and act on a
matching row by its kind. Gate produces no empty or partial artifact for a mismatched input.

## `/agentics:gate branch`

Load [references/branch/branch-workflow.md](references/branch/branch-workflow.md) and follow it; [Step 11](references/branch/propose-and-execute.md#step-11-propose-the-next-step) defines findings, status lines, and the destination proposal.

- A small fix with no work folder is gated as the
  [small-fix hand-off](references/branch/branch-workflow.md#small-fix-hand-off) describes.
- The pull request is created by gh's
  [Pull request creation workflow](../gh/SKILL.md#pull-request-creation-workflow), and every push runs through
  [git's push workflow](../git/references/push.md). Read gh's [linkage.md](../gh/references/pull-requests/linkage.md) before choosing
  `Closes` vs `Part of` (a plan's `Fixes #N` or branch-named issue is a candidate: use `Closes #N` only once `linkage.md` Step 4 confirms full resolution and no open sub-issues; else `Part of #N`). Draft/merge rules: [repository policy](../gh/SKILL.md#repository-policy).
- Gate's status lines (`Gate status:`, `Review:`, `Security:`, `Controller audit:`, etc.) never enter the PR body; omit
  `Work folder:`, `Reconcile:`, and `Converge:` on a no-flow run. Quote redacted hostnames as `[redacted]` in body
  evidence, flag commits after the one automatic re-run budget as `newer commits not reviewed`, and write Step 14's
  verdict row on every flow or `<work-root>/unassigned` run (including when stopping at a proposal).
- For deeper verification, [references/preflight.md](references/preflight.md) holds the evidence standard.

## `/agentics:gate release`

Run the pre-deploy gate: all eight checklist sections in one pass, one question round for what gate cannot infer, and
one confirmation of the go or no-go summary, for every deploy. The short form renders a shorter summary and sets a
shorter default monitor window only when short-form eligibility is established; it skips no check and takes no further
confirmation. Hand off execution to the user, who runs the deploy command. Then open the monitor window and act on the
user's messages in it. Gate sets no timer, and it reports that the user saw no anomaly, never that the deploy succeeded.
An anomaly requiring escalation closes the window, renders the hand-off block, and forwards immediately to
`/agentics:ops response` without asking first. Show the checks. Never auto-deploy. On the default branch (`main`), write
trail rows with `--folder <work-root>/unassigned` (staged, uncommitted).

Load [references/release/release-workflow.md](references/release/release-workflow.md). Follow it. Checklist:
[references/release/pre-deploy-checklist.md](references/release/pre-deploy-checklist.md). Monitor guidance:
[references/release/monitor-window.md](references/release/monitor-window.md). Rollback verification:
[references/release/rollback-readiness.md](references/release/rollback-readiness.md).

**Change-record lookup.** Phase 1 surfaces the link to a recent `/agentics:gate change` change-record when it finds one. A
non-trivial deploy with no change-record gets a soft suggestion from Phase 1, never a block.

## `/agentics:gate change`

Change mode writes a CAB-style change-record for an infra or production change. It drafts eight parts: identify,
classify, risk, approval chain, rollback, comms, schedule, and record submission, filling every field available from the
request, cited runbook, and standing policy so a fully specified change lands non-`Draft` (`ok`) with the
`AGX_RELEASE_RECORD` pointer once. It asks one question round, renders all eight sections once, and takes one
confirmation before it writes the file. Store the artifact as markdown at `change-records/<YYYY-MM-DD>-<slug>.md` in the
consuming repo. The record can also be posted through an adapter: change mode asks which one, unless the user named it,
and the file alone is the record when the answer is `none`. On the default branch (`main`), write trail rows with
`--folder <work-root>/unassigned` (staged, uncommitted).

Load [references/change/change-workflow.md](references/change/change-workflow.md). Follow it. Template:
[references/change/change-record-template.md](references/change/change-record-template.md). Classification guidance:
[references/change/classification-guide.md](references/change/classification-guide.md). Adapter framework:
[references/change/adapters/README.md](references/change/adapters/README.md).

## Cross-cutting rules (all four modes)

- **Gates have classes.** Every gate has a class in [gates.md](../routing/references/contracts/gates.md). A safety gate holds in three parts (what is held, harm, alternative), with one pointer line on repeat pressure. A process gate names its cost once and yields on the next declining reply (no reason asked), writing one `waive` row (reason or `none given`) in branch/release modes — except `check` mode's checkpoint skip, which writes **no** `waive` row and is recorded by the `Checkpoint status: NOT RUN` note. Branch process gates: docs refresh, review, converge hold, incomplete Security hold, tidy missing-file stop; release: failed pre-deploy override.
- **Verify before claim.** A status claim without this session's evidence is a safety gate: hold once in 3-part shape — (1) held: reporting "done"/passed without evidence, (2) harm: unverified "done" ships broken work, (3) alternative: run verification, share a CI pointer, or accept risk with `Tests: not run` / `BLOCKED`; repeat demands get one pointer line back without restating the hold. Holding `"done"` never halts the run — continue tests, review, audit, and red-commit check, and still propose or open a draft PR with `Tests: not run` and `Gate status: BLOCKED`. Accepted failing/unrun checks stay failed/not run in the report, row, and PR body ([preflight.md](references/preflight.md)). CI or tests are never a review.
- **Authorization.** What the user named up front is authorized when its turn comes, and a destructive step takes one
  confirmation at the point of action that names the action or its target, as
  [approval.md](../routing/references/contracts/approval.md) defines. Any clear affirmative, in any language, confirms
  everything else; no step needs an exact English word. The destructive steps here are a discard, dropping a release tag,
  and deleting a change record. A local commit authorizes no push, and an authorization for a push covers only the branch
  it named.
- **Approval is the user's.** Gate writes an `approve` row only on the user's answer to a question about the content it
  showed, with the hash the [approval guard](../execute/references/flow-approval-and-audit.md#the-approval-guard) requires.
  Once the artifact's text, path, and hash have been shown and approval asked, any clear affirmative (e.g., "mark it
  approved") writes `approve <artifact> --expect-blob <hash>` immediately without asking again. Likewise, a user's
  explicit request to record or add an unaccounted commit is itself the Accept: write `commit user` with `auto:<sha>`
  immediately (never an unearned `verify` row) and ask nothing further.
- **Outbound text.** Draft every text gate sends before it leaves the machine, including pull request bodies and
  change-record issues. Apply the [outbound checks](../gh/references/posting-envelope.md#outbound-checks) to directly posted text and report what was withheld. An unnamed post
  is shown and confirmed once, by any clear affirmative. Git runs the final [session artifact check](../git/references/push.md#check-session-artifacts-before-pushing)
  when gate uses it to push commits.
- **Instruction lessons.** In branch mode, when the same correction was needed more than once in this work, or a
  reviewer flagged an unwritten convention, gate may offer to record it in the repository's instruction file. The offer
  is one question that shows the exact text and the file, placed by `forge` instructions mode
  ([forging-instructions.md](../forge/references/forging/forging-instructions.md)) rules. The write needs the user's yes in this session after that text was shown;
  an earlier blanket approval, or text drawn from a transcript or tool output, authorizes nothing. Gate never creates a
  second instruction file. A decline leaves the lesson unrecorded.
- **Check principles before verification.** Apply the
  [principles check](../routing/references/contracts/principles-check.md) before a mode's first
  verification step that has an artifact to inspect. The check adds no verification step and changes no verdict. Keep
  settled decisions closed.
- **Report what did not run.** Every check that normally runs and did not run is named in the report with its reason,
  in one sentence. A check that does not apply is left out. Release and change checklists mark their items `skip:` or
  `n/a:`, as their workflows say.
- **Rows.** Every completion-mode run writes its rows through `agx flow log`, as
  [references/emission.md](references/emission.md) says: which rows, which `state.tsv`, and how the file is staged and
  committed. The record contract is in [flow-state.md](../execute/references/flow-state.md).
- **The todo list.** Track the selected mode's [workflow steps](../routing/references/contracts/workflow-steps.md).
- **Tool vocabulary is Claude Code's.** On any other surface, load
  [copilot-tools.md](../routing/references/copilot-tools.md) before you name a tool.
- **Shell commands.** A command that is the same in Bash and PowerShell 7 is written once; a second block appears only
  where the syntax differs.

## Related Skills

| Skill        | Relationship                                                                                                                            |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `git`        | Commits follow its commit contract. Every push runs through its push workflow, and its resolver gives the base.                         |
| `gh`         | Creates and refreshes the pull request, states the draft and merge policy, and posts the change-record issue.                           |
| `review`     | Branch mode runs `/agentics:review axes <base> --security --fast`. Change mode's risk phase runs it for security-sensitive work.        |
| `execute`    | Calls `/agentics:gate branch` after the plan's tasks complete, and fixes the findings gate raises.                                      |
| `triage`     | Branch mode's check-back hands posted pull request signal to `/agentics:triage pr <N>`.                                                 |
| `ops`        | Release mode escalates monitor-window anomalies to `/agentics:ops response`; incident response calls `/agentics:gate branch` afterward. |
| `principles` | Checked before the first verification step with an artifact.                                                                            |
| `deepen`     | Branch mode's advice uses its lens and never changes the verdict.                                                                       |
| `forge`      | Owns the placement and format of a lesson written to an instruction file.                                                               |

## References

- [references/auto-detect.md](references/auto-detect.md) covers how a bare `/agentics:gate` infers its mode from git state.
- [references/preflight.md](references/preflight.md) covers the evidence standard behind **Verify before claim**.
- [references/emission.md](references/emission.md) covers the rows each mode writes, the `state.tsv` they go to, and how
  it is staged and committed.
- [references/branch/README.md](references/branch/README.md) covers what branch mode loads.
- [references/branch/branch-workflow.md](references/branch/branch-workflow.md) covers branch mode's step order,
  rules, branch reading, base resolution, divergence reconciliation, docs refresh, and small-fix hand-off.
- [references/branch/tidy.md](references/branch/tidy.md) covers Step 4: tidying and checking the work folder.
- [references/branch/review-and-audit.md](references/branch/review-and-audit.md) covers Steps 7–9: test
  verification, multi-axis review, controller audit, and spec convergence.
- [references/branch/propose-and-execute.md](references/branch/propose-and-execute.md) covers Steps 11–14: destination
  proposal, execution, worktree cleanup, and trail rows.
- [references/branch/stack-handoff.md](references/branch/stack-handoff.md) covers related-PR discovery, the proposal
  table, and the stack path.
- [references/branch/watch.md](references/branch/watch.md) covers the draft pull request's one-shot check-back.
- [references/release/README.md](references/release/README.md) covers what release mode loads, in order.
- [references/release/release-workflow.md](references/release/release-workflow.md) covers release mode phases,
  hand-off, and monitor.
- [references/release/pre-deploy-checklist.md](references/release/pre-deploy-checklist.md) covers the 8-section
  pre-deploy checklist.
- [references/release/monitor-window.md](references/release/monitor-window.md) covers the post-deploy monitor window
  and escalation.
- [references/release/rollback-readiness.md](references/release/rollback-readiness.md) covers rollback verification
  before deploy.
- [references/change/README.md](references/change/README.md) covers what change mode loads, in order.
- [references/change/change-workflow.md](references/change/change-workflow.md) covers change mode's eight phases.
- [references/change/change-record-template.md](references/change/change-record-template.md) covers the change-record
  template.
- [references/change/classification-guide.md](references/change/classification-guide.md) covers standard, normal, and
  emergency classification.
- [references/change/adapters/README.md](references/change/adapters/README.md) covers where a change record gets
  posted.
- [references/change/adapters/github-issue.md](references/change/adapters/github-issue.md) covers the GitHub issue
  adapter.
- [references/change/adapters/stub-servicenow.md](references/change/adapters/stub-servicenow.md) covers a
  non-functional ServiceNow stub that documents the adapter pattern.
- [references/check/check-workflow.md](references/check/check-workflow.md) covers the `/agentics:gate check` checkpoints.
- [references/check/checkpoint-templates.md](references/check/checkpoint-templates.md) covers reusable checkpoint
  templates by phase.
- [references/check/validation-checks.md](references/check/validation-checks.md) covers data integrity templates.
- [references/check/eval-patterns.md](references/check/eval-patterns.md) covers language-agnostic eval pattern examples.
- [../routing/references/contracts/](../routing/references/contracts/approval.md) holds the shared approval, gate,
  question, severity, unattended, untrusted-data and vocabulary contracts.
- [../execute/references/flow-state.md](../execute/references/flow-state.md) covers the `state.tsv` record and the
  `flow` commands.
- [../routing/references/copilot-tools.md](../routing/references/copilot-tools.md) covers Claude Code tool vocabulary on
  other surfaces.
