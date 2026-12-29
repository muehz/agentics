# Flow state: evidence forms and skill rows

Split from [flow-state.md](flow-state.md). Defines `state.tsv` evidence forms, `verify` evidence validation, the rows
each skill writes, and pre-v2 migration notes.

## Evidence forms

| Row                                                                                                      | `evidence`                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `approve <artifact>` with status `ok`                                                                    | `text=<hash>`, written by `auto` with `--expect-blob`; a row written before version 2 holds `blob=<hash>`                                                       |
| `approve <artifact>` with status `declined`                                                              | `none`                                                                                                                                                          |
| `verify <task>`, `verify red-<task>`, `verify red-fix`, `verify fix` for a commit                        | `commit=<sha> patch-id=<id>`; `commit=<sha>` alone for a merge commit                                                                                           |
| `revert`, `diverge` for a commit                                                                         | `commit=<sha> patch-id=<id>`; `commit=<sha>` alone for a merge commit; `flow` checks no form for these two                                                      |
| `verify red-<task>`, `verify red-fix` for a failing run with no commit                                   | `no-commit exit=<n> cmd=<command> out=<excerpt>`                                                                                                                |
| `verify <task>`, `verify fix` with status `failed`, for a failure with no commit to name                 | `cause=<word>` alone, the failure form                                                                                                                          |
| `verify fix` with status `failed`, for a Stage 2 review that rejected the staged diff (no commit exists) | `branch=<branch> patch-id=<id of the rejected diff>`                                                                                                            |
| `verify <task>` from an isolated packet                                                                  | `base=<sha> head=<sha> integrated=<sha> patch-id=<id>`                                                                                                          |
| `verify wave-<n>`                                                                                        | `commit=<integrated sha>`, optionally with `patch-id=<id>`                                                                                                      |
| `verify group-<name>`, `verify final`                                                                    | `commit=<integrated sha>`, optionally with `patch-id=<id>`, written by hand                                                                                     |
| `diverge` with `--entry`                                                                                 | the row's evidence, then `entry=<hash of the divergence entry>`                                                                                                 |
| `order <n>`                                                                                              | `entry=<hash of the standing order>`, written by `auto`                                                                                                         |
| `commit <kind>`                                                                                          | `commit=<sha> patch-id=<id>`, written by `auto:<sha>`                                                                                                           |
| `drop <task>`                                                                                            | `none`, or a pointer                                                                                                                                            |
| `note <target>`                                                                                          | by target, in the `note` table under [Events](flow-state.md#events)                                                                                             |
| `challenge` with status `ok` and nothing to challenge                                                    | `scan=clear`                                                                                                                                                    |
| `review`                                                                                                 | `kind=<plan\|packet\|quality\|integration\|spec> dispatched=<start> returned=<end> round=<n> blocked=<seconds>`, then optional pairs                            |
| `escape`                                                                                                 | `found-by=<gate\|ci\|copilot\|person> severity=<critical\|important> review=<plan\|packet\|quality\|integration>`, then optional `word=<the finder's own word>` |
| `enter`                                                                                                  | `mode=<mode> branch=<branch>`                                                                                                                                   |
| `bind`                                                                                                   | `none`, or `slice=<ids>` when `flow bind --slice <ids>` writes it                                                                                               |
| `skip chain <branch>`, `pivot fix <branch>`                                                              | `base=<merge-base sha>`                                                                                                                                         |
| `waive test-first` in the unassigned fix record                                                          | `branch=<branch>`, as on `enter`, so the row is attributed to its branch                                                                                        |
| `branch`                                                                                                 | the PR number; `slice=S<n>` names the slice the verdict covers                                                                                                  |
| `release`, `change`                                                                                      | the tag or the change-record path                                                                                                                               |

The optional pairs of a `review` row are `rev=<n>`, the revision of the artifact the run reviewed;
`by=<independent|self>`; and `commit=<sha>`, the commit the review covered. The five other pairs stay required. A
`review` row's `commit=` names what the review covered, so the
[commit check](flow-approval-and-audit.md#the-commit-check) skips it.

In the no-commit form, `<n>` is a non-zero exit status. The command is the text between `cmd=` and the first ` out=`,
and the excerpt is the rest, which may be empty. A no-commit cell longer than 500 characters is refused with exit 2. The
commit check skips this form.

On a branch bound with a slice, the helper appends the branch's `slice=` pair to the evidence of every `branch` row and
of every row that carries `commit=`. See [Slice scope](flow-commands.md#slice-scope).

Pass `auto` as the evidence. `flow` computes it as:

- `text=<hash>` on an `approve` row, which requires `--expect-blob`; see
  [the guard](flow-approval-and-audit.md#the-approval-guard)
- `entry=<hash>` on an `order <n>` row, the reviewed `plan.md` order hash required as `--expect-entry <hash>`
  ([preview](standing-orders.md))
- `commit=<HEAD> patch-id=<id>` on a `verify`, `revert`, or `diverge` row

`<id>` is the first field of `git show <sha> | git patch-id --stable`. `auto:<sha>` names a commit other than `HEAD`. A
`commit` row takes only `auto:<sha>`, never a bare `auto`. `auto` names a commit with these limits:

- A merge commit has no single diff, so the row stores `commit=<sha>` alone and is checked by ancestry.
- A commit that is not a merge and changes nothing has no patch-id, so the row is refused with exit 2. No row is written
  with an empty `patch-id=`.
- A bare `auto` on a `verify`, `revert`, or `diverge` row is refused with exit 2 when `HEAD` changes only the flow's
  work folder, because the row would name a commit that holds no work. The message says
  `auto names HEAD, which changes only the work folder; pass auto:<sha> for the task commit`.
- Any other non-merge commit whose patch-id Git cannot compute is refused with exit 2. The message says
  `git computed no patch-id for commit <sha>`. A red, fix, or task row for a non-merge commit without its patch-id fits
  no [`verify` form](#verify-evidence), so the helper never stores one.

`entry=` is written only by the helper. A typed `entry=` pair is refused with exit 2, so a row cannot record an entry
the helper did not read.

For each review, capture UTC `<start>` immediately before dispatch and `<end>` when its result first becomes available
(format `2026-10-30T10:00:00Z`, end may equal start). For a self-read use its start and finish. Keep both with each
result and the seconds actually blocked, even for parallel or failed reviews. On delay or retry reuse the saved values
without dispatching again. The helper stamps `ts` at write time. A review's `status` is `ok` when the reviewer cleared
the unit and `failed` when it reported findings. An `escape` row has status `failed` and copies the `next` of the row
before it, so it never changes the phase a reader selects. It may be appended after a `branch` row. `triage` writes
`escape` rows with phase `gate` and no `bind` row. Skills append nothing after a `done` row; a row appended anyway
reopens the flow ([Closing a flow](flow-commands.md#closing-a-flow)).

### Verify evidence

A `verify` target falls in one class, the first that matches:

| Class      | Targets                              | Evidence that fits                                                                               |
| ---------- | ------------------------------------ | ------------------------------------------------------------------------------------------------ |
| integrated | `wave-<id>`, `group-<name>`, `final` | `commit=<sha>`, optionally with `patch-id=<id>`                                                  |
| red        | `red-<task>`, `red-fix`              | the commit form, or the no-commit form                                                           |
| fix        | `fix`                                | the commit form; with status `failed`, also the failure form, or `branch=<branch> patch-id=<id>` |
| task       | any other target                     | the commit form, or the isolated form; with status `failed`, also the failure form               |

- The **commit form** is `commit=<sha> patch-id=<id>`, or `commit=<sha>` alone when that commit is a merge commit.
- The **isolated form** is `base=<sha> head=<sha> integrated=<sha> patch-id=<id>`.
- The **failure form** is `cause=<word>` alone. It records a failure with no commit to name, such as `cause=repair`,
  `cause=context`, or `cause=red` ([two-strike-stop.md](two-strike-stop.md)).
- `<sha>` is a commit id of 7 to 64 lowercase hex characters. `<id>` is a patch-id of exactly 40 or exactly 64 lowercase
  hex characters. `<word>` is one or more of `a-z`, `0-9`, and `-`. `<branch>` is any value without a space.
- Each key appears at most once. Besides a form's own keys, a row may carry `cause=<word>`, and `slice=<ids>`, which the
  helper appends on a bound slice. No other key fits. A token that is not a `key=value` pair, and an empty cell, fit no
  form.

So a file path, `none`, prose such as `tests pass`, `uncommitted: tests pass in the worktree`, and a bare SHA each fit
no form. On a red, fix, or task row, `commit=<sha>` alone fits none when the commit is not a merge; on an integrated row
it fits.

`flow log` checks a hand-typed `verify` cell against these forms, then against the repository:

- each `commit=`, `integrated=`, `base=`, and `head=` value must name a commit (`<value>^{commit}` resolves)
- in the commit form, and on an integrated row that carries one, `patch-id=` must equal the patch-id that `auto:<sha>`
  would store for the commit
- a merge commit takes no `patch-id=`, because a merge has none
- the isolated form's `patch-id=` is checked for shape only, because it describes the packet diff, which no single
  commit holds

So a working-tree snapshot hash written as `commit=<hash> patch-id=<id>` has the right shape and is still refused,
because it names no commit. A cell that fails writes no row, prints this, and exits 2:

```text
flow: invalid evidence: '<cell>' -- <reason>
```

`<reason>` names what the cell breaks: a token that is not a pair, a key that repeats or belongs to no form of the
class, a value of the wrong shape, an empty cell, a value that does not resolve, a patch-id that does not match, or a
merge commit with a patch-id or a non-merge commit without one. For a set of keys that fits no form, it reads
`<class> <status> evidence is one of: <forms>`.

`auto` and `auto:<sha>` are resolved into the commit form before the row is stored. A cell that holds the literal word
`auto` in `state.tsv`, written there by hand, fits no form.

### Recovering commit records

Read the full trail alongside the actual changes. Match valid records to the same task, obligations, commit and
operation before filling any gap. Reuse them even across sessions. A clean audit alone cannot show that a task was
tested or reviewed. A later wave row can name a commit that still lacks its own verdict.

1. **Routine work & resume.** Restore a missing record without a question only when direct evidence shows the operation
   and the result at that commit. Use the original event and evidence form. For a proven task or correction commit
   awaiting checks, write `verify <task-id> pending` with `auto:<sha>` (use the isolated form for an isolated packet).
   Record proven failures immediately. A successful command alone leaves the task pending until review — **an
   already-implemented task resumes at group quality review, never controller verification alone**. Never replace a
   later verdict with an earlier step. Never invent review timing or treat a passing test as review clearance. Run
   missing authorized checks and outstanding reviews under
   [wave execution](wave-execution.md#review-groups-and-snapshot-rules). Until then keep the work pending and hold
   dependents under those rules. Honor only applicable waivers and name unverified work.
2. **Retry after failure.** When a task commit fails verification or review, log the exact commit, failed, revert, and
   retry SHAs in strict chronological order (`verify <task-id> pending auto:<sha1>` ->
   `verify <task-id> failed auto:<sha1>` -> `git revert --no-edit <sha1>` -> `revert <task-id> ok auto:<rev_sha>` ->
   **fix retry** -> `verify <task-id> pending auto:<retry_sha>`). In `auto`/`arena`, explicitly **re-dispatch an
   implementer** for the fix (**never** send only the quality reviewer without re-dispatching an implementer); in
   `pair`, make ordinary corrections in-session under the failure ladder (**never** send only the quality reviewer
   without making the fix first).
3. **Other commits.** For a proven non-task fix, triage or housekeeping operation use its own `commit` kind under
   [commit accounting](flow-approval-and-audit.md#commit-accounting). Keep required reviews outstanding until evidenced.
   Never classify an unknown change as housekeeping to clear the audit.
4. **User work.** Require an explicit statement that the user made or directed this change, or reliable prior evidence
   tying that instruction to this exact diff. An author name, subject, silence or a general request to continue proves
   neither. Without that evidence follow [unexplained changes](when-to-pause.md#unexplained-changes). On confirmation
   immediately log one `execute commit user ok` with `auto:<sha>` for the actual commit and a reason naming the change
   and the user's role. This records attribution alone. It grants no scope, waiver or verification.
5. **Check the write.** For each `commit` row verify [local attestation](flow-approval-and-audit.md#the-ledger) for this
   folder, kind and full SHA. A copied row alone is insufficient. On a failed write or missing attestation hold the
   work, preserve the decision and resolve the failure before retrying. Recheck existing evidence first to avoid
   duplicates. Repeat [the boundary check](wave-execution.md#the-boundary-check).

## Rows each skill writes

| Skill                            | Rows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `intent`                         | `create intent.md` and `challenge intent.md`. Record `approve intent.md` on yes or no. On the middle path use `create brief.md` and `approve brief.md`. A yes uses `auto` and leads to `spec` or, for a brief, `execute`. On deferral use `pause intent.md` or `pause brief.md`. Keep `waive "diagnose <branch>"` for a user’s change after a declined diagnose step and `waive chain`, `waive direction-blockers` or `waive brief-questions` for the corresponding process gate.                                                                                                                     |
| `tdd`                            | none of its own; `waive test-first`, `waive delete-untested`, and `waive refactor` are recorded by the delivery skill                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `spec`                           | `create spec.md` and the applicable `challenge spec.md`, `waive direction-review` or `waive spec-step <step>` rows. Write `review spec.md` with `kind=spec` per return and `approve spec.md` on yes or no. Use `pause spec.md` for a routine handoff, a deferral, an unattended run or a blocked stop. Align writes `revoke spec.md` for changed approved text or `note policy` for a validated version change alone.                                                                                                                                                                                 |
| `decompose`                      | `create plan.md`, `review plan` per return, `challenge plan.md` when applicable, `waive` for process gates and `note coverage` for rechecks and review corrections. Record `approve spec.md` and `approve plan.md` for the decisions given (one routine-tier answer may cover both). Write `order <n>` for each confirmed standing order right after plan approval, `pause plan.md` when ending without it and `revoke plan.md` on withdrawal.                                                                                                                                                        |
| `execute`                        | `enter run` (mode); `approve plan.md` when the invocation approves; `order <n>` at intake for an unrecorded standing order the user confirms, and for confirmed additions mid-run; `diverge`; `commit`; `drop`; `verify`; `revert`; `demote`; `block`; `unblock`; `pivot`; `waive`; `review` (one per packet, group quality, integration, and final reviewer return; a `quality` row for a small fix); `escape`; `pause`; for a small fix `skip chain <branch>`, `verify red-fix`, `verify fix`, `pivot fix <branch>`; `waive "diagnose <branch>"` for a user's change after a declined diagnose step |
| delivery owner                   | For an authorized fourth fix of a diagnosed defect record `waive rule attempt-limit` once with status `ok` and evidence `none` in the covering flow or `branch=<branch>` in the current small fix’s `<work-root>/unassigned/state.tsv`. Follow [the waiver rule](../../routing/references/contracts/gates.md#process-gate) on resume.                                                                                                                                                                                                                                                                 |
| `gate`                           | `branch`, `release`, or `change`; `escape` for a defect it finds that a review passed; `approve` for an artifact it reconciled, only on the user's yes in Step 5 and with `--expect-blob`; `commit housekeeping` for a change it authored; `commit user` for an unaccounted commit the user accepts; `skip` and `na` per checklist item; `done` when its destination ends the work                                                                                                                                                                                                                    |
| every flow skill except `triage` | `bind` (through `flow bind`) after resolving a flow it did not create                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `triage`                         | Only for an authorized PR push with one open flow resolved from the PR head checkout, write in the merge worktree before pushing. Record `commit triage` per integrated commit even without an escape. Separately record `escape` in phase `gate` for each fixed Critical or Important finding. Never `bind`. Local-only runs, missing PR head checkouts, missing or ambiguous flows, small fixes and closed flows write no rows.                                                                                                                                                                     |
| `routing`                        | `done` for a local-store flow whose work is complete, which closes it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `recall`                         | none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

An `approve spec.md` or `approve plan.md` row's `why` names the tier and the signals that fired, as
`<tier>: <signals>; <basis>`. An `approve intent.md` row names no tier.

## Files written before version 2

- An existing `state.tsv` keeps its `# flow-state 1` line and is never rewritten. New rows are appended to it. A new
  file has no version line and starts with the header row. A helper older than this format skips a file's first two
  lines unread, so it drops the first row of a file created without the line.
- Check a `blob=` approval under its original rule. For a stale plan apply [plan readiness](plan-readiness.md) before
  deciding whether reapproval is needed. A fresh approval always uses `text=`.
- After the upgrade the ledger is empty, so every existing approval whose hash matches reads `unconfirmed here`. The
  phase that needs it presents the artifact, asks once, and writes a new row on yes.
- A standing order or an open divergence written before the upgrade reads `unrecorded` until its row is written again
  with `auto` or `--entry`.
- A flow that relied on being the only unbound flow gets exit 3 until `flow bind` binds it.
- A lane branch bound before the upgrade has no slice. Run `flow bind --slice S<n>` on it before its `branch` verdict,
  or the verdict covers the whole plan.

No `verify` row is read as legacy. The patch-id requirement shipped in the commit that created `state.tsv`, so no row of
this format predates it, and the cutover for the [`verify` forms](#verify-evidence) is the start of the format. A bare
SHA is invalid wherever it appears, and `commit=<sha>` alone on a red, fix, or task row is invalid when the commit is
not a merge. A committed row that fits no form, `verify`, `waive`, or `demote`, stays as written and reads as an
[`invalid:` line](flow-commands.md#invalid-rows).
