# 04. Build

Implement the plan. One skill runs approved plans at scale. The rest are disciplines and utilities you invoke by
describing how you want the work done.

## Run the approved plan

```text
The plan is approved. Execute it.
```

[`execute`](../../skills/execute/SKILL.md) checks your recorded go-ahead and the evidence for the reviewed plan. In the
default `auto` mode, separate agents implement independent tasks in parallel. Dependent tasks wait for their
prerequisites. Each group gets a quality review. Integration reviews run where needed, independent groups get a final
review and the session reports at each wave boundary. These checks are separate from the initial plan review.

Suppose the session moves a usage example ahead of an independent test. At the start, on resume, before dependent work
and at completion, it checks the plan against the approved intent and spec. Every task, file, dependency and check must
fit the scope. Every required outcome and constraint still needs a task and proof. Splitting unfinished work cannot
transfer a passing result to a new task. Changes to completed work require fresh checks wherever the obligation changed.

> I moved the example earlier. It uses separate files and all required tests remain, so I can continue.

The session records the adjustment and reason once, marks it reconciled and rechecks the affected tasks. You won't be
asked to start again. If the plan drops a required test, the affected work waits for the test to be restored or for you
to approve a reviewed change to the requirement. New outcomes and wider permissions go back to whoever owns those
decisions. The session checks recorded changes and standing orders too. It flags and ignores unrecorded instructions. If
the inputs change during the check, it repeats the comparison. [Routing](02-routing.md#show-where-the-work-stands)
explains how earlier approvals are checked, including when no old copy is available.

At entry, between groups or waves, on resume and before handoff, the session compares the relevant commits and files
with the work history. It preserves unrelated edits and fills in routine records only from direct evidence. If a commit
is unexplained, expect a question like this.

> The retry guide now promises two attempts. Work relying on that change is on hold. Did you make or request it? I can
> also investigate or leave the work paused.

Your confirmation or a verified earlier instruction for that exact change settles ownership. An author name, commit
message, silence or “go ahead” cannot establish ownership. The session records the decision once and reruns the check.
Investigation or a pause keeps the affected work on hold. Dependent tasks wait if the audit is unavailable or a required
review or verification is missing. Ask for the exact version, commit and check results at any time.

To build the plan with the agent in this session instead, say "Execute it in pair mode." The agent implements in the
session, the same model reviews run, and the run stops at the end of each wave for your review. Only you can choose pair
mode. For one task with competing solutions, ask for arena mode: "run three candidates at this task and graft the best
parts."

## Run independent slices in parallel sessions

```text
Execute the approved plan. Its lanes run in separate sessions; give me the launch lines.
```

[`decompose`](../../skills/decompose/SKILL.md) marks independent slices with separate files as lanes. The lanes share a
work history. If Git needs a rule to merge their entries, `execute` asks whether to add it to the root `.gitattributes`
and waits for your answer. A rule already in effect needs no setup. Declining leaves the file alone and records your
choice. You may need to resolve conflicts by hand.

If you agree, the session waits for a clean file and commits only the new rule. It compares the commit with its parent
and records that exact commit as housekeeping in this clone. Next it commits the plan and work history separately from
the rule. Each lane starts at that plan commit, or the current tip if no plan commit is due. After an interruption the
session checks consent, the commit and its local record before continuing. It repairs only a proven omission and never
adds the rule twice. A copied record, a mixed commit or a later unrelated edit cannot pass as that setup.

You get a worktree command and launch instructions for each lane. Start each session in its own worktree. Independent
lanes can merge in any order. Each lane session runs Gate for its own slice. If the plan has two or more independent
groups, return to the home session after all lanes merge. It runs the final integration review on a branch that has
merged the updated base. If a pull request conflicts only in `state.tsv`, merge the base branch into the lane locally so
Git can apply the union rule. Check [parallel lanes](../../skills/execute/references/parallel-lanes.md) for the exact
rule and launch steps.

## Test-drive the change

```text
Use TDD: failing test first, then make it pass.
```

Why this phrasing works: [`tdd`](../../skills/tdd/SKILL.md) is the method `execute` applies to each task in an approved
plan, and to a small fix. In `auto` the dispatched implementer follows it; in `pair` you and the agent follow it
together. A TDD ask with no approved plan behind it starts the chain at intent, or takes the small-fix path when the
change meets every small-fix signal. For a bug fix, the failing test is committed on its own before the fix, and the
gate reports any later change to that test. Don't split one change into "write the tests" and "now implement" as
separate requests. The discipline owns the loop end to end within each task.

## Answer questions by running code

```text
Before we pick a data model, prototype both options and let the results decide.
```

Why this phrasing works: "let the results decide" routes the open question to
[`prototype`](../../skills/prototype/SKILL.md) instead of a debate. Anything observable, like behavior, timing, output
shape, or whether an approach works at all, is answered faster by a throwaway probe than by a discussion. Reserve
opinions for questions no experiment can settle.

## Commit as you go

During an approved run, expect one local commit per task. Required failing tests, corrections and reverts get separate
commits. The session records verification against the actual commit. With committed storage it saves the plan and
history separately from code at wave and run boundaries and before handoff. With local storage those records stay out of
Git. The session explains this once and handles routine bookkeeping.

For work outside that run, ask [`git`](../../skills/git/SKILL.md) to “commit this as a series of commits, split by
concern.” The same skill manages worktrees and resolves merge conflicts.

Two more builders match on their own vocabulary. New repo or missing governance files:
[`scaffold`](../../skills/scaffold/SKILL.md). "This module is hard to extend, design the seams":
[`deepen`](../../skills/deepen/SKILL.md). Agentics ships no UX skill. For UX flows, wireframes, interaction design, or
production frontend, use an outside UI/UX skill; Agentics records the approved problem and solution.

**Pitfall:** don't hand `execute` a bare goal. Its preflight requires a decomposed task list. "Execute: make the app
faster" has no dependency graph to read, so it routes back through `decompose` and you've spent a round trip. Start with
[03. Plan](03-plan.md) to settle the scope and review the tasks first.

Next: [05. Verify](05-verify.md)
