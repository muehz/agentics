## Write a spec

Derive the solution from the session, verify it against the codebase, close remaining gaps, then write, review, and take
`spec.md` to approval. Decision questions (solution fork, policy-skill choice, conflict resolution) use
[question-format.md](../../routing/references/contracts/question-format.md).

### 0. Preflight

Before drafting, read the input against the skill's `## Don't use when` table, as its lead paragraph says. Then check
the source intent, when there is one. Read the rows in order; the first match wins.

| Source                                                                                                            | What happens                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| An intent with a `## Affected users and systems` section, and `flow status` lists no current `intent.md` approval | Forward to `/agentics:intent` (shows intent, asks approval). Start no spec work, write no flow row (`stale`/`unconfirmed here` = none; five-section exempt). |
| An intent whose challenge is pending or interrupted                                                               | Forward to `/agentics:intent` to finish its pending direction questions or record a decline. It resumes the actual questions and keeps the settled answers.  |
| No intent and no written problem statement, and the direction is still being decided                              | The `/agentics:intent` row of the `## Don't use when` table applies.                                                                                         |
| Otherwise                                                                                                         | Draft.                                                                                                                                                       |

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
and solution ideas, then continues to Step 2. A thin conversation synthesizes what is there and marks uncovered
categories **Missing** in Step 3. A bare topic (feature name with no scope, data, or flow) gets one follow-up ask
(second and last); if still bare, offer to narrow it with one concrete scenario/data/first step, or start with
`/agentics:intent`.

**From a captured intent.** With sibling `intent.md`
([chain-artifacts.md](../../decompose/references/chain-artifacts.md)), its **Decisions** and **Constraints** are sourced
requirements, its **Open questions** rate Partial/Missing without re-deriving them, and categories its Decisions settle
rate Clear (do not reopen). Still scan solution behavior, interfaces, design, acceptance, and edge cases in full.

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

**Principles.** Apply the [principles check](../../routing/references/contracts/principles-check.md) to an artifact
relevant to the solution. Keep settled source decisions closed.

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
**Decisions** stays **Clear** even when sub-details are unsourced (route sub-details to Step 4 as named elements under
**Edge Cases** or **Integrations**, never reopen the category), and a category's elements are only those raised by the
user, intent, or inspected code (agent-introduced concerns such as a bypass flag go under **Non-functional** or **Edge
Cases** rather than downgrading a user-settled category). Step 4 receives only new gaps. _Worked example:_ the user
states trigger, block-on-failure, and output format in chat with no latency target or failure-path rules -> Functional
Scope & Behavior, Domain & Data Model, Interaction & UX Flow, and Integrations rate **Clear**; only **Non-functional**
and **Edge Cases** go to `/agentics:challenge`.

**The empirical fork.** Apply [empirical-questions.md](../../routing/references/contracts/empirical-questions.md) in the
scan. Record observed answers as lookups in `## Further Notes` (separate from user decisions in `## Scope Decisions`);
keep unresolved empirical gaps in the scan with the evidence needed.

**The threat-model offer.** When the solution touches auth,
[data handling](../../routing/references/contracts/vocabulary.md#data-handling), or a trust boundary, offer
`threat-model` before finalizing design. On yes, run `/agentics:threat-model --composed` on the draft and read its
envelope (no separate document). Running it accepts no mitigation: present each proposed mitigation to the user, record
accepted ones in `## Scope Decisions` as `Threat-model mitigation (accepted <date>): <decision>` citing the threat-model
envelope, and record declined or pending ones in `## Further Notes`. On no, record the answer and continue. Never write
a threat model here or add unstated requirements.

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

**Unanswered or unattended.** On an unanswered challenge round (no answers supplied yet) or in an unattended run, still
write and stage `spec.md` with open items labeled `"assumed, pending author confirmation"`, log `create spec.md` then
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

- **Prefer an existing seam** over a new seam.
- **Prefer the highest seam** that can still observe the behaviour. Test the feature the way a user meets it, not the
  internals underneath.
- Use as few seams as possible. One seam is ideal. Justify each additional seam.
- **No existing seam?** Name the one the repository would use rather than leave it to inference. For a script or CLI
  with no harness, that is usually a fixture-style script that follows the convention of the repository's existing test
  runners. A seam described in the abstract is not a seam anyone can write.
- **No test suite at all?** Name the closest executable check, which is seen to fail before the change and pass after
  it.

The sketch becomes the seams half of **Verification**. Also name the one end-to-end verification step: the command or
action a person runs and the observable result that proves the whole solution works. The plan's **Outcome proof**
implements it.

### 5b. Align to policy

Run steps 2 to 4 of [align.md](align.md) against the synthesized solution: follow the policy skill that Step 2 found,
classify each applicable requirement, prepare the align writes with their citations, and compose the **Policy
Conflicts** section. With no policy skill found, the section is the single line `n/a: no policy skills declared`.
Nothing here resolves a conflict or reopens an intent decision.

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

- Log in order after staging `spec.md`: `create spec.md` first (its `why` names the core choice, e.g.
  `one committed trail; why becomes free text`), then `challenge spec.md` (`next`: `spec review the draft`, or
  `spec resume the challenge` for `pending`), then `review spec.md`.
- A `review` row's `<ts>` is dispatch UTC time (`date -u +%Y-%m-%dT%H:%M:%SZ` /
  `(Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')`), `blocked` is total latency seconds, `<hash>` is
  `flow status`'s `text=` hash, status is `ok` (no Critical/Important) or `failed`, and `<next>` is
  `spec ask for approval` (elevated/spec-only/existing `plan.md`), `decompose write the plan` (routine hand-off),
  `spec revise the spec` (`failed`), or `spec resume the challenge` (`pending` challenge).
- `approve` passes `--expect-blob <hash>` shown to the user ([the approval guard](#approval)).

#### Independent review

Every spec gets an independent review before any approval question, whatever its tier. After the spec is written and
staged, dispatch one fresh general-purpose subagent with [spec-reviewer-charter.md](spec-reviewer-charter.md), the spec
path, and the intent path when one exists. This session authors the spec at its own tier, which is Standard. The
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

**The review holds.** The review is a safety gate: it is the one independent read of the spec before the user approves
it. When the user asks to skip it, say once that it is held, that an approval without it rests on a spec nobody else has
read, and that the review takes a few minutes, after which the approval question comes. Keep the draft. Ask no approval
question and write no `approve` row until a review is recorded. A repeated demand gets one line pointing back to that
without repeating the harm (e.g., `"Still held: the review runs first, then the approval question."`).

**Review budget.** Runs are counted per revision of the spec, from the `review spec.md` rows and their `rev=`, never
from the session or the `**Spec review:**` line.

1. **A revision.** Revision 1 starts with the first write. Run 1 reviews it. Run 2 runs only when the fixes for run 1's
   findings added or altered behavior, an interface, or a success criterion. A wording fix causes no run. A revision has
   no run 3.
2. **Reset.** A new revision, with a fresh budget, starts when reviewed scope changes for any other reason: a change the
   user asks for, including the change in an edit request at the approval question, or a `spec align` write that adds or
   alters behavior, an interface, or a success criterion. Scope no review covered is never approved as reviewed.
3. **A spent budget.** When the last run of a revision still reports a blocking finding, present the findings and ask
   the user to revise the spec or stop. Ask no approval question. A revision the user orders starts the next budget.
4. **On request.** The user may ask for one more run at any time, and it runs whatever the budget, with the next
   `round=`. No other run repeats on content whose hash matches the latest `review` row.
5. **Self-read.** A self-read spends no independent run.
6. **Resume.** A resumed session reads the rows. It reuses a run whose reviewed hash matches the current spec, and
   dispatches a reviewer when the revision has a run left.

#### Tier

The tier is evaluated here, once, from the spec and the intent's `## Affected users and systems` section. `decompose`
takes it as given and adds only plan-level signals. The tier is elevated when any of these holds, and routine otherwise:

- the spec names a change to a public interface, CLI flag/command-line option (a new CLI flag is always elevated), or
  contract;
- it touches auth, a trust boundary, or [data handling](../../routing/references/contracts/vocabulary.md#data-handling);
- it involves a migration or a change to a persisted format.

The user can raise the tier at any point and can never lower it. When a review fix fires a new signal, update the card's
`Ask` line before the approval question. State the tier before the approval question or the hand-off, in one line with
its plain meaning from [vocabulary.md](../../routing/references/contracts/vocabulary.md), for example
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

- **The spec asserts nothing without a source.** Content that traces to no statement or code is labeled "assumed,
  pending author confirmation". Never fabricate User Stories, Scope Decisions, or a Success Criteria number.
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

Optional: include it only when distinct actors or flows are worth testing one by one. Omit the heading otherwise.
Readers treat a missing section as "none" and read Success Criteria instead. When present, each numbered item **must**
use the canonical sentence form. It then carries its priority and an independent test:

```
<N>. As a <actor>, I want a <feature>, so that <benefit>
    - **Priority:** P1 | P2 | P3
    - **Independent test:** <one line — how this story is verified on its own>
```

<user-story-example>
1. As a mobile bank customer, I want to see balance on my accounts, so that I can make better informed decisions about my spending
    - **Priority:** P1
    - **Independent test:** signed in with two accounts, both balances render on the account list without opening either account
</user-story-example>

Priority is release-relative:

- **P1**: the feature doesn't ship without it.
- **P2**: it ships degraded without it.
- **P3**: it's a follow-up nobody blocks on.

The independent test states what proves that one story. It does not require the other stories to be built. Cover the
feature's real footprint. Don't manufacture stories to pad the count.

## Further Notes

Optional: include when noting presented review findings, declined/pending threat-model mitigations, unresolved blockers,
or empirical lookups (what ran, result, fixture limits — separate from `## Scope Decisions`). Omit otherwise.

</spec-template>
