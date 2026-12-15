# 06. Ship

Close out the work: run the completion gate, do the GitHub mechanics, settle the docs, and leave a capsule for the next
session.

## Ask about merge readiness

```text
Explain this PR and tell me whether it's ready to merge.
```

You get both the explanation and a readiness answer. When routing or another skill forwards the question,
[Gate's preflight](../../skills/gate/SKILL.md#step-0-preflight) uses recorded evidence and runs no commands. To request
fresh verification of the current `HEAD`, ask Gate directly, for example `/agentics:gate Is this ready to merge?`. Gate
names the verification command it ran or explains why tests remain unverified.

Either way, Gate distinguishes recorded results from fresh ones and flags pending, failed, stale or unavailable checks.
It makes no branch decision, writes no workflow record and publishes nothing. Only an explicit checkpoint (`gate check`)
needs an artifact and pass criteria.

## Run the completion gate

```text
I'm done with this feature branch. Run the gate.
```

[`gate`](../../skills/gate/SKILL.md) checks the branch and reports what passed, what was skipped and why. For a planned
change, it repeats the [scope check](04-build.md#run-the-approved-plan) and confirms that each task has passed its
required checks. A reorder that still passes those checks needs no new approval. Missing approval or an unavailable
audit keeps the branch from being ready.

If recorded changes still need wording in the intent, spec or plan, Gate shows each eligible diff before review. You get
one question with a separate choice for each document. For example, “Keep the original intent. Approve the revised
spec.”

- **Approve** records a fresh approval for that exact revision. It grants no permission to start work.
- **Keep** removes only Gate's proposed edit and leaves the entry open.

Gate checks the whole file before either action. If even a note changed after you saw it, Gate preserves that change and
stops for a fresh comparison. It leaves proposals open when unattended, reports unclear or conflicting edits and ignores
unrecorded entries. Changes to reviewed scope go back to the responsible phase for review and approval.

Gate refreshes the docs before running tests, then reviews the change and reports open findings by severity. Missing
approvals, missing completion evidence, blocking plan or spec review findings and an unavailable audit must be resolved
separately. For other unresolved Critical or Important findings, including documentation, Gate waits for your choices
before proposing what to do with the branch.

- **Fix** sends the finding back to the person or agent responsible for correction and a recheck.
- **Accept** normally records a waiver. For an unexplained commit, confirm that you made or requested that exact change.
  Gate can also use a verified earlier instruction tied to the change. It records ownership immediately in this clone.
  That record proves neither review nor verification.
- **Defer** records the finding with a linked issue. Without a link, Gate explains that this would count as Accept and
  requires the same evidence. A deferral or waiver cannot establish ownership or release work that depends on an
  unexplained commit.

Gate reruns the audit after repairs. You can ask for the exact files, commits, approval versions and check results
behind the report. You decide separately whether to merge, open a draft pull request, keep the branch or discard it.
Pushes, pull requests and merges still need authorization.

For the full record of verdicts, skips and their reasons, see
[Gate's recording rules](../../skills/gate/references/emission.md). The docs refresh and review can be skipped with
`--no-docs` and `--no-review`. Gate records the skip and explains what went unchecked. On a security-sensitive diff,
`--no-review` still runs the fast security scan. After opening a draft pull request, Gate announces one follow-up about
ten minutes later for CI and review feedback. You can cancel it.

## GitHub mechanics

```text
Open a draft PR for this branch: proper description, linked issue.
```

```text
Triage the PR in one pass: failing checks, review comments, bot findings.
```

Why this phrasing works: any GitHub operation routes to [`gh`](../../skills/gh/SKILL.md), MCP-first with `gh` CLI
fallback; it detects what your host exposes. "One pass" is [`triage`](../../skills/triage/SKILL.md)'s shape: it
orchestrates everything the PR needs in a single sweep. Know its posting posture going in. Replies to bot findings post
automatically; replies to human reviewers are drafted for your approval, never auto-posted.

The draft PR's description follows `gh`'s [PR body contract](../../skills/gh/references/pull-requests/body.md): a
Summary with the smallest useful visual when the change has a shape to show, Evidence from what actually ran (the gate's
test run when the gate opens it; its audit status lines stay in chat), and Impact stating what a revert undoes and what
could break. If your repository has a PR template, its headings win; the contract fills them and adds none. When a
review changes the PR's scope, ask for the body to be refreshed so a squash merge's commit message describes the final
diff.

## Settle the docs

```text
Update every doc this change touched, and flag any claim you couldn't verify against the code.
```

Why this phrasing works: "every doc this change touched" gives [`docs`](../../skills/docs/SKILL.md) a reconcile target
rather than a writing prompt, and "flag any claim you couldn't verify" invokes its evidence-backed posture. Drifted docs
get fixed against the source of truth, not rewritten from memory. Bonus mode: "unslop this README" strips AI tells from
prose without touching the facts.

## Leave a capsule

Invoke the user-only `handoff` skill with your host's explicit syntax:

| Surface                                   | Invocation          |
| ----------------------------------------- | ------------------- |
| Claude Code, Copilot CLI, or VS Code Chat | `/agentics:handoff` |
| Codex                                     | `$agentics:handoff` |

Why this works: [`handoff`](../../skills/handoff/SKILL.md) compacts the session into a handoff document: what happened,
what's in flight, what's next. It's user-invoked by design. Agentics suggests it at session end but never runs it for
you, because you decide when a session is over.

A long session does not always reach the end intact. When the harness says the context is about to be summarized, the
conversation loses detail while the work keeps going:

| Surface                                   | Invocation                 |
| ----------------------------------------- | -------------------------- |
| Claude Code, Copilot CLI, or VS Code Chat | `/agentics:handoff resume` |
| Codex                                     | `$agentics:handoff resume` |

Why this phrasing works: `resume` mode writes a short capsule to a file — intent, what is in flight, what is verified,
the next step — because a note kept in the conversation is summarized along with everything else. It takes seconds, it
leaves the session open and `recall` can read it later. A capsule can point to an earlier decision. A summary alone
cannot authorize a runtime change.

**Pitfall:** don't end a working session without `handoff`. The `recall` skill can rebuild context from transcripts and
the shared record, but that's the expensive fallback, mining and verification every time. The capsule is cheap, exact,
and written while the context is still loaded. Thirty seconds now, or several minutes at every future session start.

That ends the main path. Once the change is live, incidents, runbooks, and metric work are on the
[Operate](side-operate.md) side page.

Next: the [reference pages](README.md#reference)
