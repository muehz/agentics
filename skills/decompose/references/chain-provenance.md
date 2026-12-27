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

`spec.md` uses `none` when no input artifact exists, or derives from `[intent.md]`. A plan names exactly one source:

- `[spec.md]` for any work that started at intent.
- `[intent.md]` only for an in-flight five-section intent.
- `none` for concrete inline requirements recorded in its body, a waived intent, a plan `execute` materializes, or a
  legacy design read in place.

`[design.md]` is a legacy-only value. Readers accept it on an existing artifact, and no writer sets it. A list with two
entries, a reference to a missing file, or a malformed reference is an invalid header. `decompose` returns an artifact
with an invalid header to its owner, and `gate` reports it.

An artifact's approval is an `approve` row in `state.tsv`. The row is bound to the artifact's content by its `text=`
hash ([flow-state.md](../../execute/references/flow-approval-and-audit.md#approval-and-verification)), and it is written
only through the [approval guard](../../execute/references/flow-approval-and-audit.md#the-approval-guard). The
`approve spec.md` row is what `skills/decompose/SKILL.md` Step 0 reads for an approved spec. An `approve plan.md` row
records the go-ahead to execute the plan. `decompose` writes it when the user answers yes to the execution question.
That yes also confirms the plan's standing orders, so right after it `decompose` writes one `order <n>` row with
evidence `auto` for each line of the plan's `## Standing orders` section ([save-and-stage.md](save-and-stage.md) gives
the call). When `execute` materializes a session plan, it verifies the user's yes covers that exact plan. Invoking
`execute` alone gives no approval. Require the same guarded decision for an unapproved repository plan outside
[direct intake](../../execute/references/mode-procedures.md#approval-decision-table). `execute` never writes an
`approve plan.md` row for a plan with no `### Task` entry. It refuses such a plan and routes to `decompose`. An intent's
approval is the user's yes to the one approval question `intent` asks. The yes is recorded as an `approve intent.md`
row, like the others. No spec work starts without it. The middle path's `brief.md` is a chain artifact too. It is hashed
and approved like an intent: the user's yes to its one approval question is an `approve brief.md` row. Rewriting
approved text makes the approval read `stale`. Intent, spec and brief changes require fresh approval. For a plan, verify
[review corrections](coverage-check.md#review-corrections) against the approved version, then follow
[readiness and approval rules](../../execute/references/flow-approval-and-audit.md). A successful comparison preserves
the original go-ahead without approving the edited text.

Record these facts as `note` rows in `state.tsv` without editing approved text.

- a slice's issue link, `note slice-S<n>`
- a lane's merge, `note lane-S<n>`
- a coverage re-check result, `note coverage`
- a policy version stamp, `note policy`

[flow-state.md](../../execute/references/flow-state.md#events) gives each row's evidence.

## Challenge record

Each artifact's `challenge` row records review of that artifact's own scope, independently. Intent reviews direction,
spec reviews the solution, and plan reviews the written task graph.

**Execution rule.** A challenge pass earns `ok` only when the skill completed the required discussion for this artifact
and scope in an identifiable session. Intent and plan findings must be resolved or explicitly accepted. Spec can retain
optional implementation follow-ups under [solution questions](../../spec/references/draft.md#solution-questions). A plan
pass that questions every area of the written plan in this session and leaves no decision for the user also completes
the discussion, when the reply shows what settled each area. Its record reads `<date>, 0 rounds asked` and carries those
findings as resolutions with their sources.

None of these alone earns `ok`:

- A read of the challenge skill.
- A mention of the challenge skill.
- Acceptance of a recommendation list.
- Approval of scope.
- The author's private risk assessment.

Real answers from an earlier round, or from an earlier session on the same artifact scope, carry forward. Never
fabricate execution to skip the skill. Status `declined` records an explicit decline of this artifact's challenge.
Status `pending` means the pass did not run, is pending, or was interrupted. Do not copy a prior artifact's `ok` or
`declined` result into a downstream artifact's record. Preserve settled decisions from the source. Challenge only
questions that the current artifact introduces.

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

The execution reference is never a transcript or session identifier. The entry is present in these cases:

- Status `ok`.
- Status `declined`. The entry states what was declined and what went unexamined.
- A `pending` row after at least one round. The entry states the round asked and the unanswered questions.

A pass never offered has no entry. Record `pending` if the challenge was required but never invoked. The separate `ok`
with evidence `scan=clear` records a Clear spec scan without an interview or entry. Any other `ok` without a record is a
defect. A row alone never proves review, resolves a blocker or authorizes implementation.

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

`intent.md`, `spec.md`, `plan.md`, and `brief.md` may each carry a level-two heading `## Divergences`. It holds the
differences that a later phase found between the approved text and the work. `execute` appends to it at wave boundaries.
`gate` reconciles it. A file gets the heading, at its end, with its first entry. A plan keeps the heading where the plan
template puts it.

An entry is one list item:

    - **<date>, <phase and wave or step>, <target>** — <what differs from the approved text>. Reason: <why>.

`<target>` is the task and field for a plan (`task-7 files`), and the section or criterion for a spec or an intent. A
reconciled entry ends with `Reconciled: <YYYY-MM-DD>.` An entry with no `Reconciled:` ending is open. The open count is
the number of open entries. Each entry also has one `diverge` row in `state.tsv`.

**Never edit the body of an approved artifact to record a divergence.** The approval hash leaves the section out, so an
appended entry leaves the approval `current`
([flow-state.md](../../execute/references/flow-approval-and-audit.md#approval-and-verification)). Open entries are
amendments to the approved text. `execute` passes them to every worker. `gate` folds an entry into the body only after
the user approves the reconciled text in
[Step 5](../../gate/references/branch/branch-workflow.md#step-5-reconcile-divergences), and the user's yes writes the
new approval. Recheck and record [review corrections](coverage-check.md#review-corrections) against the reconciled
version before relying on them. An entry the user keeps stays open.
