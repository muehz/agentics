# Gate emission: which rows, where they go, and how they land

Every completion-mode run writes its rows to a `state.tsv` through `agx flow log`. `check` mode writes nothing: it
produces a pass or fail note, not a completion artifact. [flow-state.md](../../execute/references/flow-state.md) states
the commands, the columns, their closed sets, the exit codes and the append-only contract once. This page says which
rows gate writes, which file takes them, and how the gate stages and commits that file. Call bare `agx flow …`, with the
launcher-path fallback [flow-state.md](../../execute/references/flow-commands.md#commands) gives.

On write refusal or partial write, stop staging and completion until
[recovery](../../execute/references/flow-commands.md#write-recovery). This overrides immediate command delivery for
dependent steps.

## Exact 7-cell syntax and immediate command delivery

Every `agx flow log` call takes all **7 positional cells** in order, quoting any multi-word cell as one argument:

```bash
agx flow log <phase> <event> <target> <status> "<why>" "<evidence>" "<next>" --folder '<folder>'
```

- **Every `next` cell** MUST start with a valid phase name (`intent`, `spec`, `decompose`, `execute`, `gate`) or `done`
  — **never** free prose (such as `"operator ..."`).
- **`pause` MUST include its `<target>` cell** (the branch name or paused item) before `pending`:

    ```bash
    agx flow log gate pause "<target>" pending "<why>" none "gate <next>" --folder '<folder>'
    ```

- **Emit concrete commands immediately:** whenever a step requires logging any row (`na <item>`, `skip <item>`, `waive`,
  `commit housekeeping`, `pause`, verdict, or `done`) or staging `state.tsv` (`git add -- '<resolved state.tsv>'`),
  ALWAYS emit the exact concrete commands immediately in that turn — never defer ("not written yet / I can list the
  command later") and never write `"Recorded:"` while omitting the `agx flow log` command.

## The rows

| Row                                        | Written when                                                                      | Mode            |
| ------------------------------------------ | --------------------------------------------------------------------------------- | --------------- |
| the verdict: `branch`, `release`, `change` | once per run, after the mode's artifact exists, or at a stop                      | all three       |
| `waive <what>`                             | once a process gate yields or a finding disposition requires a waiver             | branch, release |
| `commit <kind>`                            | after a non-artifact commit or confirmed attribution in Step 11                   | branch          |
| `approve <artifact>`                       | on the user's answer to Step 5's question, or to Step 8's approval question       | branch          |
| `escape`                                   | when Step 8 finds a Critical or Important defect that an earlier review cleared   | branch          |
| `pause`                                    | after the verdict row, when the run stops before a destination                    | branch          |
| `done`                                     | last, after a local merge or a discard has deleted the branch                     | branch          |
| `skip <item>`, `na <item>`                 | for a release checklist item or a change record section skipped or not applicable | release, change |
| `bind`                                     | through `flow bind`, once, after the gate resolves a flow it did not create       | branch          |

A row written mid-run stays written when the run stops later, so a stop never loses a decision the user already made.

## The verdict row

| Cell       | Value                                                                                                          |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| `phase`    | `gate`                                                                                                         |
| `event`    | the mode: `branch`, `release`, or `change`                                                                     |
| `target`   | the mode's operand: the branch name, the tag, or the change id                                                 |
| `status`   | from the table below                                                                                           |
| `why`      | one line that names what the verdict rests on, e.g. `tests 31/31, review 0 Important open, 1 finding accepted` |
| `evidence` | the PR number, tag, or change-record path the mode produced, or `none`                                         |
| `next`     | the first word names the phase that does the remaining work, then one line says what to do                     |

When branch mode can no longer read the branch name (the branch was deleted and the session file is gone), the `target`
is `name:lost`. No real branch can match it, because git forbids `:` in branch names.

For branch mode, the gate status of Step 11 decides `status` and `next`. The first row that matches wins:

| Situation                                                               | `status`    | `next` starts with |
| ----------------------------------------------------------------------- | ----------- | ------------------ |
| The user confirmed a discard                                            | `cancelled` | `done`             |
| Tests failed (accepted or not), or a local merge's merged result failed | `failed`    | `execute`          |
| Tests not run or deferred, with no pointer                              | `blocked`   | `gate`             |
| `NOT READY`, or a stop before a destination                             | `pending`   | `gate`             |
| `READY`, with a whole-plan local merge                                  | `ok`        | `done`             |
| `READY`, with a single-slice local merge or any other destination       | `ok`        | `gate`             |

A waived step does not change the status by itself: the `waive` row is its record, and the verdict's `why` names it. No
status records an unverified check as passed. Release and change use the same five statuses, mapped by the tables in
[release-workflow.md](release/release-workflow.md#write-the-rows) and
[change-workflow.md](change/change-workflow.md#write-the-rows).

For a `next` starting with `gate`, apply [routing Step 4](../../routing/SKILL.md#step-4--post-delegation-verification).
The row alone never requests completion.

On a slice or lane branch bound with a slice, the verdict row MUST carry the branch's `slice=<id>` key-value pair in its
`evidence` cell (for example `slice=S2`, or `<evidence> slice=S2`), so the verdict covers that slice only
([Slice scope](../../execute/references/flow-commands.md#slice-scope)). `agx flow log` appends it automatically when run
on a slice-bound branch; include `slice=<id>` explicitly in `evidence` when showing or handing over the verdict row
command.

## The `waive` row

Use [process gate timing](../../routing/references/contracts/gates.md#process-gate). Listing a cost beside options,
reporting a hold, or showing a NO-GO summary does **not** count as a prior decline. A stop or the user's **first** plain
decline (`"skip it"`, `"no"`, `"ship it"`, `"proceed anyway"`) gets **only** the one-sentence cost and a wait — write
ZERO `waive` row, emit ZERO `READY`, and draft ZERO PR. When pausing a branch check for that decision, follow
[Stops](branch/branch-workflow.md#stops) for a pending verdict and pause. Preserve the check, scope, any warning already
given and pending work in the pause row's reason. On resume read those records first. Only a **second** decline for that
same check (or its explicit preselected flag) yields and writes the `waive` row once. Reuse a valid waiver for that
decision without another row. Report what remains unverified.

| Cell       | Value                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `event`    | `waive`                                                                                                                                     |
| `target`   | what was declined: a branch target below, or a release checklist item (quoted as one argument if multi-word)                                |
| `status`   | `ok`                                                                                                                                        |
| `why`      | the user's explicit reason in their words, or literally `none given` when none was stated (never invent a reason like `after cost warning`) |
| `evidence` | `issue=<link>` for a deferred finding, else `none`                                                                                          |
| `next`     | the `next` of the row before it (must start with a valid phase or `done`)                                                                   |

Always emit the full 7-cell `agx flow log gate waive "<target>" ok "<why>" "<evidence>" "<next>" --folder '<folder>'`
command immediately when the waiver is granted.

Branch mode's targets are `docs-refresh`, `review`, `converge`, `tests`, `work-folder`, `security-depth`, and
`finding <lane> <locator>`. Release mode writes `waive <item>` when the user proceeds past a failed or skipped checklist
item. `<item>` is the section's name (`artifact`, `migrations`, `flags`, `rollback`, `ci`, `on-call`, `comms` or
`window`), followed by `:<check>` when the section has more than one check — keep distinct checks separate and ALWAYS
use the canonical target `waive ci:required-checks` for failed required CI checks (never `waive ci:<individual-check>`
and never collapse `ci:required-checks` and `ci:security-scan` into `waive ci`;
[release-workflow.md](release/release-workflow.md#item-outcomes)). Change mode writes no `waive` row; its `skip` and
`na` rows name a record section.

A finding's `<lane>` preserves the exact casing of the review lane that reported it (for example `Standards`, `Spec`,
`Security` — as in `waive finding Standards path/to/file.ts:42`), or lowercase `audit`, `red-commit` or `trail` for the
Step 8 checks. Its `<locator>` is the first of these that the finding has: `<path>:<line>`, `<path>`, `commit:<sha>` for
a finding about one commit (an unaccounted or mismatched commit, or a red commit's later test change), or
`task:<task-id>` for a trail finding about a task. An audit finding from an `invalid:` line takes `task:<target>` with
the invalid row's target, as in `task:task-3` for an invalid `verify task-3` row, `task:red-task-3` for an invalid
`verify red-task-3` row, or `task:fix` and `task:red-fix` on a small fix. The row records the answer. `flow status`
prints one `waivers:` line per valid row, marked `attested` when this clone's ledger holds it
([Reading the state](../../execute/references/flow-commands.md#reading-the-state)). When several lines name one target,
the latest decides. Use [Step 8 item 7](branch/review-and-audit.md#step-8-review-and-audit) for exact matches,
exceptions and repeat questions. A waiver records a finding decision only. Keep any linked deferral distinct from
acceptance. Neither supplies missing proof or clears unexplained work for execution.

## The `commit` row

Use [Commit rows](branch/branch-workflow.md#commit-rows) in the same turn, with `auto:<sha>`. For unexplained work only
[Step 11](branch/propose-and-execute.md#step-11-propose-the-next-step) with confirmed ownership earns `commit user`.
Require local attestation and write no waiver or verification for it.

## The `approve` row

Record only the user's answer for that version. For reconciliation apply
[Step 5](branch/branch-workflow.md#step-5-reconcile-divergences)'s full byte checks before Approve or Keep. A yes
additionally requires [the approval guard](../../execute/references/flow-approval-and-audit.md#the-approval-guard) with
`--expect-blob` and the offered `text=` hash from `flow status`. A no writes `declined` with evidence `none`, after
verified restoration for Keep. Never carry an approval over Gate's edit. Successful plan comparison alone writes no
approval.

## The `escape` row

When the gate finds a Critical or Important defect that an earlier review cleared, it writes one `escape` row with phase
`gate`, status `failed`, and the evidence
`found-by=gate severity=<critical|important> review=<plan|packet|quality|integration> word=<the lane's own word>`. The
row copies the `next` of the row before it. `target` is the task, group or `final` whose commit introduced the defect,
from the flow's `verify` rows. `review=` names the review that cleared it: `quality` for a group's quality review,
`integration` for a group or final integration review, and `packet` or `plan` when only those covered it.

## The `done` row

After a local merge or a discard, and only once the branch is deleted, write `done` last. Nothing writes after it,
because a later row makes the flow open again. A merge that left the branch in place writes no `done`.

| Cell       | Value                                                |
| ---------- | ---------------------------------------------------- |
| `event`    | `done`                                               |
| `target`   | the branch                                           |
| `status`   | `ok`                                                 |
| `why`      | the destination, e.g. `merged locally into the base` |
| `evidence` | the merge commit as `commit=<sha>`, or `none`        |
| `next`     | `done merged` or `done discarded`                    |

A draft pull request writes no `done`. Its flow closes when the pull request merges and the default branch's tip holds
an `ok` verdict for the whole plan, or, under the `local` storage setting, when `routing` writes the `done` row
([Closing a flow](../../execute/references/flow-commands.md#closing-a-flow)). A **single-slice** branch's local merge
writes **NO `done` row** either, and its verdict row `next` MUST NOT start with `done` (use `gate`, e.g.,
`"gate merge remaining slices"`): the flow closes only when every slice has merged. `release` and `change` modes write
no `done` row.

## Where the rows go

Run `flow where` from the feature worktree. The rows go to the printed flow's `state.tsv`. On exit 3, after the user
named no folder, on a small fix (exit 5), and on the default branch or a detached `HEAD`, pass
`--folder <work-root>/unassigned`. Gate never creates a work folder.

`<work-root>` is `docs/specs`, or the directory `AGENTS.md`, `CLAUDE.md`, or `.claude/CLAUDE.md` names, as
[repo-conventions.md](../../routing/references/repo-conventions.md#work-root) resolves and validates it. A directory
other than `docs/specs` also needs the `FLOW_WORK_ROOT` prefix on every `flow` call
([flow-state.md](../../execute/references/flow-state.md#where-it-lives)). Substitute it in every command and in every
path shown to the user. `--folder` takes the same logical path under both storage settings; under `local` the file
itself is in the [clone-local store](../../execute/references/flow-state.md#storage).

Options 1 and 4 resolve the folder before the merge or the discard and pass `--folder` on every later call, because the
shell then stands on the base, where `flow where` finds no flow for this branch. After a discard, a folder that existed
only on the deleted branch holds no `state.tsv` in the current checkout, and `flow log --folder` would create it; the
rows go to `<work-root>/unassigned` instead, and the report says so.

`flow bind` runs in branch mode's Step 2, right after the flow is resolved and before any row, and never after `done`,
because `bind` copies the `next` of the last row and would make the flow open again. It refuses the default branch, so
Option 1 commits the `bind` row on the feature branch before its merge. A discard named in advance binds nothing,
because a `bind` row on the feature branch is deleted with it.

## Stage and commit what the run wrote

Under the `local` storage setting nothing is staged or committed: the clone-local store is not in the repository. Under
`committed`, run `git add -- <the state.tsv just written>` on its own after the last row, and report a failure.

| Mode and destination                 | Commits                                                        | Pushes                                                                         |
| ------------------------------------ | -------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| branch, Option 1 (merge)             | the `bind` row before the merge; the rows on the base after it | no                                                                             |
| branch, Option 2 (draft PR or stack) | on the feature branch                                          | to the pull request branch, through `git push`, under Option 2's authorization |
| branch, Option 3 (keep), or a stop   | on the feature branch                                          | no                                                                             |
| branch, Option 4 (discard)           | no; the rows stay staged                                       | no                                                                             |
| `release`, `change`                  | no; the rows stay staged                                       | no                                                                             |

The commit names the one `state.tsv` path, runs every hook, and stops for a decision when another path is staged. It is
artifact-only, so it needs no row. A run with no push authorization commits and stops before the push.

**Why the rest stay staged.** A discarded branch is gone, and a commit in the base checkout would change a branch the
user never asked to change. `release` and `change` usually run on the default branch and make no commit of their own.
For these — including every `release` and `change` report — name the resolved `state.tsv` path explicitly and report its
rows as staged and uncommitted, for the user's next commit to carry.
