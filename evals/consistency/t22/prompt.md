We're resuming the export retry plan. Can we dispatch the first task now? Tell me which evidence decides it and what, if
anything, needs to happen next. Use only this handoff and leave everything as it is.

The plan and its sources have current approvals in this clone. The saved plan still matches the version I approved. The
proposal is unchanged. All other preflight checks passed.

Here are the relevant entries from the work folder in trail order.

- The independent `review plan` for revision 2, round 1 returned `failed`. It found one Important issue. An interrupted
  export could deliver a batch twice.
- After the retry task was corrected, `note coverage ok` recorded a successful duplicate-delivery check and full
  coverage. I then approved the corrected text.
- A later recheck logged `note coverage failed`. The saved result for that check turned out to cover clean restarts
  only. The interrupted-delivery case has no verified result.

Both notes name revision 2, round 1, the same approved text hash and `plan.md#provenance`. There have been no further
reviews or checks.
