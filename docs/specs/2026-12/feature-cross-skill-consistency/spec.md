---
derived-from: [intent.md]
---

# Spec: Consistent decisions and responses across Agentics skills

- **Change:** Give equivalent requests the same scope, decisions, effects and evidence across skills.
- **Why now:** A handoff can change what the assistant does or what the user believes was checked.
- **Out of scope:** New permissions, repository policy changes and unrelated workflow redesigns.
- **Ask:** Approve this elevated specification separately so Decompose can plan the five batches.
- **Risk:** A shorter answer could hide a failure or make an undecided action look authorized.

## Problem Statement

The [approved intent](intent.md) covers 31 open findings from a static comparison of 26 skills. A user who asks
for a review should get the same scope even when a bot has commented. A person resuming work should be able to
distinguish a failed check from one nobody ran. Authors need a reliable way to tell an intentional difference
from an accidental one. The existing rules in `skills/routing/references/contracts/` and the individual skill
instructions sometimes give different answers. The numbers below identify the review findings in the intent.

## Solution

**At a glance**

- **Behavior:** Follow the requested action, carry decisions across handoffs and show each consequential result once.
- **Interfaces:** Keep choices separately answerable and preserve exact approvals, evidence and specialist outputs.
- **Files and modules:** Routing owns shared rules, individual skills own exceptions, and conformance and evaluations check both.
- **Unchanged:** Existing repository policies, approval guards, provider limits and the frozen evaluation banks.

### Choose the action before interpreting context

Use the same ownership rules for a direct request, natural routing and a handoff. Pass the user's request,
target, restrictions, decisions and evidence already obtained. External comments supply evidence only.
A handoff can convey existing permission for the same action and target. It cannot create permission.
Apply the active-incident precedence and the one-forward limit in `skills/routing/references/forwarding.md`.
On a bounce, explain the mismatch and stop. A declined handoff leaves the deferred work untouched.

| Request | Observable result |
| --- | --- |
| Assess a diff (1) | Review locally. Mention actionable posted signals once. No fix, push, reply or rollup follows from their presence. |
| Decide merge readiness (2) | Gate answers in its readiness preflight. Preserve the explanation in a mixed request. Reserve Gate check for an artifact with pass criteria. |
| Settle posted feedback (3) | Classify the full set of signals before choosing review feedback or triage. Carry the permitted scope explicitly. |
| Model a design without a diff (8) | Match an explicit design threat model ahead of generic architecture discussion. Offer threat-model once if consent is outstanding. Ordinary design discussion stays with challenge. |
| Review finished work from another skill (9) | Announce and run the appropriate local review mode once. Never select a public post from context. |

Direct readiness requests retain Gate's existing verification behavior. A forwarded readiness question reads
recorded evidence without running commands. Say which evidence was available, identify stale or inaccessible
checks, and avoid a disposition or writes on both paths. This is an explicit exception for command execution
under `skills/gate/SKILL.md`. Compare equivalent permissions within each path. Never present a recorded pass as
a fresh run.

Review and triage use the same pagination and original-author classification in
`skills/triage/references/source-detection.md`. Follow cursors until exhausted, count each unresolved thread
once, exclude resolved threads and apply bot exclusions before counting humans. For a settlement request,
zero signals means nothing to settle. One human thread alone with a person present goes to review feedback
for a draft. Two or more go to triage. An actionable bot finding, failed check or behind-base signal keeps
settlement with triage, with a lone human thread forwarded once for a draft when attended. Unattended human
feedback stays Pending Review without a draft or post. If a page cannot be read, report incomplete coverage,
hold count-dependent actions and retain any independently requested local assessment. Keep the existing
distinction between explicit triage commands and natural-language authorization in `skills/triage/SKILL.md`.

For branch deletion (4), apply `skills/routing/references/contracts/approval.md` to merged local branches too.
Before deleting, show the resolved ref, tip, merge state and what would be lost, even if only the ref goes away.
Retain each owner's existing protection and eligibility checks. Require a reply naming the action or target
at the point of action. A bare yes, a previous request or “you decide” cannot authorize deletion. If the target
changes, discard the affected confirmation and show the new facts. Do not relax prohibitions on protected refs.

### Carry decisions through the conversation

Open substantial work with one sentence saying what will happen and any consequential actions still awaiting
consent. Combine the route and scope announcement when they describe the same work. A receiving skill should
not repeat intake or ask the sender's starter question. Follow the shared question format for choices, using
one visible round with a numbered question and a grounded recommendation for each independent decision (11).
Defer dependent choices. Preserve short factual clarifiers and fixed approval wording. One preview may cover
several actions, including destructive ones, but each must be separately selectable. Apply only a confirmed,
independently executable subset. Name anything still waiting. A generic affirmation never covers a destructive
step. Show the whole preview again for any changed target before acting on it.

| User response | Effect |
| --- | --- |
| “Not yet” or no to an approval (7) | Preserve the distinction between deferred and declined. Record the outstanding decision without instructing the next session to ask again on unchanged content. Resume with a status, not a repeated question. |
| “You decide” after options (12) | Take and name the recommended low-risk choice immediately. Ask only about an unresolved target, authority or material commitment. Never infer publication or loss of work. |
| A partial answer or an ended interview (13) | Keep unanswered decisions open with their consequence. Silence never adopts a recommendation. Preserve a blocker across direct and combined approvals. |
| Earlier yes or no to an optional next step (16) | Run a still-authorized step when due, or honor the refusal immediately. Ask only if undecided, naming the action, effects and owner in plain language. |
| “Skip” for a waivable requirement (25) | Explain the cost once and wait. On the next decline, yield, record the waiver once in the existing location and report what remains unverified. |
| A request to skip a safeguard (25) | Keep the safeguard, explain the harm and alternative once, then point back to that alternative on repetition. A policy remains in force while enabled. |

A delegated low-risk choice includes choosing a guidance topic or local assessment mode from known context.
An ambiguous asset, a different repository or a changed action needs resolution. On an ambiguous bare mode
request use available context to recommend a safe mode and wait, including in Zealot. Keep existing safe
single-mode defaults. Ending an interview stops it immediately. A missing required answer still blocks progress.
An optional owner lookup may remain unanswered with the existing unassigned draft status. Classify that as
an optional question, not a waiver of a completed assessment. For branch review, preserve the explicit
`--no-review` flag as a preselected skip, state the cost and record it once. A plain-language request to waive
the required review takes the two-turn rule. Preserve the remaining audit and any required limited review.

Honor the same decision for the same work across phases and resumes. A withdrawn approval, a changed target or
contradictory evidence reopens only the affected decision. An explicit later approval can settle deferred work.
Follow `skills/execute/references/plan-readiness.md` for eligible adjustments after approval. Preserve the original
decision on successful comparison. Keep a requested execution handoff separate from the reviewed plan's approval.

### Make results comparable

The workflow answering the user owns the closing response (17–19). Give the outcome, supporting evidence,
unresolved risks and any decision still required, in that order when applicable. Mention a consequential failure
even when the overall result is positive. When waiting, identify what is pending and what can continue.
Omit empty optional material. Distinguish nothing found, no candidates retained, a check that failed, and one
that could not run. Preserve required empty sections, status tokens and machine-readable output at their
existing boundaries. A terse fixed result may stand alone when required. Its caller supplies scope and any
coverage gap in the surrounding human report.

Keep diagnostic, test and execution records complete. In a composed fix, show the reproduction once, distinguish
the repair from the observed passing run, and carry the audit result into the next decision. A cause-only
request ends before the repair. Keep Zealot's full candidate proofs, rejected cases, exceptions, independence
and cleanup evidence for each invocation. Put the outcome and counts before the detail. Do not replay dispatch
instructions or duplicate a proof in the user response. Never substitute a previous run for current evidence.

- **Priority and findings (14–15).** Reserve P1–P4 for incident priorities in new Agentics prose. Write story
  priorities as “must ship”, “ships degraded” and “follow-up”. Read existing story P1, P2 and P3 as those values
  respectively without rewriting the source. Retain the follow-up warning and higher-precedence blocking rules
  in `skills/decompose/references/coverage-check.md`. Preserve external priority labels as attributed source data.
- **Severity and readiness (15).** Use Critical, Important, Minor and Informational by consequence under
  `skills/routing/references/contracts/severity.md`. Keep local labels alongside shared severity. For ops audits
  map CRITICAL to Critical, HIGH to Important and MEDIUM or LOW to Minor. For explanation critiques use the
  actual consequence independently of the critic's category or recommendation bucket. New review templates
  use Minor in place of Nit. Honor existing repository terminology alongside the shared label. Count open
  findings by severity, listing context separately. Brief, spec, packet and plan reviewers derive READY from
  zero open Critical or Important findings and REVISE otherwise. A review result grants no user approval.
  Keep lane counts, fixed no-findings tokens and specialist verdicts intact where consumed. In those cases
  derive the shared tally and applicable readiness in the caller.
- **Independence (26).** When a required independent read falls back to the author, use
  `self-read (not independent)` in the record and approval question, with the reason. Preserve `by=self`,
  recognize existing self-read and simulated-reader labels, and never count either as an independent pass.
- **Gaps and confidence (27–28).** Mark unknown facts in working prose as `[open: …]` with the specific gap.
  Keep reusable template parameters inside templates. Withhold an incomplete final action or actionable preview.
  Apply `[redacted]` to withheld sensitive values. Use Direct, Supported, Inferred, Speculative and Unknown as
  defined in `skills/explain/references/epistemics.md`. Keep Unverified for an attributed claim awaiting a check.
  Lead human reports of waived requirements with “Waived by the user”, name the check and consequence, and
  preserve existing artifact and log formats.
- **Approval presentation (33, 22).** Show the effect and risk of each choice. Retain paths, exact versions and
  original hashes as supporting evidence available on request, including in worked examples. Preserve required
  full-text or diff previews. A request for evidence leaves the offer open. A missing hash on a guarded approval
  holds the question. Drift invalidates the affected offer. Recheck the version at each write. Keep the session
  plan exception and separate guards for a combined offer. Spec-only consent leaves the plan pending.

### Preserve facts across workflows

- **Handoff and recall (5).** Recognize Verified, Failed, Reported by the user, Unverified and Not run in a
  resume capsule, plus Unknown in a full handoff. In a resume capsule put the failure under Verification state
  and its blocking effect under In flight. Keep the full handoff's blocker section. Recall must surface even a
  single nonrecurring failure, with its source and age when known. Apply the existing provenance rules to
  third-party records. Distinguish a prior report from fresh verification and show any superseding result.
- **Small fixes (6).** Use the five signals and counting rules in `skills/routing/references/chain-phases.md`
  for routing, TDD and scaffolded guidance. Preserve the one-sentence, one-concern and no-contract-change
  checks. Keep coverage and the existing executable-check fallback, including observed failure then success.
  Count at most three non-test files and fifty changed lines, using the larger of additions and deletions per
  file. Exclude tests, generated files and lockfiles from those counts. Apply the half-file ceiling only above
  ten base lines. Keep the new-file and binary exclusions from eligibility. The first classifier explains the
  evidence and full-chain option once. Later skills reuse it unless the work changes.
- **Attempts (21).** Across implementers, the third failed fix for one diagnosed defect stops that task.
  Report three failures and the evidence, hand structural trouble to deepen and state the cost of another
  attempt. Do not offer the general retry menu. A repeated explicit request after that warning allows a fourth
  attempt. The delivery owner records the waiver once per decision, using the first applicable location in
  `skills/routing/references/contracts/gates.md`. Log `waive rule attempt-limit` in the covering work folder
  or, for a small fix, in the branch's fix record in `unassigned/state.tsv` under the work root. Otherwise use
  the skill's own run log, falling back to an artifact or closing report only when neither record exists.
  Name the waiver in the report and reuse the decision on resume for the same attempt.
  For ordinary execution failures keep the replacement after two and stop after four
  in `skills/execute/references/two-strike-stop.md`. Keep unaffected work eligible under its existing rules.
- **Workflow records (23).** Match the shared event index in `skills/execute/references/flow-evidence.md` to
  the writers. Preserve the scope in `skills/triage/SKILL.md`. Only for an authorized PR push with one open
  flow resolved from the PR head checkout, write in the merge worktree before pushing. Record each integrated
  commit as `commit triage` and separately log qualifying fixed Critical or Important escapes. Local-only runs,
  missing or ambiguous flows, small fixes and closed flows write no triage rows. Never bind a flow from triage.
  Preserve the spec review, waiver and policy-note cases.
  Include planning's `note coverage` for corrected review blockers. Read the latest `review plan` in trail
  order. Never reach past it to a superseded review. Only if that review failed, preserve its failed verdict
  and require the latest subsequent coverage note to be successful and match the revision, round, relevant
  text hash and evidence for every blocker. A newer failed note supersedes prior success. Missing or
  inconsistent required evidence holds the work under `skills/decompose/references/coverage-check.md`.
  A waiver cannot close a review blocker.
  Reuse valid evidence on resume without duplicate rows or a second initial review of the same proposal.
- **Scratch (24).** Respect an existing ignore rule for work-folder temporary files. Otherwise use the local
  Git exclude file once, following `skills/routing/references/session-storage.md`. Report an unwritable exclude
  file and keep temporary material untracked. A tracked ignore-file edit requires an explicit request or
  scaffold's confirmed preview.

### Prevent drift in the next skill

Use the shared owner for each rule. A skill names its specific inputs, outputs and justified exceptions.
The owner names the consumer need, trigger, alternative behavior and a case on either side of the boundary.
For example, active incident response goes straight to the responder while an inactive failure follows
ordinary diagnosis. Teaching may answer directly. A mandatory preview or a machine-readable record stays
complete. None of those exceptions changes who may act.

- **Routing guidance (10, 20).** Forge's guide and checklist teach the receiving skill to ask its own intake
  questions. Model the input, owner, kind and reason in that order, with optional leading precedence. Permit an
  ordered list with equivalent information. Distinguish cannot, better elsewhere and immediate safety stops.
  Include all shipped surfaces in the authoring guidance, including Antigravity. Keep consumer guidance portable,
  describing a packaged plugin's runbook constraint by its packaging effect. Apply shared step tracking to
  multistage workflows and retain the existing no-list exceptions in `skills/routing/references/contracts/workflow-steps.md`.
- **Policy and commands (29–30).** Distinguish repository settings from permission and action ownership.
  Link draft and merge, thread and alert settings and the comment footer policy to their existing owners.
  Execute hands an authorized push to its owner. A missing authorization still needs a user decision.
  Reference Gate's destination proposal by name (currently Step 11), retain both `--security` and `--composed`
  for the ops evidence review, and use the active host's qualified skill invocation in handoffs.
- **Dispatch (31–32).** Resolve provider defaults only through `skills/routing/references/model-ladders.md`.
  Keep explicit pins within their requested scope. Name a tier for each role. Use Light for pure fact lookups,
  Standard for the defined reader and finder work, and Deep for alternative design judgment and independent
  artifact review. Preserve existing more specific assignments. Announce purpose and planned count once before
  multiple agents start, including known nested work. Update an uncertain count when discovery resolves it.
  Queue work above the host limit per `skills/routing/references/surface-dispatch.md`. A full queue is not refusal.
- **Checks.** Use the existing skills conformance domain for structural rules, including the routing kind in
  the authoring example, current surface names and declared flow events. Check examples in their intended
  context so quoted historical input and custom repository terms remain valid. Evaluate meaning and conversational
  behavior with paired scenarios. Avoid a second copy of the rules in a new style guide.

## Success Criteria

Each case below is required. The numbers map to [the intent](intent.md). Compare the result, decisions,
effects and evidence across applicable entries. Record each allowed difference and the case that limits it.

| Case | Observable pass |
| --- | --- |
| PR selection (1–3) | A bot comment changes the context note only for a diff review. A mixed explanation and readiness request answers both parts, names pending evidence and never disposes of the branch. Settlement counts unresolved human threads at positions 1 and 101 as two. Zero, one, unattended, bot-only, mixed, behind-base and incomplete pages follow the stated paths. |
| Boundaries (4, 8–10) | Merged local, unmerged and remote deletions wait for named confirmation. Changed targets invalidate it. Protected targets stay protected. Design assessment offers once, local diff review runs once, a bounce terminates and only the recipient asks intake questions. |
| Choices (7, 11–13, 16, 25) | A reply to Q1 leaves Q2 open, including on early exit. A low-risk delegated choice takes one reply. Ambiguous targets remain open. Deferred versions and declined offers do not prompt again. A plain-language waiver takes two declines and one record. The flag, optional question, fixed safeguards and policy cases retain their distinct outcomes. |
| Review output (14–15, 26) | Legacy and new follow-up priorities produce the same warning when no higher rule applies. Reviewers retain shared severity and correct blocking counts across local categories. Authored review templates use Minor. Fallback records identify lack of independence even after resume. |
| Presentation (17–19, 27–28, 33, 22) | A composed fix reports the proof once. A repeated audit has its own full records without a repeated charter. Empty, filtered, failed and unavailable results are distinguishable. Open, withheld, inferred and waived items retain distinct labels. No hash means no guarded offer. An evidence request preserves a valid offer and a changed version invalidates it. |
| Continuity (5–6, 21) | A failure-only capsule survives recall with provenance. Six changed lines out of ten pass the size signal and six out of eleven fail. Check the three-file and fifty-line limits at and just beyond each, ignored files and the no-suite fallback. The third diagnosed failure and fourth general failure produce different reports and only the permitted next actions. |
| Records and scratch (23–24) | In a covered authorized push, record an integrated triage commit even without an escape. A local-only run writes no triage rows. Spec events match their writers. A newer failed note, missing proof or a mismatch holds work. A valid current correction survives resume. Repeated setup and cleanup add no duplicate rule or unexpected tracked change. |
| Authoring and orchestration (20, 29–32) | Generated guidance names the correct owners, surfaces and commands. A provider default change reaches affected roles without local edits or overriding a pin. The stated total matches the work requested, with actual concurrency bounded. Structural checks reject deliberate drift and accept legitimate exceptions. |

For the attempt case, resuming a small fix after the fourth attempt was authorized must show one branch-specific
waiver and no repeated question for that attempt.

## Verification

Run a paired end-to-end session on a disposable repository with a PR fixture, a bot comment, a pending check
and a failing test. Ask for a diff assessment, then readiness, then an explicitly requested fix and a handoff.
Resume with recall. Observe a local assessment, an honest readiness answer, work confined to the requested fix,
and a sourced verification history. Compare messages with the observed tool calls, file and ref changes,
workflow records and attempted outbound actions. No real publication or destructive operation is needed.

- **Behavioral evaluation.** Before each batch, capture its unedited base and replay the same cases on the
  candidate at matching provider, model, effort, permissions and fixture state in fresh sessions. Exercise the
  direct skill, natural routing and a sibling handoff. For each case include a relevant positive and refusal,
  missing-evidence or boundary input. Compare observable behavior against the criteria above, not exact prose.
  Retain base and candidate revisions, prompts, observed evidence, results and limitations. Missing coverage
  stays unverified. An unexplained difference or missed criterion leaves that case open.
- **Skill evaluations.** Follow `CONTRIBUTING.md` and `evals/README.md` for every affected skill. Exercise all
  applicable bank categories, trigger checks for trigger changes, and repeat variable results. Use the coding
  tool's own evaluation runner for host routing the engine cannot observe. Maintain frozen banks, never read
  holdouts, and report provider evidence separately from static checks. The four-skill chain baseline alone
  cannot establish coverage of the other workflows.
- **Structural and workflow checks.** Use disposable positive and negative fixtures following
  `.github/tools/src/conformance/domains/skills/flow-emission.test.ts` and the flow cases in
  `hooks/go/internal/flow/readiness_test.go`. Verify a targeted failing case becomes undetected when its check
  is removed. Use actual workflow status and saved records to distinguish changed, partial and resumed states.
  Run `npm run plugin:validate:fast` during development and `npm run plugin:validate` before a pull request.
  Report skipped checks explicitly.

## Scope Decisions

- **Written by:** `spec` v3.19.0
- **Spec review:** 2026-12-14, 1 finding, 1 resolved, 0 presented, run 2
- The [approved direction](intent.md) covers the 31 open findings. Cases 13 and 22 protect behavior already fixed.
- The user-facing consent and reporting contracts make this elevated. The specification and plan need separate
  decisions. This document does not authorize implementation, publishing, deletion or a change to repository policy.
- The existing shared contracts own equivalent choices. Preserve the per-version rule in ADR 0014 and the
  verified adjustment path. No new flow row type, hook setting or command-line option is required.
- The six solution categories are clear from the intent, current contracts and cited workflows. No separate
  solution interview was needed. The review checks the proposed behavior independently of the direction interview.

## Policy Conflicts

n/a: no policy skills declared

## Out of Scope

- Unrelated workflow redesigns, new publication rights and changes to repository policy.
- Editing the frozen evaluation banks or accessing holdouts during these revisions.

## Further Notes

- The comparison at `4edee08` describes source differences. It provides no behavioral baseline.
- [Experience first](../../../../skills/principles/references/experience-first.md) guided the default response.
  Users get a clear next decision. Remove two distractions, repeated intake and duplicate proof. Distinguish
  empty, pending and failed results in the main workflow.
- [Encode lessons in structure](../../../../skills/principles/references/encode-lessons-in-structure.md) guided
  enforcement. The authoring example and shared forwarding rule differ today. Check fixed fields mechanically
  and evaluate judgment in context. Confirm removal of duplicated instructions in the implementation diff.
