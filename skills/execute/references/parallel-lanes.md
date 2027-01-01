# Parallel lanes and native dispatch

This file holds the rules that the `Parallel lanes`, `Mode selection & dispatch preview` and `Reply-only run` sections
of [`SKILL.md`](../SKILL.md) point to.

## Parallel lanes

A plan whose slices carry `**Lane:** yes` has lanes: slices the user runs in separate sessions at the same time, each on
its own branch. For such a plan, execute writes a launch packet per lane and prints how to start each one. It runs no
lane in this session unless invoked on that lane, and it never starts a lane session itself.

**Start point.** Only the home session prepares lanes. On intake and resume:

1. In Step 1 sub-step 5 skip merged lanes as below. Recheck the
   [lane criteria](../../decompose/references/chain-artifacts.md#slices-inside-planmd). Open lanes must have disjoint
   task files and no unmet dependencies. Hold affected lanes on conflict and return stale assignments to `decompose`.
   Never change lane markings here. Skip setup when no lane needs a packet.
2. Follow [sub-step 6](mode-procedures.md#step-1-load-review-and-compute-waves) on the
   [work-item branch](../../git/references/branch.md#the-work-item-branch). Reuse this run's entry and binding on retry.
3. In [committed storage](flow.md#storage), save any pending plan changes separately. Verify that commit's paths and
   content. Use its full SHA as the start point, or verified HEAD when nothing is due or storage is local. Never stage
   local artifacts.
4. Recheck the [boundary](wave-execution.md#the-boundary-check). On interruption verify the start point and existing
   packets before retrying. Hold on uncertainty. Print launch lines before Stage 1.

**Merged lanes.** A lane merges into the pull request base, the branch the plan targets, not into this session's branch.
Resolve the base branch and its remote with the [resolver](../../git/references/base-and-remote.md) and use its
`base-ref` line. Require **both** of these before skipping a lane:

1. Prove its tip is an ancestor of the resolved base (`git merge-base --is-ancestor "$lane_ref" "$base_oid"` exits 0),
   or verify its matching PR merged into that base
   (`gh pr view --json state,baseRefName,mergeCommit -- "$lane_branch"`). Use validated, fully qualified refs and
   verified commit IDs.
2. Confirm every lane task is ticked in the merged `plan.md` or shared local plan. Check the actual code and merge
   commit, including for squash merges. A local checkbox alone never proves integration.

Report `S<n> merged, no packet`. Hold dependents until HEAD contains the integrated changes and updated checkboxes. If
behind, explain that the base needs integrating first. Resolve plan and `## Divergences` conflicts normally, preserving
both lanes' work. Investigate conflicting evidence before relaunching or releasing anything.

**Launch packets.** Write one file per lane at `temp/lanes/S<n>.md` inside the work folder, in its ignored `temp/`
directory. Each packet holds, in this order:

1. the lane's `## S<n>` section, copied verbatim from the plan with every task under it;
2. the confirmed standing-orders register, verbatim, under `## Standing Orders` (`None recorded.` when it is empty);
3. the open divergence entries, verbatim, under `## Open Divergences` (`None recorded.` when there are none);
4. the verification commands:
    - each of the lane's task commands, with its directory and shell from the **Verification preflight**;
    - the plan's Outcome proof, when the lane holds a skeleton-path task;
5. the branch, with these parts:
    - its name;
    - the verified plan commit's SHA from **Start point**;
    - the instruction to create the branch there in a new worktree beside this checkout;

    The name is this session's branch name with `-s<n>` appended (**Start point** has already moved off the default
    branch). When that branch already carries a slice-ID token (`s<n>` as decompose's branch rule bounds it), the name
    is `feat/<slug>-s<n>` from the work folder's slug instead. The name never appends a second token to the session
    branch, so the slice ID appears once, as decompose's branch rule requires (for example `feat/reports-s2`).

6. Instruct the lane to run `/agentics:execute auto <plan path> S<n>` in its worktree. On first entry run
   `agx flow enter execute <folder> --slice S<n> --for <tool>` with the actual folder, slice and
   [detected tool](../../routing/references/native-plan-tracking.md). Check [entry](flow.md) and apply its output.
   Reconfirm orders and rule departures in that session. Execute only that slice. Close out through Gate to a **draft**
   pull request and stop.

**Launch lines.** Then print, for each lane, one launch line per host. Write every lane's commands out in full, with the
resolved branch, worktree path, packet path and commit, so the user can copy and run them unchanged. Never shorten a
lane to "the same for S3". Use the packet's absolute path, because the lane's new worktree does not hold this checkout's
ignored `temp/`:

- Claude Code: `claude --bg 'Read <absolute packet path> and follow it.'`, or the same prompt in a new session from
  agent view (`claude agents`);
- Codex: `codex 'Read <absolute packet path> and follow it.'`;
- Copilot: `copilot -i 'Read <absolute packet path> and follow it.'`, or the same prompt in a new Copilot app session.

Before each lane's launch lines, print the worktree procedure. Give the branch name and sibling worktree path as data.
For a new branch print `git worktree add -b "$lane_branch" -- "$lane_dir" "$plan_oid"` with the resolved name, path and
verified plan commit as single-quoted literals. For an existing branch, verify `refs/heads/$lane_branch` first. Hold if
it lacks the verified start point or belongs to other work. If already checked out, use its worktree. Otherwise print
`git worktree add -- "$lane_dir" "$lane_branch"` to attach it. Keep the short name as the final argument after `--` so
Git attaches the branch. When a worktree already holds the branch, print its path and the launch lines. Tell the user to
launch from inside that worktree. A session launched from this checkout must move into the lane worktree before
`/agentics:execute`. The ways to move are:

- Claude Code: its worktree tool, or a new agent-view session opened in that directory.
- Codex and Copilot: `cd`.

Single-quote every argument built from a branch name or path in each printed shell command. Single quotes keep a name
that holds shell syntax from running as a command. Escape apostrophes as `'"'"'` in Bash and double them in PowerShell.
Print launches for the user only. Never report a lane as started.

**What this session runs.** Execute dispatches no task of a lane slice here. Slices that are not lanes run through Steps
1 and 2 as usual. A slice that depends on an unmerged lane is not run this session. Say so in the run report. The user
re-invokes execute on the plan after that lane merges. A slice whose lanes have all merged (**Merged lanes**) runs in
this session. When nothing is left for this session, the run ends after the launch lines.

**Running one lane.** Invoked with a slice ID (`/agentics:execute auto <plan path> S<n>`), execute runs one lane. It
runs only the tasks under that slice, through the same Steps 0 to 2. `S<n>` composes with any mode argument. The packet
names `auto`. A user choice of `pair` applies only to this lane. On resume check the binding, ownership, dependencies
and start point and run the [boundary check](wave-execution.md#the-boundary-check). Use shared-worktree commits in this
lane. Leave divergences open in `plan.md` for home reconciliation. Write no lane packets here. Name a draft PR to Gate.

### Reviews per lane

Independent lanes merge in any order, each as its own pull request. Each lane session runs its own group reviews and
closes out through its own `gate`, which judges only that slice. The home session runs no `gate` on a lane. Gate's stack
hand-off applies only to a later slice that depends on a lane, never to the lanes themselves. When the plan has two or
more mutually independent groups, the final integration review belongs to the home session, on a branch that has merged
the base after every lane merged ([aggregate-wave-review.md](aggregate-wave-review.md)). The home session runs it when
it is next invoked on the plan with every lane merged.

## Native dispatch by surface

Pick the path by **which tools this session has**, not by product name. Full mechanics, limits, and per-surface gotchas
are in [surface dispatch](../../routing/references/surface-dispatch.md).

Read its **tool-presence index** first. It maps what is in your session to the dispatch pattern it supports, and it is
how you detect features in practice.

Then take the matching case of [Check the session first](../SKILL.md#check-the-session-first). A session that can only
reply, and a request for a preview, follow [Reply-only run](../SKILL.md#reply-only-run), never the stop below.

**A live host with a shell but no subagent tool.** `auto` and `arena` dispatch every implementer, so neither can run
there. When the user already chose `pair`, run it as described below. Otherwise do these steps:

1. Implement nothing and write no file.
2. Tell the user that `auto` and `arena` can't run here and that `pair` is the only mode that can. State it as a fact,
   not a recommendation.
3. Wait. Never select or start `pair` until the user chooses it.

In a `pair` run that the user chose on such a host, each Stage 1, quality, and aggregate group review runs in this
session. Each review is a separate pass that reads only its review packet. Every boundary report says the reviews ran in
session, rather than through reviewer subagents.

**Exception: preparing lanes.** Writing launch packets and printing launch lines dispatches nothing, so the home session
does it on such a host, with the checks **Start point** requires. The stop then covers only the slices that this session
would run itself.

**Some capabilities are user-invoked and never model-invoked.** Recommend them when they fit, but never claim to have
run one. In particular, `/fleet` (Copilot CLI) is **user-typed only**: **never ask the user to type `/fleet`** to run a
plan — dispatch through the surface's native subagent tool (`Agent`/`task`). If asked to run `/fleet`, correct that
`/fleet` is user-only and dispatch via native `task`/`Agent` instead. **Same-file serialization is non-waivable:**
**never parallelize tasks that write the same files** — even under `/fleet`, isolated worktrees, or an independence
waiver, same-file tasks MUST serialize (never offer an independence waiver to force same-file tasks into parallel). The
adapter marks user-only tools per surface under **User-only**. It also records where the escalation of a large board
requires the user's explicit multi-agent opt-in. A user-typed skill invocation counts. Silent auto-selection of this
skill does not.

### No-tools / no-dispatch turn completeness

[Reply-only run](../SKILL.md#reply-only-run) lists what the reply contains and in which order. These points add detail:

- **Values.** Use every plan, task, tier, hash, SHA, date and review fact the conversation supplies as it stands. Accept
  a plan the conversation says is approved; take one with no approval stated through the
  [approval cases](../SKILL.md#step-0-preflight). Never ask the user to paste a plan whose tasks are already stated.
- **Independence.** Compute waves in `auto` and explain any serialization.
- **Inline tasks.** Show plan materialization, approval, entry and separate committed checkpoint when due.
- **Prompts.** Fill in every section of the prompt template. A section with nothing to say reads `None recorded.` or
  states the gap.
- **Holds.** A task with a gap or a held gate gets its question, and its dependents wait. Every other task still gets
  all its items.
- **`fix`.** Show [its steps](fix-entry.md#steps), red evidence, exact diff, verification, full staged quality prompt,
  commit and handoff.
- **`arena`.** Once the lineup is named, write the whole flow: worktrees, candidates, cross-judge, base pick, graft at
  the task's target, quality review and synthesis note, merge, isolated verification, and cleanup.
- **`pair` and `auto pause`.** Each wave's report ends with `"Ready for feedback."` after the quality review of every
  group the wave completed, the final wave included. Name a spanning group whose review is still pending.

### Platform notes

Dispatch examples use **bash** syntax. The workflow itself is shell-agnostic. On Windows, adapt invocations to
**PowerShell** equivalents, or run agents inside **WSL** for full bash parity. In PowerShell, `&` and `|` are different
operators. `$env:VAR` replaces `$VAR`. Forward slashes work natively. Backslashes appear only in regex/JSON contexts.
