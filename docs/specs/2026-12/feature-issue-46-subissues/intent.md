# Intent: Keep workflow decisions consistent across phases

- **Change:** Carry settled decisions through planning, execution, resume, and Gate so users only have to decide what remains open.
- **Why now:** A delivery adjustment can trigger another approval, while the guides promise that some changes to approved text need no decision.
- **Out of scope:** New authority to publish, broader audit exemptions, and changes to unrelated workflows.
- **Risk:** A changed plan could silently expand approved scope or drop a required check.
- **Source:** The conversation requests issue #46 and all seven sub-issues in this session.

## Problem

A user can decide how to proceed after diagnosis, approve a scope, and then face the same questions again after a
handoff. The workflow also gives conflicting advice about when silence counts as a decision, when a plan edit needs
approval, and which commits need an explanation.

The current flow helper marks a change to the main text of an approved plan as stale. It cannot tell whether the
change reorders two tasks or removes a requirement. The lane instructions describe a separate setup commit as
routine, while the audit checks whether its paths are inside the work folder. The build and ship guides also describe
automatic reconciliation where Gate asks the user to review changes.

## Outcome

The same work should lead to the same decision in a continuous session and after a pause. Exercise these cases
together across phase boundaries.

- **Readiness (#12).** Review the initial plan once, address findings, and ask once whether execution may start.
  Reordering tasks within approved scope preserves readiness. Changing a required outcome calls for renewed approval
  of the affected intent or specification.
- **Unfinished discussions (#19).** End a round after one answer. The summary and specification distinguish that
  answer from each remaining recommendation and say whether each open item prevents approval.
- **User decisions (#21).** Change direction after diagnosis and enter a later phase with a user-directed change.
  Routing, Challenge, Spec, Decompose, and TDD honor applicable decisions and waivers without repeating the question.
- **Commit ownership (#22).** At intake, between waves, and on resume, record routine work without asking about
  bookkeeping. For an unexplained change, describe its effect and the available choices. Record the answer and
  require evidence before attributing it to the user. Keep affected work paused while ownership remains unexplained.
- **Lane setup (#23).** Check the standalone merge-rule setup followed by the plan commit. The expected pair clears
  the audit. An unrelated attributes edit or a commit mixing setup with code still requires evidence.
- **Gate guidance (#24).** Someone following any consumer guide can predict when Gate shows changes, which text
  needs fresh approval, and how to handle an audit finding, including accepting a user-owned commit.
- **Plain language (#33).** At approval, resume, and a blocked step, the user can tell what changed, what they can
  decide, and what happens next. Keep technical identifiers and verification details available as supporting evidence.

## Affected users and systems

People approving work, agents continuing it, and reviewers checking a branch rely on the same decisions. The affected
surfaces include the workflow skills and shared references, the flow helper's status and audit output, the work
folder and local approval evidence, and the consumer guides.

## Constraints

- **Scope.** Approved intent and specification govern the work. Keep separate permissions for changes to those
  documents, runtime behavior requiring consent, and external actions.
- **Evidence.** Preserve approval checks, verification, and commit attribution. Keep routine execution at one task
  commit per task, with required test, correction, and record commits separate.
- **Verification.** Exercise both the permitted transition and a nearby case that still requires a decision. Evaluate
  changed skill behavior against the base with the development banks frozen and holdouts untouched.

## Decisions

- **Scope requested by the user.** Handle #46 and #12, #19, #21, #22, #23, #24, and #33 together in this session.
- **Q1. Plan edits on resume.** Keep readiness when the edit can be verified against the approved intent and
  specification. If a change is unexplained, show the difference and ask only about the uncertainty. Changes to
  intent or specification still require fresh approval of the affected document.
- **Q2. Existing plans.** Apply the same rule to earlier plans when the original approval and governing scope can
  both be verified. Keep existing approval checks when either is missing.
- **Q3. Unanswered recommendations.** Block specification approval until questions about scope, behavior,
  authorization, and acceptance are explicitly settled. Carry clearly optional implementation details forward as
  visible follow-ups. Silence never counts as agreement.
- **Q4. Prior decisions and waivers.** Honor a decision across phases and resumes for the same change. A waiver
  covers only the step the user waived for that change. Reopen only the affected question when direction changes
  or new evidence contradicts the decision. Preserve separate approval requirements.
- **Challenge record:**
    1. Target `intent.md`, covering readiness on resume, existing plans, unfinished challenges, and prior decisions.
    2. 2026-12-11, one round asked and answered, Q1 to Q4.
    3. The user accepted the recommendation for each of Q1 to Q4 as recorded above.
    4. No remaining direction questions.
    5. Resolved by Q1 and Q2, an earlier approval alone cannot justify a changed plan. Q3 and Q4 prevent an
       unfinished discussion or a narrow waiver from granting additional authority.
- **Next owner (assistant routing judgment):** spec — define how to verify scope, carry decisions across phases,
  and distinguish routine commits from changes that need a user decision.

## Open questions

None.
