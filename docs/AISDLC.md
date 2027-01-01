# The Agentics AI SDLC

This is how Agentics takes a change from a request to a merged pull request, and where it stops to ask you. The
[consumer guide](guide/README.md) shows how to ask for each step. The skills own the rules.

## The flow

| Step            | Skill                                                                    | What you get                        | Your approval                                           |
| --------------- | ------------------------------------------------------------------------ | ----------------------------------- | ------------------------------------------------------- |
| Plan            | [`intent`](../skills/intent/SKILL.md)                                    | `intent.md`: problem and outcome    | Yes, once the direction is settled                      |
| Design          | [`spec`](../skills/spec/SKILL.md)                                        | `spec.md`: solution and how to test | Yes, after an independent review                        |
| Break down      | [`decompose`](../skills/decompose/SKILL.md)                              | `plan.md`: tasks                    | Yes, after the spec is approved                         |
| Build and test  | [`execute`](../skills/execute/SKILL.md)                                  | A verified commit for each task     | None in the default mode                                |
| Review and ship | [`review`](../skills/review/SKILL.md), [`gate`](../skills/gate/SKILL.md) | A gate report and a pull request    | You decide what to do about serious findings still open |

Each work item keeps these files in one work folder. Task checkboxes in `plan.md` or `brief.md` carry progress.
Approvals are snapshots kept in your clone, and `agx flow` reads both to report the phase and next step. Snapshots don't
travel with Git, so a fresh clone asks you to confirm the existing documents once. The work merges through one pull
request, or one per branch when the plan is split.

A change that is too big for the [small-fix path](#the-small-fix-path) only because of its size, fits one task and
raises no risk in the first three signals below takes a middle path. A single `brief.md` replaces the intent, spec and
plan, with one review and one approval ([details](../skills/routing/references/chain-phases.md#middle-path)).

## Approvals

You approve every artifact. The agent never approves its own work.

Every spec gets an independent review before you're asked to approve it. On a tool without subagents, the author reviews
its own spec, and the approval question says the review was not independent.

An open question about behavior, scope, acceptance or authority stops the work. Only a yes to the version you were shown
authorizes the start. Changes to the intent, spec or brief need fresh approval. Ticking the brief's task or adding
divergence notes leaves its approval intact. Plan approval stays in effect through edits until you withdraw it. New
permissions and changed requirements always come back to you.

## Risk tiers

Risk decides which path a change may take, never who approves. A work item is **elevated** when any of these is true,
and **routine** otherwise:

- It changes a public interface or contract.
- It touches auth, a trust boundary or data handling.
- It involves a migration or a change to a persisted format.
- The plan has a Deep task, three or more file groups, or an ownership boundary.
- A file the plan modifies has no test or verification command that exercises it.

Elevated work can't take the middle path. At either tier, you approve the spec before planning starts. You can raise the
tier at any time. You can't lower it.

## Build

`execute` runs in one of three modes:

- `auto` (default): subagents write the code, and reviews run on groups of tasks. It doesn't stop for you between waves.
- `pair`: you work in the same session and review after each wave of tasks. Only you can select it.
- `arena`: several candidates compete on one task. It runs only when you choose it.

On a tool without subagents, only `pair` runs. In `auto` and `arena` the main session doesn't write code. A task that
fails two corrections is retried once by a fresh subagent. If that also fails twice, you choose to continue, drop it or
replace it.

For a plan or brief, `gate` checks that the required approvals are current and every task in scope is ticked. It runs
tests and review, and checks Git history for failing-test evidence on bug fixes. If verified behavior differs from the
spec or brief, `gate` offers the edit for your approval. If you decline, the session responsible for the whole plan or
brief records the difference in `divergences.md`. A missing requirement stays open for repair.

A large plan can be split into lanes. You start each lane in its own session. Agentics does not start them for you.

## Tests and review

- A bug fix starts with [`diagnose`](../skills/diagnose/SKILL.md). The failing test is committed on its own before the
  fix. Any later change to that test file is reported as an Important finding.
- `tdd` applies to a task in an approved plan or to a small fix. It doesn't take you from intent straight to code.
- Missing approvals or proof of completion, blocking plan or spec findings and a flow check that can't run keep the work
  on hold. For other open Critical and Important findings, you
  [choose Fix, Accept or Defer](guide/06-ship.md#run-the-completion-gate). A waiver or deferral doesn't replace a
  missing approval or verification.
- If your repository has a `REVIEW.md`, it defines the review and wins over the skill where they disagree.

## The small-fix path

A change skips the three documents only when no work folder covers it and all of these are true:

1. You can describe the diff in one sentence.
2. It addresses one concern.
3. It changes no public interface, contract, trust boundary or data handling.
4. Existing tests cover the code and the covering test is named and run, or the fix adds a regression test.
5. It changes at most 3 non-test files and 50 lines across them, and no more than half the lines of any one of them.

The agent tells you it is taking this path and how each point holds. Say you want the full chain to switch. If a point
stops being true during the work, it stops and goes to `intent`.

A small fix writes no flow state. It still gets verification, review, the gate and a pull request. The description says
why, lists the points above and, for a bug fix, gives the SHA of the failing-test commit.
[ADR 0009](adr/0009-size-decides-only-the-small-fix-path.md) explains the size limit.

## Compared with Anthropic's guidance

The flow follows Anthropic's [AI-native SDLC playbook](https://claude.com/blog/the-ai-native-sdlc-playbook) and
[Claude Code best practices](https://code.claude.com/docs/en/best-practices), with some deliberate differences:

- One user holds every human role. Intent and spec don't get pull requests of their own.
- Agentics ships no headless runs or CI/CD automation for you
  ([charter §15](CHARTER.md#15-interactive-sessions-are-the-product-boundary)).
- The instruction file is `AGENTS.md`, not `CLAUDE.md`.

It doesn't cover all of that guidance yet. You start each parallel lane yourself, the reminder for when plan and code
drift apart is only planned, skill evals run outside the pull request checks, and you set up permissions and sandboxing
in your coding tool.
