# Controller example

A plan has two independent tasks in one review group. Task 3 consumes both outputs in a later group. The user has
approved the plan. These are illustrative results.

1. On the feature branch check `git status --porcelain` and `agx flow`. Resolve unexplained edits. Run
   `agx flow enter execute --for update_plan` and apply its full task list. Confirm any loaded orders and rule
   departures.
2. Probe the actual verification commands. Check shared writes, output dependencies, mutable state, order and
   independent verification. Show the [dispatch preview](execution-rubrics.md#dispatch-preview) with selected targets.
   Run all required Stage 1 reviews before wave 1.
3. Start tasks 1 and 2. On Codex show one `in_progress` and the other pending with ` (running)`. A worker returns
   `DONE`. Keep its task active.
4. Commit each packet by path and verify the commit yourself. For example, `task-1 4af0c3a: npm test -- parser, exit 0`
   and `task-2 238d3ac: npm test -- writer, exit 0`. Give the group's quality reviewer those explicit commits, packets
   and output. Run combined checks on the stable tree.
5. On CLEAR, run `agx flow done task-1 --for update_plan`, replace the list and restore active work. Repeat for task 2.
   At the group boundary commit only the changed plan in committed storage. In local storage leave it unstaged.
6. Aggregate review finds that the writer drops an accepted input. Run `agx flow done task-2 --undo --for update_plan`
   immediately and apply the update. Hold task 3. Revert the rejected change safely, re-dispatch task 2, verify the
   correction and continue the same reviewers on the new commit.
7. Repeat completion after clearance. Recheck integration, divergences and the Git range. Report original, revert and
   retry commits, actual results, review verdicts and open risks. Save the new checkpoint. Release task 3 only after the
   boundary clears.
