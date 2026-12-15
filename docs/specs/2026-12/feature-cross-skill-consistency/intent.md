# Intent: Make Agentics skills consistent across entry points

- **Change:** Give users a predictable conversation and outcome when the same work reaches different skills.
- **Why now:** Shared rules have improved, but individual workflows and examples still give conflicting instructions.
- **Out of scope:** Redesigning unrelated workflows, changing repository policy or granting new publication rights.
- **Risk:** A uniform presentation could hide a failed check or turn a recommendation into permission to act.
- **Source:** The conversation and its cross-skill review, refreshed against the changes in pull request #119.

## Problem

A user should not have to learn a different way to ask, answer or interpret results for each skill. A request to
review a diff can reach remediation because a bot left a comment. A resumed session can ask again about a version
the user deferred. A failed test can lose its status when a handoff becomes a recall brief.

The review at `4edee08` identified conflicting instructions. It did not measure how often those conflicts affect
live sessions. For example, `skills/diagnose/SKILL.md` stops after three failed fixes, while the bug-fix branch
in `skills/execute/references/two-strike-stop.md` points to a report describing four failures and a retry menu.

## Outcome

A user who makes the same request directly, through routing or through another skill can predict what will run,
what needs a decision and what remains unverified. On resume, the user can tell which earlier decisions still
apply. Where the task warrants a different response, reviewers can explain why.

Account for every open review finding. Compare equivalent requests before and after each batch, including cases
where the assistant should stop, keep work local or preserve a failed result. Retain the distinction between a
source review and observed behavior.

## Affected users and systems

- Users of the 26 Agentics skills, including people who resume work or delegate a choice.
- Skill authors and reviewers who maintain shared rules, examples and generated repository instructions.
- Workflows that consume approval decisions, findings, verification records and handoffs across coding tools.

## Constraints

- Preserve the approved scope, exact-version checks, required previews, repository policy and limits on remote actions.
- Preserve the fixes for unanswered interview questions (13) and unavailable approval hashes (22) as regression cases.
- Keep the existing evaluation banks frozen during skill revisions. Do not access holdouts. Follow the repository's
  evaluation and validation requirements and distinguish recorded evidence from unrun checks.
- Keep the work portable across repositories. Do not make access to the original review session a prerequisite.

## Decisions

The user accepted one intent and one shared specification covering the 31 outstanding findings, with five separately
reviewable batches and a baseline before behavior changes. Numbers below refer to the conversation's review findings,
not issue numbers.

1. **Routing and ownership (1–4, 8–9).** Distinguish review, readiness and remediation. Count all relevant threads.
   Resolve the merged-branch confirmation difference and inconsistent handoffs for local review and design assessment.
2. **Conversation (7, 11–12, 16, 25).** Address deferrals, partial answers, delegated choices, earlier decisions
   about the next step and how the assistant responds when the user declines.
3. **Results (14–15, 17–19, 26–28, 33).** Align priorities, findings, review conclusions, repeated evidence,
   combined reports, empty results, reviewer independence, missing values, redactions, confidence and waiver labels.
   Bring approval examples into agreement with the current evidence rules.
4. **Behavior across phases (5–6, 21, 23–24).** Preserve failed checks, apply the same small-fix thresholds,
   report the correct retry count and next action, retain required workflow records and use consistent scratch storage.
5. **Authoring and enforcement (10, 20, 29–32).** Align forwarding guidance, starter templates, policy ownership,
   commands, model selection and notice before multiple agents start. Protect shared rules against future drift.

- **Q1. Scope and consent.** The requested action governs the workflow. For a local review, mention actionable
  signals once and wait for a request to fix them. Carry explicit permissions across handoffs without expanding them.
- **Q2. Delegated choices.** When the user says “you decide”, take the recommended low-risk choice immediately
  and say which. Ask only if the target, authority or a material commitment remains unclear. Delegating a choice
  never grants permission to publish or discard work.
- **Q3. Declined steps.** Accept a declined optional offer immediately. For a required but waivable check, explain
  the cost once and honor a second decline. Keep nonwaivable safeguards intact.
- **Q4. Conversation and evidence.** Open substantial work with one sentence. Group independent decisions in one
  round with a recommendation for each. Close with the result, evidence, unresolved risks and any decision still
  needed. Keep detailed records available on request. Always show required previews and consequential failures.
- **Q5. Specialist exceptions.** Allow a different structure only for a concrete need such as urgent incident
  response, teaching, a required approval preview or a format another tool reads. The owner documents the reason
  and tests that the exception stays within its intended scope.
- **Q6. Success criteria.** For each batch, compare the same scenario through direct invocation, routing and a
  sibling handoff against a pre-edit baseline. Require matching scope, decisions, effects and evidence across
  entry points except for documented exceptions. Allow natural wording to vary. Run the affected skills'
  evaluations as well.
- **Challenge record:**
    1. Target `intent.md`, covering scope, delegation, declines, presentation, exceptions and evaluation.
    2. 2026-12-14, one round asked and answered, Q1 to Q6.
    3. The user accepted each recommended answer for Q1 to Q6 as recorded above.
    4. No remaining direction questions.
    5. Q1 and Q2 keep context and delegated choices from expanding permission. Q3 preserves safeguards.
       Q4 keeps failures visible. Q5 and Q6 preserve justified differences while testing equivalent outcomes.
- **Next owner (assistant routing judgment):** spec — define the shared interaction rules, exceptions and
  acceptance cases for all five batches.

## Open questions

None.
