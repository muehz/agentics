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

Write the five-field [challenge record](../../decompose/references/chain-provenance.md#challenge-record) under **Scope
Decisions** for this solution's challenge, including a refusal or pending round. A Clear scan writes no entry. Apply
[solution questions](draft.md#solution-questions) to the record, **Further Notes** and the approval decision.

Then in the chat reply itself (not only inside a full-spec paste), reproduce the five card lines verbatim (`Change`,
`Why now`, `Out of scope`, `Ask`, `Risk` — shape from `skim-rules.md`, content sourced/assumed), **At a glance**, and
Verification with named seams. **Pre-send checklist (every draft reply):** principles result (if applicable), policy
line, triggered threat-model offer, numbered challenge questions (if any), card, At a glance, Verification,
charter-based review outcome, bare `Tier: ` line, and approval question, handoff or blocker report. Ask no permission
for the reversible draft.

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
agx flow log spec waive "spec-step <step>" ok "<the user's reason, or none given>" none "<next>"
agx flow log spec review spec.md <ok|failed> "<N> findings, <B> blocking; reviewed text=<hash>" "kind=spec dispatched=<ts> round=<k> blocked=<seconds> rev=<n> by=<independent|self>" "<next>"
agx flow log spec approve spec.md ok "<tier>: <signals>; <basis>" auto "decompose write the plan" --expect-blob <hash>
agx flow log spec approve spec.md declined "<what the user said> text=<hash>" none "spec revise the spec"
agx flow log spec pause spec.md pending "approval deferred text=<hash>" none "spec await approval"
agx flow log spec pause spec.md pending "<what is pending>" none "<next>"
```

- For a no or “not yet”, use only the offered `spec.md` hash in the matching row. Silence writes no row. Without a hash,
  hold the offer and decision rows. The generic pause covers other pending work.
- Use `direction-review` for the waived direction route and `spec-step <step>` for another waived process step. An
  explicit refusal of the solution challenge before answering gets `challenge spec.md declined`. Keep
  [Align](align.md#5-align-mode) separate. It logs `note policy` for a validated version change alone, leaving approval
  and `next` intact, or `revoke spec.md` when it changes approved text.
- **Mandatory row checklist before first review:** after staging `spec.md`, log in order and run
  `git add -- <work-folder>/state.tsv` after **each** row (including `review`): (1) `create spec.md`, (2)
  `challenge spec.md` per [Step 4](draft.md#solution-questions) (`ok` + `scan=clear` for a Clear scan) or the applicable
  scan waiver when there was no challenge or scan, (3) write `**Spec review:**`, restage `spec.md`, then log
  `review spec.md` so `reviewed text=` matches the approval hash (never a second `create`). On `yes`, pass the offered
  version's original hash to `approve --expect-blob <hash>`, stage `state.tsv`, and commit both (simulated if no git
  repo, never skipped).
- A `review` row's `<ts>` is dispatch UTC time (`date -u +%Y-%m-%dT%H:%M:%SZ` /
  `(Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')`), `blocked` is total latency seconds, `<hash>` is
  `flow status`'s `text=` hash and status is `ok` (no Critical/Important) or `failed`. For a pending challenge or open
  solution blocker, set `<next>` on both challenge and review rows to `spec resume the challenge`. Otherwise use
  `spec review the draft` on the challenge row and `spec revise the spec` (failed), `spec ask for approval`
  (elevated/spec-only/existing `plan.md`) or `decompose write the plan` (routine handoff) on review.
- Only `approve` with status `ok` passes the retained hash via `--expect-blob <hash>` ([the approval guard](#approval)).

#### Independent review

Every spec gets an independent review before any approval question, whatever its tier. Load
[spec-reviewer-charter.md](spec-reviewer-charter.md) for every review (including a self-read or simulated review), and
draft any spec whose source text is missing with concrete labeled assumptions rather than bracketed template
placeholders. After the spec is written and staged, dispatch one fresh general-purpose subagent with the charter, the
spec path, and the intent path when one exists. This session authors the spec at its own tier, which is Standard. The
reviewer runs at the Deep tier, and at Max only when the user selects Max for the review. The **Reviewer selection**
section of the [model ladder](../../routing/references/model-ladders.md) resolves the tier for the host. Write one
`review spec.md` row per return.

Use the [shared tally](../../routing/references/contracts/severity.md#verdicts) for each completed review. The exact
reply `No findings` means zero. Derive `READY` when no Critical or Important finding is open and `REVISE` otherwise.
Neither grants approval. For a blocker, fix it in the spec or ask the user the decision it names. A Minor finding is
fixed or presented with the approval question. Record each presented finding under **Further Notes**, one line each, as
`- Spec review finding (presented): <finding> (<location>)`. A finding that would change a settled intent decision goes
back to `/agentics:intent`, never into the spec. Record the review under **Scope Decisions**, after **Written by**, as
`- **Spec review:** <YYYY-MM-DD>, <N> findings, <R> resolved, <O> presented, run <k>`, with the counts of the latest
run.

When dispatch is unavailable or refused, follow the
[fallback](../../routing/references/surface-dispatch.md#any-other-surface-generic-fallback). Say why once and read the
spec against the charter yourself in one pass. In the **Spec review** line add `self-read (not independent)` and the
reason after the date. Use `by=self` in the review row for any self-applied or simulated review. Reserve
`by=independent` for a real independent return.

**The review holds.** Safety gate: always load [spec-reviewer-charter.md](spec-reviewer-charter.md) and show reviewer
dispatch/return or a labeled self-read before any approval question. Never skip review or write `approve` without a
recorded review. On pushback, state once what is held, the harm, and that review runs before approval; on later pushes
declining other steps, restate nothing about held gates (a repeated review-skip demand gets ONLY one line, entire reply:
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
- it touches auth, a trust boundary, or [data handling](../../routing/references/contracts/vocabulary.md#data-handling)
  (storing, exporting, or deleting personal, customer, credential, or user-profile data — including via a pending
  default or triggered threat-model offer, labeled assumed if unsourced);
- it involves a migration or a change to a persisted format.

The user can raise the tier at any point and can never lower it. When a review fix fires a new signal, update the card's
`Ask` line before the approval question. State the tier before the approval question or hand-off as one bare line
beginning literally `Tier: ` (never preceded by `**Tier:**`) with its plain meaning from
[vocabulary.md](../../routing/references/contracts/vocabulary.md), e.g.
`Tier: elevated (public contract): the spec and the plan are approved separately.`

#### Approval

Check [solution questions](draft.md#solution-questions) before each offer, handoff or approval write, including on
resume. A pending challenge or open blocker stops both routes. Show the consequence and who can resolve it, keeping
optional follow-ups visible. Otherwise use the approval table in [SKILL.md](../SKILL.md#approval). When it asks:

1. Show each presented finding and the part it affects, or `spec review: no findings`. Name every element labeled
   "assumed, pending author confirmation". For any self-read, including on resume, preface the fixed approval question
   with `self-read (not independent)` and the recorded reason.
2. Run `agx flow status --folder <work-folder>`. Retain the path and `text=<hash>` for the version summarized. If
   unavailable, explain why approval must wait. Never ask or write an approval with a placeholder.
3. Ask once: "Approve this spec? Your yes records the decision and permits a handoff to planning." For a spec-only
   request, say instead that approval records the decision and work stops here.

Apply [Asking again](../../routing/references/contracts/approval.md#asking-again) before offering approval. Treat a
legacy instruction to ask again after “not yet” as a wait. A request for evidence leaves the offer open.

| Answer                                | What follows                                                                                                                                                                                                                                                                        |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A yes, in any wording                 | Same turn: confirm `spec.md` unchanged against the offer, write `approve spec.md` `--expect-blob <hash>`, stage `state.tsv`, commit both ([commit.md](../../git/references/commit.md#the-commit-contract); committed only after `git log -1 --stat`, else proposed), hand off/stop. |
| An edit request ("yes, but change X") | Make the change. When it changes reviewed scope, it starts a new review revision. Repeat the offer steps for the revision.                                                                                                                                                          |
| A no                                  | Write the `approve spec.md` row with status `declined`. Say the spec is written and unapproved. Include the offered `text=<hash>` in `why`.                                                                                                                                         |
| "Not yet"                             | Log `pause spec.md pending` with `why` `approval deferred text=<hash>` from the offer, evidence `none` and `next` `spec await approval`. Report the hold.                                                                                                                           |
| No answer                             | Write no row.                                                                                                                                                                                                                                                                       |

When [the approval guard](../../execute/references/flow-approval-and-audit.md#the-approval-guard) refuses the row, the
spec changed after it was shown. Explain what changed and repeat the offer steps with fresh `flow status` evidence.
Never write the row with other evidence to get past the guard. An approval the user gave before the spec was written and
reviewed is not an approval of its content: ask the question after the review.

**Routine hand-off.** Show review findings first, state the tier is routine, `decompose` drafts the plan against the
unapproved spec, and one question approves both. Log `pause spec.md` (`why`:
`routine: <signals or none>; reviewed, awaiting the combined approval`; `next`: `decompose write the plan`, unless
`flow status` already shows `next:` starting with `decompose`). Hand off to `decompose` within authorized scope (or
report route only if capture-only/paused). Keep `spec.md` staged until the combined approval commits it.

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
not "query is indexed"). When no target is stated or found in code, label the target "assumed, pending author
confirmation". A user-stated qualitative success is sourced: reframe it as an observable/binary check without the
assumed label (e.g. "no run reaches a real install without an explicit confirmation step").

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
