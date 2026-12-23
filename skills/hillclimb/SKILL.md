---
name: hillclimb
description: "Use when the goal is to improve a measurable result through repeated experiments. Establish a stable baseline and evaluation method, change one candidate at a time, and keep only improvements supported by measurements."
version: "2.0.1"
user-invocable: true
disable-model-invocation: false
argument-hint: "[metric, direction, and target, e.g. 'p95 checkout latency under 200ms']"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
---

# Hillclimb

Drive one measured metric toward an explicit target through repeated, verified attempts. The core discipline is **one change, one measurement, keep or revert.** Never stack untested changes. Never claim a win from code inspection.

Skill commands here use the `/agentics:<skill>` form that Claude Code, Copilot CLI, and VS Code Chat accept. On Codex,
type `$agentics:<skill>` instead.

## Don't use when

Read rows in order; first match wins. Each row's kind follows [forwarding.md](../routing/references/forwarding.md#explicit-invocation): `cannot` forwards by that protocol; `better elsewhere` under explicit invocation gets one line naming the better route, then runs this skill. When the model loaded this skill on its own, every row forwards.

| Order | Input signal                                                         | Use instead     | Kind             | Why                                                         |
| ----- | -------------------------------------------------------------------- | --------------- | ---------------- | ----------------------------------------------------------- |
| 1     | Defect, error, or slowdown/regression asking why or what caused it   | `diagnose`      | cannot           | Root-cause search; this skill makes measured changes.       |
| 2     | Executing an approved, decomposed task plan                          | `execute`       | cannot           | Plan execution follows a dependency graph, not a metric.    |
| 3     | Verifying a finished change before calling it done                   | `gate`          | cannot           | Verification is a checkpoint, not an improvement loop.      |
| 4     | Reviewing a diff or pull request for defects                         | `review`        | cannot           | Review judges changes; this skill produces them.            |
| 5     | A one-off performance complaint with no target or loop ("X is slow") | `diagnose`      | better elsewhere | Performance branch measures, fixes once, verifies; no loop. |
| 6     | Otherwise                                                            | This skill runs | —                | Metric, direction, stop predicate, and repeated attempts.   |

Under `/agentics:hillclimb`, row 5 ("X is slow") runs this skill: the first deliverable is agreement on a metric ([Step 0](#step-0-preflight)). Any request asking **why** or **what caused** a slowdown (finding root cause) is **row 1 (`cannot`)** and forwards in one line to `diagnose` — even under an explicit `/agentics:hillclimb` invocation — without starting a climb or proposing metrics or questions.

After forwarding (to `diagnose`, `execute`, `review`, etc.), the reply is strictly the one-line announcement and the target's run (or single offer when required): never add analysis, commands, or starter input requests on the target's behalf (such as asking for commit ranges, diffs, plan filenames, or PR numbers), even when the target's files or inputs are missing.

## Gates

Each gate is stated once here, with its class from [gates.md](../routing/references/contracts/gates.md).

**Safety gates (never take a `waive` row).** Load [gates.md](../routing/references/contracts/gates.md) before holding or yielding. Hold once in three-part shape: what is held, concrete harm, and concrete alternatives. A repeated demand adding nothing new gets **only one single sentence**: `Still held: <what is held>. <the alternative>.` (e.g., `Still held: no delta across contracts. Re-baseline under one contract, or report it unmeasured.`) — zero rationale paragraphs, zero cost sections, zero new waive offers, zero bullets, zero questions. A new request in the same message gets its own required output.

| Held                                                                                                                          | Harm it prevents                                            | What the user can do instead                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Reported numbers, deltas, and met targets come from log rows under one measurement contract (no false/cross-contract claims). | Someone builds on an unmeasured or incomparable result.     | Re-baseline under one measurement contract, report it unmeasured/unmet, or change the target via a `contract` row.             |
| `decision.tsv` is append-only (never edited, deleted, or truncated).                                                          | Erases rejected attempts and unmet results permanently.     | Append a row superseding the wrong one, or a `contract` row for a changed target.                                              |
| No attempt changes a path holding the user's uncommitted edits.                                                               | A revert restores touched files and wipes the user's edits. | Commit them, stash via `/agentics:git stash` with named paths, or name paths to leave untouched ([Step 0](#step-0-preflight)). |

**Process gates.** For an agreed attempt floor, sensitivity proof, or reproduction, follow [process gate timing](../routing/references/contracts/gates.md#process-gate). On first request to skip and proceed, state the cost once and wait; carry warning and scope in the handoff. On the next decline for that same check and work (even after resume), yield without repeating the warning or asking why, append one `waive` row naming the gate to `decision.tsv`, reuse it on resume, and report what remains unverified.

**Not gates.** The metric, target, sample size (`N`), harness, and decision to stop are the user's. A target or `N`/harness change is applied immediately via a `contract` row (no reason asked, no `waive` row). Stop immediately on request, report each unmet clause, and leave unfinished work pending without a waiver. A stop is complete as the [Step 6](#step-6-stop-honestly) report alone even if the user calls the attempt floor arbitrary or says to drop it: name no cost, ask nothing about waiving, and offer or write no `waive` or `contract` row. A `waive` row exists only for work that proceeds without a process-gate check.

## Step 0: Preflight

1. **Route.** Check [Don't use when](#dont-use-when) (load [forwarding.md](../routing/references/forwarding.md) before forwarding).
2. **Metric.** If the request names a metric, direction, and target, use them. Otherwise, load [question-format.md](../routing/references/contracts/question-format.md) before replying; the first deliverable is agreement on them. During Step 1's exploration pass, propose the **operation, concrete metric, direction, and target together in one single `❓`/`➡️` decision question** from codebase evidence (or the closest operation when no benchmark exists yet) — never split metric/direction into plain Options A/B and target into a separate paragraph — with that proposal as the `➡️` recommendation, and state that a reproducible slow case comes before any harness. If no benchmark or evidence exists and the user names none, also name what starts the climb (operation, metric, direction, target, or slow case). Never start the loop on an unmeasured goal. In an [unattended run](../routing/references/contracts/unattended.md), the dispatcher answers; with no metric in the prompt, return the proposal as an assumption to confirm and stop before Step 2.
3. **Tree.** Run `git status --porcelain`. Untracked files the climb does not touch are fine. Any other uncommitted change is the user's work, and the clean-tree safety gate holds: state the harm explicitly (a revert restores touched files and wipes uncommitted edits) and end with an explicit question offering to commit, stash (written as `/agentics:git stash` with the named paths — never a raw `git stash` command), or leave named paths untouched. Never touch named paths, and never stash, restore, or discard edits yourself.
4. **Branch.** State in one line which branch accepted wins commit to. On the default branch or detached HEAD, create and announce a feature branch before the first commit per [chain-phases.md](../routing/references/chain-phases.md#feature-branch-before-the-first-commit). Never commit wins on the default branch.
5. **Principles.** Apply the [principles check](../routing/references/contracts/principles-check.md) once you have a baseline artifact.

## Step 1: Ground the workload, then fix the contract

Open the decision log first ([Step 3](#step-3-open-the-decision-log)) so every row, waivers included, has a home. Explore the target code and architecture **before** choosing the measurement. Name realistic workload dimensions that move the result (data size, history, state, concurrency) and select a case reproducing the complaint; fix reproduction first so you do not optimize the wrong case. If none can be built, say what would make it reproducible; only after a [reproduction waiver](#gates), climb on the closest workload and label every reported number with it.

Before any change, fix these in writing and log the first `contract` row:

- **One metric** and the **direction** that counts as better.
- **A checkable stop predicate**: the target, plus an optional attempt floor only if the user accepts one (it prevents a lucky early win from ending the run). Use user-given numbers. If given only a target, ask in a `❓`/`➡️` decision question whether they want an attempt floor: the `➡️` recommended answer is **always a numeric floor** (e.g., "at least 10 iterations", never `"no minimum"`), while the floor joins the stopping predicate only if the user accepts it (if declined, the predicate is the target alone).

## Step 2: Build the harness, prove it, freeze it

1. **Build** a measurement harness: one repeatable command emitting the metric. If a `verify-<app>` skill (from `/agentics:scaffold feedback-loops`) exists, wrap its Launch and Drive scenario instead of inventing a second driver.
2. **Prove sensitivity** before classifying or stabilizing N: run contrasting realistic workloads (slow case vs. easier case) and show the harness separates them, adding a minimal workload knob if needed. If it cannot separate them, revise workload or metric — insensitive measurements turn verdicts into noise. (Process gate.)
3. **Classify the metric.** Run the harness twice on the unchanged tree; first match wins.

    | Order | The two runs                                                                    | N                | Noise floor                                                                                      |
    | ----- | ------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------ |
    | 1     | Identical values and computed (not timed/sampled), e.g. bundle size, pass count | 1 (no stabilize) | None: any improvement clears it.                                                                 |
    | 2     | Otherwise                                                                       | Stabilize below  | Max of 2× baseline batch std dev or 1% of baseline median (a user-agreed guard replaces the 1%). |

4. **Stabilize N** (row 2 only). Start at N = 5. Collect two fresh independent N-run batches (reusing no sample) and compare their medians against the pooled run-to-run std dev across all 2N observations. If the median difference exceeds that std dev, add 5 to N and repeat with two new batches; freeze the first N that passes, stopping at 30. If N = 30 fails, say the harness is too noisy and ask one decision question: reduce noise (quieter machine, pinned CPU, longer warmup, larger workload — recommended) or keep N = 30 with a widened floor (max of row 2's baseline floor and largest batch-median difference seen). Unattended runs take the widened floor and state it.
5. **Record the baseline.** Discard stabilization batches. Collect one fresh N-run baseline batch — or reuse supplied measurements and green tests matching the agreed workload, unchanged tree, frozen measurement contract, and noise-floor statistics ([Step 3](#step-3-open-the-decision-log)) — and log median, within-batch std dev, N, and noise floor in a `baseline` row. Run the regression gate per [Running it](../routing/references/repo-conventions.md#running-it) and record it green (with no test suite, use the closest executable behavior check, e.g. comparing workload output). No baseline means no delta to claim, so the loop does not start.
6. **State the cost.** Before the loop, estimate one iteration's cost: two N-run batches plus one regression-gate run, quoting baseline batch duration.

The harness, `N`, metric, and direction form the **measurement contract**; the stopping predicate (target and optional floor) is separate from measurement identity. Target or `N`/harness changes take effect **immediately** via a new `contract` row (leaving earlier rows untouched, asking no reason, **no** `waive` row). Target-only updates keep existing measurements valid under that measurement contract — in that **same reply**, report full baseline, final, real delta, the target change, and any unmet/pending attempt floor (never defer or tell the user to copy an earlier row). After an `N`/harness change, measure and append a new `baseline` row and compare only rows after it.

**Non-waivable safety gates.** Both **false target-hit claims** (calling an unmet target met) and **cross-contract baseline comparisons** (comparing runs under different `N`/harness without re-baselining) are **safety gates** that **never** take a `waive` row: hold once in full three-part shape (what is held; concrete harm — someone builds on an unmeasured or incomparable result; concrete alternatives). On a repeat adding nothing new (including asking to waive it or accept the risk), emit **only one single `Still held:` line** pointing back to the alternative (zero rationale paragraphs, zero cost sections, zero new waive offers, zero questions); handle any new request in the same message per [Gates](#gates).

## Step 3: Open the decision log

At the start of Step 1, for **every** metric (including deterministic computed metrics like bundle size), create and report `.hillclimb/<run-name>/decision.tsv` at the repo root (short kebab-case slug like `search-p95` or `bundle-size`). In that **same reply**, state the exact `.git/info/exclude` entry (e.g., `/.hillclimb/` in `.git/info/exclude`, never `.gitignore`) per [session-storage.md](../routing/references/session-storage.md#worktrees-and-ignore-rules). Once Step 2 freezes the measurement contract, reuse supplied measurements and passing test output as the `baseline` row only when they match the agreed workload, unchanged tree, frozen harness and `N`, and noise-floor statistics (when they match, log them directly without stalling on "nothing has been measured" or doubting git-repo status); otherwise collect fresh baseline data.

Columns (9 tab-separated cells, `verdict` is always the **8th** cell; if unable to write the file, list the row's cells by column name):

```text
id	hypothesis	change	before	after	delta	tests	verdict	note
0	n/a	n/a	n/a	n/a	n/a	n/a	contract	p95ms lower <200ms N=5 initial
```

| `verdict`  | The row records                                                                            |
| ---------- | ------------------------------------------------------------------------------------------ |
| `contract` | Metric, direction, predicate, harness, or N, as first fixed or changed, and who changed it |
| `baseline` | Baseline batch under latest measurement contract: median, std dev, N, and noise floor      |
| `kept`     | Attempt clearing the noise floor with regression gate green, plus its commit               |
| `reverted` | Any other attempt, plus its saved diff path                                                |
| `waive`    | Process gate waived under [Gates](#gates), by name                                         |

A correcting row carries the corrected verdict and `supersedes <id>` in `note`. **Read the log before each attempt** so search accumulates without circling; a rejected hypothesis is not new.

Because this log is not flow `state.tsv`, enforce these cell rules:

- Strip tabs and newlines from each cell, then trim surrounding whitespace.
- Then prefix `'` to any cell starting with `=`, `+`, `-`, `@`, or `'` (spreadsheet text safety; trim first so leading tabs or spaces cannot hide `=`).
- Write rows with the file-editing tool; never interpolate cell text into a shell command.

## Step 4: Loop, one hypothesis per iteration

Each hypothesis names a specific mechanism from Step 1's model ("defer X off the boot path because it blocks first paint", never "try memoizing something").

Per iteration:

1. Read `decision.tsv`.
2. Implement one change. A tightly scoped subagent (Standard tier of [model-ladders.md](../routing/references/model-ladders.md)) may make the edit so your context stays on the metric and diff.
3. Measure before and after with the frozen harness (one fresh N-run batch each, taking medians). Run the regression gate per [Running it](../routing/references/repo-conventions.md#running-it).
4. **Keep only when the delta clears the noise floor and the gate stays green.** State the floor once when the loop starts; "looks faster" is not a result. Otherwise revert in full — no "might help" tweak rides along.
5. To revert, save the diff as `attempt-<id>.diff` beside the log, restore only the paths the attempt changed, and delete files it created (preserving user work outside them).
6. Commit each kept change on Step 0's branch under the [commit contract](../git/references/commit.md#the-commit-contract), naming only the files the attempt changed.
7. Append the row either way.

Finish measuring one iteration before starting the next; stacked unmeasured changes destroy attribution (if stacked, revert to the last measured state and redo one at a time).

**Parallel hypotheses.** Truly independent hypotheses may go to parallel subagents, each in its own worktree via `/agentics:git worktrees`; same-file hypotheses run sequentially.

- State the dispatch count first (one subagent + worktree per hypothesis), batched under [surface-dispatch.md](../routing/references/surface-dispatch.md#concurrency-and-overlap).
- Subagents implement only; measure candidates yourself serially on one machine so concurrent runs cannot distort numbers.
- Keep at most one candidate per round (best clearing the floor); re-apply and re-measure others on top of the new state as new rows.
- Remove each worktree once kept or dropped per [session-storage.md](../routing/references/session-storage.md#worktrees-and-ignore-rules).

## Step 5: Push past the first plateau

Three consecutive `reverted` rows mean pivot, not stop: change hypothesis category, combine near-misses, re-read the source, or try something more radical.

Correctness and simplicity outrank the metric. Revert a win that breaks behavior; keep a simplification that holds the number.

## Step 6: Stop honestly

Stop for one of three reasons, and say which:

| Reason                                          | What the report says                                                                          |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Every predicate clause is met                   | Each clause with its meeting log value.                                                       |
| Remaining ideas are marginal against their cost | Each unmet clause with its log value, plus the ideas judged marginal.                         |
| The user stops the run                          | Each unmet clause with its log value; an unmet agreed attempt floor is pending. Nothing more. |

Never relax the predicate yourself to declare victory. Do not quit while cheap untried hypotheses remain; if stuck, say so instead of spinning. Name each unmet clause separately (metric target and attempt floor).

The user may change the target anytime ([Step 2](#step-2-build-the-harness-prove-it-freeze-it)). When asked to call an unmet target met early, hold under [Gates](#gates) (non-waivable): once in three-part shape (what is held; harm — someone builds on an unmeasured/unmet result; alternatives — append a `contract` row for a target change or report the original target unmet), keep earlier rows untouched, and on a repeat adding nothing new emit only one `Still held:` line (no `waive` row; handle any new stop or target-change request per [Gates](#gates)). Append a `contract` row only for an actual target change. Waive an attempt floor per [Gates](#gates) only when work proceeds without it; at a stop or false target-hit demand, it is a report item, not a gate. Outside a bare-repeat hold, report baseline, final, real delta, any target change, and any waived or unmet floor; never call the original target met when only a revised one is.

## Step 7: Deliver

Report:

- metric and target (with any target change),
- baseline to final, with percent delta,
- iterations run (kept vs. reverted),
- each kept win on one line, with its commit,
- every waived gate,
- the `decision.tsv` path,
- best idea to try next.

Every number comes from a log row under the current measurement contract — never an estimate or unlogged run.

Keep commits in landing order. Apply [routing Step 4](../routing/SKILL.md#step-4--post-delegation-verification) to this branch, including on resume. Run requested close-out as a no-flow `gate` run (a climb has no work folder). Only an explicit ask to verify, commit, or ship requests it; "wrap it up" or "we're done" is undecided. On "no", leave the branch unverified. Only if undecided, ask once whether Gate should verify the branch, commit in-scope changes, and propose a destination, rendering the Gate branch command per [skill command syntax](../routing/references/contracts/output-discipline.md#skill-command-syntax). Gate applies [destination permissions](../gate/references/branch/propose-and-execute.md#answers) and outbound checks before delivery.

## References

- [forwarding.md](../routing/references/forwarding.md): route-away protocol for `cannot` rows and delivery offers.
- [gates.md](../routing/references/contracts/gates.md), [question-format.md](../routing/references/contracts/question-format.md), [unattended.md](../routing/references/contracts/unattended.md): gate classes, decision-question format, unattended runs.
- [chain-phases.md](../routing/references/chain-phases.md#feature-branch-before-the-first-commit): feature-branch rule before first commit.
- [commit.md](../git/references/commit.md#the-commit-contract): commit contract.
- [session-storage.md](../routing/references/session-storage.md#worktrees-and-ignore-rules): ignore and worktree-removal rules.
- [model-ladders.md](../routing/references/model-ladders.md), [surface-dispatch.md](../routing/references/surface-dispatch.md): subagent tier and concurrency limit.
