# Skill-to-skill forwarding

This file is the only route-away protocol. A skill follows it when its preflight, route-out table, or
`## Don't use when` row names another skill as the owner of the input. A skill's route-away cites this file and does not
restate it. The skill boundary stays in place.

A skill that does not own its input carries the input to the owner. It does one of three things, as the
[target classification](#target-classification) assigns:

- It announces and runs a local-only target.
- It asks one yes/no question before a target that writes, pushes or posts.
- It states the boundary when no skill owns the job.

The skill forwards at most once. It never tells the user to retype the request. It never asks a starter question on the
target's behalf. The target asks its own questions.

Read [Explicit invocation](#explicit-invocation) first. It decides whether a row routes away at all. Then honor the
explicit implementation exception below. Otherwise, use the behavior that the
[target classification](#target-classification) table assigns.

## Explicit invocation

An explicit invocation is the user naming the skill for this request, as a slash command or in plain words. Check for a
**safety stop** first, even on explicit invocation. If users are affected now, announce and run `/agentics:ops response`
at once so containment can begin. Skip the handoff question. This grants no extra permissions. A drill or past incident
follows normal routing. A failure without current impact follows the usual diagnosis rules.

One exception: keep going with a hotfix when an approved hotfix task is already in progress, someone already owns the
incident, and that hotfix is the containment. If any of the three is false or unknown, including who owns the incident,
the safety stop applies.

Mark each redirect with its kind. For ordinary redirects under explicit invocation:

- A **cannot** row names a deliverable that no mode of the skill produces, such as `/agentics:git` asked to open a pull
  request. The skill forwards by this protocol.
- A **better elsewhere** row names work the skill can do but another skill does better, such as a one-line edit under
  `/agentics:forge`. The skill says so in one line, names the other skill, and runs.

When the model loads a skill from a description match or a forward, both ordinary kinds follow the protocol.

## Explicit implementation request

When a user explicitly asks to start, continue, implement, or work an identified issue, that request authorizes three
things:

- the [continuation check](chain-phases.md#continuation-check);
- phase selection;
- the writing of the local lifecycle artifacts that the work needs.

For such a request, do these steps:

1. Announce the handoff.
2. Apply the selected phase's own entry rule, exemptions, and existing approval evidence.
3. Do not ask for a second handoff confirmation.

A read-only issue question does not qualify. This exception authorizes neither remote writes nor a bypass of the
target's own approval gates.

## The route is already settled

A route is already settled when one of these holds:

- the user named the phase skill themselves (`/agentics:gate branch`, or the same request in words);
- the target is execute for this plan and [plan readiness](chain-phases.md#plan-readiness) holds after all required
  checks;
- the user named the step in the request, its turn has come, and it touches what the user named.

That is the answer the offer would ask for. When a route is settled, announce it in one line and run. Do not ask the
yes/no question. A settled route answers only the handoff question. The target still checks consent.

A step the user named in the request is a commit, a push, a draft pull request, starting execution after planning, or
posting a named comment or issue. It is settled in every skill, with no second question. It covers only what the user
named. A named post that a skill previews first is the exception, as
[approval.md](contracts/approval.md#a-named-post-a-skill-previews-first) says.

The target still checks consent for anything the user did not name. For branch close-out, follow
[Gate's destination proposal](../../gate/references/branch/propose-and-execute.md#step-11-propose-the-next-step) and
[Answers](../../gate/references/branch/propose-and-execute.md#answers). An open spec gap withholds delivery. A push
alone covers only the named ref and destination. Creating a PR or refreshing its body requires consent for that action.
A `gh stack` proposal needs its own yes.

Naming execution up front settles the handoff only. Require [the plan decision](contracts/approval.md#plan-decisions)
and check [plan readiness](chain-phases.md#plan-readiness) before implementing a plan, including on explicit invocation.
Resolve source holds first. Send missing required review or correction proof and unwaived blocking `**Coverage:**` items
to `/agentics:decompose`, naming the gaps.

An approval that `flow status` reports as `unconfirmed here` is not a settled route. The phase that needs the approval
presents the artifact and asks once, and a yes writes a new row. An unattended run cannot ask, so it stops before that
phase and reports the artifact as unconfirmed.

Two kinds of step are never settled by an earlier statement.

- A destructive step: deleting a branch, discarding work, a force push, a history rewrite or an irreversible migration.
  It is confirmed once at the point of action, after the agent has shown the resolved target and what will be lost. The
  reply must name the action or its target in the user's own words; a bare "yes" does not confirm it.
- A write that changes what later agents are told: an instruction file, a skill, a generated verification skill or its
  helper scripts. It needs the user's yes in the session, after the exact text to be written is shown.

A phase selected by `next` follows the same rules. A stale plan can retain readiness after successful comparison. A
current approval alone cannot settle changed sources.

## Target classification

The one list of how a route-out reaches its target. A caller passes the request, target, restrictions, decisions,
evidence and any permission already granted for that action and target. It never reclassifies the target.

Read the rows in order: the first match wins. Check [the settled route](#the-route-is-already-settled) before the table:
a settled route removes an offer's question and changes no other row.

| Target                                                                                                                                                      | Behavior                 | Why                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `/agentics:review feedback`, `/agentics:review interactive`, `/agentics:review axes`, `/agentics:challenge`, `/agentics:diagnose`, `/agentics:zealot tests` | A. auto-forward          | Local only. See the note on `/agentics:zealot tests` below the table.                                                  |
| `/agentics:gate` for a readiness question ("Is this ready to merge?")                                                                                       | A. auto-forward          | Step 0 reads recorded evidence and read-only state, and runs no verification command.                                  |
| `routing`, `/agentics:intent`, `/agentics:spec`, `/agentics:decompose`                                                                                      | A. auto-forward          | They select a phase or write local lifecycle artifacts. Their own approval questions still fire.                       |
| `/agentics:execute` with missing or invalid required sources                                                                                                | to the source owner      | Resolve intent, specification and coverage first.                                                                      |
| `/agentics:execute` with missing required review, unresolved corrections or unwaived blocking coverage                                                      | to `/agentics:decompose` | Name the gap.                                                                                                          |
| `/agentics:execute` with plan approval `unconfirmed here`                                                                                                   | ask first                | The phase that needs approval presents the plan and asks once.                                                         |
| `/agentics:execute` after [plan readiness](chain-phases.md#plan-readiness) succeeds                                                                         | settled route            | Run preflight without repeating the readiness question.                                                                |
| `/agentics:execute` with an unresolved comparison                                                                                                           | hold                     | Name the uncertainty or return the change to its owner.                                                                |
| `/agentics:execute` on any other plan needing approval                                                                                                      | to `/agentics:decompose` | Apply [the plan decision](contracts/approval.md#plan-decisions). Naming execution in advance settles the handoff only. |
| `/agentics:gate`, `/agentics:triage pr`, `/agentics:gh` writes, `/agentics:git`, `/agentics:git resolve`, `/agentics:scaffold`, `/agentics:threat-model`    | B. offer                 | They write code, push, post, or change repository files other than lifecycle artifacts                                 |
| "No skill", normal implementation                                                                                                                           | boundary statement       | Say that this skill has no workflow for the job. The session may do the work directly. Never a stop.                   |
| `_forbidden_`, CI                                                                                                                                           | no forward               | State the boundary and stop. See the guard rails.                                                                      |
| Otherwise: any target that no row above names                                                                                                               | B. offer                 | An unnamed target may write, push, or post                                                                             |

`/agentics:zealot tests` writes only disposable mutant worktrees and snapshot files under the host temporary directory,
plus the worktree metadata Git keeps for them. It removes all of it before it reports.

## Job owners

Every job a skill names has exactly one owner. A skill that does not own a job looks up the owner here and reaches it by
the [target classification](#target-classification) above.

| Job                                                               | Owner                                     |
| ----------------------------------------------------------------- | ----------------------------------------- |
| UX deliverables                                                   | No skill                                  |
| REST and OpenAPI reference documentation                          | `docs`                                    |
| Deleting dead code, unused files or feature flags                 | `routing`, as an ordinary mutating change |
| Hook authoring                                                    | `forge`                                   |
| Instruction-file authoring and edits                              | `forge`                                   |
| The starter instruction file, when none exists                    | `scaffold`                                |
| Principle files                                                   | `forge`                                   |
| Purging a leaked secret: the response and its order               | `ops`                                     |
| Purging a leaked secret: the local history rewrite                | `git`                                     |
| Fixing a finding `gate` raised                                    | `execute`                                 |
| `LICENSE`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `FUNDING.yml`     | `scaffold init`                           |
| Planning offered from `explain` or `docs`                         | `routing`                                 |
| Approval or header repair on an existing spec                     | `spec draft`                              |
| A yes to the threat-model offer in `spec draft`                   | `threat-model`, then back to the spec     |
| The scope of a challenge that `intent` invokes                    | `intent`                                  |
| The repair row for a `mismatch:` line                             | `execute`                                 |
| When root-cause work starts in an incident                        | `ops`                                     |
| A conflict on a pull request branch                               | `git resolve`                             |
| One named review thread, or a draft `triage` produced             | `review feedback`                         |
| A request no skill owns after the ambiguity ladder                | No skill                                  |
| Writing a decision record                                         | `docs`                                    |
| Implementing test-first, or adding tests                          | `tdd`                                     |
| Merge readiness, direct or forwarded                              | `gate` Step 0                             |
| A wording, typo, link or one-line correction to an Agentics asset | `forge`                                   |
| A request worded as creation of standard files                    | `scaffold init`                           |
| Push and force-push                                               | `git`                                     |
| Removing a worktree its run has finished with                     | The skill that created it                 |
| Removing a feature worktree that outlived its run                 | `git worktrees prune`                     |

A "No skill" owner is a boundary statement: the skill says it has no workflow for the job, and the session may do the
work directly.

The last three rows are pointer rows, decided by the rules on who writes to Git: the [git skill](../../git/SKILL.md)
states the rule for a push and a force-push, and [session-storage.md](session-storage.md#worktrees-and-ignore-rules)
states the rule for removing a worktree.

## A. Auto-forward: announce, then run

Use this behavior when the [target classification](#target-classification) marks the target A. Such a target cannot post
or push. It leaves nothing behind beyond the work folder's lifecycle artifacts (`intent.md`, `brief.md`, `spec.md`,
`plan.md`, `state.tsv`). Scratch that it writes and removes before it reports, as `/agentics:zealot tests` does, does
not count.

- Announce in one line that names the situation and the target's safety scope. Then invoke the target with the input and
  any data already fetched:

    > This is one human thread. Running `/agentics:review feedback` drafts only, and nothing posts.

- Consent questions inside the target still fire. Auto-forward hands over the input. It never pre-answers the target's
  own gates.
- For finished work name the [local review mode](../../review/SKILL.md#which-mode) before dispatch. Use `interactive`
  for a PR, file or supplied diff and `axes` for a branch, tag or commit. Keep `axes --security` for a security review
  and `feedback` for a reviewer thread. Never forward to `post`.

## B. Offer-to-forward: one yes/no question

When the table marks a target as an offer, ask one yes/no question naming the effects. Forward only on yes. Use the
specific rows for `/agentics:execute`, which is never an offer. For [PR triage](../../triage/SKILL.md#authorization),
carry only authorized actions. Naming the skill grants no push or post.

> This PR has three unresolved threads and bot findings. Prepare local fixes and draft replies without pushing or
> posting (via `/agentics:triage pr`)?

Name what runs and what does or does not post. A phase-boundary question reads as natural English. Describe the step in
plain English first. Put the invocation in parentheses at the end. Use the
[host's command syntax](contracts/output-discipline.md#skill-command-syntax) with only the skill and mode. Omit argument
placeholders. For example, ask “Ready to close this out (via `$agentics:gate branch`)?” on Codex. Use
`/agentics:gate branch` on Claude Code, Copilot CLI and VS Code Chat. On Antigravity, prefix `gate branch` with `/`.

**On "no", stay where you are.** A declined forward does not become permission to do the target's work under another
heading. Stay inside the forwarding skill's own read-only scope. Report what it already fetched. Ask what the user wants
instead. Never carry out the deferred write. Never run a partial version of it as a compromise. The decline covered the
side effects that the question named. Those side effects, done without the label, do not answer the question.

## Guard rails for both behaviors

- **Forward at most once per invocation.** This guard applies to every skill. A skill invoked by another skill does not
  route the input back to its caller. If the target's own preflight bounces the input back anyway, stop and explain the
  bounce to the user. Never forward again or loop.
- **Outside the explicit implementation exception and a settled route, never auto-forward to a target the table marks as
  an offer.**
- **The forwarding skill does none of the deferred work itself.** It passes along what it already fetched and hands over
  cleanly. Do not add partial analysis under its own heading.
- A row whose target is "No skill" or normal implementation is a boundary statement and never a stop. The skill says it
  has no workflow for the job, and the session may do the work directly.
- A row whose target is `_forbidden_` or CI forwards nowhere. State the boundary and stop.
