# Intent: Replace state.tsv and agx flow with a lightweight transition engine and native progress tracking

- **Change:** Agentics replaces `state.tsv` and the seven-argument `agx flow` event logger with a lightweight
  deterministic transition engine, clone-local approval snapshots, `plan.md` task checkboxes, and first-class native
  harness progress tracking.
- **Why now:** Across existing work folders, `state.tsv` has grown to thousands of dense bookkeeping rows backed by 81
  Go files and roughly 166 KB of flow and projection skill references that burden floor models while duplicating and
  fighting native harness plan trackers.
- **Out of scope:** This work does not change the three safety guards (`command-guardian`, `release-guardian`,
  `secrets-guardian`), add a `PreToolUse` approval or edit-blocking hook, read or modify `.github/evals/holdout/`, edit
  `hooks/SHA256SUMS` or plugin version fields, or rewrite archived `state.tsv` files.
- **Risk:** Switching the Go runtime, skills, conformance rules, and active skill eval banks together has a wide blast
  radius, and retiring `state.tsv` intentionally removes the mechanical commit-by-commit `controller audit`,
  review-latency metrics, and cross-session waiver memory.
- **Source:** The user requested this redesign in the conversation, citing document
  `docs/adr/0028-flow-is-a-transition-engine-without-state-tsv.md`.

## Problem

The current `agx flow` and `state.tsv` subsystem creates high friction for both humans and coding agents across every
phase of the Agentics chain:

- **Bloated event log and Go surface:** At revision `24360cb0`, the 14 committed `docs/specs/**/state.tsv` files hold
  3,721 nine-column data rows—64.4% (2,397 rows) are `verify`/`review` bookkeeping and only 2.8% (103 rows) are
  approval, revocation, or binding rows, while none of the 14 committed plans contains a checked box. Maintaining this
  machinery requires 81 Go files (32 non-test, 8,928 lines) implementing `state.tsv`, `ledger.tsv`, `closed.tsv`,
  patch-id commit accounting, 27 event kinds, 42 `waive` operand heads, and `plan-readiness` comparison.
- **High agent cognitive load:** Agents must remember a seven-argument positional `agx flow log` grammar,
  `--expect-blob` hashes, `--entry` flags, `FLOW_WORK_ROOT` prefixes, separate staging commits, and roughly 166 KB
  across the seven flow and projection references—directly working against floor-model reliability
  ([Charter §17](../../../CHARTER.md#17-write-for-the-floor-model-escalate-for-review)).
- **Unwanted tracking depth:** The system tracks post-approval plan hashes, review latency, persistent retry ladders,
  small-fix records in `unassigned/state.tsv`, and commit-by-commit `controller audit` accounting even though the
  maintainer no longer wants that depth and relies on `gate`'s tests and `/agentics:review axes` for real quality
  checks.
- **Second-class native harness plan tracking:**
  [native-plan-projection.md](../../../../skills/routing/references/native-plan-projection.md) treats native trackers
  as write-only mirrors subordinated to `state.tsv`, clutters user-visible task lists with internal routing and workflow
  process steps, requires floor models to instantiate and execute six-statement SQL for Copilot (while also maintaining
  a separate fleet exception), treats Claude Code's incremental task tools like flat `TodoWrite`, and omits Antigravity's
  `update_steps`.

## Outcome

Agentics provides an interactive, code-backed workflow transition layer with zero new `state.tsv` files and first-class
native harness progress tracking:

- **No new `state.tsv` files in repositories:** New full-chain, middle-path, and small-fix work creates no `state.tsv`
  or `unassigned/state.tsv` and needs no `.gitattributes` TSV union-merge rule; default `committed` storage commits only
  clean planning artifacts (`intent.md`, `spec.md`, `plan.md`, `brief.md`, and fallback `divergences.md` when needed),
  and `local` storage commits zero Agentics files.
- **Deterministic stage guardrails with near-zero agent overhead:** An agent or newcomer can orient and move strictly
  through `intent -> spec -> decompose -> execute -> gate` (plus the single-approval `brief` middle path, standalone
  plans, and state-free small fixes) using five simple commands, with unapproved or modified `intent.md`, `spec.md`, or
  `brief.md` blocked deterministically, first-only `plan.md` approval enforced without post-approval hash nagging, and a
  one-line `SessionStart` orientation hint on startup.
- **Portable cross-session resume paired with clean native trackers:** Resuming a partially executed plan in a new
  session or a different harness restores task progress immediately from `plan.md` (or `brief.md`) checkboxes, keeps the
  active harness's native plan tracker reconciled one-way for completed and reopened tasks without internal process-step
  clutter, and offloads harness-specific syntax to `agx`.
- **Accurate specs after execution divergences:** Execution divergences never stall a running plan, and `gate` ensures
  committed specs match shipped behavior by reconciling spec-affecting divergences back into `spec.md` (with re-review
  on changed scope and one re-approval returning straight to `gate`) or recording an unmistakable sibling
  `divergences.md` fallback.
- **Compact, validated repository:** The old ~166 KB of flow references collapse into one concise flow contract (<8 KB)
  plus a streamlined native-tracker guide; Go runtime, skills, conformance rules, docs, and active skill eval banks
  switch together, pass `npm run plugin:validate` and `npm run test:hooks`, and pass behavioral skill evaluations
  reported in the pull request verification.

## Affected users and systems

- **Interactive users across all supported harnesses** (Claude Code, Copilot CLI, VS Code Copilot, Codex, Antigravity):
  see clean task lists in native plan/todo UIs, a one-line `SessionStart` flow hint on startup, simpler approval
  prompts, and no `state.tsv` churn in commits or pull requests.
- **Floor and frontier coding agents:** call five simple `agx flow` commands instead of memorizing nine-column TSV
  schemas, hashes, or multi-statement SQL templates.
- **Go hook and CLI runtime (`hooks/go/`):** `hooks/go/internal/flow/`, `hooks/go/cmd/hook/` (`main.go` and
  `SessionStart` hint), and `hooks/BUILD-SHA256SUMS`.
- **Shipped skills and documentation (`skills/`, `docs/`, root docs):** `routing`, `intent`, `spec`, `decompose`,
  `execute`, `gate`, `recall`, `triage`, `git`, `gh`, `tdd`, `diagnose`, `hillclimb`, `prototype`, `scaffold`, `review`,
  `CONTEXT.md`, `CONTRIBUTING.md`, `THIRD_PARTY_NOTICES.md`, `docs/ARCHITECTURE.md`, `docs/AISDLC.md`, `docs/guide/`,
  `hooks/README.md`, `hooks/REFERENCE.md`, and [ADR 0028](../../../adr/0028-flow-is-a-transition-engine-without-state-tsv.md)
  (plus amendment banners on affected earlier ADRs).
- **Maintainer conformance, tests, and evals (`.github/tools/`, `.github/evals/skills/`, `.gitattributes`):**
  conformance rules in `.github/tools/src/conformance/domains/skills/`, eval fixtures, and affected active skill eval
  banks and paired subject inputs (13 of 26 active banks currently reference `state.tsv` or `agx flow`, inventoried
  during specification).

## Constraints

- **Go stdlib-only boundary preserved (`area-go-require`):** `hooks/go/go.mod` must remain free of external modules so
  all six platform binaries compile cleanly with zero dependencies.
- **Safety hooks untouched and decoupled:** `command-guardian`, `release-guardian`, and `secrets-guardian` stay
  independent of `internal/flow`; no `PreToolUse` approval or edit-blocking hook is added in this version.
- **Release and holdout boundaries respected:** Pull request changes must not edit `hooks/SHA256SUMS` or the five plugin
  version fields, and agents must never read or modify `.github/evals/holdout/*.md` (any holdout updates remain
  maintainer-owned).
- **Skill evaluation governance ([AGENTS.md](../../../../AGENTS.md)):** Evaluate behavior changes with the in-repo eval
  engine and/or coding tool eval runner and report results in the PR `## Verification`; keep `.github/evals/skills/*.md`
  frozen during skill-improvement iterations, and update affected active banks in the same pull request (or state why a
  bank does not assert the change).
- **No backwards-compatibility shims ([Charter §12](../../../CHARTER.md#12-no-backwards-compatibility-shims)):** Switch
  Go runtime, skills, conformance rules, docs, and active eval banks together without maintaining a dual `state.tsv`
  reader.
- **Skill byte caps and floor-model clarity:** Respect `skill-file-size` (`24,000` B `SKILL.md`, `30,000` B references)
  and `skill-repo-independence` ([AGENTS.md](../../../../AGENTS.md)).
- **Cross-platform reliability:** Snapshot locking, atomic rename/replacement, `git config` binding, and `plan.md` /
  `brief.md` checkbox updates must work identically on Linux, macOS, and Windows (Bash and PowerShell), including
  concurrent worktrees.

## Decisions

Full architectural details are recorded in
[ADR 0028](../../../adr/0028-flow-is-a-transition-engine-without-state-tsv.md). Key settled decisions:

- **Drop `state.tsv` and heavy tracking depth (user):** Eliminate new `state.tsv` files, metrics, persistent
  review-round/retry counters, waiver ledgers, `controller audit` (`gate` covers code/spec/standards/security via tests
  and `/agentics:review axes`), and small-fix state persistence (keeping `execute fix` itself as a lightweight fast
  path).
- **Committed never means approved (user):** Reject git commit presence, commit trailers, and in-file approval markers
  as proof of approval because agents commit routinely.
- **Required approvals and plan policy (user):** Keep required content-checked approval for `intent.md` and `spec.md`
  (and `brief.md`); enforce only first approval of `plan.md` with no post-approval hash re-checking.
- **Cross-session resume and native tracker sync (user; `brief.md` detail from council refinement):** Persist task
  completion via `plan.md` checkboxes paired with mandatory immediate updates to the active harness's native plan
  tracker (and hydration on resume across sessions and harnesses); the council extended the same single-task checkbox
  and excluded `## Divergences` rule to `brief.md` so the middle path tracks completion and divergences cleanly without
  creating a `plan.md`.
- **Interactive deterministic `agx flow` transitions (user accepted recommendation):** Keep `agx flow` as a
  code-backed, interactive stage-boundary transition engine (`agx flow`, `enter`, `approve [--undo]`, `done [--undo]`,
  `close`) backed by clone-local approved snapshots under `<git-common-dir>/agentics/approved/`,
  `git config branch.<name>.agentics-flow`, `--for <tool>` native tracker generation, and a one-line `SessionStart`
  startup hint.
- **Tradeoffs 1–4 accepted (user accepted recommendation):** (1) Retire routine combined `spec` + `plan` approval
  (amending ADR 0008, leaving `brief.md` as the single-approval fast path); (2) accept instruction-backed human consent
  in v1 (no `PreToolUse` approval hook); (3) use single-step `approve` with a visible receipt (no `offer`/`decline` JSON
  sidecar); (4) keep `## Divergences` in `plan.md` (or `brief.md`) during execution.
- **Gate divergence reconciliation (user; `approve brief` parity from council refinement):** Fold spec-affecting
  execution divergences back into `spec.md` (or `brief.md` on the middle path) during `gate` (with independent
  re-review when reviewed scope changes) and re-approve once via `agx flow approve spec` (or `agx flow approve brief`),
  returning directly to `Next: gate`, or write a sibling `divergences.md` fallback when the spec is not updated, so
  committed specs never mislead future agents.
- **Council consensus deliberation (separate from user challenge rounds):** Claude Opus 5.6, GPT 6.3 Astra, and Gemini
  Neon independently reviewed the problem space and converged across three rounds on the five-verb, zero-JSON baseline
  presented to the user, and independently audited ADR 0028 and this intent before presentation.
- **Challenge record:**
  1. Target `intent.md` and [ADR 0028](../../../adr/0028-flow-is-a-transition-engine-without-state-tsv.md), examining
     direction across storage elimination, approval semantics, cross-session resume, native harness tracking,
     deterministic stage transitions, `gate` reconciliation, and hook boundaries.
  2. Executed 2026-12-31, 2 interactive user rounds: Round 1 answered open design questions across 5 turns (plan
     first-approval only, intent/spec approval required, cross-session resume, `gate` via `review axes`, state-free
     small fixes, checkboxes synced to native trackers, committed != approved, interactive `agx flow` transition
     guardrails); Round 2 presented 4 numbered tradeoff items (T1–T4) accepted collectively by the user, followed by the
     user's `gate` divergence reconciliation clarification.
  3. Resolutions: eliminate `state.tsv` and event logging (`user`); clone-local approved snapshots + `git config` branch
     binding (`user accepted recommendation`); required `intent`/`spec` content approvals and first-only `plan` approval
     (`user`); `plan.md` checkboxes paired with native tracker updates (`user`); `brief.md` single-task checkbox,
     comparison exclusions, and `approve brief` parity (`council design refinement`); five-verb `agx flow` CLI with
     `--for <tool>` native tracker generation (`user accepted recommendation`); T1 retire routine combined approval
     (`user accepted recommendation`); T2 instruction-backed consent in v1 with no `PreToolUse` hook
     (`user accepted recommendation`); T3 single-step `approve` with visible receipt and no `offer`/`decline`
     (`user accepted recommendation`); T4 `## Divergences` in `plan.md` during execution (`user accepted recommendation`);
     `gate` reconciles spec divergences into `spec.md` with `divergences.md` fallback (`user`); keep `local` storage and
     state-free `execute fix` (`user`).
  4. Remaining questions: five downstream specification items listed under `## Open questions` (all owned by
     `spec draft`; zero direction blockers).
  5. Concerns weighed and set aside: (a) commit trailers/tags/notes cleaned by squash merge — `resolved-by-answer`
     (`user` confirmed committed != approved; council rejected trailers due to non-squash/foreign repos and spoofing);
     (b) embedding SQLite in `agx` — `resolved-by-answer` (blocked by `area-go-require` and unnecessary once snapshots +
     native Copilot SQLite handle storage and live tracking); (c) `PreToolUse` `ask`/`force_ask` hook in v1 —
     `resolved-by-answer` (T2 accepted; deferred due to cross-host hook protocol gaps); (d) `offer`/`decline` verbs —
     `resolved-by-answer` (T3 accepted; dropped in favor of five verbs, zero JSON, and a visible approval receipt).
- **Next owner (assistant routing judgment):** spec — define the exact `agx flow` CLI, locking, and path-resolution
  contract, the `--for <tool>` native tracker outputs and sync rules, the `plan.md` / `brief.md` checkbox and slice
  parsing contract, the `gate` reconciliation and `divergences.md` workflow, and the complete skill, conformance, doc,
  and active eval-bank migration inventory.

## Open questions

- **Exact `agx flow` CLI, locking, and binding contract** (`downstream`, owner: `spec draft`): Specify exact flags, exit
  codes, stdout/stderr formats (including `SessionStart` hint text, dirty-tree warning, receipt format, and
  `git diff --no-index` quoting), cross-platform lockfile concurrency across worktrees, `git branch -c` slice collision
  detection, `spec.superseded.md` handling, and `committed`/`local` store conflict detection.
- **Exact `--for <tool>` native tracker generation and skill sync contract** (`downstream`, owner: `spec draft`):
  Specify exact generated outputs for `sql` (plan-scoped `todos`/`todo_deps` SQL and session plan file refresh, plus
  `update_todo` fallback and retiring the fleet exception), `tasks` (Claude Code incremental `TaskList`/`TaskCreate`/
  `TaskUpdate` and `TodoWrite` fallback), `update_plan` (Codex), and `update_steps` (Antigravity 12-item folding), plus
  the streamlined sync contract replacing `native-plan-projection.md` and `workflow-steps.md`.
- **Canonical `plan.md` / `brief.md` checkbox syntax, slices, and legacy handling** (`downstream`, owner: `spec draft`):
  Specify the exact task status line grammar, plain-bullet acceptance criteria template updates, `brief.md` comparison
  exclusions, dropped-task handling, code-fence skipping, multi-slice binding and home-session integration ownership,
  and `enter execute` insertion behavior on legacy or standalone plans.
- **`gate` reconciliation, `divergences.md` fallback, and Git-based red-commit check** (`downstream`, owner:
  `spec draft`): Specify `gate`'s preview/re-review/re-approval workflow for spec-affecting divergences, the exact
  format and lifecycle of fallback `divergences.md`, how `gate` reads red-commit and hook-rejected red-run evidence
  without `state.tsv`, how `gate` re-measures small-fix signals on unbound branches, and how `recall` and `triage`
  operate without `state.tsv`.
- **Skill, conformance, documentation, and eval bank migration inventory** (`downstream`, owner: `spec draft`):
  Enumerate every skill file, conformance family under `.github/tools/src/conformance/`, `.gitattributes` change,
  root/guide/ADR documentation update (`CONTEXT.md`, `CONTRIBUTING.md`, `THIRD_PARTY_NOTICES.md`, `docs/`, `hooks/`),
  and affected active skill eval bank and paired subject input under `.github/evals/skills/` (without reading or
  modifying `.github/evals/holdout/`).
