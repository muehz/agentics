# 04. Build

Run an approved plan. Do this after [planning](03-plan.md); given only a goal, the session sends you back to plan it.

## Run the approved plan

```text
The plan is approved. Execute it.
```

By default, separate agents build independent tasks in parallel, review the work, and commit each task locally. To
change that, say:

- `Execute it in pair mode.` The session builds it and stops after each group of tasks for your review.
- `Run three candidates at this task and graft the best parts.`

While it runs, you may be asked to decide:

- **A scope change.** Reordering tasks is usually fine. Dropping a required test, adding an outcome, or widening
  permissions needs your approval.
- **A commit it can't explain.** Say whether you made or requested it. "Go ahead" doesn't count, and affected work waits
  until you answer.

## Run slices in parallel sessions

```text
Execute the approved plan. Its lanes run in separate sessions; give me the launch lines.
```

You get a worktree command for each independent slice. The session may ask to add one merge rule to `.gitattributes`; if
you say no, you may have to resolve conflicts by hand. After all lanes merge, go back to the first session for a final
review. See [parallel lanes](../../skills/execute/references/parallel-lanes.md).

## Other build prompts

```text
Use TDD: failing test first, then make it pass.
```

```text
Before we pick a data model, prototype both options and let the results decide.
```

```text
Commit this as a series of commits, split by concern.
```

For a new repo use [`scaffold`](../../skills/scaffold/SKILL.md). To redesign a hard-to-change module, use
[`deepen`](../../skills/deepen/SKILL.md). Agentics has no UX design skill.

Next: [05. Verify](05-verify.md)
