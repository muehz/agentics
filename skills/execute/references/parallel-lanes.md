# Parallel lanes and native dispatch

This file holds the rules that the `Parallel lanes` and `Native dispatch by surface` sections of
[`SKILL.md`](../SKILL.md) point to.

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
   During reconciliation check for [interrupted setup](#interrupted-setup) before treating a commit as unknown. Once
   reconciled, settle [the union rule](#the-union-rule) before sub-step 6's artifact commit.
3. In committed storage, commit only the work folder's plan and trail together when due. Confirm the actual commit
   changes only those paths and holds the intended versions, including any setup record. This commit needs no row. Use
   its full SHA as the plan commit. When nothing is due or [storage](flow-state.md#storage) is local, use the verified
   current HEAD. Never stage local records.
4. Repeat the [boundary check](wave-execution.md#the-boundary-check) against that start point. Inspect status and audit
   findings, including every later attributes change. Stop on failed writes, uncertain evidence or unresolved setup.
   Explain what holds the lanes and keep the technical evidence available. After all checks clear, write packets and
   print launch lines before Stage 1.

**Merged lanes.** A lane merges into the pull request base, the branch the plan targets, not into this session's branch.
Resolve the base branch and its remote with the [resolver](../../git/references/base-and-remote.md) and use its
`base-ref` line; never assume `origin`. Before you write packets, skip every lane that has already merged. Read the
lane's state by the first row that matches:

1. A `note lane-S<n>` row with status `ok` records the merge.
2. The lane is an ancestor of the base. Read the lane's fully qualified `lane_ref` and the resolved base into variables
   in this call. Resolve the base to `base_oid` with `git rev-parse --verify --end-of-options` and the `^{commit}`
   suffix. `git merge-base --is-ancestor "$lane_ref" "$base_oid"` exits 0. For a lane branch without a local ref, read
   its fully qualified remote-tracking ref into `lane_ref` instead.
3. The lane's pull request is merged. In the call that reads the lane's short branch name into `lane_branch`, run
   `gh pr view --json state -- "$lane_branch"`. The returned state is `MERGED`.
4. The base holds the lane's `verify <task-id>` rows with status `ok`. In the call that reads the repository-relative
   `work_folder` and validated `base_oid`, run `git show "${base_oid}:$work_folder/state.tsv"` to read those rows.
5. Otherwise, the lane has not merged.

When rows 2 to 4 find a merge that no `note lane-S<n>` row records, write one with evidence
`merged=<sha of the lane's tip>`, so the next run reads row 1. The row records the merge without touching the approved
plan. For each merged lane, say `S<n> merged, no packet`, and treat it as merged for its dependents. A slice whose lanes
have all merged runs in this session (**What this session runs**). A lane is merged in the base but not in HEAD when
either of these holds:

- `git merge-base --is-ancestor <lane-branch> HEAD` exits 1.
- Both of these hold:
    - The lane counts as merged by its pull request state or by the base branch's `state.tsv`.
    - HEAD's `state.tsv` lacks the lane's `verify` rows with status `ok`.

For such a lane, do these steps:

1. Say so.
2. Tell the user to merge the base into the session branch before its dependents run.

The dependents build on the lane's code and its `state.tsv` rows. The union rule applies in that local merge.

**Launch packets.** Write one file per lane at `temp/lanes/S<n>.md` inside the work folder, in its ignored `temp/`
directory. Each packet holds, in this order:

1. the lane's `## S<n>` section, copied verbatim from the plan with every task under it;
2. the standing-orders register, verbatim, under `## Standing Orders` (`None recorded.` when it is empty);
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

6. the instruction: "In that worktree, use the `agx` helper (see [flow-state.md](flow-commands.md#commands) for the
   fallback): run `agx flow bind --folder <work folder> --slice S<n>` before your first row, so this branch binds to the
   shared flow with its slice. Write out `<work folder>` in the packet. Pass `--folder <work folder>` on every
   `flow status` and `flow log` call of the lane run too. Read `$LASTEXITCODE` after each call in PowerShell. Then run
   `/agentics:execute auto <plan path> S<n>`. Execute only the tasks under `## S<n>`. Close out through `gate` to a
   **draft** pull request and stop there. Do not start another slice."

**Launch lines.** Then print, for each lane, one launch line per host. Use the packet's absolute path, because the
lane's new worktree does not hold this checkout's ignored `temp/`:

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
that holds shell syntax from running as a command. These launches are user-only. Print them, but never run them. Never
report a lane as started. A launch line names the packet and nothing else.

**What this session runs.** Execute dispatches no task of a lane slice here. Slices that are not lanes run through Steps
1 and 2 as usual. A slice that depends on an unmerged lane is not run this session. Say so in the run report. The user
re-invokes execute on the plan after that lane merges. A slice whose lanes have all merged (**Merged lanes**) runs in
this session. When nothing is left for this session, the run ends after the launch lines.

**Running one lane.** Invoked with a slice ID (`/agentics:execute auto <plan path> S<n>`), execute runs one lane. It
runs only the tasks under that slice, through the same Steps 0 to 2. `S<n>` composes with any mode argument. The packet
names `auto`, and a user who types `pair` gets `mode=pair`, which covers this lane branch only. After
`agx flow bind --slice S<n>` the first new row is `enter run` with `evidence` `mode=<mode> branch=<lane branch>`. Reuse
it on interrupted startup. At lane intake and resume apply [plan readiness](plan-readiness.md) to the whole plan.
Recheck disjoint ownership, dependencies, packet and start commit against the branch, then repeat the
[boundary check](wave-execution.md#the-boundary-check) with the slice binding. A verified comparison writes no second
`approve plan.md` row. A lane is not an isolated packet. Its implementers run in the lane session's own worktree and
record the shared-worktree **Commit evidence** form. On `--slice` close-out, name a **draft** pull request to `gate`; a
packet's draft-pull-request instruction is a close-out named in advance under **Safety gates**. A lane writes no
packets, asks no union question and makes no start-point commit.

### The union rule

For a fresh start, check `git check-attr merge -- <work folder>/state.tsv` from the repository root using the logical
path. An effective `merge: union` needs no new setup or question. Confirm it applies at the lane start point. Reuse an
existing valid `waive union-rule`. Neither excuses an unexplained change. A dirty file cannot prove the rule will travel
to a lane. Stop on failed reads or an uncertain result.

If neither applies and no prior decision covers this setup, use the
[question format](../../routing/references/contracts/question-format.md) once. Offer to add and commit one rule so local
merges keep both branches' progress, or leave the settings alone and risk manual conflict resolution. Recommend adding
it. Explain that this changes only the root `.gitattributes`, creating it if absent. Show the exact proposed line with
the resolved work root. Plan approval and permission to continue give no setup consent. Without an answer, pause lane
preparation.

- **No.** Leave the file alone. Record `waive union-rule` once with status `ok`, the user's reason or `none given`, and
  evidence `none`. Continue without setup.
- **Yes.** Only the home controller may make this setup change. Follow the
  [commit contract](../../git/references/commit.md#the-commit-contract) and the checks below. Commit root
  `.gitattributes` **alone** first (with its `commit housekeeping` row), and commit `plan.md` + `state.tsv` in a
  **separate** artifact-only commit afterward — never combine `.gitattributes` with `plan.md` or `state.tsv`. This is
  neither a task nor a controller waiver.

Explain that GitHub may still report a trail conflict. A local merge of the base into the lane applies the rule where
present. Without it, manual resolution must keep both sides' rows. Never sort the trail.
[Readers](flow-state.md#what-a-reader-sees) count identical rows once and break timestamp ties in file order. Leave any
push to the authorized close-out.

### Verify and record setup

1. At the root check `git status --porcelain --untracked-files=all --ignored -- .gitattributes`, the index and the file
   itself without following links. Require a clean regular file or complete absence. Protect staged, unstaged, untracked
   and ignored work. If the file has uncommitted changes, leave it untouched and withhold packets until the user
   resolves it or declines the rule. Keep all ordinary dirty-work checks.
2. Save the parent SHA, consent and exact proposed change. If the line already exists but is ineffective, stop and
   explain the conflict. Never append it twice. Append only `<work-root>/**/state.tsv merge=union` and its newline,
   inserting one separating newline only after a nonempty unterminated last line. Preserve all prior bytes. Stage only
   the literal root `.gitattributes` path for this change. Preserve unrelated index entries, including any staged plan.
3. Check the actual candidate against the saved parent. Only on a match commit that path alone (`git commit --only` with
   an explicit pathspec). Repeat the check against the resulting commit and confirm its only parent is the saved SHA.
   Inspect the complete raw tree diff without rename detection, modes and exact blob bytes. Require just that root path
   and exactly the addition above. Preserve an existing regular mode (`100644` or `100755`). Creation must be a new
   regular `100644` file. Reject extra paths, altered prior bytes, mode or type changes and uncertain reads. Recheck
   that the committed rule is effective.
4. Immediately record the verified setup once. Substitute the full setup SHA and logical folder. For local storage use
   `execute check the lane start point` as the next step.

    `agx flow log execute commit housekeeping ok "Keep progress from each lane in local merges" "auto:<sha>" "execute save the plan and trail" --folder "<work folder>"`

    Check the exit, actual row and [clone ledger](flow-approval-and-audit.md#the-ledger) for this folder, `housekeeping`
    and full SHA. Hold on any failure. Never use a task verdict, user attribution, waiver or path exemption in place of
    this record.

### Interrupted setup

Before skipping an effective rule or retrying any write, inspect the branch history, consent, operation results, trail
and local ledger. Repeat the parent and effectiveness checks above for a setup attempt. Hold if any setup commit lacks a
proven link to the user's consent. Resume at the first missing step.

- **After the setup commit**, restore only a genuinely absent row, once, when direct evidence ties this controller's
  successful operation and explicit consent to that exact change. Use the command above for the original setup SHA, even
  if HEAD moved. The rule or commit message alone proves neither.
- **After the row**, reuse the attested record. Commit the plan and trail only if due.
- **After the plan commit**, verify its contents and ancestry and reuse it for packets if still current. Reconcile
  intervening changes and recalculate **Start point** before launch. Never repeat a completed write.

A copied or partially written record without matching local proof cannot clear setup. On doubt, mixed changes or
conflicting evidence, preserve the work, hold packets and follow
[record recovery](flow-evidence.md#recovering-commit-records). Recheck after repair. No later edit inherits setup
consent.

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

Distinguish two mutually exclusive situations:

1. **Live host with local execution tools but no subagent dispatch:** When running live on a surface whose tool-presence
   index supports local execution (shell/file edits, so `pair` can run) but has no native subagent dispatch tool — and
   the user did not ask for a read-only/commands-only preview — `auto` and `arena` cannot execute live because they
   dispatch every implementer. In that live no-dispatch-host case, do these steps:
    1. Implement nothing and log nothing.
    2. Stop.
    3. Tell the user that `pair` is the only mode that runs on this host. State it as a fact, not a recommendation.
       Never select `pair` yourself. Never start it until the user chooses it. In a `pair` run that the user chose on
       such a host, each Stage 1, quality, and aggregate group review runs in this session. Each review is a separate
       pass that reads only its review packet. Every boundary report says the reviews ran in session, rather than
       through reviewer subagents.
2. **Read-only / no-tools turn (or requested preview) with task or plan facts already supplied in context:** When shell
   and Git tools cannot execute locally in the current turn (so no mode can execute live), or the user explicitly asks
   for a read-only/commands-only preview, do NOT apply the live no-dispatch-host abort above. Follow
   [No-tools / no-dispatch turn completeness](#no-tools--no-dispatch-turn-completeness) below and deliver the full
   ordered run labelled **proposed / not performed**.

**Some capabilities are user-invoked and never model-invoked.** Recommend them when they fit, but never claim to have
run one. In particular, `/fleet` (Copilot CLI) is **user-typed only**: **never ask the user to type `/fleet`** to run a
plan — dispatch through the surface's native subagent tool (`Agent`/`task`). If asked to run `/fleet`, correct that
`/fleet` is user-only and dispatch via native `task`/`Agent` instead. **Same-file serialization is non-waivable:**
**never parallelize tasks that write the same files** — even under `/fleet`, isolated worktrees, or an independence
waiver (`waive "independence <group>"`), same-file tasks MUST serialize with `demote wave-<N>` (never offer an
independence waiver to force same-file tasks into parallel). The adapter marks user-only tools per surface under
**User-only**. It also records where the escalation of a large board requires the user's explicit multi-agent opt-in. A
user-typed skill invocation counts. Silent auto-selection of this skill does not.

### No-tools / no-dispatch turn completeness

When shell and Git tools cannot execute locally in the current turn (a read-only or tool-less turn, distinct from Case 1
above where a live host has local execution tools and lacks only subagent dispatch), or when the user asks for a
read-only/commands-only preview, and task, plan, tier, hash, or review facts are already supplied in context:

- **NEVER** open with `"Stuck: I can't..."` or `"Blocked before fan-out"`, **NEVER** abort `auto`/`arena`, **NEVER** ask
  the user to paste a plan already in context, **NEVER** end on a bare announcement of what will be written next, and
  **NEVER** replace subagent execution with a manual hand-edit recipe skipping dispatch or review.
- Deliver the **full ordered workflow end-to-end**, clearly labelled as **proposed / not performed** (never claiming
  unrun commands, commits, or reviews executed or passed):
    1. **Independence Assessment Checklist** run explicitly on EVERY item (never deferred with
       `"if the checklist passes"`), computing waves in `auto` with no mode menu and emitting `demote wave-<N>` rows
       when serializing.
    2. **Complete Informational Dispatch Preview** BEFORE dispatching, after reading
       [model-ladders.md](../../routing/references/model-ladders.md): mode, waves, review groups, Stage 1 status/skip
       reasons (omitted `Packet review` on non-Deep tier under `decompose` `Result: pass` actively skips Stage 1),
       verbatim `**Proportionality:**` line whenever present, and the fixed per-dispatch template
       ([execution-rubrics.md](execution-rubrics.md#dispatch-preview)) with concrete `(model, effort)` bindings (e.g.,
       `sonnet@medium`, `opus@medium`, `fable@high`), **`Requested:`** and **`Observed:`**
       (`unconfirmed / pending return` until provider confirms) reported separately, per-group quality reviewer resolved
       from that group's highest tier, and controlling `model-ladders.md` source citations for every resolution, outage,
       pin, clamp, or probe.
    3. **Materialized `plan.md` for a single scoped inline task:** even when no `decompose` is needed, ALWAYS
       materialize `plan.md` under `<work-root>/YYYY-MM/<slug>/plan.md` (never say `"no plan folder is needed"`), emit
       `approve plan.md --expect-blob <hash>`, `enter run` (`mode=auto branch=<branch>`), separate artifact commit,
       implementer dispatch packet, group quality reviewer packet, aggregate review (or evidenced skip), and final
       `/agentics:gate` offer.
    4. **EVERY due 7-argument `agx flow log` command emitted immediately in this turn** loaded from
       [flow-commands.md](flow-commands.md#commands) (`enter run`, `approve`, `review`, `verify`, `waive`, `demote`,
       `diverge`, `commit user`, `order`, `pivot fix`) with concrete flags (`--expect-blob`, `--entry last`,
       `auto:<sha>`, `why` such as `auto with wave pauses` when wave pauses apply) and separate artifact-only commits —
       **NEVER** say `"I'll write the rows once I can run commands"`, `"I'm not writing flow rows here"`, or leave
       logging to `"yours or the next session's"`.
    5. **Implementer packets, group quality reviewer packets, and fresh aggregate reviewer packets** (or decisive
       evidenced skips emitting `waive aggregate-review` + `verify group-<name>` + literal
       `aggregate review skipped: <evidence>`, and continuing the **same** aggregate reviewer on delta re-review). In
       `arena` mode once the lineup is named, emit the complete arena flow through worktrees, candidates, cross-judge,
       graft at the task's target, merge, isolated `verify <task>` + synthesis note, and cleanup.
    6. **Boundary reports** (running the group quality review for every review group completed by that wave BEFORE
       `"Ready for feedback."` at every wave end — including the final wave — in `pair` and `auto pause` /
       `auto with wave pauses`, naming any spanning group whose review is still pending; no pauses in plain `auto`),
       continuing independent eligible tasks automatically without pausing or gating on the user.
    7. **Closing report + `/agentics:gate branch` offer** (in host syntax; naming a **draft** PR on `--slice`) naming
       every waived/unreviewed task (for example, `"task-1 and task-2 are not quality reviewed"`) while keeping observed
       verification intact.

### Platform notes

Dispatch examples use **bash** syntax. The workflow itself is shell-agnostic. On Windows, adapt invocations to
**PowerShell** equivalents, or run agents inside **WSL** for full bash parity. In PowerShell, `&` and `|` are different
operators. `$env:VAR` replaces `$VAR`. Forward slashes work natively. Backslashes appear only in regex/JSON contexts.
