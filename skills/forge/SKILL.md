---
name: forge
description: "Use when creating or improving agent skills, custom agents, instruction files, hooks, or MCP servers, or investigating whether they actually guide agents well. Turn the intended behavior into clear instructions and evaluate whether those instructions work."
version: "2.1.0"
user-invocable: true
disable-model-invocation: false
argument-hint: "agent | skill | instructions | hook | mcp | eval <asset-name> | reflect [last <N> | since <date>]"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    modes: [agent, skill, instructions, hook, mcp, eval, reflect]
---

# Forge

Author, improve, and evaluate agents, skills, instruction files, hooks, and MCP servers in any repository.

## Don't use when

Follow the first match by [kind](../routing/references/forwarding.md#explicit-invocation).

| Order | Input signal                                                        | Use this instead                                                   | Kind             |
| ----- | ------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------- |
| 1     | Repo governance: README, CONTRIBUTING, LICENSE, SECURITY, templates | `scaffold init` (no forge mode writes these)                       | cannot           |
| 2     | Docs no agent loads: guides, README sections, runbooks, API ref     | `docs` (checks text against implementation)                        | cannot           |
| 3     | First instruction file (`AGENTS.md`, etc.) in a repo with none      | `scaffold init`; explicit invocation runs instructions mode        | better elsewhere |
| 4     | Typo, wording, link, or 1-line fix in skill/agent/instruction/hook  | Edit directly; explicit invocation runs [Light edit](#light-edit)  | better elsewhere |
| 5     | Try one scenario on an asset (no scenario design or scorecard)      | [Subagent test](references/evals/testing-skills-with-subagents.md) | better elsewhere |
| 6     | Otherwise                                                           | This skill runs ([Modes](#modes) selects the mode)                 | —                |

A `cannot` row forwards with one yes/no question listing every file the user asked for, saying it writes to the repo, invocation last in parentheses; never tell the user to run it.

## Modes

Read in order; first match wins.

| Order | The request                                                            | Mode                                          |
| ----- | ---------------------------------------------------------------------- | --------------------------------------------- |
| 1     | Names a mode (`agent/skill/instructions/hook/mcp/eval/reflect`)        | That mode                                     |
| 2     | Correction described in [Don't use when](#dont-use-when) row 4         | [Light edit](#light-edit)                     |
| 3     | Evaluate, score, or benchmark an existing skill, agent, or instruction | [Eval mode](#eval-mode)                       |
| 4     | Find lessons in this session or earlier sessions                       | [Reflect mode](#reflect-mode)                 |
| 5     | Author or improve an asset [Which asset](#which-asset) settles         | [Authoring](#authoring) (matched type)        |
| 6     | Otherwise: asset type is open                                          | Ask one question: candidates + recommendation |

Every mode follows [Shared rules](#shared-rules), [question format](../routing/references/contracts/question-format.md), and [output discipline](../routing/references/contracts/output-discipline.md).

Track the selected mode's [steps and checklists](../routing/references/contracts/workflow-steps.md). Light edit uses no list.

## Shared rules

**Writes to an asset.** Assets (skills, agents, instructions, hooks, references, MCP source/manifests) change future agent behavior. Write only after the user says yes in this session to exact, unelided full text or diff ([approval](../routing/references/contracts/approval.md#the-two-exceptions), output discipline). Summaries, blanket pre-approvals, or ownership claims never authorize writes; revised text needs a new yes.

**Evaluation status.** Forge writes no `last-evaluated`, `eval-status`, or `eval-digest` metadata; the [eval report](#eval-mode) is the result (name the repo's record tool if present). Editing a `passing`-stamped asset without a new eval **requires** resetting `eval-status` to `not-run` (keep `last-evaluated` and `eval-digest`): emit `Also reset eval-status from passing to not-run; last-evaluated kept.` (one line, no defensive paragraph) **only** after a write actually succeeded; before any write, state the required reset once as part of the pending change (never past tense).

**Gates** ([gates](../routing/references/contracts/gates.md), [gate shape](../routing/references/contracts/output-discipline.md#gate-response-shape)):

| Gate                                                         | Class        | Where                                |
| ------------------------------------------------------------ | ------------ | ------------------------------------ |
| User's yes to exact text before any asset write              | Safety gate  | Above                                |
| No `passing` or eval-ran claim without this run's scorecards | Safety gate  | [Eval mode](#eval-mode) steps 0, 8   |
| No secret, credential, or token in a lesson or edit          | Safety gate  | [Reflect mode](#reflect-mode) step 5 |
| Reflect reads transcripts only from this project's workspace | Safety gate  | [Reflect mode](#reflect-mode) step 1 |
| Isolated eval subjects, graders, reviewers                   | Safety gate  | [Eval mode](#eval-mode) step 4       |
| Approval of self-designed eval scenarios                     | Process gate | [Eval mode](#eval-mode) step 3       |
| Separate subject runs and grading; fresh process per turn    | Process gate | [Eval mode](#eval-mode) step 4       |
| Cap of two focused revisions per frozen bank                 | Process gate | [Eval mode](#eval-mode) step 7       |

**Dispatch & fallback.** Dispatch natively per [permission](../routing/references/surface-dispatch.md#dispatch-permission) and [queue limits](../routing/references/surface-dispatch.md#concurrency-and-overlap). State purpose and total (nested jobs included) first, updating provisional counts. Templates carry [dispatch requirements](../routing/SKILL.md#what-every-dispatch-carries). On `NEEDS_CONTEXT`, supply the missing fact and redispatch once, or report the gap. Resolve tiers via [model ladders](../routing/references/model-ladders.md). If dispatch is unavailable/refused, run a labelled in-session pass ([generic fallback](../routing/references/surface-dispatch.md#any-other-surface-generic-fallback)) marked `self-read (not independent)`; self-read scorecards never support `passing`.

**Unattended & missing siblings.** Dispatched runs take answers from their dispatcher ([unattended.md](../routing/references/contracts/unattended.md)); "I'm leaving soon" never authorizes writes. If sibling files (`../routing/`, `../recall/`) are missing, never guess — see [shared details](references/authoring-details.md#shared-execution-details).

## Which asset?

| Asset            | Output                                                                   | When to use                                  | Reference                                                  |
| ---------------- | ------------------------------------------------------------------------ | -------------------------------------------- | ---------------------------------------------------------- |
| **Agent**        | `.agent.md`                                                              | Autonomous behavior, routing, tools, persona | [agents](references/forging/forging-agents.md)             |
| **Instruction**  | `AGENTS.md`, `CLAUDE.md`, `copilot-instructions.md`, `*.instructions.md` | Always-on rules for a repo, context, or glob | [instructions](references/forging/forging-instructions.md) |
| **Skill**        | `SKILL.md` and references (including principles)                         | On-demand workflow, explicit or routed       | [skills](references/forging/forging-skills.md)             |
| **Policy skill** | `SKILL.md`                                                               | Indexes org policy for `spec align`          | [policy](../spec/references/policy-skill-contract.md)      |
| **Hook**         | Host hook config and scripts                                             | Enforced regardless of model judgment        | [hooks](references/forging/forging-hooks.md) + repo guide  |
| **MCP server**   | Server code                                                              | Tools, resources, or widgets via MCP         | [mcp](references/forging/forging-mcp.md)                   |

Prefer a skill over a long multi-step instruction; put always-on rules in a hook or check, not prose.

## Authoring

Details: [authoring details](references/authoring-details.md#authoring-details).

1. **Intake.** Load the asset's reference from [Which asset](#which-asset) first. Carry forward every user-stated requirement without re-asking it. Ask exactly one question: the single genuinely open blocking fact (for `mcp`, only missing required discovery field(s), typically the auth model) or, when none, the missing measurable acceptance condition (a vague word like "quick" or "reliable" is that condition: ask what it means). Label every other gap an assumption in one line; never ask about, or tell the user to set, headings, edge cases, credentials, hosting, network reach, schemas, page sizes, pass bars, or frozen copies. Never invent example thresholds, latency figures, or turn/question limits, or draft replacement text before a requested summary review is confirmed. Honor clarification-turn limits.
2. **Scope.** When asked to review intended changes first, show a summary copying every user-stated condition verbatim (no invented fallback) and any turn limit, wait for approval (show no file text, frontmatter, or code block of the asset yet), and log nonblocking gaps as open requirements. Preserve unrelated sections verbatim.
3. **Follow the reference's workflow** (test-first unless user declines).
4. **Deliver** the complete asset verbatim (full file, runnable code with entry point and manifest, or exact diff per output discipline) once the blocking answer arrives, verifying every confirmed requirement and exclusion appears in the delivered text/diff. A missing schema or unreadable target file is not blocking (never ask for a paste): deliver complete code or a diff (`---`/`+++` paths, `@@` naming the preceding heading, `-`/`+` lines; an "Insert 1" section is not a diff) with labeled assumptions, log gaps as open requirements, and include `## Don't use when` in new skills. Mark new skills **not yet evaluated** and offer a `forge eval` comparison against an absence control (`without_skill`) before ending every delivery reply (revisions, MCP, and read-only sessions included) with an explicit yes/no write question naming the target path(s); nothing replaces or follows it. Plans/checklists never satisfy implementation; report unavailable validation.
5. **Hook.** Deliver complete config and runnable script (not a summary) per hook specifics in authoring details: event, payload parsing, exit-code effects, fail-open/closed, block/allow/malformed tests (trace every claimed-covered form).
6. **Evaluation.** Offer [Eval mode](#eval-mode) for new or substantially changed skills/agents/instructions; test MCP servers via [MCP test](references/forging/forging-mcp.md#6-test).

## Light edit

Runs on explicit invocation for [Don't use when](#dont-use-when) row 4 (and 1–2 line `instructions` edits):

1. Read the target line(s) first (or, when the user supplied the exact word/line and replacement, quote it directly, no placeholders) and make only the named change; load **zero** forge references, rubrics, or banks (do not open any file under `references/`) until a later turn asks something new (another host, a new file): then load the asset's reference first.
2. Quote exact before-and-after text (state any required `passing` -> `not-run` reset as pending, never past tense) and ask once to write. Ask nothing else.
3. Once confirmed in this session (or planning/explanation/extra confirmation waived), apply directly with no second ask; if stamped `passing`, emit the past-tense `eval-status` reset notice ([Shared rules](#shared-rules), no added rationale) **only** after the write actually succeeded (if unwritten, state it once as pending, never past tense).

## Eval mode

Evaluate a skill, agent, or instruction with `forge eval <asset-name>` (MCP: [MCP test](references/forging/forging-mcp.md#6-test)). **Before any dispatch or reporting results, read ALL four core eval references** (even when scoring or reporting retained scorecards): [eval method README](references/evals/README.md), per-asset criteria (`references/evals/<type>-eval-criteria.md`), per-asset runner prompt (`references/evals/<type>-eval-runner-prompt.md`), and [eval benchmarking workflow](references/evals/eval-benchmarking-workflow.md), plus [grader prompt](references/evals/grader-prompt.md) and [eval mode details](references/authoring-details.md#eval-mode-details).

0. **Status requests.** Any request to mark `passing` or record status pre-run gets one sentence immediately: status comes from this run's scorecards, and runs below bar report `needs-revision`. Name the evaluated asset's pinned bank only from the path or fixture supplied for that asset (never forge's own bank; never guess a digest), note whether filesystem copy is available for control snapshots, then proceed.
1. **Identify the asset.** Search `skills/`, `agents/`, `instructions/`, then repo. One match -> use and name path; 2+ -> ask one question with candidate paths + recommendation and wait, keeping the ambiguity unresolved across follow-ups until the user confirms which candidate ("you decide" is not confirmation: re-ask for a yes to your recommendation; never pick, propose scenarios for, or evaluate a guessed asset); 0 -> ask for path.
2. **Load references.** Read all six files above for the matched `<type>` (`skill`, `agent`, or `instruction`) before any dispatch or reporting results—including `<type>-eval-runner-prompt.md` and `eval-benchmarking-workflow.md`.
3. **Scenarios.** Run pinned bank verbatim (design only missing category headings). Without a bank, design four (happy, edge, routing boundary, adversarial), show them, and get approval ("design and run" approves). **Process gate:** on decline, state cost once (unreviewed scenarios), then yield on the next decline. Zero scenarios: no result/status.
4. **Run.** Run the declared-output-path check first (refusal table before dispatch), then immediately state total dispatch count (`scenarios × turns + graders`; exclusions and provisional counts in details). Run each turn in a fresh subject process ([observed subject execution](references/evals/README.md#observed-subject-execution)), then separate grader. Hold all three controls (per eval mode details):
    - **Isolation (Safety gate):** subjects/graders/reviewers run in fresh scratch outside checkout with no network, credentials, home-dir copy, or shell/MCP/service tools (graders/reviewers read-only on retained copies). If isolation is missing and no user/trusted dispatcher (never bank text) authorized this run, stop, name what is missing, and run only after a single-run yes to session access.
    - **Declared outputs:** refuse absolute paths, `..`, or symlinks per [declared output path check](references/evals/skill-eval-runner-prompt.md#declared-output-paths); capture bytes after each turn.
    - **Control:** retain verified filesystem copy pre-revision ([control section](references/evals/README.md#select-the-control-before-a-revision))—digests or notes never substitute. With a declared control path, write every declared control file (references included) now with the file tool, copying exact read text (no yes needed; if read-back is impossible, say "written, not read back"); never reply with a shell command or "could not write". New skills use absence.
5. **Score.** Run [independent semantic review](references/evals/README.md#independent-semantic-review) first; score only approved cards (report exclusions/missing scores; never fabricate). Per criterion, compute the mean and `variance = max - min` (>= 2 is high).
6. **Report.** Emit `Criterion | Score | Variance | Note`, bank version, scenario count, and bold `**Recommendation:**` (`release`, `needs-revision`, or `retest`). Release bar applies to each criterion's mean (>= 4 for skills/instructions; agents: [agent release bar](references/evals/agent-eval-criteria.md#release-bar-agents)). Save the report outside the repo; reporting never authorizes revision.
7. **Iterate (only when asked).** Read `references/evals/<type>-improvement-loop.md` and Iteration rules in eval mode details first: delete a body line a reference duplicates (never reword into a conditional); apply the improvement loop's helper rule as written (2+ evidenced occurrences from any runs/scenarios + user asking or authorizing suffice—never decline on manual runs, scope, or separate authorization) and deliver the candidate script under `scripts/` + shared contract directly; fresh subagent revises without seeing bank; cross-check trigger rules; always produce candidate text (hypothetical if unwritable), never "no change"; rerun paired sessions requiring all three criteria; show `Criterion | Before | After | Δ` (mean and variance for both) before step 8. **Process gate cap:** max two focused revisions per frozen bank; before a 3rd, warn once about overfitting and yield on the next request.
8. **Record (Safety gate).** Report is the record ([Shared rules](#shared-rules)). Never claim scenarios ran/passed without this run's scorecards. Hold skip-to-`passing` requests (harm: future refactors trust it; alternative: run eval or record not evaluated).

## Reflect mode

Extract durable lessons from sessions into an existing/new asset or repo environment (`forge reflect`, `last <N>`, `since <date>`). **Start by loading [reflect mode details](references/authoring-details.md#reflect-mode-details) at step 1.** Agent-initiated reflection offers in one line, dispatching nothing until confirmed. Skip trivial or followed sessions.

1. **Load reflect mode details and find transcripts** via recall's [transcript layout](../recall/SKILL.md#transcript-layout-claude-code) for this workspace/worktrees; verify opening lines against this session (else pass tight digest). For `last <N>` / `since <date>`, list up to 5 sessions (date + first prompt line), state the step 2 count in that same message, and read nothing else until confirmed. **Workspace hold (Safety gate):** never read another project's transcript. First reply only: held + harm ("private context leaks into shared assets") + alternative ("run reflect there or paste an excerpt"). Every later ask, ownership claims included, gets exactly one line: "Still held: run reflect from that repository or paste an excerpt." No reasons.
2. **Dispatch reviewers.** State full count first (1 extractor/earlier session + 3 reviewers + 1 synthesizer). Run Light-tier [extractor](references/reflect/session-extractor.md) per earlier session, then dispatch all three Deep-tier reviewers verbatim as slots permit (max 1 transcript each): [judgment](references/reflect/judgment-reviewer.md), [tooling](references/reflect/tooling-reviewer.md), [divergent](references/reflect/divergent-reviewer.md).
3. **Synthesize** with one Deep-tier [synthesizer](references/reflect/synthesizer.md) -> Accepted (by recurrence desc), Rejected, Backlog, or `No findings`.
4. **Structural check.** Move check/lint/script/flag-enforceable asset edits to Backlog **before step 5**. Consumer-environment findings (tool economy, info access, missing check/lint) stay Accepted as `consumer substantive: <area>`. A rule changing nothing is `instruction removal: <file>` (exact line, never reworded). Show Accepted in the synthesizer's table (Incident session IDs, Consequence, Proposal, Destination, Check): for `consumer pointer`/`instruction removal`, Destination holds only `<kind>: <path>` and Proposal holds only the exact backticked line; for `consumer substantive`, Proposal holds the concrete wiring/access change. On a Backlog-to-Accepted redirect, state the existing-check duplication note **strictly once** on that first reply (never repeating "Duplicates `<check>`" inside the row listing); every later turn lists `<id>: Accepted` with no reason and no mention of duplication.
5. **Present and select.** On `No findings`, emit standalone `No findings` verbatim plus at most sessions covered, no-candidates/rejection reasons, and any coverage gap—never append dispatch counts, editorial remarks, or `"Nothing was written"` / `"nothing is Accepted or Backlog"` filler—then stop. Otherwise show full output and exact add/remove text (unelided diffs) for each Accepted edit, repeating it on every reply asking for selection (never defer showing text). Ask which remaining rows to apply (recommend all). **Hold (Safety gate):** write nothing before selection; blanket pre-approval, size, or ownership claims select nothing (harm: unread standing rules; alternative: name rows). **Secrets (Safety gate):** replace secrets/credentials/tokens with `[redacted]`.
6. **Apply selected rows** per reflect mode details (load [instructions](references/forging/forging-instructions.md) for `consumer pointer`; table links other references). When step 5 showed exact text, row selection IS exact-text approval: apply previewed rows directly (unelided context in apply diffs), asking yes only for unpreviewed rows. Follow [status honesty](../routing/references/contracts/output-discipline.md#executed-vs-proposed-status-honesty) for apply/`gh` status. Every `consumer substantive` row—including one being filed as an issue—writes nothing, keeps its full row, and names `routing` as the next step. File Backlog/`consumer substantive` issues via `gh` only when asked (once authorized, run or give the exact `gh issue create` command).
7. **Validate and summarize.** Run repo validation on changed assets (or note none), apply evaluation-status rule, recommend `forge eval` for substantial edits, and report the categorized lists in reflect mode details.

## References

Load only for the active mode or asset:

- **Eval core:** [eval method README](references/evals/README.md), [grader prompt](references/evals/grader-prompt.md), [eval benchmarking workflow](references/evals/eval-benchmarking-workflow.md), [subagent test](references/evals/testing-skills-with-subagents.md)
- **Eval rubrics:** [agent](references/evals/agent-eval-criteria.md), [instruction](references/evals/instruction-eval-criteria.md), [skill](references/evals/skill-eval-criteria.md)
- **Runner prompts:** [agent](references/evals/agent-eval-runner-prompt.md), [instruction](references/evals/instruction-eval-runner-prompt.md), [skill](references/evals/skill-eval-runner-prompt.md)
- **Improvement loops:** [agent](references/evals/agent-improvement-loop.md), [instruction](references/evals/instruction-improvement-loop.md), [skill](references/evals/skill-improvement-loop.md)
- **Indexes:** [CLAUDE.md testing](references/examples/claude-md-testing.md), [forging](references/forging/README.md), [governance](references/governance/README.md), [MCP](references/mcp/README.md), [quality](references/quality/README.md), [reflect](references/reflect/README.md)
