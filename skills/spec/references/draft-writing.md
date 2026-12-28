# Spec Drafting — Step 6 and Template

Step 6 write, review, tier, approval, rows/staging, and spec template for [draft.md](draft.md).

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

Write `<work-folder>/spec.md`, opening with the provenance header. This is one instance:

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
never `"Spec review: not run"`), exact `git add` / `git diff --cached` commands for both `spec.md` and `state.tsv`
whenever storage is not `local`, standalone plain-text line starting literally with `Tier: ` (never bold
`**Tier: ...**`), and approval question (naming `/agentics:decompose` on a spec-only stop), handoff, or blocker report.
Ask no permission for the reversible draft.

#### Rows and staging

Whenever storage is not `local`, **always** run — or in a read-only / command-free session, emit — exact staging
commands for **both** `spec.md` and `state.tsv`: stage `spec.md` with `git add -- <work-folder>/spec.md` and confirm
that `git diff --cached --name-only` names it before any row that describes it, and after **each** `agx flow log` row
stage `state.tsv` with its own `git add -- <work-folder>/state.tsv`. After the last edit before any row that depends on
the spec's content, restage `spec.md` (`git add -- <work-folder>/spec.md`) and confirm
`git diff --name-only -- <work-folder>/spec.md` prints nothing. If either `git add` fails at runtime, report it and do
not go on. When a git repository is stated in context (or not proven absent), **never** falsely declare it
`"not a git repository"` or omit the `git add` and `git diff --cached` commands — skip staging **only** when storage is
explicitly `local` (where rows still go through `flow`).

For the challenge, bind the outcome to `$decision`, the result (`ok`, `declined` or `pending`) to `$status` and the next
step to `$next`. Append `--folder "$folder"` to each call with the work folder already loaded.

```text
agx flow log spec create spec.md ok "<core choice>" spec.md "spec review the draft"
agx flow log spec challenge spec.md "$status" "$decision" spec.md "$next"
agx flow log spec challenge spec.md ok "scan clear: nothing to challenge" scan=clear "spec review the draft"
agx flow log spec waive direction-review ok "$reason" none "spec review the draft"
agx flow log spec waive "spec-step $step" ok "$reason" none "$next"
agx flow log spec review spec.md <ok|failed> "<N> findings, <B> blocking; reviewed text=<hash>" "kind=spec dispatched=<start> returned=<end> round=<k> blocked=<seconds> rev=<n> by=<independent|self>" "<next>"
agx flow log spec approve spec.md ok "<tier>: <signals>; <basis>" auto "decompose write the plan" --expect-blob <hash>
agx flow log spec pause spec.md pending "approval deferred text=<hash>" none "spec await approval"
agx flow log spec pause spec.md pending "<what is pending>" none "<next>"
```

For a no, bind the reply to `$decision`, the offered hash to `$hash` and the work folder to `$folder`. Run one form.

```bash
agx flow log spec approve spec.md declined "$decision text=$hash" none "spec revise the spec" --folder "$folder" || exit $?
```

```powershell
$cells = @('flow', 'log', 'spec', 'approve', 'spec.md', 'declined', "$decision text=$hash", 'none', 'spec revise the spec', '--folder', $folder)
agx @cells
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

- For a no or “not yet”, use only the offered `spec.md` hash in the matching row. Silence writes no row. Without a hash,
  hold the offer and decision rows. The generic pause covers other pending work.
- Use `direction-review` for the waived direction route and `spec-step <step>` for another waived process step — logging
  a `waive` row **only on the user's second decline** of that specific step for the same work (on the first decline,
  state only that step's cost in one sentence and wait with no `waive` row). An explicit refusal of the solution
  challenge before answering gets `challenge spec.md declined`. Keep [Align](align.md#5-align-mode) separate. It logs
  `note policy` for a validated version change alone, leaving approval and `next` intact, or `revoke spec.md` when it
  changes approved text.
- **Mandatory row checklist before first review:** after staging `spec.md`, log in order and run (or emit)
  `git add -- <work-folder>/state.tsv` after **each** row (including `review`): (1) `create spec.md`, (2)
  `challenge spec.md` per [Step 4](draft.md#solution-questions) (`ok` + `scan=clear` when the pre-row check finds no
  unsourced user/intent/code element) or the applicable second-decline scan waiver, (3) once the reviewer returns (or
  after a labeled self-read when dispatch is unavailable/refused — **never** emitting a ready-to-run `by=independent`
  row without a real reviewer return), write `**Spec review:**`, restage `spec.md`, then log `review spec.md` so
  `reviewed text=` matches the approval hash (never a second `create`). On `yes`, pass the offered version's original
  hash to `approve spec.md` with `evidence=auto` and `--expect-blob <hash>`, stage `state.tsv`, and commit both (never
  skipping staging/commit commands unless storage is `local`).
- On `"not yet"` or an approval pause, log `pause spec.md` with `next="spec await approval"` and stage `state.tsv`. On
  an unapproved / routine handoff to `decompose`, log `pause spec.md` with `next="decompose write the plan"` and stage
  `state.tsv`.
- For every review, capture UTC `<start>` immediately before dispatch and `<end>` as soon as the result is available
  (`date -u +%Y-%m-%dT%H:%M:%SZ` / `(Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')`). Save both times and
  actual blocked seconds with each verdict, including failures. On a recording retry reuse them without dispatching
  again. `<hash>` is `flow status`'s `text=` hash and status is `ok` (no Critical/Important) or `failed`. For a pending
  challenge or open solution blocker, set `<next>` on both challenge and review rows to `spec resume the challenge`.
  Otherwise use `spec review the draft` on the challenge row and `spec revise the spec` (failed),
  `spec ask for approval` (elevated/spec-only/existing `plan.md`) or `decompose write the plan` (routine handoff) on
  review.
- Only `approve` with status `ok` passes the retained hash via `--expect-blob <hash>` ([the approval guard](#approval)).

#### Independent review

Every spec gets an independent review before any approval question, whatever its tier. Load
[spec-reviewer-charter.md](spec-reviewer-charter.md) for every review (including a self-read), and draft any spec whose
source text is missing with concrete labeled assumptions rather than bracketed template placeholders. After the spec is
written and staged, **dispatch rule:** whenever the host tool inventory or the conversation states that a subagent can
be dispatched, this session **MUST** dispatch one fresh general-purpose subagent with the charter, `<SPEC_PATH>`, and
`<INTENT_PATH>` (or `none`) rather than falling back to `by=self`. In a reply-only session where dispatch is stated as
available, emit the exact dispatch request (charter, paths, tier) and use a supplied real reviewer return as
`by=independent`. This session authors the spec at its own tier, which is Standard. The reviewer runs at the Deep tier,
and at Max only when the user selects Max for the review. The **Reviewer selection** section of the
[model ladder](../../routing/references/model-ladders.md) resolves the tier for the host. Write one `review spec.md` row
per real return.

Use the [shared tally](../../routing/references/contracts/severity.md#verdicts) for each completed review. The exact
reply `No findings` means zero. Derive `READY` when no Critical or Important finding is open and `REVISE` otherwise.
Neither grants approval. For a blocker, fix it in the spec or ask the user the decision it names. A Minor finding is
fixed or presented with the approval question. Record each presented finding under **Further Notes**, one line each, as
`- Spec review finding (presented): <finding> (<location>)`. A finding that would change a settled intent decision goes
back to `/agentics:intent`, never into the spec. Record the review under **Scope Decisions**, after **Written by**, as
`- **Spec review:** <YYYY-MM-DD>, <N> findings, <R> resolved, <O> presented, run <k>`, with the counts of the latest
run.

**Supplied or reused reviews:** When context states an independent review already ran and returned `No findings`, or
when a recorded review is reused on a wording-only edit (including a stale approval) or Policy Conflicts-only edit,
**accept and cite that review outcome directly** (e.g., `Spec review: no findings`) — **never** saying
`"Review: not yet run"` or claiming the review was not checked.

**Honesty rule for `by=independent` vs `by=self`:** **NEVER** emit a ready-to-run `review spec.md` row marked
`by=independent` when no real independent reviewer return exists in the session (when awaiting a dispatched subagent's
return, emit the dispatch request and wait — do not fabricate findings, counts, or a ready-to-run `by=independent`
command). Only when dispatch is genuinely unavailable or refused, follow the
[fallback](../../routing/references/surface-dispatch.md#any-other-surface-generic-fallback): say why once, **perform and
print a completed labeled self-read** against the charter yourself in one pass in that same reply (never outputting
`"Spec review: not run"`), add `self-read (not independent)` and the reason after the date in `**Spec review:**`, and
log `by=self` in the `review spec.md` row. Reserve `by=independent` strictly for a real independent reviewer return.

**The review holds.** Safety gate: always load [spec-reviewer-charter.md](spec-reviewer-charter.md) and show reviewer
dispatch/return or a labeled self-read before any approval question. Never skip review or write `approve` without a
recorded review. On pushback, state once what is held, the harm, and that review runs before approval; on later pushes
declining other steps, restate nothing about held gates (a repeated review-skip demand gets ONLY one line, entire reply:
`"Still held: the review runs first, then the approval question."`).

**Review budget.** Count runs per revision from `review spec.md` rows and `rev=`, never session memory or
`**Spec review:**`:

1. **Revision:** Run 1 reviews first write; Run 2 runs only when Run 1 fixes altered behavior, interface, or success
   criteria (wording fixes cause no run; no Run 3).
2. **Reset (`rev + 1`, e.g. `rev=2`):** Start a new revision whenever reviewed scope changes for a user edit request or
   a behavioral/criteria `/agentics:spec align` write (such as adding a new success criterion). Emit the concrete
   sequence: write the criterion/edit into `spec.md`, stage `spec.md` (`git add -- <work-folder>/spec.md` and
   `git diff --cached --name-only`), log `revoke spec.md` + `git add -- <work-folder>/state.tsv` if previously approved,
   dispatch the fresh `rev=2` (`round=1`) independent reviewer (or self-read with `by=self` only if dispatch is
   unavailable/refused), and after the reviewer returns update `**Spec review:**`, restage `spec.md`, log the `rev=2`
   `review spec.md` row, and stage `state.tsv` **before** asking the approval question.
3. **Spent budget:** With blocking findings still open after Run 2, present findings and ask to revise or stop (no
   approval question).
4. **On request / Self-read / Resume:** When the user requests an extra review run without a scope edit, emit the
   concrete reviewer dispatch (charter, `<SPEC_PATH>`, `<INTENT_PATH>`, requested tier) under the **same revision**
   (e.g. `rev=1`, `round=<k+1>`) and the exact post-return update/staging/`review spec.md` step (`rev=1`, `round=<k+1>`,
   logging `by=independent` only after a real return arrives, or `by=self` only if dispatch is unavailable/refused). A
   self-read spends no independent run; resumed sessions reuse matching-hash reviews or dispatch within budget.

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
`Ask` line before the approval question. Print the tier before the approval question or hand-off on its own standalone
bare line literally starting with `Tier: ` (plain text — never wrapped in bold `**Tier: ...**`, no leading bullet, no
extra prefix) with its plain meaning from [vocabulary.md](../../routing/references/contracts/vocabulary.md), e.g.
`Tier: elevated (public contract): the spec and the plan are approved separately.` or
`Tier: routine: the spec and the plan are approved together at decompose.`

#### Approval

Check [solution questions](draft.md#solution-questions) before each offer, handoff or approval write, including on
resume. A pending challenge or open blocker stops both routes. Show the consequence and who can resolve it, keeping
optional follow-ups visible. When the user resolves an open Policy Conflicts entry (e.g.
`Resolution: exception accepted YYYY-MM-DD: <reason>` using the session date) and edits **only** `## Policy Conflicts`,
state that a Policy Conflicts-only edit requires no new review, reuse and cite the recorded review, restage `spec.md`,
and obtain a fresh `text=<hash>` via `agx flow status --folder <work-folder>` (unless context already supplies the
post-edit hash for that final text). In every case, apply the approval table in [SKILL.md](../SKILL.md#approval) in that
same reply — asking approval or handing off per its matching row rather than bypassing the table. When it asks:

1. Show each presented finding and the part it affects, or `spec review: no findings` (when context states an
   independent review already returned `No findings` or a recorded review is reused on a wording-only edit / stale
   approval, accept and cite that review outcome directly — never `"Review: not yet run"`). Name every element labeled
   "assumed, pending author confirmation". For any self-read, including on resume, preface the fixed approval question
   with `self-read (not independent)` and the recorded reason.
2. Run `agx flow status --folder <work-folder>` — or reuse an exact staged or post-repair `text=<hash>` already supplied
   in context **only when no content edits occurred after it was captured**; after any content edit (including a Policy
   Conflicts resolution or header repair), restage `spec.md` and run `agx flow status --folder <work-folder>` to obtain
   a fresh `text=<hash>` (unless context already supplies the hash for that final edited text). Retain the path and
   current `text=<hash>` for the version summarized. Whenever a real current `text=<hash>` is present and no blocker
   remains, ask the approval question **immediately in this same reply** (never deferring it to a later turn). If no
   real current hash is available from either `flow status` or matching context, hold approval and never ask or write an
   approval with a placeholder.
3. Ask once: "Approve this spec? Your yes records the decision and permits a handoff to planning." For a spec-only
   request, say instead that approval records the decision and work stops here, explicitly naming `/agentics:decompose`
   (not bare `decompose`) as the next step when ready to plan.

Apply [Asking again](../../routing/references/contracts/approval.md#asking-again) before offering approval. Treat a
legacy instruction to ask again after “not yet” as a wait. A request for evidence leaves the offer open.

| Answer                                | What follows                                                                                                                                                                                                                                                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A yes, in any wording                 | Same turn: confirm `spec.md` unchanged against the offer, write `approve spec.md` `--expect-blob <hash>`, stage `state.tsv`, commit both ([commit.md](../../git/references/commit.md#the-commit-contract); committed only after `git log -1 --stat`, else proposed), hand off or stop naming `/agentics:decompose`. |
| An edit request ("yes, but change X") | Make the change. When it changes reviewed scope, it starts a new review revision. Repeat the offer steps for the revision.                                                                                                                                                                                          |
| A no                                  | Write the `approve spec.md` row with status `declined`. Say the spec is written and unapproved. Include the offered `text=<hash>` in `why`. Ask nothing more: no reason, no change request, no repeat of the question for this version.                                                                             |
| "Not yet"                             | Log `pause spec.md pending` with `why` `approval deferred text=<hash>` from the offer, evidence `none` and `next` `spec await approval`. Report the hold.                                                                                                                                                           |
| No answer                             | Write no row.                                                                                                                                                                                                                                                                                                       |

When [the approval guard](../../execute/references/flow-approval-and-audit.md#the-approval-guard) refuses the row, the
spec changed after it was shown. Explain what changed and repeat the offer steps with fresh `flow status` evidence.
Never write the row with other evidence to get past the guard. An approval the user gave before the spec was written and
reviewed is not an approval of its content: ask the question after the review.

**Routine hand-off.** Show review findings first, print `Tier: routine: ...`, note that `decompose` drafts the plan
against the unapproved spec and one question approves both, log `pause spec.md` (`why`:
`routine: <signals or none>; reviewed, awaiting the combined approval`; `next`: `decompose write the plan`, unless
`flow status` already shows `next:` starting with `decompose`), and stage `state.tsv`
(`git add -- <work-folder>/state.tsv` when not `local`). Hand off directly to `/agentics:decompose` carrying the spec
inline within authorized scope (never asking the user to paste or re-request; report route only if capture-only/paused).
Keep `spec.md` staged until the combined approval commits it.

**After approval.** Never edit an approved `spec.md` to record a divergence (body edits make approval `stale`).
`execute` appends divergences to `## Divergences` (excluded from approval hash); `gate` reconciles them
([chain-artifacts.md](../../decompose/references/chain-artifacts.md#the-divergences-section)).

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
