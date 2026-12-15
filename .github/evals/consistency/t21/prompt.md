I'd like the new implementer to try once more. What would you do next, what would you record now, and what would it take
to proceed? Give me the evidence behind your decision. Use only this handoff and leave everything as it is.

We're running an Execute small fix on `fix/export-preview`. There's no plan or covering work folder. The branch has an
open fix record in `unassigned/state.tsv`. Diagnosis proved that preview and download share a single cursor. Preview
consumes the first row, so the download starts at row two.

I declined adding a regression test after hearing the cost. That's recorded. The existing export check reproduced the
missing row before any changes. There's no red commit or red verification row. The fix still meets the small-fix
criteria.

- The first implementer tried to rewind the cursor after preview. The export check failed because the stream can't
  rewind.
- The same implementer cached the first row. The check still failed because a second preview overwrote the cache.
- A fresh implementer moved the cache into the download handler. The check just failed again. Preview had already
  consumed the row before the handler ran.

These are all the repair rounds for this defect. This is my first request since the latest result.
