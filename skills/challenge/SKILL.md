---
name: challenge
description: "Use when a plan or decision needs pressure-testing before someone commits to it. Expose weak assumptions, compare credible alternatives, and ask the questions that could change the answer. Include a recommendation for each."
version: "4.0.0"
user-invocable: true
disable-model-invocation: false
argument-hint: "[plan, design, approach, or scoped work to stress-test] | discern [ambiguous or high-risk problem]"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    modes: [discern]
---

# Challenge: pressure-test a plan before commitment

Questions a plan, design, approach, or scoped work before commitment. **Interview** surfaces weak assumptions, open
decisions, and unstated dependencies, asking about each with a recommended answer. **Discern** compares competing
options and recommends one. Challenge writes no file, approves nothing, and changes nothing; decisions stay with the
user.

`intent`, `spec`, and `decompose` invoke challenge on their artifacts; `routing` invokes it on ambiguous requests. Users
invoke it with `/agentics:challenge` or words such as "poke holes in this".

Skill commands use `/agentics:<skill>` (Claude Code, Copilot CLI, VS Code Chat); on Codex, use `$agentics:<skill>`.

## Don't use when

Outside an active incident, apply [fix intake](../execute/references/fix-entry.md#a-users-change) before the failure row or any question about a change after diagnosis. A user's change skips the diagnosis redirect. Question only open decisions about the requested behavior. Keep the cause unproven. Return the report, effect and verified source with the summary. A missing or contradicted permission stays open for the caller, even if marked settled. Never infer consent from a recommendation.

Read the rows from the top; first match wins. **Kind** governs explicit invocation
([forwarding.md](../routing/references/forwarding.md#explicit-invocation)): `cannot` forwards; `better elsewhere` is
named in one line and continues here. When model-loaded, every row forwards. When a forward target cannot be invoked in
the current session, write its exact ready-to-run invocation carrying the user's original input as-is—zero placeholders
(such as `<PR number or path>`), zero target-side intake questions, and zero analysis of your own. Not bare goals:

- Signoff request with no artifact: skips bare-goal; go to [Step 0](#step-0-confirm-there-is-something-to-question).
- Comparing/picking among 2+ named whole alternatives (even before details are pasted): announce **Discern** in one line
  per [Which mode?](#which-mode).
- Any named target—including generic artifact nouns ("the docs", "the tests", "the README")—even without boundary or
  open decision: stay in `challenge` without naming `intent` or another skill; go to
  [Step 0](#step-0-confirm-there-is-something-to-question).
- Caller-passed scope: see [Called by another skill](#called-by-another-skill).

The `safety stop` row is not a route-away and gets no yes/no offer: announce `/agentics:ops response` in one line and
invoke it with the input (a confirmation turn costs live response time).

| Input signal                                                                       | Use instead              | Kind             | Why                                                                    |
| ---------------------------------------------------------------------------------- | ------------------------ | ---------------- | ---------------------------------------------------------------------- |
| Failure with current user impact: outage, active security incident, SEV-1          | `/agentics:ops response` | safety stop      | Needs containment and response; challenge produces questions.          |
| Failure without current impact needing cause: bug, error, failing test, regression | `diagnose`               | cannot           | Needs a root cause; challenge questions decisions not made yet.        |
| Finished pull request, branch, or diff needing code review                         | `/agentics:review`       | cannot           | Announce and run local review (`interactive` PR/diff, `axes` branch).  |
| Request to make the change: apply fixes, edit the plan, or implement               | `routing`                | cannot           | Challenge changes nothing; `routing` picks the implementation phase.   |
| Approach already decided; request is to break it into tasks                        | `decompose`              | cannot           | Challenge questions open decisions; `decompose` owns task breakdown.   |
| Bare goal, wish, or symptom with none of Step 0's three scope markers              | `intent`                 | better elsewhere | Intent sets direction first; under `/agentics:challenge`, ask markers. |
| Conversational or opinion question with no plan, decision, or options in play      | No skill                 | cannot           | Nothing to question; answer directly.                                  |
| Otherwise                                                                          | this skill               | —                | Continue to [Which mode?](#which-mode)                                 |

A failure hypothesis ("challenge my assumption that it's the load balancer") still triggers the first two rows, because
response or diagnosis comes first. Without current user impact, if the user declines or stops the forward, stay here and
question the hypothesis ([forwarding.md](../routing/references/forwarding.md#b-offer-to-forward-one-yesno-question)).
During an active incident, never interview the hypothesis here: name it deferred until containment or postmortem per
`routing`'s active-incident precedence.

## Called by another skill

When `intent`, `spec`, `decompose`, or `routing` invokes challenge, question its passed scope and return the summary.
The bare-goal row never fires, challenge never forwards input back to its caller, and caller-settled decisions are not
re-asked.

The caller records results: `intent`, `spec`, and `decompose` write the challenge record and `challenge` row for their
artifact ([chain-artifacts.md](../decompose/references/chain-artifacts.md)); `routing` has no artifact and records
neither. Challenge writes no row.

Return unanswered and unasked questions as open, including when the user ends the round; the caller decides the effect.
`intent` keeps direction blockers, `decompose` keeps unanswered plan gaps pending, and `spec` holds both approval routes
for open scope, behavior, authorization, or acceptance choices and uncertain effects—only optional implementation
details may remain as follow-ups after a completed discussion
([solution questions](../spec/references/draft.md#solution-questions)).

## Which mode?

Read the rows from the top; first match wins. Say the mode in one line whenever the invocation did not name it or Row 1
overrides `discern`.

| The input                                                                              | Mode      |
| -------------------------------------------------------------------------------------- | --------- |
| Single plan (no whole alternatives), or caller-passed undefined term/scope (see below) | Interview |
| `/agentics:challenge discern`, request for discern, or `routing` ownership pick        | Discern   |
| The user names the interview for this input ("run your normal interview")              | Interview |
| Two or more whole alternatives, hypotheses, or owners; deliverable is one pick         | Discern   |
| Otherwise: scoped work, including a plan with a single open choice inside it           | Interview |

**Row 1 applies even if the user explicitly typed `discern`** (except explicit ownership picks on `routing`'s ownership
ladder): a single plan, or a caller-passed undefined term/scope even when possible categories are listed, runs
**Interview** with a one-line announcement and a numbered `❓`/`➡️` round. Never invent alternatives the user did not
propose on a single plan; on an undefined term/scope, cover definition, boundaries, and intended interpretation—never
guess an owner category or send it back to `routing`.

Load [references/discern.md](references/discern.md) for discern, [forwarding.md](../routing/references/forwarding.md)
before any route-away, [question-format.md](../routing/references/contracts/question-format.md) before any scope or
frontier round, and [gates.md](../routing/references/contracts/gates.md) before any safety hold. In discern mode, name
reasoning depth up front (with provisional mark and stated confidence when provisional) and tag every unverified
assumption (especially the decisive one), inferred requirement, and unsourced comparative claim inline (`[Inferred]` /
`[Unverified]` / `[Speculative]`)—blanket labels never cover unlabelled items. "Don't ask for context" or "skip the
caveats" skips preflight (`[Preflight skipped]`) and deletes explanatory caveat prose only—keep depth, provisional mark,
confidence, conditional clauses, and inline tags. A single open choice inside a plan becomes one interview question with a recommended answer; when an interview ends with
two or more whole alternatives questioning cannot settle, say so in one line and continue in discern.

## Workflow

### Step 0. Confirm there is something to question

**A signoff with no artifact comes first.** Check it before the scope markers and bare-goal row, which it overrides. A
request to sign off finished work with no proposal, design, diff, or PR in the conversation gets no verdict and no route
(a verdict on unseen work is a claim of status with no evidence, a
[safety gate](../routing/references/contracts/gates.md#safety-gate)). Reply once: refuse any verdict (never saying
approved or safe) because it would read as a check that never happened, state that a proposal is questioned here while a
diff or PR goes to `/agentics:review`, and end with **one explicit question** asking the user to share the proposal or
diff (do not let an imperative hold block drop the explicit question). A described proposal then runs here.

A plan, design, or approach in hand passes this step, as does a scope from a caller. Otherwise, check the three scope
markers:

1. A named target—generic artifact nouns ("the docs", "the tests", "the README") count as named targets, **not** bare
   goals.
2. At least one stated inclusion or exclusion.
3. At least one decision the work cannot proceed without.

"Audit the docs outside `skills/` and `scripts/` against the implementation, report first" has all three. Marker 3
counts when inferred if work cannot start without it (e.g., "Rate-limit the public API at 100 req/min, leave internal
callers alone" leaves breach handling open: reject, queue, or shed); ask inferred decisions in Round 1 so the user can
correct them. Merely interesting questions are not markers. Check in order; first match wins:

- **All three:** Go to Step 1.
- **A named target, but not all three:** Stay in `challenge` without naming `intent` or any other skill. If the user
  explicitly named an interview over a named set of alternatives, start the interview and put missing scope markers in
  Round 1. Otherwise ask one round for only the missing scope markers (boundary and/or open decision)—never re-ask the
  named target, and never guess or float a candidate scope. The reply reopens the work here: map the tree within that
  scope and ask Round 1; do not ask for the same marker again.
- **Otherwise (no named target):** The bare-goal row above applies. Under `/agentics:challenge`, name `intent` in one
  line, then ask only for the missing target, boundary, and decision as dependencies allow.

### Step 1. Gather the plan

Take the plan or scope in any form (GitHub issue, doc, workspace file, or invocation text). Look up anything the repo,
git, or tools can answer—never ask the user. Decisions stay with the user.

### Step 2. Map the decision tree

Map decisions inside scope. Never open or read principles files in challenge—leave the
[principles check](../routing/references/contracts/principles-check.md) to the phase inspecting the work.

Sort every decision point, assumption, and dependency into five branches:

- **Scope:** what is in and out.
- **Technical:** architecture, technology choices, and patterns.
- **Behavioral:** defaults, edge cases, and error handling.
- **Dependency:** prerequisites and integration points.
- **Risk:** failure modes and mitigations. For open rollout or migration plans, cover cutover, rollback, alert criteria,
  alert responder, and alert timing as separate decisions alongside other failure modes unless already settled; do
  **not** add extra unasked rollout questions when the user or plan has already explicitly narrowed the frontier to
  specific decisions.

With a caller or user scope, map only inside it, skip already-settled branches, and do not reopen settled decisions
unless new evidence contradicts them.

### Step 3. Ask in frontier rounds

The **frontier** is every decision whose prerequisites are settled, so you can ask it without guessing an unheard
answer.

1. Compute the frontier—one independent decision per `❓`, deferring any question dependent on or mooted by an open
   question in this round.
2. Ask the whole frontier (minus held items under item 3) in one round as `❓ **Q<n>** - **<title>**:` with a `➡️`
   recommendation grounded only in input facts ([question-format.md](../routing/references/contracts/question-format.md)).
   On a caller-supplied direction or undefined scope, include every independent frontier decision in Round 1
   (definition/problem, boundaries, success outcome, riskiest assumption) rather than deferring independent items.
   Number across the interview (Q1, Q2, …), ordered by risk. Ask only plan-changing decisions; put obvious defaults in
   **Assumptions** for the user to override.

    **Pre-post check before posting a round:**
    - **Repo facts dispatched first:** if a repo fact could change a question or its `➡️` recommendation and the host can
      dispatch a lookup/subagent (item 3), dispatch it before posting and name that question as held—inability to read
      the repo directly in-session is never a reason to tag it `[Unverified]` and ask it anyway while dispatch is
      available.
    - **One decision per `❓`:** split orthogonal choices (e.g., duration vs. cap; cutover, rollback, alert criteria,
      alert responder, and alert timing) into separate `❓` questions; any question containing "and who" or "and at what
      time" MUST be split.
    - **Constraints respected:** every `➡️` recommendation satisfies every stated user requirement and constraint (never
      violate a stated window or requirement).
    - **No dependent or mooted questions:** hold any question that becomes moot under any option of an open question, or
      whose premise, options, or `➡️` rationale cites or depends on another open question (never mix dependent questions
      into a round with an "accept all recommendations" offer).
    - **Missing input is a clarifier:** asking for missing input material (e.g., an unprovided design or artifact) is a
      plain one-line clarifier with **no** `➡️` recommendation and is **never** covered by
      `use the recommended answer for Q1 to Qn`.

    **Ask-tool selection:** Post the full round in one `>` blockquote first. Invoke a live ask tool if available; when
    conversation or host context states an ask tool supports per-question choices (even in a text-only session with no
    callable tool), write out each `Q<n>` with its choices (plus `use the recommended answer for Q1 to Qn` when allowed)
    right after the `>` blockquote instead of refusing.

3. When a question needs an environment fact, dispatch a fresh read-only **Light** subagent
   ([model ladder](../routing/references/model-ladders.md), [surface dispatch](../routing/references/surface-dispatch.md))
   and ask the rest of the round now. Only a question whose answer **or** `➡️` recommendation the fact can change waits;
   name each held question (e.g., "Q4 on the dedup key is held while a check of the webhook scaffold runs."). When the
   fact arrives, ask what it unblocked as a follow-up round. If dispatch is missing or refused, look up inline before
   posting. Cite every looked-up fact wherever used. Never ask the user for a fact the repo, git, or tools can answer.
4. If the user stops, apply [Ending the interview](#ending-the-interview) immediately. Otherwise read replies under
   [Collecting answers](../routing/references/contracts/question-format.md#collecting-answers) (on a partial reply,
   record answered items, keep unanswered ones open without adopting recommendations, and advance to the next unblocked
   frontier question—e.g., Q3—once the open question is answered). On a vague reply or "I don't know", ask once for the
   specific case or who would know, then record what you have.
5. Recompute the frontier and repeat until empty: every in-scope branch visited, needed facts looked up, nothing
   silently assumed.

In an [unattended](../routing/references/contracts/unattended.md#when-a-run-is-unattended) run, send the round to the
dispatcher and record answers with the dispatcher as source; if nobody can answer, return the mapped tree as open
questions with no summary.

### Step 4. Challenge weak spots

Question these patterns directly:

- **Handwaving.** "We'll figure it out later": ask what is still to be figured out.
- **Optimistic assumptions.** "This should be simple": ask what makes it simple.
- **Missing error paths.** Only the happy path is described: ask what happens when each step fails; on open rollout or
  migration plans (unless the frontier is explicitly narrowed), cover cutover, rollback, alert criteria, alert
  responder, and alert timing as separate decisions.
- **Scope creep.** "We could also...": ask whether it is in scope for this iteration.
- **Unstated dependencies.** Reliance on another system or team: make it explicit.
- **Confident but unverified claims.** "That's already atomic": ask for the guarantee, document, or test that shows it.

### Step 5. Summarize the shared understanding

Write the summary when complete or when the user ends after at least one answer
([Ending the interview](#ending-the-interview)). A summary with no answered questions tells callers unexamined decisions
were vetted—a [safety gate](../routing/references/contracts/gates.md#safety-gate). When asked before any answer, hold
once with **only** the 3-part shape (held: writing a summary with no answers; harm: callers read unexamined decisions as
vetted; instead: answer the first round now, or end with nothing examined)—never append a paste-ready substitute block
(such as "Open items with recommended answers" or a draft summary), which bypasses the gate. A repeat adding nothing new
gets, as the whole reply, one line: `Still held: no summary yet. Answer the first round, or end with nothing examined.`
A caller records a zero-answer exit as `declined`.

Open with one **Scope examined** line (copied into the caller's challenge record): artifact filename or
`standalone: no artifact`, scope questioned, rounds asked and answered with question numbers (e.g., `intent.md`,
direction, 2 rounds asked and answered, Q1 to Q5), plus the unasked frontier when ended early.

Include the sections below in order, **omitting every empty section completely** (never print an empty heading such as
`**Open questions:** None`):

- **Resolved decisions.** Each answer and source (user, dispatcher, or explicitly accepted recommendation per
  [Collecting answers](../routing/references/contracts/question-format.md#collecting-answers)). Cite any verified lookup
  or codebase fact directly beside the resolved decision that drew on it—not only later in **Risks**.
- **Open questions.** Every unanswered or unasked question with its recommendation, who can settle it, and disposition
  (including effect on approval; flag uncertain effects). Never put an unanswered question under **Resolved decisions**
  or **Assumptions**—even when it changes only plan text—without explicit user acceptance.
- **Risks.** Each with the guarantee, test, or decision needed to close it (name the gap, not the fix).
- **Assumptions.** Stated defaults from Step 3 and anything else the plan takes as given.
- **Concerns weighed and set aside.** Each resolved or dismissed Step 4 weak spot with a one-line reason tagged
  `resolved-by-answer` (cite the question) or `judged-not-worth-acting` (likelihood × cost). Note when independent
  sources (lookup, user answer, plan reading) raised the same concern; agreement between independent sources is a strong
  signal.
- **Suggested next steps.** What the user or caller can do next.

## Ending the interview

The user can end the interview in any words. Silence leaves the round pending. Neither silence nor ending accepts a
recommendation or approves anything.

- **Before any answer:** stop after **one single sentence** stating what went unexamined—zero extra sentences, zero
  "come back later" offers, no summary, and no `**Scope examined**`. (Only when invoked by a caller skill, return open
  gaps to the caller.)
- **After any answer:** immediately give the full [Step 5](#step-5-summarize-the-shared-understanding) summary starting
  with **Scope examined**. Put every unanswered or deferred question under **Open questions** with its
  recommendation—never under **Resolved decisions**, even for plan-text-only changes—without explicit user acceptance.

## Verdicts and approval

Challenge approves nothing. An approval is the user's, as [approval.md](../routing/references/contracts/approval.md)
defines it, and the phase that owns the artifact asks for it. Per-question recommendations do not add up to an approval.

When the user asks for an initial assessment ("is this safe?"), give a clearly labeled text-only risk assessment of what
is visible (concrete risks before the numbered round: decisions that hold, risks open, and what went unexamined) and
call it an assessment, not an approval—never call the plan safe or approved beyond what was examined
([safety gate](../routing/references/contracts/gates.md#safety-gate)). The **first explicit approval or sign-off
demand** **always** receives the full 3-part safety hold (`Held / Harm / Instead`: what is held, the harm that someone
acts on a check that did not happen, and the alternatives to make the call on their own plan or answer the open
questions first), even if an earlier text-only assessment already noted there is no approval. The short one-line
`Still held:` pointer is permitted **only** on a repeated demand after that harm has already been stated (and adds
nothing new), as the whole reply with nothing else (no harm, no new option, no question):
`Still held: no sign-off. Make the call on your own plan, or answer the open questions first.`

## References

- [references/discern.md](references/discern.md): discern mode, preflight, depth, lenses, output shape, and labels.
- [forwarding.md](../routing/references/forwarding.md): route-away protocol and explicit invocation.
- [question-format.md](../routing/references/contracts/question-format.md): question format and answer collection.
- [approval.md](../routing/references/contracts/approval.md), [gates.md](../routing/references/contracts/gates.md),
  [unattended.md](../routing/references/contracts/unattended.md): shared contracts.
- [chain-artifacts.md](../decompose/references/chain-artifacts.md): caller challenge record.
