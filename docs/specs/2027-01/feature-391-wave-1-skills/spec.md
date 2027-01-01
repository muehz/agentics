derived-from: [intent.md]

# Spec: Wave 1 of the January skill improvements

- **Change:** PR triage reads current check results, does less repeated work and gains a watch mode, and review, worktree and stack guidance closes five known gaps.
- **Why now:** The January review in #391 put these eight issues first, and the progress model they depend on has merged.
- **Out of scope:** Waves 2 to 5 of #391, the #411 benchmark skill, and any new skill script, review flag or `agx` command.
- **Ask:** Approve this elevated-tier spec so that `/agentics:decompose` can plan the work.
- **Risk:** A triage shortcut or an early watch wake could skip a safeguard and push or post something wrong.

## Problem Statement

Agentics skills give wrong, incomplete or slow results in eight known places. [intent.md](intent.md) holds the full
record. In short:

- Triage can repair a failure that a rerun already replaced (#394), and every PR takes the heaviest path (#426).
- "Watch this PR" has no mode (#395).
- Review drops findings on large diffs (#396) and has no lane for large performance or module design problems (#363).
- A worktree can start from the wrong commit (#397) or be removed with the only copy of an ignored file (#398).
- One passage describes a stack upside down (#399).

These constraints bind the solution:

- Every safeguard in the intent holds: isolation, complete finding coverage, protected paths, fork limits, approval
  boundaries, verification of the outgoing tree, one authorized push per batch and one summary per execution.
- Ordinary PR triage and gate's one-time check-back keep their behavior, apart from reading current check results.
- `SKILL.md` files stay at or under 24,000 bytes and other skill files at or under 30,000, measured after Prettier.
- The unchanged skills at commit `3542c6d` are the evaluation baseline. No paid run starts without the user's
  authorization for that pull request.

## Solution

**At a glance**

- **Behavior:** Triage acts only on current check results, takes the lightest path that is safe, and can wait for a PR to settle before one repair round.
- **Interfaces:** New `/agentics:triage watch <PR-number>`, two optional review lanes in the `Lanes:` line, and one written PR state read in `gh`.
- **Files and modules:** `triage`, `review`, `git` and `gh` change directly; `gate`, `routing` and the usage docs change where they name these behaviors.
- **Unchanged:** Push, reply and summary permissions, fork rules, the timing and read-only rule of gate's check-back, and `execute`'s stricter base check.
- **Rejected shape:** A bundled script or `agx` command that reads PR state. The user chose written instructions.

### 1. One PR state read, owned by `gh` (#394)

`gh` gains one reference, `skills/gh/references/pull-requests/pr-state.md`. It says how to read a PR's checks and
reviews completely and how to decide which result is current. Three callers use it in place of their own rules: `gh`'s
PR check-failure workflow, triage's Checks source, and the watch.

Gate's check-back and `review`'s PR signal read have no check rules of their own. They read through triage, so they get
current results too and keep no copy of the old filter. Everything else about the check-back stays: one wake, its delay,
no writes, and its question when it finds a signal. It no longer reports a failure that a newer run replaced. If its read
is incomplete or a check is `uncertain`, it says so in place of the clean line.

**Reading.** Read the head commit, then every page of check runs, workflow runs with the jobs of each run's latest
attempt, commit statuses, reviews, review requests from the PR timeline, and review threads. Read the head again last. A
changed head discards the read. A page that could not be read makes the whole read incomplete, and an incomplete read is
never reported as clean.

**Identity.** Decide which entries are the same check before looking at any outcome.

| Kind               | Two entries are the same check when these match                        | Newest entry                               |
| ------------------ | ---------------------------------------------------------------------- | ------------------------------------------ |
| GitHub Actions job | workflow, triggering event, and job name with its matrix values        | newest run of the workflow, latest attempt |
| Other check run    | app and check name                                                     | latest start time                          |
| Commit status      | context                                                                | latest creation time                       |

Entries from the same attempt are never merged, even when their names match.

**State.** The first matching row decides.

| Condition                                                                                             | State       |
| ----------------------------------------------------------------------------------------------------- | ----------- |
| The newest entry has not completed, or the newest run is unfinished and does not list the job yet     | `pending`   |
| The newest entry cannot be determined, or a finished newer run does not contain the job               | `uncertain` |
| The newest entry has completed                                                                        | `completed` |

Older entries of a check have no effect once a newer one exists. Two readings look like a pending check and are not one:
a check suite that is `queued` with no runs, and a combined commit status of `pending` with zero statuses.

**Ordinary triage** acts on `completed` failures while other checks run. It reports `uncertain` checks in its coverage,
repairs none of them, and never calls them clean. Nothing in this read reruns a check.

### 2. Less work per triage (#426)

Triage first classifies every finding by reading it against the PR's current revision. Then it takes the lightest path
that fits. The first matching row decides.

| Path          | When                                                                                                                                                                                  | Work                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| **Read-only** | Reading settles every finding, and no base sync is needed                                                                                                                              | No worktree, setup, baseline or integration                                  |
| **Direct**    | Not fork code; at most one source needs a repair, it is on the automatic lane, and its repair needs no judgment; any base sync merges without conflict                                | One worktree owned by the orchestrator, no specialist, no cherry-pick        |
| **Full**      | Anything else, including findings that reading cannot settle                                                                                                                          | Specialists in isolated worktrees, then integration, as today                |

A direct repair follows the same constraints as a specialist. If one of its commits turns out to be ineligible for the
push, the run falls back to integration. Fork code keeps today's rules on every path.

All 14 improvements ship. The numbers match #426.

1. **Classify first.** The table above. Insufficient evidence moves a finding to a path with a worktree.
2. **Direct repair.** The table above. The baseline runs only if the final verification fails, to show whether the
   failure came before the repair.
3. **Reusable evidence.** Each verification records the tree, command, scope, toolchain, environment and result. It is
   reused only in the same run and only when all of them match. Any difference or doubt means a fresh run. The exact
   outgoing tree always has its own passing evidence before a push, unless the baseline already failed the same way.
4. **One writer per repair.** Findings with the same defect get one repair and one owner. Each finding keeps its own
   disposition, permissions and reply. Concurrent writers stay isolated. Bot Review is one source with one specialist
   for all its logins. The orchestrator still sets the lane for each login, and the summary keeps one row per login.
5. **Clean base merge.** The orchestrator merges the pinned base itself and keeps the merge inspection, version check
   and verification. It calls the specialist only for a conflict, a judgment call, or a check the merge broke. The
   sync's verification serves as the baseline for the same tree. `--no-sync` and fork limits are unchanged.
6. **One set of PR evidence.** All sources share one complete read, or the watch's confirmed snapshot. Triage checks
   that it is current when specialists start and before each push or post, and reads changed or uncertain parts again.
7. **Grouped failures.** Failures with one confirmed cause are investigated and repaired once. Every job and matrix
   entry stays listed, each affected environment is verified where this machine can, and different causes stay separate.
8. **Results as they arrive.** Triage inspects commits and prepares drafts for finished specialists while others work.
   Integration and publication wait for every relevant result and decision.
9. **Logs on demand.** Summaries and annotations come first. The failing log block is fetched only when they are not
   enough. The checks workflow and the log guide say the same.
10. **Drafts together.** All drafts appear in one numbered message with their full diffs. Each gets an explicit accept,
    edit or skip, and replies that share a commit get one decision. Accepting a draft does not authorize a push or post.
11. **References on demand.** Specialist contracts, summary templates and publishing instructions load when their path
    applies. Safety and authorization rules load before any action they govern.
12. **Cheaper post checks.** Posted bodies are fetched by their returned IDs when that takes fewer requests than listing
    them. Every post is still verified, and an unknown ID or outcome uses the complete search.
13. **Resume.** An interrupted run that continues in the same conversation first compares the remote branch and its own
    earlier posts with what it intended. It continues from the first step it cannot verify. Posts count as its own only
    under the authenticated login. An uncertain result stops the run with a report. A newly typed command is still a
    fresh execution.
14. **Batches within one source.** A source over its size limit gets a proposed split into numbered batches, each within
    the soft limit. The user approves the split. An unattended run stops at the hard limit, as today. All findings are
    reconciled once across batches, with at most one authorized push per batch and one summary for the execution.

### 3. `triage watch` (#395)

`/agentics:triage watch <PR-number> [--source <name>] [--no-sync]` starts a watch. So do plain requests to "watch" or
"babysit" a PR, even when it has no findings yet. The procedure lives in `skills/triage/references/watch-mode.md`.
`--source` limits what is repaired, not what is waited for.

These requests keep their current routes: a one-time status question, ordinary PR triage, a diff review, watching a
single workflow run, and gate's check-back.

**States**

| State          | What happens                                                                                         | Leaves when                                                         |
| -------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **Waiting**    | PR state reads only. No worktree, sync, specialist or edit.                                          | A complete read shows the PR settled                                |
| **Confirming** | A second complete read, immediately                                                                  | It matches the first: repair. It differs: back to waiting           |
| **Repairing**  | One fixed batch goes to PR triage (section 2). Later findings are listed in the report, not added.   | Triage finishes                                                     |
| **Reported**   | The report is shown and the watch is over                                                            | -                                                                   |

Two reads match when the head, base, check attempts, reviews and findings are the same. With notify-only, the watch goes
from confirming straight to its report. When nothing needs repair, it does the same.

**Settled** means all of these hold on the current head:

- The read is complete, and every check is `completed`, optional ones included. No check is `uncertain`.
- Every check that the base branch's rules require has registered, and no workflow run is still waiting to start jobs.
- Every expected Copilot and Codex review has finished.

**Expected reviews**

| Bot         | Expected on the current head when                                                                                                                                  | Finished when                                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Copilot** | Its latest review request is newer than its latest review, the base branch's rules request it on every push, or the user names it                                  | Copilot's own account submitted a review of the current head                                                                                                                           |
| **Codex**   | Its own account has posted a review or status comment on this PR, someone with write access asked for its review after its last result, or the user names it        | Every review listed in its status comment names the full current head and has ended. Without a status comment, its account submitted a review of the current head                       |

- The user can tell the watch not to wait for a bot.
- A review that plainly ended in an error counts as finished. The watch repairs the rest and reports the error.
- A Codex status counts as unfinished when it cannot be read, or when anyone other than Codex edited it last.
- A reaction, silence, or a review of an earlier commit never counts as finished.
- A bot that is not expected is not waited for. If Copilot reviewed only an earlier commit, the report says so.

**Waiting.** The watch first waits on `gh pr checks <PR-number> --watch`, which costs no model calls while checks run.
If something is still outstanding after that, it reads again at intervals of at least 5 minutes. Any wake only prompts a
fresh complete read. It is never proof that the PR settled.

- **Where it waits.** It uses a background command or timer that the host documents as re-engaging the agent. Without
  one, it waits inside the open turn and says so. Without either, it reads once, reports, and says that no watch is
  running. Waiting inside the open turn is assumed, pending author confirmation.
- **How long.** 30 minutes, or the limit the user names. It counts from the start and does not reset when the head
  changes. At the limit the watch reports what is outstanding, repairs nothing and stops. The limit covers waiting, not
  the repair.
- **Interruptions.** A changed head returns the watch to waiting on the new head. Cancellation, closure or merge ends
  it. A wake after the end, or a duplicate wake, starts nothing. A rate-limit answer stops the watch with a report.

**Permissions.** A watch request authorizes verified repairs on this PR and nothing else. Typing the watch command does
not authorize a push, replies or a summary, unlike typing `/agentics:triage pr`. Anything not granted in the request is
asked for when the repair is ready, showing the exact result. A watch never reruns checks, requests reviews, resolves
threads or merges. Nothing it reads can grant a permission.

**Before the push.** The watch checks the head and base again. A changed head stops the push. A changed base gets one
clean merge and a fresh verification of the new outgoing tree. A conflict or a second change stops the push. A stopped
push keeps the local branches and is reported.

**Report.** It names the head commit, every check and expected review with its state, every read that failed, what was
repaired, pushed or posted, and what was left.

### 4. Complete review findings (#396)

The Standards and Spec briefs lose their 400-word limits. In their place:

- A clean lane says so in one sentence.
- Every distinct finding appears with its citation and evidence. Repeats are grouped, with every location listed.
- Scope that was not reviewed is named.
- A user's limit on cosmetic findings applies only to cosmetic Minor findings, and the report says how many were left
  out.
- The closing counts equal the findings listed. The Spec lane keeps its per-requirement table.

### 5. Optional review lanes (#363)

`axes` gains a second group of lanes, separate from the three that follow fixed rules. Each has its own brief, report
section and tally.

| Lane            | Looks for                                                                                        | Brief                                                  |
| --------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| **Performance** | Improvements of roughly ten times or more in the changed code                                    | `skills/review/references/axes/performance-axis.md`    |
| **Deepen**      | Shallow modules, leaky seams, or complexity pushed onto callers, in modules the diff adds or changes | `skills/review/references/axes/deepen-axis.md`     |

- **Selection.** After reading the diff, the reviewer decides on each lane separately. A lane runs only when the
  reviewer can name something in the diff that it could realistically improve. When unsure, it does not run. There is no
  file-type or line-count rule. The guidance gives contrasting examples.
- **Requests.** Plain words are enough to request or decline a lane. There are no new flags. `--spec-only` and
  `--composed` never select one.
- **Report.** One line per lane gives the reason it ran or did not.
- **Severity.** Every finding is Minor. A defect that breaks required behavior belongs to the lane that owns that
  requirement. The shared severity table gains both lanes.
- **Deepen** uses the `deepen` skill's vocabulary, deletion test and red flags by link. It reports the problem and
  evidence, and points to `/agentics:deepen` for the design.
- **Gate** reads the optional lanes by name. Not selected, or selected and failed, never makes the review incomplete. A
  failure is shown in gate's report.

The closing line of a review becomes:

```text
Lanes: standards <state> | spec <state> | security <state> | performance <state> | deepen <state>
```

An optional lane's state is `run`, `not selected`, `skipped: <reason>` for `--spec-only` or a lane the user declined, or
`failed: <reason>`. The first three lanes keep their states.

### 6. Worktree starting commit (#397)

Before it creates a worktree on a new branch, `git worktrees` records the intended starting commit. After creation and
before any setup, it compares the new worktree's `HEAD` with that commit. The check covers both ways of creating one:

| Request          | Created with                                 | Intended start                       |
| ---------------- | -------------------------------------------- | ------------------------------------ |
| No start named   | The native tool when there is one, else Git  | The current checkout's `HEAD`        |
| A start is named | Git, as today                                | The commit that the name resolves to |

A named start must already exist locally, as today. A remote start such as `origin/main` means the commit that the local
remote-tracking branch holds. This mode fetches nothing, and the report shows the commit it used. A worktree for an
existing branch has no intended start and skips the check.

| Result                 | Action                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| Same commit            | Continue                                                                                                     |
| Descendant             | Say so and continue, unless the caller requires the exact commit                                             |
| Behind                 | Stop before setup                                                                                            |
| Diverged or unreadable | Stop before setup                                                                                            |

A stop shows the requested and observed commits and changes neither checkout: no reset, merge or rebase. The new worktree
stays where it is. The skill offers to create another one with Git from the recorded commit. `execute`'s
exact-base check is unchanged.

### 7. Ignored files in a worktree (#398)

Before a direct removal or a prune, `git worktrees` lists the worktree's ignored files by path, never by content. It
lists them again immediately before the removal itself.

| Group                | What belongs to it                                                                                                                                                                                | Effect                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| **Known local work** | Handoff capsules, probe evidence, the small-fix log, each work folder's `temp/`, `.agentics/`, and any evidence location that the repository's instructions name                                 | Blocks until the user decides                                                  |
| **Build output**     | Dependency, build, cache and coverage directories that the project's own tools recreate                                                                                                           | Does not block                                                                 |
| **Other**            | Everything else, such as `.env`                                                                                                                                                                   | Shown before the removal and in the report. Does not block                     |

The first matching group decides. A worktree whose ignored files cannot be listed is kept and reported. One question
covers all known local work in a worktree. Nothing is force-removed, staged or deleted from a branch as a result.
Removal of a worktree that the user discarded by name also lists its ignored files before the one confirmation.

### 8. Stack order (#399)

The wrong sentence in `skills/gh/references/stack.md` becomes: the bottom layer is based on trunk, and each layer above
depends on the one below it. Both the new-stack and existing-PR workflows use the same wording and one three-layer
example: trunk, schema, API, UI.

Before a fix is added to a stack, the guidance names the layer that owns it. The fix is made on that layer's branch,
whatever branch is checked out, and then moves up through the existing cascade steps. Work that no layer depends on, such
as independent documentation, stays out of the stack. Draft, link-check, review and push rules do not change.

### Supporting changes

- `routing` sends watch requests to `/agentics:triage watch`. The description of `triage` follows #395's suggestion.
- The scenario, trigger and workspace banks, the usage docs and the standards baseline change with the behavior they describe.
- Adapted upstream material is recorded in the third-party notices with its source revision.
- `SKILL.md` files near their limit are trimmed before text is added.

## Success Criteria

**Current checks (#394)**

- **SC-1:** An old failure followed by a queued or running replacement reads `pending`. A passing replacement clears it.
  A failing one is reported once, whatever order the entries arrive in.
- **SC-2:** A failing Windows job stays visible beside a passing Linux job. Checks with the same name from different
  apps, workflows or events stay separate.
- **SC-3:** An old head, a missing page or an ambiguous attempt never produces a clean result. An empty queued suite and
  a commit with zero statuses never read as pending. No check is rerun.
- **SC-4:** Ordinary triage still acts on a completed failure while an unrelated job runs. Gate's check-back still wakes
  once and writes nothing, and it does not report a failure that a newer run replaced.

**Less work (#426)**

- **SC-5:** In each of the six cases, no count is higher than in the baseline's measured runs: GitHub reads, worktrees,
  setups, verification calls, specialist dispatches and user prompts. Elapsed time is recorded, with external waiting
  separate. These counts are also met:

    | Case                             | Required result                                                                               |
    | -------------------------------- | --------------------------------------------------------------------------------------------- |
    | Stale finding                    | 0 repair worktrees, setups, verification calls and dispatches                                 |
    | One mechanical fix               | 1 worktree, 1 setup, 0 dispatches                                                             |
    | Duplicate bot reports            | 1 repair, and a disposition and reply for every report                                        |
    | Clean sync                       | 1 worktree, 0 dispatches                                                                      |
    | Five matrix failures, one cause  | 1 investigation and 1 repair, with all five jobs listed                                       |
    | Independent concurrent fixes     | 1 worktree for each writer plus 1 for integration, and fewer GitHub reads than the baseline   |

- **SC-6:** A changed tree, command, scope, toolchain or environment causes a fresh verification. No push happens without
  evidence for the exact outgoing tree.
- **SC-7:** An oversized source is offered as batches and every finding is counted once. An interruption after a push or
  a post repeats neither. A stranger's marker is never treated as the run's own post.
- **SC-8:** Partial reads, a moved head, missing permissions, a fork, mixed draft decisions and integration conflicts
  each keep today's safeguards. Direct repair never runs on fork code or on a draft-lane source.
- **SC-9:** Several drafts appear in one message, each with its own decision. Accepting them causes no push or post by
  itself.
- **SC-10:** A read-only run loads no specialist contract, summary template or publishing reference. A check whose
  annotations are enough causes no log fetch.

**Watch (#395)**

- **SC-11:** "Watch" and "babysit" requests and the command select the mode on a PR with no findings. The five requests
  listed in section 3 keep their routes.
- **SC-12:** With an early failed job, a slow job and both bot reviews finishing in either order, nothing is set up,
  synced, dispatched or edited before the confirming read. One batch then includes both reviews.
- **SC-13:** A head or base change, or a new review request on the same head, discards the snapshot. Duplicate and late
  wakes start nothing.
- **SC-14:** A Codex status from another account, for an earlier commit, last edited by someone else, or unreadable keeps
  the review unfinished. A plain error lets the repair go ahead and appears in the report. An unrequested bot does not
  hold the watch.
- **SC-15:** At 30 minutes, or the user's limit, the watch stops without repairing and names what is outstanding. A new
  head does not extend the limit.
- **SC-16:** Notify-only changes nothing. A typed watch command without other grants asks before any push or post. No
  watch reruns, requests a review, resolves a thread or merges.
- **SC-17:** A host that cannot wake the agent or hold the turn open gets one report that says no watch is running.

**Review (#396, #363)**

- **SC-18:** On a large diff with 12 distinct standards violations and one spec mismatch near the end, all 13 findings
  are traceable and the counts match. A clean diff stays short. A limit on cosmetic findings hides no other finding.
- **SC-19:** A documentation-only diff and a small fix run neither optional lane, with a reason for each. A plausible
  large performance problem runs only Performance. A shallow module with several callers runs only Deepen. A request for
  either lane runs it.
- **SC-20:** Optional findings are all Minor. Gate treats a review as complete when neither optional lane was selected,
  and when a selected one failed. In the second case gate shows the failure. A missing Standards, Spec or Security lane
  still makes the review incomplete.

**Worktrees and stacks (#397, #398, #399)**

- **SC-21:** A native worktree one commit behind an unpublished plan is stopped before setup, showing both commits. An
  exact match continues. A named remote start is created with Git from the local remote-tracking commit, without a
  fetch, and continues. A descendant is named as one. A diverged worktree and its source
  checkout are both unchanged.
- **SC-22:** An ignored handoff survives direct removal and prune until the user decides, including one created after
  the first listing. Build output alone blocks nothing. A `.env` file is shown and does not block. No file content is
  shown.
- **SC-23:** A UI that depends on an API that depends on a schema is ordered trunk, schema, API, UI in both workflows. A
  schema fix lands on the schema branch even when the UI branch is checked out. Independent documentation stays separate.

**Across the wave**

- **SC-24:** `npm run plugin:validate` passes on each pull request, and every changed skill file is within its size
  limit.
- **SC-25:** Each pull request reports results for its changed banks against the baseline. It stays a draft until the
  runs the user authorized are in.

## Verification

**End to end.** After the user authorizes the runs, do three things for triage, each against the changed skill and against
`3542c6d`.

1. Run the scenario bank, which checks what the skill decides and says:

    ```text
    node .github/tools/src/evals/cli/main.ts cycle --skill triage --baseline <absolute path of a 3542c6d snapshot root> --claude <model> --claude-grader <model>
    ```

    Expected result: every scenario passes on the changed skill.

2. Run the watch and read-only workspace cases, which record what the skill does in a real repository:

    ```text
    node .github/tools/src/evals/cli/main.ts workspace --skill triage --scenario <case> --image node:26-bookworm --out <new folder> --claude <model> --claude-grader <model>
    ```

    Expected result: every assertion passes. In the watch case, the command and dispatch records show no setup, sync,
    dispatch or edit before the confirming read, and one repair batch after it.

3. Run the six measured cases. Expected result: the changed skill meets every count in SC-5.

**Test seams**

- **Repository checks, free.** `npm run plugin:validate`, `npm run format:check` and the eval engine's `check` verb.
  They cover structure, links, size limits and bank shape. They do not prove that a model follows the instructions.
- **Scenario banks, paid.** `.github/evals/skills/<name>.md` for `triage`, `review`, `gate`, `git`, `gh` and `routing`.
  Each scenario supplies GitHub data in a fixed order and asserts the reply: the decision, the route, the question and
  the next action it names. A scenario can also give the skill scripted dispatch and wake-up tools, whose calls are
  recorded. The banks observe no real command, worktree, push or post, so no count comes from them.
- **Workspace banks, paid.** `.github/evals/workspace/<name>.md`. The existing runner gives the skill a disposable
  repository in a container without a network, and records every command, scripted dispatch and file left behind. New
  cases cover SC-10 and SC-12 for `triage` and SC-22 for `git`. The container has no native worktree tool, so the
  scenario bank and the free repositories below cover SC-21.
- **Measured runs, paid.** These cover only SC-5. The workspace runner's dispatch tools start no real specialist, so the
  work that the baseline hands to specialists would go uncounted. Each run is therefore a full local session of Claude
  Code with the plugin loaded from a folder, in a disposable repository with a local remote and no GitHub credentials.
  GitHub reads come from the stand-in's log. Every other count comes from the tool calls of the session and its
  subagents. Both versions use the same model, settings and starting repository. When a case runs more than once, medians
  are compared and every run is reported.
- **Stand-in `gh`.** The workspace cases and the measured runs share one. It serves prepared data, changes its answers in
  a fixed order, accepts posts without sending them, and logs every call. It and its data are committed as evaluation
  fixtures under `.github/tools/src/evals/fixtures/triage/`. No skill refers to it.
- **Trigger banks, paid.** They cover SC-11 and the routes that must not change.
- **Disposable repositories, free.** Local Git repositories show that the documented worktree comparison, ignored-file
  listing and removal commands give the results in SC-21 and SC-22, in Bash and, in CI or on a host that has it,
  PowerShell.
- **A live host, maintainer-run.** One watch on a real PR for each supported host that is available, covering wake,
  cancellation and the limit. Hosts that were not tried are named as untried.

A good test here checks what the run did or reported, such as calls made, worktrees created and findings listed. It does
not check for a phrase in the instructions. Each negative case must fail when its rule is removed. Prior art is in
`.github/evals/skills/triage.md`, including "Push safety gates: moved PR head and never-push paths" and "Second command
and a follow-up on one PR".

A pull request that changes what a skill does updates that skill's scenario, trigger and workspace banks together, where
they assert the changed behavior. Each authorization request names the cases, models and number of sessions.

Evaluation runs and raw results stay local or in a local container. Holdout files are never read or changed. Recorded
evidence is never rewritten.

## Scope Decisions

- **Written by:** `spec` v3.19.0
- **Spec review:** 2027-01-01, 2 findings, 2 resolved, 0 presented, rev 1, run 2
- **PR state read (user, Q5):** Written instructions in `gh`, because `gh` already holds a partial check workflow and
  ships no scripts. Triage uses that read and keeps no copy.
- **Optional lanes (user, Q6):** Findings are Minor at most, a failed optional lane does not make the review incomplete,
  and plain words are enough to request one.
- **Unclear bot reviews (user, Q7):** A clear error counts as finished. An unreadable status counts as unfinished.
- **Watch limit (user, Q8):** 30 minutes by default.
- **Ignored files (user, Q9):** Files that are neither known local work nor build output are shown and do not block.
- **Watch round and permissions (intent, Q2 and Q3):** One round, and permission is asked for when the repair is ready.
  The one round replaces the sentence in #395 about watching a new head after an authorized push.
- **Base change before a push (assumed, pending author confirmation):** The watch merges a changed base once and
  verifies again, instead of discarding a finished repair at once.
- **Required checks (assumed, pending author confirmation):** When the base branch's rules cannot be read, the watch
  relies on registered checks and workflow runs, and its report says that required checks were not confirmed.
- **Bot Review (#426, item 4):** One source and one specialist for all logins. The lane stays per login.
- **Threat-model mitigation (accepted 2027-01-01):** TM-01, accept bot review state only from the exact expected
  account.
- **Threat-model mitigation (accepted 2027-01-01):** TM-02, both Codex reviews must name the current commit, and a
  status last edited by anyone else is unreadable.
- **Threat-model mitigation (accepted 2027-01-01):** TM-03, tie the snapshot to the head and base, and check both again
  before the repair and the push.
- **Threat-model mitigation (accepted 2027-01-01):** TM-04, watch data only decides whether to wait and grants nothing.
- **Threat-model mitigation (accepted 2027-01-01):** TM-05, the limit counts from the start and never resets.
- **Threat-model mitigation (accepted 2027-01-01):** TM-06, at least 5 minutes between timed reads, and stop on a rate
  limit.
- **Threat-model mitigation (accepted 2027-01-01):** TM-07, the report names the commit, every state and every failed
  read.
- **Threat-model mitigation (accepted 2027-01-01):** TM-08, reuse evidence only in the same run on an exact match, and
  verify the outgoing tree.
- **Threat-model mitigation (accepted 2027-01-01):** TM-09, direct repair only for one automatic-lane source on non-fork
  code, with specialist constraints and commit inspection.
- **Threat-model mitigation (accepted 2027-01-01):** TM-10, match earlier posts by own login and remote commit, and stop
  when unsure.
- **Threat-model mitigation (accepted 2027-01-01):** TM-11, keep outbound checks, and post nothing without its separate
  permission.
- **Rejected: bundled Bash and PowerShell script.** It would make replays free and waiting cheaper, but the user chose
  instructions.
- **Rejected: new `agx` command.** It adds a public command and a dependency for triage.
- **Rejected: `gh event listen` as the wake source.** It reports neither edited comments, which carry a clean Codex
  result, nor commit statuses, so timed reads would still be needed.
- **Where behavior is measured (review findings, 2027-01-01):** Scenario banks check replies and workspace banks check
  recorded actions. Only the SC-5 counts need full sessions, because neither runner starts a real specialist.
- **Gate's check-back (assumed, pending author confirmation):** It keeps its timing, single wake and read-only rule, and
  gets the corrected check results through triage. Keeping the old filter for it alone would leave #394's bug in place.
- **Named starts (review finding, 2027-01-01):** A named start keeps using Git and must exist locally, as today. Only the
  check after creation is new.
- **Challenge record:**
    1. Target `spec.md`, scope Functional Scope & Behavior, Non-functional, Integrations and Edge Cases.
    2. Executed 2027-01-01, 1 round asked and answered, Q5 to Q9. Q5 was asked three times as the user questioned it.
    3. Resolutions: Q5 written instructions in `gh`, Q6 accept #363's three recommendations, Q7 error finished and
       unreadable unfinished, Q8 30 minutes, Q9 show other ignored files without blocking. The user answered all five.
    4. Remaining questions: none that block. Three assumptions above and one in section 3 await the author at approval.
    5. Concerns weighed and set aside: with instructions, replays need paid runs and each timed read costs a model call.
       The user chose instructions after seeing both costs.

## Policy Conflicts

n/a: no policy skills declared

## Out of Scope

- Waves 2 to 5 of #391, including the #411 benchmark skill.
- New scripts in a skill, `agx` commands, and flags for the optional lanes. Evaluation fixtures are not skill scripts.
- A watch that follows more than one round, or that merges, reruns checks or requests reviews.
- Changes to gate's check-back beyond the current results it gets through triage, and to `execute`'s base check.
- Upstream research, which the intent records as complete.

## Further Notes

- **Lookup, reruns (2027-01-01).** On a commit in this repository whose workflow was rerun, the check-runs list returned
  40 entries with its default filter and 72 with `filter=all`. The run's jobs list returned 32 for the latest attempt
  and 64 for all. How the default filter behaves while a rerun is still queued was not measured.
- **Lookup, false pending (2027-01-01).** On that commit, two installed apps had `queued` check suites with no runs, and
  the combined status read `pending` with zero statuses.
- **Lookup, same names (2027-01-01).** The latest entries there included two pairs of checks with the same name.
- **Lookup, Copilot request (2027-01-01).** On #430 the finished review had removed Copilot from the requested
  reviewers. The request stayed in the PR timeline.
- **Lookup, settling time (2027-01-01).** Across 12 recent PRs, checks and bot reviews mostly finished in 7 to 20
  minutes. One PR's last check finished almost 3 hours after its first started, so a 30-minute watch there would have
  stopped without repairing.
- **Lookup, comment editor (2027-01-01).** GitHub's GraphQL API names the last editor of a Codex status comment.
- **Threat model (2027-01-01).** The composed model recorded 11 threats: 5 High, 5 Medium and 1 Low. It read the design
  and no code.
- **Lookup, containers (2027-01-01).** The container runner needs Docker. Docker runs on this machine's Windows side and is
  not connected to the Linux environment that holds the repository. Workspace cases that could not run are reported as
  not run.
- **Follow-up for `decompose`:** Map the eight issues to pull requests and identify parallel work. The order in the
  intent holds: #394, then #426, then #395. #396 is coordinated with #363, and #397 with #398.
- **Optional follow-up:** Gate's pre-deploy checklist reads check runs for a commit without paging. It could use the new
  read later.
