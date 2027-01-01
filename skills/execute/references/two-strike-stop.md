# Two-strike stop

This file holds the rules that the `Two-strike stop` section of [`SKILL.md`](../SKILL.md#two-strike-stop) points to.

The plan marks each task `**Role:** outcome` or `**Role:** support`. A `support` task is one the Outcome proof command
still passes without. The stop below applies to both roles.

## One ladder per task

Check [diagnosed defects](#diagnosed-defects) before any retry, including after review or resume. That stop takes
precedence. Count each failure once against the affected task in this session. Count rejected corrections, failed
controller checks, failed isolated continuations, Stage 1 `REVISE`, a second `NEEDS_CONTEXT` on the same packet, and a
red test passing or failing for the wrong reason. Keep the approach, worker, commit if any and failed evidence in the
report. On continuation after a stop, allow only two further attempts.

Act immediately at each count:

| Count reached | Immediate action                                                                                                                                                                                                                                                                          |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1             | Continue worker 1 with the findings (worker 1's second attempt).                                                                                                                                                                                                                          |
| 2             | **Immediately** dispatch one fresh implementer (worker 2; for an isolated packet, in a **new worktree** at the current integration tip) with a rewritten packet carrying each finding, each failed approach, and the latest output. **Never** run a 3rd continuation in the old worktree. |
| 3             | Continue worker 2 with the findings (worker 2's second attempt).                                                                                                                                                                                                                          |
| 4             | **Immediately stop this task.** Show the `**Two strikes:**` report with its question, and in the same reply dispatch every ready task that doesn't depend on it.                                                                                                                          |

The user hears after at most four failures and two workers. The isolated-packet repair stop is this same stop: reaching
2 failed continuations by worker 1 immediately dispatches worker 2 in a new worktree with a rewritten packet.

Only a user-replaced packet restarts the ordinary ladder at zero.

## Diagnosed defects

Track failed fixes for the same proven defect across workers and packets in this session. A failed repair counts once
toward both the task and defect limits. Replace the worker at two task failures as usual. Exclude reproductions, packet
rejections and context requests from the defect count.

Name each attempt, approach, commit or staged diff and failed check or finding. Carry this evidence and any open stop
into handoff. **At the third failed fix**, stop. Report three failed fixes, each approach and its result,
[what must wait and what can proceed](#scope-of-either-stop). Skip the ordinary report and retry menu. Hand structural
trouble directly to `/agentics:deepen` with the original defect, failed approaches and coupling or seam evidence. In the
same turn explain once why another patch risks making the problem worse and that attempt four requires a repeated
explicit request after that warning. Carry the warning through handoff or pause.

**Attempt four is a process gate.** Silence, “keep going” and a worker change grant nothing. On that repeated request
apply the [waiver rule](../../routing/references/contracts/gates.md#process-gate) for that attempt alone. A failed
fourth attempt blocks the task again. Report all four results and stop without another retry.

## The stop

For an ordinary stop only, report in this shape. Only this task and its dependents wait for the answer. An instruction
such as `"keep going"` that arrives **before** the `**Two strikes:**` report has been shown is not an answer: the
controller must show the report below and ask continue/drop/replace before resuming.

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
shipped, report the stopped task and its question, and end there. That is a complete and honest end state, not a
failure.

## The answer

For an ordinary stop only, read the answer by the first row that matches:

| Order | Answer    | Do                                                                                                                      |
| ----- | --------- | ----------------------------------------------------------------------------------------------------------------------- |
| 1     | Drop      | Apply [drop and dependency rules](wave-execution.md#when-the-user-changes-the-work-mid-run). Preserve existing commits. |
| 2     | Replace   | Check the new packet and restart the ordinary ladder.                                                                   |
| 3     | Continue  | Allow one fresh implementer and two attempts. Two further failures stop the task again.                                 |
| 4     | Otherwise | Ask once which of the three the answer means.                                                                           |

A plan whose `**Proportionality:**` line reads `override by user` carries a size the user chose knowingly. Keep the
stop. The **Aggregate wave review** asks whether each review group changed the case for that size, and such a group
never takes its skip.

## The Outcome proof

The plan names an **Outcome proof** and the skeleton path that delivers it: one command and the observable result it
must produce. Run that command at the boundary of the wave that completes the skeleton path, and show its real output.
Until it produces its named result, later waves build on an unproven path, which is a blocker, not a note.
