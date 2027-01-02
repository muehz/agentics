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

Steps 3 to 6 are gate's own changes. They come before the tests so that the suite runs once, on the tree the gate hands
off.

## Rules for every step

**Names are data.** Branch names, file names, and other PRs' titles/branches come from git output or session-storage
files into quoted variables — never typed into commands (except hex ids, validated work root, session slug, and
canonical filenames).

Use the configured [work root](../../../routing/references/repo-conventions.md#work-root). Follow
[flow](../../../execute/references/flow.md) for launch, storage, approval recovery and exit codes. If unavailable,
report `Flow check: not run (flow unavailable: <reason>)` and hold until resolved.

**Worktree scoping.** Scope every feature-branch command (including read-only/no-shell hand-overs) to the feature
worktree via `git -C '<feature-worktree>'` for git commands and `cd '<feature-worktree>'` for `agx flow` and
verification commands (or open the block with `cd '<feature-worktree>'`).

**Commits.** Follow [the commit contract](../../../git/references/commit.md#the-commit-contract) (named paths, all
hooks, repository conventions). Keep committed work-folder changes separate from code. Never stage local artifacts.

**Questions.** Use [question-format.md](../../../routing/references/contracts/question-format.md) (one decision per
question) and [output-discipline.md](../../../routing/references/contracts/output-discipline.md#decisions-and-evidence).
On a hold, explain what is unexplained/unchecked, what is paused, and what clears it; show exact diagnostics/SHAs on
request.

**Unattended runs.** Under [unattended.md](../../../routing/references/contracts/unattended.md), ask nothing: take any
named unattended default and report it; otherwise stop per [Stops](#stops) with the question in the report.

**Gates and re-runs.** Follow [process gates](../../SKILL.md#cross-cutting-rules-all-four-modes). Gate-authored changes
in Steps 3–6 and artifact-only reconciliation spend no re-run budget. Each check re-runs automatically once in total for
non-gate changes (resets on a new gate run, a fix answer, or "review it again").

### Stops

On a failure or stop, keep the branch and worktree. Report the failed or pending step, reason, evidence and next action.
Include skipped checks and waiver reasons in the session summary and handoff. Never turn a waiver into a pass or a
substitute for branch entry.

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
them again from the feature worktree while the branch exists.

**A discard named in advance.** When the request names a discard ("gate it and throw it away", `/agentics:gate branch`
then "discard"), run Step 2 and go straight to [Option 4](propose-and-execute.md#option-4-discard). Steps 3–11 do not
run. Explain the skipped checks in one sentence.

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
never compared against trunk. When Step 11 later delivers to `<base-branch>` without stacking on those pull requests (a
no-stack draft or a local merge), the lower layers' diff goes with it; see
[Step 12](propose-and-execute.md#step-12-execute-the-choice).

**Resolve the work.** Run `agx flow` in the feature worktree at intake and resume. For a discard named in advance
identify the binding and losses, then go to Option 4 without claiming delivery readiness. Otherwise:

1. **Bound.** Verify the active store, folder and bound slices from `agx flow`. Stop if inspection fails or the binding
   is unclear. Run `agx flow enter gate`. On exit 3 quote the exact unmet precondition and recovery direction. Stop on
   any failure except exit 3 naming a required file that `agx flow` reports missing in `committed` storage. For that
   file alone, follow [Step 4](tidy.md#step-4-tidy-the-work-folder) parts 1–4, including tidy exclusions, candidate
   selection and the missing-file stop. Verify the candidate belongs to this binding and active path even for a single
   match. After the pre-move checks pass, use part 5 to restore only that file to its vacant canonical path. Never edit
   its contents or change approvals. Confirm the same binding with `agx flow` and retry entry. Stop on uncertainty or a
   failed retry. Tests, review and delivery require `agx flow enter gate` to exit 0. Review only the bound tasks and
   traced criteria on `#S<n>` branches. Recheck after reconciliation and before proposing delivery.
2. **Unbound.** Inspect `git diff --name-status <compare>...HEAD` and `git status --porcelain --untracked-files=all`,
   including both sides of renames and deletions. Any path inside `<work-root>/YYYY-MM/<name>/` or a known work folder
   blocks the small-fix path. For existing work, including a fresh clone, recover via `agx flow enter gate <folder>`
   (include the verified slice if applicable). Restore missing approvals only on explicit confirmation via
   [approval recovery](../../../execute/references/flow.md#approve-and-recover). Retry entry before continuing.
3. **Unbound without a work folder.** Measure
   [all five signals](../../../routing/references/chain-phases.md#small-fix-signals) over the entire change against
   `<compare>`, including committed, staged, unstaged and relevant untracked work. Check the one-sentence description,
   single concern, absence of contract changes, actual coverage and size. Any failed or unknown signal blocks delivery.
   Recover existing work or route to `/agentics:intent`. Only a proven [small fix](#small-fix-hand-off) skips Steps 4, 5
   and 9.

**Reassess unbound small fixes** after Step 3 commits and after every later commit before Step 11, including docs or
user-approved extras. Repeat the folder check and all five signals on `<compare>...HEAD` plus remaining changes. Never
carry the exception forward on a failure.

## Step 3: Commit uncommitted work

Before staging, exclude interrupted Step 5 proposals and pending Step 6 refresh files from this commit for recovery in
their own steps. Run and retain `git status --porcelain`, `git diff --stat` and `git diff --cached --stat`. Sort every
changed path:

- **In scope:** a path in the `**Files:**` list of an in-scope plan or brief task, a canonical artifact under the work
  folder (leave untracked extras in the session folder root for Step 4 to move into `temp/`—never commit them in Step
  3), or, for a small fix, a path the branch's commits already changed.
- **Out of scope:** every other path.

Commit in-scope paths separately from any artifacts. Leave legacy `*.tsv` files untouched. After Step 3 commits, repeat
Step 2 assessment immediately. Always run tests once **after** the commit (Step 7) AND run review (Step 8) before
proposing a destination (Step 11) — never skip tests or treat pre-commit test results as sufficient. Describe
out-of-scope changes and ask once whether to commit them, recommending leaving them out when nothing on the branch
touches them. On "commit them", commit them the same way. On "leave them", they stay uncommitted, the report names them,
and a removal in Step 13 that would lose them stops for the user. Unattended default: "leave them".

## Step 4: Tidy the work folder

Read [tidy.md § Step 4: Tidy the work folder](tidy.md#step-4-tidy-the-work-folder) before doing this step (including the
canonical `.git/info/exclude` glob `/docs/specs/**/temp/`).

## Step 5: Reconcile divergences

**When.** Before Step 7 tests and Step 8 review, read every open `## Divergences` entry in the active `plan.md` or
`brief.md` and any sibling `divergences.md`. After Step 8 or its Step 9 Spec pass, repeat only for newly discovered,
verified behavioral differences missing from the list. Check the fallback file too so a refreshed Spec pass cannot
repeat an unchanged proposal. Never reopen a settled decision on unchanged evidence. On `#S<n>` lanes skip both passes,
leave entries in `plan.md` and never write `divergences.md`. Home reconciles once and runs final integration review
after all lanes merge.

1. **Check scope.** Compare tested behavior with the spec or brief. Reconcile only verified, implemented departures.
   Hold delivery for missing behavior. Never edit away a missing requirement.
    - When a completion is invalid, use the plan or brief task ID reported by `agx flow`. Reopen it with
      `agx flow done <task-id> --undo --for <tool>`, immediately
      [apply the tracker update](../../../routing/references/native-plan-tracking.md) and return to `execute` for repair
      and verification.
    - For additional tasks on a plan, route to `/agentics:decompose` to add unticked tasks. If a brief needs multiple
      tasks or expanded scope, return to `/agentics:intent` for promotion to the full chain.
2. **Preview first.** Prepare the exact diff without changing the live files. Target `spec.md` or `brief.md`, including
   `intent.md` when direction or constraints changed. If behavior, interfaces or success criteria change, obtain one
   independent spec or brief review before asking for approval (labeled self-read only on a host without subagents).
   Resolve blockers. Present the review, reason and diff and ask for an explicit decision on that version.
3. **On yes**, recheck originals and scope, then write only approved changes. Mark the matching plan or brief entries
   `Reconciled: YYYY-MM-DD.`. Retire the corresponding entries from `divergences.md` and delete it when empty. Run
   `agx flow approve spec`, `agx flow approve brief` or `agx flow approve intent spec` for the accepted targets. Relay
   the receipt. Stop on drift or failure and inspect partial results before retrying.
4. **On decline, unattended, or when the target is read-only or out of scope**, leave approved files byte-for-byte
   unchanged. Write or update sibling `divergences.md` once per verified difference. Use `brief.md` as the artifact on
   the brief path. If the fallback cannot be written, report that gap and hold.

```markdown
# Divergences: <topic>

- **Artifact:** spec.md

- **YYYY-MM-DD — <short title>**
    - **Artifact states:** <approved behavior>
    - **Shipped behavior:** <verified change>
    - **Reason:** <why it changed and why the artifact was not edited>
    - **Status:** open
```

Under `committed`, commit changed artifacts alone before tests or the renewed convergence pass. Under `local`, update
only `<git-common-dir>/agentics/work/<folder>` and never stage. Require `agx flow enter gate` to exit 0 again. Report
`Reconcile: <A> applied, <U> left open`. Open entries neither repair stale approvals nor reduce Step 9 gaps.

After a post-review artifact-only reconciliation, pin the new HEAD and rerun Step 9 with `--spec-only`, even for local
storage. Spend no non-gate re-run budget and do not rerun tests or Standards/Security for this Markdown-only change.
Recheck actual code changes normally.

## Step 6: Refresh docs

The refresh is a process gate. Listing the option or cost does **not** count as a prior decline. Before or during
refresh, the user's **first** plain request to skip it while continuing gets **only** one sentence warning that the docs
may no longer match the diff and a wait. On a second decline report the waiver and reason or `none given`. Explicit
`--no-docs` selects that waiver after the same warning without waiting.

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
Step 3 does. Repeat the small-fix checks after each commit.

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

Only Step 2 can admit this path. Verify the tests and Git evidence even without a PR. Omit work-folder, reconciliation
and convergence status lines. Explain the three skipped steps in the closing sentence. Give Option 2 these four lines:

```text
Small fix: <the one sentence>
Why: <verified reason>
Signals: one sentence; one concern; no interface, contract, trust-boundary, or data-handling change; covered by <test>; <F> non-test files, <L> changed lines, largest <P>% of a file
Red commit: <sha> | n/a: not a bug fix | n/a: test declined; <check> failed before the change | n/a: test declined; covered by <test>
```

For a hook rejection use `Red commit: n/a: hook rejected failing test` and include the complete redacted `Red-Run:`
block in Verification.

## Step 11: Propose the next step

Read [propose-and-execute.md § Step 11: Propose the next step](propose-and-execute.md#step-11-propose-the-next-step)
before doing this step.

## Step 12: Execute the choice

Read [propose-and-execute.md § Step 12: Execute the choice](propose-and-execute.md#step-12-execute-the-choice) before
doing this step.

## Step 13: Clean up the worktree

Read [propose-and-execute.md § Step 13: Clean up the worktree](propose-and-execute.md#step-13-clean-up-the-worktree)
before doing this step.
