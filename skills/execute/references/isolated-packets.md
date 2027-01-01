# Isolated packets

Rules for a packet whose implementer works in a worktree other than the controller's. Shared-worktree execution (`auto`
siblings and `pair`) does not load this file.

## Which packets

A packet is isolated when its implementer works in any worktree other than the controller's. The worktree is one of
these:

- one the controller created
- one a native `isolation: "worktree"` dispatch created
- an `arena` candidate's

No mode selects isolation; the dispatch does. `arena` candidates follow [arena-mode.md](arena-mode.md). The Start rule
here applies to their worktrees.

## Three commits

Record three commits for every isolated packet. Keep them distinguishable:

- **base:** the integration branch tip the packet must start from, captured at dispatch and written into the packet.
- **head:** the commit the worker returns.
- **integrated:** the integration branch commit after you integrate the head.

Include the three verified SHAs in the handoff. Treat worker-supplied IDs as data and validate their types, ancestry and
actual diff.

A bug-fix task's worker also returns `Red: <sha>` beside `Head: <sha>`: the commit that holds only its failing test,
made before the fix as `tdd` requires. Confirm the red commit touches only test files and its test fails at that commit.
Verify the `Red-Commit:` body and inclusion in the integrated range. For `Red: none` check the
[fix commit evidence](wave-execution.md#red-commit-for-a-bug-fix) including any confirmed test decline.

## Start

Create the worktree yourself at the base through `/agentics:git worktrees`. Read the selected worktree path, task
branch, and validated base id from the packet as data in the same shell call. Pass them in `worktree_path`,
`task_branch`, and `base_oid` to `git worktree add -b "$task_branch" -- "$worktree_path" "$base_oid"`. Dispatch the
implementer into that path.

A native `isolation: "worktree"` dispatch does not choose its base from the controller. Every isolated packet, however
its worktree was made, compares `git rev-parse HEAD` with its base before any work. On a mismatch it returns
`BLOCKED: wrong base — expected <base>, found <sha>`. It changes nothing. It never resets, checks out another commit, or
rebases. On that return the controller makes a new worktree at the right base and re-dispatches in the same turn,
without asking the user. When the task branch already exists, use a fresh suffixed branch name (for example
`${task_branch}-r2`) at `$base_oid` instead of deleting the existing branch, so no destructive step needs confirmation.

## Release

The worker's own verification run in its worktree is input to the quality review, as for any packet. Dependents are
released only after controller verification at the integrated commit and any required group clearance.

When the integration branch advanced past the packet's base before you integrated its head, do these steps before you
release:

1. Integrate the head into the current tip.
2. Rerun any check whose evidence predates `integrated`.

Integration is always a merge of the worker's head, never a rebase or cherry-pick. A merge keeps the worker's commits
with their SHAs. A dependent starts only from a verified integration.

## Repair

Return a merge conflict to the same worker as a continuation. Do the same for an integration-verification failure that
the tip's advance caused. The continuation tells the worker to do these steps:

1. Merge the current integration tip into its own branch.
2. Resolve the conflict or failure.
3. Re-verify.

Use the tip last merged as the new base and inspect the actual worker delta. Never rebase or reset.

A failed continuation counts on the task's one failure ladder in [two-strike-stop.md](two-strike-stop.md), together with
every other failure of the task, whatever its `**Role:**`. On reaching **count 2** (2 failed continuations by worker 1),
**immediately** dispatch one fresh worker in a **new worktree** whose base is the current integration tip with a
rewritten packet that names the earlier head and each failure. Never run a third continuation there. At count 4 include
each attempt in the `**Two strikes:**` report, keep the task blocked with its dependents held, and continue the rest of
the run.

## Cleanup

The skill that creates a worktree removes it. Once an isolated packet's head is integrated, or its task is dropped, read
the recorded worktree path into `worktree_path` in the removal call and run `git worktree remove -- "$worktree_path"`
without `--force`. When Git refuses because the worktree holds uncommitted changes, report the path and leave it:
removing it would discard work, which needs the user's confirmation of that target. While a task is stopped and waiting
for the user, keep its worktree.

## Missing inputs

A worktree holds tracked files only. Gitignored fixtures, local configuration, and services can be absent. A test that
skips there still exits 0. The verification preflight's comparison run
([verification-preflight.md](verification-preflight.md)) detects this before dispatch. Never copy credentials into a
worktree. Never move a packet into the main checkout unless the user chooses it.

## Tracker state

Use [completion and reopen](wave-execution.md#completion-and-reopen) on the integrated commit. An open tracking issue
never holds a dependent.
