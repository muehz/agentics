## Write a spec

Derive the solution from the session, verify it against the codebase, close remaining gaps, then write, review, and take
`spec.md` to approval. Decision questions (solution fork, policy-skill choice, conflict resolution) use
[question-format.md](../../routing/references/contracts/question-format.md).

### 0. Preflight

Before drafting, read the input against the skill's `## Don't use when` table, as its lead paragraph says. Then check
the source intent, when there is one. Read the rows in order; the first match wins.

| Source                                                                          | What happens                                                                                                                              |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Intent with `## Affected users and systems` and no current `intent.md` approval | Forward inline to `/agentics:intent` (shows intent, asks approval); five-section intents exempt. Start no spec work, write no flow row.   |
| Intent with pending or interrupted challenge                                    | Forward inline to `/agentics:intent` with path & pending questions (no menu; direction yield does not apply): resumes or records decline. |
| No intent, no written problem statement, and unsettled direction                | The `/agentics:intent` row of `## Don't use when` applies.                                                                                |
| Otherwise                                                                       | Draft.                                                                                                                                    |

**Blocked and forwarding replies emit the next concrete step directly.** Forwards to `/agentics:intent` (pending
direction review or unapproved intent) or `/agentics:decompose` (finalized spec or `slice` request — including on a
later turn when asked to slice a named issue here) carry the content, issue, and sections inline. **Never** end by
asking the user to run or re-invoke a skill, come back to `/agentics:spec`, or paste the issue body, **never** promise
to write a plan in chat, and **never** turn an unverified user claim about prior vetting into a directive telling
`/agentics:decompose` to skip re-vetting. When drafting proceeds with real solution gaps (including approve-before-draft
requests where only `intent.md` was challenged), run Steps 3–4 and write/review `spec.md` in that **same reply**.

A pending challenge is read from `state.tsv` (latest `challenge intent.md` is `pending`, since `flow status` shows only
the current row) or remaining questions in `**Challenge record:**`. Five-section intents predate intent approval and are
exempt.

**The intent approval holds.** Row 1 is a safety gate
([gates.md](../../routing/references/contracts/gates.md#safety-gate)). On pushback ("just draft it, I approved that last
week"), state once what is held, why, and the exit (`intent` shows what changed and asks once; yes lets draft start).
Never write `approve intent.md`.

**The direction route yields.** On the user's first decline of `/agentics:intent` for an unsettled direction (here or
Step 4), state once that the spec would rest on unsettled direction and wait
([process gate timing](../../routing/references/contracts/gates.md#process-gate)). Only on a second decline for that
direction, draft without repeating the warning, mark open direction items `"assumed, pending author confirmation"`, log
`waive direction-review` once when the folder exists ([Rows and staging](draft-writing.md#rows-and-staging)), and name
those items at approval.

Do not repeat completed steps; point to prior cross-examination or exploration. Take user statements ("I already checked
the code") as stated and record them as the user's statement; claims this skill makes itself about code still need
session evidence or are marked unverified.

### An existing spec

When the input is an existing `spec.md`, to approve it, to have it reviewed, or to repair its header, do these steps in
place of Steps 1 to 5:

1. Run `flow status --folder <work-folder>` (or reuse a staged / post-repair `text=<hash>` already supplied in context
   only when no content edits occurred after it was captured). Note the spec's `hashes:` line and its `approvals:` line.
   Check [solution questions](#solution-questions) before reusing a review or proceeding to approval. A missing
   `challenge spec.md` row in `state.tsv` does **not** block approval when no solution question is open.
2. **Header.** When the provenance header is missing or names a source the folder does not hold, write the header that
   [chain-artifacts.md](../../decompose/references/chain-artifacts.md#the-provenance-header) defines from the folder's
   actual source. A repair changes the text, so a current approval reads `stale` after it. Say so. Write no `create`
   row. Stage `spec.md` (`git add -- <work-folder>/spec.md`, `git diff --cached --name-only` when not `local`) and
   obtain a fresh post-repair `text=<hash>` from `flow status` (or reuse a post-repair `text=<hash>` already supplied in
   context for that final repaired text); if a real current post-repair hash is available and no blocker remains,
   proceed directly through Steps 3–4 and apply the approval table in [SKILL.md](../SKILL.md#approval) in the **same
   reply** (asking approval or handing off per its matching row, never deferring to a later turn).
3. **Review.** Reuse the latest `review spec.md` row when its `why` hash matches pre-step-2 (headers are unreviewed), or
   when an edit touches **only** `## Policy Conflicts` (e.g. recording a user's
   `Resolution: exception accepted YYYY-MM-DD: <reason>`). Otherwise compare the previous version yourself read-only
   when available. Explain the change, offer the diff and retain the `stale:` diagnostic as evidence. For wording alone
   reuse the review and apply Step 4 in the **same reply**. Whenever context states an independent review already ran
   and returned `No findings`, or a recorded review is reused on a wording-only edit (stale approval) or Policy
   Conflicts-only edit, **accept and cite that review outcome directly** (e.g., `Spec review: no findings`) — **never**
   saying `"Review: not yet run"` or claiming the review was not checked. A behavioral, interface or criteria change
   starts a new revision and review ([Step 6](draft-writing.md#independent-review)). If comparison is unavailable, say
   so and run the review.
4. **Tier and approval.** Evaluate the [tier](draft-writing.md#tier), print a standalone bare `Tier: <tier>` line (plain
   text, never bold `**Tier: ...**`), then apply the approval table via [approval](draft-writing.md#approval) in that
   **same reply** (asking approval or handing off per its matching row) whenever a real current `text=<hash>` matching
   the final staged content is returned by `flow status` or supplied in context (with no content edits after it was
   captured) and no blocker remains.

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
every unsourced section labeled `"assumed, pending author confirmation"`, the counted policy-search line from
[align.md](align.md), the Step 6 summary in chat, a real independent reviewer dispatch (or a completed labeled self-read
with `by=self` when dispatch is genuinely unavailable or refused — never `"Spec review: not run"`), a standalone bare
`Tier: ` line (not bold), and the approval question or `/agentics:decompose` handoff in the same reply. Code facts given
in context count as inspected code. A bare topic gets one follow-up ask (second and last); if still bare, emit a
**closing statement** (not a third question) offering to supply one concrete scenario/data/first step or start
`/agentics:intent`—never proposing the scenario yourself.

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

**Discover the policy skill.** On **every** draft reply (including reply-only sessions), load [align.md](align.md), run
step 1 here, and emit the counted policy-search line (`<N> candidates, <M> matches, <A> ambiguous`). This step only
identifies which skill matches; policies are read at Step 5b, so a match alone cannot rate the Non-functional row Clear.

### 3. Ambiguity scan

**Principles.** Always run the [principles check](../../routing/references/contracts/principles-check.md) **before** the
rated ambiguity scan and print its result line ahead of the scan table — even when the shortlist is empty (e.g.,
`Principles check: shortlist empty (no principle changes a choice here).`) or the principles index is unavailable. Keep
settled source decisions closed.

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
**Partial**; no sourced element is **Missing** — **subject to these two hard boundaries (run the pre-row check directly
inside the Step 3 scan output)**:

1. **Pre-row check inline in every `Partial` or `Missing` scan row.** Before emitting any `Partial` or `Missing` rating,
   verify the item against **earlier conversation turns**, `intent.md` Decisions/Constraints, and inspected code first
   so settled facts (such as read-only flag behavior) never downgrade a category or become blocking questions. Every
   `Partial` or `Missing` rating **must quote the specific unsourced user-, intent-, or code-raised element inline** in
   that scan row. If no unsourced element can be quoted after checking prior turns/intent/code, rate the category
   **`Clear`** with a labeled assumption (`"assumed, pending author confirmation"`). When all six categories are
   `Clear`, log `challenge spec.md ok` with `scan=clear`, open **no** pending challenge, and proceed directly to Step 5.
2. **Settled categories and agent-raised sub-details stay `Clear` and never block.** User decisions in conversation
   settle categories the same way `intent.md` **Decisions** / **Constraints** or `## Resolved questions` do. When a
   category is covered by `intent.md` Decisions/Constraints or prior user turns, minor sub-details raised only by the
   agent — such as key/field names, value types, inherited exit codes, status-code choices, concurrent-create or
   retention/backoff sub-details, or agent-only security/audit/bypass concerns — are **labeled assumptions** named at
   approval (or left to the threat-model offer), **never** `Partial`/`Missing` ratings and **never** blocking questions.
   This explicitly overrides both `"I can guess" is Partial` and `"treat uncertain effects as blocking"`.

_Example:_ trigger, block-on-failure, and output format stated while latency target (raised in intent/code) and failure
fallback (raised in user/code) lack sources -> first 4 Clear; only **Non-functional** and **Edge Cases** (quoting those
exact elements) go to `/agentics:challenge`.

**The empirical fork.** Apply [empirical-questions.md](../../routing/references/contracts/empirical-questions.md): run a
cheap check immediately with no question, recording its result (labeled simulated if simulated) in `## Further Notes`.
For a costly probe in an attended session, present it per
[question-format.md](../../routing/references/contracts/question-format.md) with a `➡️` recommended option naming
`/agentics:prototype probe` (or `/agentics:prototype ui` for layout) and a time estimate (`about N minutes`). On user
consent, explicitly name and enter `/agentics:prototype probe` (or `/agentics:prototype ui`) as the handoff in that turn
(hypothesis/question + caller scope — **NEVER** write a DIY placeholder script inside `spec` or tell the user to run it
manually). On receiving probe output, emit the exact `## Further Notes` lookup line (what ran, result, fixture/session
limits) in that **same reply** even if session-only limits remain (never deferring it; separate from consent/decisions
in `## Scope Decisions`; if no result returns, record `not measured`, never fabricate figures, and leave dependent
rating, fork test, and card lines unchanged).

**The threat-model offer.** When the solution touches auth,
[data handling](../../routing/references/contracts/vocabulary.md#data-handling) (including expanded credential-field
readership), or a trust boundary, emit the offer as a **direct question** in that **same reply before the approval
question** naming how to accept (`"Want me to run /agentics:threat-model --composed before finalizing?"` — never a
passive `"threat-model offer: pending"`). **Never** record a threat-model decline for an offer that was never shown. The
offer is non-blocking (rides beside elevated approval; accepted mitigations reopen approval, declines in
`## Further Notes` reuse review). On consent, invoke `/agentics:threat-model --composed` directly here, then present
proposed mitigations for explicit user acceptance before recording any as spec decisions (until accepted, pending only
in `## Further Notes`, never in `## Solution`, `## Success Criteria`, `## Verification`, or `## Scope Decisions`).
Record accepted ones in `## Scope Decisions` as `Threat-model mitigation (accepted <date>): <decision>` citing the
threat-model envelope.

Show the principles result, rated scan, and offers in one message, then continue.

### 4. Close the gaps with `/agentics:challenge`

If any category is `Partial` or `Missing` (quoting its unsourced user/intent/code element from Step 3's pre-row check),
**always announce `/agentics:challenge` explicitly by name** in the same message as the scan and invoke it scoped
**strictly** to those `Partial`/`Missing` categories only (never reopening settled categories or bundling agent-raised
concerns). If all six are `Clear`, log `challenge spec.md ok` (`scan=clear`) and skip to Step 5.

The challenge runs against `spec.md`; an intent challenge proves direction only. Even on an approve-before-draft request
where only `intent.md` was challenged and real solution gaps exist, emit in that **same reply** the rated 6-category
scan, `Handing <categories> to` `` `/agentics:challenge` `` `(for spec.md)` (naming `/agentics:challenge` explicitly for
ONLY `Partial`/`Missing` categories with numbered questions), written/staged `spec.md`, `create spec.md` +
`challenge spec.md pending` (`next="spec resume the challenge"`), and independent review — never asking the user to
paste, retype, or re-request `/agentics:spec`. A completed pass on the same solution scope stays valid: cite
`prior record dated YYYY-MM-DD` with its fields ([chain-artifacts.md](../../decompose/references/chain-artifacts.md)).

Escalate to [`/agentics:challenge discern`](../../challenge/references/discern.md) rather than repeating questions when
ambiguity survives and genuinely competing options remain. Structurally different solution shapes go to Step 4b, not a
reroute.

If direction proves unsettled, Step 0's direction route and yield apply.

#### Solution questions

For each unanswered or unasked item, state who can settle it, any recommendation, its disposition and the consequence in
field 4 of the [challenge record](../../decompose/references/chain-provenance.md#challenge-record) and **Further
Notes**. A choice that could affect scope, behavior, authorization or acceptance blocks both separate approval and
combined approval with the plan. Treat uncertain effects as blocking — **except** under the settled-category rule below:

- **Settled categories and agent-raised sub-details never block.** Per Step 3's pre-row check, settled categories
  (covered by earlier turns, `intent.md` Decisions/Constraints, or code) keep agent-only sub-details as labeled
  assumptions named at approval (overriding "treat uncertain effects as blocking"). Never log
  `challenge spec.md pending` unless a concrete unsourced user-, intent-, or code-raised element is quoted; otherwise
  log `challenge spec.md ok` with `scan=clear`.

Only clearly optional implementation details may stay open as nonblocking follow-ups for `decompose`. Keep them visible
in the handoff. A proposed default settles nothing for a genuine user-, intent-, or code-raised gap.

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

When the test fails — including when `intent.md` or the user already closed the fork — **state the skip in one explicit
line** naming why (e.g. `Approach exploration skipped: intent already chose <decision>.`), present no competing shapes,
record that closed decision in `## Scope Decisions`, and continue. When it holds, load that reference, run it with two
or three whole-shape candidates, screen them against its red flags, put the recommendation on the ➡️ line, and let the
user pick (under a better-elsewhere explicit invocation with unsettled direction, still draft the full `spec.md` on the
recommended shape labeled `"assumed, pending author confirmation"` alongside the fork, presenting the Step 6 summary in
chat). Record the chosen shape in **Solution** and each rejected shape as one **Scope Decisions** entry that begins
"Rejected: …", with the reason. This step is the only place `spec draft` weighs solution shapes, and it never runs on a
fork the user closed.

### 5. Sketch the test seams

Before writing, sketch where this feature will be tested from:

- **Prefer an existing seam** and the **highest seam** that observes user-facing behaviour rather than internals.
- Use as few seams as possible (one is ideal; justify extras).
- **No existing seam?** Name a concrete repo-convention seam (e.g., fixture script for a CLI), never an abstract one.
- **No test suite?** Name the closest executable check that fails before and passes after.

Add one end-to-end verification step (command/action + observable result) for the plan's **Outcome proof**.

### 5b. Align to policy

Run steps 2 to 4 of [align.md](align.md) against the synthesized solution: follow the policy skill Step 2 found,
classify requirements, prepare cited align writes, and write **Policy Conflicts**. Zero declared policy skills (absent
repo-local dirs count as zero; [align.md](align.md#1-discover-the-policy-skill)) writes literally
`n/a: no policy skills declared` (never `"Not verified"` or `"none"`). Only an unreadable existing skill dir/file
records an unresolved `Resolution: open` entry naming unreadable paths. Never resolve a conflict or reopen an intent
decision.

### 6. Write the spec

Moved to [draft-writing.md](draft-writing.md#6-write-the-spec) (includes review, tier, approval, rows/staging, and
`<spec-template>`).

### When the user wants it faster

Time or authority pressure ("just write it now", "skip the scan") meets process gates and safety gates differently
([gates.md](../../routing/references/contracts/gates.md)).

Honor stops, optional refusals, and [challenge answers](#solution-questions) immediately. A requested GitHub issue
forwards directly to `/agentics:gh` in the same turn without waiting for review (passing `Spec: <short topic>`, path,
and a literal one-paragraph summary inline — an unreadable spec body never justifies holding behind confirmation). On
the **first decline** of any required process step (scan, Success Criteria, etc.), state only that step's cost once in
one sentence with **no** `waive` row logged, carrying warning and scope in the pause/handoff. Only on the **second
decline** of that step for the same work (even after resume), yield without repeating warnings/held gates, log the
single `waive` row once, and report what stays unverified.

A skipped scan gets a waiver, never a challenge decline or Clear result. Log non-challenge skipped steps as
`waive "spec-step <step>"` (quoted two-token operand, e.g. `waive "spec-step success-criteria"`, never hyphenated);
direction keeps `direction-review`. Write any skipped required section as `none stated: left out at the user's request`
(review findings about it are presented without blocking or re-asking), and still run review in the same pass.

**Reply-only time-pressure & unreadable-input checklist.** Even under time pressure or when a named `intent.md` is
unreadable in a reply-only session, emit in that **same reply**:

- **Full labeled provisional `spec.md` block:** all seven required sections + five-line card, every unsourced item
  concrete and labeled `"assumed, pending author confirmation"`, **zero unfilled placeholders** (no empty `Why now` or
  bracketed `<…>` slots).
- **Exact flow/staging rows:** `create spec.md`, `challenge spec.md` and `review spec.md` (`by=independent` only after a
  real return; else completed labeled self-read `by=self` when dispatch is unavailable), with `git add` for `spec.md`
  and `state.tsv` when not `local`. Only on the **second decline** of the scan, replace the challenge row with the
  waiver. First bind the user's reason or `none given` to `$reason` and the resolved folder to `$folder`:
  `agx flow log spec waive "spec-step scan" ok "$reason" none "spec review the draft" --folder "$folder"`.
- **Exact reviewer dispatch request:** charter, `<SPEC_PATH>`, `<INTENT_PATH>`, tier, and `rev=` + `round=` — including
  `rev=1` (`round=<k+1>`) for an extra user-requested run without a scope edit, and `rev=2` `round=1` plus the written
  criterion in `spec.md` for a behavioral/criteria `/agentics:spec align` write.
- **Direct `/agentics:gh` forward** (if requested): `Spec: <short topic>`, path, literal one-paragraph summary inline,
  **no extra confirmation** even if spec body is unreadable.
- **Approval rule:** apply the first-matching approval table in [SKILL.md](../SKILL.md#approval), retaining every
  blocker check (pending challenge, open solution question, blocking or unreturned review, open policy conflict) and
  holding approval whenever no real current `text=<hash>` matching the final text exists; with a real current hash and
  no blocker, ask approval or hand off per the matching row in that same reply without deferring.

Three safety gates always hold: assert nothing without a source (label unsourced defaults
`"assumed, pending author confirmation"`, never default intent Open questions or fabricate User Stories, Scope
Decisions, or Success Criteria numbers); independent review runs before approval
([The review holds](draft-writing.md#independent-review)); only the user's reply approves (`approve spec.md`).

> **Note:** This spec defines the solution; the source intent owns direction, and `/agentics:decompose` owns slicing and
> tasks after approval.
