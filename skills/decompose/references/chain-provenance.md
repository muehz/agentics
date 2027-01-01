# Chain Artifacts — Provenance Header and Divergences

Provenance header schema, challenge record format, and divergences rules for [chain-artifacts.md](chain-artifacts.md).

## The provenance header

Every `spec.md` and `plan.md` opens with YAML front matter. The front matter is the one field below between two `---`
lines, in the same shape as a `SKILL.md` frontmatter block. A blank line and the Markdown body follow. A reader that
needs "the body below the header" splits at the second `---`. The schema:

```yaml
derived-from: [intent.md] | [spec.md] | [design.md] | none
```

`derived-from` is relative because git versions the folder as a unit. No sha pin is needed. A named source must be a
regular sibling file in the same folder.

A new `intent.md` carries no header. It opens with its `# Intent: <topic>` title line. An existing intent's
`derived-from: none` header is accepted and ignored, and a reader takes a file that does not open with `---` whole.

`spec.md` uses `[intent.md]` when derived from an intent, or `none` when no input artifact exists (including a legacy
design read in place). A new `plan.md` names one of two values:

- `[spec.md]` for any full-chain work (started at `intent` or spec-first; every full chain requires a separately
  approved `spec.md` before `decompose`).
- `none` for concrete inline requirements recorded in its body, a waived intent, a plan `execute` materializes, or a
  legacy design read in place.

`[design.md]` is a legacy-only value (readers accept it on an existing artifact; no writer sets it). No writer authors a
plan with `derived-from: [intent.md]` — per [flow.md](../../execute/references/flow.md#enter-the-requested-phase), a
legacy plan naming `[intent.md]` still classifies as full chain and requires current `intent.md` and `spec.md`
approvals. A list with two entries, a reference to a missing file, or a malformed reference is an invalid header. A
headerless `plan.md` with no upstream source blocks `execute`, `gate`, and `approve plan` (exit `3`) until
`derived-from: none` is added or the upstream source is restored. `decompose` returns an artifact with an invalid header
to its owner, and `gate` reports it.

An artifact's approval is a clone-local snapshot under `<git-common-dir>/agentics/approved/<work-folder>/`, recorded via
`agx flow approve <artifact>` ([flow.md](../../execute/references/flow.md#approve-and-recover)):

- **`intent.md` and `spec.md`** compare whole-file with zero excluded sections. Editing an approved `intent.md` or
  `spec.md` makes it require fresh approval, and changing or withdrawing `intent.md` approval supersedes `spec.md`
  approval. Every full-chain `spec.md` is approved separately (`agx flow approve spec`) before `decompose`.
- **`brief.md`** compares whole-file **except** its single canonical `- [ ] Complete brief` preamble line and its
  `## Divergences` section. Editing the brief body requires fresh approval (`agx flow approve brief`).
- **`plan.md`** retains its first-approval snapshot across subsequent edits (such as ticking checkboxes, updating
  slice/lane/issue metadata, recording review corrections, or appending to `## Divergences`) and across `spec.md`
  reapproval. To withdraw plan approval explicitly, run `agx flow approve plan --undo` (which leaves checkboxes intact).
  `execute` refuses a plan with no `### Task` entries (exit `3`) and routes to `decompose`. Confirm loaded standing
  orders and rule divergences with the user in the current session before acting on them.

When `execute` materializes a session-only plan, it creates a feature branch if needed, writes `<work-folder>/plan.md`
(`derived-from: none` with canonical `- [ ] Complete <task-id>` lines), runs `agx flow enter decompose <work-folder>`
and `agx flow approve plan` for the user's already-given explicit yes to that exact plan, and relays the receipt.
Invoking `execute` alone never grants approval for an unapproved repository plan outside
[direct intake](../../execute/references/mode-procedures.md#approval-decision-table).

Slice issue links, lane merge updates, and coverage re-check results are recorded directly in `plan.md` (and policy
version changes are reported in chat by `spec align` without altering `spec.md`).

## Challenge record

Each artifact's challenge record covers that artifact's own scope, independently. Intent reviews direction, spec reviews
the solution, and plan reviews the written task graph.

**Execution rule.** A challenge pass is complete only when the skill completed the required discussion for this artifact
and scope in an identifiable session. Intent and plan findings must be resolved or explicitly accepted. Spec can retain
optional implementation follow-ups under [solution questions](../../spec/references/draft.md#solution-questions). A plan
pass that questions every area of the written plan in this session and leaves no decision for the user also completes
the discussion, when the reply shows what settled each area. Its record reads `<date>, 0 rounds asked` and carries those
findings as resolutions with their sources.

None of these alone completes a challenge:

- A read of the challenge skill.
- A mention of the challenge skill.
- Acceptance of a recommendation list.
- Approval of scope.
- The author's private risk assessment.

Real answers from an earlier round, or from an earlier session on the same artifact scope, carry forward. Never
fabricate execution to skip the skill. A `declined` record records an explicit user decline of this artifact's
challenge. A `pending` record means the pass did not run, is pending, or was interrupted. Do not copy a prior artifact's
completed or declined result into a downstream artifact's record. Preserve settled decisions from the source. Challenge
only questions that the current artifact introduces.

**Record rule.** Each artifact with a challenge pass carries one entry with the fixed label `**Challenge record:**`.
Intent places it in `## Decisions`, spec in `## Scope Decisions`, and plan keeps its `## Plan challenge` section with
the same fields. The entry names five fields, in this order:

1. The target artifact and the scope examined.
2. The execution reference, in one of three forms:
    - The session date, the rounds asked and answered, and the question numbers.
    - `prior record dated YYYY-MM-DD`, for a pass carried forward on the same scope.
    - `declined YYYY-MM-DD, no round asked`, for a decline before any round was asked.
3. Each resolution with its answer and source.
4. Remaining questions with their disposition, or "none".
5. Concerns weighed and set aside, when the summary listed any.

In an intent and a spec, write the five fields as a numbered list nested under the `**Challenge record:**` label, in
this order. The plan's record already uses a numbered list.

**Answers and open questions.** Field 3 holds only sourced answers from the user, dispatcher, source artifact or a
lookup. Use `user accepted the recommendation` only for questions explicitly covered by a valid acceptance
([Collecting answers](../../routing/references/contracts/question-format.md#collecting-answers)). Ending a round or
declining supplies no answer. Put each unanswered or unasked item from **Open questions** in field 4 with its owner, any
recommendation, disposition and effect on approval. Without a summary, record known gaps there directly. Preserve
original sources and prior rounds when updating dispositions. Apply the
[caller's rules](../../challenge/SKILL.md#called-by-another-skill) for the artifact's status.

The execution reference is never a transcript or session identifier. The entry is present for completed, declined, and
pending passes after at least one asked round. A pass never offered (such as a Clear spec ambiguity scan) writes no
entry. Claiming a completed challenge without a record is a defect. A record alone never resolves a blocker or
authorizes implementation.

**The execution reference has two sources.**

The challenge summary's **Scope examined** line supplies the target, the scope, the rounds asked and answered, and the
question numbers. The owning skill supplies the session date. A copy of the summary line alone therefore never completes
field (2). The writer adds the date to it.

**Before any answer**, there is no summary. Name the artifact and what went unexamined in field 1. In field 2 use
`declined YYYY-MM-DD, no round asked` for an immediate refusal. If questions were asked, give the session date, rounds
and actual question numbers and mark them unanswered. Use "none" for fields 3 and 5.

**A carried-forward pass has no current summary either.**

When a prior review on the same artifact scope stays valid, this session ran no interview, so no **Scope examined** line
exists to copy. Field (2) is the fixed form `prior record dated YYYY-MM-DD`. The date is that of the review carried
forward. Field (1) names the artifact and the same scope that prior review covered. Fields (3), (4), and (5) carry the
prior record's resolutions, remaining questions, and set-aside concerns forward unchanged. A resolution keeps its
original source. Never invent a round number, a question number, or this session's date for a pass that did not run
here. If the scope has moved, the prior record does not carry forward. Run the review on what changed.

Conformance never reads an artifact header and pins no sentence of this schema. This file is the definition. Conformance
is never evidence that a challenge ran. The record entry is that evidence.

## The Divergences section

Only `plan.md` and `brief.md` carry a level-two heading `## Divergences`. `intent.md` and `spec.md` compare whole-file
with zero excluded sections — **never** append `## Divergences` to an approved `intent.md` or `spec.md`. `execute`
appends open divergences to `plan.md` (or `brief.md` on the middle path) at wave boundaries. `gate` reconciles them. A
brief gets the heading at its end with its first entry; a plan keeps the heading where the plan template puts it.

An entry is one list item:

    - **<date>, <phase and wave or step>, <target>** — <what differs from the approved text>. Reason: <why>.

`<target>` is the task and field for a plan (`task-7 files`), or the section or criterion affected. A reconciled entry
ends with `Reconciled: <YYYY-MM-DD>.` An entry with no `Reconciled:` ending is open. The open count is the number of
open entries.

**Snapshot boundaries and reconciliation.** Only `brief.md` excludes `## Divergences` (and its single canonical preamble
checkbox) from approval snapshot comparison; `plan.md` retains its first-approval snapshot across edits. Open entries
are amendments to the active work: `execute` passes them to every worker and requires current-session confirmation
before acting on any loaded rule divergence. `gate` reconciles open entries into `spec.md`/`brief.md` (and `intent.md`
if direction or constraints changed) only after user approval (`agx flow approve spec`, `agx flow approve brief`, or
`agx flow approve intent spec` in
[Step 5](../../gate/references/branch/branch-workflow.md#step-5-reconcile-divergences)), or writes sibling
`divergences.md` as fallback when the artifact is not edited. Recheck
[review corrections](coverage-check.md#review-corrections) against the reconciled plan before relying on them. An entry
the user keeps open stays open.
