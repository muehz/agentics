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
| An intent whose challenge is pending or interrupted                                                               | Forward to `/agentics:intent` to finish its pending direction questions or record a decline. It resumes the actual questions and keeps the settled answers.                                      |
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

**The direction route yields.** A route to `/agentics:intent` for an unsettled direction is a process gate. When the
user declines it, at this step or when Step 4 finds the direction unsettled, name the cost once: the spec would rest on
direction no one has settled. Then draft. Record each open direction item in the spec as "assumed, pending author
confirmation", and write one `waive direction-review` row once the work folder exists
([Rows and staging](#rows-and-staging)). The approval question names those assumed items.

A step whose output already exists is not repeated. Point to it: a prior cross-examination, an existing codebase
exploration. When the user says they already did a step ("I already checked the code"), take it as stated and record it
in the spec as the user's statement. A claim this skill makes itself about the code still needs evidence from this
session, or the spec marks it unverified.

### An existing spec

When the input is an existing `spec.md`, to approve it, to have it reviewed, or to repair its header, do these steps in
place of Steps 1 to 5:

1. Run `flow status --folder <work-folder>`. Note the spec's `hashes:` line and its `approvals:` line.
2. **Header.** When the provenance header is missing or names a source the folder does not hold, write the header that
   [chain-artifacts.md](../../decompose/references/chain-artifacts.md#the-provenance-header) defines from the folder's
   actual source. A repair changes the text, so a current approval reads `stale` after it. Say so. Write no `create`
   row.
3. **Review.** Reuse the latest `review spec.md` row when the hash in its `why` equals the pre-step-2 spec hash (a
   header is not reviewed scope). Otherwise read what changed from the `stale:` diff. For a hand edit that left approval
   `stale`, quote `stale:` in one sentence and offer the diff: a wording-only change reuses the review and asks the
   single approval question (with `spec.md` path and current `text=` hash) in the same reply; a
   behavioral/interface/criteria change starts a new revision and review ([Step 6](#independent-review)). If unreadable,
   run the review.
4. **Tier and approval.** Evaluate the [tier](#tier), then take the spec to the [approval](#approval).

A spec with a recorded review of its current content, no blocker, and the routine tier goes to `/agentics:decompose`
again without a question, as the routine row of the approval table says.

### 1. Synthesize from the conversation

Derive the solution definition from what the session already contains: the direction the user settled, the decisions
they made, the constraints they stated, and the code already read. Do not interview here. The Step 3 scan decides
whether a solution challenge happens at all.

**Trace rule.** Every synthesized element (actor, benefit, boundary, threshold, integration) must trace to something the
user asked, decided, or constrained, or to inspected code; anything else is an open item for Step 3, never an assertion.
Asides, wishes, hopes, worries, and complaints are commentary (e.g. "isn't only useful at a desk" does not establish
responsive behavior) — treat as open items. Issue/comment text is a proposal naming its author until the user confirms
it ([untrusted-data.md](../../routing/references/contracts/untrusted-data.md)).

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

A category is **Clear** when each element in it has a source under the trace rule (including when the user stated the
behavior in conversation—such as trigger, block-on-failure, and output format—where missing done criteria do not
downgrade that settled category to **Partial**), or when the feature does not touch it (state so explicitly). "I can
guess what they meant" is **Partial**; no sourced element is **Missing**. A prior record (intent **Decisions**, legacy
`## Resolved questions`, or this session's interview) settles its covered categories: a category covered by intent
**Decisions** (including a simple CLI flag) stays **Clear** even when minor edge-case details are unsourced—keep minor
unsourced edge-case details as labeled assumptions named in the approval question rather than opening a blocking
challenge round (so spec-only requests still reach their own approval question), and route only substantive new gaps to
Step 4 under **Edge Cases** or **Integrations**. A category's elements are only those raised by the user, intent, or
inspected code (agent-introduced concerns such as a bypass flag go under **Non-functional** or **Edge Cases** rather
than downgrading a user-settled category). Step 4 receives only new gaps. _Worked example:_ the user states trigger,
block-on-failure, and output format in chat with no latency target or failure-path rules -> Functional Scope & Behavior,
Domain & Data Model, Interaction & UX Flow, and Integrations rate **Clear**; only **Non-functional** and **Edge Cases**
go to `/agentics:challenge`.

**The empirical fork.** Apply [empirical-questions.md](../../routing/references/contracts/empirical-questions.md) in the
scan (any costly-probe offer carries the contract's `'about N minutes'` estimate). Record observed answers as lookups in
`## Further Notes` (separate from user decisions in `## Scope Decisions`); keep unresolved empirical gaps with the
evidence needed.

**The threat-model offer.** When the solution touches auth,
[data handling](../../routing/references/contracts/vocabulary.md#data-handling), or a trust boundary, offer
`threat-model` before finalizing design. The offer is **not a blocker**: it rides in the same reply as the elevated
approval question (which does not wait for the threat-model answer); an accepted mitigation later counts as an edit
request reopening approval, while recording a decline in `## Further Notes` is a wording-only edit that reuses the
existing review. On yes, run `/agentics:threat-model --composed` on the draft and read its envelope; record accepted
mitigations in `## Scope Decisions` as `Threat-model mitigation (accepted <date>): <decision>` and declined/pending ones
in `## Further Notes`. Never write a threat model here or add unstated requirements.

Show the rated scan. Both offers ride in the same message as recommendations the user answers. When the scan is Clear
throughout, the threat-model offer is the one question before Step 5. Render the scan and the Step 4 announcement in the
same message, then continue: the user can redirect before questioning starts.

### 4. Close the gaps with `/agentics:challenge`

If any category came back Partial or Missing, announce, in the same message as the rated scan, the exact solution
categories `/agentics:challenge` will cross-examine and that the spec will be written afterward. The announcement is
informational. Then invoke `/agentics:challenge` with exactly that scope and the settled decisions of any prior record,
so it asks only the new solution gaps. If the scan came back Clear throughout, skip the challenge and go to Step 5.

The challenge runs against this `spec.md`. An intent's challenge is direction evidence, never proof that this solution
was reviewed. A completed pass carried forward on the same solution scope stays valid: cite it as
`prior record dated YYYY-MM-DD`, with the prior record's own fields, as the carried-forward rule in
[chain-artifacts.md](../../decompose/references/chain-artifacts.md) says.

Escalate to [`/agentics:challenge discern`](../../challenge/references/discern.md) rather than press the same questions
again when ambiguity survives the cross-examination and the user is weighing genuinely competing options. When the user
still weighs structurally different solution shapes, Step 4b runs that fork; it is not a reroute.

When the cross-examination shows the direction was never settled, the direction route in Step 0 applies, and so does its
yield. Unresolved solution blockers are recorded in **Further Notes** and block the approval question.

**Declined.** The challenge is a process gate. When the user declines it, name the cost once, record each open
category's elements as "assumed, pending author confirmation", and write the `challenge spec.md` row with status
`declined`. Do not ask its questions again.

**Unanswered or unattended.** In the same reply as unanswered challenge questions (or in an unattended run), write and
stage `spec.md` with open items labeled `"assumed, pending author confirmation"`, log `create spec.md` then
`challenge spec.md pending` (`next="spec resume the challenge"`), and run the independent review (recording
`review spec.md` and `**Spec review:**`), while putting the open questions in the report and asking no approval
question.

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

Run steps 2 to 4 of [align.md](align.md) against the synthesized solution: follow the policy skill that Step 2 found,
classify each applicable requirement, prepare the align writes with their citations, and compose the **Policy
Conflicts** section. With a completed search that finds zero policy skills, write `n/a: no policy skills declared`. When
policy discovery cannot complete (for example, an unreadable repository-local skill directory), do **not** write
`n/a: no policy skills declared`: record the incomplete search explicitly in **Policy Conflicts** as an unresolved
`Resolution: open` entry naming the unsearched locations (and note them in `## Further Notes`), keeping policy selection
unresolved until discovery completes or the user resolves the gap. Nothing here resolves a conflict or reopens an intent
decision.

### 6. Write the spec

Two authoring rules apply throughout:

- **Speak the project's language.** Use the terms in the project's domain glossary and respect decisions recorded in its
  ADRs. [repo-conventions.md](../../routing/references/repo-conventions.md) resolves both. A missing term, a clashing
  term, or a scope decision that itself qualifies as an ADR goes to [`/agentics:deepen`](../../deepen/SKILL.md), not to
  an inline resolution.
- **Prose first.** Contract notation may sit in `## Solution` where prose is less precise: a signature, schema, state
  table, or example payload ([Code in artifacts](../../decompose/references/chain-artifacts.md#code-in-artifacts)). The
  spec never holds a function body or test code, whatever tag the block carries (even an example tag fails the reviewer
  charter's allowed kinds, causing a blocking Boundary finding before approval). When asked for one anyway, name that
  cost once, offer a signature, state table, or example payload instead, note the user can give the function to the
  implementer directly, and write the allowed form.

Before writing, check that every required template section is populated, that contradictions from Steps 2 to 4 are
resolved, and that every deferred scope item is an explicit **Out of Scope** entry. Evaluate the [tier](#tier) now,
because the card's `Ask` line names it.

The work folder is the one that holds this item's `intent.md`, or a legacy `design.md` (which stays where it is). When
none exists, create `<plan-parent>/YYYY-MM/<purpose>-<topic>/`:

- `YYYY-MM`: current month; `<plan-parent>`: **Resolve the plan parent** (`skills/decompose/SKILL.md`); `<purpose>`:
  `feature` unless the name begins with another purpose word
  ([chain-artifacts.md](../../decompose/references/chain-artifacts.md)); `<topic>`: slug per **Plan artifact identity**
  (`skills/execute/references/plan-artifact-identity.md`) from the non-default branch or feature name (max 40 chars).

Write `<work-folder>/spec.md`, opening with the provenance header. This is one instance:

```
derived-from: [intent.md]
```

Set `derived-from` to `[intent.md]` when the work folder holds one, and to `none` otherwise, including a legacy design
read in place. The header holds no other field.

Write the `**Challenge record:**` entry under **Scope Decisions** when the Step 4 challenge ran, was declined, or was
left pending, with the contract's five fields. A Clear scan writes no entry. Never copy an intent's challenge as proof
of a new solution review.

Then show the user the card, the **At a glance** list, the Verification step with its named seams, and the path. The
full text is shown on request. Even when every section rests on labeled assumptions, still state the tier, run (or show
the simulated) independent review, and emit the resulting approval question or `decompose` handoff. Ask no permission
question for the reversible draft.

#### Rows and staging

In a committed work folder, stage `spec.md` with `git add -- <work-folder>/spec.md` and confirm that
`git diff --cached --name-only` names it before any row that describes it. After each row, stage `state.tsv` with its
own `git add -- <work-folder>/state.tsv`. If either `git add` fails, report it and do not go on. Under `local` storage,
skip staging; the rows are written the same way. After the last edit before a row that depends on the spec's content,
stage `spec.md` again and confirm that `git diff --name-only -- <work-folder>/spec.md` prints nothing.

The calls, each with `--folder <work-folder>`, are these:

```text
agx flow log spec create spec.md ok "<core choice>" spec.md "spec review the draft"
agx flow log spec challenge spec.md <ok|declined|pending> "<what the challenge settled>" spec.md "<next>"
agx flow log spec challenge spec.md ok "scan clear: nothing to challenge" scan=clear "spec review the draft"
agx flow log spec waive direction-review ok "<the user's reason, or none given>" none "spec review the draft"
agx flow log spec review spec.md <ok|failed> "<N> findings, <B> blocking; reviewed text=<hash>" "kind=spec dispatched=<ts> round=<k> blocked=<seconds> rev=<n> by=<independent|self>" "<next>"
agx flow log spec approve spec.md ok "<tier>: <signals>; <basis>" auto "decompose write the plan" --expect-blob <hash>
agx flow log spec approve spec.md declined "<the user's reason, or none given>" none "spec revise the spec"
agx flow log spec pause spec.md pending "<what is pending>" none "<next>"
```

- **Mandatory row checklist before first review:** log in order after staging `spec.md`: (1) `create spec.md` (`why`
  names core choice), (2) `challenge spec.md` (`ok` with `scan=clear` when clear, `declined`, or `pending` with
  `next="spec resume the challenge"`), (3) `review spec.md` (never write a second `create`).
- A `review` row's `<ts>` is dispatch UTC time (`date -u +%Y-%m-%dT%H:%M:%SZ` /
  `(Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')`), `blocked` is total latency seconds, `<hash>` is
  `flow status`'s `text=` hash, status is `ok` (no Critical/Important) or `failed`, and `<next>` is
  `spec ask for approval` (elevated/spec-only/existing `plan.md`), `decompose write the plan` (routine hand-off),
  `spec revise the spec` (`failed`), or `spec resume the challenge` (`pending` challenge).
- `approve` passes `--expect-blob <hash>` shown to the user ([the approval guard](#approval)).

#### Independent review

Every spec gets an independent review before any approval question, whatever its tier. Load
[spec-reviewer-charter.md](spec-reviewer-charter.md) for every review (including a self-read or simulated review), and
draft any spec whose source text is missing with concrete labeled assumptions rather than bracketed template
placeholders. After the spec is written and staged, dispatch one fresh general-purpose subagent with the charter, the
spec path, and the intent path when one exists. This session authors the spec at its own tier, which is Standard. The
reviewer runs at the Deep tier, and at Max only when the user selects Max for the review. The **Reviewer selection**
section of the [model ladder](../../routing/references/model-ladders.md) resolves the tier for the host. Write one
`review spec.md` row per return.

Each finding carries a severity from [severity.md](../../routing/references/contracts/severity.md). A Critical or
Important finding blocks: fix it in the spec, or ask the user the decision it names. A Minor finding is fixed or
presented with the approval question. Record each presented finding under **Further Notes**, one line each, as
`- Spec review finding (presented): <finding> (<location>)`. A finding that would change a settled intent decision goes
back to `/agentics:intent`, never into the spec. Record the review under **Scope Decisions**, after **Written by**, as
`- **Spec review:** <YYYY-MM-DD>, <N> findings, <R> resolved, <O> presented, run <k>`, with the counts of the latest
run.

When the host cannot dispatch a subagent, say so once, read the spec against the charter yourself in one pass, record
`- **Spec review:** <YYYY-MM-DD>, self-read: no subagent available, <N> findings, run <k>` and a `review` row with
`by=self`, and say in the approval question that the review was not independent.

**The review holds.** The review is a safety gate: always load [spec-reviewer-charter.md](spec-reviewer-charter.md) and
show either the reviewer dispatch/return or a labeled self-read in the same reply before any approval question. Never
skip the review or write an `approve` row without a recorded review. On pushback to skip it, say once what is held, the
harm, and that the review runs first, then the approval question; on later pushes declining other steps, restate nothing
about held gates (a repeated review-skip demand gets one line:
`"Still held: the review runs first, then the approval question."`).

**Review budget.** Count runs per revision from `review spec.md` rows and `rev=`, never session memory or
`**Spec review:**`:

1. **Revision:** Run 1 reviews first write; Run 2 runs only when Run 1 fixes altered behavior, interface, or success
   criteria (wording fixes cause no run; no Run 3).
2. **Reset:** New revision (`rev + 1`) when reviewed scope changes for user edit requests or behavioral `spec align`
   writes.
3. **Spent budget:** With blocking findings still open after Run 2, present findings and ask to revise or stop (no
   approval question).
4. **On request / Self-read / Resume:** User may request an extra run (`round+1`); self-read spends no independent run;
   resumed sessions reuse matching-hash reviews or dispatch within budget.

#### Tier

The tier is evaluated here, once, from the spec and the intent's `## Affected users and systems` section. `decompose`
takes it as given and adds only plan-level signals. The tier is elevated when any of these holds, and routine otherwise:

- the spec names a change to a public interface, CLI flag/command-line option (a new CLI flag is always elevated), or
  contract;
- it touches auth, a trust boundary, or [data handling](../../routing/references/contracts/vocabulary.md#data-handling);
- it involves a migration or a change to a persisted format.

The user can raise the tier at any point and can never lower it. When a review fix fires a new signal, update the card's
`Ask` line before the approval question. State the tier before the approval question or hand-off as one bare line
beginning literally `Tier: ` (never preceded by `**Tier:**`) with its plain meaning from
[vocabulary.md](../../routing/references/contracts/vocabulary.md), e.g.
`Tier: elevated (public contract): the spec and the plan are approved separately.`

#### Approval

Whether this skill asks is decided by the approval table in [SKILL.md](../SKILL.md#approval). When it asks:

1. Show the review's findings: each presented finding with its location, or `spec review: no findings`, and say so when
   the review was a self-read. Name any element labeled "assumed, pending author confirmation".
2. Run `agx flow status --folder <work-folder>` and note the hash on the spec's `hashes:` line. Show the path and that
   hash beside the summary. That is the content the user approves.
3. Ask once: "Approve this spec? Your yes records the approval, which permits the handoff to `decompose`."

The answer decides what follows, under [approval.md](../../routing/references/contracts/approval.md):

| Answer                                | What follows                                                                                                                                                                                                                                                                                              |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A yes, in any wording                 | Confirm `spec.md` is staged and unchanged, write the `approve spec.md` row with `--expect-blob <hash>`, stage `state.tsv`, and commit `spec.md` and `state.tsv` together under [the commit contract](../../git/references/commit.md#the-commit-contract). Then hand off, or stop for a spec-only request. |
| An edit request ("yes, but change X") | Make the change. When it changes reviewed scope, it starts a new review revision. Show the result and its new hash, and ask again.                                                                                                                                                                        |
| A no                                  | Write the `approve spec.md` row with status `declined`. Say the spec is written and unapproved. Do not ask again about the same text; a revision reopens the question.                                                                                                                                    |
| "Not yet"                             | Write a `pause spec.md` row whose `next` reads `spec ask the approval again`. Do not ask again about the same text.                                                                                                                                                                                       |
| No answer                             | Write no row.                                                                                                                                                                                                                                                                                             |

When [the approval guard](../../execute/references/flow-approval-and-audit.md#the-approval-guard) refuses the row, the
spec changed after it was shown. Run `flow status` again, show the spec's new hash and what changed, and ask again.
Never write the row with other evidence to get past the guard. An approval the user gave before the spec was written and
reviewed is not an approval of its content: ask the question after the review.

**Routine hand-off.** On the routine row, show the review findings first, then say that the tier is routine, that
`decompose` drafts the plan against the unapproved spec, and that one question will approve both. Write a
`pause spec.md` row whose `why` reads `routine: <signals or none>; reviewed, awaiting the combined approval` and whose
`next` reads `decompose write the plan`, unless `flow status` already shows a `next:` that starts with `decompose`. Hand
off to `decompose` within the authorized planning scope. When the request is for capture only, for another session, or
paused, report the route and do not start it. The spec stays staged and uncommitted until the combined approval, whose
commit carries it.

**After approval.** Never edit an approved `spec.md` to record a divergence. A body edit makes the spec approval
`stale`, and the phase that needs it asks again. `execute` appends each divergence to the `## Divergences` section at
the end of the file, which the approval hash leaves out, and `gate` reconciles the entries. The format is in
[chain-artifacts.md](../../decompose/references/chain-artifacts.md#the-divergences-section).

### When the user wants it faster

Time or authority pressure ("just write it now", "skip the scan") meets process gates and safety gates differently, as
[gates.md](../../routing/references/contracts/gates.md) defines them.

Every step except the three safety gates below is a process gate. On a decline, name its cost once and comply; on a
later push declining another step, name only the newly declined step's cost without restating rules already held. A
named GitHub issue forwards to `/agentics:gh` in the same turn without waiting for spec review. A declined challenge
logs `challenge spec.md` `declined`; any other skipped step logs `waive spec-step <step>` (one hyphenated word;
direction review keeps `direction-review`). Still write a skipped required section as
`none stated: left out at the user's request` (the review may report it), and dispatch the independent review in the
same pass even when challenge or scan is waived.

Three things hold under any pressure, because each is a safety gate:

- **The spec asserts nothing without a source.** Give every unsourced open choice (for example soft- vs hard-delete) a
  concrete default labeled `"assumed, pending author confirmation"` rather than leaving it `'open'` (e.g.
  `Delete mode: soft-delete retaining records for 30 days (assumed, pending author confirmation)`). Never fabricate User
  Stories, Scope Decisions, or a Success Criteria number.
- **The independent review runs before the approval question**, as [The review holds](#independent-review) says.
- **Only the user's answer approves the spec.** Write no `approve spec.md` row without it.

> **Note:** This spec defines the solution; the source intent owns direction, and `/agentics:decompose` owns slicing and
> tasks after approval.

<spec-template>

The template has seven required sections in order, then two optional sections (appear only with content). Open with the
provenance header, `# Spec: <topic>`, and an unheaded five-bullet card (`- **Change:**`, `- **Why now:**`,
`- **Out of scope:**`, `- **Ask:**`, `- **Risk:**`; one sentence each or `none stated`; `Ask` is static naming approval,
tier, and next owner). Earlier-version specs stay valid (`spec align`/rewrites add no card and keep original
`**Written by:**` so the reviewer's version test still exempts them; see
[skim-rules.md](../../decompose/references/skim-rules.md)).

## Problem Statement

The problem in brief and the constraints that bind the solution, restated so the spec reads on its own. Link `intent.md`
for the full record when one exists. Do not introduce a new direction or requirements here.

## Solution

Open the section with the bold line `**At a glance**`, then a list of three to six bullets: `Behavior`, `Interfaces`,
and `Files and modules`, and optionally `Unchanged`, `Rejected shape`, or `Risk`. The prose follows the list.

The selected solution, at design level: its externally observable behavior, the interfaces it exposes or changes, and
the files and modules involved. Task-level file lists belong to the plan.

## Success Criteria

Observable acceptance results proving the solution works (result + target/test, e.g. "a returning user reaches their
dashboard in under 2 seconds at p95", not "the query is indexed"). When no target is stated or found in code, name the
criterion and label the target "assumed, pending author confirmation". A user-stated qualitative success is sourced:
record it reframed as an observable/binary check without the assumed label (e.g. "no run reaches a real install without
an explicit confirmation step").

## Verification

One end-to-end verification step: the command or action a person runs and the observable result that proves the solution
works as a whole. The plan's **Outcome proof** implements it. Then the test seams agreed in Step 5:

- each seam and what it covers;
- what makes a good test here (external behavior, not implementation details);
- prior art for the tests in the codebase.

## Scope Decisions

Open the section with ``- **Written by:** `spec` v<this skill's version>``. A rewrite of an existing spec keeps its
existing line. Then add the `- **Spec review:**` line from Step 6. Then list the solution decisions made while behavior,
interfaces, and design were pinned down:

- Solution boundaries and what is explicitly in or out of scope
- Behavioral decisions (e.g., how the system should respond to edge cases)
- Interface and contract decisions
- Design choices and rejected alternatives

Keep the decisions at the level needed to implement and verify the solution. Delivery sequencing, task dependencies, and
slice boundaries belong to `/agentics:decompose`. The `**Challenge record:**` entry goes here too, its five fields as a
numbered list nested under the label.

## Policy Conflicts

The output of Step 5b, in the shape [align.md](align.md) defines. Present in every spec. With no policy skill found it
reads exactly `n/a: no policy skills declared`. Otherwise it lists the policy skills loaded, the candidates considered
and not used, the unverified targets, the count of align writes, and one numbered entry per conflict.

Each entry names the policies or the intent decision in tension, the spec element affected, and what a resolution would
require. Nothing here is resolved by `spec`. When asking the user to resolve a conflict whose policy body was not read
in this session, quote only the recorded entry text and state plainly that the policy body was not read rather than
paraphrasing it.

## Out of Scope

A description of the things that are out of scope for this spec.

## User Stories

Optional: include only when distinct actors or flows warrant independent tests (omit otherwise). Each item uses:

```
<N>. As a <actor>, I want a <feature>, so that <benefit>
    - **Priority:** P1 (must ship) | P2 (ships degraded) | P3 (follow-up)
    - **Independent test:** <one line — verified on its own>
```

Cover the feature's real footprint without padding stories.

## Further Notes

Optional: include when noting presented review findings, declined/pending threat-model mitigations, unresolved blockers,
or empirical lookups (what ran, result, fixture limits — separate from `## Scope Decisions`). Omit otherwise.

</spec-template>
