# Run template

The literal lines of a run, in order. A live run writes each part when it happens. A
[reply-only run](../SKILL.md#reply-only-run) copies the whole template and fills it in. A `fix` has
[its own steps](fix-entry.md#steps) and takes only the quoting rule and bindings here. For an
[arena](arena-mode.md#phases), use its phases in place of ordinary execution for the raced task alone. Keep applicable
opening, review, boundary and decision records. In a whole-plan run use the normal template for all other tasks. A
request to race only one task leaves all others unstarted.

- Write every line that applies. Never replace one with a sentence about what you will do later.
- A row's status is the real verdict. In a reply-only run, end a line whose result doesn't exist yet with
  `# pending: <what it waits for>`, in your own words and on one line. A `pending` line is a proposal, never a claim.
- Repeat **Each task** per task, **Wave end** and **Boundary report** per wave, and **Group reviews** in the wave that
  completes the group. Until then the report names that group's review as pending.
- Git commits of `plan.md` and `state.tsv` are for `committed` [storage](flow-state.md#storage). Under `local`, leave
  them out: nothing in the work folder is ever staged.

Run Bash blocks in a subshell with the required bindings. A failed write stops that block. Report the phase, target and
helper error and follow [write recovery](flow-commands.md#write-recovery). In PowerShell check `$LASTEXITCODE`
immediately after each write and stop on failure.

## Fill in the values

Use the [shared logging rule](flow-commands.md#commands) for branch names and user decisions. Set `$decision` to the
user’s words for approval and `$reason` to the reason for each waiver or drop, or `none given`. For other slots:

- **`'<slot>'`:** put the exact text between the single quotes shown and keep them, even when the value looks harmless.
  Give each file of a list its own quotes.
- **An apostrophe** in the text would end the quotes. In Bash write it as `'\''`, so `don't` becomes `'don'\''t'`. In
  PowerShell double it, `'don''t'`, and double the curly quotes `‘`, `’`, `‚` and `‛` too.
- **`"$variable"`** comes from a data source such as a file or from the command that prints the value, such as
  `sha1=$(git rev-parse HEAD)`. In PowerShell write `$sha1 = …`. Keep data variables in place. For fixed values only,
  `"auto:$sha1"` can become a single-quoted literal. Never type a value into double quotes, not even where prose names a
  row that way, such as `waive "quality-review <group>"`.
- **A slot that is itself a command** takes the approved packet's command and no other text.

For each review round, read UTC immediately before submission (`$dispatched`) and as soon as that result is available
(`$returned`), using `date -u +%Y-%m-%dT%H:%M:%SZ`. Save both with the verdict and seconds actually blocked (`$sec`),
including failed and parallel reviews. Bind these variables from that review's saved result on each write or retry.
Never dispatch again to recover a row.

## Bindings

One line for each implementer, each Stage 1 reviewer, and each group's quality, aggregate and final reviewer. A tier
alone is not a binding.

```text
<role> <task or group>: <tier> | Requested: <model>@<effort> (<ladder row, plan target or user pin>) | Observed: unconfirmed / pending return
```

When the driver is unknown on a positional surface and no approved target or pin covers a plan task, write these lines
instead. Name no model of your own, even when the user says to choose for them:

```text
Held: <plan tasks and their dependents>. Which model and effort should implement them?
<reviewer> <group>: <tier> | Requested: inherited from this session (driver unknown) | Observed: unknown
```

## Opening

Run each approval separately. On any failure stop before the next approval or run entry. For a changed artifact, rerun
`agx flow status --folder '<folder>'`, read `hashes:`, present the changed offer and ask again. Recheck source approval
before approving the plan and recheck readiness before entering the run.

```bash
# Approval, by the cases of Step 0. Recorded already: leave its line out. Stated but not recorded: write it. In a reply-only run a hash you weren't given is 'pending'.
# A yes given now, or a standalone plan or inline task the user asked to run directly: write it. Otherwise ask first.
# plan_basis holds the tier and signals, or 'n/a: no spec' without a spec.
# Only when the same answer also approved a routine spec.md: this line, before the plan's
agx flow log execute approve spec.md ok "$tier_and_signals; $decision" auto 'execute approve plan.md' --folder "$folder" --expect-blob "$spec_hash" || exit $?
agx flow log execute approve plan.md ok "$plan_basis; $decision" auto 'execute enter run' --folder "$folder" --expect-blob "$plan_hash" || exit $?
```

Bind `$branch` from `git branch --show-current`, `$mode` to auto, pair or arena and `$mode_reason` to the mode chosen
and why, or exactly `auto with wave pauses` when applicable. Enter the run once using one of these forms.

```bash
agx flow log execute enter run ok "$mode_reason" "mode=$mode branch=$branch" 'execute run wave 1' --folder "$folder" || exit $?
```

```powershell
$cells = @('flow', 'log', 'execute', 'enter', 'run', 'ok', $mode_reason, "mode=$mode branch=$branch", 'execute run wave 1', '--folder', $folder)
agx @cells
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

```bash
agx flow bind --folder '<folder>' || exit $?
# auto: one row per group that fails an independence check
agx flow log execute demote wave-1 ok '<task pair>: <failed check>' none 'execute run wave 1 one task at a time' --folder '<folder>' || exit $?
# committed storage only
git add -- '<folder>/plan.md' '<folder>/state.tsv' && git commit --only -m 'chore(flow): record approved plan and enter run' -- '<folder>/plan.md' '<folder>/state.tsv'
```

- **Brief:** it has no `plan.md` and takes no `order` row. Use `brief.md` in the `approve` row and in the Git commands.
- **Lane:** `agx flow bind --folder '<folder>' --slice 'S<n>'` comes first, then `enter run`. Write no second `approve`
  row ([lanes](parallel-lanes.md#parallel-lanes)).

## Each task

When [Stage 1](stage-1-dispatch-rule.md) ran for the task, one row per return, `failed` for `REVISE`:

```bash
agx flow log execute review 'task-1' ok 'packet cleared' "kind=packet dispatched=$dispatched returned=$returned round=1 blocked=$sec" 'execute run wave 1' --folder '<folder>' || exit $?
```

```bash
# Bug fixes only, shared worktree or pair. Stop after each block to check its result.
red_exit=0
<reproduction command> || red_exit=$?
```

Confirm the named failure yourself. A pass or a different failure takes the
[failed red leg](wave-execution.md#red-commit-for-a-bug-fix) path. Stop there. For the expected failure:

```bash
git add -- '<test file>' || exit $?
git commit --only -m 'test(<scope>): <reproduction>' -- '<test file>' || exit $?
red_sha=$(git rev-parse HEAD) || exit $?
agx flow log execute verify 'red-task-1' ok '<test> fails for <the named cause>' "auto:$red_sha" 'execute fix task-1' --folder '<folder>' || exit $?
```

Only if a pre-commit hook rejected that commit because the test failed, use this row instead in a fresh call. Use the
test's nonzero exit and output. Never bypass the hook. Include the test in the fix commit.

```bash
agx flow log execute verify 'red-task-1' ok '<test> fails for <the named cause>' 'no-commit exit=<red_exit> cmd=<command> out=<excerpt>' 'execute fix task-1' --folder '<folder>' || exit $?
```

After recording red evidence, continue the same implementer for the fix, or re-dispatch with that evidence if
continuation is unavailable. In pair, continue in session. For isolated tasks use the
[returned red commit](wave-execution.md#red-commit-for-a-bug-fix) instead of making another one.

For ordinary tasks and completed fix legs:

```bash
git add -- '<task file>' '<task file>' && git commit --only -m '<type>(<scope>): <summary>' -- '<task file>' '<task file>' || exit $?
sha1=$(git rev-parse HEAD) || exit $?
agx flow log execute verify 'task-1' pending 'task-1 committed, awaiting verification and review' "auto:$sha1" 'execute verify task-1' --folder '<folder>' || exit $?
<task-1 verification command>
```

When that verification fails, or the quality reviewer rejects the commit, write all of this:

```bash
agx flow log execute verify 'task-1' failed '<failing check or finding>' "auto:$sha1" 'execute revert and retry task-1' --folder '<folder>' || exit $?
git revert --no-edit "$sha1"
agx flow log execute revert 'task-1' ok 'reverted rejected task-1 commit' "auto:$rev_sha" 'execute retry task-1' --folder '<folder>' || exit $?
# auto: re-dispatch the implementer with the finding. pair: fix it in this session.
git add -- '<task file>' '<task file>' && git commit --only -m '<type>(<scope>): <summary>' -- '<task file>' '<task file>'
agx flow log execute verify 'task-1' pending 'task-1 retry committed, awaiting verification and review' "auto:$fix_sha" 'execute verify task-1' --folder '<folder>' || exit $?
<task-1 verification command>
```

The retry passes that command again before any `ok` row. An [isolated packet](isolated-packets.md) and a
[diagnosed defect's failed fix](two-strike-stop.md#diagnosed-defects) have their own evidence forms.

## Wave end

```bash
<integration command, plus the Outcome proof on the skeleton wave>
agx flow log execute verify 'wave-1' ok 'wave-1 integration verification passed' "commit=$integrated_sha" 'execute review group wave-1' --folder '<folder>' || exit $?
```

## Group reviews

One row per reviewer return: `failed` for `FINDINGS`, `ok` for `CLEAR`. After a rejection, continue the same reviewer,
raise `round`, and give the task's `ok` row the retry's SHA.

```bash
agx flow log execute review 'wave-1' ok 'group wave-1 cleared' "kind=quality dispatched=$dispatched returned=$returned round=1 blocked=$sec" 'execute record task verdicts' --folder '<folder>' || exit $?
agx flow log execute verify 'task-1' ok 'task-1 verified and cleared by quality review' "auto:$sha1" 'execute aggregate review wave-1' --folder '<folder>' || exit $?
```

Then the aggregate review, or its evidenced skip. Write one, never both. A group with a stopped task or a
`**Packet review:** yes` task, one that joins two other groups, and a plan marked `override by user` take no skip
([rule](aggregate-wave-review.md)).

```bash
# Aggregate reviewer returned. A commit that fixes its finding gets its own verify rows for the named task
agx flow log execute review 'wave-1' ok 'cross-task contracts clear' "kind=integration dispatched=$dispatched returned=$returned round=1 blocked=$sec" 'execute verify group-wave-1' --folder '<folder>' || exit $?
# Or: the diff proves that no material integration change exists
agx flow log execute waive aggregate-review ok 'wave-1: <what changed and which relationships you checked>' none 'execute verify group-wave-1' --folder '<folder>' || exit $?
# Either way
agx flow log execute verify 'group-wave-1' ok 'group wave-1 cleared' "commit=$integrated_sha" 'execute run wave 2' --folder '<folder>' || exit $?
# committed storage only
git add -- '<folder>/plan.md' '<folder>/state.tsv' && git commit --only -m 'chore(flow): record wave-1 trail' -- '<folder>/plan.md' '<folder>/state.tsv'
```

The last group's `next` reads `gate close out the branch`, unless a final review is due.

## Final review

Due after the last group clears when two or more groups are
[mutually independent](aggregate-wave-review.md#aggregate-wave-review). With lanes, only the home session runs it, once
every lane has merged. The last group's `next` then reads `execute final review`, and these rows come before its
artifact commit:

```bash
# Final reviewer returned
agx flow log execute review final ok 'cross-group contracts clear' "kind=integration dispatched=$dispatched returned=$returned round=1 blocked=$sec" 'execute verify final' --folder '<folder>' || exit $?
# Or: the whole branch diff proves that no unreviewed relationship between groups changed
agx flow log execute waive final-review ok '<which relationships between groups you checked>' none 'execute verify final' --folder '<folder>' || exit $?
# Either way
agx flow log execute verify final ok '<final review clear, or skipped on that evidence>' "commit=$integrated_sha" 'gate close out the branch' --folder '<folder>' || exit $?
```

## Boundary report

```text
**Wave <N> boundary**
- Shipped: <task>: <files>, commit <sha>
- Verification: <command>: <result, or pending>
- Quality review <group>: <CLEAR, FINDINGS, pending, or waived by the user>
- Aggregate review <group>: <CLEAR, FINDINGS, or pending> (or the line: aggregate review skipped: <evidence>)
- Divergences: <entries, or none>
- Held: <task>: <its question>, or none
- Running now: <every task this wave releases>
Ready for feedback.
```

The last line appears only in `pair` and `auto pause`, and there it ends every wave's report, the final wave included.

## When the user drops a task

Ask nothing. Write one row for the task and one for each dependent, then continue every other task:

```bash
agx flow log execute drop 'task-2' cancelled "$reason" none 'execute continue wave 1' --folder "$folder" || exit $?
agx flow log execute drop 'task-4' cancelled 'depends on dropped task-2' none 'execute continue wave 1' --folder '<folder>' || exit $?
```

A dependent the user has re-planned takes a `pivot` row instead. Commits already made stay unless the user explicitly
confirms a revert.

## Waived gates

Only on the [second ask](../SKILL.md#gates), or on a no to the
[`deepen` question](mode-procedures.md#repeated-trouble-in-a-settled-design). Before writing, list every check the user
declined. Each listed check that reached its second ask gets its own row in the same reply:

```bash
group='wave-1'; tasks='task-1 task-2'; shape='<shape>'
agx flow log execute waive stage-1 ok "task-1, task-2: $reason" none 'execute dispatch wave 1' --folder "$folder" || exit $?
agx flow log execute waive "quality-review $group" ok "$reason" none 'execute aggregate review wave-1' --folder "$folder" || exit $?
# with it, for each task of the group that passed your own verification
agx flow log execute verify 'task-1' ok 'task-1 verified by the controller; quality review waived' "auto:$sha1" 'execute aggregate review wave-1' --folder '<folder>' || exit $?
agx flow log execute waive "verification $tasks" ok "$reason" none 'execute review group wave-1' --folder "$folder" || exit $?
agx flow log execute waive verification-preflight ok "task-1: $reason" none 'execute dispatch wave 1' --folder "$folder" || exit $?
agx flow log execute waive "independence $group" ok "$reason" none 'execute dispatch wave 1' --folder "$folder" || exit $?
agx flow log execute waive wave-pauses ok "$reason" none 'execute run wave 2' --folder "$folder" || exit $?
agx flow log execute waive "deepen $shape" ok "$reason" none 'execute continue wave 1' --folder "$folder" || exit $?
agx flow log execute commit user ok 'controller patch authorized by user' "auto:$patch_sha" 'execute record controller-rule waiver' --folder '<folder>' || exit $?
agx flow log execute waive controller-rule ok "$reason" none 'execute continue aggregate review' --folder "$folder" || exit $?
```

```text
Waived by the user: <check>. <What stays unreviewed or unverified.>
Running now: <every task this releases>
```

## Divergences, orders and stops

Append the `## Divergences` entry or `## Standing orders` line before its row. A commit that departs from a rule carries
that line in [its body](plan-divergence-and-trail.md#user-authorized-divergence). For a rule departure, confirm the
[order](standing-orders.md) before dependent work. Use only its retained preview number `<n>` and hash `<hash>`. Check
the live list and local receipts before relying on either row.

```bash
agx flow log execute diverge 'task-1 files' ok 'commit touched a file its packet did not name' "auto:$sha1" 'execute stage-1 re-review affected packets' --folder '<folder>' --entry last || exit $?
agx flow log execute diverge 'task-1 rule' ok 'user-authorized rule departure' '<folder>/plan.md' 'execute record standing order' --folder '<folder>' --entry last || exit $?
agx flow log execute order '<n>' ok 'record user-authorized rule divergence for task-1' auto 'execute carry divergence to reviewer' --folder '<folder>' --expect-entry '<hash>' || exit $?
agx flow log execute block 'task-3' blocked '<gap or fourth failure>' none 'execute ask about task-3' --folder '<folder>' || exit $?
agx flow log execute pause run pending '<what is unfinished>' none 'execute resume at <step>' --folder '<folder>' || exit $?
```
