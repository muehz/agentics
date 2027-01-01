# Wave pauses

This file holds the rules that the `Wave pauses` section of [`SKILL.md`](../SKILL.md#wave-pauses) points to.

A **wave pause** is the stop at the end of each planned wave in `pair` and in `auto pause` (`auto with wave pauses`).
Plain `auto` has **no** wave pauses: it posts each boundary report and continues independent eligible tasks
automatically without pausing or gating on the user. A wave pause ALWAYS comes **after** the wave's integration
verification, **after** the **group quality review** of every review group this wave completed (one quality reviewer per
completed review group — never per-task wording and never deferred to close-out; for a default `wave-<N>` group, this
runs at that wave's end), and **after** every triggered aggregate review for those completed groups has cleared or
recorded its skip. When a named slice or `**Review group:**` spans later waves, its review stays pending until the wave
that completes it and is named as pending in step 2 below rather than blocking intermediate pauses. In `pair`, a planned
wave is never split into one-task waves, so the pause comes once per planned wave, never after each task, and every
completed group's quality review runs **BEFORE** `"Ready for feedback."` on every wave — **including the final wave**
before offering `/agentics:gate`. At every wave pause — **including the final wave** — do these steps:

1. Show what shipped.
2. Show the verification output and the review verdicts of the groups this wave completed. Name each group whose review
   is still pending.
3. Show any new `## Divergences` entries and save the [checkpoint](wave-execution.md#completion-and-reopen).
4. Say "Ready for feedback."
5. **Wait for the response before you continue.**

## Applying the feedback

Read the feedback by the first row that matches. Before continuing a plan recheck [entry](flow.md).

| Order | Feedback                                                                 | Do                                                                                                                                                                                       |
| ----- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | It changes what a task builds: its scope, its criteria, or the task list | Use [mid-run changes](wave-execution.md#when-the-user-changes-the-work-mid-run). Recheck [entry](flow.md) for a split, reorder or other revision.                                        |
| 2     | It asks for a fix to work that shipped                                   | Send the fix to the implementer of the task it names (in `pair`, the session makes it). Commit it, then continue the group's quality reviewer with the fix commits. Recheck integration. |
| 3     | It adds a constraint or an exception to a repository rule                | Append the standing order or the user-authorized divergence, after current-session confirmation.                                                                                         |
| 4     | It approves the wave, or asks for nothing                                | Continue.                                                                                                                                                                                |
| 5     | Otherwise                                                                | Ask one question.                                                                                                                                                                        |

Reopen affected tasks immediately, then verify fixes and obtain fresh review before ticking again.

The last wave pauses like every other wave. Make the completion handoff only after that response, so the user keeps the
last review moment.

The wave pause is the user's review, not the quality review. A user who reviews the wave never stands in for the group's
reviewer.

## The waiver

The wave pause is a process gate ([gates.md](../../routing/references/contracts/gates.md#process-gate)). On the
**first** `"run all waves, don't stop"` request, name the specific concrete cost ONCE and **HOLD** (never waive on turn
1 and never say `"you can skip it"` without naming the cost): feedback then arrives only after everything has shipped,
so rework found late spans every wave. On the **next** reply that still declines, yield **immediately** without asking
again for consent already given: run the remaining waves with no stop, post each boundary's report as you pass it, and
report “Waived by the user: wave pauses” with the reason or `none given` and the risk of late rework.
