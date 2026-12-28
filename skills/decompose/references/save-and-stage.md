# Save and stage the plan

Step 6 of `skills/decompose/SKILL.md` applies this procedure.

## Rows at a glance

These are the due commands in order, for any run that saves a plan in a work folder. A session plan writes none of them.
The scripts below run the same sequence with its checks. When you cannot run commands, show these filled in and labelled
proposed, not run. Leave out a row that does not apply, any row the conversation reports as already written and, under
`local` storage, each `git` line. Mark a time value you cannot read as an open gap.

For the challenge, bind `$status` to `ok`, `declined` or `pending`. Load the one-line account of what was settled or
left open into `$decision` and the work folder into `$folder` before calling, including in the scripts below.

    git add -- <work-folder>/plan.md <each adopted source>
    git diff --cached --name-only
    agx flow log decompose create plan.md ok "<what the plan delivers>" plan.md "decompose challenge the plan" --folder <work-folder>
    agx flow log decompose review plan <ok|failed> "<proposal>: <tally>" "kind=plan dispatched=<start> returned=<end> round=<k> blocked=<seconds> rev=<n> by=<independent|self>" "decompose challenge the plan" --folder <work-folder>
    agx flow log decompose challenge plan.md "$status" "$decision" plan.md "$next" --folder "$folder"
    agx flow log decompose waive <head> ok "$reason" none "decompose ask for approval" --folder "$folder"
    git add -- <work-folder>/state.tsv
    agx flow status --folder <work-folder>

`create` is for the plan's first write only. Write one `review plan` row per reviewer return, a self-read included, with
its actual run `<k>` within revision `<n>`. The challenge row's `$next` is
`decompose answer the open challenge questions` for `pending`, else `decompose ask for approval`. A slicing-only plan
gets the `create` row with the next `decompose write the tasks`, and no `review` or `challenge` row.

For an `ok` challenge, bind the one-line outcome to `$decision` and the work folder to `$folder`. Use one of the
following forms for the challenge row.

```bash
agx flow log decompose challenge plan.md ok "$decision" plan.md 'decompose ask for approval' --folder "$folder" || exit $?
```

```powershell
$cells = @('flow', 'log', 'decompose', 'challenge', 'plan.md', 'ok', $decision, 'plan.md', 'decompose ask for approval', '--folder', $folder)
agx @cells
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

The `waive` heads are `checklist`, `proportionality`, `coverage` (its reason starts with the item IDs) and
`"no-code <task ids>"`. When `AGENTS.md` or `CLAUDE.md` names another work root, every `agx flow` call starts with
`FLOW_WORK_ROOT=<directory>`.

When the latest review failed, log its [correction note](coverage-check.md#record-a-correction) with that hash before
the offer. Then add the rows for how the turn ends:

- **Something still open** (an unanswered approval question, challenge questions, a failed checklist row, a blocker,
  blocking coverage, commands not run):

        agx flow log decompose pause plan.md pending "<what is open and what it needs>" none "decompose <the next step>" --folder <work-folder>

- **The user answered the approval question:** the `approve`, `order`, `revoke` and `pause` rows are in
  [approval.md](approval.md#the-rows-each-answer-writes).

After either, stage `state.tsv` again. On a host with a plan or task tool the
[projection](../../routing/references/native-plan-projection.md#load) is due for every saved plan, also when the
approval question is held. Show its calls as proposed when you cannot run them.

## Procedure

Build `PLAN_ARTIFACTS` as an explicit list of repository paths that this invocation wrote: the plan and each adopted
source. **`state.tsv` is deliberately not in that list.** `git add` validates every pathspec before it stages anything.
A pathspec for a file that does not exist yet fails the whole invocation with exit 128 and leaves `plan.md` unstaged
too. A work folder entered directly, with no `intent.md` or `spec.md` before it, has no `state.tsv` yet.

Use the resolved work folder, never a hardcoded parent. Include those provenance siblings before you stage. Do not stage
unrelated files. Do not leave a plan staged with its new source absent from the index.

This procedure saves and stages. It never commits. A plan is committed only with its approval row, after the user's yes,
as the **commit** paragraph of Step 6 in `skills/decompose/SKILL.md` sets, so a plan with no approval stays staged and
uncommitted. No terminal probe decides whether to commit: the user's approval does.

Keep the order below:

1. Stage the plan.
2. **Confirm the plan is in the index.**
3. Only then log the rows that assert the plan is in the index.
4. Stage that log, then stop.

`create` means an artifact's **first** write, not every write, per the event table in
[flow-state.md](../../execute/references/flow-state.md). This workflow preserves and updates an existing plan, so the
creation row is conditional. Capture whether `<work-folder>/plan.md` existed **before** this invocation wrote it. Emit
the row only when it did not.

A second `create plan.md` would make the artifact look created twice. The log is append-only, so nothing could ever
correct the count.

One `review plan` row follows for each plan-document reviewer return from Step 5, after the `create` row and before the
`challenge` row. Include an actual self-read. Reuse, corrections and coverage checks write no review row.

The `challenge plan.md` row follows only a write that ran or declined the challenge pass. Otherwise, a slicing-only
request or a standalone coverage re-check would record a result that never happened.

Only an explicit yes to the displayed plan permits `approve plan.md`. An edit invalidates the offer. Write the row with
evidence `auto` and `--expect-blob <hash>`. `<hash>` is the hash that `flow status` prints on its
`hashes: plan.md text=<hash>` line for the content the user was shown. The
[approval guard](../../execute/references/flow-approval-and-audit.md#the-approval-guard) writes the row only when the
plan still has that hash.

After `approve plan.md`, record only orders the user confirmed in the [plan offer](approval.md). Use each retained
number `<n>` and its original `entry=` value as `--expect-entry <hash>`. Never refresh the hash under an old yes. An
empty list needs no rows.

    agx flow log decompose order '<n>' ok 'confirmed with the plan approval' auto 'execute run the plan' --folder '<work-folder>' --expect-entry '<hash>' || exit $?

On refusal stop logging, staging and handoff. Keep already recorded rows and follow
[write recovery](../../execute/references/flow-commands.md#write-recovery). Before handoff compare the live list
(`agx flow status --orders` for the same folder) with the presented list and check local receipts in status. Stop on
drift or missing evidence, including after a successful write. For changed, added or moved pending orders, present the
full preview again and obtain confirmation at each new position. Keep recorded identical orders. Recheck before reliance
as [execute](../../execute/references/standing-orders.md) does. In a committed work folder, stage `state.tsv` again
after these rows, then commit the plan and `state.tsv` together under the
[commit contract](../../git/references/commit.md#the-commit-contract). That commit is the only one this skill makes for
the plan.

**Where the folder lives.** The [storage setting](../../execute/references/flow-state.md#storage) decides whether
anything is staged. Each snippet reads the `storage:` line of `flow status`. When it prints `storage: local`, the work
folder is in the clone's Git directory: the snippet still writes the rows, and it skips every `git add` and the commit.
A folder with no `state.tsv` yet has no `storage:` line, and `flow status` exits 3 for it. Its plan was saved in the
plan directory, the directory that `flow path --folder <work-folder>` prints. Under `committed` that is the working-tree
folder itself, and under `local` it is `<git-common-dir>/agentics/work/<work-folder>`. Each snippet captures the plan
directory once, as `PLAN_DIR` in bash and `$PlanDir` in PowerShell. On exit 3 it reads the store from whether the plan
directory is the working-tree folder: `committed` when it is, `local` when it is not.

**The check before the first save.** Under `committed`, run `git check-ignore -q <work-folder>/plan.md` before the first
save into the folder. When it exits 0, say that the work root is ignored by Git and that planning files cannot be
committed there, then stop and report, with no rows written. The same holds when `AGENTS.md` or `CLAUDE.md` says
planning files are not committed: say so, and quote that sentence as the reason. Both snippets repeat the check before
any `git add`, and stop with exit 1 before any row when it matches.

Both snippets call bare `agx flow …`, as [flow-state.md](../../execute/references/flow-commands.md#commands) shows. When
bare `agx` is not found (exit 127 in Bash, the `catch` in PowerShell), the snippet stops; rerun it with that section's
launcher-path fallback in place of `agx`. Only the fallback needs the plugin root, which the
[plugin-root order](../../routing/references/chain-phases.md#resolve-the-plugin-root) resolves. In PowerShell, read
`$LASTEXITCODE` after each call.

The work root is `docs/specs`. When `AGENTS.md` or `CLAUDE.md` names another directory, set `WORK_ROOT` (`$WorkRoot` in
PowerShell) to it, as the **Resolve the plan parent** step in `SKILL.md` says. Each snippet passes it to `flow` on the
same command line, because a shell call keeps no variables from the one before.

Set the values below before the snippet runs:

- `PLAN_EXISTED` is 1 when `plan.md` was already in the plan directory before this invocation wrote it. Read it before
  the write, from `<plan directory>/plan.md`, with the plan directory that `flow path --folder <work-folder>` prints;
  never from `<work-folder>/plan.md`. Under `local` the plan is not saved there, so that test would read 0 on every
  update and log another `create plan.md` row.
- `CHALLENGE_RAN` is 1 when this invocation ran or declined the Step 4b pass, so it has a result to record. A
  slicing-only request and a standalone coverage re-check set it to 0 and write no `challenge` row.
- `CREATE_NEXT` is `decompose challenge the plan` when a challenge row follows. For a slicing-only plan it is
  `decompose write the tasks`, because `execute` refuses a plan with no tasks.
- `REVIEW_STATUS`, `REVIEW_WHY`, and `REVIEW_EVIDENCE` (`$PlanReviews` in PowerShell) hold one entry per plan reviewer
  return, in order. Each status is `ok` when the verdict is Ready and `failed` when it asked for revision. Each `why` is
  one line identifying the proposal and tally by severity. For a failed verdict include the blocker IDs or locations so
  the corrections can be checked against the original findings. Each evidence is
  `kind=plan dispatched=<start> returned=<end> round=<k> blocked=<seconds> rev=<n> by=<independent|self>`. `round` is
  the actual run within revision `rev`. Use `by=self` for a self-read. Use Step 5's UTC times (e.g.
  `2026-10-30T10:00:00Z`) immediately before dispatch and when the result became available. Count only seconds spent
  waiting. On delay or retry reuse each saved entry, including failures, without a new review. The entry list is empty
  when no review ran. The rows carry the same `next` as the `create` row, `CREATE_NEXT`.

```bash
WORK_ROOT="docs/specs" # or the directory AGENTS.md / CLAUDE.md names

# The plan directory: the working-tree folder under committed, the local store's directory under local.
PLAN_DIR=$(FLOW_WORK_ROOT="$WORK_ROOT" agx flow path --folder "<work-folder>") \
  || { rc=$?; if [ "$rc" -eq 127 ]; then echo 'agx not found: rerun with the launcher-path fallback in flow-state.md#commands' >&2; else echo 'flow path failed; not staging or logging a row' >&2; fi; exit 1; }

# A folder in the local store is never staged. Exit 3 means no state.tsv yet, so no storage: line.
STATUS_OUT=$(FLOW_WORK_ROOT="$WORK_ROOT" agx flow status --folder "<work-folder>")
STATUS_CODE=$?
if [ "$STATUS_CODE" = "127" ]; then
  echo 'agx not found: rerun with the launcher-path fallback in flow-state.md#commands' >&2; exit 1
elif [ "$STATUS_CODE" = "0" ]; then
  if printf '%s\n' "$STATUS_OUT" | grep -qFx 'storage: local'; then STORAGE=local; else STORAGE=committed; fi
elif [ "$STATUS_CODE" = "3" ]; then
  # -ef compares the directories themselves, so path spelling and separators do not matter.
  if [ "$PLAN_DIR" -ef "<work-folder>" ]; then STORAGE=committed; else STORAGE=local; fi
else
  echo 'flow status failed; not staging or logging a row' >&2; exit 1
fi

if [ "$STORAGE" = "committed" ]; then
  if git check-ignore -q "<work-folder>/plan.md"; then
    echo 'the work root is ignored by Git, so planning files cannot be committed there; stop and report' >&2; exit 1
  fi
  # PLAN_ARTIFACTS is the explicit nonempty array collected above. state.tsv is not in it.
  git add -- "${PLAN_ARTIFACTS[@]}" || { echo 'staging failed; not logging a row' >&2; exit 1; }
  git diff --cached --name-only
  # Confirm the plan is in the index before any row claims it is. A missing adopted
  # source fails the add above and would otherwise leave the row asserting `ok`
  # about a staging that never happened. -F so a dot in the path is a literal dot.
  git diff --cached --name-only | grep -qFx "<work-folder>/plan.md" || { echo 'plan not staged; stop and report' >&2; exit 1; }
fi

# Observed, not predicted: under committed the add above is confirmed, and under
# local the rows describe the write alone, so the rows may say `ok`.
ROW_WRITTEN=0
# `create` is the first write only, so an update logs no row.
if [ "$PLAN_EXISTED" != "1" ]; then
  FLOW_WORK_ROOT="$WORK_ROOT" agx flow log decompose create plan.md ok "<one line: what the plan delivers>" plan.md "$CREATE_NEXT" --folder "<work-folder>" \
    || { rc=$?; if [ "$rc" -eq 127 ]; then echo 'create row not written; agx not found: rerun with the launcher-path fallback in flow-state.md#commands' >&2; else echo 'create row not written; stop and report' >&2; fi; exit 1; }
  ROW_WRITTEN=1
fi
# One `review plan` row per Step 5 plan reviewer return, between `create` and `challenge`.
for i in "${!REVIEW_STATUS[@]}"; do
  FLOW_WORK_ROOT="$WORK_ROOT" agx flow log decompose review plan "${REVIEW_STATUS[$i]}" "${REVIEW_WHY[$i]}" "${REVIEW_EVIDENCE[$i]}" "$CREATE_NEXT" --folder "<work-folder>" \
    || { rc=$?; if [ "$rc" -eq 127 ]; then echo 'review row not written; agx not found: rerun with the launcher-path fallback in flow-state.md#commands' >&2; else echo 'review row not written; stop and report' >&2; fi; exit 1; }
  ROW_WRITTEN=1
done
# CHALLENGE_RESULT is the Step 4b result for this plan: ok, declined, or pending. CHALLENGE_NEXT is
# "decompose answer the open challenge questions" for pending, else "decompose ask for approval".
if [ "$CHALLENGE_RAN" = "1" ]; then
  FLOW_WORK_ROOT="$WORK_ROOT" agx flow log decompose challenge plan.md "$CHALLENGE_RESULT" "$decision" plan.md "$CHALLENGE_NEXT" --folder "$folder" \
    || { rc=$?; if [ "$rc" -eq 127 ]; then echo 'challenge row not written; agx not found: rerun with the launcher-path fallback in flow-state.md#commands' >&2; else echo 'challenge row not written; stop and report' >&2; fi; exit 1; }
  ROW_WRITTEN=1
fi
if [ "$STORAGE" = "committed" ] && [ "$ROW_WRITTEN" = "1" ]; then
  git add -- "<work-folder>/state.tsv" || { echo 'row written but not staged; report it' >&2; exit 1; }
fi
```

```powershell
# PowerShell
$WorkRoot = 'docs/specs' # or the directory AGENTS.md / CLAUDE.md names
$env:FLOW_WORK_ROOT = $WorkRoot

# The plan directory: the working-tree folder under committed, the local store's directory under local.
try {
    $PlanDir = agx flow path --folder '<work-folder>'
} catch { Write-Error 'agx not found: rerun with the launcher-path fallback in flow-state.md#commands'; exit 1 }
if ($LASTEXITCODE -ne 0) { Write-Error 'flow path failed; not staging or logging a row'; exit 1 }

# A folder in the local store is never staged. Exit 3 means no state.tsv yet, so no storage: line.
try {
    $StatusOut = agx flow status --folder '<work-folder>'
} catch { Write-Error 'agx not found: rerun with the launcher-path fallback in flow-state.md#commands'; exit 1 }
if ($LASTEXITCODE -eq 0) {
    $Storage = if (@($StatusOut) -contains 'storage: local') { 'local' } else { 'committed' }
} elseif ($LASTEXITCODE -eq 3) {
    # Full paths compare equal whatever the separators, and need nothing on disk.
    $WorkTreeDir = [System.IO.Path]::GetFullPath((Join-Path (Get-Location).ProviderPath '<work-folder>')).TrimEnd('\', '/')
    $Storage = if ([System.IO.Path]::GetFullPath($PlanDir).TrimEnd('\', '/') -eq $WorkTreeDir) { 'committed' } else { 'local' }
} else { Write-Error 'flow status failed; not staging or logging a row'; exit 1 }

if ($Storage -eq 'committed') {
    git check-ignore -q '<work-folder>/plan.md'
    if ($LASTEXITCODE -eq 0) {
        Write-Error 'the work root is ignored by Git, so planning files cannot be committed there; stop and report'; exit 1
    }
    # $PlanArtifacts is the explicit nonempty array collected above. state.tsv is not in it.
    git add -- $PlanArtifacts
    if ($LASTEXITCODE -ne 0) { Write-Error 'staging failed; not logging a row'; exit 1 }
    git diff --cached --name-only
    if (-not (git diff --cached --name-only | Select-String -SimpleMatch -Quiet '<work-folder>/plan.md')) {
        Write-Error 'plan not staged; stop and report'; exit 1
    }
}

# `create` is the first write only, so an update logs no row.
$RowWritten = $false
if (-not $PlanExisted) {
    try {
        agx flow log decompose create plan.md ok '<one line: what the plan delivers>' plan.md $CreateNext --folder '<work-folder>'
    } catch { Write-Error 'create row not written; agx not found: rerun with the launcher-path fallback in flow-state.md#commands'; exit 1 }
    if ($LASTEXITCODE -ne 0) { Write-Error 'create row not written; stop and report'; exit 1 }
    $RowWritten = $true
}
# One `review plan` row per Step 5 plan reviewer return, between `create` and `challenge`. Each $PlanReviews entry
# is a hashtable with Status, Why, and Evidence.
foreach ($r in $PlanReviews) {
    try {
        agx flow log decompose review plan $r.Status $r.Why $r.Evidence $CreateNext --folder '<work-folder>'
    } catch { Write-Error 'review row not written; agx not found: rerun with the launcher-path fallback in flow-state.md#commands'; exit 1 }
    if ($LASTEXITCODE -ne 0) { Write-Error 'review row not written; stop and report'; exit 1 }
    $RowWritten = $true
}
# $ChallengeResult is the Step 4b result for this plan: ok, declined, or pending. $ChallengeNext is
# 'decompose answer the open challenge questions' for pending, else 'decompose ask for approval'.
if ($ChallengeRan) {
    try {
        $cells = @('flow', 'log', 'decompose', 'challenge', 'plan.md', $ChallengeResult, $decision, 'plan.md', $ChallengeNext, '--folder', $folder)
        agx @cells
    } catch { Write-Error 'challenge row not written; agx not found: rerun with the launcher-path fallback in flow-state.md#commands'; exit 1 }
    if ($LASTEXITCODE -ne 0) { Write-Error 'challenge row not written; stop and report'; exit 1 }
    $RowWritten = $true
}
if ($Storage -eq 'committed' -and $RowWritten) {
    git add -- '<work-folder>/state.tsv'
    if ($LASTEXITCODE -ne 0) { Write-Error 'row written but not staged; report it'; exit 1 }
}
```

After the snippet, run `agx flow status --folder <work-folder>`. For a failed review, follow
[Review corrections](coverage-check.md#review-corrections) before the offer or pause. Stage `state.tsv` again after
logging under committed storage. If a write or check fails, stop and report it.

The rows' fields follow the event table and evidence forms in [flow-state.md](../../execute/references/flow-state.md).

Three properties hold together only in that order:

- The rows say `ok` because the add is confirmed in the index first, so the claim is observed, not predicted.
- The commit waits for the approval, so one commit carries the plan, the rows, and the `approve plan.md` row that names
  its hash. A plan is never committed ahead of the approval that makes it committable, and the rows are never left
  staged behind a commit that already finished.
- `state.tsv` never appears in a pathspec before it exists, so the atomic `git add` cannot fail on it.

Under `local` nothing is staged or committed, so only the first property applies, with the write in place of the add.

A row that asserts `ok` for a write before the write happened is the unverified claim that Step 6 forbids. This log is
append-only, so a later row can only supersede a wrong row, never correct it.
