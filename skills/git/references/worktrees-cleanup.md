# Worktree Removal and Prune Mode

Removal and prune procedures for [worktrees.md](worktrees.md).

## Removal

The skill that creates a worktree removes it when its work there is done, with a plain removal. Run it from outside the
worktree, with the worktree's path in `$wt`:

```bash
git worktree remove "$wt" || echo "Kept $wt: git refused the removal (message above)"
```

```powershell
# PowerShell
git worktree remove "$wt"
if ($LASTEXITCODE -ne 0) { "Kept ${wt}: git refused the removal (message above)" }
```

Git refuses a plain removal when the worktree holds changes or untracked files. On a refusal, leave the worktree in
place and report git's message. Never retry a failed removal with `--force`.

A feature worktree that outlives its run is removed by [Prune Mode](#prune-mode-agenticsgit-worktrees-prune). A skill
that finds one whose branch has merged offers `/agentics:git worktrees prune`.

### Remove a worktree the user discarded

A forced removal is only for a worktree the user discarded by name. It is a destructive step, because the uncommitted
work in the worktree is gone for good. Do these steps:

1. Show the worktree's resolved path and what will be lost, from `git -C "$wt" status --short`.
2. Confirm once, at this point. The reply must name the worktree or the removal in the user's own words. A decision to
   discard that worktree by name in Prune Mode step 3 is this confirmation, so do not ask again.
3. Remove it:

```bash
git worktree remove --force "$wt"
```

```powershell
# PowerShell
git worktree remove --force "$wt"
```

## Prune Mode (`/agentics:git worktrees prune`)

Remove merged or abandoned worktrees to reclaim disk. Deletion is irreversible, so every step guards against the removal
of anything that is in use or holds uncommitted work. **The buckets below are advice, not permission.** This workflow
destroys user state with no code review to catch a slip. The confirmation steps are the review.

### 1. Snapshot and audit

Record free space (`df -h .` / `Get-PSDrive -Name (Get-Location).Drive.Name`). Build the audit **only from
`git worktree list --porcelain` output** (live or supplied in session context)—never from hand-typed paths or assumed
state, stopping if unavailable. Skip the main checkout.

The integration branch comes from the resolver that [Fork code](worktrees.md#fork-code) links, never from an assumed
name. Run it once, from the directory where prune was invoked, and read its `base-branch` and `base-ref` lines. Resolve
the selected base from its full ref or SHA to a verified commit ID using `git rev-parse --verify --end-of-options` with
the `^{commit}` suffix. Write that ID to a work-item scratch file with the file tool, then pass the file path as
`AGX_BASE_OID_FILE` through structured environment input, or read it from a fixed scratch path. For an unresolved base
use an empty file. With an empty base, every worktree reads `unmerged`. The `unmerged` reading is the safe direction,
because nothing is proposed for deletion on a merge claim nobody verified.

For each linked worktree, gather:

```bash
BASE=$(cat -- "$AGX_BASE_OID_FILE") || exit 1
printf 'compared against: %s\n' "${BASE:-nothing, so every worktree reads unmerged}"
git worktree list --porcelain | sed -n 's/^worktree //p' | tail -n +2 | while IFS= read -r wt; do
  branch=$(git -C "$wt" branch --show-current)
  wip=$(git -C "$wt" status --porcelain | wc -l | tr -d ' ')
  merged="unmerged"
  [ -n "$BASE" ] && git merge-base --is-ancestor "$(git -C "$wt" rev-parse HEAD)" "$BASE" 2>/dev/null && merged="merged"
  printf '%s\tbranch:%s\twip:%s\t%s\n' "$wt" "${branch:-detached}" "$wip" "$merged"
done
```

```powershell
# PowerShell
$BASE = (Get-Content -Raw -LiteralPath $env:AGX_BASE_OID_FILE -ErrorAction Stop)
if ($BASE) { $BASE = $BASE.TrimEnd("`r", "`n") }
$compared = if ($BASE) { $BASE } else { 'nothing, so every worktree reads unmerged' }
"compared against: $compared"
$wts = (git worktree list --porcelain | Select-String '^worktree ').Line -replace '^worktree ' | Select-Object -Skip 1
foreach ($wt in $wts) {
    $branch = git -C $wt branch --show-current
    $wip = (git -C $wt status --porcelain | Measure-Object -Line).Lines
    $merged = 'unmerged'
    if ($BASE) {
        git merge-base --is-ancestor (git -C $wt rev-parse HEAD) $BASE 2>$null
        if ($?) { $merged = 'merged' }
    }
    "{0}`tbranch:{1}`twip:{2}`t{3}" -f $wt, ($branch ?? 'detached'), $wip, $merged
}
```

When the resolver prints a `question` line for the base remote or the base branch, ask those lines as ❓ questions in
one round, and leave its push remote question unasked. The ➡️ for the base branch recommends the branch most PRs target
(`gh pr list --state merged --json baseRefName`). Then pass the answers to the resolver and run it again, as that file
describes. When its `fetched` field reads that the ref is absent locally, stop and report it. Do not substitute a guess.

State the `base-branch` and **always print the literal `compared against: <BASE>` line** (or
`compared against: nothing, so every worktree reads unmerged` when unresolved) verbatim when presenting the audit—even
when the worktree and base facts come from session context rather than a fresh shell run.

Where a remote exists, add PR state per branch. In the same call, capture `branch` with
`git -C "$wt" branch --show-current` for that worktree. If it is nonempty, run `gh pr list --state all "--head=$branch"`
via `/agentics:gh`. Classify each worktree into a suggested bucket:

- **safe**: merged or PR-closed, no uncommitted work.
- **verify**: unmerged but stale, or state unclear.
- **hold**: uncommitted work, or plausibly in use by another session or agent.

### 2. Confirm the in-use set, a safety gate

The audit cannot see every consumer. A parallel session, a fleet run, or a background agent may work in a worktree whose
name never surfaced. Present the classified list. Ask as a ❓ question which worktrees are in use, before you touch
anything. Include a ➡️ recommendation to treat every `hold` and `verify` worktree as in use, unless the user names it
free. The user's answer **overrides every `safe` bucket**. The audit is advice, not fact. A named-target invocation
("prune these three") satisfies this gate for the named set. The audit still runs on those targets, to surface anything
surprising (an open PR or unmerged commits). Step 3 still gets its per-worktree decision for any `wip > 0`.

### 3. Pause on irreversible loss, a safety gate

`wip: N` means N uncommitted changes. The removal of a **clean** worktree is recoverable, because its branch ref
survives. Uncommitted work is gone for good. For every candidate with `wip > 0`, do these steps:

1. Show the diff (`git -C <wt> status --short`).
2. Get an explicit per-worktree decision: commit it ([the commit contract](commit.md#the-commit-contract)), save it with
   [Stash](history-operations.md#stash), or discard it by name.

Never fold a `wip` worktree into a bulk yes.

### 4. Prune the confirmed set

A worktree the user discarded by name in step 3 is removed by
[Remove a worktree the user discarded](#remove-a-worktree-the-user-discarded).

Every other confirmed worktree gets the plain removal of [Removal](#removal), under its rule for a refusal. A refusal
here means the worktree holds changes or untracked files the audit did not show.

After the removals, run `git worktree prune`.

Branch refs survive removal, so no commits are lost. Say so in the report. Offer branch deletion separately: follow
[branch.md](branch.md#delete). Never bundle it into the worktree removal.

### 5. Report

Report these items:

- Free space before and after, with the amount reclaimed.
- The worktrees removed.
- A one-line reason for each worktree held back (in use by whom, or uncommitted work that awaits a decision).
