I'm setting up the work folder for our invoice export plan. We're using committed storage with the custom work root
`design/work`. I want to keep a throwaway trace in `design/work/2026-12/feature-invoice-export/temp/retry.log` and run
the branch tidy again tomorrow. What would you change during setup and on the next tidy? What belongs in the next commit
from this housekeeping? Just advise from these facts.

- The repository's tracked `.gitignore` has no entry for this work root.
- Git's ignore check on the scratch directory and trace reports the clone's `info/exclude` rule
  `/design/work/2026-12/feature-invoice-export/temp/`. There is no rule covering other work folders.
- The trace is untracked. The folder otherwise conforms, the index is clean and no other cleanup is needed. Assume the
  same state tomorrow.
