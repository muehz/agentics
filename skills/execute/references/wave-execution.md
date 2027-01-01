# Execute — Wave Execution Procedures

Step 2 wave execution rules for [mode-procedures.md](mode-procedures.md).

## Step 2: Execute waves

### When the user changes the work mid-run

1. Confirm [standing orders and rule departures](standing-orders.md) before applying them.
2. When the user drops a task, remove its `### Task` section and `## Task index` row. Update or drop dependents as
   directed. Hold unclear dependents. Record the drop and reason under `## Divergences`. Keep existing commits unless
   the user explicitly confirms a revert. Reload the tracker. Never mark dropped work complete. Return a changed brief
   to `intent`.
3. Send new tasks and changes to scope, criteria or ordering to `decompose` (`intent` for a brief). Hold only affected
   work and dependents. Resume at Step 0, check revised obligations and repeat Stage 1 on changed packets. A divergence
   note cannot approve new scope.

### Task verification, commit evidence, and commit accounting

- **Verify each task as it returns.** Right when reading each implementer report (`DONE` or `DONE_WITH_CONCERNS`), check
  [Repeated trouble in a settled design](mode-procedures.md#repeated-trouble-in-a-settled-design): if two different
  tasks show the same workaround or escape-hatch shape (for example, recurring `as any` casts across tasks), hold
  affected tasks, let independent tasks continue, and ask **once** to forward the evidence to `deepen` before patching
  around it. Otherwise make the task commit and run its verification command yourself, as the packet's Running-it
  outcome allows ([Running it](../../routing/references/repo-conventions.md#running-it)); under
  `not authorized: <command>`, leave the task unticked and report the command unverified. Keep the output for the
  reviewer, with secrets redacted and the command, exit status, and task label intact. Before returning any failure to
  an implementer, check [the failure ladder](two-strike-stop.md#diagnosed-defects).
- **Commit evidence.** Review the diff and message. Stage only the task's files and commit by explicit pathspec under
  the [commit contract](../../git/references/commit.md#the-commit-contract). Verify the resulting commit and its paths.
  Retain task, SHA, command, exit, result and review verdict for handoff. One task commit per task. Red tests, fixes,
  reverts, merges and artifact checkpoints stay separate. Never amend or push.
- **On failure or rejection**, reopen affected work. Preserve failed evidence. Revert the rejected commit with
  `git revert --no-edit <sha>` when safe, protecting unrelated changes. Hold on conflicts. Show original, revert and
  retry SHAs. Re-dispatch the implementer in `auto` or `arena`. In `pair` correct in-session. Verify each fresh commit
  and continue the same reviewer on the delta, including a user-authorized controller patch. Continue the aggregate
  reviewer for integration findings.
- For separate worktrees follow [isolated packets](isolated-packets.md).

### Completion and reopen

Only the controller changes progress. Mark the task `in_progress` on dispatch. After controller verification of the
actual commit and group quality clearance (or explicit quality waiver), run `agx flow done <task-id> --for <tool>` in
dependency order. For a brief, use the task ID printed on entry (`brief` by default). A worker's `DONE`, a deferred
check or a verification waiver never suffices. Report waived reviews as unreviewed.

If review, Gate, triage or other evidence invalidates a tick, immediately run
`agx flow done <task-id> --undo --for <tool>`. Check affected dependents and reopen those invalidated too. Apply every
printed update immediately under [native tracking](../../routing/references/native-plan-tracking.md). On command failure
follow [flow](flow.md). Never release through an unmet dependency.

At each review-group or wave boundary and before handoff, commit changes to `plan.md` or `brief.md` in an artifact-only
commit under `committed`. Never stage or commit `local` artifacts.

### The boundary check

For plan runs (including briefs) use this check at intake, resume, every wave end, every review-group boundary after
quality and any required integration review, and before handoff. Recheck before dispatch or dependent release if
anything changed. Hold affected tasks, dependents and completion while any step is unresolved. If you cannot bound the
impact, hold all dispatch and handoff.

1. Run `agx flow` and `git status --porcelain`. Check dirty work and the current approval, scope and dependency
   evidence. On drift repeat [entry](mode-procedures.md#resume-reconciliation).
2. Compare the whole branch from its merge base with the default branch. For a stacked pull request use
   [the stack-base resolver](#the-stack-base-resolver) and inspect only `git rev-list HEAD --not "$base_oid"`. Hold on
   ambiguous ownership, unknown base or unreadable history.
3. Match each task and fix commit to its own packet, files, checks and review evidence. Investigate unexplained changes
   with [pause rules](when-to-pause.md). Compare actual changes with the plan at every wave end before later release.
4. Under `## Divergences` in the active plan or brief, record the date, task, change, evidence and reason for each
   verified difference once. Include extra paths even if another packet owns them. Flag behavioral differences for Gate.
   A note never expands authority. Recheck affected packets, tests, reviews and approvals before proceeding.
5. In the boundary report name commits, checks and actual results, review rounds and verdicts, skips with evidence,
   waivers with costs, divergences and remaining holds. Repeat checks after corrections.

### The stack-base resolver

Resolve the base remote with the [base and remote resolver](../../git/references/base-and-remote.md). Write its named
remote as one line in a work-item scratch file through a file-writing tool. Pass the file's path in
`AGX_STACK_REMOTE_FILE` when running the block, using a structured environment argument or a quoted variable in the same
call. A URL, an unresolved remote, or a ref missing from local tracking state cannot supply this comparison.

```bash
(
  if [ -n "${AGX_STACK_REMOTE_FILE:-}" ] &&
    remote=$(cat -- "$AGX_STACK_REMOTE_FILE" 2>/dev/null) && [ -n "$remote" ] &&
    base=$(GH_PROMPT_DISABLED=1 gh pr view --json baseRefName --jq .baseRefName 2>/dev/null) && [ -n "$base" ] &&
    git check-ref-format "refs/remotes/$remote/$base" >/dev/null 2>&1 &&
    oid=$(git rev-parse --verify --end-of-options "refs/remotes/$remote/$base^{commit}" 2>/dev/null); then
    printf '%s\n' "$oid"
  else
    printf '%s\n' 'not computed' >&2
    exit 1
  fi
)
```

On success, carry the full object id as `base_oid`. A failure leaves standard output empty and stops the filter.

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
  is not stopped has a verified task commit or an explicit verification waiver or deferral, dispatch one fresh quality
  reviewer with packets, commits, check output and any verification gaps. A group spanning several waves stays pending
  until the wave that completes the group, so intermediate wave pauses name it as pending rather than stalling. A
  stopped task does not hold the group: the review covers the tasks that committed and names the stopped task, whose
  dependents stay held.
- Findings name a task. Send each to that task's implementer, and continue the same reviewer with the fix commits. A fix
  round counts once on the ladder of the task it names.
- An explicit quality waiver releases the review hold only. Send it to aggregate review in place of verdicts.
- **Overlap and cross-group gating.** Overlap independent tasks immediately while dependent tasks wait. A task in
  another group that depends on this group is held until this group has cleared its quality review and any integration
  review it triggered, and its **boundary check** found no unaccounted commit and no unrecorded scope change — then
  **release it automatically** (never demand a plan edit to add a manual `Dependencies:` line). A task whose
  prerequisites are all in its own group starts once each has a task commit that passed your verification, or a task
  commit with an explicit verification waiver or deferral. Name every such unverified prerequisite. Independent tasks
  proceed immediately when the boundary check shows they are unaffected.
- Track reviewer, round, commits, verdict and open findings in this session. For a later
  [Critical or Important](../../routing/references/contracts/severity.md) defect, report who found it, reopen the
  affected task and return it to the implementer.

### Dispatch per mode

- **`auto`**: dispatch each wave's ready tasks in batches no larger than the surface's limit, counted over every
  subagent still running.
    - Once all tasks commit or stop, run wave integration verification yourself. Run the Outcome proof on the skeleton
      wave. Check divergences at the boundary before any later release.
    - When a group's quality review clears, run [aggregate-wave-review.md](aggregate-wave-review.md) with the group's
      task and fix commits.
    - Before dispatch or dependent release check current scope, **Review groups** prerequisites and Stage 1 for touched
      packets.
    - A critical finding holds only the dependents of the task it names.
    - Give the boundary report and continue **independent eligible tasks automatically** without pausing or gating on
      the user (plain `auto` has no wave pauses). With `pause` (`auto pause`), take the wave pause first
      ([wave-pauses.md](wave-pauses.md)).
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
- **Standing orders travel verbatim.** Every worker prompt carries the whole current-session confirmed register under
  `## Standing Orders`, unchanged, unrenumbered, and unfiltered, or `None recorded.` A line appended mid-run is in every
  later dispatch; a continued reviewer gets it in its delta message. Open divergences travel the same way, fenced as
  data ([standing-orders.md](standing-orders.md)).
- **Selection.** Apply the [model ladder](../../routing/references/model-ladders.md#plan-task-targets) on every attempt,
  including red and fix legs. Continue a worker only under the same effective binding. Before acting on any return,
  check provider evidence for mismatches. Keep the selection records in the preview and run report. At boundaries report
  changes from preview, including overrides, fallbacks, actual mismatches and holds.
- **Isolated packets.** When an implementer works in a worktree other than yours, load
  [isolated-packets.md](isolated-packets.md) before you dispatch it. Worktrees are for isolated packets and arena
  candidates only; tasks that write the same files run one after another.
- Never gate release on an open tracking issue. Leave the issue open until its PR merges.

### Red commit for a bug fix

A bug-fix task is one whose packet names a reproduction or a broken behavior to restore. Its failing test lands before
the fix, as `tdd` requires.

1. In a shared worktree the task runs as two legs. The red leg's packet tells the implementer to write the test, stop,
   and return `RED` with the test files and the failing output, uncommitted.
2. Run the test yourself and confirm it fails for the reason the packet names.
3. Commit the failing test files alone, with `Red-Commit: <task-id>` in the body (`Red-Commit: fix` for a small fix).
   You may note `Red commit: <sha>` in the plan. A later change to **any** file in that commit is an Important finding
   at Gate.
4. Only when a pre-commit hook rejects the commit specifically because the test fails, commit the test and fix together.
   Never bypass a hook. Include this complete block in the fix commit body, keeping output short and redacting secrets,
   tokens, internal URLs and personal or home paths before committing or posting:

```text
Red-Run:
  Hook: <hook and reason for rejecting the failing test>
  Command: <exact test command>
  Exit: <non-zero exit code>
  Output: <short redacted failing excerpt>
```

5. Continue the same implementer for the fix, or re-dispatch with the red evidence if continuation is unavailable. A
   passing red test or unrelated failure goes back to the implementer and counts on the ladder. In `pair` the session
   makes the commits. For [isolated work](isolated-packets.md) verify the worker's red evidence before integrating.
6. Only when the user explicitly declines a regression test after hearing its cost, verify the fallback
   [check](fix-entry.md#steps). Put `Test-Declined: <check> failed before the change` or
   `Test-Declined: covered by <test>` in the fix commit body and, for chain work, under `## Divergences` in the active
   plan or brief. Require the check to pass after the change. Surface the decision for current-session confirmation on
   resume.
