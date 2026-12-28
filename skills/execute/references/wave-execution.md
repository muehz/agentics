# Execute — Wave Execution Procedures

Step 2 wave execution rules for [mode-procedures.md](mode-procedures.md).

## Step 2: Execute waves

### When the user changes the work mid-run

Read the rows in order; the first match wins:

1. A new constraint on how the work is done, in a run with a `plan.md`: append it to the register with its `order` row.
   A brief has no `plan.md` and no register, and the helper refuses its `order` row, so the constraint changes the
   approved text: send it to `intent`, which revises the brief, reviews it and asks for its approval again.
2. An exception to a repository rule for this work: a
   [user-authorized divergence](plan-divergence-and-trail.md#user-authorized-divergence).
3. The user drops a task: write its `drop` row and one for each dependent, then continue
   ([lines](run-template.md#when-the-user-drops-a-task)).
4. The user changes a task's scope, criteria, order or the task list: the change belongs to the plan's owner, so send it
   to `decompose` (`intent` for a brief). A divergence entry never replaces that. Hold only the affected tasks and their
   dependents, then resume them at Step 0 with [plan readiness](plan-readiness.md). A verified in-scope adjustment needs
   no further readiness answer.
5. Otherwise: ask one question.

### Task verification, commit evidence, and commit accounting

- **Verify each task as it returns.** Right when reading each implementer report (`DONE` or `DONE_WITH_CONCERNS`), check
  [Repeated trouble in a settled design](mode-procedures.md#repeated-trouble-in-a-settled-design): if two different
  tasks show the same workaround or escape-hatch shape (for example, recurring `as any` casts across tasks), hold
  affected tasks, let independent tasks continue, and ask **once** to forward the evidence to `deepen` before patching
  around it. Otherwise make the task commit and run its verification command yourself, as the packet's Running-it
  outcome allows ([Running it](../../routing/references/repo-conventions.md#running-it)); under
  `not authorized: <command>`, leave `verify <task-id>` pending and report the command unverified. Keep the output for
  the reviewer, with secrets redacted and the command, exit status, and task label intact. Before returning any failure
  to an implementer, check [the failure ladder](two-strike-stop.md#diagnosed-defects). Follow its evidence rule for
  failed diagnosed fixes in place of the final `auto:<sha>` below.
- **Commit evidence.** Load [flow-commands.md](flow-commands.md#commands) before writing any `agx flow log` row (exact 7
  positional arguments). Stage exactly the files the implementer changed, then commit only those files with an explicit
  pathspec under the [commit contract](../../git/references/commit.md#the-commit-contract), changing nothing in between.
  That commit is the task commit. Write `verify <task-id>` with status `pending` and evidence `auto:<sha>` at once. At
  the group verdict write the final row with `auto:<sha>`. Record `ok` only after successful controller verification
  plus either review clearance or an authorized review waiver. Keep waived verification pending and name it as
  unverified. Record `failed` on rejection. A commit that fails your own verification gets its `failed` row at once.
  Every fix commit (and any authorized `waive controller-rule` patch commit) is a **new** commit — **never**
  `git commit --amend` — and gets its own rows the same way (for a waived controller typo/patch fix, emit **BOTH**
  `commit user` with `auto:<sha>` **AND** `waive controller-rule`, then continue the **same** aggregate reviewer on the
  delta commit). One that answers an integration finding takes its verdict from the **continued same aggregate
  reviewer** (never just `"needs to re-check"`). On retry after a failed verification or review rejection, log the exact
  commit, failed, revert (`git revert --no-edit <sha>` + `revert <task-id>`), and retry SHAs in chronological order; in
  `auto`/`arena`, explicitly **re-dispatch an implementer** for the fix (never dispatch only the quality reviewer), and
  in `pair`, make ordinary corrections in-session under the failure ladder (never dispatch only the quality reviewer
  without applying the fix). Flow artifacts go in artifact-only commits. An isolated packet records its own form
  ([isolated-packets.md](isolated-packets.md)).
- **Commit cadence.** A plan run makes one task commit per task, on the feature branch, and pushes none of them. Every
  other commit of the run (a red, fix, revert, artifact-only or merge commit, or one that **Every commit has a row**
  records) comes from the rule that requires it, never from a choice of cadence. The cadence is settled for every plan:
  explain once that required failing tests, corrections and reverts stay separate. In committed storage save the plan
  and trail separately from code at each wave and run boundary and before handoff. Never stage a local work folder. Ask
  no question about cadence or records. Push, pull request creation and merge keep their own go-ahead.
- **Every commit has a row.** Use [commit accounting](flow-approval-and-audit.md#commit-accounting) at commit time. Name
  the actual commit with `auto:<sha>` even if a later commit moved HEAD. Keep rejected rounds and their failed verdicts.
  Use [commit evidence](flow-evidence.md#recovering-commit-records) for other commits. A work-folder-only save needs no
  row.

### The boundary check

For plan runs (including briefs) use this check at intake, resume, every wave end, every review-group boundary after
quality and any required integration review, and before handoff. Recheck before dispatch or dependent release if
anything changed. Hold affected tasks, dependents and completion while any step is unresolved. If you cannot bound the
impact, hold all dispatch and handoff.

1. Recheck [plan readiness](plan-readiness.md) and the dirty tree with `git status --porcelain`. Protect unrelated edits
   as at [intake](mode-procedures.md#resume-reconciliation). Run `agx flow status --folder '<plan folder>'`. If unbound,
   wait for Step 1 binding before the remaining checks.
2. Normally use the merge base of HEAD and the default branch. For a pull request stacked on another open pull request
   use the [stack-base resolver](plan-divergence-and-trail.md#the-stack-base-resolver) and its `base_oid` instead. Count
   only this layer, `git rev-list HEAD --not "$base_oid"` for a stack. Run
   `agx flow audit --folder '<plan folder>' --base "$base_oid"`. Read **all** findings and notes, even on exit zero.
   [Audit](flow-approval-and-audit.md#auditing-a-branch) covers the full range even when status lists only 20 IDs.
   Resolve short IDs against the range. Never filter just the visible sample. Exclude proven lower-layer work. Treat
   failed reads, missing bases, `not computed`, `not run`, skipped scope, ambiguous matches and unexplained
   discrepancies as unknown. Report the gap and hold until resolved.
3. For each applicable `mismatch:` explain the difference and proposed correction. Keep the diagnostic with the
   evidence. Only on the user's yes and with proof write the repair for the same event and target
   ([the commit check](flow-approval-and-audit.md#the-commit-check)). Apply
   [record recovery](flow-evidence.md#recovering-commit-records) to invalid rows and every `unaccounted:` commit. Check
   for missing task evidence even on a clean audit.
4. Compare every task and fix commit with **its own** packet's `**Files:**`, even when another packet covers the path or
   the audit is clean. Resolve scope findings and record extras once with `diverge '<task-id> files'` under
   [plan divergence](plan-divergence-and-trail.md#plan-divergence). Recording a difference never authorizes it.
5. After each repair or ownership confirmation repeat the checks against the current branch, base, trail and packets
   before continuing. Report what changed and what can proceed. Retain exact paths, versions, commit IDs, commands,
   results and records as supporting evidence available on request.

For a standalone fix, run the [standalone fix commit audit](fix-entry.md#standalone-fix-commit-audit) before handoff. It
is `agx flow audit` on the current branch's small-fix record, measured from the `base=` of its `skip chain <branch>`
row. The artifact-only trail commit needs no row. Its finding lines travel with the handoff, and `gate` raises them as
findings; no question is asked. Only a failed or misdirected audit holds the handoff: report `not computed (<reason>)`
and hold it until the audit runs on this fix's record.

### Review groups and snapshot rules

**Reviews judge a snapshot, never the live tree.** Siblings share one working tree. Hand each reviewer the list of
commits it judges, each labelled with its task, never a range and never the working tree. Prefer a verification command
scoped to the task. A repository-wide command runs after every implementer in the wave has returned, or its output is
reported as taken with sibling writes in flight. Never present output taken over a changing tree as a task's stable
result.

**Review group rules:**

- A group is a slice of a sliced plan, a wave (`wave-<N>`) of an unsliced plan, or the tasks that share a
  `**Review group:**` name. A demoted wave stays one group.
- **One quality reviewer per review group** (one per wave when each wave is its own `wave-<N>` group — NEVER per-task
  review wording and NEVER deferring a completed group's quality review to close-out). When every task of the group that
  is not stopped has a task commit that passed your verification, or a task commit and a `waive` row that waives or
  defers its verification, dispatch one fresh quality reviewer with the commit list, the verification output, those
  `waive` rows, and the packets. When a named slice or `**Review group:**` spans multiple waves, its quality review
  stays pending until the wave that completes the group, so intermediate wave pauses name it as pending rather than
  stalling. A stopped task does not hold the group: the review covers the tasks that committed and names the stopped
  task, whose dependents stay held.
- Findings name a task. Send each to that task's implementer, and continue the same reviewer with the fix commits. A fix
  round counts once on the ladder of the task it names.
- A group whose quality review carries its `waive "quality-review <group>"` row counts as cleared at that row, here and
  in **Dispatch per mode**. Its aggregate review still runs, with the waiver in place of the quality verdicts.
- **Overlap and cross-group gating.** Overlap independent tasks immediately while dependent tasks wait. A task in
  another group that depends on this group is held until this group has cleared its quality review and any integration
  review it triggered, and its **boundary check** found no unaccounted commit and no unrecorded scope change — then
  **release it automatically** (never demand a plan edit to add a manual `Dependencies:` line). A task whose
  prerequisites are all in its own group starts once each has a task commit that passed your verification, or a task
  commit and a `waive` row that waives or defers its verification; the dependent's packet names each such unverified
  prerequisite. Independent tasks proceed immediately when the boundary check shows they are unaffected.
- Every reviewer return writes one `review` row with `kind`, `dispatched`, `returned`, `round`, and `blocked`. Run
  `date -u +%Y-%m-%dT%H:%M:%SZ` (PowerShell: `(Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')`)
  immediately before each dispatch and when that result becomes available. `blocked` counts seconds in that interval
  when no implementer ran. Save both times and blocked seconds with each verdict, including failures. Reuse them on
  delayed writes or retries without dispatching another review. The target is the task id for a packet review, the group
  name for a quality or integration review, or `final`.
- When `gate`, `ci`, `copilot`, or a person reports a defect that a review cleared during the run, map its severity with
  [severity.md](../../routing/references/contracts/severity.md). A Critical or Important one writes an `escape` row with
  phase `execute`, status `failed`, evidence
  `found-by=<gate|ci|copilot|person> severity=<critical|important> review=<kind> word=<the finder's word>`, and the
  `next` of the row before it. A defect the run's own later reviewer finds is a failed `review` row, not an escape. The
  run report states the `flow status --metrics` review counts, latency, blocked seconds, and escapes.

### Dispatch per mode

- **`auto`**: dispatch each wave's ready tasks in batches no larger than the surface's limit, counted over every
  subagent still running.
    - When the wave's last task has committed or stopped, run the wave's integration verification yourself and record
      `verify wave-<N>` with no review verdict. On the skeleton wave, also run the Outcome proof. Then compute the
      wave's **Plan divergence** ([plan-divergence-and-trail.md](plan-divergence-and-trail.md)) before you release any
      later task.
    - When a group's quality review clears, run [aggregate-wave-review.md](aggregate-wave-review.md) with the group's
      task and fix commits.
    - Before dispatch and dependent release recheck [plan readiness](plan-readiness.md), **Review groups** prerequisites
      and Stage 1 for touched packets.
    - A critical finding holds only the dependents of the task it names.
    - Record the boundary report and the rows, then continue **independent eligible tasks automatically** without
      pausing or gating on the user (plain `auto` has no wave pauses). With `pause` (`auto pause`), take the wave pause
      first ([wave-pauses.md](wave-pauses.md)).
- **`pair`**: implement each task in this session, one at a time, in plan order. For plan work first confirm this
  session matches the effective target or has an explicit user override to implement here. Dispatch Stage 1, group
  quality, and aggregate reviewers as `auto` does. At each planned wave's end (including the final wave, before offering
  `/agentics:gate`), run the wave verification, the **group quality review** of every review group this wave completed,
  and any triggered aggregate review (or evidenced skip) **BEFORE** taking the `"Ready for feedback."` wave pause
  (naming any multi-wave spanning group whose review is still pending).

**Prompts, context, standing orders, selection, and isolated packets:**

- Load each dispatch prompt when you first dispatch its role, and the aggregate reviewer's before the first review-group
  boundary, not from memory of its shape: [spec-reviewer-prompt.md](spec-reviewer-prompt.md),
  [implementer-prompt.md](implementer-prompt.md), [code-quality-reviewer-prompt.md](code-quality-reviewer-prompt.md),
  and [aggregate-reviewer-prompt.md](aggregate-reviewer-prompt.md). [review-gated-process.md](review-gated-process.md)
  has the flow, and [controller-example.md](controller-example.md) a worked run.
- Every dispatch carries full context, because subagents remember nothing. The task contract travels inline: the full
  task text and acceptance criteria, never a reference to the plan file. Bulk grounding travels as file pointers.
- **Standing orders travel verbatim.** Every worker prompt carries the whole register under `## Standing Orders`,
  unchanged, unrenumbered, and unfiltered, or `None recorded.` A line appended mid-run is in every later dispatch; a
  continued reviewer gets it in its delta message. Open divergences travel the same way, fenced as data
  ([standing-orders.md](standing-orders.md)).
- **Selection.** Apply the [model ladder](../../routing/references/model-ladders.md#plan-task-targets) on every attempt,
  including red and fix legs. Continue a worker only under the same effective binding. Before acting on any return,
  check provider evidence for mismatches. Keep the selection records in the preview and run report. At boundaries report
  changes from preview, including overrides, fallbacks, actual mismatches and holds.
- **Isolated packets.** When an implementer works in a worktree other than yours, load
  [isolated-packets.md](isolated-packets.md) before you dispatch it. Worktrees are for isolated packets and arena
  candidates only; tasks that write the same files run one after another.
- **Tracker state & native task records.** Release dependent tasks from verified plan readiness, dependency edges,
  cleared groups, and recorded divergences — **never gate dependent tasks on an open GitHub tracking issue**. Execute
  reads no issue state and **refuses to close any issue before its PR merges**: state explicitly that the issue stays
  open until the PR merges (never emit `gh issue close` and never offer `/agentics:gh` to close it early). Upsert each
  task's status explicitly in the host's task tool at the points
  [native-plan-projection.md](../../routing/references/native-plan-projection.md) names: keep task status `in_progress`
  at dispatch and through testing/review, marking `done` (`completed`) **only** once its `verify` row reads `ok` for
  current obligations (never on implementer `DONE` alone). Never delete existing routing or process rows: preserve
  `routing`'s earlier progress list items verbatim and append `execute`'s items before `tdd`. A failed write never fails
  the run. Report it once. Never read the records back as truth, except under that reference's fleet contract.

### Red commit for a bug fix

A bug-fix task is one whose packet names a reproduction or a broken behavior to restore. Its failing test lands before
the fix, as `tdd` requires.

1. In a shared worktree the task runs as two legs. The red leg's packet tells the implementer to write the test, stop,
   and return `RED` with the test files and the failing output, uncommitted.
2. Run the test yourself and confirm it fails for the reason the packet names.
3. Attempt the red commit of those files alone, in the **Commit evidence** order, and write `verify red-<task-id>` with
   evidence `auto:<sha>`. When a pre-commit hook rejects that commit because the test fails, make no red commit: write
   `verify red-<task-id>` with the no-commit evidence form ([flow-state.md](flow-evidence.md#evidence-forms)), and the
   test lands in the task commit with the fix. Never bypass the hook.
4. Continue the same implementer for the fix leg, or re-dispatch it with the red evidence when the surface cannot
   continue a subagent. The fix leg is a continuation.
5. A red test that passes, or fails for another reason, goes back to the implementer and counts on the ladder as
   `verify <task-id>` with status `failed` and evidence `cause=red`.
6. In an isolated worktree the implementer makes the red commit and returns `Red: <sha>` beside `Head: <sha>`; confirm
   it touches only test files and fails at that commit. In `pair` the session makes the red commit. A later change to
   the red commit's test files is an Important finding that `gate` owns.
