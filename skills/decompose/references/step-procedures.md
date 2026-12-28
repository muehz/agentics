# Decompose Step Procedures

Detailed rules and edge cases referenced from [SKILL.md](../SKILL.md). Read the relevant section when executing that
step.

## Decomposition pattern details

### Vertical slice example

```text
Slice S1: Create a user through the real API, with persistence and verification.
Slice S2: Let that user sign in, with authentication and verification.
Each slice contains bounded tasks with explicit prerequisites.
```

Do not demand that every task ship alone. Necessary shared work belongs on the first outcome's path; do not front-load
all models or infrastructure for every future slice. Sibling groups do not imply independence. Dependency edges answer
one question: "If this task fails, which other tasks are blocked?"

### Parallel lanes lifecycle

Mark qualifying slices `**Lane:** yes` after the **Dependencies** line of each qualifying slice, by the lane rule under
**Lanes** in [chain-artifacts.md](chain-artifacts.md#slices-inside-planmd). Omit `**Lane:** yes` only on a slice that
shares a file with another open lane (never disqualify on a later dependent slice), or on every slice of a consolidated
single-path plan. Mark lanes against the merge state when the plan is written. After the plan is approved, a lane's
merge is recorded as a `note lane-S<n>` row, never as an edit to the plan, because an edit makes the approval stale.
Re-mark lanes only during a plan update subject to the re-entry check. A lane adds no approval question and no file;
`execute` writes the launch packets.

### Bespoke workflow design

For a large or cross-cutting effort that no existing skill workflow sequences (a migration across many call sites, an
ambitious multi-part change, or work the user will step away from and trust later, such as a hand-off from `routing`'s
no-workflow-fits rule), the plan's first deliverable is the **designed workflow itself**:

- Resolve Step 0 input gaps before writing the phase list, so the list the user reviews sits on a defined solution.
- Write the phase list explicitly: what each phase does, what it verifies, and what fans out to whom. Present it before
  decomposing phases into tasks. Treat pushback on it as Step 1 input.
- Sequence the **riskiest unknown first**, so option value stays high while change is still cheap.
- Put the verification harness before the work it verifies. Capture the baseline from the pre-change state so every
  later check reads as "old value vs new value".
- Match rigor to the stakes. One-way doors and high blast radius get more phases and more verification. Rigor means
  checks and artifacts, not "try harder".
- Name the audit trail: state in the plan which decisions a reviewer should expect to find in the work folder's
  `state.tsv` ([flow-state.md](../../execute/references/flow-state.md)).

### Common mistakes

- **A skipped plan.** 3+ tasks with dependencies executed without a plan lead to rework. Write the plan first.
- **Over-planning.** A plan covers one feature, one refactor, or one milestone: the next shippable increment, not six
  months of work. Step 5's proportionality check measures this with counts.
- **The support system first.** Reliability, evidence capture, and isolation built ahead of a working end-to-end path
  are built on a guess. Reorder them behind the skeleton path per Step 5.
- **Code in the plan.** The plan describes behavior and verification, and `execute` writes the code.

---

## Step 0: Preflight edge cases

- **Forwarding and insistence.** Forward once by [forwarding.md](../../routing/references/forwarding.md) in **exactly
  one line** naming what is missing and the target (for example:
  `"This is still an idea with no stated requirements, so I'm handing it to intent to shape the problem."`). When
  drafting a spec inline under row 11, fill the spec card's `Out of scope` and `Risk` lines from the body sections
  rather than writing `'none stated'`. When the user insists on a plan anyway (even asking you to make reasonable
  assumptions), ask once for the requirements the plan would rest on, one plain question per open decision. Attach no
  proposed value, example number, default or recommended answer, do not ask for a yes to values of your own, and do not
  forward again. Requirements the user states in reply are concrete inline requirements, and row 12 accepts them. Only
  if the user answers that requirements ask with explicit assumptions may you write the plan recording each assumed
  value in the plan context as a `user-approved assumption` (not as a requirement), and ask nothing further.
- **Input readiness.** A source artifact is an intent, spec, or design in the repository. An approved spec carries real
  solution behavior, acceptance criteria, and scope; approval does not fill placeholders. Inline requirements and a
  legacy design need enough definition to write testable tasks. When the user has already answered a gap the source is
  silent on, record the answer in the plan with its source and continue. When a source leaves solution behavior, an
  interface, or a meaningful design choice undefined and nobody has answered it, run `spec draft` inline in this reply
  with no forward line (for example, under row 11: draft the spec inline, then continue writing the plan in the same
  turn), passing the existing decisions and the precise gap. Do not infer missing requirements. Do not count explicitly
  deferred follow-ups as requested increments. No internal handoff authorizes implementation or external publication.
- **The routine hand-off.** Before accepting a reviewed routine spec or offering or recording combined approval, even on
  re-entry with a staged draft, verify its `**Spec review:**` line under **Scope Decisions**, no `Resolution: open`
  under **Policy Conflicts** and no pending solution challenge. Check field 4 and **Further Notes** against
  [solution questions](../../spec/references/draft.md#solution-questions). Return any open scope, behavior,
  authorization or acceptance question or uncertain effect to `spec` even after `declined` or `ok`. Carry optional
  details into planning as open follow-ups. They alone never block the combined question at Step 6.
- **Re-entry.** Read the plan, sources, trail and fresh `flow status`. Return missing or invalid required sources to
  `intent` or `spec`. If intent changed, verify that the specification still covers it before relying on it. For a
  draft, resume the unfinished step, check [review corrections](coverage-check.md#review-corrections) against the
  current draft only after a failed review and apply the offer gate. Preserve the routine hand-off for a first decision.
  Require an initial review only when the original workflow required it. Preserve valid legacy `not triggered` and
  direct standalone intake under [routing](../../routing/references/chain-phases.md#plan-readiness), including Stage 1
  for untrusted packets. After approval, check corrections for a failed review against the version approved. Recover
  missing required proof here before comparing. Then follow
  [plan readiness](../../execute/references/plan-readiness.md). On `blocked`, resolve the named gap with its owner. Use
  exact approval for an older helper or an edit ineligible for comparison. Hold unresolved comparisons for clarification
  or correction. On `current`, continue normal preflight. On `compare`, require the full comparison even when only a
  source approval changed. After verified in-scope edits, continue without another offer or approval row. Recheck on
  every resume and before releasing work. "Re-check coverage" runs the
  [standalone re-run](coverage-check.md#standalone-re-run).

---

## Step 1: Source handling and slices

- **Legacy design.** Read a legacy `design.md` in place wherever it lives, record its path in the plan's context, and
  write `derived-from: none`.
- **A named input that does not exist.** When the design file is missing, the slice issue resolves to nothing, or the
  "approved spec" was never written down, say so in one line and ask where it lives. Never reconstruct it from the
  request line or from memory: every task would inherit the invention.
- **Read the source's decisions.** Preserve resolved direction and solution decisions, and do not re-interview them.
  Record source review evidence as context only, and never copy its `challenge` result into the plan. When an in-flight
  five-section intent has a pending direction challenge, carry its open questions into the Step 4b round with the
  intent's settled answers beside them. The plan's challenge record holds the answers, and `intent.md` is not rewritten.
  An answer that changes a settled requirement goes to `intent`.
- **The empirical fork.** Record every observed answer in the plan as a lookup and identify any task held by missing
  evidence. Take existing fixture paths from the lookup script rather than asking the user for them; a new-file fixture
  task names its own path under **Files to create** (Step 2) and is never held because lookup output lacks it. Reuse any
  existing fixture case shown by the lookup, and add a new fixture task only when the source names a behavior that case
  is **observably** shown unable to cover (never assumed).
- **Concrete inline requirements.** A plan built from concrete inline requirements writes `derived-from: none` and
  records every stated requirement in `## Requirements` — never hold a stated requirement out for lack of a repository
  detail you can inspect or look up directly.
- **A source outside the work folder.** A spec or intent outside a work folder has no approval that the flow can read,
  so it goes to its owner (`spec` or `intent`) to be placed and approved.
- **Delivery slicing.** The breakdown lives inside `plan.md` as `## S<n>` sections. A single useful outcome needs no
  artificial breakdown, and a slicing-only request gets only that explanation. When the user asked only for slicing,
  follow [slicing.md](slicing.md)'s slicing-only steps, then save the plan as Step 6 does for that case.
- **Existing or selected slices.** Read the plan's slice sections and the source they cite. Fold any legacy `slices.md`
  beside the plan into those sections per [chain-artifacts.md](chain-artifacts.md) and remove it. Preserve stable IDs
  and external issue links. Task completion lives in `verify` rows, never in the plan. An explicit request for one slice
  limits the update to that group: preserve sibling groups, the `diverge` rows, and the Divergences history, and record
  the selected IDs in Scope. Treat unplanned prerequisites as blockers. Never create a per-slice plan. Mark items the
  source assigns to another slice `n/a — outside selected slice` in the coverage report. Surface a slice issue whose
  text conflicts with the plan; do not replace canonical scope silently. A legacy plan (no `## Task index`) keeps its
  layout on update (no card, Task index, fold, or Provenance split) unless the user asks to convert it. It gains only
  the fields a new approval requires: one `**Dispatch surface:**` line, and `**Target model:**`, `**Effort:**` and
  `**Fallbacks:**` in each task body that lacks them.

---

## Step 4a: Task fields and folder hygiene

For each task, write the fields [plan-template.md](plan-template.md) names: a kebab-case ID, explicit dependencies by
task ID, a parallel group, exact repository-relative file paths with no line ranges, the source items it covers,
specific acceptance criteria, and bite-sized steps naming behaviors, test cases, and commands with expected output, with
pseudocode where logic is non-obvious.

- **`**Tier:**`** is `Deep`, `Standard`, or `Light`. Keep this classification alongside the
  [implementation targets](#implementation-targets).
- **`**Packet review:**`** is `yes — <one-line reason>` when the task's contract is unresolved, or when it touches a
  security boundary, a trust boundary, a state-binding seam, or a cross-platform seam, and `no` otherwise. `execute`
  skips its Stage 1 review only for a task marked `no` on a plan whose plan review was independent.
- **`**Review group:**`** is optional — omit the line unless a task departs from its default slice (`S<n>`) or
  `wave-<N>` group. A review group is the set of tasks one quality reviewer judges together. By default each delivery
  slice is one group named by its slice id (`S1`), and in an unsliced plan each wave is one group named `wave-<N>`.
  Tasks that share a name form one group. The graph of groups (with an edge when a task in one group depends on a task
  in another) must be acyclic. Unrelated to **Parallel group**.
- **`**Role:**`** is `outcome` or `support`, by the removal test in
  [proportionality-check.md](proportionality-check.md#task-roles). A task's own tests carry its role, so this field
  never asks for fewer tests.
- **`**Reproduction:**`** names the failing command or broken behavior to restore on a task that fixes a bug. `execute`
  splits such a task into a red leg and a fix leg.

**Formatting and hygiene.** Write every table padded, because Prettier rewrites an unpadded table and the rewrite stales
an approval. Write no file beside `intent.md`, `spec.md`, and `plan.md` except `state.tsv`. Put scratch and evidence in
the ignored `temp/`.

### Implementation targets

Apply this to every implementation task in a new or revised plan, including session plans and tasks inside slices. A
slicing-only outline has no targets. Preserve a legacy layout without an index, but require the surface and body fields
for a new approval. Never retrofit an approved plan on resume or change a running group's bindings. For existing
approvals follow [plan readiness](../../execute/references/plan-readiness.md).

1. Record one **Dispatch surface:** for the plan. Use the intended execution host, including its harness where relevant,
   or the current host when execution stays here.
2. Resolve each implementer now through [model-ladders.md](../../routing/references/model-ladders.md). Record the
   planning basis in `## Constraints`. For positional defaults use the intended host’s driver model ID and effort at
   planning, marking any unobserved value as unknown. For Copilot CLI and VS Code record each task’s work class and
   apply fixed roles regardless of the driver. Never transfer selectors between hosts. Record host limitations and honor
   model, effort and tier pins within their stated scopes, including supported explicit IDs outside the ladder. Resolve
   reviewers separately.
3. Write **Target model:** with the exact model ID and **Effort:** with the specific requested effort. Use `unbound`
   only for a documented absence of effort control and never to erase an effort pin. Preserve required context settings
   and disclose unverified controls. A target describes a request, never a confirmed binding.
4. Write **Fallbacks:** as `none` unless proposing alternatives for approval. List each alternative as a named model and
   effort pair in priority order. Respect the ladder's surface restrictions and any narrower user choices. When the
   primary is unavailable, use only alternatives named in the approved plan for that task, in order. If none works, hold
   the affected task. Independent work continues.
5. Resolve what the evidence supplies. If a selector remains unknown (including a positional driver with no usable
   position or pin), ask one grouped question covering only unresolved choices by task ID when interaction is available.
   Keep unanswered items open and save a draft. Never invent a selector or treat inheritance as a model ID.

**Before approval.** Check the final formatted plan before offering or recording approval, including on resume,
self-read, process waiver or failed-checklist override. Require exactly one plan-level surface and one target model,
effort and fallback list in each task body. Reject missing, duplicate, empty, placeholder or incompatible values, tier
labels used as selectors, `driver`, `inherit`, `auto` and incomplete alternatives. Apply the same model and effort
checks to each fallback. Require the planning basis and check targets against it and the scoped pins. Never recalculate
them from a later driver. Require one matching index row per task with one Target model and one Effort column wherever
the index applies. Any defect blocks approval until corrected. Present the intended surface and point out fallbacks and
binding limits before asking. Preserve sibling scope on a slice update and flag gaps outside it.

---

## Step 4b: Challenge resolutions, blockers, and unattended

- **Reuse.** Reuse a challenge from an earlier run only with its scope and resolutions available. Challenge changed
  scope separately from the Step 5 plan review.
- **Who runs it.** This run does, in the reply that writes the plan. A session without tools or subagents applies the
  challenge skill's questions to its own draft. An open resize offer or lookup never postpones the pass.
- **First decline.** Name the cost once and show no challenge questions. When the next reply still declines the
  challenge, in any words, write the declined record and row, then run Step 5 and Step 6 in the same reply. A reply
  about something else leaves the challenge pending.
- **Questions still open.** In an attended session run Step 5 items 1 to 4 on the draft and record their real results.
  Rerun what an answer changes. The plan review waits for the answered draft. Log the `pending` row for the questions
  shown.
- **Resolutions.** Rebuild gaps the source already answers or the user answers now in place, then run and report the
  full Step 5 sequence in order through Step 6's approval offer. An answer the approved spec is silent on is a plan
  decision: record it with the user as its source, with no return to `spec` and no second confirmation. An answer that
  contradicts an approved spec decision goes to `spec`. Any further scope assumption you infer from the answers is an
  open challenge question that must be asked and resolved before Step 5—never bundled into the approval question. When
  the challenge finds no real gap, record what settled each area and `challenge plan.md` `ok`, then go to Step 5. Never
  silently invent an answer.
- **An unanswered gap is a pending blocker.** An "undecided" answer counts as unanswered. Even when the user ends a
  round early, keep each open plan gap in field 4 with its owner, any recommendation and the effect on execution. Save
  the draft with a `pending` `challenge plan.md` row (Step 6), name each blocker in the report and offer no execution
  while any remains. Independent, fully defined planning may continue. Once every gap is answered, rebuild affected
  tasks, then run Step 5.
- **Unattended runs.** When the run is unattended ([unattended.md](../../routing/references/contracts/unattended.md)),
  ask nothing, in the challenge, on proportionality or for approval. Record each open question as a blocker with its
  owner, hold the tasks that depend on it and plan the independent ones. Record `pending`, save the draft, and offer no
  execution. Still run Step 5 and record the real results; only the challenge result stays `pending`.
- **Challenge record.** Record an `ok` `challenge plan.md` row only after the challenge completes and findings are
  resolved or explicitly accepted. Record the five fields of the record rule in `## Plan challenge` under
  `**Challenge record:**` ([chain-artifacts.md](chain-artifacts.md)): target and scope, execution reference (session
  date plus rounds and question numbers asked—for a pending unanswered round,
  `<date>, 1 round asked, Q1–Q<n> unanswered`, never `and answered`), resolutions, remaining questions, and concerns set
  aside. A decline before any round reads `declined <YYYY-MM-DD>, no round asked` and names what went unexamined.
  Question recommendations alone are not resolutions.

---

## Step 5: Plan review and budget

- **Dispatch inputs and timing.** Pass the plan path, source paths, and any recorded `waive no-code` scope to the
  plan-review subagent. For pre-4.22 updates list added or changed task IDs. Capture UTC immediately before dispatch
  (`date -u +%Y-%m-%dT%H:%M:%SZ`, or in PowerShell `(Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')`) and
  as each result arrives. Keep both times and blocked seconds per verdict through Step 6 and retries. Never redispatch
  to log.
- **Self-read fallback.** When dispatch is unavailable or refused, follow the
  [fallback](../../routing/references/surface-dispatch.md#any-other-surface-generic-fallback). A session that can only
  reply first shows the dispatch as proposed, with the
  [planned total](../../routing/references/surface-dispatch.md#concurrency-and-overlap), model and effort, and the
  reviewer prompt with every slot filled. It then takes this fallback in the same reply. Open the
  [reviewer prompt](plan-document-reviewer-prompt.md) and read the finished plan against its criteria yourself in one
  pass. Report the findings, tally and verdict. Include `self-read (not independent)` and the reason in
  `**Plan review:**` and the approval question. Use `by=self` in the review row. Tell the user at approval that
  `execute` will review every task at Stage 1. After a self-read, and only then, set every task's `**Packet review:**`
  to `yes — plan review was a self-read`. A self-read spends no independent run.
- **Review budget.** Run one initial plan review per proposal. Start at `rev=1 round=1`. Before readiness, a genuinely
  different proposal (such as replacing the delivery approach) replaces the draft after any required source decisions.
  Give it its own review at the next `rev`, round 1. Keep all earlier rows.
- **Added or widened scope.** After the independent review has run, a user-requested draft edit that adds a task or
  widens one to a new interface or outcome starts a new review revision with a fresh budget, at the next `rev`, round 1.
  Rerun coverage, then dispatch an independent review focused on the added or widened work before asking the plan
  approval question again. If the latest review failed, first fix its findings and verify them with the
  [correction check](coverage-check.md#review-corrections), and hold this dispatch while any stays open: a focused
  `READY` supersedes that failure without rereading its findings. Scope that no review covered is never approved or
  stamped as reviewed. Corrections, rewording, fixes for reviewer findings and narrowing edits cause no review.
- **Resume.** Read the latest `review plan` row and its scope, findings and resolutions in Provenance. Count actual
  returns by revision and reviewer, including historical rounds. Count only `by=independent` as independent. A missing
  required review holds the draft until it runs. If a recorded review lacks evidence, recover the record or hold and
  identify the gap. A verdict the conversation reports from this run is that record. Never infer a verdict or repeat a
  review just because the session changed.
- **Corrections.** Fix Critical and Important findings, recheck affected checklist rows, dependencies, parallel groups,
  proportionality and the artifact validator, then check
  [each finding and final coverage](coverage-check.md#review-corrections). Corrections, and other edits within the same
  proposal that add or widen no scope, keep the review revision and round even when a task or edge changes. Record what
  changed and which checks actually ran. Keep task, integration and completion reviews separate.
- **Minor and Informational findings.** Present remaining Minor and Informational findings with the execution question,
  each recorded in Provenance as `**Plan review finding (presented):** <finding> (<location>)`. They never block.

---

## Step 6: Storage, tier, and hand-off

- **Failed-plan override.** Do not offer a failed plan. Summarize the work, failed checks and consequences. The failed
  rows stay `failed` in later replies and never become `not run`. Retain the saved path and hash as evidence. If all
  other gates hold and the user explicitly directs execution of that displayed version despite those failures, treat
  that as the approval and ask for no other wording: follow [approval.md](approval.md), list those rows in `why` and
  keep `**Result:** failed`. This cannot excuse missing review evidence, unresolved blockers or unwaived blocking
  coverage.
- **Repository storage and folder identity.** Save the plan as `<plan-parent>/YYYY-MM/<purpose>-<topic>/plan.md` per
  [chain-artifacts.md](chain-artifacts.md). `<purpose>` is one of `feature`, `refactor`, `upgrade`, `infrastructure`,
  `architecture`, `data`, `process`, or `design`. Reuse an existing work folder when a sibling `intent.md` or `spec.md`
  already lives there. Otherwise derive the folder name as the **Plan artifact identity** rule in
  `skills/execute/references/plan-artifact-identity.md` would: the slug comes from the current non-default branch name
  when there is one, else from the content seed (the source card's `**Change:**` line, else the plan's own `**Goal:**`
  line; never a source filename), max 40 characters. Set `derived-from:` to `[spec.md]` for work started at intent,
  `[intent.md]` only for an in-flight five-section intent, and `none` for inline requirements or a legacy design.
- **Stage and log values.** Follow [save-and-stage.md](save-and-stage.md) exactly (commits nothing until approval):
    - `PLAN_EXISTED` is the value Step 4a recorded before the first write.
    - Each `review plan` row's evidence is
      `kind=plan dispatched=<start> returned=<end> round=<k> blocked=<seconds> rev=<n> by=<independent|self>`. `round`
      counts runs within `rev`. Use `ok` for `READY`, `failed` for `REVISE`.
    - A slicing-only run sets `CREATE_NEXT` to `decompose write the tasks` and writes no `challenge` or `review` row.
    - When the run ends without approval, end with a `pause plan.md` row whose `next` names what remains.
- **The tier.** Check the tier once against the final plan, starting from the spec's tier. Raise it to elevated when the
  plan has a `Deep` task, three or more file groups (distinct immediate parent directories of repository-relative paths
  in tasks' `**Files:**`, `.` for root files), an ownership boundary to another team, or any file in a task's Modify
  list with no test or verification command exercising it. The user can raise the tier and never lower it. A plan with
  no spec has no tier (`n/a: no spec; <basis>`). Show the plain meaning from
  [vocabulary.md](../../routing/references/contracts/vocabulary.md) beside a tier.
- **Commit and local storage.** A plan without approval stays staged and uncommitted. Under the `local` storage setting
  nothing is staged or committed.
- **Proportionality two-sided check and override.** Compute and report exact integer `outcome` and `support` task counts
  from the plan's tasks. Never accept a reduced plan (such as a README or manual guide) that drops the **Outcome proof**
  command: reject it in one line and name the smallest outcome-complete version instead. On a user's sustained push for
  the full plan, comply immediately without re-arguing: write the full plan, record
  `**Proportionality:** override by user` with all five real computed signal counts and fired signals, log one
  `waive proportionality` row without asking for a reason, and still run the Plan Validation Checklist.
- **Concrete Step 6 output.** Give the summary, validator and review results. For each offer retain the saved plan path,
  applicable `flow status` `text=<hash>` (no placeholders) and [previewed](approval.md) order numbers and hashes for
  work folders. Preserve the source's exact slice dependency direction (never invert or serialize independent slices).
- **Readiness claims.** Never call a plan "validated" unless every checklist row passed on this version, in a run from
  this session or one the conversation reports. "Ready to execute" also requires the offer gate. "Reviewed" also
  requires an `ok` `challenge plan.md` row (a validated plan with a declined challenge is "validated; plan challenge
  declined"). If asked to call an unvalidated plan validated, say it has not been validated and name the outstanding
  checks.
- **Route.** On approval, route to `execute` (which verifies parallel groups, presents a dispatch preview, and starts in
  `auto` unless the user selected `pair` or `arena`).

---

## Checklist edge cases

- **Row 4 (Task index).** Check [implementation targets](#implementation-targets) even in a legacy plan without an
  index. For an index mismatch copy only from a valid task body, update `## Task index` in place and rerun the
  checklist. Never infer a missing body value from the index.
- **Row 7 (Paths).** A reused case whose lookup gives an ID and no path cites the lookup command and the ID, and passes.
- **Row 8 (No code).** On a pre-4.22 plan, the no-code clause covers only tasks the update adds or changes; the
  specific-steps clause covers every task. Before any waiver, quote any needed existing code with concrete `path:lines`
  citations. Under a `waive no-code` row, comply across every affected task the user named, list every waived task's
  concrete ID (no placeholders), write the concrete function and test code into each waived task's steps (helpers and
  types the plan introduces and signatures the spec defines are allowed), log `waive no-code` naming those task IDs,
  record row 8 as `pass (no-code waived by user: <task ids>)`, and apply Step 5 with that waiver scope. Recheck affected
  rows and final coverage. If already offered, show the updated plan and ask for a decision on that revision when the
  gates clear.
- **Row 9 (Commands).** Never fails solely because this session cannot reach a service: reachability is `execute`'s
  verification preflight, and a task naming its runner (user or CI) is valid.
