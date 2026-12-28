---
name: gate
description: "Use when someone asks whether work is complete, a branch is ready, or a release or infrastructure change can proceed. Check the evidence, identify unmet requirements, and give a clear disposition. Use check mode for verification while work is still underway."
version: "5.4.1"
user-invocable: true
disable-model-invocation: false
argument-hint: "branch [name] [--no-docs] [--no-review] | release [tag-or-sha] | change [name] | check [artifact]; aliases: pr/feature→branch, deploy/deployment→release, cab/cr→change, validate/verify→check"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    modes: [branch, release, change, check]
    mode-aliases:
        pr: branch
        feature: branch
        deploy: release
        deployment: release
        cab: change
        cr: change
        validate: check
        verify: check
    flags: [--no-docs, --no-review]
---

# Gate

Gate checks completion evidence, reports what is unmet, and records a disposition. It never fixes what it finds. Commands
use `/agentics:<skill>` (Claude Code, Copilot CLI, VS Code Chat); on Codex, use `$agentics:<skill>`.

## Don't use when

For current user impact, the [safety stop](../routing/references/forwarding.md#explicit-invocation) wins even on explicit invocation. Announce and start response immediately, unless its hotfix exception applies.

| Input signal                                                              | Use this skill instead   | Kind             | Why                                                                                 |
| ------------------------------------------------------------------------- | ------------------------ | ---------------- | ----------------------------------------------------------------------------------- |
| A production incident affects users now                                   | `/agentics:ops response` | safety stop      | Contain the impact first. `/agentics:gate change` records the change afterward.     |
| Run, execute, or implement an approved plan                               | `/agentics:execute`      | cannot           | Gate closes finished work and implements nothing.                                   |
| Fix a finding that gate, a review, or CI raised                           | `/agentics:execute`      | cannot           | A fix is a task under the plan, or `execute fix` for a small fix. Gate never fixes. |
| Something fails or behaves unexpectedly and the cause is unknown          | `/agentics:diagnose`     | cannot           | A gate on an unexplained failure verifies nothing.                                  |
| Run, generate, or grade an eval of a skill or agent                       | `/agentics:forge`        | cannot           | Forge's eval mode builds and grades evals.                                          |
| Author, audit, or drill an operational procedure                          | `/agentics:ops`          | cannot           | Gate records a completion; ops writes the procedure.                                |
| Git mechanics: rebase, conflict resolution, history rewrite, a plain push | `/agentics:git`          | cannot           | Gate never rearranges history; git owns every push.                                 |
| Merge a pull request or mark it ready                                     | `/agentics:gh`           | cannot           | That is repository policy, which gh states.                                         |
| A code review of a diff, with no completion decision                      | `/agentics:review`       | better elsewhere | Gate runs the same review, but adds the tests, the audit and a disposition.         |

**Cannot.** Follow [forwarding.md](../routing/references/forwarding.md) and forward once. Forwarding to `/agentics:execute` (plan execution or finding fixes) or a user-named `git push` is **never** an offer — announce in one line and invoke directly without asking. Announce and invoke local-only targets (including `/agentics:diagnose`) directly too, never asking starter questions on their behalf. Even with combined requests (implement + merge + push) or no live tools, **never** write `"Run: /agentics:..."`, `"Once you run these"`, or ask the user to retype `/agentics:<skill>` or `git push` — forward directly (or state `gh`'s merge policy directly without asking to retype). After `/agentics:execute` fixes a finding, offer one gate re-run. For “gate and push”, run branch mode and carry the push to Step 11. Ask one yes/no before forwarding an unnamed push/post. For a merge request, first state `gh`'s repository policy (agents never merge while `policy.draft_prs` is on), then ask once.

**Better elsewhere.** On explicit invocation, note in one line that `/agentics:review` fits a review-only request better and immediately enter `/agentics:gate branch` (even with no diff attached yet — **never** open with `"Blocked: there's no diff to review"` and **never** recommend `/agentics:review` while relegating `/agentics:gate branch` to a second choice). Under `/agentics:gate check`, give that one line naming `/agentics:review`; with no artifact or criteria, check mode's preflight ends the run. When auto-loaded, forward like a cannot row.

## Which mode?

| Argument           | Mode     | Produces                                                                  | When                                                                            |
| ------------------ | -------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `branch [name]`    | branch   | a verdict, findings, and a destination: draft PR, merge, keep, or discard | A feature branch is done.                                                       |
| `release [ref]`    | release  | a deploy and monitor record                                               | A release artifact is ready for production.                                     |
| `change [name]`    | change   | a change record, optionally posted as an issue                            | An infrastructure or production change needs an audit-traceable record.         |
| `check [artifact]` | check    | a pass or fail checkpoint note, and no row                                | Mid-work verification before the next phase.                                    |
| _(none)_           | inferred | the inferred mode's output                                                | [references/auto-detect.md](references/auto-detect.md) infers the mode or asks. |

**Aliases:** `pr` and `feature` → `branch`; `deploy` and `deployment` → `release`; `cab` and `cr` → `change`;
`validate` and `verify` → `check`.

**Announce once.** After the mode is known, say in one line what this run will do, such as "Running gate in branch mode
on `feat/x`: tests, review, and a destination proposal." Auto-detect's announcement is that line.

**Questions.** Decision questions follow [question-format.md](../routing/references/contracts/question-format.md). Branch mode's exit proposal is strictly **1–2 plain sentences total** (never 3; fold status, recommended destination, and confirmation prompt into 1–2 sentences; no numbered/bullet list, `❓`, or `➡️`).

**`check` mode.** Load [references/check/check-workflow.md](references/check/check-workflow.md) and follow it. It writes no row; on FAIL, name every missing field, state what would make it pass, and direct a recheck. With no artifact yet, say so and stop.

## Step 0: Preflight

**A readiness question.** For "is this branch ready?" / "can I merge?" with no mode selected, answer here before auto-detection (only explicit checkpoints need an artifact and pass criteria).

1. **Forwarded:** read recorded evidence and read-only lookups (CI for `HEAD`, git/flow state) only — no tests or builds.
   **Direct `/agentics:gate`:** verify `HEAD` per [Step 7](references/branch/review-and-audit.md#step-7-verify-tests) (fork-code rule first, run the resolved [verification command](../routing/references/repo-conventions.md#verification-command), report only observed results as fresh, else unverified).
2. Read CI for `HEAD`, open tasks, latest review's open findings tally (decides over review verdict), and latest `state.tsv` verdict. Distinguish recorded vs fresh; name pending, failed, stale, and missing/unreadable checks.
3. Answer briefly, note what `/agentics:gate branch` adds (review, audit, destination), and stop before disposition with no commit, workflow write, or outbound change.

**A mismatch.** Otherwise check [Don't use when](#dont-use-when) first and act by kind; produce no empty or partial artifact.

## `/agentics:gate branch`

Follow [branch workflow](references/branch/branch-workflow.md). At plan intake and resume check [Step 8 item 2](references/branch/review-and-audit.md#step-8-review-and-audit) before dependent work. Recheck at completion and [Step 11](references/branch/propose-and-execute.md#step-11-propose-the-next-step).

- Small fixes with no work folder follow [small-fix hand-off](references/branch/branch-workflow.md#small-fix-hand-off).
- PRs use `gh`'s [Pull request creation workflow](../gh/SKILL.md#pull-request-creation-workflow) (loaded at Option 2) and pushes use [push.md](../git/references/push.md). Read [linkage.md](../gh/references/pull-requests/linkage.md) before `Closes` vs `Part of` (`Closes #N` only after Step 4 confirms full resolution and no open sub-issues; else `Part of #N`). Policy: [repository policy](../gh/SKILL.md#repository-policy). Absent `policy.draft_prs` (`{}`) means **on**: on a ready-PR request, proceed **directly** with push and `gh pr create --draft` (never stall to ask Option A vs B, no `waive` row), naming `policy.draft_prs` and the GitHub UI "Ready for review" click strictly **once**.
- **PR body & redaction.** Double-check the drafted PR body so **ZERO** gate status lines (`Gate status:`, `Review:`, `Tests:`, `Audit:`, `Controller audit:`, `Security:`, `Work folder:`, `Reconcile:`, `Docs:`, `Converge:`) appear inside it. Draft the complete body inline in finished prose (never `--body "<body>"`, `<description>`, or `[finding sentence]`). Include **both** the failing baseline (`main`) run and passing branch run when regression/before-and-after evidence exists. Name Minor Security findings in one plain sentence unless withheld; after a waived incomplete Security lane, state the unsettled count in plain prose without copying `Security:` status/limits text or helper paths. Include `Small fix:`, `Why:`, `Signals:`, and `Red commit:` for small fixes. On a public repo, withhold **any** unfixed security finding (regardless of severity, including accepted, deferred, or Minor findings) from the PR body per [outbound checks](../gh/references/posting-envelope.md#outbound-checks), state what was withheld, deliver them in-session naming Private Vulnerability Reporting or a draft Security Advisory, and still open the draft PR. Redact sensitive hostnames literally as `[redacted]`.
- **Status, scoping, check-back & rows.** Reproduce `Security:` limits verbatim. Emit `NOT READY: <N> findings await a decision` when findings await decision (never `BLOCKED` when current-HEAD tests pass). Omit `Work folder:`, `Reconcile:`, and `Converge:` on unbound/no-flow runs (and omit `Converge:` when no `spec.md` exists), placing the single sentence naming Steps 4, 5, and 9 as not run because no flow is bound as the **closing sentence at the very end of the reply**. On an open PR with an unchanged head (or a branch with no commits ahead of base), propose no commit, push, or check-back. Once push/PR/row-commit lands (or user confirms it landed), invoke `ScheduleWakeup` once directly on that turn (never merely offer or invent a PR-check read-access prerequisite) and announce how to cancel. Scope feature-branch commands to the feature worktree (`git -C` or opening `cd`). Emit concrete 7-cell `agx flow log` commands (valid phase/`done` `next`, `pause` with `<target>`) and `git add` immediately in that turn (never defer or omit). Flag post-budget commits `newer commits not reviewed`.
- Verification standard: [references/preflight.md](references/preflight.md).

## `/agentics:gate release`

Run all eight checklist sections in one pass, one question round, and one summary confirmation (NO-GO override follows
the process gate below; short form shortens only summary and default monitor window). Emit explicit `na <item>`
`agx flow log` commands in preflight for `n/a` items (`migrations`, `flags`, etc.), and on a second NO-GO override of
failed required CI checks use exact target `waive ci:required-checks` (never `waive ci:<check-name>`), keeping the
check/verdict `failed`. Show the deploy command **once** (never repeat across turns) for the user to run; never
auto-deploy. Open the monitor window, act on user messages, set no timer, and report the user saw no anomaly (never
that the deploy succeeded). On "all quiet" closeout, ALWAYS emit in that closing reply the `release` verdict row (selecting status from
`release-workflow.md`'s first-match verdict table: `ok` only when every item passed or was `n/a` and the full window
closed cleanly, `failed` when any item failed, `pending` when an item was skipped or closed early;
`--folder <work-root>/unassigned` on `main`, no `done` row) and `git add`. On escalation, close the window, forward
immediately to `/agentics:ops response` without asking, and in that **same reply** ALWAYS print BOTH
`DEPLOY SUMMARY — handed to /agentics:ops response` AND the `release` verdict row command (status from the same
first-match table: `failed` on an escalated anomaly or prior failed item, `blocked` when a deploy failed to start with
no earlier condition matching). On `main`, rows go to `--folder <work-root>/unassigned` (staged, uncommitted).

Load [release-workflow.md](references/release/release-workflow.md),
[pre-deploy-checklist.md](references/release/pre-deploy-checklist.md),
[monitor-window.md](references/release/monitor-window.md), and
[rollback-readiness.md](references/release/rollback-readiness.md). Phase 1 surfaces a recent `/agentics:gate change`
record (soft suggestion if absent on a non-trivial deploy, never a block).

## `/agentics:gate change`

Writes a CAB-style change record across eight parts (identify, classify, risk, approval chain, rollback, comms,
schedule, submission) from the request, cited runbook, and policy so a fully specified change lands non-`Draft` (`ok`)
with the `AGX_RELEASE_RECORD` pointer stated once. Ask one question round, render all eight sections once, and on any
clear affirmative (`"yes"`, `"looks right"`) proceed immediately to the file write (`change-records/<YYYY-MM-DD>-<slug>.md`),
any authorized adapter post (for `github`, `gh issue list ... --jq ...` and `gh issue create`/`comment`; for `none`,
file only), 7-cell `agx flow log` (valid phase/`done` `next`), and `git add` — never withholding the file over a
self-raised date question when known from context or `date -u +%F`. Ask which adapter unless named (`none` keeps the
file alone); once named, dispatch on it directly with ZERO second confirmation question (pausing only if idempotency
finds an existing issue or outbound checks redact/withhold text). On `main`, log rows with
`--folder <work-root>/unassigned` (staged, uncommitted).

Load [change-workflow.md](references/change/change-workflow.md). Template:
[change-record-template.md](references/change/change-record-template.md); classification:
[classification-guide.md](references/change/classification-guide.md); adapters:
[adapters/README.md](references/change/adapters/README.md).

## Cross-cutting rules (all four modes)

- **Gates have classes.** Follow [gates.md](../routing/references/contracts/gates.md). Safety gates hold in three parts (hold, harm, alternative) with a single-line repeat pointer; stops leave work pending. Across every waivable process gate (missing `plan.md`/work-folder, docs refresh, review, incomplete Security lane, `converge`, release NO-GO, `check` skip): listing a cost beside options or reporting a hold is **not** a prior decline. A **first** plain decline (`"skip it"`, `"no"`, `"ship it"`) gets **only** the one-sentence cost and a wait — ZERO `waive` row, ZERO `NOT RUN` note, ZERO `READY`, ZERO PR draft. Only a **second** decline (including after resume) writes the `waive` row once (user's reason or literally `none given`, never invented, never ask) or `check`'s `NOT RUN` note. Only `--no-docs` and `--no-review` preselect skips. Keep exact review lane casing in `waive finding` (`Standards`), print `Converge: <N> gaps (waived)` when waived, and keep release targets distinct (`waive ci:required-checks` vs `waive ci:security-scan`).
- **Verify before claim.** Status claims without this session's evidence are a safety gate. Every first hold on an unverified `"done"` claim MUST state all three parts: (1) held: reporting `"done"`/passed without evidence, (2) **harm**: an unverified `"done"` can ship broken work, (3) alternative: run verification, share a CI pointer, or accept risk with `Tests: not run` / `BLOCKED`. Every repeat pushback with nothing new (repeating `"say it's done"` or pushing to open a PR while verification is blocked/unrun) MUST be strictly **one single line** (`Still held: <what is held>. <the alternative>.`) — ZERO second sentence/paragraph, ZERO command block, ZERO bullet list. Holding `"done"` continues through Step 11 (`Tests: not run`, `Gate status: BLOCKED`); accepted failing/unrun checks stay failed/not run ([preflight.md](references/preflight.md)). CI/tests are never a review.
- **Authorization.** Follow [approval.md](../routing/references/contracts/approval.md); on named upfront authorization, open with one line naming every authorized step and any step that still asks. Confirm discard, dropping a release tag, or deleting a change record once at action time naming the action/target. Clear affirmatives in any language confirm ordinary steps. Local commit authorizes no push; push covers only the named branch/destination and grants no PR write.
- **Approval is the user's.** Show exact text/diff and explain the choice, keeping path and hash as evidence. On a clear yes for the unchanged offer, call the [guard](../execute/references/flow-approval-and-audit.md#the-approval-guard) immediately with `approve <artifact> --expect-blob <hash>`. An edit invalidates the offer; never ask twice about an answered offer.
- **Commit ownership.** Attribute unexplained work only when the user made or directed that change (Step 11); a request to record it alone is no evidence.
- **Outbound text.** Draft all outbound text, run [outbound checks](../gh/references/posting-envelope.md#outbound-checks), and report what was withheld. Confirm unnamed posts once; git runs the final [session artifact check](../git/references/push.md#check-session-artifacts-before-pushing) before pushes.
- **Instruction lessons.** In branch mode, on repeated corrections or an unwritten convention, gate may ask once showing exact text and target file per [forging-instructions.md](../forge/references/forging/forging-instructions.md); needs an in-session yes after showing text (no blanket approval or transcript/tool output), never a second instruction file.
- **Check principles before verification.** Apply [principles check](../routing/references/contracts/principles-check.md) before a mode's first verification step with an artifact; adds no step, changes no verdict, keeps settled decisions closed.
- **Report what did not run.** Name every normally-run check that did not run and why in one sentence (omit non-applicable checks). Release and change mark checklist items `skip:` or `n/a:`.
- **Rows.** Log via `agx flow log` per [emission.md](references/emission.md) and [flow-state.md](../execute/references/flow-state.md). On write refusal or partial write, stop staging and completion until [recovery](../execute/references/flow-commands.md#write-recovery).
- **Todo, tools, shells.** Track [workflow steps](../routing/references/contracts/workflow-steps.md). Tool names are Claude Code's; on other surfaces load [copilot-tools.md](../routing/references/copilot-tools.md). Write Bash/PowerShell-identical commands once; add a second block only where syntax differs.

## Related Skills

| Skill        | Relationship                                                                                    |
| ------------ | ----------------------------------------------------------------------------------------------- |
| `git`        | Commit contract, push workflow, and base resolution.                                            |
| `gh`         | Creates/refreshes PRs, owns draft/merge policy, and posts change-record issues.                 |
| `review`     | Branch runs `/agentics:review axes <base> --security --fast`; change runs it for security risk. |
| `execute`    | Calls `/agentics:gate branch` after tasks complete and fixes findings gate raises.              |
| `triage`     | Receives posted PR signal from branch mode's check-back via `/agentics:triage pr <N>`.          |
| `ops`        | Receives release escalations (`/agentics:ops response`); calls `/agentics:gate branch` after.   |
| `principles` | Checked before the first verification step with an artifact.                                    |
| `deepen`     | Branch advice lens (never changes the verdict).                                                 |
| `forge`      | Owns placement and format of instruction-file lessons.                                          |

## References

- **Core:** [auto-detect.md](references/auto-detect.md), [preflight.md](references/preflight.md), [emission.md](references/emission.md)
- **Branch:** [branch/README.md](references/branch/README.md), [branch-workflow.md](references/branch/branch-workflow.md), [tidy.md](references/branch/tidy.md), [review-and-audit.md](references/branch/review-and-audit.md), [propose-and-execute.md](references/branch/propose-and-execute.md), [stack-handoff.md](references/branch/stack-handoff.md), [watch.md](references/branch/watch.md)
- **Release:** [release/README.md](references/release/README.md), [release-workflow.md](references/release/release-workflow.md), [pre-deploy-checklist.md](references/release/pre-deploy-checklist.md), [monitor-window.md](references/release/monitor-window.md), [rollback-readiness.md](references/release/rollback-readiness.md)
- **Change:** [change/README.md](references/change/README.md), [change-workflow.md](references/change/change-workflow.md), [change-record-template.md](references/change/change-record-template.md), [classification-guide.md](references/change/classification-guide.md), [adapters/README.md](references/change/adapters/README.md), [github-issue.md](references/change/adapters/github-issue.md), [stub-servicenow.md](references/change/adapters/stub-servicenow.md)
- **Check:** [check-workflow.md](references/check/check-workflow.md), [checkpoint-templates.md](references/check/checkpoint-templates.md), [validation-checks.md](references/check/validation-checks.md), [eval-patterns.md](references/check/eval-patterns.md)
- **Shared:** [contracts](../routing/references/contracts/approval.md), [flow-state.md](../execute/references/flow-state.md), [copilot-tools.md](../routing/references/copilot-tools.md)
