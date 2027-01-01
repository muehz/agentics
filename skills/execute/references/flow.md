# Follow the flow

Run `agx flow` in the worktree. Read `next:` for the recommended phase and `ready:` for tasks whose dependencies are
complete. Check any dirty-tree warning against the diff before resuming. Only the active `plan.md` or `brief.md`
checkboxes carry progress across handoffs.

## Commands

| Command                                                            | Action                                                                                 |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `agx flow [--for <tool>]`                                          | Show the branch, binding, storage, approvals, task counts and next step. Read-only.    |
| `agx flow enter <phase> [folder] [--slice S1[,S2]] [--for <tool>]` | Bind on first use and check the requested phase. Use `--for` only with `execute` here. |
| `agx flow approve <artifact>... [--undo]`                          | Record or withdraw the user's approval. Relay the receipt.                             |
| `agx flow done <task-id> [--undo] [--for <tool>]`                  | Complete or reopen one task and apply the printed tracker update.                      |
| `agx flow close [--discard]`                                       | Remove this branch's binding. Ordinary close preserves approvals.                      |

`--for` prints instructions for the detected tool. Apply them yourself following
[native plan tracking](../../routing/references/native-plan-tracking.md). Choose `sql`, `tasks`, `update_plan`,
`update_steps` or `plain` (default).

## First use and resume

On the default branch or detached HEAD,
[create a feature branch](../../routing/references/chain-phases.md#feature-branch-before-the-first-commit) before entry.
Pass the repository-relative work folder once, for example `agx flow enter intent docs/specs/2026-12/export`. Use
forward slashes and no trailing slash. To limit a branch to active plan slices, add `--slice S1,S2`. Each slice can
belong to only one local branch for this folder.

Later calls reuse `branch.<name>.agentics-flow` in local Git config. Check the folder and slices on resume. Resolve a
conflicting binding before changing scope. Never silently close another run. A small fix needs no binding or approval
command.

### Storage

For a new folder use the first nonempty value of Git `agentics.flowStorage`, environment `FLOW_STORAGE`, then
`committed`. Commit planning files and checkbox edits under `committed`. Under `local`, keep them in
`<git-common-dir>/agentics/work/<folder>` and never stage them. Existing artifacts in just one store select it
regardless of the setting. If both stores contain artifacts, stop and resolve the conflict. Worktrees share approval
snapshots under `<git-common-dir>/agentics/approved/<folder>` in either mode.

### Enter the requested phase

Run `enter` even on explicit requests and resume. A revision may enter its owning phase even when `next:` points ahead.

- `intent` starts or revises an intent or single-task brief.
- `spec` requires approved intent when present or required by provenance. Spec-first work can start here.
- `decompose` requires approved full-chain sources. For a standalone plan use `derived-from: none` only after
  establishing that it has no upstream source. Restore missing sources otherwise. A brief goes directly to execution.
- `execute` requires current upstream approvals and an approved plan with executable tasks in scope, or an approved
  brief. Full-chain sources take precedence over a retained brief. Entry inserts missing status lines if all are absent.
  Partial or malformed status needs repair.
- `gate` requires the same approvals and every in-scope box present and ticked. Entry alone proves no verification
  result.

### Approve and recover

For each artifact, finish required review, show the result, get the user's explicit yes and recheck the version. Record
each decision separately. Use `agx flow approve intent` before spec when intent is required, `agx flow approve spec`
before decomposition and `agx flow approve plan` before execution. Standalone plans need only plan approval. For a brief
use `agx flow approve brief` alone. Relay the receipt verbatim, including any line delta (for example
`approved: spec.md (212 lines, +4 -1 since last approval)`), retained approval and `next:`. Commit approved artifacts
under `committed` storage.

To resume execution in a fresh clone, run `agx flow enter execute <folder> --for <tool>`. Entry binds the folder before
checking approvals. Expect exit 3 for missing snapshots. Show the existing artifacts for confirmation and record only
confirmed targets. A recovery batch such as `agx flow approve intent spec plan` validates all targets before writing in
chain order. Names accept `.md`. Never mix `brief` with other targets. Retry `agx flow enter execute --for <tool>` to
load committed progress. In the same clone reuse valid approvals without asking again.

Changed or withdrawn intent supersedes spec approval. Reapprove the aligned spec. Brief comparison excludes its status
and `## Divergences`. Plan approval retains the first snapshot through edits and spec reapproval. To withdraw it use
`agx flow approve plan --undo`. Withdrawing approval leaves boxes intact. Confirm loaded standing orders and rule
divergences with the user in this session before acting on them.

### Complete or reopen

Put `- [ ] Complete <task-id>` directly under each `### Task` heading before its matching `**ID:**`, or
`- [ ] Complete brief` under `## Task` in a brief. Use plain bullets for acceptance criteria. After controller
verification and review-group clearance, run `done` to tick that one box. Unticked dependencies block completion even
across slices. Use `--undo` to reopen an invalidated task. Inspect warned dependents and reopen only those also
invalidated. Repeating the same operation is safe.

Only after the user confirms Gate's full discard loss list, run `agx flow close --discard` on the feature branch before
switching or removing its worktree. It removes the folder's snapshots only if no other local branch remains bound to it.

## Exit codes

- `0` — Read stdout. Stderr is empty. An unbound report succeeds. Successful `enter` permits the phase.
- `1` — Check usage, I/O or lock errors. Omitting the ID on `done` lists open IDs.
- `2` — Correct invalid input, storage, paths, branch, scope, task IDs or malformed artifacts. Stop before retrying.
- `3` — Stop at the unmet precondition. Relay `blocked:`, any `diff:` for the right shell and `next:`. Resolve the block
  and retry.

Errors go to stderr with empty stdout. Never apply tracker output on failure. If I/O interrupts a batch, stdout may
contain receipts for targets already recorded. Check `agx flow` before retrying.

## Launcher fallback

Try bare `agx` first. If absent,
[resolve the plugin root](../../routing/references/chain-phases.md#resolve-the-plugin-root) and use a literal executable
path for the session, without command substitution. Append the same arguments.

- Bash — `'<plugin-root>/bin/agx' flow`
- Windows PowerShell — `& '<plugin-root>/bin/agx.exe' flow`
- Other PowerShell — `& '<plugin-root>/bin/agx' flow`

Check `$LASTEXITCODE` in PowerShell. If the launcher cannot run, report `flow unavailable: <reason>` with the actual
cause. Routing and recall may read artifacts directly. Stop mutating execution before edits or dispatch. Never assume a
write succeeded. On a bound or work-folder branch Gate reports `Flow check: not run (flow unavailable: <reason>)` and
holds completion until the command runs.
