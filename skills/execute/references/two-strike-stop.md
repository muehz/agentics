# Two-strike stop

This file holds the rules that the `Two-strike stop` section of [`SKILL.md`](../SKILL.md#two-strike-stop) points to.

The plan marks each task `**Role:** outcome` or `**Role:** support`. A `support` task is one the Outcome proof command
still passes without. The stop below applies to both roles.

## One ladder per task

Check [diagnosed defects](#diagnosed-defects) before any retry, including after review or resume. That stop takes
precedence over the ladder below. Read the task's rows across sessions. Count each failure once against the task being
worked, never against another task whose files a fix touched.

| Failure                                                                    | The row that records it                                           |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| A correction that the next review or verification still does not pass      | `verify <task-id>` with status `failed`, evidence `auto:<sha>`    |
| A commit that fails the controller's own verification                      | `verify <task-id>` with status `failed`, evidence `auto:<sha>`    |
| A failed continuation of an isolated packet (a conflict or a failed check) | `verify <task-id>` with status `failed`, evidence `cause=repair`  |
| A `REVISE` from the Stage 1 reviewer                                       | `review <task-id>` of kind `packet` with status `failed`          |
| A second `NEEDS_CONTEXT` return on the same packet                         | `verify <task-id>` with status `failed`, evidence `cause=context` |
| A red leg whose test passes, or fails for another reason                   | `verify <task-id>` with status `failed`, evidence `cause=red`     |

The count is the number of those rows written since the task's latest `pivot <task-id>` or `unblock <task-id>` row, or
since the run began when it has neither. After an `unblock` row the ladder is shorter, so the answer's two attempts
hold: the granted fresh implementer works from count 0, its first failure goes back to it, and its second failure stops
the task as count 4 does.

Each row below IS the immediate action taken **on reaching that count** (never run an extra attempt on the previous
worker before advancing, and never log `pivot` when switching from worker 1 to worker 2):

| Count reached | Immediate action                                                                                                                                                                                                                                                                                                     |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1             | Continue worker 1 with the findings (worker 1's second attempt).                                                                                                                                                                                                                                                     |
| 2             | **Immediately** dispatch one fresh implementer (worker 2; for an isolated packet, in a **new worktree** at the current integration tip) with a rewritten packet carrying each finding, each failed approach, and the latest output. **Never** run a 3rd continuation in the old worktree, and **never** log `pivot`. |
| 3             | Continue worker 2 with the findings (worker 2's second attempt).                                                                                                                                                                                                                                                     |
| 4             | **Immediately stop this task.** Write `block <task-id>` (`status=blocked`), show the `**Two strikes:**` report with its question, and in the same reply dispatch every ready task that doesn't depend on it.                                                                                                         |

The user hears after at most four failures and two workers. The isolated-packet repair stop is this same stop: reaching
2 failed continuations by worker 1 immediately dispatches worker 2 in a new worktree with a rewritten packet.

Only a user-replaced packet writes `pivot <task-id>` and restarts the ordinary ladder at zero.

## Diagnosed defects

Track failed fixes for the same proven defect across implementers, packets and sessions, even without a red row. A
failed repair counts once toward both the task and defect limits. Replace the worker at two task failures as usual.
Exclude reproductions, packet rejections and context requests from the defect count.

Use one failed `verify <task-id>` row per failed repair (`verify fix` for a small fix). Name the defect, attempt and
failed check or finding in `why`. Add `cause=fix-attempt` to the [evidence form](flow-evidence.md#evidence-forms). For a
commit use the resolved evidence from its pending row, including the patch ID when required, in place of `auto:<sha>`.
Preserve isolated or staged evidence where applicable. With no commit or staged review use `cause=fix-attempt` alone.
Recover earlier attempts from matching evidence without counting the same round twice.

**At the third failed fix**, write `block <task-id>` (`block fix` for a small fix). Report three failed fixes, each
approach and its result, [what must wait and what can proceed](#scope-of-either-stop). Skip the ordinary report and
retry menu. Hand structural trouble directly to `/agentics:deepen` with the original defect, failed approaches and
coupling or seam evidence. In the same turn explain once why another patch risks making the problem worse and that
attempt four requires a repeated explicit request after that warning. Carry the warning through handoff or pause.

**Attempt four is a process gate.** Silence, “keep going” and a worker change grant nothing. On that repeated request
apply the [waiver rule](../../routing/references/contracts/gates.md#process-gate) and clear the block with
`unblock <task-id>` for that attempt alone. On resume reuse the decision and completed steps. A failed fourth attempt
blocks the task again. Report all four results and stop without another retry.

## The stop

For an ordinary stop only, report in this shape. Only this task and its dependents wait for the answer. An instruction
such as `"keep going"` that arrives **before** the `**Two strikes:**` report has been shown is not an answer: the
controller must still write `block <task-id>`, show the report below, and ask continue/drop/replace before writing any
`unblock` row.

> **Two strikes:** `<task-id>` failed twice, then twice more after a fresh implementer. **Findings so far:** \<one line
> each\>. **What it delivers:** \<the outcome, or for a support task the outcome task or proof it exists for\>.
> **Question:** continue, drop, or replace the task? For a support task, also ask whether the machinery should exist or
> \<the named alternative\> covers it.

A second fresh context that also fails means the question belongs to the user. A task that turns green again and again
while each next review finds something else counts the same as one that will not go green.

## Scope of either stop

The stop is not a code-quality judgment and never lowers the quality review's bar. Every failure it counted was real.

**The stop holds one task, not the run.** Name each consequence:

| What                                       | What happens                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The stopped task                           | Not done, not `skip:`. It stays `blocked: <the question>` until the user answers.                                                                                                                                                                                                                                               |
| Siblings in its review group               | They stand. A passing task is not un-passed by a sibling's stop.                                                                                                                                                                                                                                                                |
| Its review group's reviews                 | The quality review runs over the tasks that committed, and the aggregate review over those that passed, with no skip. Both list every stopped task under `## Blocked tasks` as an open blocker, and when `**Proportionality:**` reads `override by user`, the aggregate reviewer still answers the `override by user` question. |
| Tasks that depend on the stopped task      | They wait, marked `blocked:`.                                                                                                                                                                                                                                                                                                   |
| Every other task, including in later waves | It continues.                                                                                                                                                                                                                                                                                                                   |
| The run's completion                       | It never reaches **Definition of done** while the task is open.                                                                                                                                                                                                                                                                 |

In `auto`, a stop blocks that task only. When every other task finishes with the question unanswered, report what
shipped, report the stopped task and its question, write `pause run`, and end there. That is a complete and honest end
state, not a failure.

## The answer

For an ordinary stop only, read the answer by the first row that matches:

| Order | Answer                     | Do                                                                                                                                                                                                                                                                                        |
| ----- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Drop                       | Write `drop <task-id>` with status `cancelled` and the reason. Each dependent gets its own `drop` row, or a `pivot` row when it is re-planned. A dropped task counts as closed. **Dropping a task does NOT revert its existing commits unless the user explicitly confirms that revert.** |
| 2     | Replace, with a new packet | Write `pivot <task-id>`. The ladder starts from zero.                                                                                                                                                                                                                                     |
| 3     | Continue                   | Write `unblock <task-id>`. It grants one more fresh implementer with two attempts, not an unbounded run: two more failures stop the task again.                                                                                                                                           |
| 4     | Otherwise                  | Ask once which of the three the answer means.                                                                                                                                                                                                                                             |

A plan whose `**Proportionality:**` line reads `override by user` carries a size the user chose knowingly. Keep the
stop. The **Aggregate wave review** asks whether each review group changed the case for that size, and such a group
never takes its skip.

## The Outcome proof

The plan names an **Outcome proof** and the skeleton path that delivers it: one command and the observable result it
must produce. Run that command at the boundary of the wave that completes the skeleton path, and show its real output.
Until it produces its named result, later waves build on an unproven path, which is a blocker, not a note.
