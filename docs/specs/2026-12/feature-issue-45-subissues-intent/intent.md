# Intent: Make flow evidence reliable across worktrees and reviews

- **Change:** Flow reports should show what happened, when it happened, and exactly what the user confirmed.
- **Why now:** A quoted failure can link a row to the wrong fix, and a late entry can inflate review time.
- **Out of scope:** Issue #13 covers durable checkpoints for commit history and remains separate.
- **Risk:** A misleading record can let work proceed without evidence or make a valid decision appear missing.
- **Source:** The user requested one intent for #45 and all its children except #13.

## Problem

People use flow records to decide whether work can continue and to explain decisions later. Some report readers find
field names inside longer names or values. Small-fix audit can treat a commit mentioned in a failing command's output
as evidence that the failure belongs to that fix. Review metrics use the row's write time even when the review ended
earlier.

Plan approval checks the text shown to the user, but a separate standing-order confirmation can refer to text that
changed before recording. A refused write leaves a gap if the caller continues. Worktrees share a local ledger, and
maintainers need evidence that simultaneous writes survive and that Windows can run the checks within budget.

## Outcome

- **Reports and audit (#3, #35).** Status and audit recognize exact fields in documented evidence forms. Users can
  tell why an older report changed. Quoted output alone can neither include a row in a small fix nor exclude it.
  Diagnostics explain the result for matching and unrelated branches, with and without quoted output.
- **Concurrent writes (#4).** Every distinct attestation survives simultaneous writes from separate worktrees of
  one clone. Maintainers can diagnose missing local attestations and follow documented recovery guidance.
- **Review timing and refusals (#9).** Reported durations reflect actual dispatch and return, even for overlapping
  reviews recorded later. Callers surface a refused write and stop dependent work until the evidence is recorded.
- **Windows validation (#14).** Two representative Windows runs each finish the flow package in under five minutes,
  with commit and job evidence for each run.
- **Logging guidance (#15).** Bash and PowerShell examples pass branch names and user decisions as data. Guidance
  agrees with Codex pre-tool policy across intent, spec, decompose, execute, and gate.
- **Standing orders (#16).** Each confirmation covers exactly the order the user reviewed. If the text changes,
  the user gets an actionable explanation and no confirmation is recorded for the changed order. This holds at
  decompose approval, execute intake, and mid-run confirmation.

## Affected users and systems

Users confirming orders, agents resuming work, and reviewers auditing a fix rely on the flow CLI, work-folder
records, and the shared local ledger. Maintainers rely on the Go flow tests, Windows hooks jobs, skill examples,
shell conformance checks, and Codex pre-tool checks.

## Constraints

- Preserve existing records and documented evidence forms. Explain changed interpretations without rewriting history.
- Retain a regression check with at least two independent writer processes sharing one Git common directory. Exercise
  it on Windows and at least one POSIX host. If records are lost, establish the cause before changing how writes work.
- Measure the flow package alone and within the full Windows hooks run on the same pinned revision. Reduce the
  measured bottleneck while preserving assertions and the current timeout.
- Document the shared logging rule in the flow reference. Check live examples in both shells and use benign fixtures
  to verify that conformance detects unsafe interpolation and Codex handles supported examples as documented.
- Cover the flow helper and skill callers with regression tests for delayed writes, refusals, and changed orders.

## Decisions

- **Scope (user).** One intent covers #45 and #3, #4, #9, #14, #15, #16, and #35. Local attestation recovery stays
  in scope under #4. Durable commit-history checkpoints remain with #13.
- **Challenge record:**
    1. The target was `intent.md` for #45, covering evidence reliability, historical reporting, and scope.
    2. On 2026-12-27, one round was asked and answered, Q1 and Q2.
    3. For Q1, the user required independent evidence to associate a failure with a small fix. For Q2, the user
       applied stricter reporting to existing records while preserving the records and explaining changed results.
    4. No direction questions remain.
    5. A failure may remain unattributed when its only link is quoted output. The user chose independent evidence
       over that inference and accepted explained changes to earlier reports.
- **Next owner (assistant routing judgment):** spec — define the evidence rules, diagnostics, timing and confirmation
  behavior, and how to verify the outcomes across shells and hosts.

## Open questions

None.
