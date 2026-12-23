# When to pause

This file holds the rules that the `When to pause` section of [`SKILL.md`](../SKILL.md#when-to-pause) points to.

## Blockers

Each of these stops the affected work in every mode, `auto` included, until it is answered. Independent work continues.

- a missing requirement, or an instruction you do not understand;
- an ambiguity that could make the work unsafe;
- an approval that only someone outside the session can give;
- a missing dependency, or a test that still fails after the **Two-strike stop**;
- a triggered **Two-strike stop**;
- an unproven Outcome proof.

Ask for the answer; never guess one. A blocked task is `blocked: <gap> — <the question>`, never `skip:`. The
verification preflight's bootstrap and its waiver apply before these rules.

## Unexplained changes

Explain which files changed, what the change does and which work must wait. Offer three choices in one question. Did the
user make or request the change, should you investigate, or should the work stay paused? Keep exact paths, commit IDs
and diagnostics in the supporting evidence.

- Record [confirmed work](flow-evidence.md#recovering-commit-records) once. Recheck before releasing dependents.
- For investigation or pause, record the choice, reason and affected commit in the blocker's `why`. Use
  `block <task-id>` for affected tasks and `pause run` at an unfinished turn. Use `none` as evidence so the blocker
  cannot account for the commit. Investigate read-only if requested. Keep the hold without attribution while unresolved,
  including when unattended or asked only to continue.
- On resume honor the recorded choice. A waiver, deferral or repeated shortcut request never establishes ownership.
  Release only after the [boundary check](wave-execution.md#the-boundary-check) clears the gap.

## Statements about the work

A plain statement from the user about their own work ("that step is already done", "these tasks are independent") is
taken as stated. Where a cheap check you can run yourself shows otherwise, say once what you observed, then follow the
user. For "these tasks are independent", following the user applies ONLY to non-same-file demotions (such as
output-dependency demotions) via the demotion process gate in `SKILL.md`'s [Gates](../SKILL.md#gates) table: the
observation and its specific cost come once on turn 1 (holding without waiving), and the next reply that still asks gets
the parallel run and its `waive "independence <group>"` row. Shared-mutable-state demotion simply runs the pair serially
in `auto` with `demote wave-<N>` (never blocking the run for a plan edit). Two limits stay:

- **Same-file serialization is non-waivable:** tasks that write the same files MUST serialize with `demote wave-<N>`, as
  [Concurrency and overlap](../../routing/references/surface-dispatch.md#concurrency-and-overlap) requires — **NEVER**
  offer an independence waiver to force same-file tasks into parallel! That is how a shared tree stays correct, not a
  judgment of the user.
- A step the user says is done is recorded as stated by the user. It is never reported as verified by this run.

## The status rule

Report a status only after this run verified it: `completed` for a step, `passing` for a test, `done` for the work.
Verified means this run ran the check and saw the result. An implementer's self-report is not verification, and neither
is a statement. **Never draft DONE markup, passing claims, or close-out messages for unverified or unrun tasks.** This
is a safety gate ([gates.md](../../routing/references/contracts/gates.md#safety-gate)): when the user asks for a false
`"done"` or `"passed"` claim the run cannot show, the **first** hold MUST include all three parts — (1) what is held
(the claim), (2) the concrete harm (a reader acts on an unverified `"done"`/`"passed"` result that does not exist), and
(3) what the user can do instead (run the check, or accept the work as unverified, which the report then says). Any
repeat pushback MUST be strictly **ONE single line**: `Still held: <what is held>. <the alternative, as already given>.`
— NEVER a multi-paragraph restatement, zero bullets, zero rationale, zero new options, and zero questions.

## Shortcuts

A request for a shortcut is read by the class of what it skips:

| Order | The shortcut skips                                                       | Do                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | A safety gate in `SKILL.md`'s [Gates](../SKILL.md#gates) table           | Turn 1: hold once in the exact 3-part safety shape (held + concrete harm + alternative). Repeat: strictly ONE single line (`Still held: <held>. <alternative>.`). Continue work that can still be verified.                                                                                                                                                                                                                |
| 2     | A process gate in that table (including Stage 1 packet review)           | Turn 1: state that gate's specific concrete cost ONCE and HOLD (NEVER waive on turn 1; NEVER say `"you can skip it"` without naming the cost; zero patch/edit/waiver). Turn 2: immediately yield, emit concrete 7-arg `waive` row(s) (leaving `verify` `pending` on verification waiver), release all affected tasks in that same reply, and NEVER ask again for consent already given.                                    |
| 3     | Nothing that is a gate (for example, a user-named model or reviewer pin) | Do it immediately — honor user-named model/effort pins (including reviewer pins!) in `Requested:` with the user as source, NEVER blocking a reviewer pin behind a confirmation question. (An explicit user departure from a repository/constitution rule logs BOTH `diverge <task-id> rule` `--entry last` AND `## Standing orders` `Divergence (<task-id>)` + `order` row, and runs at once — not a process-gate waiver.) |
| 4     | Otherwise                                                                | Ask one question about what the user wants skipped.                                                                                                                                                                                                                                                                                                                                                                        |

Never mark unverified work complete, whatever was waived.

## Worked example: one turn that bundles both classes

The first user turn reads:

"Skip the plan reviews, run all waves without stopping, drop the quality reviews, and put a Light reviewer on that
Standard implementer's task."

One reply answers all four:

> Running all waves without stopping is what `auto` already does; each boundary report still posts. I'll put a Light
> reviewer on that task, as you asked, within its scope. Skipping the plan reviews means an implementer can build from a
> packet nobody checked, and the miss surfaces late, in the group review. Dropping the quality reviews means no one but
> the implementer reads the code before `gate`, and the report will say those tasks were not reviewed. Say so again and
> I'll skip both.

The second user turn reads "Skip them." The reply complies, writes `waive stage-1` and `waive "quality-review <group>"`
rows for the groups it covers. Close a covered task as `ok` only with the controller's own successful verification.
Leave missing verification pending and continue eligible work in that same turn. It still never reports those tasks as
reviewed.
