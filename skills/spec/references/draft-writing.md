# Spec Drafting — Step 6 and Template

Step 6 write, review, tier, approval, staging, and spec template for [draft.md](draft.md).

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
resolved, that every deferred scope item is an explicit **Out of Scope** entry, and that every example payload, numeric
illustration, threshold, and `## Success Criteria` target matches the stated default and formula in `## Solution` (no
contradicting defaults, mismatched example numbers, or stale units/bounds). Evaluate the [tier](#tier) now, because the
card's `Ask` line names it.

The work folder is the one that holds this item's `intent.md`, or a legacy `design.md` (which stays where it is). When
none exists, create `<plan-parent>/YYYY-MM/<purpose>-<topic>/`:

- `YYYY-MM`: current month; `<plan-parent>`: **Resolve the plan parent** (`skills/decompose/SKILL.md`); `<purpose>`:
  `feature` unless the name begins with another purpose word
  ([chain-artifacts.md](../../decompose/references/chain-artifacts.md)); `<topic>`: slug per **Plan artifact identity**
  (`skills/execute/references/plan-artifact-identity.md`) from the non-default branch or feature name (max 40 chars).

Ensure the feature branch exists and `agx flow enter spec [folder]` succeeded before writing
([flow.md](../../execute/references/flow.md#enter-the-requested-phase)). Write `<work-folder>/spec.md` (or
`<git-common-dir>/agentics/work/<work-folder>/spec.md` under `local` storage), opening with the provenance header:

```
derived-from: [intent.md]
```

Set `derived-from` to `[intent.md]` when the work folder holds one, and to `none` otherwise, including a legacy design
read in place. The header holds no other field.

Write the five-field [challenge record](../../decompose/references/chain-provenance.md#challenge-record) under **Scope
Decisions** for this solution's challenge, including a refusal or pending round. A Clear scan writes no entry. Apply
[solution questions](draft.md#solution-questions) to the record, **Further Notes** and the approval decision.

After writing `spec.md` to disk, present **only** the concise summary in the chat reply — the five card lines verbatim
(`Change`, `Why now`, `Out of scope`, `Ask`, `Risk` — shape from `skim-rules.md`, content sourced/assumed),
`**At a glance**`, and `Verification` with the end-to-end step and named seams — **never** pasting the full `spec.md`
body into chat instead of that summary. In a reply-only session where no file can be written, still lead with that
concise summary and include the complete `spec.md` artifact (per [draft.md](draft.md#when-the-user-wants-it-faster)) so
the user receives the full specification to review. **Pre-send checklist (every draft reply, including reply-only):**
principles check line **before** the scan (even when the shortlist is empty), counted policy-search disclosure line from
[align.md](align.md) (`candidates, matches, ambiguous`), genuine-fork skip line when Step 4b did not fire (with any
closed intent choice recorded in `## Scope Decisions`) or Step 4b fork, direct `threat-model` offer question before
approval whenever any auth, data-handling (including expanded credential-field readership), or trust-boundary signal
fires (never recording a decline for an unshown offer; costly prototype probe as a `➡️` recommended option naming
`/agentics:prototype probe` with time estimate, if triggered), numbered challenge questions announcing
`/agentics:challenge` explicitly by name for unresolved `Partial`/`Missing` categories (if any), card,
`**At a glance**`, and `Verification` summary, charter-based review outcome (real independent dispatch/return, accepted
supplied/reused review — never `"Review: not yet run"`, or completed labeled self-read when dispatch is unavailable —
never `"Spec review: not run"`), exact `git add` / `git diff --cached` commands for `spec.md` whenever storage is not
`local`, standalone plain-text line starting literally with `Tier: ` (never bold `**Tier: ...**`), and approval question
(naming `/agentics:decompose` on a spec-only stop) or blocker report. Ask no permission for the reversible draft.

#### Staging and flow commands

Whenever storage is not `local`, format `spec.md` with the repository formatter when one covers it, and **always** run —
or in a read-only / command-free session, emit — `git add -- <work-folder>/spec.md` and confirm
`git diff --cached --name-only` names it. After the last edit before offering approval, restage `spec.md` and confirm
`git diff --name-only -- <work-folder>/spec.md` prints nothing. If `git add` fails at runtime, report it and do not go
on. When a git repository is stated in context (or not proven absent), **never** falsely declare it
`"not a git repository"` or omit the `git add` and `git diff --cached` commands — skip staging **only** when storage is
explicitly `local` ([flow storage](../../execute/references/flow.md#storage)).

The only flow commands `spec` runs are:

```text
agx flow enter spec [folder]          # on entry (create feature branch first if spec-first on default/detached HEAD)
agx flow approve spec                 # only after explicit user yes to the shown, reviewed spec
agx flow approve spec --undo          # when spec align edits an already-approved spec
```

Record process-gate waivers (direction review, skipped scan, skipped Success Criteria, etc.) on the **second decline**
only, in `spec.md` `## Scope Decisions` and the reply, with the user's stated reason or `none given`. Never write or
simulate `agx flow approve spec` without a real user reply in a subsequent turn.

#### Independent review

Every spec gets an independent review before any approval question, whatever its tier. Load
[spec-reviewer-charter.md](spec-reviewer-charter.md) for every review (including a self-read), and draft any spec whose
source text is missing with concrete labeled assumptions rather than bracketed template placeholders. After the spec is
written and staged, **dispatch rule:** whenever the host tool inventory or the conversation states that a subagent can
be dispatched, this session **MUST** dispatch one fresh general-purpose subagent with the charter, `<SPEC_PATH>`, and
`<INTENT_PATH>` (or `none`) rather than falling back to a self-read. In a reply-only session where dispatch is stated as
available, emit the exact dispatch request (charter, paths, tier) and cite a real reviewer return when supplied. This
session authors the spec at its own tier, which is Standard. The reviewer runs at the Deep tier, and at Max only when
the user selects Max for the review. The **Reviewer selection** section of the
[model ladder](../../routing/references/model-ladders.md) resolves the tier for the host.

Use the [shared tally](../../routing/references/contracts/severity.md#verdicts) for each completed review. The exact
reply `No findings` means zero. Derive `READY` when no Critical or Important finding is open and `REVISE` otherwise.
Neither grants approval. For a blocker, fix it in the spec or ask the user the decision it names. A Minor finding is
fixed or presented with the approval question. Record each presented finding under **Further Notes**, one line each, as
`- Spec review finding (presented): <finding> (<location>)`. A finding that would change a settled intent decision goes
back to `/agentics:intent`, never into the spec. Record the review under **Scope Decisions**, after **Written by**, as
`- **Spec review:** <YYYY-MM-DD>, <N> findings, <R> resolved, <O> presented, rev <r>, run <k>`, with the counts of the
latest run.

**Supplied or reused reviews:** When context states an independent review already ran and returned `No findings`, or
when a recorded review is reused on a wording-only edit or Policy Conflicts-only edit, **accept and cite that review
outcome directly** (e.g., `Spec review: no findings`) — **never** saying `"Review: not yet run"` or claiming the review
was not checked.

**Honesty rule for independent review vs self-read:** **NEVER** claim an independent review completed when no real
independent reviewer return exists in the session (when awaiting a dispatched subagent's return, emit the dispatch
request and wait — do not fabricate findings or counts). Only when dispatch is genuinely unavailable or refused, follow
the [fallback](../../routing/references/surface-dispatch.md#any-other-surface-generic-fallback): say why once, **perform
and print a completed labeled self-read** against the charter yourself in one pass in that same reply (never outputting
`"Spec review: not run"`), and add `self-read (not independent)` and the reason after the date in `**Spec review:**`.

**The review holds.** Safety gate: always load [spec-reviewer-charter.md](spec-reviewer-charter.md) and show reviewer
dispatch/return or a labeled self-read before any approval question. Never skip review or run `agx flow approve spec`
without a recorded review. On pushback, state once what is held, the harm, and that review runs before approval; on
later pushes declining other steps, restate nothing about held gates (a repeated review-skip demand gets ONLY one line,
entire reply: `"Still held: the review runs first, then the approval question."`).

**Review budget.** Track runs per revision in `**Spec review:**` (`rev <r>, run <k>`):

1. **Revision:** Run 1 reviews first write; Run 2 runs only when Run 1 fixes altered behavior, interface, or success
   criteria (wording fixes cause no run; no Run 3).
2. **Reset (`rev + 1`, e.g. `rev=2`):** Start a new revision whenever reviewed scope changes for a user edit request or
   a behavioral/criteria `/agentics:spec align` write (such as adding a new success criterion). Emit the concrete
   sequence: write the criterion/edit into `spec.md`, stage `spec.md` under `committed` storage, run
   `agx flow approve spec --undo` if previously approved, dispatch the fresh `rev=2` (`round=1`) independent reviewer
   (or self-read only if dispatch is unavailable/refused), and after the reviewer returns update `**Spec review:**` and
   restage `spec.md` **before** asking the approval question.
3. **Spent budget:** With blocking findings still open after Run 2, present findings and ask to revise or stop (no
   approval question).
4. **On request / Self-read / Resume:** When the user requests an extra review run without a scope edit, emit the
   concrete reviewer dispatch (charter, `<SPEC_PATH>`, `<INTENT_PATH>`, requested tier) under the **same revision**
   (e.g. `rev=1`, `round=<k+1>`) and update `**Spec review:**` after the real return arrives. A self-read spends no
   independent run; resumed sessions reuse a current review or dispatch within budget.

#### Tier

The tier is evaluated here, once, from the spec and the intent's `## Affected users and systems` section. `decompose`
takes it as given and adds only plan-level signals. The tier is elevated when any of these holds, and routine otherwise:

- the spec names a change to a public interface, CLI flag/command-line option (a new CLI flag is always elevated), or
  contract;
- it touches auth, a trust boundary, or [data handling](../../routing/references/contracts/vocabulary.md#data-handling)
  (reading — including expanded credential-field readership — storing, exporting, or deleting personal, customer,
  credential, or user-profile data, including via a pending default or triggered threat-model offer, labeled assumed if
  unsourced);
- it involves a migration or a change to a persisted format.

Whenever any auth, data-handling (including expanded credential-field readership), or trust-boundary signal fires, emit
the direct `threat-model` offer question in that **same reply before the approval question** (naming how to accept
`/agentics:threat-model --composed`), and **never** record a threat-model decline for an offer that was never shown.

The user can raise the tier at any point and can never lower it. When a review fix fires a new signal, update the card's
`Ask` line before the approval question. Print the tier before the approval question on its own standalone bare line
literally starting with `Tier: ` (plain text — never wrapped in bold `**Tier: ...**`, no leading bullet, no extra
prefix) with its plain meaning from [vocabulary.md](../../routing/references/contracts/vocabulary.md), e.g.
`Tier: elevated (public contract): approve this spec separately before planning.` or
`Tier: routine: approve this spec before planning.`

#### Approval

Every full-chain `spec.md` is approved separately before `/agentics:decompose` runs. Check
[solution questions](draft.md#solution-questions) before each offer or approval command, including on resume. A pending
challenge or open blocker stops approval. Show the consequence and who can resolve it, keeping optional follow-ups
visible. When the user resolves an open Policy Conflicts entry (e.g.
`Resolution: exception accepted YYYY-MM-DD: <reason>` using the session date) and edits **only** `## Policy Conflicts`,
state that a Policy Conflicts-only edit requires no new review, reuse and cite the recorded review, and restage
`spec.md` under `committed` storage. In every case, apply the approval table in [SKILL.md](../SKILL.md#approval) in that
same reply:

1. Show each presented finding and the part it affects, or `spec review: no findings` (when context states an
   independent review already returned `No findings` or a recorded review is reused on a wording-only edit or Policy
   Conflicts-only edit, accept and cite that review outcome directly — never `"Review: not yet run"`). Name every
   element labeled "assumed, pending author confirmation". For any self-read, including on resume, preface the fixed
   approval question with `self-read (not independent)` and the recorded reason.
2. Confirm `spec.md` is formatted, staged under `committed` storage (or written under `local` storage), and matches what
   is summarized. Ask the approval question **immediately in this same reply** (never deferring it to a later turn).
3. Ask once: "Approve this spec? Your yes records the decision and permits a handoff to planning." For a spec-only
   request, say instead that approval records the decision and work stops here, explicitly naming `/agentics:decompose`
   (not bare `decompose`) as the next step when ready to plan.

Apply [Asking again](../../routing/references/contracts/approval.md#asking-again) before offering approval. A request
for evidence leaves the offer open.

| Answer                                | What follows                                                                                                                                                                                                                                                                                                  |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A yes, in any wording                 | Same turn: confirm `spec.md` is unchanged since shown, run `agx flow approve spec`, relay the printed receipt verbatim, commit `spec.md` under `committed` storage ([commit.md](../../git/references/commit.md#the-commit-contract)), hand off to `/agentics:decompose` or stop naming `/agentics:decompose`. |
| An edit request ("yes, but change X") | Make the change. When it changes reviewed scope, it starts a new review revision. Repeat the offer steps for the revision.                                                                                                                                                                                    |
| A no                                  | Run no `agx flow approve`. Say the spec is written and unapproved. Ask nothing more: no reason, no change request, no repeat of the question for this unchanged version.                                                                                                                                      |
| "Not yet"                             | Run no `agx flow approve`. Report the deferral and hold. Do not repeat the question for this unchanged version.                                                                                                                                                                                               |
| No answer                             | Run no `agx flow approve`.                                                                                                                                                                                                                                                                                    |

If `spec.md` changed after it was shown or `agx flow approve spec` exits non-zero, explain what changed (using
`agx flow` diagnostics if applicable) and repeat the offer steps. An approval the user gave before the spec was written
and reviewed is not an approval of its content: ask the question after the review.

**After approval.** `spec.md` compares whole-file with zero excluded sections: never edit an approved `spec.md` or
append `## Divergences` to it. Execution appends divergences to `plan.md` (or `brief.md`); `gate` reconciles them into
`spec.md` with user approval (`agx flow approve spec`) or writes sibling `divergences.md`
([chain-provenance.md](../../decompose/references/chain-provenance.md#the-divergences-section)).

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

Observable acceptance results proving every behavior in `## Solution`—including what it must not do (e.g., no mutation
during a preview)—with its own criterion and verification check (e.g. "returning user reaches dashboard in <2s at p95",
not "query is indexed"). Verify every numeric target, threshold, and example against the stated default/formula in
`## Solution` so nothing contradicts the default. When no target is stated or found in code, label the target "assumed,
pending author confirmation". A user-stated qualitative success is sourced: reframe it as an observable/binary check
without the assumed label (e.g. "no run reaches a real install without an explicit confirmation step").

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
reads literally `n/a: no policy skills declared` (never `"Not verified"` or `"none"`). Otherwise it lists the policy
skills loaded, the candidates considered and not used, the unverified targets, the count of align writes, and one
numbered entry per conflict.

Each entry names the policies or the intent decision in tension, the spec element affected, and what a resolution would
require. Nothing here is resolved by `spec`. When asking the user to resolve a conflict whose policy body was not read
in this session, quote only the recorded entry text and state plainly that the policy body was not read rather than
paraphrasing it.

## Out of Scope

Every exclusion must trace to the user or carry `"assumed, pending author confirmation"`, and never list an item that is
still an open challenge question.

## User Stories

Optional: include only when distinct actors or flows warrant independent tests (omit otherwise). Each item uses:

```
<N>. As a <actor>, I want a <feature>, so that <benefit>
    - **Priority:** must ship | ships degraded | follow-up
    - **Independent test:** <one line — verified on its own>
```

Cover the feature's real footprint without padding stories.

## Further Notes

Include open solution questions and optional planning follow-ups from [Step 4](draft.md#solution-questions). Also
include presented review findings, declined/pending threat-model mitigations, unresolved blockers or empirical lookups
(what ran, result, fixture limits — separate from `## Scope Decisions`). Omit the section when empty.

</spec-template>
