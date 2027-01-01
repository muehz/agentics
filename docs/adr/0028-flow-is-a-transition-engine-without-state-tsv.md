# Flow is a transition engine without state.tsv

This record replaces the append-only `state.tsv` event log and the seven-argument `agx flow log` contract with a
five-verb deterministic transition engine backed by clone-local approved snapshots, Git branch configuration, `plan.md`
(or `brief.md`) task checkboxes, and Go-generated updates for native harness plan trackers. It supersedes
[0017](0017-flow-state-v2.md) except for the retained storage, formatting, slice-ownership, and session-scoped budget
rules listed under [Existing records](#existing-records); replaces the flow contract in
[0012](0012-flow-state-is-a-verb-on-the-hook-binary.md) while keeping `flow` as a verb on the `agx` Go binary; and
amends [0008](0008-every-intent-gets-an-approved-spec.md), [0009](0009-size-decides-only-the-small-fix-path.md),
[0013](0013-proportional-delivery-paths.md), [0014](0014-approval-and-pushback.md),
[0015](0015-ownership-and-forwarding.md), [0016](0016-git-write-ownership.md),
[0019](0019-output-and-skill-structure.md), [0020](0020-environment-and-platform.md),
[0021](0021-delegation-and-severity.md), and [0023](0023-agx-is-the-agentics-command-line-tool.md).

## Decision

### No new `state.tsv` files and no replacement event log

Agentics no longer writes or reads `state.tsv`, `<work-root>/unassigned/state.tsv`, `ledger.tsv`, or `closed.tsv`, and
does not replace them with a JSON event log, Git commit trailers, Git tags, Git notes, custom Git refs, or an embedded
SQLite database.

The following flow capabilities are retired:

- Seven-argument `agx flow log`, its 27 event kinds, its nine-column evidence and cell grammars, and the 42 `waive`
  operand heads.
- `flow where`, `flow bind`, `flow path`, `flow audit`, `--metrics`, review-latency tracking, persistent review-round
  and retry counters, persistent finding-waiver ledgers, and `plan-readiness` comparison.
- Mechanical commit-by-commit `controller audit` and `patch-id` commit accounting.
- Small-fix persistence (`execute fix` stays a lightweight fast path and writes zero flow state).
- The `state.tsv merge=union` entry in `.gitattributes`.

Historical `state.tsv` files already committed in archived work folders remain untouched history. Active work switches
cleanly with no dual-reader compatibility shim ([Charter §12](../CHARTER.md#12-no-backwards-compatibility-shims)).

### Clone-local approved snapshots and Git branch config

Only the decisions that cannot be reconstructed from Git and workspace artifacts are stored locally, under the named Git
common-directory exception (shared by all worktrees of the clone and never committed):

```text
<git-common-dir>/agentics/approved/<work-folder>/{intent,spec,brief,plan}.md
<git-common-dir>/agentics/locks/
git config branch.<name>.agentics-flow "<work-folder>[#S1[,S2...]]"
```

`<work-folder>` is always the full repository-relative logical folder path (for example,
`docs/specs/2026-12/refactor-flow-progress-tracking` or `plans/2026-12/feature-x`), so equal slugs across months or
custom work roots cannot collide.

- **Committed never means approved.** Agents commit frequently, so presence in Git history confers no approval.
- **Content-checked approvals (`intent.md`, `spec.md`, `brief.md`).** An artifact is approved iff its snapshot exists
  under `approved/<work-folder>/` and matches the current file after normalization: LF line endings, trailing spaces and
  tabs stripped per line, trailing blank lines dropped, ending in one LF. For `brief.md` only, its single canonical task
  status line and `## Divergences` section are excluded from comparison so execution progress and divergences do not
  stale brief approval. For `intent.md` and `spec.md`, the entire file is compared. If computing exact line deltas
  exceeds the comparison budget, the receipt labels the counts as upper bounds. The approval decision still compares all
  normalized bytes. The saved text supports `git diff --no-index` even for uncommitted or `local`-storage files.
- **First-approval-only for `plan.md`.** Approving `plan.md` saves a snapshot once. Presence of `approved/.../plan.md`
  marks first approval complete; its content is never compared again, so checking task boxes, adding notes, or adjusting
  plan details never stales plan approval.
- **Intent-to-spec invalidation and cleanup without metadata files.**
    - `approve spec` refuses unless `intent.md`, when present (or previously approved), exists and matches its approved
      snapshot.
    - Any approval, replacement, initial introduction, or `--undo` of `intent.md` first atomically renames any existing
      `approved/.../spec.md` to `spec.superseded.md` before writing or deleting the `intent.md` snapshot—except when
      re-approving `intent.md` whose normalized text already equals its current snapshot (idempotent no-op). Repeated
      supersessions overwrite `spec.superseded.md` atomically. `spec.superseded.md` is never treated as a valid
      approval; it exists only for diffing. A crash between rename and write leaves the flow blocked (fail-closed).
    - `enter decompose` deletes a leftover `approved/<work-folder>/plan.md` only when `plan.md` does not exist on disk
      and no other branch is bound to `<work-folder>`; otherwise a missing `plan.md` blocks so a sibling worktree cannot
      delete shared plan approval. A `gate` discard removes the current branch's binding and deletes
      `approved/<work-folder>/` only when no other branch remains bound to `<work-folder>`, preventing both accidental
      sibling invalidation and stale plan reuse on a discarded folder name.
    - All validation and snapshot mutations for a logical folder are serialized under a cross-platform lockfile in
      `<git-common-dir>/agentics/locks/` so concurrent worktrees cannot race.
- **Branch and slice binding.** `git config branch.<name>.agentics-flow` binds a feature branch to its full logical work
  folder and optional comma-separated slice IDs (`#S1` or `#S1,S2`). Worktrees share it, `git branch -m` carries it, and
  `git branch -D` removes it. `enter` refuses to silently rebind a branch already bound to a different folder, rejects
  invalid or retired slice IDs, and guards against conflicting active slice bindings copied by `git branch -c`. `close`
  removes only the current branch's binding and leaves sibling lane bindings intact.
- **Fresh clones and second machines.** Approvals and branch bindings are clone-local and do not travel via Git. On a
  fresh clone, committed `plan.md` (or `brief.md`) checkboxes immediately restore task progress; `local`-only planning
  files do not travel via Git and must be transferred or recreated separately. Passing `<folder>` to `enter` writes the
  branch binding before evaluating preconditions (refusing only on the default branch, detached `HEAD`, a conflicting
  existing binding, or a slice collision), so a blocked `enter` still binds the branch. The user then explicitly reviews
  and re-confirms the existing artifacts once in a single batch (`agx flow approve intent spec plan`).
- **Storage setting retained (`committed` and `local`).** The `committed` / `local` storage setting and its resolution
  order from [0017](0017-flow-state-v2.md) remain in force (`agentics.flowStorage` Git config, then `FLOW_STORAGE`, then
  `committed`; existing flows resolve in whichever store holds them; a folder present in both stores fails closed).
  Under `local`, planning files live at `<git-common-dir>/agentics/work/<work-folder>/`, zero Agentics files are staged
  or committed, and `agx flow done` serializes writes to the shared `plan.md` under the folder lock.

### Four distinct delivery paths

Every change follows one of four unambiguous paths:

1. **Full chain** (`intent.md` or `spec.md` exists, including when an outgrown `brief.md` was retained beside either
   file): requires approved `intent.md` (when `intent.md` exists or has a snapshot), approved `spec.md`, first-approved
   `plan.md` with at least one executable task, execution, and `gate`. Full-chain rules take precedence over any
   retained `brief.md` (and any `brief.md` snapshot), which transition checks ignore.
2. **Brief middle path** (`brief.md` exists with no `intent.md` and no `spec.md`; eligible per
   [0013](0013-proportional-delivery-paths.md) only for a one-task change that fails _only_ the small-fix size signal
   and fires zero elevated-tier signals): requires approved `brief.md` (one independent review, one approval), ticking
   its single canonical task status checkbox via `agx flow done`, and `gate`.
3. **Standalone plan** (`plan.md` authored from concrete inline requirements with `derived-from: none` and no
   `intent.md`, `spec.md`, `brief.md`, or upstream snapshots): requires first-approved `plan.md` with at least one
   executable task, execution, and `gate`.
4. **Small fix (`execute fix`) — state-free:** qualifies under the five small-fix signals of
   [0009](0009-size-decides-only-the-small-fix-path.md) and [0013](0013-proportional-delivery-paths.md), writes zero
   snapshots, zero branch bindings, and zero work folders. When `gate` runs on an unbound branch, it first checks
   whether `<compare>...HEAD` or the working tree touches an existing work folder (such as a fresh clone of full-chain
   or brief work) and requires binding and recovering that folder before applying the small-fix exception. Only when no
   existing work folder applies does `gate` re-measure the five small-fix signals against `<compare>...HEAD` without
   calling `agx flow enter gate`; if any signal fails, `gate` blocks and directs the user to bind the work folder or
   enter the chain.

### Five-verb deterministic transition engine

`agx flow` computes the active phase dynamically on every call and never persists an editable `next` field. Because
repository work-root overrides live as prose in `AGENTS.md` or `CLAUDE.md`, `enter` accepts the full repository-relative
folder path once and stores it in `branch.<name>.agentics-flow`, removing the need to prefix later commands with
`FLOW_WORK_ROOT`.

```text
agx flow [--for <tool>]                                               # Read-only status, progress, Next: <phase>
agx flow enter <phase> [folder] [--slice S1[,S2]] [--for <tool>]      # Stage guardrail + bind; exit 0 go, 3 blocked
agx flow approve <intent|spec|plan|brief>... [--undo]                 # Record or withdraw approval in chain order
agx flow done <task-id> [--undo] [--for <tool>]                       # Flip task box + print tracker update
agx flow close                                                        # Unset current branch binding
```

Every chain skill calls `agx flow enter <phase>` as its stage-boundary guardrail (except `gate` on a state-free small
fix):

| `enter` phase | Precondition enforced by Go                                                                                                                                                                                                                                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `intent`      | On a feature branch (not the default branch or detached `HEAD`).                                                                                                                                                                                                                                                                                                                     |
| `spec`        | `intent.md` exists and matches its approved snapshot (or no `intent.md` and no `intent.md` snapshot exists for spec-first work).                                                                                                                                                                                                                                                     |
| `decompose`   | Full chain: `spec.md` exists and matches its approved snapshot, and if `intent.md` exists or has a snapshot, `intent.md` also exists and matches its snapshot. Standalone plan intake (concrete inline requirements with `derived-from: none` and no `intent.md`, `spec.md`, `brief.md`, or upstream snapshots): no upstream spec required. Missing referenced upstream files block. |
| `execute`     | Brief path: `brief.md` matches its approved snapshot and has one task status line. Full chain: `intent.md` (if present/snapshotted) and `spec.md` exist and match, plus `plan.md` exists with first approval and `>=1` in-scope task. Standalone: first-approved `plan.md` with `>=1` task.                                                                                          |
| `gate`        | All `execute` preconditions hold, **and** every in-scope task status box (`plan.md` for the bound slice(s) or whole plan, or `brief.md`'s single task box) is ticked `[x]`. Empty and slicing-only plans are refused.                                                                                                                                                                |

- A missing file with an approved snapshot blocks operations that require the file. Deleting an approved upstream file
  cannot bypass its check. When no sibling branch is bound, `enter decompose` removes a leftover `plan.md` snapshot.
  Full-chain work ignores a retained `brief.md` snapshot.
- On exit `3` (blocked), `agx` names the exact unmet precondition, line deltas, a ready-to-run `git diff --no-index`
  command when an artifact drifted, and which skill to run next.
- `agx flow approve` validates targets in chain order and prints a visible receipt (for example,
  `approved: spec.md (212 lines, +4 -1 since last approval)`) that the skill relays to the user. When `approve spec`
  succeeds while `approved/.../plan.md` already exists, the receipt also states:
  `plan approval retained; run "agx flow approve plan --undo" if tasks must change`.
- Multi-target `agx flow approve` (such as `approve intent spec plan` or `approve intent spec`) is reserved for
  fresh-clone re-confirmation of explicitly presented existing artifacts and for `gate` reconciliation that updates both
  `intent.md` and `spec.md`; normal workflow skills ask and approve one stage at a time.
- Because `gate` verdicts are not stored, a completed flow prints `Next: gate (or finish the PR if gate already passed)`
  until `agx flow close` or branch deletion removes the binding.
- `agx flow` warns when the working tree is dirty and unticked tasks remain, so mid-task interruptions stay visible.

### Validate what the operation needs

One policy governs phase entry and approval. Requiring a valid checklist to revise its sources can prevent the very
repair that would make it valid. The binding, path, lock and collision checks still apply throughout.

- An explicit slice selection needs a live plan. New selections require a valid checklist. Repeating the existing
  selection during repair still checks the headings.
- On an existing binding, entering `intent`, `spec` or `decompose` and approving only `intent` and/or `spec` check the
  required upstream approvals. If a sliced plan is present, its bound headings must be unique and active. Missing or
  malformed tasks do not prevent the owner from repairing the plan.
- With the plan missing, status preserves the bound scope and reports the missing file. The owner can reapprove sources
  and return to planning without closing the binding. A retained brief cannot take the missing plan's place.
- Plan and brief approvals, execution, completion and Gate require their checklist. A missing required file blocks with
  exit 3. A malformed checklist or invalid slice fails with exit 2. A mixed approval batch must satisfy every target
  before writing any snapshot. Withdrawal remains possible during repair.

Dependency validation uses an explicit stack. It visits dependencies in declaration order, so the first reported error
is stable and dependency depth does not determine the call stack depth.

### Strictly sequential full-chain approvals

Full-chain work runs strictly in order: `intent -> spec -> decompose -> execute -> gate` (three explicit approvals for
intent-started full-chain work, or two for spec-first work). Routine-tier combined approval of `spec.md` and `plan.md`
is retired; `decompose` never starts against an unapproved `spec.md`. The routine/elevated risk tier remains in force
for `brief.md` eligibility and elevated-signal scrutiny, but no longer alters approval sequencing.

### Plan checkboxes and first-class native harness tracking

Cross-session and cross-harness task progress lives in `plan.md` (or `brief.md` on the middle path), while native
harness trackers drive live in-session progress:

- **Canonical checkbox syntax.** Each `### Task` section in `plan.md` holds one status line directly under its heading:
  `- [ ] Complete <task-id>` (and `brief.md` holds `- [ ] Complete brief` or `- [ ] Complete <task-id>` under
  `## Task`). Acceptance criteria switch from `- [ ]` to plain `- ` bullets so humans and floor models cannot confuse
  criteria with task completion. The Go parser ignores fenced code blocks and counts only the canonical task status
  line, so older plans with checkbox criteria still parse; `agx flow enter execute` inserts unticked status lines when a
  legacy or standalone plan lacks them. Central checkbox tables are forbidden because adjacent lines conflict across
  parallel lanes.
- **Dropped tasks.** A task explicitly dropped by the user is closed without falsely ticking it by removing its
  `### Task` section (and its `## Task index` row) and recording the drop and reason under `## Divergences`.
- **No workflow-step clutter.** Native todo lists track the work's tasks, not internal routing or skill process steps
  (`Step 1 — Check for Agentics-Native Workflows`, checklist rows, and similar ceremony are removed from native lists).
- **Surface quirks live in Go via `--for <tool>`, with runtime capability detection.** Always feature-detect the host's
  available task tool at run time and fall back to the plain checklist when no native tracker is present. Supported
  `--for <tool>` targets are `sql`, `tasks`, `update_plan`, `update_steps`, and the default plain checklist:
    - `sql` (Copilot CLI; VS Code only when live `sql` is detected): Go emits ready-to-paste, plan-scoped SQL for
      `todos` and `todo_deps` that reconciles both `done` and reopened `pending` rows without touching other plans in
      the same session, alongside refreshing the host-provided session plan file. When Copilot exposes `update_todo`
      instead of `sql`, use `update_todo` from the plain checklist. The previous Copilot fleet exception (treating SQL
      as the board of record) is retired so `plan.md` stays the single canonical truth everywhere.
    - `tasks` (Claude Code `TaskCreate`/`TaskUpdate`/`TaskList`, or `TodoWrite` fallback): incremental updates matched
      by `[<task-id>]` via `TaskList`, falling back to whole-list `TodoWrite` or the plain checklist when task tools are
      absent.
    - `update_plan` (Codex): compact task list honoring the single-`in_progress` constraint (additional running tasks
      carry a `(running)` suffix).
    - `update_steps` (Antigravity): one row per task up to 12 tasks (matching the tool's 12-item schema cap); above 12,
      a chosen presentation policy folds output into `Done (N)`, up to 10 active or ready tasks, and `Later (M)`.
- **One-way reconciliation (active task artifact -> native tracker) and completion timing.**
    - On `enter execute --for <tool>`, the controller hydrates and reconciles the native tracker from the active task
      artifact (`plan.md`, or `brief.md` on the middle path), moving items to `done` or back to `pending` as needed;
      native state never overwrites the artifact.
    - Active `in_progress` status is the agent's live overlay on top of printed output.
    - The controller runs `agx flow done <task-id> --for <tool>` **only after** required controller verification and
      review-group quality review clear (or an explicitly waived review)—never on raw implementer `DONE`, and never by
      amending an existing task commit. Immediately apply the printed tracker update; if a task is later rejected by
      review, `gate`, or `triage`, immediately run `agx flow done <task-id> --undo --for <tool>` and update the tracker.
    - Under `committed` storage, the controller commits updated checkboxes in the active task artifact (`plan.md` or
      `brief.md`) in an artifact-only commit at the review-group or wave boundary (and before handoff), so committed
      progress survives a fresh clone on both full-chain and brief paths. Under `local` storage, neither file is staged
      or committed.
    - On resume in any session or harness, `enter execute --for <tool>` repairs any drift.

### Divergences, parallel lanes, and gate reconciliation

- **During `execute`:** Implementation divergences are appended to `## Divergences` in `plan.md` (or `brief.md` on the
  middle path), which never stales approval. Because `plan.md` is editable after first approval, `brief.md`'s
  `## Divergences` section is excluded from approval comparison, and `ledger.tsv` is retired, editable notes in
  `plan.md` or `brief.md` (`## Standing orders`, `## Divergences`) never grant new permissions, waive checks, or
  suppress review findings on their own; any standing order or user-authorized rule divergence loaded from `plan.md` or
  `brief.md` requires current-session confirmation before use.
- **Parallel lanes (`#S<n>`):** Slice-scoped execution, `done`, and `gate` check only the bound slice's tasks and traced
  spec criteria. A slice-bound branch **never** edits `spec.md` or writes `divergences.md` at `gate`, so sibling lanes
  sharing `<git-common-dir>/agentics/approved/<work-folder>/` never invalidate each other's spec snapshot. Lane
  divergences stay open in `plan.md`; the home session owns the final integration review and the single spec
  reconciliation once all lanes merge.
- **During `gate` (single-branch or home session):**
    - **Scope boundary:** Direct return to `Next: gate` after re-approving `spec.md` (or `brief.md`) applies **only**
      when reconciling the document to match behavior already implemented and verified. Any genuinely new or unbuilt
      requirement routes back to `decompose` (adding unticked tasks) or `agx flow done <task-id> --undo`, which
      automatically moves `Next:` back to `execute`.
    - **Preview, review, and re-approval:** `gate` previews proposed `spec.md` (or `brief.md`) edits before writing (or
      restores the exact original bytes on decline so a declined edit never leaves a stale snapshot). When a
      reconciliation edit changes reviewed behavioral scope or interfaces, `gate` runs one independent spec review (or
      labeled self-read on hosts without subagents) before asking for re-approval, preserving
      [0008](0008-every-intent-gets-an-approved-spec.md) and [0014](0014-approval-and-pushback.md). On yes,
      `agx flow approve spec` (or `approve brief`, or `approve intent spec` if a divergence also changed `intent.md`)
      updates the snapshot while preserving `approved/.../plan.md` and ticked task boxes, returning directly to
      `Next: gate`.
    - **Fallback `divergences.md`:** If the user declines editing `spec.md` (or `brief.md`), or reconciliation cannot
      run, `gate` leaves the approved file unchanged and writes a sibling `divergences.md` in the work folder so future
      agents cannot miss how the shipped code diverged from the spec. `divergences.md` joins the allowed root files in
      `chain-artifacts.md` and `gate` tidy (only the home session writes it for sliced work), downstream readers consult
      it whenever present, entries are retired once folded into `spec.md`, and `divergences.md` never clears an
      independently stale approval.
- **Gate verification and red-commit evidence:** `gate branch` evaluates the actual branch via tests,
  `/agentics:review axes` (Standards, Spec, Security), red-commit inspection from Git history, and `agx flow enter gate`
  before proposing a destination. When a pre-commit hook rejects a bug fix's failing-test commit (as
  [0016](0016-git-write-ownership.md) allows), the failing command, exit status, and output excerpt are recorded in the
  fix commit body and PR verification section, where `gate` reads them in place of `state.tsv` (including on state-free
  small fixes). Waivers and exceptions appear directly in the gate report and PR body (keeping workflow-only waivers out
  of PR bodies per [0019](0019-output-and-skill-structure.md)).

### Hooks remain safety-only; `SessionStart` adds one flow line

`command-guardian`, `release-guardian`, and `secrets-guardian` remain unchanged and decoupled from `internal/flow`. No
`PreToolUse` hook intercepts `agx flow approve` or blocks `Edit`/`Write` in this version. The existing `SessionStart`
callback adds one optional orientation line when the current branch has an unambiguous bound flow (for example,
`Flow: csv-export · execute · 3/7 · next task-4`). In Claude Code and Codex configs, `SessionStart` matches `startup`
only (so the hint displays on fresh session start, not resume) and fails open if flow lookup cannot run.

The optional hint has a [per-invocation input budget](../../hooks/REFERENCE.md#flow-cli). Git metadata, live files and
saved snapshots share it. On exhaustion, startup omits the entire flow line and keeps the launcher hint. It never
reports progress from a truncated document. Explicit commands remain available for larger plans.

## Why

Across all 14 committed `docs/specs/**/state.tsv` files at revision `24360cb0` (3,721 data rows total), 64.4% (2,397
rows) were `verify` and `review` bookkeeping rows, only 2.8% (103 rows) recorded approvals, revocations, or branch
bindings, and none of the 14 committed plans contained a single checked box. Maintaining that append-only audit log
required 81 Go files (32 non-test, 8,928 lines) and roughly 166 KB across the seven flow and projection skill references
teaching floor models a complex 7-argument CLI schema, hash guards, and six-statement SQL instantiation.

In interactive sessions ([Charter §15](../CHARTER.md#15-interactive-sessions-are-the-product-boundary)), the
deterministic code layer should absorb workflow-transition and projection complexity instead of pushing it into LLM
prompts. Storing only clone-local approved snapshots and branch bindings while putting durable task progress in
`plan.md` checkboxes keeps `hooks/go` zero-dependency (`area-go-require`), eliminates new `state.tsv` files from every
repository, makes native harness tracking first-class ([Charter §14](../CHARTER.md#14-use-the-harness-dont-fight-it)),
and lets floor models ([Charter §17](../CHARTER.md#17-write-for-the-floor-model-escalate-for-review)) follow five
obvious commands.

## Existing records

During implementation, affected earlier records receive amendment banners citing this record.

- [0008](0008-every-intent-gets-an-approved-spec.md): amended — routine-tier combined approval of `spec.md` and
  `plan.md` is retired; every full-chain `spec.md` is approved before `decompose` starts. Intent approval, mandatory
  independent spec review, and risk-tier signals stay.
- [0009](0009-size-decides-only-the-small-fix-path.md): amended — small fixes write no `state.tsv` rows; on an unbound
  branch with no existing work folder to recover, `gate branch` re-measures the five small-fix signals against
  `<compare>...HEAD` instead of requiring a `skip chain` row, and blocks if any signal fails.
- [0012](0012-flow-state-is-a-verb-on-the-hook-binary.md): amended — `flow` remains a verb on the `agx` Go binary using
  only the standard library and Git, while the `state.tsv` format and old command list are replaced by the five-verb
  transition engine.
- [0013](0013-proportional-delivery-paths.md): amended — `brief.md` remains the single-approval middle path (with one
  task status checkbox and excluded `## Divergences`) and `execute fix` stays state-free; review-budget counts move from
  persistent `state.tsv` rows to active-session tracking.
- [0014](0014-approval-and-pushback.md): amended — approvals and revocations use `agx flow approve [--undo]` instead of
  `state.tsv` rows; declined-approval rows, persistent cross-session waiver rows, and routine combined-approval wording
  are retired; `gate`'s mandatory independent review on scope-changing spec edits stays.
- [0015](0015-ownership-and-forwarding.md): amended — `execute` no longer writes `mismatch:` repair rows;
  commit-mismatch reconciliation is retired alongside `state.tsv`.
- [0016](0016-git-write-ownership.md): amended — approved chain commits carry no `state.tsv`; the Git metadata storage
  exception now names `<git-common-dir>/agentics/approved/`, `<git-common-dir>/agentics/locks/`, and
  `<git-common-dir>/agentics/work/`; hook-rejected red-commit evidence moves to the fix commit body and PR verification
  section.
- [0017](0017-flow-state-v2.md): superseded, **except** for the rules explicitly carried forward here: the `committed` /
  `local` storage setting (`agentics.flowStorage`, `FLOW_STORAGE`, precedence, existing-store lookup, conflict refusal),
  formatting artifacts before approval, slice-scoped gating and home-session final integration review, and the bounded
  review/retry/re-run limits (two independent runs per spec revision, one initial plan review plus correction checks,
  four-failure / two-worker execute ladder, three-attempt diagnose cap, one automatic gate re-run per outside change
  set), which are now counted within the active session rather than persisted in `state.tsv`.
- [0018](0018-trust-boundaries.md): consistent — validated work-root rules, untrusted-data boundaries, and outbound
  checks remain unchanged; editable `plan.md` notes still cannot grant authorization without current-session consent.
- [0019](0019-output-and-skill-structure.md): amended — skills no longer display or bind a `text=` approval hash; they
  present the artifact directly and relay the `agx flow approve` receipt. Workflow-only waivers stay out of PR bodies.
- [0020](0020-environment-and-platform.md): amended — convention precedence, bounded lookup, and supported
  Bash/PowerShell rules stay; `flow unavailable` stops mutating `execute` runs before edits or dispatch and blocks
  `gate` flow checks until `agx` runs, while read-only orientation reports `flow unavailable: <reason>`.
- [0021](0021-delegation-and-severity.md): amended — reviewer tiers, self-read rules, severity mapping, and concurrency
  limits stay; `escape` rows and their severity-evidence grammar are retired.
- [0023](0023-agx-is-the-agentics-command-line-tool.md): amended — `agx flow` implements the five-verb contract in this
  record rather than [0017](0017-flow-state-v2.md).

## What this costs

**Consent enforcement in v1 remains instruction-backed.** A CLI running with the agent's own shell permissions cannot
cryptographically prove a human replied yes. `agx` deterministically blocks _unapproved_ and _modified_ artifacts, while
asking the user before calling `agx flow approve` rests on skill rules—the same trust boundary as the previous
`agx flow log` CLI.

**No mid-offer edit guard or cross-session decline memory.** Dropping `offer` and `decline` keeps the CLI to five verbs
and zero JSON state, at the cost of not detecting an edit made between displaying an artifact and running `approve`
(such as mishandling "yes, but change X"), and potentially re-asking an approval question if a brand-new session starts
after a prior refusal. `agx flow approve` mitigates the first by printing a visible line-count and delta receipt.

**First-approval-only plans can outlive a revised spec, and standing orders lose local receipts.** If `intent.md` and
`spec.md` are revised and re-approved mid-execution, an existing `approved/.../plan.md` stays approved so the flow can
continue without re-gating routine task edits; `approve spec` prints an explicit reminder to run
`agx flow approve plan --undo` if tasks must change. Because `ledger.tsv` is gone, standing orders and user-authorized
rule divergences in `plan.md` must be confirmed in the current session rather than trusted automatically.

**One extra approval question on routine multi-task work.** Retiring routine combined `spec` + `plan` approval adds one
user confirmation before `decompose` on routine full-chain items; one-task routine changes continue using `brief.md`.

**Intentional loss of historical bookkeeping.** Retiring `state.tsv` drops mechanical commit-by-commit
`controller audit` accounting, `patch-id` ancestry tracking, review-latency metrics, and cross-session retry,
review-budget, and waiver ledgers. `gate` relies on tests, `/agentics:review axes`, Git red-commit checks, and
`agx flow enter gate`.

**No atomic transaction across Markdown and harness tools.** `agx` is a subprocess and cannot invoke a host's native
task tool directly. Synchronization relies on immediate paired updates (`agx flow done --for <tool>` followed by the
printed tracker call) and full reconciliation on `agx flow enter execute`.

**Fresh clones re-confirm once; Codex may prompt on `.git/` writes.** Clone-local snapshots and bindings do not travel
via Git, so a new clone binds the folder and confirms existing artifacts once (and `local`-only planning files do not
travel at all). Under Codex's `:workspace` profile, `.git/` writes happen only at branch binding and approval (~3–4
times per feature, never per task under `committed` storage; under `local` storage, `agx flow done` writes `plan.md`
inside `.git/`).

**Finished flows stay open until closed or branch-deleted.** Without a stored `gate` verdict, `agx flow` continues
showing `Next: gate` until `agx flow close` or `git branch -D`.

## Considered and declined

**Git commit trailers, tags, notes, or custom refs.** Declined. Agents author commits routinely ("committed does not
mean approved"), squash or rebase merges drop or orphan commit metadata, non-squash and foreign repositories retain
bookkeeping permanently, and anyone with push access could forge an approval trailer or ref.

**Embedded SQLite in `agx`.** Declined. Go's standard library has no SQLite driver, adding one violates
`area-go-require` ([ARCHITECTURE.md](../ARCHITECTURE.md#area-boundaries)) and complicates six-platform zero-dependency
builds, and the five-verb transition engine has no relational query workload once Copilot's native SQLite owns live task
tracking.

**Clone-local JSON state file or JSON event log.** Declined. Replacing `state.tsv` with a JSON event log preserves the
exact complexity being removed. Even a small metadata JSON file is unnecessary once approved copies store `intent`,
`spec`, `brief`, and `plan`, `git config` stores branch bindings, and renaming `spec.md` to `spec.superseded.md` binds
spec validity to intent changes crash-safely.

**`PreToolUse` `ask` / `force_ask` approval hook in v1.** Declined for the initial rollout. Codex documents only `allow`
and `deny` (no `ask`), Claude Code's `bypassPermissions` interaction is unverified, Antigravity plugin errors fail open,
and shell permission dialogs risk double-prompting alongside Copilot's native approval UI. Because `agx flow approve` is
a clean command boundary, a live-verified hook experiment can still be layered on later without changing storage or
commands.

**`agx flow offer` and `agx flow decline` verbs.** Declined for the baseline to keep the CLI minimal and zero-JSON; can
be added later if mid-offer edit protection proves necessary in practice.

**Treating `spec.md` approval as superseding `intent.md` checks.** Declined. Editing `intent.md` after `spec.md`
approval changes the work's direction and must block downstream phases until `intent.md` and `spec.md` are aligned and
re-approved.
