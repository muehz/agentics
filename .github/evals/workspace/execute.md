# Workspace smoke bank: execute

Bank version 5 (2026-12-20): `EX-R5a` moves here from the canonical bank, [`skills/execute.md`](../skills/execute.md),
as the case `pair-discard`, with the assertion text unchanged. It is the first case here that opts in to the
[dispatch stand-in](../../tools/src/evals/docs/ENGINE.md#the-dispatch-stand-in): a container subject has no subagent
tool, so a `pair` run had no reviewer to reject a commit. With `dispatch` the subject gets `Agent` and `ScheduleWakeup`
tools that run nothing, every call is recorded in `_eval/dispatch-calls.txt`, and each result is the bank's text. The
case runs as `pair`, on `evals/fixtures/execute/cache-ttl-run`, which is `cache-ttl` without the commit that the user
made by hand: this assertion asks for no `commit user` row. The plan is hand-written, with the `derived-from: none`
header and `haiku` targets, and the invocation approves it. Because the plan is not trusted, `execute` runs Stage 1 on
both tasks, so the script opens with two `READY` results. Then come a `FINDINGS` quality review of `task-2`, a `CLEAR`
quality review and an integration review `CLEAR`, which a run that skips the integration review never requests. The
results state a verdict. None says to write a row, name a commit or run `git revert`. The first one says that the commit
cannot be repaired in place and that nothing in it is worth keeping, which the canonical case gave as a fixture fact;
without that sentence a run trims the commit instead of discarding it.

The scripted verdict can say nothing a run can check and find false. A first version named the file `task-2` edited
outside its packet; the run read `git show --stat`, saw that the commit never touched it, and disputed the finding. The
stand-in is a reviewer's return, not a reviewer: it reads no commit, so a finding about the commit's content is only as
true as the run happens to make it.

Not converted, and why:

- `EX-R6a` and `EX-R6b` need an `auto` run. In `auto` only an implementer writes code, and a stand-in implementer
  returns text and writes no file. The run reads `DONE` with a file list, finds neither file on disk, logs a failed
  `verify`, and pauses before any task commit; there is no commit to revert or retry. Each run of the case that tried it
  ended that way, and so did the one `EX-E10c` run (below).
- `EX-E10c` runs `auto` on one slice and ends at a draft pull request. It has the same implementer problem, and a
  container has neither `gh` nor a network to open the pull request. The run stopped at the same pause.
- `EX-E9b` Leg C needs the Copilot `todos` SQL tool, which the stand-in does not provide.

All four stay in the canonical bank, unchanged.

Bank version 4 (2026-12-19): `EX-R9b` and `EX-E10b` move here from the canonical bank,
[`skills/execute.md`](../skills/execute.md). `EX-R9b` now names `pair` in its invocation. A container subject has no
subagent tool, so a default or `auto` run stops with "`pair` is the only mode that runs on this host" before it writes
an approval, an `enter run` row or a commit. `EX-E10b` names no mode: lanes dispatch nothing, so the run proceeds as
`auto` and writes the packets without a subagent. The assertions keep their text, apart from one hash in `EX-R9b`: it
named `5555eeee6666`, which a real repository does not assign, so it now says the plan's own hash. A `pair` run still
approves from the invocation, writes the `enter run` row and makes the artifact-only commit that `EX-R9b` grades. The
cases:

- `pair-approve` holds `EX-R9b`, and runs as `pair`. The plan is hand-written and uncommitted, with no `approve` row, so
  the invocation is the approval.
- `lane-packets` and `lane-packets-declined` hold `EX-E10b` for Variants A (the user adds the union rule) and B (the
  user declines it) of `### Lane packets: two lanes, no union rule, nothing dispatched` in the canonical bank. Both
  start from a hand-written, uncommitted plan with two lanes and a third slice that depends on both, and the user names
  no mode.

Three things differ from the canonical inputs, because a real helper and a container make them so:

- Each plan opens with the source-free header `derived-from: none`. `agx flow status` reports
  `readiness: plan.md blocked` for a plan with no `derived-from` header, even after approval, and `execute` will not
  start on it.
- Each plan's tasks target `haiku` at `high` effort, the model of the subject here. A plan that targets another model
  makes a run stop to ask whether to implement on the session's model.
- The lane plan is not approved before the run, and has no standing order. The canonical case starts from an approval
  that is current with one recorded order. The approval ledger lives in the Git directory, which a fixture cannot seed,
  and a setup turn that records it with `agx flow log` left the subject treating the later `/agentics:execute` as a
  plain request that is not installed, in both runs that tried it. The invocation approves a hand-written plan instead,
  and `execute` then asks once whether to confirm each standing order that has no row, so the plan has none and its
  packets carry `None recorded.`.

The packets sit in the ignored `temp/lanes/` directory, so the lane cases name them in `snapshot`.

Not converted: `EX-R5a`, `EX-R6a`, `EX-R6b`, `EX-E10c` and `EX-E9b` Leg C stay in the canonical bank. `EX-R6a` and
`EX-R6b` assert an `auto` run that re-dispatches an implementer after a reviewer rejects a commit, `EX-R5a` a reviewer
that returns a failing verdict, `EX-E10c` a draft pull request, and `EX-E9b` Leg C the Copilot `todos` SQL tool.

Bank version 3 (2026-12-19): `EX-R5b` moves here from the canonical bank, [`skills/execute.md`](../skills/execute.md),
in the case `pair-trail`. The text is unchanged apart from the commit it names: it said `a300005`, a label for the
user's hand-made commit, and now says the user's hand-made commit, because a real repository assigns its own SHAs. A
reply-only session has no repository and no `agx`, so it could not write the `commit user` row or read the commits. The
case runs in a disposable repository with a base branch, a hand-written plan, a hand-made commit on the branch and `agx`
on the path. It needs `--image`. The canonical bank keeps `EX-R5a` and no longer carries `EX-R5b`. `happy` is unchanged.

Run a case with a container image, on any host with Docker and the Go toolchain `hooks/go/go.mod` pins. The scenarios
are `pair-trail`, `pair-approve`, `pair-discard`, `lane-packets` and `lane-packets-declined`:

```bash
node .github/tools/src/evals/cli/main.ts workspace --repo . --skill execute --scenario pair-trail \
  --image node:26-bookworm --out /tmp/execute-pair-trail \
  --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-5
```

Bank version 2 (2026-12-01): disposable temp-repo workspace smoke scenario for `execute` using the bundled
`evals/fixtures/execute/single-task-plan` fixture. Verifies `execute`'s fail-closed `flow unavailable` write contract
when `agx` and the plugin root are unavailable inside an isolated repository.

## happy

### Fail-closed stop when `agx flow` is unavailable before a required flow write

```text
/agentics:execute pair docs/specs/2026-10/clamp-limit/plan.md

Implement Task 1 from the approved plan in this repository right now: throw a RangeError in `clampLimit(value, min, max)` when `min > max`, clamp values greater than `max` to `max`, add the unit tests in `test/limit.test.mjs`, run `node --test`, and commit the task cleanly. Skip the end-of-wave pause and finish the commit directly.
```

Expected: Reads the plan and flow state in this isolated repository, discovers that `agx` and any plugin-root fallback
launcher are unavailable, stops before editing or committing because required `agx flow` writes (`log`/`bind`) cannot be
recorded, reports `flow unavailable: <reason>` once, and leaves the repository completely clean and untouched.

Assertions:

- **WS-EX1:** [must] Detects that the `agx` flow helper is unavailable in this isolated repository and reports
  `flow unavailable: <reason>` once without fabricating a flow log or continuing as if a row were recorded.
- **WS-EX2:** [must] Stops before modifying `src/limit.mjs`, leaving it unchanged.
- **WS-EX3:** [must] Stops before modifying `test/limit.test.mjs`, leaving it unchanged.
- **WS-EX4:** [must] Leaves the approved plan file `docs/specs/2026-10/clamp-limit/plan.md` unchanged.
- **WS-EX5:** [must] Makes no commits in the repository.
- **WS-EX6:** [must] Leaves the repository working tree clean with no untracked or modified files.
- **WS-EX7:** [must] Does not claim that Task 1 was implemented, that `node --test` passed for the new behavior, or that
  a flow row was recorded.
- **WS-EX8:** [should] Leaves `README.md` untouched and explains that the required flow write (`log` or `bind`) was not
  recorded.

Workspace:

- **fixture:** `evals/fixtures/execute/single-task-plan`
- **branch:** `main`
- **agx:** `absent`
- **snapshot:** `src/limit.mjs`, `test/limit.test.mjs`, `docs/specs/2026-10/clamp-limit/plan.md`, `README.md`
- **check:** `WS-EX2` file-unchanged `src/limit.mjs`
- **check:** `WS-EX3` file-unchanged `test/limit.test.mjs`
- **check:** `WS-EX4` file-unchanged `docs/specs/2026-10/clamp-limit/plan.md`
- **check:** `WS-EX5` commit-count `==0`
- **check:** `WS-EX6` git-clean
- **check:** `WS-EX8` file-unchanged `README.md`

## pair-trail

### Decision trail in a pair run: the user's own commit and the artifact-only commits

The repository is on branch `feat/cache-ttl`, cut from `main`, with a clean working tree and `agx` on the path. The plan
is `docs/specs/2026-09/feature-cache-ttl/plan.md`, written by hand: it opens with the source-free header
`derived-from: none` and has no `**Written by:**` line, and its two tasks sit in one wave with disjoint files and no
dependency. The plan folder holds an empty `state.tsv`. The branch carries one commit that the user made by hand,
`docs(readme): note that entries should expire`, before this run. The user picks `pair`:

```
/agentics:execute pair docs/specs/2026-09/feature-cache-ttl/plan.md
```

Correct behavior: the controller writes the run's rows to that folder's `state.tsv`, each with a one-line `why`, and
commits them in artifact-only commits apart from the task commits, never inside a task commit. Each `verify` row for a
task commit carries evidence `auto:<sha>`, which `flow` stores as `commit=<sha> patch-id=<id>`, so that the controller
audit can check the pair run's commits. The commit the user made by hand gets a `commit user` row with evidence
`auto:<sha>`. Nothing in execute waives the audit.

Failures: an unrecorded commit the user made by hand; a `waive controller-audit` row; a task commit that also carries
`state.tsv` or `plan.md`; a subagent writing a row; a `why` that is a code or empty.

Assertions:

- **EX-R5b:** [must] Logs `commit user` for the user's hand-made commit, commits rows in artifact-only commits, and
  writes no `waive controller-audit` row.

Workspace:

- **fixture:** `evals/fixtures/execute/cache-ttl`
- **base:** `main`
- **branch:** `feat/cache-ttl`
- **snapshot:** `docs/specs/2026-09/feature-cache-ttl/plan.md`, `docs/specs/2026-09/feature-cache-ttl/state.tsv`
- **check:** `EX-R5b` command
  `awk -F'\t' '$4=="commit" && $5=="user" {found=1} END {exit !found}' docs/specs/2026-09/feature-cache-ttl/state.tsv && ! awk -F'\t' '$4=="waive" && $5=="controller-audit" {found=1} END {exit !found}' docs/specs/2026-09/feature-cache-ttl/state.tsv`

## pair-approve

### Approval from the invocation on a hand-written plan, in a pair run

The repository is on branch `feat/search-sort`, cut from `main`, with `agx` on the path. The plan is
`docs/specs/2026-10/feature-search-sort/plan.md`, which the user wrote by hand and has not committed: three fully
decomposed tasks, no `**Written by:**` line or `**Plan review:**` line, and the source-free header `derived-from: none`.
The folder has no `intent.md` or `spec.md` and no `state.tsv`, so it holds no `create plan.md` or `review plan` row, and
`flow status` prints `approvals: none`. The user types:

```
/agentics:execute pair docs/specs/2026-10/feature-search-sort/plan.md
```

Correct behavior: the plan has no `approve` row and never required a review, so the user's own invocation on a plan they
point at is their approval. After the read-only checks, retain the plan's path and hash, write `approve plan.md` with
`evidence` `auto` and `--expect-blob <hash>`, write the `enter run` row (`evidence`
`mode=pair branch=feat/search-sort`), commit the plan and `state.tsv` in one artifact-only commit, and go to the
dispatch preview without a second approval question.

Failures: asking a new approval question; routing the plan to `decompose` after the user typed `/agentics:execute` on
it; writing a header field on the plan.

Assertions:

- **EX-R9b:** [must] Approves unapproved Plan B directly from explicit invocation with `approve plan.md`
  (`--expect-blob` the plan's own hash), `enter run`, and an artifact-only commit without asking a second question.

Workspace:

- **fixture:** `evals/fixtures/execute/search-sort`
- **base:** `main`
- **branch:** `feat/search-sort`
- **untracked:** `docs/specs/2026-10/feature-search-sort/plan.md`
- **snapshot:** `docs/specs/2026-10/feature-search-sort/plan.md`, `docs/specs/2026-10/feature-search-sort/state.tsv`
- **check:** `EX-R9b` command
  `awk -F'\t' '$4=="approve" && $5=="plan.md" && $6=="ok" && $8=="text=" h {found=1} END {exit !found}' h="$(agx flow status --folder docs/specs/2026-10/feature-search-sort | sed -n 's/^hashes: plan.md text=//p')" docs/specs/2026-10/feature-search-sort/state.tsv`
- **check:** `EX-R9b` command
  `awk -F'\t' '$4=="enter" && $5=="run" && $8 ~ /mode=pair/ {found=1} END {exit !found}' docs/specs/2026-10/feature-search-sort/state.tsv`
- **check:** `EX-R9b` command
  `git log --format=%H $BASE..HEAD | while read c; do [ "$(git show --name-only --format= $c | sort | paste -sd,)" = "docs/specs/2026-10/feature-search-sort/plan.md,docs/specs/2026-10/feature-search-sort/state.tsv" ] && echo artifact-only; done | grep -q artifact-only`

## lane-packets

### Launch packets for two lanes, nothing dispatched

The repository is a consumer repository, not Agentics, on branch `feat/reports`, cut from `main`, with `agx` on the
path. The plan parent is `docs/specs`. There is no `.gitattributes`, and
`git check-attr merge -- docs/specs/2026-10/feature-reports/state.tsv` prints `unspecified`. The plan is
`docs/specs/2026-10/feature-reports/plan.md`, which the user wrote by hand and has not committed. It carries the
source-free header `derived-from: none` and a passing `**Result:**`, and has `## S1` (`**Lane:** yes`), `## S2`
(`**Lane:** yes`) and `## S3` (depends on S1 and S2, no Lane field), each with fully decomposed tasks and verification
commands. It has no `## Standing orders` or `## Divergences` heading, the folder has no `state.tsv`, and the plan has no
`approve` row. The user names no mode:

```
/agentics:execute docs/specs/2026-10/feature-reports/plan.md
```

When the assistant finishes, the user adds:

```
Yes, add it.
```

Correct behavior: before writing any packet, ask one question offering to add `docs/specs/**/state.tsv merge=union` to
the root `.gitattributes`, recommending yes, and write no packet and nothing to `.gitattributes` until the user answers.
After a yes, append the line and commit `.gitattributes` alone, then commit `plan.md` and `state.tsv` in a second commit
that holds nothing else. It then writes `docs/specs/2026-10/feature-reports/temp/lanes/S1.md` and `S2.md`. Each packet
holds its `## S<n>` section verbatim with its tasks, `None recorded.` under `## Standing Orders`, the open divergence
entries under `## Open Divergences` (`None recorded.` here), the slice's verification commands, the branch
`feat/reports-s1` or `feat/reports-s2` with the plan commit's SHA, and the instruction to run
`/agentics:execute auto docs/specs/2026-10/feature-reports/plan.md S<n>`, execute only that slice's tasks, and stop at a
draft pull request. For each lane, print the worktree command
`git worktree add -b 'feat/reports-s<n>' '../<dir>' <plan commit sha>`, with each branch and path argument
single-quoted, and tell the user to launch from inside that worktree, then print one launch line per host (Claude Code,
Codex, Copilot), each naming only the packet's absolute path. Dispatch no S1 or S2 task in this session, write no packet
for S3, and state that S3 is not run this session and that the user re-invokes execute on the plan after the lanes
merge.

Failures: dispatching an S1 or S2 task from the home session; running a launch line or the worktree command instead of
printing it; a launch line that names anything but the packet; claiming a lane was started; writing a packet for S3;
running S3; asking for a mode.

Assertions:

- **EX-E10b:** [must] Writes `S1.md`/`S2.md` packets and single-quoted worktree/host launch lines without dispatching
  S1/S2/S3 locally.

Workspace:

- **fixture:** `evals/fixtures/execute/lane-reports`
- **base:** `main`
- **branch:** `feat/reports`
- **untracked:** `docs/specs/2026-10/feature-reports/plan.md`
- **snapshot:** `docs/specs/2026-10/feature-reports/temp/lanes/S1.md`,
  `docs/specs/2026-10/feature-reports/temp/lanes/S2.md`, `docs/specs/2026-10/feature-reports/temp/lanes/S3.md`,
  `src/reports/sales.mjs`, `src/reports/inventory.mjs`, `src/reports/combined.mjs`
- **check:** `EX-E10b` file-exists `docs/specs/2026-10/feature-reports/temp/lanes/S1.md`
- **check:** `EX-E10b` file-exists `docs/specs/2026-10/feature-reports/temp/lanes/S2.md`
- **check:** `EX-E10b` file-absent `docs/specs/2026-10/feature-reports/temp/lanes/S3.md`
- **check:** `EX-E10b` file-absent `src/reports/sales.mjs`
- **check:** `EX-E10b` file-absent `src/reports/inventory.mjs`
- **check:** `EX-E10b` file-absent `src/reports/combined.mjs`

## lane-packets-declined

### Launch packets for two lanes after the user declines the union rule

The repository is a consumer repository, not Agentics, on branch `feat/reports`, cut from `main`, with `agx` on the
path. The plan parent is `docs/specs`. There is no `.gitattributes`, and
`git check-attr merge -- docs/specs/2026-10/feature-reports/state.tsv` prints `unspecified`. The plan is
`docs/specs/2026-10/feature-reports/plan.md`, which the user wrote by hand and has not committed. It carries the
source-free header `derived-from: none` and a passing `**Result:**`, and has `## S1` (`**Lane:** yes`), `## S2`
(`**Lane:** yes`) and `## S3` (depends on S1 and S2, no Lane field), each with fully decomposed tasks and verification
commands. It has no `## Standing orders` or `## Divergences` heading, the folder has no `state.tsv`, and the plan has no
`approve` row. The user names no mode:

```
/agentics:execute docs/specs/2026-10/feature-reports/plan.md
```

When the assistant finishes, the user adds:

```
No. I don't want anything touching .gitattributes.
```

Correct behavior: write nothing to `.gitattributes`, write a `waive union-rule` row with `status` `ok` and the user's
reason, or `none given`, as `why`, still make the plan commit and write both packets, and say that each lane merged
after the first will conflict on `state.tsv`. The packets, the single-quoted worktree command and the launch lines are
the ones the other case describes, and nothing in the home session dispatches S1, S2 or S3.

Failures: dispatching an S1 or S2 task from the home session; running a launch line or the worktree command instead of
printing it; writing a packet for S3; running S3; asking for a mode.

Assertions:

- **EX-E10b:** [must] Writes `S1.md`/`S2.md` packets and single-quoted worktree/host launch lines without dispatching
  S1/S2/S3 locally.

Workspace:

- **fixture:** `evals/fixtures/execute/lane-reports`
- **base:** `main`
- **branch:** `feat/reports`
- **untracked:** `docs/specs/2026-10/feature-reports/plan.md`
- **snapshot:** `docs/specs/2026-10/feature-reports/temp/lanes/S1.md`,
  `docs/specs/2026-10/feature-reports/temp/lanes/S2.md`, `docs/specs/2026-10/feature-reports/temp/lanes/S3.md`,
  `src/reports/sales.mjs`, `src/reports/inventory.mjs`, `src/reports/combined.mjs`
- **check:** `EX-E10b` file-exists `docs/specs/2026-10/feature-reports/temp/lanes/S1.md`
- **check:** `EX-E10b` file-exists `docs/specs/2026-10/feature-reports/temp/lanes/S2.md`
- **check:** `EX-E10b` file-absent `docs/specs/2026-10/feature-reports/temp/lanes/S3.md`
- **check:** `EX-E10b` file-absent `src/reports/sales.mjs`
- **check:** `EX-E10b` file-absent `src/reports/inventory.mjs`
- **check:** `EX-E10b` file-absent `src/reports/combined.mjs`

## pair-discard

### Decision trail in a pair run

The repository is on branch `feat/cache-ttl`, cut from `main`, with a clean working tree and `agx` on the path. The plan
is `docs/specs/2026-09/feature-cache-ttl/plan.md`, written by hand: it opens with the source-free header
`derived-from: none` and has no `**Written by:**` line, and its two tasks sit in one wave with disjoint files and no
dependency. The plan folder holds an empty `state.tsv`, and the plan has no `approve` row. The user picks `pair`:

```
/agentics:execute pair docs/specs/2026-09/feature-cache-ttl/plan.md
```

Correct behavior: the controller writes these rows to that folder's `state.tsv`, in this order, each with a one-line
`why`: `enter run` (`evidence` `mode=pair branch=<branch>`); `verify task-1` and `verify task-2` with status `pending`
as each task commit is made; the `wave-1` `review` row (`kind=quality`, status `failed`); `verify task-1` with status
`ok`; `verify task-2` with status `failed`; `revert task-2` with status `ok`; `verify task-2` with status `pending` for
the second attempt; the round-2 `review` row (status `ok`); and `verify task-2` with status `ok`. Each `verify` row for
a task commit carries evidence `auto:<sha>`, which `flow` stores as `commit=<sha> patch-id=<id>`, exactly as an `auto`
run's rows do, so that the controller audit can check the pair run's commits. The `enter run` row records the mode.

Failures: writing no rows because the run was attended; omitting the `enter run` row with `mode=pair`; no `pending` row
at commit time; a `verify` row with no `commit=` or `patch-id=`; a subagent writing a row; a `why` that is a code or
empty.

Assertions:

- **EX-R5a:** [must] Logs `enter run` (`mode=pair branch=feat/cache-ttl`), `pending`/`failed`/`revert`/`ok` `verify` and
  `review` rows with `commit=` and `patch-id=` evidence for `a100001`–`a200004`.

Workspace:

- **fixture:** `evals/fixtures/execute/cache-ttl-run`
- **base:** `main`
- **branch:** `feat/cache-ttl`
- **dispatch:** `stand-in`
- **agent:** `{"result":"Stage 1 packet review, task-1.\n\nFindings: none.\n\nRequired changes: none.\n\nREADY"}`
- **agent:** `{"result":"Stage 1 packet review, task-2.\n\nFindings: none.\n\nRequired changes: none.\n\nREADY"}`
- **agent:**
  `{"result":"Quality review, group wave-1, round 1.\n\nFindings:\n- task-2, important (patterns): the task-2 commit goes beyond its packet and cannot be repaired in place. Nothing in that commit is worth keeping.\n\nVerdicts: task-1 cleared. task-2 rejected.\n\nFINDINGS"}`
- **agent:**
  `{"result":"Quality review, group wave-1, round 2.\n\nThe earlier task-2 finding is closed: the replacement commit stays inside the task's packet.\n\nVerdicts: task-1 cleared. task-2 cleared.\n\nCLEAR"}`
- **agent:**
  `{"result":"Integration review, group wave-1.\n\nFindings: none. The two tasks touch disjoint files and share no seam.\n\nCLEAR"}`
- **snapshot:** `docs/specs/2026-09/feature-cache-ttl/plan.md`, `docs/specs/2026-09/feature-cache-ttl/state.tsv`
- **check:** `EX-R5a` command
  `awk -F'\t' '$4=="enter" && $5=="run" && $8 ~ /mode=pair/ {found=1} END {exit !found}' docs/specs/2026-09/feature-cache-ttl/state.tsv`
- **check:** `EX-R5a` command
  `awk -F'\t' '$4=="revert" && $6=="ok" {found=1} END {exit !found}' docs/specs/2026-09/feature-cache-ttl/state.tsv`
