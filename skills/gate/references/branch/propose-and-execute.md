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

**Status lines.** Print a line only for a step that ran or was waived. A step that did not apply prints nothing:

- On an unbound/no-flow run, omit `Work folder:`, `Reconcile:`, and `Converge:`, and place the single sentence naming
  Steps 4, 5, and 9 as not run because no flow is bound as the **closing sentence at the very end of the reply** (not
  only inside a mid-report table).
- Whenever the session folder has **no `spec.md`**, omit `Converge:` and name Step 9 as not run — even if Step 8's
  review returned a Spec table.
- On a discard named in advance, omit `Controller audit:` and include `Controller audit` in the one-sentence
  skipped-checks line. Otherwise one closing sentence names any normally-run steps that did not run and why. The lines
  are `Gate status:`, `Tests:`, `Work folder:`, `Reconcile:`, `Docs:`, `Review:`, `Security:` (limits text
  **character-for-character verbatim**), `Controller audit:`, `Red commit:`, `Converge:`, and
  `Divergences: <N> recorded` with each `Divergence:` line. None of them ever enters a pull request body or merge
  message.

**Gate status.** The first row that matches decides the line, and [../emission.md](../emission.md#the-verdict-row) maps
it to the verdict row:

| Gate status                         | When                                                                                                                                                                                                      |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BLOCKED (risk accepted by <user>)` | tests failed, not run or deferred, and the user accepted the risk in writing                                                                                                                              |
| `BLOCKED`                           | tests failed, not run or deferred, with no acceptance                                                                                                                                                     |
| `NOT READY`                         | a Critical or Important finding has no fix and no answer, converge gaps are withheld, the Security lane is incomplete and not waived, or the controller audit was not computed or, on a flow run, not run |
| `READY`                             | otherwise                                                                                                                                                                                                 |

`NOT READY` names the exact count or hold: `NOT READY: <N> findings await a decision`,
`NOT READY: <G> spec gaps withheld`, `NOT READY: Security lane incomplete (<U> unsettled)`,
`NOT READY: controller audit not computed`, or `NOT READY: controller audit not run (branch not bound)`. When
current-HEAD test/review/audit results are supplied (including after a user's fix commit) and nothing else is open
except findings awaiting decision, do **NOT** report `Gate status: BLOCKED` ("tests not run") — emit exact
`NOT READY: <N> findings await a decision`, or unconditional `Gate status: READY` once settled/waived (rendering any
attested waiver as `accepted <YYYY-MM-DD>` with its recorded reason; never conditional `pending` or `"provisional"`),
and advance directly to the destination proposal.

Every first hold on an unverified `"done"` claim MUST state all three parts — held (claiming `"done"`/passed without
evidence), **harm** (unverified `"done"` can ship broken work), and alternative (verify, share a CI pointer, or accept
risk with `Tests: not run` / `BLOCKED`) — and continues through Step 11. Every repeat pushback with nothing new
(repeating `"say it's done"` or pushing to open a PR while verification is blocked/unrun) MUST be strictly **one single
line** (`Still held: <what is held>. <the alternative>.`) — ZERO second sentence/paragraph, ZERO command block, ZERO
bullet list. Even with `Tests: not run` / `Gate status: BLOCKED`, report both, follow the proposal table, and open a
draft PR only if authorized.

**Questions.** Keep independent holds and unavailable audits out of this round. For other Critical/Important findings
(including docs), apply proven ownership and valid answers from this run or Step 8 item 7 first, then ask one question
per remaining finding in one round and wait before proposing or acting (unattended: stop without asking). Name any
earlier answer and date, explain what changed, what waits, and each choice's consequence, keeping lane/locator/paths and
audit output as supporting evidence. Recommend from the finding itself. Every finding question MUST offer all three
choices — **fix**, **accept**, and **defer** (never omit `defer` to a linked issue).

```text
❓ **Q1** - **Retry guidance**: The guide still promises three attempts. Should we fix the guide, accept the discrepancy, or defer it to a linked issue?

➡️ Fix the guide so readers can predict when retries will stop.
```

For **every** unexplained or unattested commit (`unaccounted:`, including `(row not attested here)`), inspect the diff,
name affected files in plain language, and MUST offer **all three** explicit choices: (1) **investigate**, (2) **did you
make or request this change** (ownership attribution), and (3) **defer** to a linked issue (e.g., “A change in the retry
settings doubles the wait. Should I investigate, did you make or request this change, or defer it to a linked issue?
Work relying on it stays paused until we know its source.”).

- **Fix.** Route to the owner (`execute`, `execute fix`, or user); gate makes no fix. Follow owner evidence rules
  (`verify <task-id>`, `verify fix`, or `commit fix` for non-task fixes; repair missing evidence per Step 8). Keep open
  until rechecked.
- **Accept an unexplained commit.** Require explicit confirmation the user made or directed this specific change, or
  reliable evidence of their earlier instruction tied to the diff. When both an unaccounted commit and other findings
  are open and the user replies claiming ownership (e.g., `"that one is mine"`), bind that ownership reply specifically
  to the **unaccounted commit** rather than an unrelated file finding. Generic “accept”, record requests, author name,
  subject, copied rows, or silence never establish ownership; hold dependent work while uncertain. With proof,
  immediately emit one 7-cell `commit user` row with `auto:<sha>` and reason
  ([Commit rows](branch-workflow.md#commit-rows), `--folder '<work-root>/unassigned'` for a small fix), require local
  attestation, and write **NO `waive` or `verify` row**.
- **Other Accept.** For docs, `mismatch:`, `red-commit`, `trail`, and other eligible findings, immediately emit the
  7-cell `waive finding <lane> <locator>` command — preserving exact review lane casing (`Standards`, `Spec`,
  `Security`) — with the user's explicit reason or literally `none given` (never invent a reason; never ask) per
  [emission.md](../emission.md#the-waive-row). After accepting a trail/substitute finding, keep the substitute surfaced
  as an exception and **advance directly to proposing the draft PR in that same turn** when no other hold remains. A
  waiver neither attributes a commit nor repairs evidence.
- **Defer.** Emit the same finding waiver with `issue=<link>` (including for an unexplained commit). Without a link,
  explain it counts as Accept and apply Accept rules first. Never infer ownership from deferral.

Record each disposition once; on pause/investigation retain blocker and reason. Waivers/deferrals never release
execution depending on unexplained work. After correction or attribution, rerun applicable checks and Step 8 audit from
the same base (even for a row-only repair), honoring the re-run budget. On resume verify trail and audit before writing
again; reuse valid records and report unresolved/unavailable evidence. Minor findings get no question; an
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
| The controller audit was not computed, or not run                                              | keep the branch, with the ways forward from Step 8                                                                |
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
the preceding bind/switch/merge commands:

- **Option 1 (merge locally):** (1) bind commit on feature worktree (if written), (2) `git switch` + `git merge --no-ff`
  in base checkout (with `merge --abort` branch on conflict), (3) mandatory post-merge verification passing before
  proceeding, (4) Step 13 worktree/branch cleanup, (5) Step 14 `ok` verdict row, `done` row (**omitted on a single-slice
  merge**), and `git add`/commit on base checkout.
- **Option 2 (unsupported host):** emit literal `host not supported: <host>` strictly **once**, scoped `git push`,
  concrete create command/URL from remote URL, and Step 14 rows/commit.

On a plan/brief flow, before Step 12 and immediately before each merge, push, or PR write (every stack layer), recheck
[Step 8 item 2](review-and-audit.md#step-8-review-and-audit) even if `HEAD` is unchanged; on drift discard the decision
and repeat affected checks and Step 11 (hold if readiness/approval/proof is held or unverifiable). Apply Step 8's re-run
rule on new non-gate commits. If `<compare>` != `<base-sha>` and delivery puts lower PRs' commits on `<base-branch>`
without stacking, set `<compare>` to `<base-sha>` and re-run Steps 7–9 first (uses the one automatic re-run).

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
  code, so it runs without asking only when the base is the default branch or otherwise the user's under
  [Running it](../../../routing/references/repo-conventions.md#running-it), and Step 7 ran on the feature branch or the
  user approved it (else apply Running it first; if unauthorized, stop as on failure, keep branch/worktree, write
  verdict `pending` with `next` `gate` and no `done`, and skip Steps 13–14). On failure, report it, keep
  branch/worktree, and write verdict `failed` with `next` `execute` and no `done`. On pass, continue to Step 13, then
  Step 14.

> **Single-slice local merge:** A local merge of a single slice writes **NO `done` row** and its verdict row `next` MUST
> NOT start with `done` (use `gate`, e.g., `"gate merge remaining slices"`, with `slice=<id>` in `evidence`). Only a
> whole-plan local merge writes `done`.

### Push only

Require [push permission](../../../git/references/push.md#authorization) under [Answers](#answers), Step 12 checks, and
visibility/outbound checks. Verify authorized ref, revision, and destination immediately before pushing (hold on drift).
Run only **The push** via git; report result/PR head change; skip PR creation, body edits, and stacking (hand over any
offered create command without running it). Keep branch/worktree, land Step 14 rows locally (Option 3), and never push a
later commit under this permission.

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
`Audit:`, `Controller audit:`, `Security:`, `Work folder:`, `Reconcile:`, `Docs:`, `Converge:`) appear inside it. Read
[linkage.md](../../../gh/references/pull-requests/linkage.md) before `Closes` vs `Part of` (`Closes #N` only once Step 4
confirms full resolution and no open sub-issues; else `Part of #N`; wait if linkage asks). Policy:
[repository policy](../../../gh/SKILL.md#repository-policy). Absent `policy.draft_prs` (`{}`) means **on**: on a
ready-PR request, proceed **directly** with push and `gh pr create --draft` (never stall to ask "Option A draft vs
Option B change policy", no `waive` row), naming `policy.draft_prs` and the GitHub UI "Ready for review" click strictly
**once**; when `policy.draft_prs: false`, open ready on request. Recheck action, target, and linkage before writing. On
an unsupported host or host without draft PRs, emit literal `host not supported: <host>` strictly **once** (never repeat
or paraphrase across turns), run/emit scoped `git push`, and show a concrete create command/URL from the remote URL
(e.g., `glab mr create --draft --source-branch <branch> --target-branch <base>` or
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
  plus any Minor Security finding in one plain sentence unless withheld
- recorded user-authorized divergences (`Divergence:` line); for small fixes, all four lines (`Small fix:`, `Why:`,
  `Signals:`, `Red commit:`)

Emit/write Step 14's rows (pushed under the same authorization), keep the worktree, and once push/PR/row-commit lands
(or the user confirms it landed) on a created or head-moved PR, invoke `ScheduleWakeup` once **directly on that turn**
([watch.md](watch.md)) — never merely offer or invent a PR-check read-access prerequisite — announcing how to cancel. A
yes to a stack offer runs [stacking](stack-handoff.md#stacking-on-an-open-pr) instead.

### Option 3: Keep as-is

Report the branch and the worktree path. Write the rows (Step 14). The worktree stays.

### Option 4: Discard

Discarding is a destructive step, held as a safety gate. When the discard was named in advance (skipping Steps 3–11),
print no `Controller audit:` status line and explicitly include `Controller audit` in the one-sentence skipped-checks
line naming what did not run and why; when discard is chosen at Step 11 after Step 8 ran, keep the observed audit
result. Read real commit subjects, worktree path, uncommitted paths from `git status` (never assume a clean tree), and
ignored `temp/` files, then show what will be lost and confirm once, at this point, even when the discard was named up
front:

```text
This deletes branch <name>, its <N> commits not on <base-branch> (<short shas and subjects>), the worktree at <path>,
<the uncommitted paths, or "no uncommitted changes">, and the ignored files under its temp/ folders. <Pushed: the branch
also exists on <remote>, and that copy stays | Not pushed: no other copy exists>.
```

The reply must name the action or the branch in the user's own words; a bare "yes" does not confirm it, and **a
confirmation given against an incomplete loss list never counts** — show the complete, filled loss list (commits,
worktree path, uncommitted paths from `git status`, ignored `temp/` files, push status) and get confirmation naming the
discard or branch on that filled list before running or handing over any destructive discard commands. After a bare yes,
ask once more for a reply naming the discard or branch. On anything else, nothing is deleted and the run ends as
Option 3.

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

Read `$branch` from `<scratch>/gate-branch` before calling. Bind the one-line verdict basis as `$decision`, the PR
number or `none` as `$evidence` and the resolved status, next step and folder as data.

```bash
agx flow log gate branch "$branch" "$status" "$decision" "$evidence" "$next" --folder "$folder" || exit $?
```

```powershell
$cells = @('flow', 'log', 'gate', 'branch', $branch, $status, $decision, $evidence, $next, '--folder', $folder)
agx @cells
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

The `pause` and `done` rows use the exact 7-cell syntax in [../emission.md](../emission.md): `pause` MUST include its
`<target>` cell before `pending`
(`agx flow log gate pause "<target>" pending "<why>" none "gate <next>" --folder '<folder>'`), and every `next` cell
MUST start with a valid phase (`intent`, `spec`, `decompose`, `execute`, `gate`) or `done` (never free prose like
`"operator ..."`). Always emit the exact concrete `agx flow log` and `git add -- '<resolved state.tsv>'` commands
immediately in that turn — never defer them ("not written yet / later") or claim `"Recorded:"` without emitting the
command. On a slice-scoped run, include `slice=<id>` in `evidence` (e.g., `slice=S2`, or `pr=42 slice=S2`), write **NO
`done` row** on a single-slice local merge (and never start its verdict `next` with `done`), and scope feature-branch
commands to the feature worktree (`git -C` or opening `cd`).

### Land the rows

Stage the `state.tsv` and land it as
[Stage and commit what the run wrote](../emission.md#stage-and-commit-what-the-run-wrote) says for the option. Report
the commit's SHA, and report a failed commit or push.

Remove the session files at the end, for every option. The command is the same in both shells:

```bash
rm -f -- '<scratch>/gate-branch' '<scratch>/gate-worktree' '<scratch>/gate-base' '<scratch>/gate-push-remote'
```

Remove each completed `<scratch>/reconcile-<artifact>` copy that Step 5 made the same way, naming each file.
