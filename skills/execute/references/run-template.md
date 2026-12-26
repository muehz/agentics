# Run template

The literal lines of a run, in order. A live run writes each part when it happens. A
[reply-only run](../SKILL.md#reply-only-run) copies the whole template and fills it in.

- Write every line that applies. Never replace one with a sentence about what you will do later.
- Fill in each `<slot>`. Replace a `$variable` with its value when the conversation or a command supplies it. Keep the
  variable only for a value the run has yet to produce.
- A row's status is the real verdict. In a reply-only run, end a line whose result doesn't exist yet with
  `# pending: <what it waits for>`. A `pending` line is a proposal, never a claim.
- Repeat **Each task** per task, and **Wave end** to **Boundary report** per wave.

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

```bash
# Approval, by the cases of Step 0. Recorded already: leave this line out. Stated but not recorded: write it. In a reply-only run a hash you weren't given is `pending`.
# A yes given now, or a standalone plan or inline task the user asked to run directly: write it. Otherwise ask first.
agx flow log execute approve plan.md ok "<tier and signals, or n/a: no spec>; <the user's words>" auto "execute enter run" --folder "$folder" --expect-blob "$plan_hash"
# mode is auto, pair or arena; with wave pauses the why reads "auto with wave pauses"
agx flow log execute enter run ok "auto chosen: default mode" "mode=auto branch=$branch" "execute run wave 1" --folder "$folder"
agx flow bind --folder "$folder"
# One row per group that fails an independence check
agx flow log execute demote wave-1 ok "<task pair>: <failed check>" none "execute run wave 1 one task at a time" --folder "$folder"
git add -- "$folder/plan.md" "$folder/state.tsv" && git commit --only -m "chore(flow): record approved plan and enter run" -- "$folder/plan.md" "$folder/state.tsv"
```

A run from a brief has no `plan.md`: use `brief.md` in the `approve` row and both Git commands.

## Each task

```bash
git add -- <task files> && git commit --only -m "<type>(<scope>): <summary>" -- <task files>
agx flow log execute verify task-1 pending "task-1 committed, awaiting verification and review" "auto:$sha1" "execute verify task-1" --folder "$folder"
<task-1 verification command>
```

When that verification fails, or the quality reviewer rejects the commit, write all of this:

```bash
agx flow log execute verify task-1 failed "<failing check or finding>" "auto:$sha1" "execute revert and retry task-1" --folder "$folder"
git revert --no-edit "$sha1"
agx flow log execute revert task-1 ok "reverted rejected task-1 commit" "auto:$rev_sha" "execute retry task-1" --folder "$folder"
# auto and arena: re-dispatch the implementer with the finding. pair: fix it in this session.
git add -- <task files> && git commit --only -m "<type>(<scope>): <summary>" -- <task files>
agx flow log execute verify task-1 pending "task-1 retry committed, awaiting verification and review" "auto:$fix_sha" "execute verify task-1" --folder "$folder"
```

## Wave end

```bash
<integration command, plus the Outcome proof on the skeleton wave>
agx flow log execute verify wave-1 ok "wave-1 integration verification passed" "commit=$integrated_sha" "execute review group wave-1" --folder "$folder"
```

## Group reviews

One row per reviewer return: `failed` for `FINDINGS`, `ok` for `CLEAR`. After a rejection, continue the same reviewer,
raise `round`, and give the task's `ok` row the retry's SHA.

```bash
agx flow log execute review wave-1 ok "group wave-1 cleared" "kind=quality dispatched=$ts round=1 blocked=$sec" "execute record task verdicts" --folder "$folder"
agx flow log execute verify task-1 ok "task-1 verified and cleared by quality review" "auto:$sha1" "execute aggregate review wave-1" --folder "$folder"
```

Then the aggregate review, or its evidenced skip. Write one, never both:

```bash
# Aggregate reviewer returned
agx flow log execute review wave-1 ok "cross-task contracts clear" "kind=integration dispatched=$ts round=1 blocked=$sec" "execute verify group-wave-1" --folder "$folder"
# Or: the diff proves that no material integration change exists
agx flow log execute waive aggregate-review ok "wave-1: <what changed and which relationships you checked>" none "execute verify group-wave-1" --folder "$folder"
# Either way
agx flow log execute verify group-wave-1 ok "group wave-1 cleared" "commit=$integrated_sha" "execute run wave 2" --folder "$folder"
git add -- "$folder/plan.md" "$folder/state.tsv" && git commit --only -m "chore(flow): record wave-1 trail" -- "$folder/plan.md" "$folder/state.tsv"
```

The last group's `next` reads `gate close out the branch`.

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
agx flow log execute drop task-2 cancelled "<the user's reason, or none given>" none "execute continue wave 1" --folder "$folder"
agx flow log execute drop task-4 cancelled "depends on dropped task-2" none "execute continue wave 1" --folder "$folder"
```

A dependent the user has re-planned takes a `pivot` row instead. Commits already made stay unless the user explicitly
confirms a revert.

## Waived gates

Only on the [second ask](../SKILL.md#gates). Before writing, list every check the user declined. Each listed check that
reached its second ask gets its own row in the same reply:

```bash
agx flow log execute waive stage-1 ok "task-1, task-2: $reason" none "execute dispatch wave 1" --folder "$folder"
agx flow log execute waive "quality-review wave-1" ok "$reason" none "execute aggregate review wave-1" --folder "$folder"
# with it, for each task of the group that passed your own verification
agx flow log execute verify task-1 ok "task-1 verified by the controller; quality review waived" "auto:$sha1" "execute aggregate review wave-1" --folder "$folder"
agx flow log execute waive "verification task-1 task-2" ok "$reason" none "execute review group wave-1" --folder "$folder"
agx flow log execute waive verification-preflight ok "task-1: $reason" none "execute dispatch wave 1" --folder "$folder"
agx flow log execute waive "independence wave-1" ok "$reason" none "execute dispatch wave 1" --folder "$folder"
agx flow log execute waive wave-pauses ok "$reason" none "execute run wave 2" --folder "$folder"
agx flow log execute commit user ok "controller patch authorized by user" "auto:$patch_sha" "execute record controller-rule waiver" --folder "$folder"
agx flow log execute waive controller-rule ok "$reason" none "execute continue aggregate review" --folder "$folder"
```

```text
Waived by the user: <check>. <What stays unreviewed or unverified.>
Running now: <every task this releases>
```

## Divergences, orders and stops

Append the `## Divergences` entry or `## Standing orders` line before its row.

```bash
agx flow log execute diverge "task-1 files" ok "commit touched a file its packet did not name" "auto:$sha1" "execute stage-1 re-review affected packets" --folder "$folder" --entry last
agx flow log execute diverge "task-1 rule" ok "user-authorized rule departure" "$folder/plan.md" "execute record standing order" --folder "$folder" --entry last
agx flow log execute order 1 ok "record user-authorized rule divergence for task-1" auto "execute carry divergence to reviewer" --folder "$folder"
agx flow log execute block task-3 blocked "<gap or fourth failure>" none "execute ask about task-3" --folder "$folder"
agx flow log execute pause run pending "<what is unfinished>" none "execute resume at <step>" --folder "$folder"
```
