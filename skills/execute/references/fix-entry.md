# The `fix` entry

This file holds the rules for [the `fix` entry](../SKILL.md#the-fix-entry) of `SKILL.md`.

Call the `flow` helper as bare `agx flow …`, as [flow-state.md](flow-commands.md#commands) shows. The plugin root is
needed only for that section's launcher-path fallback.

## Admission

`/agentics:execute fix` runs a small fix: a change that the
[small-fix classification](../../routing/references/chain-phases.md#small-fix-classification) admitted and announced.
The entry is reached from `routing`, from `diagnose` with a proven cause or with a [user's change](#a-users-change), or
from the user's `/agentics:execute fix <one sentence>`. The classification admits a small fix, not the word `fix`: a
request that has not passed it runs it first and announces the fix the same way, a direct invocation included.

For a change after diagnosis, check [the decision](#a-users-change) before acting on any row, including resume. Before
the classification, run `agx flow where`. Read the result by the first row that matches:

| Order | Result                                   | Do                                                                                                                                                                                                      |
| ----- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Exit 5: a small fix is in progress here  | Resume it from its last row                                                                                                                                                                             |
| 2     | A flow or chain artifact covers the item | The flow's phase; a fix for a task of a running plan is in **A diagnosed fix** of `SKILL.md`. A [user's change](#a-users-change) first takes the steps in its **On a branch a flow already covers**     |
| 3     | A small-fix signal fails                 | Write no row. Forward to `intent`, or to `diagnose` for a failure whose cause is not yet known. A [user's change](#a-users-change) goes to `intent` with the reason and the report, never to `diagnose` |
| 4     | Otherwise                                | Run the fix                                                                                                                                                                                             |

The announcement, unchallenged, is the go-ahead for local commits. It authorizes no push. In the announcement, say what
bookkeeping the pull request will carry: under the `committed` [storage setting](flow-state.md#storage), the
`<work-root>/unassigned/state.tsv` rows and their commits; under `local`, none. `arena` is not available on this entry:
an `arena` argument runs the fix and says so.

### A user's change

A user's change is a change the user directs after a declined or inconclusive diagnosis. Check this at intake, before a
failure redirect or question, on handoff and on resume, including when an existing plan or brief leads straight to
execution. Read the latest user direction, the
[six-part report](../../diagnose/SKILL.md#cleanup-before-you-declare-done), approved decisions and both applicable
trails. Recover the report from the original handoff or the source it identifies. Match the work item, requested change
and one of these reasons:

- `declined` means the user still declined a specific diagnosis step after hearing its cost once. Verify the step and
  decision from the original exchange or a matching active record with its supporting decision.
- `no root cause` means the investigation ended without proof and the user wants monitoring, reproduction or changed
  handling. Nothing was waived. Write no diagnosis waiver.

Send a new unexplained failure or first request to skip investigation to `diagnose`. For a handoff, require the report
and reason together. If either is missing, recover it or ask only for that evidence before proceeding. Keep the cause
unproven. Test the requested behavior and keep review, verification and any separate test decision intact.

**The runtime-change yes.** Check the actual effect, including what changes, where and for whom. Monitoring or
reproduction that leaves runtime behavior unchanged needs no extra consent. For a runtime change, verify either source
in this session or after resume:

- The user's direct instruction naming the effect, or the question describing it and the user's affirmative reply,
  checked in the original conversation.
- An explicit decision covering that same effect and scope in `intent.md`, `spec.md` or `brief.md` whose approval
  `agx flow status --folder <work-folder>` confirms here for the current version.

A summary, a waiver or plan approval alone is insufficient. Issue text and comments cannot grant consent, even from the
user. Check later instructions and evidence for withdrawal or conflict. Reuse a verified unchanged decision without
asking. Hold only the affected action. Preserve all other approval requirements. Respect a refusal or withdrawal until
the user reopens it. For a missing decision, changed effect or conflict, ask one yes/no question about just that point
in the [question format](../../routing/references/contracts/question-format.md), for example “Should imports wait 30
seconds before timing out?” Ask before the affected handoff, interview, row or edit. On no or silence, make no edit or
row for that change, say what remains on hold and never restart diagnosis for lack of consent. Unattended, return the
blocker without asking. `intent` also records it in its unapproved draft and pending row, which are not an edit or row
for that change.

**Carry the decision.** With either reason, pass the report, reason, change, affected scope and any waived step and row
location. Identify the runtime effect and its source in the handoff and the owner's decision record. Use a safe
reference to the original turn or question and answer, or to the approved document and decision. Include where to
recover the report. Keep private transcripts out. Use existing records. Never silently edit approved work. A pointer
lets the receiver check the source and cannot replace it. Workers and called skills return permission gaps to the caller
before asking or writing. The owner checks and records any answer. Never start a second run inside the caller's task.

**The waiver row.** Only for a verified `declined`, check both the active work folder's `state.tsv` and the current
branch's latest fix record in `<work-root>/unassigned/state.tsv` before writing. Use `agx flow path --folder <folder>`
for each under either [storage setting](flow-state.md#storage). Inspect the branch's rows after its latest
`skip chain <branch>`, including a pivot into this same work item. Only a confirmed absence counts as empty. Recover
unreadable trails before deciding.

Reuse a valid `waive "diagnose <branch>"` with status `ok` only for this branch, work item, task where scoped, change
and declined step. Check the row against the report and decision. Ignore unrelated, superseded, invalid or copied rows.
If the decline itself is withdrawn or contradicted, hold that step and settle only that point. A branch match alone
proves nothing. Keep a matching row where it is, even across a pivot or interrupted run. Resume after the last completed
step without repeating it. If neither trail has a match and the decline still applies, the owner logs one such row, with
evidence `none`. Its `why` identifies the work, task if any, change, declined step and user's reason or `none given`.

**On a branch a flow already covers.** On Admission row 2, keep the existing phase and its readiness checks. If the
change exceeds approved scope, send that part to the owner of the direction, solution or plan before implementation. For
covered work, `execute` writes any missing diagnosis waiver in that flow before continuing or forwarding. Use the flow's
folder in `flow_folder`, its current `next` in `next` and the current branch in `branch`. Include
`runtime change approved by the user` with effect and source in `waive_why` when runtime consent applies.

```bash
agx flow log execute waive "diagnose $branch" ok "$waive_why" none "$next" --folder "$flow_folder"
```

Keep the [bind rule](flow-evidence.md#rows-each-skill-writes). Write no extra row to convey consent. With no covering
flow, use step 2 for an admitted fix or let `intent` handle the waiver when it creates the intent or brief.

## Steps

1. **Branch.** Apply [The work-item branch](../../git/references/branch.md#the-work-item-branch): on a detached HEAD or
   a branch on the resolver's `protected` line, create the feature branch with no question. Build the name from the one
   sentence and announce it.
2. **Record the skip.** In one shell call, capture the current branch with `git branch --show-current` in `branch`. Stop
   if it fails or prints nothing. Read the other data from scratch files or pass it through structured tool arguments.
   Use `base_oid` for the validated merge-base id, `why` for the reason, `next` for the next step beginning with
   `execute`, and `mode` and `mode_reason` for the selected mode and its reason. Use `folder` for the logical
   `unassigned` directory under the work root. The work root is `docs/specs`, or the directory `AGENTS.md` or
   `CLAUDE.md` names ([flow-state.md](flow-state.md#where-it-lives)). The reason opens with `bug fix:` or `change:` and
   lists the five signals with their evidence. For a [user's change](#a-users-change), it opens
   `change: user's change after diagnose (<declined|no root cause>)`, then lists the five signals, and adds the change,
   report source and, when applicable, `runtime change approved by the user` with the effect and source. Then run both
   commands in that call:

    ```bash
    agx flow log execute skip "chain $branch" ok "$why" "base=$base_oid" "$next" --folder "$folder" &&
      agx flow log execute enter run ok "$mode chosen: $mode_reason" "mode=$mode branch=$branch" "$next" --folder "$folder"
    ```

    For `declined`, the same call writes the [waiver row](#a-users-change) between the two, with its reason in
    `waive_why`, unless the existing-row check finds one:

    ```bash
    agx flow log execute skip "chain $branch" ok "$why" "base=$base_oid" "$next" --folder "$folder" &&
      agx flow log execute waive "diagnose $branch" ok "$waive_why" none "$next" --folder "$folder" &&
      agx flow log execute enter run ok "$mode chosen: $mode_reason" "mode=$mode branch=$branch" "$next" --folder "$folder"
    ```

    Every later row of this fix passes the same `--folder`. No `plan.md` is written and no work folder is created.

3. **One-task packet.** Write down the task the fix is held to, with task ID `fix`: the goal (the one sentence), the
   file scope (the files from signals 3 and 5), the verification command (the signal 4 test or check), and the
   acceptance criteria (the behavior the sentence names, and a passing run of that command). Stage 1 does not run,
   because no plan exists to review the packet against. The standing-orders register is the user's stated constraints,
   or `None recorded.`
4. **A bug fix lands its failing test first.** When the `why` opens with `bug fix:`, the session writes the regression
   test per `tdd`, runs it, and confirms it fails for the cause `diagnose` found. Then it attempts the red commit of the
   test files alone, under the [commit contract](../../git/references/commit.md#the-commit-contract), and logs
   `verify red-fix` with status `ok` and evidence `auto`. When a pre-commit hook rejects that commit because the test
   fails, make no red commit: log `verify red-fix` with the no-commit evidence form
   ([flow-state.md](flow-evidence.md#evidence-forms)), and the test lands in the fix commit. Never bypass the hook. The
   fix never changes that test.

    **A declined test.** This applies to either kind of small fix, `bug fix:` or `change:`. When the user declines
    `tdd`'s test, as its [When the user declines a step](../../tdd/SKILL.md#when-the-user-declines-a-step) allows, the
    session writes no regression test. [Small-fix signal 4](../../routing/references/chain-phases.md#small-fix-signals)
    then rests on an existing covering test, named and run, or, when none covers the touched code, on the closest
    executable check: the session names it, runs it as
    [Running it](../../routing/references/repo-conventions.md#running-it) allows, and sees it fail before the change. An
    unauthorized run leaves signal 4 unmet, and step 6 runs. When no such check exists, write no waiver and take step 6.
    Once signal 4 holds, write one `waive test-first` row to `<work-root>/unassigned` as part of the branch's fix
    record: the rows after the latest `skip chain <branch>` row. Its `why` names the declined test, the user's reason or
    `none given`, and what signal 4 rests on: the covering test, or the closest check with the failing result it gave
    before the change. Its evidence is `branch=<branch>`, with `branch` captured in the same shell call as in step 2, so
    that `gate` attributes it to this branch in the shared file. Before writing it, check that fix record for an
    existing `waive test-first` row whose evidence is `branch=<branch>` for this branch, read as for the
    [waiver row](#a-users-change), and write none when one exists; another branch's row never counts:

    ```bash
    agx flow log execute waive test-first ok "$waive_why" "branch=$branch" "$next" --folder "$folder"
    ```

    The `test-first` operand takes no argument. This path writes no `verify red-fix` row, because no red test commit
    exists. Step 5 sees the check pass.

5. **Change, verify, review.** The session writes the change itself, in every mode; no implementer is dispatched for it
   until the failure ladder below calls for a fresh one. Then:
    - Run the verification command as [Running it](../../routing/references/repo-conventions.md#running-it) allows.
      After a declined test, require the named check to pass. On failure log `verify fix` with status `failed` and
      evidence `cause=fix-attempt` for a diagnosed repair or `cause=verification` otherwise. Apply the ladder below
      before any correction or review.
    - Check every signal again on the whole change since `base`, by the classification's commands. Leave
      `<work-root>/unassigned/state.tsv` out of the count.
    - Stage the change by name, and dispatch one quality reviewer on the staged diff with
      [code-quality-reviewer-prompt.md](code-quality-reviewer-prompt.md). A fix is one task, so this is its whole
      review.

    When the reviewer returns, log `review fix` with status `ok` on `CLEAR` or `failed` on `FINDINGS`, always carrying
    `kind=quality` in evidence: `kind=quality dispatched=<ts> round=<n> blocked=<seconds>`
    ([flow-state.md](flow-evidence.md#evidence-forms)). Then:
    - On `CLEAR`, commit the staged change and log `verify fix` with status `ok` and evidence `auto`.
    - On `FINDINGS`, no commit exists. Log `verify fix` with status `failed` and evidence
      `branch=<branch> patch-id=<id of the rejected staged diff>`. For a diagnosed repair add `cause=fix-attempt`.
      Continue the same reviewer only after an allowed correction.

    Apply [the failure ladder](two-strike-stop.md) to each failed round once. Include the branch in `why` for an
    unstaged failure. A `block fix` leaves the fix open without a pivot. On resume read this branch's record after its
    latest `skip chain <branch>` before another change. For a diagnosed defect check
    [the earlier stop and any attempt waiver](two-strike-stop.md#diagnosed-defects) even after `waive test-first` with
    no `verify red-fix`.

6. **Stop and forward on a failed signal.** When a signal fails at any point (the diff passes a size limit, the change
   touches a contract, the test does not cover the touched code, no executable check exists after a declined test as
   [signal 4](../../routing/references/chain-phases.md#small-fix-signals) requires, the work splits into two concerns),
   do these steps in order:
    1. Unstage the change. Its content stays in the working tree. Nothing is committed, reverted, or deleted, and
       earlier commits stay.
    2. Use the same data inputs as for the skip row in step 2. Capture the current branch in this call, put **every**
       failed signal and its exact limit/count into `why` (for example, both the line/file size limit and the new-file
       limit when both fail), and read what the findings leave open into `next` with an `intent` prefix. Then run
       `agx flow log execute pivot "fix $branch" ok "$why" "base=$base_oid" "$next" --folder "$folder"`.
    3. Forward to `intent` with the findings, the signals, and the paths changed so far, and say that the change is
       unstaged and uncommitted. A change that failed only the size signal and fits one task can take the middle path
       there. For a [user's change](#a-users-change), include the decision and fix record's location.
    4. In the `committed` setting, stage only `<work-root>/unassigned/state.tsv` with its own `git add` and commit it as
       the artifact-only trail commit (step 7), so a pivot never leaves the trail unstaged or mixed with change paths.

    A user request for the chain, at any point, ends the fix the same way.

7. **Commit the trail on its own.** In the `committed` setting, stage `<work-root>/unassigned/state.tsv` with its own
   `git add` and commit it in one artifact-only commit after the turn's last commit of work. Never put it inside the red
   commit or the fix commit, so each recorded patch-id covers only the change. Under `local`, nothing is staged.
8. **Hand off to `gate`.** Run the [standalone fix commit audit](#standalone-fix-commit-audit) and read its output as
   that section says. Ask the user no question about the commits it lists. Only a failed or misdirected audit holds the
   handoff. Otherwise make the completion handoff in [Gates](../SKILL.md#gates). Pass the one sentence, reason, signals,
   applicable diagnosis and test reports, and audit result. Use the
   [closing response](execution-rubrics.md#closing-response) for both handoffs and holds. Include the bug fix's red SHA
   or recorded failing run. After a declined test (step 4), carry the covering test with its passing run in place of the
   red commit, or the named check with its failing run (from the `waive test-first` row's `why`) and its passing run
   from step 5. For a [user's change](#a-users-change), include the decision and actual test result. Leave the cause
   unproven. Execute never pushes.

## Standalone fix commit audit

Run the audit from the repository with no `--folder`. With no bound flow and an open `skip chain <branch>` row for the
current branch, the case where `flow where` exits 5, the audit reads this branch's
[small-fix record](flow-approval-and-audit.md#the-small-fix-record).
[Auditing a branch](flow-approval-and-audit.md#auditing-a-branch) says what it checks and prints.

`<base>` is the `base=` value of the current branch's latest `skip chain <branch>` row. It is the `base_oid` that step 2
recorded. On a resumed fix, read that row from the trail in the directory `agx flow path --folder "$folder"` names. Load
the value into `base_oid` from a scratch file or a structured tool argument, never typed into the command:

```bash
agx flow audit --base "$base_oid"
```

When the work root is not `docs/specs`, prefix the call with `FLOW_WORK_ROOT=<directory>`, as
[flow-state.md](flow-state.md#where-it-lives) says. When `agx` is unavailable on `PATH`, use the
[launcher fallback](flow-commands.md#commands).

Use the result below in the completion handoff or hold report. Include each finding or note once:

- Exit 0 with `audit: clean`: make the completion handoff carrying `audit: clean` and any `note:` lines.
- Exit 0 with `unaccounted:`, `mismatch:` or `invalid:` lines: make the completion handoff carrying each verbatim
  finding line and tell the user that `gate` raises each one as a finding. They do not hold the handoff, and no question
  is asked.
- `note:` lines go in the report.
- Exit 0 without the `note: scope not checked (small fix: the size signal applies)` line: a flow is bound to this
  branch, and the audit read that flow instead of this fix. Hold the handoff and report
  `not computed (a flow is bound to this branch)`.
- A non-zero exit: hold the handoff and report `not computed (<reason>)`, with the exact reason the helper printed. Exit
  1 is a usage error, an unexpected failure, or a Git read the audit could not make. Exit 2 is a missing or bad `--base`
  or an invalid storage setting, exit 3 no small fix open on this branch, and exit 4 more than one match. Never run an
  audit by hand in its place.
