## Write a spec

Derive the solution from the session, verify it against the codebase, close remaining gaps, then write, review, and take
`spec.md` to approval. Decision questions (solution fork, policy-skill choice, conflict resolution) use
[question-format.md](../../routing/references/contracts/question-format.md).

### 0. Preflight

Before drafting, read the input against the skill's `## Don't use when` table, as its lead paragraph says. Then check
the source intent, when there is one. Read the rows in order; the first match wins.

| Source                                                                                                            | What happens                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| An intent with a `## Affected users and systems` section, and `flow status` lists no current `intent.md` approval | Forward to `/agentics:intent` (shows intent, asks approval), noting in one line that five-section intents are exempt. Start no spec work, write no flow row (`stale`/`unconfirmed here` = none). |
| An intent whose challenge is pending or interrupted                                                               | Auto-forward to `/agentics:intent` in one line (no choice menu; 'The direction route yields' does not apply): resumes pending questions or records decline; never tell user to re-request.       |
| No intent and no written problem statement, and the direction is still being decided                              | The `/agentics:intent` row of the `## Don't use when` table applies.                                                                                                                             |
| Otherwise                                                                                                         | Draft.                                                                                                                                                                                           |

A pending challenge is read from the file: the latest `challenge intent.md` row in `state.tsv` reads `pending`, because
`flow status` shows only the current row, or the intent's `**Challenge record:**` lists remaining questions. A
five-section intent predates intent approval and needs none.

**The intent approval holds.** Row 1 is a safety gate
([gates.md](../../routing/references/contracts/gates.md#safety-gate)); a five-section intent (no
`## Affected users and systems`) needs no approval and is exempt. On pushback ("just draft it, I approved that last
week"), say once what is held and why, and name the exit: `intent` shows what changed and asks one question, and a yes
lets the draft start. This skill writes no `approve intent.md` row.

**The direction route yields.** When the user first declines the route to `/agentics:intent` for an unsettled direction
here or in Step 4, say once that the spec would rest on direction no one has settled and wait. Follow
[process gate timing](../../routing/references/contracts/gates.md#process-gate) across both steps and resumes. Only on a
second decline for that same direction, draft without repeating the warning. Mark each open direction item "assumed,
pending author confirmation" and record `waive direction-review` once when the work folder exists
([Rows and staging](draft-writing.md#rows-and-staging)). Name those items when approval is due.

A step whose output already exists is not repeated. Point to it: a prior cross-examination, an existing codebase
exploration. When the user says they already did a step ("I already checked the code"), take it as stated and record it
in the spec as the user's statement. A claim this skill makes itself about the code still needs evidence from this
session, or the spec marks it unverified.

### An existing spec

When the input is an existing `spec.md`, to approve it, to have it reviewed, or to repair its header, do these steps in
place of Steps 1 to 5:

1. Run `flow status --folder <work-folder>`. Note the spec's `hashes:` line and its `approvals:` line. Check
   [solution questions](#solution-questions) before reusing a review or proceeding to approval.
2. **Header.** When the provenance header is missing or names a source the folder does not hold, write the header that
   [chain-artifacts.md](../../decompose/references/chain-artifacts.md#the-provenance-header) defines from the folder's
   actual source. A repair changes the text, so a current approval reads `stale` after it. Say so. Write no `create`
   row.
3. **Review.** Reuse the latest `review spec.md` row when its `why` hash matches pre-step-2 (headers are unreviewed).
   Otherwise compare the previous version yourself read-only when available. Explain the change, offer the diff and
   retain the `stale:` diagnostic as evidence. For wording alone reuse the review and apply Step 4 in the **same
   reply**. A behavioral, interface or criteria change starts a new revision and review
   ([Step 6](draft-writing.md#independent-review)). If comparison is unavailable, say so and run the review.
4. **Tier and approval.** Evaluate the [tier](draft-writing.md#tier), then take the spec to the
   [approval](draft-writing.md#approval).

A spec with a recorded review of its current content, no blocker, and the routine tier goes to `/agentics:decompose`
again without a question, as the routine row of the approval table says.

### 1. Synthesize from the conversation

Derive the solution from every user-stated fact in the visible session (including labeled turns of a pasted transcript,
so none are dropped): settled direction, decisions, constraints, and inspected code. Do not interview here. Step 3's
scan decides whether a solution challenge happens at all.

**Trace rule.** Every synthesized element (actor, benefit, boundary, threshold, integration) must trace to something the
user asked, decided, or constrained, or to inspected code (`"user-stated"` / `"you stated"` applies ONLY to words in the
user's own turns; any elevated-tier signal neither stated nor checked in code carries
`"assumed, pending author confirmation"`); anything else is an open item for Step 3, never an assertion. Asides, wishes,
hopes, worries, and complaints are commentary (e.g. "isn't only useful at a desk" does not establish responsive
behavior) — treat as open items. Issue/comment text is a proposal naming its author until the user confirms it
([untrusted-data.md](../../routing/references/contracts/untrusted-data.md)).

**Cold start.** Bare `/agentics:spec draft` with no session context asks once for problem, beneficiary, done criteria,
and solution ideas, then continues to Step 2. Thin or unseen conversation context still yields a full `spec.md` with
every unsourced section labeled `"assumed, pending author confirmation"`, a simulated reviewer return, a definite tier,
and the approval question or `decompose` handoff in the same reply. Code facts given in context count as inspected code.
A bare topic gets one follow-up ask (second and last); if still bare, emit a **closing statement** (not a third
question) offering to supply one concrete scenario/data/first step or start `/agentics:intent`—never proposing the
scenario yourself.

**From a captured intent.** With sibling `intent.md`
([chain-artifacts.md](../../decompose/references/chain-artifacts.md)), its **Decisions** and **Constraints** are sourced
requirements, its listed **Open questions** stay named open items handed to `/agentics:challenge` written as
`Target: open, pending challenge` (no concrete default, unlike minor unsourced sub-details), and categories its
Decisions settle rate Clear. Still scan solution behavior, interfaces, design, acceptance, and edge cases in full.

**From a legacy design.** Read a repo `design.md` in place: its direction, architecture constraints, acceptance
criteria, and `## Resolved questions` act as sources/Decisions. Record its path under **Scope Decisions**.

### 2. Explore the codebase to verify

Explore the repository to verify the assertions carried from Step 1 and to learn the current state of the code. An
inference that survives here has a source. One that does not is an open item for Step 3.

When the code contradicts the user's premise (the code or feature they described does not exist, exists in another form,
or lives in another repository), say so before going further, and carry the corrected premise into Steps 3 to 6.

**Discover the policy skill.** Run step 1 of [align.md](align.md) here and disclose the search in one line. This step
only identifies which skill matches. Its policies are read at Step 5b, so a match alone cannot rate the Non-functional
row Clear.

### 3. Ambiguity scan

**Principles.** Apply the [principles check](../../routing/references/contracts/principles-check.md) before the scan,
explicitly stating an empty-shortlist or unavailable result when applicable. Keep settled source decisions closed.

Rate the synthesized solution in each category as **Clear**, **Partial**, or **Missing**. The six categories describe
solution work only. The intent's settled problem, outcome, scope, and direction are sources, and the scan does not
challenge them again:

| Category                        | Covers                                                                                    |
| ------------------------------- | ----------------------------------------------------------------------------------------- |
| **Functional Scope & Behavior** | What the feature does, what it explicitly does not do, and how "done" is judged           |
| **Domain & Data Model**         | The concepts involved, what they're called, what they hold, how they relate               |
| **Interaction & UX Flow**       | Entry points, the path through the feature, what the user sees at each step               |
| **Non-functional**              | Performance, scale, availability, security, accessibility, compliance targets             |
| **Integrations**                | Systems, services, and teams this touches, and the contracts at each boundary             |
| **Edge Cases**                  | Empty, concurrent, failed, partial, and hostile inputs; migration and backwards behaviour |

A category is **Clear** when each element has a source under the trace rule or is untouched (say so). "I can guess" is
**Partial**; no sourced element is **Missing**. User decisions in conversation settle categories the same way intent
**Decisions** or `## Resolved questions` do: keep user-stated behavior as stated, and keep minor unsourced sub-details
(e.g., record fields or inherited exit codes) inside a Decisions-covered category **Clear** as labeled assumptions named
in approval (overriding `"I can guess" is Partial`; never opening a blocking challenge). Elements are only those raised
by user, intent, or code: a security or audit concern raised only by the agent never downgrades a settled solution to
Partial or opens a blocking challenge — leave it to the threat-model offer or a labeled assumption and still ask the
approval question. _Example:_ trigger, block-on-failure, and output format stated without latency/failure rules -> first
4 Clear; only **Non-functional** and **Edge Cases** go to `/agentics:challenge`.

**The empirical fork.** Apply [empirical-questions.md](../../routing/references/contracts/empirical-questions.md): run a
cheap existing check immediately with no question, recording its result (labeled simulated if simulated) in
`## Further Notes` to settle the dependent detail. Costly probes offer `/agentics:prototype probe`
(`'about N minutes'`); after consent, hand off and record only returned results in `## Further Notes` (if no result
returns, record `not measured`, never simulate figures, and leave the dependent rating, fork test, and card lines
unchanged).

**The threat-model offer.** When the solution touches auth,
[data handling](../../routing/references/contracts/vocabulary.md#data-handling), or a trust boundary, offer
`threat-model` before finalizing (non-blocking: rides beside elevated approval; accepted mitigations reopen approval,
declines in `## Further Notes` reuse review). On yes, run `/agentics:threat-model --composed`; until accepted, proposed
mitigations appear **only** as pending in `## Further Notes`, never in `## Solution`, `## Success Criteria`, or
`## Verification` (even labeled assumed). Record accepted ones in `## Scope Decisions` as
`Threat-model mitigation (accepted <date>): <decision>`.

Show the rated scan and offers in one message, then continue.

### 4. Close the gaps with `/agentics:challenge`

If any category is Partial or Missing, announce in the same message as the scan the exact categories
`/agentics:challenge` will cross-examine, then invoke `/agentics:challenge` with that scope and prior settled decisions
so it asks only new gaps. If all categories are Clear, skip to Step 5.

The challenge runs against this `spec.md`. An intent's challenge is direction evidence, never proof that this solution
was reviewed. A completed pass carried forward on the same solution scope stays valid: cite it as
`prior record dated YYYY-MM-DD`, with the prior record's own fields, as the carried-forward rule in
[chain-artifacts.md](../../decompose/references/chain-artifacts.md) says.

Escalate to [`/agentics:challenge discern`](../../challenge/references/discern.md) rather than repeating questions when
ambiguity survives and genuinely competing options remain. Structurally different solution shapes go to Step 4b, not a
reroute.

If direction proves unsettled, Step 0's direction route and yield apply.

#### Solution questions

For each unanswered or unasked item, state who can settle it, any recommendation, its disposition and the consequence in
field 4 of the [challenge record](../../decompose/references/chain-provenance.md#challenge-record) and **Further
Notes**. A choice that could affect scope, behavior, authorization or acceptance blocks both separate approval and
combined approval with the plan. Treat uncertain effects as blocking. Only clearly optional implementation details may
stay open as nonblocking follow-ups for `decompose`. Keep them visible in the handoff. A proposed default settles
nothing.

Set `challenge spec.md` from what happened.

- **Explicit refusal before any answer.** Honor this process choice, name the cost once and record `declined` with what
  went unexamined. Do not repeat refused questions. Report any blockers. Hold both approval routes while a blocker
  remains.
- **Waiting for a reply.** Record `pending` even if only optional questions remain. Silence never declines a round. On
  the first unanswered round, including simulated or unattended runs, show `Handing <categories> to`
  `` `/agentics:challenge` `` `(for spec.md)` and at least one numbered question per category.
- **Completed or ended after an answer.** Record `pending` if any blocking question remains. Otherwise record `ok` for
  completing the required discussion, even with optional follow-ups. Only sourced answers enter field 3.

A challenge result never grants approval.

Even with open questions, write and stage the draft in the same reply and run
[Step 6](draft-writing.md#6-write-the-spec) through independent review. Label any provisional defaults in **Solution**
or **Success Criteria** and the record `"assumed, pending author confirmation"`. Give intent Open questions no default.

On return, read the latest row, field 4 and **Further Notes** together. Recheck the effects even after `ok` or
`declined`. Resume only open items, respecting refusals. When answers arrive, retain earlier rounds and rows, update
dispositions and append the actual challenge result. When an answer changes the solution, start a new review revision.
Recheck all approval conditions after the last blocker clears.

### 4b. Explore approaches on a genuine fork

Before you sketch seams, apply the genuine-fork test in
[approach-exploration.md](../../deepen/references/approach-exploration.md). It holds when all three are true:

- Two or more structurally distinct shapes are live.
- The user has not chosen (no Decision in `intent.md` and none in the session).
- The choice is expensive to reverse once the spec is written.

When the test fails, say so in one line and continue. When it holds, load that reference, run it with two or three
whole-shape candidates, screen them against its red flags, put the recommendation on the ➡️ line, and let the user pick
(under a better-elsewhere explicit invocation with unsettled direction, still draft and show the full `spec.md` on the
recommended shape labeled `"assumed, pending author confirmation"` alongside the fork). Record the chosen shape in
**Solution** and each rejected shape as one **Scope Decisions** entry that begins "Rejected: …", with the reason. This
step is the only place `spec draft` weighs solution shapes, and it never runs on a fork the user closed.

### 5. Sketch the test seams

Before writing, sketch where this feature will be tested from:

- **Prefer an existing seam** and the **highest seam** that observes user-facing behaviour rather than internals.
- Use as few seams as possible (one is ideal; justify extras).
- **No existing seam?** Name a concrete repo-convention seam (e.g., fixture script for a CLI), never an abstract one.
- **No test suite?** Name the closest executable check that fails before and passes after.

Add one end-to-end verification step (command/action + observable result) for the plan's **Outcome proof**.

### 5b. Align to policy

Run steps 2 to 4 of [align.md](align.md) against the synthesized solution: follow the policy skill Step 2 found,
classify each applicable requirement, prepare cited align writes, and compose **Policy Conflicts**. When zero policy
skills are declared (absent repo-local skill dirs count as zero matches;
[align.md](align.md#1-discover-the-policy-skill)), write `n/a: no policy skills declared`. Only when an existing skill
directory or file fails to read (discovery cannot complete), record an unresolved `Resolution: open` entry naming the
unreadable paths instead of `n/a`, keeping policy selection unresolved until discovery completes. Nothing here resolves
a conflict or reopens an intent decision.

### 6. Write the spec

Moved to [draft-writing.md](draft-writing.md#6-write-the-spec) (includes review, tier, approval, rows/staging, and
`<spec-template>`).

### When the user wants it faster

Time or authority pressure ("just write it now", "skip the scan") meets process gates and safety gates differently, as
[gates.md](../../routing/references/contracts/gates.md) defines them.

Honor stops, optional refusals and [challenge answers](#solution-questions) immediately. A named GitHub issue forwards
to `/agentics:gh` in the same turn without waiting for spec review. For a request to skip a required process step and
proceed, state only that step's cost once and wait. Carry the warning and scope in the handoff or pause. On a second
decline for that step on the same work, even after resume, yield without repeating the warning or held gates. Record
each waiver once and report what remains unverified.

A skipped scan alone gets a waiver, never a challenge decline or a Clear result. Log skipped steps other than the
challenge as `waive "spec-step <step>"` (quoted two-token operand, e.g. `waive "spec-step success-criteria"`, never
`spec-step-success-criteria`). Direction keeps `direction-review`. Write any skipped required section as
`none stated: left out at the user's request` (any review finding about it is presented without blocking approval or
re-asking for it), and dispatch independent review in the same pass even when waived.

Three things hold under any pressure, because each is a safety gate:

- **The spec asserts nothing without a source.** Give unsourced choices a concrete default labeled
  `"assumed, pending author confirmation"`, except intent Open questions. A provisional default leaves the question open
  in field 4. Never fabricate User Stories, Scope Decisions, or a Success Criteria number.
- **The independent review runs before the approval question**, as
  [The review holds](draft-writing.md#independent-review) says.
- **Only the user's answer approves the spec.** Write no `approve spec.md` row without it.

> **Note:** This spec defines the solution; the source intent owns direction, and `/agentics:decompose` owns slicing and
> tasks after approval.
