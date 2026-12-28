---
name: intent
description: "Use when someone asks to add, change, or build something that could alter behavior, an interface, or a contract, even when the request already seems clear. Record the problem, desired outcome, and constraints, and challenge assumptions before any code changes. A one-task change gets a short brief instead."
version: "4.3.0"
user-invocable: true
disable-model-invocation: false
argument-hint: "[topic or problem]"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    artifact: intent.md
---

# Capture: problems into intents

This skill captures and challenges the problem, outcome, affected users and systems, scope, and constraints in `intent.md`, resolves the direction, and asks the user to approve it. The approved intent goes to `spec draft`. A one-task change on the middle path gets a short `brief.md` instead, and its approved brief goes to `execute`. Intent does not choose the solution, approve implementation, author slices, or build a task graph.

Skill commands here use the `/agentics:<skill>` form; on Codex, type `$agentics:<skill>`.

## The first reply, and what to do without tools

**What the first reply does.** Walk this list; the first line that holds decides the reply.

1. **A user's change** after a declined or inconclusive diagnosis: unless the user's instruction already states the effect, the reply is the one runtime-change yes/no question ([Step 0](#step-0-preflight)) and no direction question. On a no, say the change is not captured and stays on hold, write nothing, and send nothing to `diagnose`.
2. **Model-loaded, and a Don't-use row matches:** forward that row's skill with the user's input verbatim, and add nothing of your own (no starter question, no remark about staying here).
3. **A musing** ("could we...?", "what would it take...?") with no ask to work it toward implementation, under any invocation: answer it directly, offer to capture it in one line, ask no direction question.
4. **A deferred or declined approval** on an unchanged artifact: take a new explicit approval or revision request to Step 4. Otherwise report the prior decision and stop without asking again.
5. **The user declines the chain entry:** [waive it](#when-the-chain-is-required).
6. Otherwise: [Step 1](#step-1-gather-the-direction), then the interview or the brief.

**When you cannot run or read something** (no shell or write tool, no repository, a file not in the conversation), one rule covers every step:

- Show each command with every value resolved, marked "not run here", and each file as its full text.
- Treat facts the conversation states as observed. Mark what it does not state `assumed, pending confirmation` and write on: a file or path you cannot read is an assumption, never an open question.
- Show the complete proposed deliverable. Continue only through steps whose prerequisites are met.
- Ask required runtime-change questions. If review, staging or the current artifact hash is missing, explain the hold and leave approval and downstream work pending. Do not ask for approval yet.

## Don't use when

Read from the top; the first match wins. The **Kind** column governs explicit invocations ([forwarding.md](../routing/references/forwarding.md#explicit-invocation)): a `cannot` row forwards, and a `better elsewhere` row is named in one line and the run continues here. When the model loaded this skill on its own, every row forwards.

| Input signal                                                                                               | Use this instead       | Kind             | Why                                                              |
| ---------------------------------------------------------------------------------------------------------- | ---------------------- | ---------------- | ---------------------------------------------------------------- |
| A live failure needing its cause, not a [user's change](../execute/references/fix-entry.md#a-users-change) | `diagnose`             | cannot           | Intent forms a direction; it investigates no failure.            |
| An approved spec or legacy design needs only decomposition into tasks                                      | `decompose`            | cannot           | Intent ends at the approved intent and writes no plan.           |
| An approved intent exists and the solution needs definition                                                | `spec`                 | cannot           | `spec draft` specifies the solution.                             |
| An existing plan or scope needs holes poked in it before commitment                                        | `challenge`            | better elsewhere | Under `/agentics:intent`, capture the direction the plan serves. |
| The only open work is UX deliverables (flows, wireframes, mockups)                                         | No skill               | better elsewhere | Agentics has no UX workflow; say so, then capture the problem.   |
| A change in the exempt class that [the chain rule](#when-the-chain-is-required) names                      | Make the edit directly | better elsewhere | A change with no behavioral effect has no "why" to record.       |

A concrete new request matches none of the `decompose`, `spec`, or `challenge` rows, even when it already states its outcome, scope, or design: capture it here. Frontend implementation is an ordinary mutating change, not UX deliverables. When the grammar leaves the outcome unclear, `routing`'s **Commission, not grammar** rule applies: one clarifying line, never a phase.

## Workflow

On write refusal or partial write, stop staging and handoff until [recovery](../execute/references/flow-commands.md#write-recovery).

Track Steps 0 to 4 under [workflow steps](../routing/references/contracts/workflow-steps.md) on the intent path. The brief path uses [brief.md](references/brief.md) (a folder holding `brief.md` and no `intent.md` resumes at [its Ask](references/brief.md#ask)).

### When the chain is required

Mutating work enters the chain when the change could alter what the software does, an interface it exposes, or a contract someone depends on. The **exempt class** needs no chain: changes that cannot alter behavior (formatting, typos, comments, dead links, semantic-neutral renames). Outside it, size decides only the path, via [small-fix classification](../routing/references/chain-phases.md#small-fix-classification):

| Classification outcome | Path                                                        |
| ---------------------- | ----------------------------------------------------------- |
| small fix              | invoke `execute fix` in the same turn; intent edits no code |
| `brief`                | the middle path: write `brief.md`                           |
| full chain             | write `intent.md`, Steps 0 to 4 below                       |

A one-line change to a documented default is mutating. The user can move work onto a heavier path at any point: once they ask for the chain or `intent.md`, write the intent, never a brief. An approved plan or brief in the work folder satisfies the rule; work that turns mutating mid-session enters here.

**The middle path** runs no direction interview and asks only a question the brief cannot be written without. The reply that presents the written, reviewed brief ends with the approval question naming `execute`. Read [brief.md](references/brief.md) before the first reply.

**Waiving the chain entry.** Entering the chain is a [process gate](../routing/references/contracts/gates.md#process-gate). When the user declines it, name the cost once (no recorded problem, no challenged assumptions, nothing for a reviewer to reconstruct the decision from). On the next reply that still declines, in any wording, comply at once without holding again or asking for the work root:

1. Resolve `<work-root>` from `AGENTS.md` (default `docs/specs`) and record one `waive` row. Ask for no reason: `why` is the user's own words, and when they gave none it is exactly `none given`, never your paraphrase:

        agx flow log intent waive chain ok "$reason" none "done change made with the chain entry waived" --folder "$work_root/unassigned"

2. Make the change in this session. Write no `intent.md` and no other artifact.
3. Name the waiver in the report, derived from that row, with the cost in one clause.

Commits, pushes, and pull requests for the waived change keep their own rules.

### Step 0. Preflight

**A user's change.** When the user directs a change after a declined or inconclusive diagnosis, read [fix intake](../execute/references/fix-entry.md#a-users-change) now and apply it before routing, any interview, edit or row, including brief entry and resume. Carry the report and decision. An instruction is the runtime-change yes only when it states what changes, where, and for whom ("make `/export` stream rows"); a goal ("add whatever keeps exports from failing") is not. Record a stated effect and its source under **Decisions** and ask nothing; otherwise the reply holds that one yes/no question and no other. Unattended with missing consent, ask nothing: write the draft (`intent.md`, or `brief.md` on the middle path) with the missing yes as a `blocker`, log the pending row as [Step 3](#step-3-write-the-intent) says, ask no approval question, log no approval row, implement nothing, and hand nothing to `execute`. Waiving an open question cannot grant consent.

**Invocation.** The run is explicit only when the user's own message names `intent` (`/agentics:intent`, `$agentics:intent`, "use intent"). Anything else is model-loaded, however the skill reached you. Check the input against **Don't use when**. Model-loaded, forward each matching row in this turn via [forwarding.md](../routing/references/forwarding.md#target-classification): carry the original input verbatim, forward once, ask no starter question for the target, and run none of its work yourself, whatever the user says is already fixed. Explicit, a `better elsewhere` row gets one line naming the other route and the run continues at Step 1. Model-loaded on the exempt-class row, make the edit directly, name the exempt class in one line, and write no intent.

### Step 1. Gather the direction

Read current project state, any issue, PR, or file the user names, and any existing intent before asking a question. Extract problem, beneficiary, outcome, scope, constraints, and decisions from the conversation and evidence; separate user decisions from recommendations, and look up repository facts yourself (never ask the user to paste what you can read). An existing intent with unresolved direction stays here.

**How the run arrived** decides which pre-interview checks run: read the arrival table in [references/capture-procedures.md](references/capture-procedures.md#step-1-arrival-and-binding) and run and report every required check before any direction question. Report the [continuation check](../routing/references/chain-phases.md#continuation-check) in one line (`continuation check: no related work`, or the match) on every model-selected run and every forward from `execute` that carries findings, before classification or `execute fix`; when it cannot run, show its `git branch` and `gh pr list` commands with the issue number and slug filled in. A forward from `execute` reuses its findings: derive no cause, evidence or reproduction again, and ask nothing about the failing input or where a bad value comes from. When you first classify a small fix or `brief`, give [the announcement](../routing/references/chain-phases.md#the-announcement) with all five signals, evidence and the full-chain option, each signal measured from the repository or the stated facts and never asked of the user. Reuse a supplied classification without repeating the announcement.

**Binding the flow.** Record state with bare `agx flow …` ([flow-state.md](../execute/references/flow-commands.md#commands)) and pass `--folder <work-folder>` on every call; the bind rule is in [capture-procedures.md](references/capture-procedures.md#step-1-arrival-and-binding).

### Step 2. Challenge the intent

Keep this step on the direction; the [principles check](../routing/references/contracts/principles-check.md) belongs to a phase inspecting an artifact.

**The empirical fork.** Apply the [empirical questions contract](../routing/references/contracts/empirical-questions.md) before the challenge. A claim a measurement could settle (timing, size, whether an approach works) is run if cheap, or offered as a measurement or prototype with its estimate in the same reply if costly. Never state it as settled without an observation, and never ask the user to guess it.

**The challenge.** Read and invoke [challenge](../challenge/SKILL.md) (and [chain-artifacts.md](../decompose/references/chain-artifacts.md) for the Challenge record's five fields; improvise neither) on why the work matters, the observable success outcome, scope, constraints, and goal-invalidating assumptions. Choices the user already stated go under **Decisions** with the user as source and are never re-asked or reopened (their terms included); ask only what the stated facts leave open. Wait for the user's actual answers: never invent or assume them, and never record a resolution the user did not give. Capture-only is not a decline of questions: run the challenge, save the actual disposition and open questions, and report the route without starting another skill. Resume unanswered questions until direction questions resolve (no round limit); solution design, interfaces, slicing, and tasks stay downstream. The frontier holds direction questions only: once each is answered, the challenge is `ok`, and a question about the solution is `downstream`, never another round. Write the intent and log the `challenge` row in the reply that receives the last answer. A forward's cause, evidence and reproduction are settled inputs, never questions.

**Execution safety gate.** The challenge must run with at least one round put to the user (or cite a carried-forward `prior record dated YYYY-MM-DD`). Naming `challenge` or weighing risks privately is not execution, and marking it `ok` without a round is a status claim without evidence ([safety gate](../routing/references/contracts/gates.md#safety-gate)): offer the round now or a `declined` record.

**Open questions.** Label every remaining item in **Open questions**:

- `blocker`: unanswered direction question naming the decision or evidence needed (stays here).
- `deferred`: user-deferred (or waived under Step 4) with reason and resolver; silence is not deferral.
- `downstream`: solution behavior/design for `spec draft` or implementation detail for `decompose`, naming the owner (never disguise an unsettled problem, outcome, or scope).

**A decline.** Honor a user decline in the reply that carries it, never after a confirmation: name the cost once (`spec` would have to invent the answers), save what is known, leave unanswered questions as `blocker` (no `Next owner`, no approval question), include the five-field `**Challenge record:**`, and log the `challenge intent.md declined` row ([Step 3](#step-3-write-the-intent)). Propose no answer of your own and ask nothing again. A round the user ends mid-way is in [capture-procedures.md](references/capture-procedures.md#step-2-challenge-edge-cases); [unattended runs](../routing/references/contracts/unattended.md#when-a-run-is-unattended) follow that contract.

### Step 3. Write the intent

Write or update `intent.md` per [chain-artifacts.md](../decompose/references/chain-artifacts.md#intentmd) with the six sections in order: **Problem**, **Outcome**, **Affected users and systems**, **Constraints**, **Decisions**, **Open questions**. Open a new intent with `# Intent: <topic>` (no front matter) and the five-line card from [skim-rules.md](../decompose/references/skim-rules.md#the-card) (`Change`, `Why now`, `Out of scope`, `Risk`, `Source`; no `Ask` line), each line exactly one complete sentence (a subject and verb, never a fragment or two sentences). Preserve an existing intent's layout unless conversion is requested. Render the five-field `**Challenge record:**` (session `YYYY-MM-DD` date) with one consistent `<work-folder>` path across staging, evidence, and `agx flow log`.

Read [references/capture-procedures.md](references/capture-procedures.md#step-3-writing-and-logging) for section rules, forwarded constraints, the challenge record, and the `diagnose` waiver row.

**Store, stage, and record.** Resolve storage per [Write, stage, commit](../decompose/references/chain-artifacts.md#write-stage-commit) and [Feature branch before the first commit](../routing/references/chain-phases.md#feature-branch-before-the-first-commit) (on the default branch, create and announce the branch without asking, and never assume the folder is no repository when the context names a branch). `create` logs only on first write. On a new file, stage `intent.md`, confirm it via `git diff --cached --name-only`, then log:

    agx flow log intent create intent.md ok "<one line: why the work exists>" intent.md "intent record the challenge result" --folder <work-folder>

When the interview ends, however it ends, the `challenge` row is required before Step 4. Bind the outcome to `$decision`, the result (`ok`, `declined` or `pending`) to `$status` and the next step to `$next` (`intent ask for approval` for `ok`, `intent resume the challenge` for `pending`). An unattended run with nobody to answer writes the draft with open blockers (a missing runtime-change yes among them), logs `challenge intent.md pending`, asks no approval question, logs no approval row, and reports approval pending:

    agx flow log intent challenge intent.md "$status" "$decision" intent.md "$next" --folder "$folder"

Stage `state.tsv` separately (`git add -- <work-folder>/state.tsv`); never stage a local-store folder. Write no sibling files besides `state.tsv` and an outgrown `brief.md`.

**After approval.** Never edit an approved `intent.md` body to record a divergence (editing stales approval); `execute` appends to `## Divergences` and `gate` reconciles per [chain-artifacts.md](../decompose/references/chain-artifacts.md#the-divergences-section).

### Step 4. Route to spec and ask for approval

**Route.** First confirm the `challenge intent.md` row is logged; if it is missing, log it now. Every resolved intent goes to `spec draft`. Record the route in **Decisions** on one labelled line (e.g., `- **Next owner (assistant routing judgment):** spec — <what the solution must define>`).

**Open blockers (process gate).** While any `blocker` remains, write no `Next owner` line and ask no approval question. On the first request to proceed past them, name the cost once (`spec` would have to invent the answer) and keep them open; a reply that accepts the hold while asking for something else is not a second decline. On the next reply still asking to proceed, comply at once without repeating the cost: relabel each blocker `deferred` (reason `waived by the user`, resolver `spec draft`), write the `Next owner` line, log one waiver row with the resolved folder and the user's own reason or `none given`, and go on to the summary and approval question (logging no approval yet):

    agx flow log intent waive direction-blockers ok "$reason" none "intent ask for approval" --folder "$folder"

**Status line and question.** Once zero blockers remain, re-stage `intent.md` and run `agx flow status --folder <work-folder>`. Retain the resolved path and `hashes: intent.md text=<hash>` per [Decisions and evidence](../routing/references/contracts/output-discipline.md#decisions-and-evidence). If status fails or the hash is missing, explain the hold and leave approval pending.

Summarize the direction, then print one line: `Status: <n> open questions (<d> deferred, <w> left for the spec) · approval pending` (or `Status: no open questions · approval pending`), with `<n> = <d> + <w>` and no blocker count.

> "Approve this direction? Your yes lets `spec draft` define the solution. Implementation stays on hold."

Ask once when due in attended runs (including capture-only). On resume apply [Asking again](../routing/references/contracts/approval.md#asking-again) first, and report an unchanged deferral or decline without asking. Unattended runs ask nothing and report approval pending. Intent never opens issues or authors slices.

**The answer and guarded approval.** Interpret the reply under [approval.md](../routing/references/contracts/approval.md); the reply matrix, re-entry with approval pending, and [stale reapproval](../execute/references/flow-approval-and-audit.md#stale-approvals-and-reapproval) are in [capture-procedures.md](references/capture-procedures.md#step-4-approval-and-re-entry). Third-party sign-off is not the user's approval; an affirmative with a change is an edit request (revise, re-stage, re-show, re-ask). Before logging either answer, bind the resolved folder to `$folder`, the offered intent's text hash to `$hash` and the approval basis or decline from the reply to `$decision`. On a clear affirmative, write the guarded row and stage `state.tsv`:

    agx flow log intent approve intent.md ok "$decision" auto "spec define the solution" --folder "$folder" --expect-blob "$hash"

If the [approval guard](../execute/references/flow-approval-and-audit.md#the-approval-guard) refuses, `intent.md` changed after display: re-run `flow status`, re-show, and re-ask (never bypass the guard).

**A no.** An explicit no, even with a reason ("No. The retention section is wrong now."), is a decline, not an edit request. In that reply write the row, say the intent is written and unapproved, start no spec, and ask nothing again (offer a revision only after):

    agx flow log intent approve intent.md declined "$decision text=$hash" none "intent revisit the direction" --folder "$folder"

When a stale approval has no diff to show, say so and ask the one approval question in the same reply; never ask for the text first.

**After a yes.** Explain the next step in plain language and name `spec draft` once. If the user authorized continuing past intent (up front, at any earlier turn, or in the approving reply), write the guarded `approve intent.md ok` row with the retained `<work-folder>` path and **begin `spec draft` in this same turn**: read [spec](../spec/SKILL.md) and work from the intent text you wrote or the conversation. Thin or unseen context still yields a full `spec.md`, its unsourced parts marked `assumed, pending author confirmation`. Otherwise save and report the route without starting `spec draft`. No hand-off authorizes implementation, publication, or scope expansion.

## References

- [capture-procedures.md](references/capture-procedures.md): arrival matrix, ended rounds, Step 3 content rules, Step 4 tables, example.
- [brief.md](references/brief.md) and [brief-reviewer-charter.md](references/brief-reviewer-charter.md): the middle path.
- [chain-artifacts.md](../decompose/references/chain-artifacts.md), [skim-rules.md](../decompose/references/skim-rules.md): storage, sections, challenge record, card.
- [flow-state.md](../execute/references/flow-state.md), [fix-entry.md](../execute/references/fix-entry.md): `agx flow`, approval guard, user's change.
- [chain-phases.md](../routing/references/chain-phases.md), [forwarding.md](../routing/references/forwarding.md): continuation check, classification, route-away.
- Contracts: [approval.md](../routing/references/contracts/approval.md), [gates.md](../routing/references/contracts/gates.md), [unattended.md](../routing/references/contracts/unattended.md), [question-format.md](../routing/references/contracts/question-format.md).
- [challenge](../challenge/SKILL.md): scoped questioning and recommendations.
