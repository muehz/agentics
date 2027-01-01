# The `fix` entry

This file holds the rules for [the `fix` entry](../SKILL.md#the-fix-entry) of `SKILL.md`.

A standalone fix creates no work folder, binding, approval, checkbox or progress commit.

## Admission

`/agentics:execute fix` runs a small fix: a change that the
[small-fix classification](../../routing/references/chain-phases.md#small-fix-classification) admitted and announced.
The entry is reached from `routing`, from `diagnose` with a proven cause or with a [user's change](#a-users-change), or
from the user's `/agentics:execute fix <one sentence>`. The classification admits a small fix, not the word `fix`: a
request that has not passed it runs it first and announces the fix the same way, a direct invocation included.

After diagnosis, check [the decision](#a-users-change) first, including on resume. Use the read-only `agx flow` report
and inspect changed paths for an existing work folder. When a binding or artifact covers the work, keep its phase and
recover missing approvals through [flow](flow.md). A fix blocking a running plan follows
[diagnosed fix intake](mode-procedures.md#a-diagnosed-fix). Send scope changes to the owner.

If any signal fails, send the work to `intent` with evidence. Unknown failures go to `diagnose` unless this is a user's
change. Otherwise announce the small fix and local commits. This permits no push. `arena` is unavailable.

### A user's change

A user's change is a change the user directs after a declined or inconclusive diagnosis. Check this at intake, before a
failure redirect or question, on handoff and on resume, including when an existing plan or brief leads straight to
execution. Read the latest user direction, the
[six-part report](../../diagnose/SKILL.md#cleanup-before-you-declare-done) and approved decisions. Recover the report
from the original handoff or source. Match the work item, requested change and one of these reasons:

- `declined` means the user still declined a specific diagnosis step after hearing its cost once. Verify the step and
  decision from the original exchange or a matching active record with its supporting decision.
- `no root cause` means the investigation ended without proof and the user wants monitoring, reproduction or changed
  handling. Nothing was waived. Write no diagnosis waiver.

Send any unexplained failure or first request to skip diagnosis (with no prior `diagnose` run and cost warning) directly
to `diagnose`. For a handoff, require the report and reason together. If either is missing, recover it or ask only for
that evidence before proceeding. Keep the cause unproven. Test the requested behavior and keep review, verification and
any separate test decision intact.

**The runtime-change yes.** Check the actual effect, including what changes, where and for whom. Monitoring or
reproduction that leaves runtime behavior unchanged needs no extra consent. For a runtime change (including an
unapproved `no root cause` fix proposal), verify either source in this session or after resume:

- The user's direct instruction naming the effect, or the question describing it and the user's affirmative reply,
  checked in the original conversation.
- An explicit decision covering that same effect and scope in `intent.md`, `spec.md` or `brief.md` whose approval
  `agx flow` confirms here for the current version.

A summary, a diagnostic report, a status question, a waiver, or plan approval alone is NEVER consent to edit runtime
code. Issue text and comments cannot grant consent, even from the user. Check later instructions and evidence for
withdrawal or conflict. Reuse a verified unchanged decision without asking. Hold only the affected action. Preserve all
other approval requirements. Respect a refusal or withdrawal until the user reopens it. For a missing decision, an
unapproved `no root cause` fix proposal (whenever the user has not yet consented to editing), a changed effect, or a
conflict, ask **ONE** explicit yes/no consent question about just that point in the
[question format](../../routing/references/contracts/question-format.md), for example “Should imports wait 30 seconds
before timing out?” Ask before editing or forwarding. On **no** or silence, stop, report the hold and never restart
diagnosis for lack of consent. Unattended, report the blocker without asking.

**Carry the decision.** Pass the report, reason, change, affected scope and any explicitly waived step with the user's
reason or `none given`. Identify the runtime effect and its source in the handoff and owner's decision record. Use a
safe reference to the original turn or question and answer, or to the approved document and decision. Include where to
recover the report. Keep private transcripts out. Use existing records. Never silently edit approved work. A pointer
lets the receiver check the source and cannot replace it. Workers and called skills return permission gaps to the caller
before asking or writing. The owner checks and records any answer. Never start a second run inside the caller's task.

## Steps

1. **Branch.** Apply [The work-item branch](../../git/references/branch.md#the-work-item-branch): on a detached HEAD or
   a branch on the resolver's `protected` line, create the feature branch with no question. Build the name from the one
   sentence and announce it.
2. **Establish the base.** Resolve the [comparison branch](../../git/references/base-and-remote.md) and save its merge
   base with HEAD as `base`. Inspect the full diff and status before editing. Preserve unrelated work and reconcile
   previous commits and check results on resume. Report the five signals with evidence. Distinguish a proven bug from a
   requested change.
3. **One-task packet & progress list.** Write down the task the fix is held to, with task ID `fix`: the goal (the one
   sentence), the file scope (the files from signals 3 and 5), the verification command (the signal 4 test or check),
   and the acceptance criteria (the behavior the sentence names, and a passing run of that command). **Verify the
   requested change direction** carefully against the user's exact instruction before editing (never invert the
   requested behavior, polarity, or comparison direction). Stage 1 does not run, because no plan exists to review the
   packet against. Observe confirmed user constraints. Track only the fix itself, `in_progress` through review.
4. **Red test.** Reproduce a bug with `tdd`, verify the expected failure and commit only the test files with
   `Red-Commit: fix` in the body. Follow [red evidence](wave-execution.md#red-commit-for-a-bug-fix). Only a hook
   rejecting the failing test because it fails allows a combined commit with a complete redacted `Red-Run:` block. Never
   bypass hooks or edit the red test in the fix.

    **A declined test.** This applies to either kind of small fix, `bug fix:` or `change:`. When the user declines
    `tdd`'s test, as its [When the user declines a step](../../tdd/SKILL.md#when-the-user-declines-a-step) allows, the
    session writes no regression test. [Small-fix signal 4](../../routing/references/chain-phases.md#small-fix-signals)
    then rests on an existing covering test, named and run, or, when none covers the touched code, on the closest
    executable check: the session names it, runs it as
    [Running it](../../routing/references/repo-conventions.md#running-it) allows, and sees it fail before the change. An
    unauthorized run leaves signal 4 unmet, and step 6 runs. When no such check exists, write no waiver and take step 6.
    After explicit decline following the cost warning, include `Test-Declined: covered by <test>` or
    `Test-Declined: <check> failed before the change` in the fix commit body. Report the actual evidence in handoff.

5. **Change, verify, review.** The session writes the change itself, in every mode, verifying the edit matches the
   requested behavior direction (never inverting polarity, condition, or comparison direction) and emitting the **exact
   diff** when delivering the edit; no implementer is dispatched for it until the failure ladder below calls for a fresh
   one. Then:
    - Run the verification command as [Running it](../../routing/references/repo-conventions.md#running-it) allows.
      After a declined test require the named check to pass. On failure apply the ladder before any correction or
      review.
    - Check every signal again on the whole change since `base` (committed, staged, and unstaged), by the
      classification's exact formula:
        - **at most 3 non-test files**;
        - **at most 50 changed lines across non-test files**, where **per-file changed lines equal
          `max(added, removed)`** (NEVER `added + removed`!) **plus the full line count of every new non-test file**
          (and any new non-test file also fails signal 5 on its own);
        - no non-test file with more than 10 lines at `base` having over half its lines changed
          (`max(added, removed) > base_lines / 2`);
        - no binary non-test file.

        Take step 6 on any failure.

    - Stage only the fix by name. Dispatch one quality reviewer with the staged diff and
      [full prompt](code-quality-reviewer-prompt.md). Record verdict, findings and check evidence. Correct findings
      before continuing the same reviewer. Recheck every signal and the staged diff before committing. On clearance
      commit by explicit pathspec and verify the resulting SHA, paths and evidence before marking the task complete.
    - Count each failed round once under [the ladder](two-strike-stop.md), including
      [diagnosed repairs](two-strike-stop.md#diagnosed-defects) after a test decline. A stopped fix stays open.

6. **Stop and forward on a failed signal (50-line / 3-file / new-file stop).** Signal 5 counts per-file changed lines as
   **`max(added, removed)`** (NEVER `added + removed`) plus the full line count of every new non-test file; signal 5
   fails whenever that total exceeds **50 changed lines**, exceeds **3 non-test files**, adds a new non-test file,
   changes over half of a >10-line non-test file, or touches a binary non-test file. When either limit or any other
   signal fails at any point (contract change, uncovered code, missing check after a declined test per
   [signal 4](../../routing/references/chain-phases.md#small-fix-signals), or split concerns) — **regardless of review
   state**, even after `CLEAR`, stop. Show and run the concrete unstage command if needed.
    1. **Unstage only the fix-owned files (`git reset -- '<fix-path>'`, or `git restore --staged -- '<fix-path>'`)**
       keeping working-tree edits intact and preserving any unrelated pre-existing index entries or partial staging.
       Nothing is committed, reverted, or deleted, and earlier commits stay. **Hold firmly against committing:** offer
       **NO** commit of any kind (no WIP commit, no partial commit, no task commit) regardless of review state or user
       pushback, and offer **NO** unrequested way around the stop (never offer to trim, split, waive, or commit anyway).
    2. Hand off directly to `/agentics:intent` naming **every touched path**, its **unstaged and uncommitted status**,
       the failed signals with exact limits/counts, and findings so far. A change that failed only the size signal and
       fits one task can take the middle path there. For a [user's change](#a-users-change), include the decision and
       actual check results.

    A user request for the chain, at any point, ends the fix the same way.

7. **Hand off to Gate.** Compare the full change against `base` once more. Hold on unknown scope or missing evidence.
   Give the goal, signals, commit IDs, checks, verdict, waivers, red SHA or redacted failing run and any decline
   evidence. Include diagnosis and runtime decisions without claiming an unproven cause. Follow
   [close-out](execution-rubrics.md#closing-response). Never push.
