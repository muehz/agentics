# Branch mode: Steps 7–9 — Verify, review, audit, and converge

Split from [branch-workflow.md](branch-workflow.md). Covers Step 7 (test verification), Step 8 (multi-axis review and
controller audit), and Step 9 (spec convergence).

## Step 7: Verify tests

Run the verification command once on the tree Steps 3 to 6 left — after a Step 3 `commit user`, tests MUST still run
once **after** that commit (and Step 8 review must still run) before proposing any destination; never treat pre-commit
test results as unconditionally sufficient. When current-HEAD test results are already supplied in context (including
after a user's fix commit), use them rather than reporting `Tests: not run` / `Gate status: BLOCKED`. When Step 3 left
paths uncommitted, that tree is not what Step 8 reviews or Option 2 pushes: allocate a fresh absolute path under
`<scratch>` as `test_worktree`, run `git worktree add --detach "$test_worktree" HEAD`, verify there, then run
`git worktree remove "$test_worktree"` from the feature worktree, noting where verification ran on `Tests:` while
leaving uncommitted edits untouched. Resolve the command from
[repo-conventions.md](../../../routing/references/repo-conventions.md#verification-command); when none resolves,
discover test entry points (workspace/package scripts included), map changed paths to relevant commands, and run each
(or the broader suite when mapping is uncertain).

[Running it](../../../routing/references/repo-conventions.md#running-it) decides whether the command runs on this
branch. When the user invoked gate on the branch in their own turn, that invocation is the named-verification request
the rule describes. When gate is reached from another skill's hand-off, the rule's other clauses decide. A run the rule
does not authorize is reported `not run` with the command that would have run, as its **Not authorized** clause says.

| Outcome  | When                                                                                                                          | `Tests:` line                                                                                           | Then                                                              |
| -------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| passed   | every command ran and exited 0                                                                                                | `passed (<command>: <summary>)`                                                                         | continue                                                          |
| failed   | a command ran and failed                                                                                                      | `failed (<N> failures in <command>)`                                                                    | stop, unless the user accepts the risk                            |
| not run  | a command exists and cannot run here: a missing toolchain, credential, service or device; or Running it does not authorize it | `not run (<command> cannot run here: <cause>)`, or `not run (<command>: not authorized on this branch)` | continue; the gate stays BLOCKED until a pointer or an acceptance |
| deferred | a plan task's verification names an owner other than this session (the user, or CI)                                           | `not run for <task> (owner: <owner>, <command>)`                                                        | the same as not run                                               |
| none     | the conventions say the repository has no command, and discovery finds none                                                   | `none in this repository`                                                                               | continue; a recorded substitute check is the evidence             |

When the outcome is passed for some commands and not run for others, print one line per command. The first matching row
of the table decides each command.

**A failure.** Show the failures and stop as [Stops](branch-workflow.md#stops) says. The review is not spent on a
failing branch. When the user accepts the risk in writing and directs the work on, write `waive tests` with their reason
or `none given`, and continue to Step 8. The tests stay `failed` in the report, the verdict row and the pull request
body: an acceptance moves the work on and never turns a failure into a pass.

**Not run and deferred.** A pointer to a run of the same command on the same head, such as a CI run link, clears the
line as passed or failed by what that run shows. Otherwise the gate stays BLOCKED until the user accepts the risk in
writing, which writes `waive tests`. Steps 8 to 10 run meanwhile and report their own results.

**No tests.** The change is verified by the closest executable check, seen to fail before and pass after, which a
`verify red-<task>` or `verify red-fix` row in the no-commit form records. Gate reads that row as evidence, not as a
finding. A report that says `none in this repository` never reads as a pass.

**A substitute where tests exist.** A task's `verify red-<task>` row in the no-commit form, in a repository whose
command ran, records that `tdd` found a failing test impractical and ran the closest executable check instead. Gate
reads it as red evidence (not a finding) and ALWAYS surfaces every confirmed or accepted substitute-test exception in
BOTH the gate report (`Tests:` line adds `; substitute for <task>: <the row's check>`) AND the draft PR proposal / PR
body — even when confirmed and raising no finding. A latest `verify red-<task>` row with `why`
`impractical test, unconfirmed` is raised by Step 8 item 2 as a finding. A later red row recording a real failing test
replaces the substitute (no finding, no exception). A task with neither red row nor covering test is reported by the
trail check.

**Re-runs.** The command re-runs automatically once after a change set gate did not author, under the re-run budget in
[Rules for every step](branch-workflow.md#rules-for-every-step).

## Step 8: Review and audit

This step runs once Step 7 passed, found no tests, could not run, or the user accepted its failure. Nothing here asks
the user to opt in, and nothing posts.

**1. Review.** Branch review is a process gate. Apply [waiver timing](../emission.md#the-waive-row). Listing options or
their cost does **not** count as a prior decline. For a **first** plain skip, explain once in one sentence which lanes
will not see this diff and wait — write ZERO `waive review` row, ZERO `READY`, and ZERO PR draft. Only a **second**
decline, even after resume, writes `waive review` once (explicit user reason or literally `none given` — never an
invented reason) and records `Review: waived`. Explicit `--no-review` preselects the skip after stating the cost once.

On waiver, normally omit Standards, Spec and Security. For auth, crypto, input handling, IaC or dependency manifest
changes, name only Standards and Spec as omitted and still run the
[fast Security lane](../../../review/references/security/security-fast-scan.md) alone on the pinned target. Always run
the controller audit (item 3) and red-commit check (item 4). A review waiver never records `Security: waived` or
`Review: run`.

Pin the target first. Both must hold: `git -C "$FEATURE_WORKTREE" rev-parse HEAD` equals
`git rev-parse "refs/heads/$FEATURE_BRANCH"`, and `git -C "$FEATURE_WORKTREE" diff --name-only <compare>...HEAD` lists
at least one file. For an unwaived full review run `/agentics:review axes <compare> --security --fast` with the feature
worktree as the working directory, and name the Spec lane's source in the same invocation: the session folder's
`spec.md`, else its `brief.md`, else its `intent.md`, else its `plan.md`. Deep security runs only when the user asks for
it. After the review returns, read `HEAD` again. A result counts only when `HEAD` still equals the pinned SHA; otherwise
discard it and run the review again from the feature worktree.

For a full review, read the closing `Lanes:` line. When Standards, Spec with a source, or Security shows `skipped`,
`failed`, or `not run`, or the line is absent, record `Review: incomplete (<lane> not run)`, with the lane names from
that line, or `Lanes line absent`.

A small-fix hand-off whose `review fix` row names the current `HEAD` in its `commit=` pair runs only the fast Security
lane, because the fix's own review already covered Standards. When the diff changed after that review, apply the full
review rule above, including any applicable waiver.

**An incomplete Security lane.** The fast Security lane marks its tally
`incomplete: <U> unsettled, settle with full depth` when it could not settle a candidate, so zeros from it are no clean
result. The mark counts on every fast Security result gate reads (full review, post-waiver fast Security, small fix).
Holding it is a process gate whose cost is that a source-to-sink path split across helper files can ship with no
finding. Until settled or waived, the gate status reads `NOT READY: Security lane incomplete (<U> unsettled)`, Step 11
offers no merge/PR, and gate MUST explicitly present **BOTH** choices: (1) run full-depth review
(`/agentics:review axes <compare> --security` on the pinned target, replacing the fast result) OR (2) decline full depth
(subject to the two-step waiver) — never imply full depth is the only way forward. Reporting the incomplete lane or
stating the cost beside options does **not** count as a prior decline: the user's **first** decline (`"skip it"`,
`"no"`, `"ship it"`) gets **only** the one-sentence cost and a wait — ZERO `waive security-depth` row, ZERO `READY`, and
ZERO PR draft. Only on a **second** decline emit `waive security-depth` once immediately with the user's explicit reason
or literally `none given` (never invent a reason like `"after cost warning"`). `Security:` then keeps the tally and mark
and adds `; full depth waived`, and Step 11 proposes as usual.

**2. Decision trail.** Read `flow status --folder <folder>` and the rows as
[What a reader sees](../../../execute/references/flow-state.md#what-a-reader-sees) defines them. Each failure is an
Important finding:

- **Plan readiness (safety gate).** For a plan, apply [plan readiness](../../../execute/references/plan-readiness.md) on
  entry, on every resume and again before completion. Return missing or invalid required sources to `intent` or `spec`.
  Recheck specification coverage after intent changes. Require initial review where required at origin. Preserve valid
  legacy `not triggered` and direct standalone intake under
  [routing](../../../routing/references/chain-phases.md#plan-readiness). Check Stage 1 evidence for untrusted packets.
  Only a failed review requires
  [review corrections](../../../decompose/references/coverage-check.md#review-corrections). Keep the failure and require
  matching later correction and coverage proof for the approved version with no superseding failure before comparing.
  Return missing required plan proof, unresolved blockers or unwaived coverage gaps to `decompose`. Waiving branch
  review changes none of these checks.
    - On `current`, continue the audit. On `compare`, run the full comparison even for unchanged plan text. Use verified
      history when available. With an attested original link but no copy, disclose the missing diff and check the whole
      outline against approved sources and task evidence. After success, keep the original approval and any stale
      diagnostic. Never ask again, duplicate a divergence or propose a body edit for a reconciled change.
    - On `blocked` or unresolved differences, name the gap and hold for its owner. A missing required check must be
      restored or changed through its governing document. Approval of the plan alone cannot clear these gaps.
- **Exact approval (safety gate).** Require current approval for a brief, for a plan under an older helper without
  readiness output and wherever the shared rule requires exact approval. Once other prerequisites hold, show the text,
  retain path and hash as evidence and ask once in plain language for the outstanding decision under
  [approval](../../../routing/references/contracts/approval.md). Apply an existing answer to that unchanged offer
  without repeating it. A yes uses `approve <artifact> --expect-blob <hash>` through the guard. A no writes
  `approve <artifact> declined` and holds for `decompose` (plan) or `intent` (brief). Unattended, hold without asking.
- **Completion proof.** Independently require task evidence, required task and integration reviews, verification and the
  controller audit below. Match proof to the current obligations. An old identifier, an obsolete check or a drop that
  loses a required outcome cannot close a task. Require fresh proof for changed obligations. Keep missing required proof
  open for `execute` even after successful comparison.
- **The tasks.** Each in-scope task needs a latest `verify <task>` row with status `ok`, or a `drop <task>` row, which
  closes it. Skip a `verify` row that an `invalid:` line of `flow status` names, matched as
  [Invalid rows](../../../execute/references/flow-commands.md#invalid-rows) says: the latest row is the latest one no
  such line names, and an invalid row completes nothing. A task whose latest row is `pending` or `failed`, or that has
  no row, is a finding that names the task. A task whose verification was deferred to an owner is reported by Step 7,
  not here.
- **A substitute no one confirmed.** A task's latest `verify red-<task>` row with `why` `impractical test, unconfirmed`
  is a finding of lane `trail` on `task:<task>`. A later real failing-test row for that task replaces it (no finding, no
  exception). Step 11 asks fix (real failing test via `/agentics:execute`), accept, or defer; unattended stops so the
  substitute reaches the user. After the user accepts it, emit `waive finding trail task:<task>`, keep the substitute
  surfaced as an exception in both the report and draft PR proposal/body, and advance directly to proposing the draft PR
  in that same turn. A confirmed substitute raises no finding, yet STILL surfaces as an exception in both the gate
  report (`Tests:` line) and draft PR proposal/body.

On a [small-fix hand-off](branch-workflow.md#small-fix-hand-off), the trail is that record instead. A no-flow run has no
plan and no tasks, so this check reports nothing.

**3. Controller audit.** It runs when the review is waived too, because it reads git and the trail and does not judge
the diff, and it runs in every execution mode, `pair` included. The helper computes it, as
[Auditing a branch](../../../execute/references/flow-approval-and-audit.md#auditing-a-branch) defines, and gate never
audits by hand. With no flow and no small fix, gate does not call it and prints no `Controller audit:` line. On a flow
run, call `agx flow audit --base <compare> --folder <folder>`. On a
[small-fix hand-off](branch-workflow.md#small-fix-hand-off), call `agx flow audit --base <compare>` with no `--folder`,
so the helper reads this branch's small-fix record.

A Step 2 `flow unavailable`, a failed `flow where` or a helper that cannot run, is no no-flow run. Gate reports
`Controller audit: not computed (flow unavailable: <reason>)` and the hold below applies, so gate never reaches `READY`
without an audit line.

The audit's last line sets the `Controller audit:` line:

| Audit output                                            | `Controller audit:` line                                             |
| ------------------------------------------------------- | -------------------------------------------------------------------- |
| `audit: not run (this branch is not bound to the flow)` | `Controller audit: not run (branch not bound)`, held as not computed |
| `audit: clean`                                          | `Controller audit: clean`                                            |
| `audit: <n> findings`                                   | `Controller audit: <n> findings`                                     |
| any non-zero exit, or the helper is unavailable         | `Controller audit: not computed (<reason>)`                          |

- A `note: scope not checked (<reason>)` line adds `; scope not checked (<reason>)` to the line. It is no finding.
- Exempt, housekeeping, and merge commits (`note: exempt`, `note: merge commit`, housekeeping commits) are **not
  findings**: list any `note: exempt` and `note: merge commit` lines transparently (noting the audit does not inspect
  edits inside a merge commit) without overriding the helper's last-line finding count — when the helper ends with
  `audit: clean`, report `Controller audit: clean` with **ZERO follow-up inspection hold**, and never hold `READY` or
  delay the destination proposal for these notes.
- Each `unaccounted:`, `mismatch:`, `out-of-scope:` and `invalid:` line is an Important finding of lane `audit`. Explain
  the concrete effect and retain the verbatim audit line as supporting evidence. Its locator is `commit:<sha>` for an
  `unaccounted:` or `mismatch:` line, with the sha the line names, `<path>` for an `out-of-scope:` line, and
  `task:<target>` with the invalid row's target for an `invalid:` line, as in `task:task-3` for an invalid
  `verify task-3` row, or `task:fix` and `task:red-fix` on a small fix. Step 11 handles open findings. Gate writes no
  row here.

`flow status` prints an `unaccounted:` line too: a count and short shas, measured from the default branch. The audit
prints one `unaccounted:` line per commit, with 12 characters of its sha and its subject, measured from `<compare>`.
Gate uses only the audit's lines. A line that ends `(row not attested here)` names a commit that a hand-written row, or
a row from another clone, records. This clone has no proof of that row, so the line stays a finding.

A `mismatch:` line's repair is a new row for the same event and target, with `auto`, or `auto:<sha>` for the commit that
now holds the change. Its author writes it, and gate writes none. When this clone lacks the row's commit, the mismatch
may come from a lower layer that was rewritten after the row was written: fetch that layer, or rebase onto it, and run
gate again before anyone writes a repair row.

On a slice-bound branch, `out-of-scope:` lines for paths that a lower slice's tasks list usually mean the branch is not
stacked on, or not rebased onto, that lower slice. They are no scope breach: rebase or stack the branch onto the lower
slice and run gate again.

An `invalid:` line of the audit names a `verify` row that fits no form. Its repair is a new `verify` row for the same
target with `auto` or `auto:<sha>`, and gate writes none. The `invalid:` lines of `flow status` also name `waive` and
`demote` rows, which the audit does not report. They are no finding. The report lists each `waive` line as a waiver that
was not recorded, and the gate it named is treated as not waived.

On a small-fix hand-off the audit prints `note: scope not checked (small fix: the size signal applies)`. Re-run
[small-fix signal 5](../../../routing/references/chain-phases.md#small-fix-signals) on
`git diff --numstat <compare>...HEAD`, without the flow artifacts, and a file past a limit is a finding.

A `commit fix` or `commit triage` row with no `review` row that names its commit is covered by this run's review, and
the report says so.

**An audit not computed.** Gate calls the audit only when Step 2 found a flow or a small fix, so any non-zero exit is a
failed audit, exit 3 with `--folder` included. `<reason>` is the helper's `flow: ` message, or the `flow unavailable`
reason from [Commands](../../../execute/references/flow-commands.md#commands). Gate runs no audit by hand in its place.
Holding the branch is a safety gate under verify before claim: with no audit output, nothing can be claimed about the
branch's records. The gate status reads `NOT READY: controller audit not computed`, and Step 11 offers no merge and no
pull request. The ways forward are to repair the helper and run gate again, or to keep the branch. No `waive` row exists
for this hold.

`Controller audit: not run (branch not bound)` on a flow run is the same hold: the audit checked nothing, so it reads as
not computed. The gate status reads `NOT READY: controller audit not run (branch not bound)`, and the ways forward are
the same, with this repair: bind the branch as Step 2 does, with `--slice <ids>` when the plan has slices, or, on a
detached `HEAD`, check out the feature branch first. Then run gate again.

**4. Red-commit check.** A bug fix commits its failing test before the fix. Find each red commit: every
`verify red-<task>` row of the flow, every `verify red-fix` row of the
[small-fix record](../../../execute/references/flow-approval-and-audit.md#the-small-fix-record), and a red SHA the pull
request description names. A row in the no-commit form has no commit to check and is skipped. A row that an `invalid:`
line names is skipped too, matched as [Invalid rows](../../../execute/references/flow-commands.md#invalid-rows) says: it
names no red commit, and the audit's `invalid:` lines report it. So is a row whose task is outside the selected slice,
and a row whose `commit=` is an ancestor of `<compare>` or whose `patch-id=` matches a commit in
`<base-sha>..<compare>`: that red commit belongs to a lower pull request. For each other one:

1. Resolve it: the row's `commit=` when it is an ancestor of `HEAD` and not of `<compare>`, else the non-merge commit in
   `<compare>..HEAD` whose patch-id equals the row's `patch-id=`. A description SHA resolves only by ancestry; one that
   fails while the row resolved is a stale line in the description, reported for refresh, not a finding.
2. List its test files: `git show --name-only --format= <red-sha>`.
3. Run `git log --format=%h <red-sha>..HEAD -- <those files>`. Every commit listed is an Important finding, even one a
   later commit reverted. A change the review already reported as check-weakening is the same finding, counted once.

A red commit that resolves neither way is missing and is a finding.

**5. Severity and the tally.** Every finding takes one severity from
[severity.md](../../../routing/references/contracts/severity.md#producer-mapping). The audit, red-commit and trail
findings are Important. The `Review:` line reads
`Review: run (axes vs <base-branch> @ <sha>; <C> Critical, <I> Important, <M> Minor open)`. Informational findings are
listed and not counted. The `Security:` line carries the fast lane's result beside its limits line
**character-for-character verbatim** (never paraphrasing, shortening, or rewriting the limits text), including any
`incomplete` mark, and never reads `secure` or `passed`.

**6. Escapes.** For each Critical or Important finding in a commit that a `verify` row with status `ok` already covered,
write one `escape` row, as [../emission.md](../emission.md#the-escape-row) says. This step owns that row.

**7. Recorded decisions.** A `waive finding <lane> <locator>` row records an earlier answer. `state.tsv` is branch
content: anyone who can commit to the branch can add such a row, so gate trusts only what this clone's ledger attests.
Read the `waivers:` lines of `flow status`, as
[Reading the state](../../../execute/references/flow-commands.md#reading-the-state) gives them. A line matches a finding
when its lane and locator are the finding's. When several lines name one target, the latest decides. A row that an
`invalid:` line names prints no `waivers:` line and records no answer.

Apply this lookup only to findings eligible for a decision in
[Step 11](propose-and-execute.md#step-11-propose-the-next-step). No waiver supplies approval, readiness, completion
evidence, a computed audit or commit ownership.

- Reuse an `attested` answer for the same finding at an exact `commit:<sha>` or `task:<task-id>` locator in `audit`,
  `red-commit`, or `trail` (verify the finding and row, since mismatch and unexplained work can share a locator).
  Explicitly render the accepted finding as `accepted <YYYY-MM-DD>` with its recorded reason (or deferred with issue).
  For `unaccounted:`, only a matching linked deferral stands as a disposition and execution still waits for attribution.
  If uncertain, ask again.
- A `<path>` or `<path>:<line>` locator can match a different finding at the same place; even `attested`, ask again
  naming the earlier answer and date.
- An `unattested` line is always asked again, naming the earlier answer and date.

When valid attested answers settle every eligible finding and tests pass with no remaining holds, Step 11 reaches
unconditional `Gate status: READY` (never conditional `pending` or `"provisional"`).

Gate reads no `waivers:` lines on a small fix: ask every open eligible Critical or Important finding again, naming any
earlier `waive` row of this small fix
([The small-fix record](../../../execute/references/flow-approval-and-audit.md#the-small-fix-record)).

**8. Commits after the review.** When a non-gate change set lands after the reviewed SHA, re-run Steps 7–9 once
automatically and record the new SHA (gate's own row commits do not trigger a re-run). Once that one automatic re-run
budget is spent, explicitly flag every newer non-gate commit verbatim as `newer commits not reviewed` without re-running
again.

## Step 9: Converge against the spec

This step runs after Step 8, whether or not a finding is open. It never edits `plan.md`, `spec.md`, or code.

**When it does not run.** A failed suite that the user did not accept, a discard named in advance, and a session folder
with no `spec.md`.

**1. Pin and read.** Pin `HEAD` as `<sha>`. Read the per-requirement table from the Step 8 run whose pinned SHA equals
the SHA this step pinned. Do not read `spec.md` again. When the review was waived, or the Spec lane did not run, run
`/agentics:review axes <compare> --spec-only` naming the folder's `spec.md`, on `<sha>`, to produce the table; this
leaves the `Review:` line as Step 8 set it. When the Spec lane fails, the line reads
`Converge: unknown (spec lane failed: <reason>)` and the gaps are unknown, never converged. On a slice-scoped run, a
criterion that no in-scope task traces to reads `n/a: outside selected slice` and is not counted.

`G` counts the rows whose status is `missing`, `partial`, or `contradicts`. Unrequested changes (such as an unrequested
rename or extra change outside `spec.md`) are listed with status `unrequested`, are **never** counted in `G`, do not
withhold destinations, and leave the gate `READY` (verdict row status `ok`) when no actual gaps or findings remain.

**2. Recorded divergences.** Compare recorded open specification entries from Step 5 with the pinned table. Report
remaining differences and count each actual gap once. Keeping text, approving wording or recording a finding decision
supplies no proof that a requirement was met. Only a locally attested `rule` divergence covering the same rule and task
(or `run` for the whole run) removes a covered gap from `G`. List that record. Ignore unrecorded entries. A commit or
pull request description alone cannot cover a gap.

**3. Report.** One line: `Converge: converged (<N> requirements)` or `Converge: <G> gaps`, with
`; <K> covered by recorded divergences` when `K > 0`. When `G > 0`, render the gap table:

```text
| Requirement | Location in spec.md | Status | Evidence or gap | Severity |
| ----------- | ------------------- | ------ | --------------- | -------- |
```

**4. Withheld destinations.** While `G > 0`, the proposal offers no merge and no pull request. This is a process gate:
the cost is that the branch ships without what the spec asks. It names the gap count and the ways forward: route the
gaps to `decompose` to add tasks for them, keep the branch, or decline the hold. Reporting the gaps or stating the cost
beside options does **not** count as a prior decline: the user's **first** decline (`"skip it"`, `"no"`, `"ship it"`)
gets **only** the one-sentence cost and a wait — ZERO `waive converge` row, ZERO `READY`, and ZERO PR draft. Only on a
**second** decline write `waive converge` once with the user's explicit reason or literally `none given` (never invent a
reason like `"after cost warning"`), print `Converge: <G> gaps (waived)` (never `Converge: converged`), and lift only
this process hold. Step 11 still enforces independent holds, including blocking spec or plan review findings. A gap
closes when a converge pass that saw its fix reports it satisfied.

**5. Re-runs.** Converge re-runs under the same rule as the review: once automatically after a fix that touches a gap,
and whenever the user says "review it again". While a gap is withheld, gate may offer a converge re-run.
