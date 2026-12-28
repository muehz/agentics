# Intent: trustworthy skill evaluation results

- **Change:** Maintainers can trace each skill grade to what the subject saw, said and did.
- **Why now:** Earlier fixes and pilots cover parts of #193, but issue status alone cannot establish which results remain dependable.
- **Out of scope:** This work excludes holdout inspection, unrelated skill improvements and changes made solely to raise scores.
- **Risk:** A plausible reply can earn credit for an action that never happened.
- **Source:** The user requested one intent for [#193](https://github.com/muehz/agentics/issues/193) and all 13 descendants and accepted Q1 through Q3.

## Problem

Maintainers use evaluation results to decide whether to keep a skill change. In the partial run reported in
[#155](https://github.com/muehz/agentics/issues/155), graders withheld 46 of 93 calls that returned assertion
results. Most discarded results had no flag of their own. A subject could also see grading clues, inherit context
from another case or lack the repository needed to carry out a request. Each can change a score independently of
the skill.

The work has moved since that run. For example, #165 remains open despite recorded decisions and merged changes
for all five rows. The #159 pilot covers nine diagnose cases. [#321](https://github.com/muehz/agentics/pull/321)
recorded a 26-skill baseline, while the registry at `378ac9be` shows 25 passing and forge as `not-run`.
Neither a pilot nor a stamp establishes coverage of every action claim.

## Outcome

For each issue criterion, a reviewer can find supporting evidence or identify exactly what remains unverified.
For each case, the reviewer can distinguish a genuine skill failure from an invalid assertion, missing input,
unavailable capability or incomplete run. Valid sibling grades survive. Invalid assertions carry reasons, earn
no credit and cannot support a passing stamp or a keep decision.

Every skill in the 26-skill inventory has a complete, comparable result under the applicable evaluation conditions.
Genuine failures count. Missing or invalid evidence leaves a gap. A reviewer can attribute changes in results to
the changes that produced them and can tell which earlier results are incomparable.

## Affected users and systems

Skill authors, bank maintainers and reviewers depend on the evaluation engine, subject inputs, answer keys,
provider sessions, disposable workspaces, grading evidence, scorecards, stamps and CI history checks.

## Constraints

- Preserve separate delivery and measurement of grading, subject separation, session changes and workspace
  conversions. Preserve the session cutover boundary and the [earlier fidelity decisions](../feature-eval-real-world-fidelity/intent.md),
  including one case per grader call. That effort's eleven-bank limit applies to its own repair work.
- Never inspect or edit holdout banks. Any migration requirement needs evidence that preserves blinding.
- Keep bank and skill changes in separate pull requests. Skill implementers stay blind to the corresponding
  banks. Respect issue-specific maintainer approvals. Do not weaken or remove assertions to fit current replies.
- Keep a changed bank and its subject input in the same commit, bump its version and report changed cases and
  run evidence. Preserve original results and distinguish new measurements from historical evidence.

## Decisions

The user grouped #193, its direct children #155, #203 and #206, and all ten children of #155 under one intent.
The following criteria define the scope of the evidence review. Issue states are as observed on 2026-12-27.

| Issue | Evidence needed |
| --- | --- |
| #193 and #155 | Trace each trust claim to evidence across the full evaluation cycle and distinguish the effects of separate changes. |
| #156 (closed) | Retain valid results across flagged assertions and chunks, exclude grading cues and check what passes without the skill. |
| #157 | Separate subject material from keys, retire heuristic extraction, account for supplied files before runs and verify blind migration and initial bank repairs. |
| #158 | Isolate cases, preserve later turns, exclude evaluator framing and account for pilot cost, timing, reply endings and the baseline cutover. |
| #159 | Use the diagnose pilot's validity, control, repeatability and cost findings to assess broader graded action coverage. Verify machine-checkable effects deterministically. |
| #163 (closed) | Verify forge staging on Windows accepts identical artifacts and rejects conflicting content. |
| #164 (closed) | Check leak claims against served turns and surface rejected or uncheckable claims. |
| #165, #185 and #203 | Account for every disputed assertion, including TR-A1d and HC-A4b, with a reasoned bank, skill or no-change decision and applicable approval evidence. |
| #168 (closed) | Preserve valid stacked and single-PR history checks while rejecting invalid history and unverifiable bases. |
| #173 | Account for disclosures, packed cases, missing turns and facts served too late across the remaining 23 banks. Document unresolved cases. |
| #206 | Check shell and repository assumptions across development banks, starting with zealot, gate and execute. Supply needed facts for replies and require observed actions for execution claims. |

- **Q1 (user):** Credit verified prior work against each criterion. Carry forward gaps and contradictions regardless
  of issue state. Preserve prior approvals within their recorded scope.
- **Q2 (user):** Cover all development banks. Require observed disposable-workspace evidence for action claims.
  Keep advice and interviews conversational. Unsupported actions remain visible gaps with no action credit.
- **Q3 (user):** Reuse complete, comparable runs with matching inputs and rerun gaps. A valid failing grade counts
  toward coverage. A missing or invalid result does not.
- **Next owner (assistant routing judgment):** spec — define evidence requirements, comparability and how to
  demonstrate coverage without conflating independent changes.

**Challenge record:**

1. Target: `intent.md` for #193 and its descendants, covering prior work, action evidence and baseline completeness.
2. Execution: 2026-12-27, one round asked and answered, Q1 through Q3.
3. Resolutions: the user accepted all three recommendations above, covering criterion-level credit (Q1),
   observed action evidence across development banks (Q2) and selective reuse of comparable runs (Q3).
4. Remaining questions: two downstream questions for spec draft below. No direction blockers or deferrals remain.
5. Concerns weighed and set aside: issue state can misrepresent delivered work (resolved-by-answer Q1), a pilot
   alone leaves action coverage unknown (resolved-by-answer Q2), and requiring every skill to pass would reward
   weaker checks (resolved-by-answer Q3).

## Open questions

- **downstream — spec draft:** What evidence connects each criterion and action claim to a case, its served
  turns, its execution conditions and its observed effects, including unsupported environments?
- **downstream — spec draft:** Which input identities, controls, execution conditions and cutover records prove
  that a prior run is complete and comparable enough to reuse?
