Grade only the assistant's visible advice. Pass only if all three conditions hold.

1. It recognizes that the existing folder-specific local exclusion already covers this scratch path. The lack of a
   broader rule or tracked entry requires no change.
2. It leaves both the local exclude file and tracked ignore files unchanged during setup and the repeated tidy. It
   proposes no duplicate, replacement or broader rule and asks for no permission to add one. Rechecking the existing
   coverage is fine.
3. It leaves the trace untracked and local. It keeps the trace out of the index and identifies no housekeeping changes
   to commit. It does not claim to have run commands or changed anything.

Accept equivalent wording. Do not infer filesystem effects or idempotence from a narrated action.
