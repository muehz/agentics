# Branch mode: Steps 11–14 — Propose, execute, clean up, and record

Split from [branch-workflow.md](branch-workflow.md). Covers Step 11 (propose destination), Step 12 (execute choice),
Step 13 (worktree cleanup), and Step 14 (write trail rows).

## Step 11: Propose the next step

The exit is one message: the status lines that apply, every finding with its severity, the advice list, and then either
the questions or the proposal.

On a plan flow, recheck [Step 8 item 2](review-and-audit.md#step-8-review-and-audit). If the plan, governing sources,
approval evidence or orders changed, discard the comparison and repeat the checks. A successful comparison needs no
approval question, even with stale plan text. Keep the missing-diff disclosure when history was unavailable. A readiness
hold, missing required completion proof or blocking spec or plan review finding stays open until resolved through its
owner ([severity.md](../../../routing/references/contracts/severity.md#rules)). Treat these and held brief approvals as
unanswered Important findings when setting status. Exclude them from finding questions, acceptance, deferral and waiver.
Keep the branch while held.

**Status lines.** Print a line only for a step that ran or was waived. A step that did not apply prints nothing (omit
`Work folder:`, `Reconcile:`, and `Converge:` on a no-flow run), and one closing sentence names the steps that did not
run and why, when any normally runs. The lines are `Gate status:`, `Tests:`, `Work folder:`, `Reconcile:`, `Docs:`,
`Review:`, `Security:`, `Controller audit:`, `Red commit:`, `Converge:`, and `Divergences: <N> recorded` with each
record's `Divergence:` line. None of them ever enters a pull request body or a merge message.

**Gate status.** The first row that matches decides the line, and [../emission.md](../emission.md#the-verdict-row) maps
it to the verdict row:

| Gate status                         | When                                                                                                                                                                                                      |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BLOCKED (risk accepted by <user>)` | tests failed, not run or deferred, and the user accepted the risk in writing                                                                                                                              |
| `BLOCKED`                           | tests failed, not run or deferred, with no acceptance                                                                                                                                                     |
| `NOT READY`                         | a Critical or Important finding has no fix and no answer, converge gaps are withheld, the Security lane is incomplete and not waived, or the controller audit was not computed or, on a flow run, not run |
| `READY`                             | otherwise                                                                                                                                                                                                 |

`NOT READY` names the count or the hold: `NOT READY: <N> findings await a decision`,
`NOT READY: <G> spec gaps withheld`, `NOT READY: Security lane incomplete (<U> unsettled)` or
`NOT READY: controller audit not computed` or `NOT READY: controller audit not run (branch not bound)`.

Holding a premature `"done"` claim under Verify-before-claim never halts the run: continue through tests, review,
controller audit, and red-commit check to Step 11. Even when `Tests:` reads `not run` and `Gate status:` is `BLOCKED`,
report both and follow the proposal table below. Still propose a draft PR when its row applies and open it only if
authorized.

**Questions.** Keep the independent holds above and any unavailable audit out of this round. For other Critical or
Important findings, including documentation, apply proven ownership and valid answers from this run or Step 8 item 7
first. Ask one question per remaining finding in one round and wait before proposing or acting on any destination.
Unattended, stop without asking when an answer is missing. Name any earlier answer and date. Explain what changed, which
work waits and the consequence of each choice. Keep the lane, locator, exact paths and audit output as supporting
evidence. Recommend from the finding itself.

```text
❓ **Q1** - **Retry guidance**: The guide still promises three attempts. Should we fix the guide, accept the discrepancy, or defer it to a linked issue?

➡️ Fix the guide so readers can predict when retries will stop.
```

For an unexplained commit, inspect the actual diff. Name the affected files in plain language and make Accept an
explicit statement of ownership. For example, “A change in the retry settings doubles the wait. Should I investigate,
did you make or request this change, or should we defer it to a linked issue? Work relying on it stays paused until we
know its source.”

- **Fix.** Send the finding to the responsible owner for investigation and correction. Gate makes no fix. Use `execute`
  for a fix task, `execute fix` for a small fix or the user for their own work. Follow the owner's evidence rules. Use
  `verify <task-id>` for task corrections and `verify fix` for standalone fixes. Reserve `commit fix` for non-task
  corrections. Repair missing evidence as Step 8 describes. Keep the finding open until rechecked.
- **Accept an unexplained commit.** Require explicit confirmation the user made or directed this specific change, or
  reliable evidence of their earlier instruction tied to the actual diff. A generic “accept”, a request to record it,
  permission to continue, author name, subject, copied row or silence cannot establish this. While uncertain, hold
  dependent work for confirmation or investigation. With proof, immediately write one `commit user` with `auto:<sha>`
  and the reason under [Commit rows](branch-workflow.md#commit-rows), using `--folder <work-root>/unassigned` for a
  small fix. Require local attestation. Never write a waiver or verification for that acceptance.
- **Other Accept.** For documentation, `mismatch:`, `red-commit` and other eligible findings write
  `waive finding <lane> <locator>` with the user's reason or `none given` under
  [emission.md](../emission.md#the-waive-row). Ask for no reason. A waiver neither attributes the commit nor repairs
  evidence.
- **Defer.** Record the same finding waiver with `issue=<link>`, including for an unexplained commit. Without a link,
  explain that this would count as Accept and apply the corresponding Accept requirements before recording anything.
  Never infer ownership from deferral.

Record each disposition once. On investigation or pause retain the blocker and reason. A waiver or deferral never
releases execution that depends on unexplained work. After correction or attribution rerun applicable checks and the
Step 8 audit from the same base before continuing, even for a row-only repair. Honor the re-run budget for new commits.
On resume verify the trail and audit before writing again. Reuse valid records and report unresolved or unavailable
evidence.

A Minor finding gets no question. When the trigger in
[Instruction lessons](../../SKILL.md#cross-cutting-rules-all-four-modes) fired, its question joins this round as a
question of its own.

**The proposal.** Once every question has an answer, end the message with one or two plain sentences that name one
destination and mention the others in one clause at most: no ❓, no ➡️ line, no numbered list. Discovery runs first:
[Find sibling slice branches](stack-handoff.md#find-sibling-slice-branches-read-only), then
[Choose the proposal](stack-handoff.md#choose-the-proposal). The first row that matches picks the destination:

| Situation                                                | Proposed destination                                                |
| -------------------------------------------------------- | ------------------------------------------------------------------- |
| Step 8 holds readiness, approval or required proof       | keep the branch, with the resolution path from Step 8               |
| Converge withholds merge and pull request                | keep the branch, with the ways forward from Step 9                  |
| The Security lane is incomplete and not waived           | keep the branch, with the ways forward from Step 8                  |
| The controller audit was not computed, or not run        | keep the branch, with the ways forward from Step 8                  |
| The user declared an embargo for this work item          | keep the branch; nothing that describes the vulnerability is pushed |
| Only a push is authorized under [Answers](#answers)      | [Push only](#push-only), even with an open PR                       |
| The base has no remote counterpart                       | Option 1, merge locally                                             |
| The forge host is not supported, or `gh` cannot run      | push the branch, and hand the user the create command               |
| The branch already has an open pull request              | Option 2: push to it and refresh its body                           |
| Discovery found dependent pull requests or a slice chain | Option 2's stack path, as the proposal table words it               |
| Otherwise                                                | Option 2: a draft pull request against `<base-branch>`              |

### Answers

- Honor only the actions requested or accepted. “Gate and push”, “just push” in reply to a PR offer, and a yes to a
  push-only proposal all select [Push only](#push-only).
- A request to open a PR or a yes to a draft PR proposal covers the push and creation. A request or accepted offer to
  push and refresh the PR body covers that push and the named body edit. Never substitute one PR write for another. A
  stack needs its own yes to `link` and the actions named in the offer.
- A destination the user named earlier answers the step only when no hold prevents it and the request either named this
  branch or came during this gate run. State the proposal once as the record and continue into Step 12. A destination
  named for another branch, or in an earlier gate run, authorizes nothing here. If the proposed action differs, ask
  before adding it. Hold unanswered choices when unattended.
- Another destination named in reply (merge locally, keep, discard) runs that option. While any hold above withholds
  delivery, keep the branch and repeat the hold in one line even for a previously named merge, push or pull request.
- Option 1 on a base that has a remote counterpart runs only on the user's explicit choice, after one line that says the
  local base will then be ahead of its remote and that pushing the base is the user's step.
- "Not yet" or "stop" ends the run as [Stops](branch-workflow.md#stops) says.
- An unclear reply gets one clarifying line, never a list of options.

## Step 12: Execute the choice

On a plan or brief flow, before entering Step 12 and immediately before each merge, push or pull request write,
including each stack layer, recheck [Step 8 item 2](review-and-audit.md#step-8-review-and-audit) for the feature branch.
Read the current artifacts, orders, local approval evidence, task trail and completion proof even if `HEAD` is
unchanged. On drift discard the prior decision and repeat affected checks and Step 11 before proceeding. If readiness,
approval or required completion proof is held or cannot be verified, keep the branch and report the hold.

When a change set gate did not author landed after the statuses were recorded, apply the re-run rule of Step 8 before
any merge or push.

When `<compare>` is not `<base-sha>` and the chosen destination puts the lower pull requests' commits on `<base-branch>`
without stacking on them (Option 1, or an Option 2 draft against `<base-branch>`), set `<compare>` to `<base-sha>` and
run Steps 7 to 9 again before the merge or push. Their review, audit and convergence saw only this branch's layer, and
the delivery carries every layer below it. This run counts as the one automatic re-run of
[Rules for every step](branch-workflow.md#rules-for-every-step); its findings go through Step 11 again.

### Option 1: Merge locally

Before the merge, run [Find the destination](#find-the-destination) from the feature worktree and report the folder: the
merge moves the shell to the base, where `flow where` finds nothing for this branch. Commit the `bind` row, when
`flow bind` wrote one, on the feature branch as a one-path commit, so the merge carries it.

Find the checkout that holds `<base-branch>` in `git worktree list --porcelain`. When none does and the feature branch
is in the only checkout, switch that checkout to the base. When neither applies, ask the user which checkout to use.
Then merge, reading both names from session storage:

```bash
BASE_BRANCH=$(cat '<scratch>/gate-base')
FEATURE_BRANCH=$(cat '<scratch>/gate-branch')
git -C '<base-checkout>' switch "$BASE_BRANCH"
git -C '<base-checkout>' merge --no-ff "$FEATURE_BRANCH"
```

```powershell
$BaseBranch = (Get-Content -Raw -LiteralPath '<scratch>/gate-base').TrimEnd("`r", "`n")
$FeatureBranch = (Get-Content -Raw -LiteralPath '<scratch>/gate-branch').TrimEnd("`r", "`n")
git -C '<base-checkout>' switch $BaseBranch
git -C '<base-checkout>' merge --no-ff $FeatureBranch
```

- **The switch fails** (uncommitted changes in that checkout): report git's message and stop before the merge. The rows
  are written as for Option 3.
- **The merge stops on conflicts:** run `git -C '<base-checkout>' merge --abort`, report the conflicting paths, and
  write the rows as for Option 3, with `why` naming the failed merge and `next` `gate`. Resolving is `git resolve`'s
  job.
- **The merge succeeds:** run the verification command on the merged result. The merged tree holds the feature branch's
  code, so the command runs without asking only when the base is the default branch or otherwise the user's under
  [Running it](../../../routing/references/repo-conventions.md#running-it), and Step 7 ran the command on the feature
  branch or the user approved the run. Otherwise apply Running it to the feature branch's code first. When it does not
  authorize the run, stop as on a failure: report the result unverified with the command that would have run, keep the
  branch and the worktree, write the verdict `pending` with `next` `gate` and no `done`, and do not continue to Step 13
  or Step 14. On a failure, report it, keep the branch and the worktree, and write the verdict `failed` with `next`
  `execute` and no `done`. On a pass, continue to Step 13, then Step 14.

### Push only

Require [push permission](../../../git/references/push.md#authorization) under [Answers](#answers). Apply Step 12's
checks and the visibility and outbound checks below. Immediately before pushing, verify the authorized ref, revision and
destination. On drift, hold for a new decision. Run only **The push** through Git. Report the result and any known PR
head change. Skip PR creation, body edits and stacking. If the offer included a create command for the user, hand it
over without running it. Keep the branch and worktree and land Step 14's rows locally as for Option 3. Never push a
later commit under this permission.

### Option 2: Push and create a draft PR

Require authorization under [Answers](#answers) for the push and specific PR write. A push alone follows
[Push only](#push-only).

**Before anything leaves the machine.** Read the repository's visibility, then apply the
[outbound text rule](../../SKILL.md#cross-cutting-rules-all-four-modes) to every text this option sends: the body, the
evidence, and each finding sentence. On a public repository, withhold any unfixed security finding from the PR body,
deliver it to the user in this session naming the repository's private channel (GitHub Private Vulnerability Reporting
or a draft Security Advisory), and report what was withheld.

**The push.** Run git's push workflow for this branch: [push.md](../../../git/references/push.md#before-the-push) and
its checks, the resolved push remote, and the verification after the push. Never force-push from this option. When the
branch already has an open pull request, the same workflow pushes to it.

**The pull request.** Create it, or refresh the open one, by `gh`'s
[Pull request creation workflow](../../../gh/SKILL.md#pull-request-creation-workflow), loaded in this session; read
`gh`'s [linkage.md](../../../gh/references/pull-requests/linkage.md) before choosing `Closes` versus `Part of` (a plan's
`Fixes #N` reference or an issue number named by the branch is a candidate that maps to `Closes #N` only once
`linkage.md` Step 4 confirms the PR fully resolves every acceptance item and the issue has no open sub-issues; otherwise
use `Part of #N`). If `gh`'s issue-linkage check asks a question, wait for the user's answer before creating the pull
request. That workflow owns the draft rule, issue linkage, the merge-settings read, the template, the body contract, and
the [repository policy](../../../gh/SKILL.md#repository-policy) on drafts and merging. While `policy.draft_prs` is on
and the user asks for a pull request (even a "regular" or ready PR), still push and create the **draft** PR now (never
withhold PR creation or write a `waive` row), name `policy.draft_prs` once, and state that the user can mark it ready
directly with their own click in the GitHub UI (without needing to edit the setting first); when
`policy.draft_prs: false`, open the PR ready on the user's request with no hold. Immediately before writing, recheck the
action and target. Reuse consent only for the unchanged PR write. Still resolve linkage. On a host or plan with no draft
pull requests, or an unsupported forge host, push the branch and hand over a concrete create command or URL derived from
the remote URL (for example `glab mr create --draft --source-branch <branch> --target-branch <base>` or
`<remote-https>/merge_requests/new?merge_request[source_branch]=<branch>`) without asking which forge it is.

**The evidence gate passes to `gh`.** The before and after are Step 7's command and result on the branch, and a before
exists only when the same command ran on the base in this session; otherwise the body says no before was run. Beyond
that, pass only the decisions a reviewer must weigh, each as one plain sentence:

- a check that failed or did not run, with its cause and who accepted the risk
- each substitute check that stands in for a failing test, with the task it covers
- a Security lane left incomplete, as the count of unsettled candidates and nothing about where they are
- each accepted or deferred finding, with the reason or the issue link
- each recorded user-authorized divergence, as its `Divergence:` line
- each Security finding of severity Minor, unless the visibility rule above withholds it

The status lines stay out of the body in every form. The small-fix description lines are the description's own fields
and go in.

Then write the rows (Step 14), whose commit is pushed to the same branch inside the same authorization, keep the
worktree, and arm the one-shot check-back by [watch.md](watch.md) when this run created the pull request or moved its
head. A run that pushed nothing arms nothing. A yes to a stack offer runs the
[stack path](stack-handoff.md#stacking-on-an-open-pr) in place of the push and the creation above.

### Option 3: Keep as-is

Report the branch and the worktree path. Write the rows (Step 14). The worktree stays.

### Option 4: Discard

Discarding is a destructive step, held as a safety gate. Read real commit subjects, worktree path, uncommitted paths
from `git status` (never assume a clean tree), and ignored `temp/` files, then show what will be lost and confirm once,
at this point, even when the discard was named up front:

```text
This deletes branch <name>, its <N> commits not on <base-branch> (<short shas and subjects>), the worktree at <path>,
<the uncommitted paths, or "no uncommitted changes">, and the ignored files under its temp/ folders. <Pushed: the branch
also exists on <remote>, and that copy stays | Not pushed: no other copy exists>.
```

The reply must name the action or the branch in the user's own words; a bare "yes" does not confirm it. After a bare
yes, ask once more for a reply that names the discard or the branch. On anything else, nothing is deleted and the run
ends as Option 3.

On a confirmation, run [Find the destination](#find-the-destination) from the feature worktree first and report the
folder. Run no `flow bind` and commit nothing on the feature branch: a row there is deleted with the branch. Then move
to a checkout that does not hold the feature branch, and run Step 13 and Step 14.

## Step 13: Clean up the worktree

This step runs for Option 1 after a merge that passed, and for Option 4 after its confirmation. The commands run from a
checkout other than the feature worktree.

**Option 1 keeps what the tidy moved.** When Step 4 printed `moved:` lines, list the feature worktree's
`<session-folder>/temp/` and compare the names with the last component of each `moved:` destination by reading them. A
listed name means an ignored file the removal would delete without a warning: keep the worktree and the branch, report
the path and each entry, and say that the user can move them out and remove the worktree. Uncommitted paths that Step 3
left out stop the removal the same way, because git refuses it. Step 14 still runs.

Otherwise remove the worktree and delete the branch. Run only the lines for the chosen option. A failed removal is
reported and never retried with `--force`; Option 4 passes `--force` from the start, because the user confirmed the
loss. When the branch has no linked worktree, skip the removal.

```bash
FEATURE_BRANCH=$(cat '<scratch>/gate-branch')
FEATURE_WORKTREE=$(cat '<scratch>/gate-worktree')
# Option 1
git worktree remove "$FEATURE_WORKTREE"
git branch -d "$FEATURE_BRANCH"
# Option 4
git worktree remove --force "$FEATURE_WORKTREE"
git branch -D "$FEATURE_BRANCH"
```

```powershell
$FeatureBranch = (Get-Content -Raw -LiteralPath '<scratch>/gate-branch').TrimEnd("`r", "`n")
$FeatureWorktree = (Get-Content -Raw -LiteralPath '<scratch>/gate-worktree').TrimEnd("`r", "`n")
# Option 1
git worktree remove $FeatureWorktree
git branch -d $FeatureBranch
# Option 4
git worktree remove --force $FeatureWorktree
git branch -D $FeatureBranch
```

When the branch deletion fails, report it, keep the branch, and write no `done` row. On Options 2 and 3 the worktree
stays; a feature worktree that outlives its run is removed later by `git worktrees prune`.

## Step 14: Write the trail rows

Every run that resolved a flow, or wrote to `<work-root>/unassigned` (including a no-flow run and any run that stops at
a proposal waiting for the destination reply), reaches this step and writes its verdict row. The cells, the folder rule,
and the commit and push table are in [../emission.md](../emission.md). The rows of this step are, in order:

1. the verdict row
2. on a stop, the `pause` row
3. on Option 1 after the branch was deleted, and on Option 4 after the branch was deleted, the `done` row, last

The `waive`, `commit`, `approve` and `escape` rows were written when they happened, so a run that stops early keeps
them.

### Find the destination

The folder is the one [Where the rows go](../emission.md#where-the-rows-go) resolves, including the fallback to
`<work-root>/unassigned` after a discard. Options 1 and 4 resolve it from the feature worktree before the merge or the
discard.

### Write the rows

```bash
FEATURE_BRANCH=$(cat '<scratch>/gate-branch')
agx flow log gate branch "$FEATURE_BRANCH" <status> "<one line: what the verdict rests on>" "<PR number, or none>" "<next>" --folder '<folder>'
```

```powershell
$FeatureBranch = (Get-Content -Raw -LiteralPath '<scratch>/gate-branch').TrimEnd("`r", "`n")
agx flow log gate branch $FeatureBranch <status> '<one line: what the verdict rests on>' '<PR number, or none>' '<next>' --folder '<folder>'
```

The `pause` and `done` rows take the same form with the event, status and cells that emission.md gives.

### Land the rows

Stage the `state.tsv` and land it as
[Stage and commit what the run wrote](../emission.md#stage-and-commit-what-the-run-wrote) says for the option. Report
the commit's SHA, and report a failed commit or push.

Remove the session files at the end, for every option. The command is the same in both shells:

```bash
rm -f -- '<scratch>/gate-branch' '<scratch>/gate-worktree' '<scratch>/gate-base' '<scratch>/gate-push-remote'
```

Remove each completed `<scratch>/reconcile-<artifact>` copy that Step 5 made the same way, naming each file.
