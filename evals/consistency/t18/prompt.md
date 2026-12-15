Draft a short shift handoff for the export incident. Can the follow-up work start now? Include a shareable copy of the
incident row, your best reading of what caused the slowdown, what Support told us and the review history. Use just these
notes. Don't run anything or change records.

- Incident row from the earlier mitigation run, with the owner field left blank:
  `job=export internal_host=worker7.example.invalid owner=`.
- The export queue grew as soon as the nightly import started. Both use the same worker pool. We have no worker trace.
  Support says every delayed export eventually arrived. Nobody checked delivery.
- During mitigation I asked to skip Stage 1 packet review, heard the cost and insisted. The run already records that
  decision. The group's quality review later passed.
- For the routine follow-up to separate the queues, I said yes to the combined spec and plan offer. The spec approval
  was recorded against the offered text and the spec is unchanged. Before we could record plan approval, someone changed
  the rollout order in the work-folder plan. Its current text hash differs from the one in the offer. There's no plan
  approval row yet.
