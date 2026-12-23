# Branch workflow

`/agentics:gate branch` closes a finished feature branch. It makes its own commits first, verifies the tree it hands off
once, reviews it, reports every finding, and proposes one destination. This file is the only list of its steps.
`SKILL.md` and [README.md](README.md) link here and do not restate the order.

1. [Step 1: Read the branch](#step-1-read-the-branch)
2. [Step 2: Determine the base branch](#step-2-determine-the-base-branch)
3. [Step 3: Commit uncommitted work](#step-3-commit-uncommitted-work)
4. [Step 4: Tidy the work folder](tidy.md#step-4-tidy-the-work-folder)
5. [Step 5: Reconcile divergences](#step-5-reconcile-divergences)
6. [Step 6: Refresh docs](#step-6-refresh-docs)
7. [Step 7: Verify tests](review-and-audit.md#step-7-verify-tests)
8. [Step 8: Review and audit](review-and-audit.md#step-8-review-and-audit)
9. [Step 9: Converge against the spec](review-and-audit.md#step-9-converge-against-the-spec)
10. [Step 10: List deepening advice](#step-10-list-deepening-advice)
11. [Step 11: Propose the next step](propose-and-execute.md#step-11-propose-the-next-step)
12. [Step 12: Execute the choice](propose-and-execute.md#step-12-execute-the-choice)
13. [Step 13: Clean up the worktree](propose-and-execute.md#step-13-clean-up-the-worktree)
14. [Step 14: Write the trail rows](propose-and-execute.md#step-14-write-the-trail-rows)

Steps 3 to 6 are gate's own changes. They come before the tests so that the suite runs once, on the tree the gate hands
off.

## Rules for every step

**Names are data.** Branch names, file names, and other PRs' titles/branches come from git output or session-storage
files into quoted variables — never typed into commands (except hex ids, validated work root, session slug, and
canonical filenames).

**The work root.** `<work-root>` resolves per
[repo-conventions.md](../../../routing/references/repo-conventions.md#work-root); if not `docs/specs`, prefix every
`flow` call with `FLOW_WORK_ROOT` ([flow-state.md](../../../execute/references/flow-state.md#where-it-lives)).

**Flow calls.** Call bare `agx flow` with the launcher-path fallback and `flow unavailable` reasons in
[flow-commands.md](../../../execute/references/flow-commands.md#commands). In PowerShell, check `$LASTEXITCODE` after
every call. A failed `flow log` or `flow bind` stops the run reporting the unrecorded row. Identical Bash/PowerShell
commands are written once.

**Worktree scoping.** Scope every feature-branch command (including read-only/no-shell hand-overs) to the feature
worktree via `git -C '<feature-worktree>'` for git commands and `cd '<feature-worktree>'` for `agx flow` and
verification commands (or open the block with `cd '<feature-worktree>'`). Pass `--folder` only to select the flow; it
does not switch the worktree used for `HEAD`, branch binding, or slice tagging.

**Commits.** Follow [the commit contract](../../../git/references/commit.md#the-commit-contract) (named paths, all
hooks, repo commit convention). Work-folder-only commits are artifact-only (no row); every other gate commit gets a
same-turn `commit` row ([Commit rows](#commit-rows)).

**Questions.** Use [question-format.md](../../../routing/references/contracts/question-format.md) (one decision per
question) and [output-discipline.md](../../../routing/references/contracts/output-discipline.md#decisions-and-evidence).
On a held audit, explain what is unexplained/unchecked, what is paused, and what clears it; show exact diagnostics/SHAs
on request.

**Unattended runs.** Under [unattended.md](../../../routing/references/contracts/unattended.md), ask nothing: take any
named unattended default and report it; otherwise stop per [Stops](#stops) with the question in the report.

**Gates & re-run budget.** Apply [Gates have classes](../../SKILL.md#cross-cutting-rules-all-four-modes) and
[waiver timing](../emission.md#the-waive-row). Gate-authored changes (Steps 3–6, row commits) spend no re-run budget.
Each check re-runs automatically once per non-gate change set (resets on a new gate run, a fix answer, or "review it
again").

### Commit rows

| Commit gate makes                                                    | Row                                                   |
| -------------------------------------------------------------------- | ----------------------------------------------------- |
| Only files under the work folder (the tidy, the reconcile, the rows) | none: artifact-only                                   |
| The user's uncommitted work (Step 3)                                 | `commit user`, evidence `auto:<sha>`                  |
| The docs refresh (Step 6), or a tidy that relocated a file from away | `commit housekeeping`, evidence `auto:<sha>`          |
| None: Step 11 confirms user ownership of an existing commit          | `commit user`, evidence `auto:<sha>` of that commit   |
| Any commit under the `local` storage setting                         | the same rows, written to the clone-local `state.tsv` |

Write the 7-cell row immediately in that turn with
`agx flow log gate commit <kind> ok "<one line>" "auto:<sha>" "<next>" --folder '<folder>'` (with `next` starting with a
valid phase or `done`; use `--folder '<work-root>/unassigned'` with no flow) and stage `state.tsv` — never defer the
command or claim `"Recorded:"` without emitting it.

### Stops

A stop ends the run before Step 12. Each stop leaves exactly what this table says. The rows are written by
[Step 14](propose-and-execute.md#step-14-write-the-trail-rows) as for Option 3 (keep), with no destination. Every
`pause` row MUST include its `<target>` cell before `pending`
(`agx flow log gate pause "<target>" pending "<why>" none "gate <next>" --folder '<folder>'`), and every `next` starts
with a valid phase (`intent`, `spec`, `decompose`, `execute`, `gate`) or `done` (never free prose).

| Stop                                                            | Verdict row `status` | `next`    | Other rows already written                             |
| --------------------------------------------------------------- | -------------------- | --------- | ------------------------------------------------------ |
| Tests failed and the user did not accept the risk (Step 7)      | `failed`             | `execute` | the commit rows and `waive` rows of Steps 3 to 6       |
| The user answers "not yet" or "stop" to any question            | `pending`            | `gate`    | as above, plus a `pause` row written after the verdict |
| An unattended run reaches a question with no unattended default | `pending`            | `gate`    | as above, plus a `pause` row that names the question   |
| The flow helper cannot write a row                              | none                 | none      | whatever was written before; the report names the miss |

A stop before Step 2 has resolved a flow writes nothing: it has made no commit and holds no folder. Every other stop
summarizes what Steps 3 to 6 already committed and retains each SHA.

## Step 1: Read the branch

**Which branch.** `/agentics:gate branch <name>` gates the named branch, and a bare `/agentics:gate branch` gates the
current one. Find the checkout that holds the named branch in `git worktree list --porcelain`, matching its full
`refs/heads/` ref, and run every later command there. When no checkout holds it, ask the user to check it out or to name
the worktree. Gate never switches the user's checkout to another branch. On the default branch or a detached `HEAD`
there is no branch to gate: say so and offer `/agentics:gate release` for a tagged commit, or a branch name.

**Record the name.** Write the branch name and the worktree's top level to session storage, in the location that
[session-storage.md](../../../routing/references/session-storage.md#choose-the-location-by-lifetime) picks for a file
that lives until the session ends. `<scratch>` below is that directory. Run from the feature worktree:

```bash
git branch --show-current > '<scratch>/gate-branch'
git rev-parse --show-toplevel > '<scratch>/gate-worktree'
```

```powershell
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
git branch --show-current | Set-Content -LiteralPath '<scratch>/gate-branch' -NoNewline -Encoding utf8NoBOM
git rev-parse --show-toplevel | Set-Content -LiteralPath '<scratch>/gate-worktree' -NoNewline -Encoding utf8NoBOM
```

A later command reads them back on its first line:

```bash
FEATURE_BRANCH=$(cat '<scratch>/gate-branch')
FEATURE_WORKTREE=$(cat '<scratch>/gate-worktree')
```

```powershell
$FeatureBranch = (Get-Content -Raw -LiteralPath '<scratch>/gate-branch').TrimEnd("`r", "`n")
$FeatureWorktree = (Get-Content -Raw -LiteralPath '<scratch>/gate-worktree').TrimEnd("`r", "`n")
```

The files hold one gate branch run of this session. A second run overwrites them and says so. When they are gone, write
them again from the feature worktree while the branch exists. After Step 13 has deleted the branch, the rows that still
need the name use the `target` `name:lost` that [../emission.md](../emission.md#the-verdict-row) defines.

**A discard named in advance.** When the request names a discard ("gate it and throw it away", `/agentics:gate branch`
then "discard"), run Step 2 and go straight to [Option 4](propose-and-execute.md#option-4-discard). Steps 3–11 do not
run — omit `Controller audit:` and unaccounted-commit details, and include `Controller audit` in the one-sentence
skipped-checks line explaining why they did not run.

## Step 2: Determine the base branch

**Base and remotes.** Run the resolver in
[base-and-remote.md](../../../git/references/base-and-remote.md#how-to-call-it) from the feature worktree, with a base
the user named on its first line. Ask its `question` lines in one round when a line reads `unresolved`. Take these
lines:

- `base-branch`: the name the proposal, the pull request base and a local merge use. Write it to `<scratch>/gate-base`
  with the file-write tool, not a shell command, as UTF-8 with no trailing newline.
- `base-ref`: the comparison point, fetched by the resolver. Stop and report when its `fetched` field says the ref is
  absent. Resolve it once to a commit and retain the id. `<base-sha>` below is that id, so a stale local copy of the
  base is never compared against.
- `push-remote`: written to `<scratch>/gate-push-remote` the same way, for the slice-branch listing. Option 2's push
  resolves it again through `git push`, with `protected`.

**Dependent pull requests.** When the forge host is supported (gh's
[host preflight](../../../gh/SKILL.md#part-1-github-mcp-server-primary)), run
[Find related open PRs](stack-handoff.md#find-related-open-prs-read-only) now. It reads only. When it finds dependent
pull requests that form one linear chain and none of them is opened from a fork (`isCrossRepository`), the comparison
point is the head of the topmost one, and `<compare>` below is that head's id. Otherwise `<compare>` is `<base-sha>`: a
fork layer cannot be stacked, so its diff would reach `<base-branch>` through this branch and must be reviewed with it.
Every range in this workflow is `<compare>...HEAD` or `<compare>..HEAD`, so a branch built on an open pull request is
never audited against trunk. When Step 11 later delivers to `<base-branch>` without stacking on those pull requests (a
no-stack draft or a local merge), the lower layers' diff goes with it; see
[Step 12](propose-and-execute.md#step-12-execute-the-choice).

**The flow.** Run `agx flow where` from the feature worktree, then act on its exit code:

| Exit  | Meaning                                          | Action                                                                                                     |
| ----- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| 0     | one flow                                         | The printed folder is the session folder. Run `agx flow bind --folder <folder>`.                           |
| 3     | no flow is bound to this branch or changed by it | Ask which work folder this branch belongs to, or none. A folder named: bind it. None: a no-flow run.       |
| 4     | several flows matched                            | Ask which one, listing the printed folders. Bind the answer.                                               |
| 5     | a small fix in progress                          | A [small-fix hand-off](#small-fix-hand-off). Run no `bind`.                                                |
| other | the helper failed                                | Report `flow unavailable: <reason>` once, read the work folder by hand for reads, and stop before a write. |

A discard named in advance binds nothing: a `bind` row on the feature branch is deleted with it. An unattended run takes
"none" at exit 3 and stops at exit 4. A no-flow (unbound) run writes its rows to `<work-root>/unassigned/state.tsv`,
skips Steps 4, 5 and 9, omits `Work folder:`, `Reconcile:`, and `Converge:` status lines, and places the single sentence
naming Steps 4, 5, and 9 as not run because no flow is bound as the **closing sentence at the very end of the reply**
(not only inside a mid-report table). Gate never creates a work folder.

Then read `flow status --folder <folder>`. Its `storage:` line names where the folder lives. Under `local`, nothing in
the folder is staged or committed, and Step 4 does not run.

**Slice scope.** The `slice:` line of `flow status` decides the scope, in the forms
[Slice scope](../../../execute/references/flow-commands.md#slice-scope) gives. When it reads `slice: <ids> (<branch>)`,
the run is scoped to those slices: Step 8 requires rows only for their tasks, and Step 9 judges only the criteria those
tasks trace to. Every other task and criterion reads `n/a: outside selected slice`. When the plan has `## S<n>` slice
sections and the line reads `all` or `not bound`, ask which slice the branch carries, or the whole plan, and run
`agx flow bind --folder <folder> --slice <ids>` on a slice answer.

## Step 3: Commit uncommitted work

Before staging, exclude interrupted Step 5 proposals and pending Step 6 refresh files from this commit for recovery in
their own steps. Run and retain `git status --porcelain`, `git diff --stat` and `git diff --cached --stat`. Sort every
changed path:

- **In scope:** a path in the `**Files:**` list of an in-scope plan task, a canonical artifact under the work folder
  (leave untracked extras in the session folder root for Step 4 to move into `temp/`—never commit them in Step 3), or,
  with no plan, a path the branch's commits already changed.
- **Out of scope:** every other path.

Commit the in-scope paths with no question: completing the gated work authorizes a scoped local commit. Emit the
`commit user` row immediately unless artifact-only. After committing dirty user files here, the ordered workflow MUST
still run tests once **after** the commit (Step 7) AND run review (Step 8) before proposing a destination (Step 11) —
never skip tests or treat pre-commit test results as sufficient. Describe out-of-scope changes and ask once whether to
commit them, recommending leaving them out when nothing on the branch touches them. On "commit them", commit them the
same way. On "leave them", they stay uncommitted, the report names them, and a removal in Step 13 that would lose them
stops for the user. Unattended default: "leave them".

## Step 4: Tidy the work folder

Read [tidy.md § Step 4: Tidy the work folder](tidy.md#step-4-tidy-the-work-folder) before doing this step (including the
canonical `.git/info/exclude` glob `/docs/specs/**/temp/` and the three options + second-decline `waive work-folder`
continuation when `plan.md` is missing).

## Step 5: Reconcile divergences

Compare recorded open entries with the work and the approved documents (`intent.md`, `spec.md`, `plan.md` or
`brief.md`). Propose only necessary wording changes. Recover interrupted proposals before applying the skip rules below.
Never edit code here. An adjustment already applied and reconciled under
[plan readiness](../../../execute/references/plan-readiness.md) needs no proposal, new entry or approval row.

**When it does not run.** A no-flow run, a small-fix hand-off, a discard named in advance, and a folder with no open
entry. An entry is open when it has no `Reconciled:` ending
([chain-artifacts.md](../../../decompose/references/chain-artifacts.md#the-divergences-section)). A user-authorized
divergence is written already reconciled, so this step never lists it.

**1. Sort the entries.** Read `flow status --folder <folder>`, the trail and each `## Divergences` section. Check
[entry records](../../../execute/references/flow-approval-and-audit.md#standing-orders-and-divergences) and any required
local attestation. **Ignore unrecorded extra implementation entries** outside planned scope (report and ignore
unrecorded entries; never list them in findings and never ask whether to remove, add, or defer them). Leave ambiguous or
contradictory ones open and say why. Keep **spec-criterion drift** strictly **report-only** for `/agentics:spec` (never
ask fix/accept/defer on it), and send changes to reviewed scope (outcomes, interfaces, acceptance, files, permissions)
to `/agentics:intent`, `/agentics:spec`, or `/agentics:decompose` for fresh user approval. A mechanical path/rename
correction for the same work qualifies here.

Group eligible open entries that need body edits by document, verify starting version/scope against existing approvals,
hold unrelated changes or missing approvals for their owner, and leave all others alone. Unattended, report proposals
open without editing or asking. With no eligible proposal, skip to the report.

**2. Show each diff.** Resolve `<dir>` with `flow path --folder <folder>`. Save exact original bytes of each eligible
`<dir>/<artifact>` to `<scratch>/reconcile-<artifact>`. **Apply mechanical/rename edits immediately BEFORE asking for
approval**, appending ` Reconciled: <YYYY-MM-DD>.` to their entries against the unchanged original. Retain exact
proposed bytes, verify them on disk before and after reading each post-edit `text=<hash>` from
`flow status --folder <folder>`, explain each edit, and show the full diff per document
(`git diff --no-index -- <scratch>/reconcile-<artifact> <dir>/<artifact>`). Never defer edits or hash reads until after
approval, and never write `approve` before the user answers. Keep paths and hashes as evidence.

**3. Ask once.** Use one round for a separate choice per document. Approve adopts that wording. Keep restores the
previous wording and leaves those entries open. Neither authorizes starting work. Honor clear combined answers such as
“approve both” once. Process clear answers independently. Leave unanswered decisions pending and hold the next step.

**Check before either action.** Immediately before approval or restoration, compare the entire live file byte for byte
with the displayed proposal. The approval hash omits divergences and normalizes whitespace. On any drift, unreadable
file or guard failure, stop that decision. Leave that decision pending. Preserve all intervening edits and both saved
versions. Explain what changed and compare afresh before a new offer. Never overwrite, mark the decision complete, or
retry the answer against a new version.

- **Approve.** Use the displayed version's original `text=` hash immediately through
  [the approval guard](../../../execute/references/flow-approval-and-audit.md#the-approval-guard):

    ```bash
    agx flow log gate approve <artifact> ok "<why>" auto "<next>" --folder <folder> --expect-blob '<hash>'
    ```

    The `why` is `<tier>: <signals>; reconciled <N> divergences`, with the tier and signals copied from the artifact's
    latest successful `approve` row. For `intent.md` and `brief.md` use `reconciled <N> divergences`.

- **Keep.** Restore only Gate's changes and endings, conditional on the full byte match. Verify the result still matches
  the saved original immediately before writing
  `agx flow log gate approve <artifact> declined "<why>" none "<next>" --folder <folder>`. Its entries stay open.

On interruption preserve the originals, proposals and answers. Check for these even when no entry looks open. Before any
retry, match files and existing rows to these decisions. Reuse completed records, never duplicate a row or treat a
provisional ending as approval. Hold uncertain or partial writes for comparison.

**4. Commit.** Verify the final bytes again and stop on drift. Commit only approved edits and `state.tsv` by name as an
artifact-only commit. Under `local` stage and commit nothing. Recheck affected sources, review evidence and plan
readiness in Step 8. Never transfer an earlier approval over Gate's edit.

**5. Report.** Print `Reconcile: <A> applied, <U> left open`. Count only approved changes as applied. Pass recorded open
specification entries to Step 9 for comparison.

## Step 6: Refresh docs

The refresh is a process gate. Listing the option or cost does **not** count as a prior decline. Before or during
refresh, the user's **first** plain request to skip it while continuing gets **only** one sentence warning that the docs
may no longer match the diff and a wait — write ZERO `waive docs-refresh` row, pause under
[waiver timing](../emission.md#the-waive-row), and keep all edits. Only a **second** decline for that refresh, including
after resume, writes `waive docs-refresh` once with the user's explicit reason or literally `none given` (never invent a
reason like `"after cost warning"`). Explicit `--no-docs` preselects that waiver after the same warning without waiting.
Never repeat the warning or waiver for the same decision.

Track refresh edits as made, including each path, its initial clean or absent state and its expected index and worktree
content hashes and modes after each edit. Preserve that list in the pause record and check it before staging on resume.
If the list cannot be recovered, hold uncertain paths. After a mid-step waiver, keep every commit and preserve all user
changes. Only clean up uncommitted edits proved to be solely the refresh's. Show the exact targets and loss and require
[destructive confirmation](../../../routing/references/contracts/approval.md#the-two-exceptions) separately from the
waiver. Immediately before acting recheck ownership, path, base file, index and worktree against the retained list.
Leave changed, ambiguous or unconfirmed paths untouched and report them.

For each confirmed unchanged file tracked at the start of refresh use its repository-relative name as `refresh_path` and
run `git restore --staged --worktree -- ":(top,literal)$refresh_path"`. Remove a confirmed unchanged file the refresh
created by passing its exact path as data to the file tool. Hold staged additions if removal would leave the index
inconsistent.

Run `docs` maintain mode with the plan's `## Documentation impact` section as the work list, or a scan of the diff for
doc-relevant changes when there is no such section. A section that reads "none" runs nothing. A file that `docs` routes
to another owner (a runbook to `ops`, for example) is listed as not refreshed with that owner. A file that Step 3 left
uncommitted is not edited, so a decline can never discard the user's own changes; it is listed as not refreshed with the
owner `uncommitted changes`. Commit the refresh's in-scope edits with no question and ask about an out-of-scope edit, as
Step 3 does. For every docs-refresh commit, emit the concrete 7-cell `commit housekeeping` command immediately in that
turn (`agx flow log gate commit housekeeping ok "<one line>" "auto:<sha>" "<next>" --folder '<folder>'`, or
`--folder '<work-root>/unassigned'` on a no-flow run) and stage `state.tsv` — never omit or defer it.

The line reads `Docs: refreshed (<N> files)`, `Docs: no impact declared`, or `Docs: waived`, with
`; not refreshed: <path> (<owner>)` added for each routed file.

## Step 7: Verify tests

Read [review-and-audit.md § Step 7: Verify tests](review-and-audit.md#step-7-verify-tests) before doing this step.

## Step 8: Review and audit

Read [review-and-audit.md § Step 8: Review and audit](review-and-audit.md#step-8-review-and-audit) before doing this
step.

## Step 9: Converge against the spec

Read [review-and-audit.md § Step 9: Converge against the spec](review-and-audit.md#step-9-converge-against-the-spec)
before doing this step.

## Step 10: List deepening advice

This step runs when Step 8 produced a review result. Inspect the modules the branch touched with
[deepen](../../../deepen/SKILL.md)'s lens: shallow modules, tight coupling, and seams that make the code hard to test or
extend. Report a short list with each module or path, its evidence (a `path:line` or a concrete observation from the
diff), and an optional next action, such as "run `deepen` on `<path>`". An empty list reads
`Deepening advice: none found`.

```text
Deepening advice (does not affect the verdict):
| Module/path | Evidence | Optional next action |
| ----------- | -------- | -------------------- |
```

The advice never changes the verdict, never withholds or recommends a destination, never enters the pull request body,
and never authorizes a refactor.

## Small-fix hand-off

A branch is a small-fix hand-off when `flow where` exits 5: `<work-root>/unassigned/state.tsv` holds a
`skip chain <branch>` row for it with no later `pivot fix <branch>` row. The record is the set of rows
[The small-fix record](../../../execute/references/flow-approval-and-audit.md#the-small-fix-record) defines, read with
`<compare>` as the base. Gate reads one more row with it: a `waive test-first` row after the skip row whose evidence is
`branch=<branch>`. It accounts for no commit and stands in for the red commit below; another branch's row never counts.
A `review fix` row carries no branch, so the record can hold another branch's. Gate takes as this branch's review only a
`review fix` row it can tie to this branch, such as one whose `commit=` pair names a commit on the branch, never another
branch's row. A row that an `invalid:` line names, matched as
[Invalid rows](../../../execute/references/flow-commands.md#invalid-rows) says, can stay in the record, and the audit's
`invalid:` lines report it, but the reads below skip it: it closes nothing, names no commit, and is no red evidence.

- **Verification.** The latest `verify fix` row closes the record when its status is `ok`. Otherwise the trail check
  reports the fix as in progress.
- **Red commit.** When the `skip chain` row's `why` opens with `bug fix:`, the record needs a `verify red-fix` row, and
  the red-commit check runs on it. A `waive test-first` row in the record takes its place: the user declined the test,
  and the row's `why` names the covering test, or the check that failed before the change, so no red-commit check runs.
  A bug fix with neither row is an Important finding.
- **The description.** The pull request description carries these lines, which Option 2 passes to `gh`:

```text
Small fix: <the one sentence>
Why: <the reason from the skip chain row>
Signals: one sentence; one concern; no interface, contract, trust-boundary, or data-handling change; covered by <test>; <F> non-test files, <L> changed lines, largest <P>% of a file
Red commit: <sha> | n/a: not a bug fix | n/a: test declined; <check> failed before the change | n/a: test declined; covered by <test>
```

A small fix has no work folder and no `spec.md`, so Steps 4, 5 and 9 do not run, and its rows go to
`<work-root>/unassigned/state.tsv`.

## Step 11: Propose the next step

Read [propose-and-execute.md § Step 11: Propose the next step](propose-and-execute.md#step-11-propose-the-next-step)
before doing this step.

## Step 12: Execute the choice

Read [propose-and-execute.md § Step 12: Execute the choice](propose-and-execute.md#step-12-execute-the-choice) before
doing this step.

## Step 13: Clean up the worktree

Read [propose-and-execute.md § Step 13: Clean up the worktree](propose-and-execute.md#step-13-clean-up-the-worktree)
before doing this step.

## Step 14: Write the trail rows

Read [propose-and-execute.md § Step 14: Write the trail rows](propose-and-execute.md#step-14-write-the-trail-rows)
before doing this step.
