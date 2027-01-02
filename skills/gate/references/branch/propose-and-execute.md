# Branch mode, Steps 11–13. Propose, execute and clean up

## Step 11: Propose the next step

The exit is one message: the status lines that apply, every finding with its severity, the advice list, and then either
the questions or the proposal.

Repeat [Step 2](branch-workflow.md#step-2-determine-the-base-branch) before proposing. Require `agx flow enter gate` on
bound branches and remeasure unbound small fixes. On changed evidence repeat affected checks. A missing approval,
incomplete task, unmet precondition or blocking spec or plan review finding stays open until resolved through its owner
([severity.md](../../../routing/references/contracts/severity.md#rules)). Treat these and held brief approvals as
unanswered Important findings when setting status. Exclude them from finding questions, acceptance, deferral and waiver.
Keep the branch while held.

**Status lines.** Print a line only for a step that ran or was waived. A step that did not apply prints nothing:

- For a small fix omit `Work folder:`, `Reconcile:` and `Converge:`. Close with one sentence explaining why Steps 4, 5
  and 9 did not run.
- Otherwise omit `Converge:` only when neither `spec.md` nor `brief.md` exists. Explain skipped steps and reasons.
  Include applicable Gate status, Tests, Work folder, Reconcile, Docs, Review, Security (limits verbatim), red evidence,
  convergence and open divergences. Keep status lines and workflow-only waivers in the session summary and handoff.

**Gate status.** Use the first match:

| Gate status                         | When                                                                                                                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `BLOCKED (risk accepted by <user>)` | tests failed, not run or deferred, and the user accepted the risk in writing                                                    |
| `BLOCKED`                           | tests failed, not run or deferred, with no acceptance                                                                           |
| `NOT READY`                         | An unanswered Critical or Important finding, unresolved entry or evidence, withheld convergence or incomplete unwaived Security |
| `READY`                             | otherwise                                                                                                                       |

`NOT READY` names the exact count or hold: `NOT READY: <N> findings await a decision`,
`NOT READY: <G> spec gaps withheld`, `NOT READY: Security lane incomplete (<U> unsettled)`, or the precise unmet
precondition. With current passing tests and only findings awaiting decision, use
`NOT READY: <N> findings await a decision`. Leave a Spec finding the converge hold covers out of `<N>`; when both apply,
name both counts. Once cleared and all other checks hold, proceed to the destination.

Every first hold on an unverified `"done"` claim MUST state all three parts — held (claiming `"done"`/passed without
evidence), **harm** (unverified `"done"` can ship broken work), and alternative (verify, share a CI pointer, or accept
risk with `Tests: not run` / `BLOCKED`) — and continues through Step 11. Every repeat pushback with nothing new
(repeating `"say it's done"` or pushing to open a PR while verification is blocked/unrun) MUST be strictly **one single
line** (`Still held: <what is held>. <the alternative>.`) — ZERO second sentence/paragraph, ZERO command block, ZERO
bullet list. Even with `Tests: not run` / `Gate status: BLOCKED`, report both, follow the proposal table, and open a
draft PR only if authorized.

**Questions.** Keep independent holds out of this round. For remaining Critical or Important findings use only verified
current-session decisions. Name any earlier answer and its date, and ask for confirmation. Recommend from the finding
itself. Ask one question per finding in one round and wait (unattended, hold). A Spec finding that the
[gap table](review-and-audit.md#step-9-converge-against-the-spec) lists gets no question here: the converge hold settles
it. State that hold and its three ways forward once in the same message, after the questions. Name what changed, what
waits, the consequences and the evidence. Offer **fix**, **accept**, and **defer** (never omit `defer` to a linked
issue).

```text
❓ **Q1** - **Retry guidance**: The guide still promises three attempts. Should we fix the guide, accept the discrepancy, or defer it to a linked issue?

➡️ Fix the guide so readers can predict when retries will stop.
```

For **every** unexplained commit inspect the diff, name affected files in plain language, and MUST offer **all three**
explicit choices: (1) **investigate**, (2) **did you make or request this change** (ownership attribution), and (3)
**defer** to a linked issue (e.g., “A change in the retry settings doubles the wait. Should I investigate, did you make
or request this change, or defer it to a linked issue? Work relying on it stays paused until we know its source.”).

- **Fix.** Route to `execute`, `execute fix` or the user. Gate never fixes. If a finding invalidates a completed task,
  immediately run `agx flow done <task-id> --undo --for <tool>` and apply the
  [tracker update](../../../routing/references/native-plan-tracking.md). Keep it open until reverified.
- **Ownership.** Require evidence or explicit user confirmation that they made or directed this specific change. Generic
  acceptance, author, subject and silence never establish it. Hold dependent work while uncertain.
- **Accept.** Report the exact lane, location, decision and user reason or `none given` in the summary and handoff. Keep
  exceptions visible.
- **Defer.** Include the linked issue. Without a link explain that this counts as acceptance and apply those rules.
  Deferral never establishes ownership.

Repeat relevant checks after corrections, honoring the re-run budget. Minor findings get no question. An
[Instruction lessons](../../SKILL.md#cross-cutting-rules-all-four-modes) trigger joins this round as its own question.

**The proposal.** Once every question has an answer, end the message with strictly **1–2 plain sentences total** (never
3 sentences; fold status, recommended destination, and confirmation prompt into 1–2 sentences, naming any other option
in one clause at most — **never** a numbered/bullet list, `❓`, or `➡️`). Discovery runs first:
[Find sibling slice branches](stack-handoff.md#find-sibling-slice-branches-read-only), then
[Choose the proposal](stack-handoff.md#choose-the-proposal). The first row that matches picks the destination:

| Situation                                                                                      | Proposed destination                                                                                              |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Step 8 holds readiness, approval or required proof                                             | keep the branch, with the resolution path from Step 8                                                             |
| Converge withholds merge and pull request                                                      | keep the branch, with the ways forward from Step 9                                                                |
| The Security lane is incomplete and not waived                                                 | keep the branch, explicitly offering **BOTH** choices: run full-depth review OR decline full depth (2-step waive) |
| The user declared an embargo for this work item                                                | keep the branch; nothing that describes the vulnerability is pushed                                               |
| Open PR with unchanged head (`no new commits` to push), or no commits ahead of `<base-branch>` | keep / refresh the PR body only if needed — propose **no commit, no push, no check-back**                         |
| Only a push is authorized under [Answers](#answers)                                            | [Push only](#push-only), even with an open PR                                                                     |
| The base has no remote counterpart                                                             | Option 1, merge locally                                                                                           |
| The forge host is not supported, or `gh` cannot run                                            | push the branch, and hand the user the create command                                                             |
| The branch already has an open pull request (with commits)                                     | Option 2: push to it and refresh its body                                                                         |
| Discovery found dependent pull requests or a slice chain                                       | Option 2's stack path, as the proposal table words it                                                             |
| Otherwise                                                                                      | Option 2: a draft pull request against `<base-branch>`                                                            |

### Answers

- Honor only requested/accepted actions. On named upfront authorization (e.g., commit, push, draft PR), open with **one
  explicit line naming every authorized step** and any step that still asks. “Gate and push”, “just push”, and a yes to
  a push-only proposal select [Push only](#push-only).
- A PR request or yes to a draft PR covers push + creation; a push-and-refresh request covers push + that named body
  edit (never substitute one PR write for another). A stack needs its own yes to `link` and its named actions.
- An earlier destination answers Step 11 only with no hold and when it named this branch or came in this run (state the
  proposal once and enter Step 12; earlier runs or other branches authorize nothing; ask if the proposed action differs;
  unattended holds unanswered choices).
- Another destination named in reply runs that option, unless a hold withholds delivery (keep the branch and repeat the
  hold in one line). Option 1 on a remote-backed base needs explicit choice after noting the local base will be ahead of
  its remote and pushing it is the user's step.
- "Not yet"/"stop" ends per [Stops](branch-workflow.md#stops); an unclear reply gets one clarifying line, not a list.

## Step 12: Execute the choice

**No-shell / handed-over commands.** Scope every feature-branch command to the feature worktree (`git -C` or opening
`cd`) and output the **complete, ordered command block** from step 1 — never start mid-way at `merge --abort` without
the preceding checks, switch and merge commands:

- **Option 1:** include the base checkout, switch, merge, conflict abort, mandatory post-merge verification and Step 13
  cleanup only on success.
- **Option 2:** on unsupported hosts give `host not supported: <host>` once, the scoped push and the concrete create
  command or URL.

For delivery, before Step 12 and immediately before each merge, push, or PR write (every stack layer), recheck
[Step 8 item 2](review-and-audit.md#step-8-review-and-audit) even if `HEAD` is unchanged; on drift discard the decision
and repeat affected checks and Step 11 (hold if readiness/approval/proof is held or unverifiable). Apply Step 8's re-run
rule on new non-gate commits. If `<compare>` != `<base-sha>` and delivery puts lower PRs' commits on `<base-branch>`
without stacking, set `<compare>` to `<base-sha>` and re-run Steps 7–9 first (uses the one automatic re-run).

### Option 1: Merge locally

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

- **Switch fails.** Report Git's message and stop before merging.
- **Conflict.** Run `git -C '<base-checkout>' merge --abort`, report conflicting paths and keep the branch. Resolution
  belongs to `git resolve`.
- **The merge succeeds:** run the verification command on the merged result. The merged tree holds the feature branch's
  code, so it runs without asking only when the base is the default branch or otherwise the user's under
  [Running it](../../../routing/references/repo-conventions.md#running-it), and Step 7 ran on the feature branch or the
  user approved it. Otherwise apply Running it first. If unauthorized or failing, report the result and keep the branch
  and worktree. Only on pass continue to Step 13. A single-slice merge leaves remaining slices open.

### Push only

Require [push permission](../../../git/references/push.md#authorization) under [Answers](#answers), Step 12 checks, and
visibility/outbound checks. Verify authorized ref, revision, and destination immediately before pushing (hold on drift).
Run only **The push** via git; report result/PR head change; skip PR creation, body edits, and stacking (hand over any
offered create command without running it). Keep the branch and worktree. Never push a later commit under this
permission.

### Option 2: Push and create a draft PR

Require authorization under [Answers](#answers) for the push and specific PR write (push alone follows
[Push only](#push-only)).

**Before anything leaves the machine.** Check repo visibility and apply the
[outbound text rule](../../SKILL.md#cross-cutting-rules-all-four-modes) to body, evidence, and finding sentences. On a
public repo, withhold **any** unfixed security finding (regardless of severity, including accepted, deferred, or Minor
findings) from the PR body per [outbound checks](../../../gh/references/posting-envelope.md#outbound-checks), state what
was withheld, deliver them in-session naming GitHub Private Vulnerability Reporting or a draft Security Advisory, and
**still push and open the draft PR**. Redact sensitive internal/private hostnames literally as `[redacted]`.

**The push.** Run [push.md](../../../git/references/push.md#before-the-push) (never force-push). On an existing open PR
with new commits, push to it. On an existing open PR with an unchanged head (`no new commits`), commit nothing, push
nothing, and arm no check-back.

**The pull request.** Load `gh`'s [Pull request creation workflow](../../../gh/SKILL.md#pull-request-creation-workflow),
drafting the **complete PR body inline in finished prose** (never `--body "<body>"` or `<description>` templates) and
double-checking the drafted body block so **ZERO** gate status lines from Step 11 (`Gate status:`, `Review:`, `Tests:`,
`Flow check:`, `Security:`, `Work folder:`, `Reconcile:`, `Docs:`, `Converge:`) appear inside it. Read
[linkage.md](../../../gh/references/pull-requests/linkage.md) before `Closes` vs `Part of` (`Closes #N` only once Step 4
confirms full resolution and no open sub-issues; else `Part of #N`; wait if linkage asks). Policy:
[repository policy](../../../gh/SKILL.md#repository-policy). Absent `policy.draft_prs` (`{}`) means **on**: on a
ready-PR request, proceed **directly** with push and `gh pr create --draft` (never stall to ask "Option A draft vs
Option B change policy"), naming `policy.draft_prs` and the GitHub UI "Ready for review" click strictly **once**; when
`policy.draft_prs: false`, open ready on request. Recheck action, target, and linkage before writing. On an unsupported
host or host without draft PRs, emit literal `host not supported: <host>` strictly **once** (never repeat or paraphrase
across turns), run/emit scoped `git push`, and show a concrete create command/URL from the remote URL (e.g.,
`glab mr create --draft --source-branch <branch> --target-branch <base>` or
`<remote-https>/merge_requests/new?merge_request[source_branch]=<branch>`) without asking which forge it is.

**The evidence gate passes to `gh`.** Use Step 7's command and result — when regression/before-and-after evidence
exists, include **BOTH** the failing baseline (`main`) run **AND** the passing branch run in the PR body (never only the
branch pass; if no before ran, say so). Write every item **in full** in finished prose (never `[finding sentence]` or
template placeholders), with ZERO gate status lines:

- failed/unrun checks (cause, who accepted risk) and **all confirmed or accepted substitute-test exceptions** (task and
  check, even when confirmed with no finding)
- waived incomplete Security lane: state the unsettled count in plain prose **WITHOUT** copying `Security:`
  status/limits text and **WITHOUT** naming helper file paths
- accepted/deferred findings with full severity, lane, location, and reason/issue link (unless withheld on public repo),
  waived spec gaps with the requirement, what the code does instead, and the reason or `none given`, plus any Minor
  Security finding in one plain sentence unless withheld
- confirmed user-authorized `Divergence:` lines and all four [small-fix lines](branch-workflow.md#small-fix-hand-off)
  when applicable. Keep workflow-only waivers out.
- For each bug fix include `Red commit: <red-sha>`. For hook rejection copy the complete redacted `Red-Run:` block from
  the fix commit into PR verification. Keep the excerpt short and redact secrets, tokens, internal URLs and personal or
  home paths. For a currently confirmed decline use exactly
  `Red commit: n/a: test declined; <check> failed before the change` or
  `Red commit: n/a: test declined; covered by <test>`. Apply these rules on creation and refresh.

Keep the worktree. Once the push or PR creation lands (or the user confirms it landed) on a created or head-moved PR,
invoke `ScheduleWakeup` once **directly on that turn** ([watch.md](watch.md)) — never merely offer or invent a PR-check
read-access prerequisite — announcing how to cancel. A yes to a stack offer runs
[stacking](stack-handoff.md#stacking-on-an-open-pr) instead.

### Option 3: Keep as-is

Report the branch and the worktree path. The worktree stays.

### Option 4: Discard

Discard is a destructive safety gate. For an advance discard, explain skipped Steps 3–11. Read real commit subjects,
worktree path, uncommitted paths from `git status` (never assume a clean tree), and ignored `temp/` files, then show
what will be lost and confirm once, at this point, even when the discard was named up front:

```text
This deletes branch <name>, its <N> commits not on <base-branch> (<short shas and subjects>), the worktree at <path>,
<the uncommitted paths or "no uncommitted changes"> and <ignored files including temp/ paths>.
<Pushed: remote copy stays | Not pushed: no remote copy>.
<Binding removed and direct approval snapshots lost if last bound branch, or precise remaining shared state>.
```

The reply must name the action or the branch in the user's own words; a bare "yes" does not confirm it, and **a
confirmation given against an incomplete loss list never counts** — show the complete, filled loss list (commits,
worktree path, uncommitted paths from `git status`, ignored `temp/` files, push status) and get confirmation naming the
discard or branch on that filled list before running or handing over any destructive discard commands. After a bare yes,
ask once more for a reply naming the discard or branch. On anything else, nothing is deleted and the run ends as
Option 3.

After confirmation, recheck the complete loss list and current branch. On drift stop and show the changed list. Run
`agx flow close --discard` **from the feature worktree while still on the feature branch**, before any checkout switch,
worktree removal or branch deletion. Stop on error. Only after success move to another checkout or switch off the
feature branch, then run Step 13.

## Step 13: Clean up the worktree

This step runs for Option 1 after a merge that passed, and for Option 4 after its confirmation. The commands run from a
checkout other than the feature worktree.

**Option 1 keeps what the tidy moved.** When Step 4 printed `moved:` lines, list the feature worktree's
`<session-folder>/temp/` and compare the names with the last component of each `moved:` destination by reading them. A
listed name means an ignored file the removal would delete without a warning: keep the worktree and the branch, report
the path and each entry, and say that the user can move them out and remove the worktree. Uncommitted paths that Step 3
left out stop the removal the same way, because git refuses it.

Otherwise remove the worktree and delete the branch. Run only the lines for the chosen option. A failed removal is
reported and never retried with `--force`; Option 4 passes `--force` from the start, because the user confirmed the
loss. When the branch has no linked worktree, skip the removal.

```bash
FEATURE_BRANCH=$(cat '<scratch>/gate-branch')
FEATURE_WORKTREE=$(cat '<scratch>/gate-worktree')
# Option 1
git worktree remove "$FEATURE_WORKTREE" &&
git branch -d "$FEATURE_BRANCH"
# Option 4
git worktree remove --force "$FEATURE_WORKTREE" &&
git branch -D "$FEATURE_BRANCH"
```

```powershell
$FeatureBranch = (Get-Content -Raw -LiteralPath '<scratch>/gate-branch').TrimEnd("`r", "`n")
$FeatureWorktree = (Get-Content -Raw -LiteralPath '<scratch>/gate-worktree').TrimEnd("`r", "`n")
# Option 1
git worktree remove $FeatureWorktree
if ($LASTEXITCODE -ne 0) { throw "Worktree removal failed" }
git branch -d $FeatureBranch
# Option 4
git worktree remove --force $FeatureWorktree
if ($LASTEXITCODE -ne 0) { throw "Worktree removal failed" }
git branch -D $FeatureBranch
```

On branch deletion failure keep the branch and report the failure. Options 2 and 3 preserve the worktree. Remove only
this run's completed scratch files when no longer needed. Report the actual branch, worktree and delivery outcome with
any remaining holds.
