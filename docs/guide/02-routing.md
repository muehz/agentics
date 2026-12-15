# 02. Routing

Your session's own assistant is the entrypoint. The host surfaces every installed skill's description and your assistant
loads the one that owns the request, and the [`routing`](../../skills/routing/SKILL.md) skill carries the decision tree
for lifecycle phases and multi-skill requests. Your job is to give your session a routable request. This page shows how.

Skill commands here use the `/agentics:<skill>` form that Claude Code, Copilot CLI, and VS Code Chat accept. On Codex,
type `$agentics:<skill>` instead.

## Show where the work stands

Name the issue or work folder and say what you want to do next.
[Routing](../../skills/routing/references/chain-phases.md) reads the work history. If your intent still needs approval,
the session returns to `intent`. A plan still awaiting your go-ahead goes to `decompose`. A change to the approved text
of the intent or spec needs fresh approval. After an intent change, the session checks that the spec still covers it.

A change to the plan can leave the original approval marked `stale` even when work can continue. Read the separate plan
readiness line in `agx flow status` if you want to see why.

- `current` means the usual checks can proceed.
- `compare` means the session must [check the plan against the approved scope](04-build.md#run-the-approved-plan) first.
  A later approval of the intent or spec requires this check even if the plan stayed the same.
- `blocked` means the session must resolve a problem first. Missing, revoked or unreadable evidence stops affected work.
  An approval copied from another clone needs confirmation here.

An older plan can qualify if this clone confirms the approvals and can prove which spec and intent the approved plan
came from. Verified copies from history can supply that proof. If the clone recorded the link but has no old copy, the
session says it cannot show a historical diff and checks the entire outline. Adding a heading or link today proves
nothing about the original. If the plan stands alone, proof of origin is missing or the helper lacks this report, you
must approve the edited plan itself. If the helper fails, the session reports the gap and holds any work it cannot
verify.

[`intent`](../../skills/intent/SKILL.md) captures and challenges the problem, outcome, and scope, then asks you to
approve it. [`spec`](../../skills/spec/SKILL.md) defines the solution, sized to what the work needs. Every spec gets an
independent review before you are asked to approve it. [`decompose`](../../skills/decompose/SKILL.md) turns the spec
into ordered, testable tasks. On routine work you can approve the spec and authorize the start in one answer.
[`execute`](../../skills/execute/SKILL.md) implements an approved plan and verifies each task. After implementation is
complete, [`gate`](../../skills/gate/SKILL.md) verifies closure and records the result. The
[Agentics AI SDLC](../AISDLC.md) describes the risk tiers that decide how many approval questions you see.

You do not need a separate command to enter the chain. Ask to start or continue work ("let's work on #123", "implement
this issue") and [`routing`](../../skills/routing/SKILL.md) reads the issue, checks for an existing branch, pull
request, or work folder, and enters the phase that owns the work now. Once the checks pass, `execute` continues within
scope. Push, pull request creation and merge each require their own authorization. To choose a phase yourself, invoke it
directly, for example `/agentics:intent` or `/agentics:spec`.

Use these prompts for five common starting points:

```text
Implement the issue displayed above. It adds a CSV export endpoint, and no intent or approved plan covers it yet.
```

Routing's continuation check finds no existing work, so the chain starts at `intent`. The issue describes a requested
behavior change; displaying it does not establish that planning has happened. The
[chain-entry rule](../../skills/intent/SKILL.md#when-the-chain-is-required) owns when that process applies.

```text
Write the spec for the intent I approved in this work folder.
```

This goes to `spec` after the session reads the intent and finds your current approval of it in the work folder's
`state.tsv`. Every intent leads to a spec, so a concrete intent gets a short one rather than none. The spec's
independent review runs before you are asked to approve it. Writing the spec does not approve it.

```text
Page 2 of the export list repeats the last row of page 1. Fix it.
```

A failure report goes to `diagnose` first. If a plan already covers the work, the session checks that plan. Otherwise,
once the cause is known, the fix can take the [small-fix path](../AISDLC.md#the-small-fix-path) only when every signal
holds. The session explains which signals apply. For a qualifying fix, the session tests the failure first and Gate
checks the result. Other fixes enter the full chain. You can request the full chain at any time.

```text
Continue implementing the approved plan in this work folder. Read its task list and resume the remaining work.
```

The session checks the original approval, any changes to scope and the evidence for completed tasks before `execute`
releases more work. A plan file alone cannot establish any of these.

```text
Explain the issue displayed above: what problem does it describe, and what would change for users?
```

This asks for an explanation, so the session answers through the relevant domain route without starting the
implementation lifecycle. Naming an issue does not turn a question into a request to build it.

## Describe the outcome, not the tool

```text
Checkout requests started timing out after yesterday's deploy. Find the root cause before proposing any fix.
```

Why this phrasing works: the symptom ("timing out after yesterday's deploy") and the demanded outcome ("root cause
before any fix") are the routing signals. They match the [`diagnose`](../../skills/diagnose/SKILL.md) skill's trigger
exactly, so no tool name is needed. Routing goes by the deliverable phrase, the thing you ask to be produced, not by
incidental nouns in the sentence. Put the outcome in the main clause.

## Review a diff or address feedback

```text
Review the diff on PR #42 for correctness.
```

[`review`](../../skills/review/SKILL.md) reports its findings locally. If a bot has already flagged a problem, the
review mentions it once as context. The bot's request to fix it or reply grants no permission to do either.

```text
Address the bot findings on PR #42. Prepare the fixes locally.
```

This asks [`triage`](../../skills/triage/SKILL.md#authorization) to verify the findings and prepare fixes. In plain
language, name each push or post you want. The explicit `/agentics:triage pr 42` command also authorizes pushing fixes,
posting bot replies and posting a summary. Replies to people stay drafts in triage.

## Name a skill when you already know the workflow

```text
Review this change interactively. I want the checklist and a review verdict.
```

```text
Use TDD to add rate limiting to the login endpoint.
```

Why this phrasing works: skills own the bounded, well-defined workflows: review, commits, GitHub operations. Naming one
makes the route explicit. The second example names `tdd`, but the change is not a task in an approved plan, so routing
starts at `intent`; once the plan is approved, `execute` applies `tdd` to each task. Slash syntax and plain phrasing are
equivalent for model-invocable skills (see the [guide conventions](README.md)).

## Compound requests are fine, if you say the dependency

```text
Add the export endpoint, and once it exists, wire the dashboard button to it.
```

Why this phrasing works: "once it exists" tells routing the second half consumes the first half's output, so the work
runs sequentially instead of as two independent streams. Independent halves ("also, separately, ...") run in parallel.
You never manage the dispatch. You only make the dependency explicit.

**Pitfall:** a skill-sounding noun in your sentence is not always the route. "The deploy runbook says the flag exists,
but staging still fails; find the root cause" routes to `diagnose` because the requested output is a root cause. "Author
a deploy runbook" routes to the `ops` skill because the runbook is the output. If Agentics routes somewhere you did not
expect, state the outcome more precisely.

If the work touches code you don't know yet, start with the [Understand](side-understand.md) side page. You can return
to it from any phase.

Next: [03. Plan](03-plan.md)
