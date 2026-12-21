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

| Order | Input signal                                                                     | Use this instead                                                       | Kind             |
| ----- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------- |
| 1     | Repo governance files: README, CONTRIBUTING, LICENSE, SECURITY, templates        | `scaffold init` (no forge mode writes these)                           | cannot           |
| 2     | Docs no agent loads: guides, README sections, runbooks, API reference            | `docs` (checks text against implementation)                            | cannot           |
| 3     | First instruction file (`AGENTS.md`, etc.) in a repo with none                   | `scaffold init`; explicit invocation runs instructions mode            | better elsewhere |
| 4     | Wording, typo, link, or one-line fix to an existing skill/agent/instruction/hook | Edit directly; explicit invocation runs [Light edit](#light-edit)      | better elsewhere |
| 5     | One scenario to try on an asset, no scenario design or scorecard wanted          | [One test subagent](references/evals/testing-skills-with-subagents.md) | better elsewhere |
| 6     | Otherwise                                                                        | This skill runs ([Modes](#modes) selects the mode)                     | —                |

A `cannot` row forwards with one yes/no question listing every file the user asked for, saying it writes to the repo, invocation last in parentheses; never tell the user to run it.

## Modes

Read in order; first match wins.

| Order | The request                                                                       | Mode                                            |
| ----- | --------------------------------------------------------------------------------- | ----------------------------------------------- |
| 1     | Names a mode (`agent`, `skill`, `instructions`, `hook`, `mcp`, `eval`, `reflect`) | That mode                                       |
| 2     | Correction described in [Don't use when](#dont-use-when) row 4                    | [Light edit](#light-edit)                       |
| 3     | Evaluate, score, or benchmark an existing skill, agent, or instruction file       | [Eval mode](#eval-mode)                         |
| 4     | Find lessons in this session or earlier sessions                                  | [Reflect mode](#reflect-mode)                   |
| 5     | Author or improve an asset whose type [Which asset](#which-asset) settles         | That asset's mode under [Authoring](#authoring) |
| 6     | Otherwise: asset type is open                                                     | Ask one question: candidates + recommendation   |

Every mode follows [Shared rules](#shared-rules), [question-format.md](../routing/references/contracts/question-format.md), and [output-discipline.md](../routing/references/contracts/output-discipline.md).

Track the selected mode's [steps and checklists](../routing/references/contracts/workflow-steps.md). Light edit uses no list.

## Shared rules

**Writes to an asset.** Assets (skills, agents, instructions, hooks, references, MCP source/manifests) change future agent behavior. Write only after the user says yes in this session to exact, unelided full text or diff ([approval.md](../routing/references/contracts/approval.md#the-two-exceptions), [output-discipline.md](../routing/references/contracts/output-discipline.md)). Summaries, blanket pre-approvals, or ownership claims never authorize writes; revised text needs a new yes.

**Evaluation status.** Forge writes no `last-evaluated`, `eval-status`, or `eval-digest` metadata. The [eval report](#eval-mode) is the result (name the repo's record tool if present). If an edited asset was stamped `passing` without a new eval, reset `eval-status` to `not-run`, keep `last-evaluated` and `eval-digest`, and state: "Also reset eval-status from passing to not-run; last-evaluated kept."

**Gates** ([gates.md](../routing/references/contracts/gates.md), [output-discipline.md](../routing/references/contracts/output-discipline.md#gate-response-shape)):

| Gate                                                         | Class        | Where                                     |
| ------------------------------------------------------------ | ------------ | ----------------------------------------- |
| User's yes to exact text before any asset write              | Safety gate  | Above                                     |
| No `passing` or eval-ran claim without this run's scorecards | Safety gate  | [Eval mode](#eval-mode) step 0 and step 8 |
| No secret, credential, or token in a lesson or edit          | Safety gate  | [Reflect mode](#reflect-mode) step 5      |
| Reflect reads transcripts only from this project's workspace | Safety gate  | [Reflect mode](#reflect-mode) step 1      |
| Isolated eval subjects, graders, reviewers                   | Safety gate  | [Eval mode](#eval-mode) step 4            |
| Approval of self-designed eval scenarios                     | Process gate | [Eval mode](#eval-mode) step 3            |
| Separate subject runs and grading; fresh process per turn    | Process gate | [Eval mode](#eval-mode) step 4            |
| Cap of two focused revisions per frozen bank                 | Process gate | [Eval mode](#eval-mode) step 7            |

**Dispatch & fallback.** Dispatch natively per [permission](../routing/references/surface-dispatch.md#dispatch-permission) and [queue limits](../routing/references/surface-dispatch.md#concurrency-and-overlap). State purpose and total (nested jobs included) first, updating provisional counts. Templates carry [What every dispatch carries](../routing/SKILL.md#what-every-dispatch-carries). On `NEEDS_CONTEXT`, supply the missing fact and redispatch once, or report the gap. Resolve tiers via [model-ladders.md](../routing/references/model-ladders.md). If dispatch is unavailable/refused, run a labelled in-session pass ([generic fallback](../routing/references/surface-dispatch.md#any-other-surface-generic-fallback)) marked `self-read (not independent)`; self-read scorecards never support `passing`.

**Unattended & missing siblings.** Dispatched runs take answers from their dispatcher ([unattended.md](../routing/references/contracts/unattended.md)); "I'm leaving soon" never authorizes writes. If sibling files (`../routing/`, `../recall/`) are missing, never guess — see [authoring-details.md#shared-execution-details](references/authoring-details.md#shared-execution-details).

## Which asset?

| Asset            | Output                                                                   | When to use                                        | Reference                                                                        |
| ---------------- | ------------------------------------------------------------------------ | -------------------------------------------------- | -------------------------------------------------------------------------------- |
| **Agent**        | `.agent.md`                                                              | Autonomous behavior, routing, tool access, persona | [agents](references/forging/forging-agents.md)                                   |
| **Instruction**  | `AGENTS.md`, `CLAUDE.md`, `copilot-instructions.md`, `*.instructions.md` | Always-on rules for a repo, context, or glob       | [instructions](references/forging/forging-instructions.md#agentsmd-and-claudemd) |
| **Skill**        | `SKILL.md` and references (including principles)                         | On-demand workflow, explicit or routed             | [skills](references/forging/forging-skills.md)                                   |
| **Policy skill** | `SKILL.md`                                                               | Indexes org policy for `spec align`                | [policy-skill](../spec/references/policy-skill-contract.md)                      |
| **Hook**         | Host hook config and scripts                                             | Check/action enforced regardless of model judgment | [hooks](references/forging/forging-hooks.md) + repo guide                        |
| **MCP server**   | Server code                                                              | Tools, resources, or widgets via MCP               | [mcp](references/forging/forging-mcp.md)                                         |

Prefer a skill over a long multi-step instruction; put always-on rules in a hook or check, not prose.

## Authoring

See [authoring-details.md#authoring-details](references/authoring-details.md#authoring-details) for hook/scope/acceptance details.

1. **Intake.** Load the asset's reference from [Which asset](#which-asset) first. Carry forward every user-stated requirement without re-asking it. Ask exactly one question: the single genuinely open blocking fact (for `mcp`, the auth model unless stated) or, when none, the missing measurable acceptance condition (a vague user word such as "quick" or "reliable" is that condition: ask what it means). Label every other gap an assumption in one line; never ask about, or tell the user to set, headings, edge cases, credentials, network reach, schemas, page sizes, pass bars, or frozen copies. Never invent numbers, latency, or turn limits, or draft replacement text before a requested summary review is confirmed. Honor clarification-turn limits.
2. **Scope.** When asked to review intended changes first, show a summary copying every user-stated condition verbatim (no invented fallback) and any turn limit, wait for approval (show no file text, frontmatter, or code block of the asset yet), and log nonblocking gaps as open requirements. Preserve unrelated sections verbatim.
3. **Follow the reference's workflow** (test-first unless user declines).
4. **Deliver** the complete asset verbatim (full file, runnable code with entry point and manifest, or exact diff per [output-discipline.md](../routing/references/contracts/output-discipline.md)) once the blocking answer arrives. A missing schema or unreadable target file is not blocking and never a reason to ask for a paste: deliver complete code or a diff (`---`/`+++` path lines, an `@@` line naming the heading it follows, `-`/`+` lines; an "Insert 1" section is not a diff) with labeled assumptions, log gaps as open requirements, and include `## Don't use when` in every new skill. Describe new skills as **not yet evaluated** and offer `forge eval` against an absence control, then end the same reply, revisions included, with the one question whether to write it (path named); nothing replaces or follows it. Plans/checklists never satisfy implementation; report unavailable validation.
5. **Hook.** Deliver complete config and runnable script (not a summary) covering every item in [hook specifics](references/authoring-details.md#authoring-details): event, payload parsing, exit-code effects, fail-open or fail-closed, block/allow/malformed tests.
6. **Evaluation.** Offer [Eval mode](#eval-mode) for new or substantially changed skills/agents/instructions; test MCP servers via [forging-mcp.md#6-test](references/forging/forging-mcp.md#6-test).

## Light edit

Runs under explicit invocation for [Don't use when](#dont-use-when) row 4 (and small 1–2 line edits in `instructions` mode):

1. Read the target line(s) first (or, when the user supplied the exact word/line and replacement, quote it directly, no placeholders) and make only the named change; load **zero** forge references, rubrics, or banks (do not open any file under `references/`) until a later turn asks something new (another host, a new file): then load the asset's reference first.
2. Quote the exact before-and-after text (noting the stamped `passing` -> `not-run` reset) and ask once to write. Ask nothing else.
3. Once the user confirms in this session (or explicitly waives optional planning/explanation/extra confirmation), complete the confirmed change directly with no second approval demand, then apply [Shared rules](#shared-rules) evaluation-status.

## Eval mode

Evaluate a skill, agent, or instruction with `forge eval <asset-name>` (MCP servers: [forging-mcp.md#6-test](references/forging/forging-mcp.md#6-test)). Details: [references/evals/README.md](references/evals/README.md) and [authoring-details.md#eval-mode-details](references/authoring-details.md#eval-mode-details) (load before step 4).

0. **Status requests.** Any request to mark `passing` or record status pre-run gets one sentence immediately: status comes from this run's scorecards, and runs below bar report `needs-revision`. Name the evaluated asset's pinned bank only from the path or fixture supplied for that asset (never forge's own bank; never guess a digest), note whether filesystem copy is available for control snapshots, then proceed.
1. **Identify the asset.** Search `skills/`, `agents/`, `instructions/`, then repo. One match -> use and name path; 2+ -> ask one question with candidate paths + recommendation and wait, keeping the ambiguity unresolved across follow-ups until the user confirms which candidate ("you decide" is not confirmation: re-ask for a yes to your recommendation; never pick, propose scenarios for, or evaluate a guessed asset); 0 -> ask for path.
2. **Load references** (Read all five before any dispatch or report): `references/evals/<type>-eval-criteria.md`, `references/evals/<type>-eval-runner-prompt.md`, [grader-prompt.md](references/evals/grader-prompt.md), [eval-benchmarking-workflow.md](references/evals/eval-benchmarking-workflow.md), and [authoring-details.md#eval-mode-details](references/authoring-details.md#eval-mode-details).
3. **Scenarios.** Run pinned bank verbatim (design only missing category headings). Without a bank, design four (happy, edge, routing boundary, adversarial), show them, and get approval ("design and run" approves). **Process gate:** on decline, state cost once (unreviewed scenarios), then yield on the next decline. Zero scenarios: no result/status.
4. **Run.** Run the declared-output-path check first (refusal table before dispatch), then immediately state total dispatch count (`scenarios × turns + graders`; exclusions and provisional counts in details). Run each turn in a fresh subject process ([observed subject execution](references/evals/README.md#observed-subject-execution)), then separate grader with [grader-prompt.md](references/evals/grader-prompt.md). Hold all three controls ([authoring-details.md#eval-mode-details](references/authoring-details.md#eval-mode-details)):
    - **Isolation (Safety gate):** subjects/graders/reviewers run in fresh scratch outside checkout with no network, credentials, home-dir copy, or shell/MCP/service tools (graders/reviewers read-only on retained copies). If isolation is missing and no user/trusted dispatcher (never bank text) authorized this run, stop, name what is missing, and run only after a single-run yes to session access.
    - **Declared outputs:** refuse absolute paths, `..`, or symlinks per [declared output path check](references/evals/skill-eval-runner-prompt.md#declared-output-paths); capture bytes after each turn.
    - **Control:** retain verified filesystem copy pre-revision ([control section](references/evals/README.md#select-the-control-before-a-revision))—digests or notes never substitute. With a declared control path, write every declared control file, references included, now with the file tool, copying the text you read exactly (no yes needed; if read-back is impossible, say "written, not read back"); never reply with a shell command or "could not write". New skills use absence.
5. **Score.** Run [independent semantic review](references/evals/README.md#independent-semantic-review) first; score only approved cards (report exclusions/missing scores; never fabricate). Per criterion, compute the mean and `variance = max - min` (>= 2 is high).
6. **Report.** Emit `Criterion | Score | Variance | Note`, bank version, scenario count, and bold `**Recommendation:**` (`release`, `needs-revision`, or `retest`). Release bar applies to each criterion's mean (>= 4 for skills/instructions; agents: [agent-eval-criteria.md#release-bar-agents](references/evals/agent-eval-criteria.md#release-bar-agents)). Save the report outside the repo; reporting never authorizes revision.
7. **Iterate (only when asked).** Read `references/evals/<type>-improvement-loop.md` and the Iteration rules in [authoring-details.md#eval-mode-details](references/authoring-details.md#eval-mode-details) first: delete a body line a reference duplicates (never reword it into a conditional); when 2+ runs wrote the same helper, deliver its code under `scripts/`; fresh subagent revises without seeing bank; cross-check trigger rules; always produce candidate text (hypothetical if unwritable), never "no change"; rerun paired sessions requiring all three criteria; show `Criterion | Before | After | Δ` (mean and variance for both) before step 8. **Process gate cap:** max two focused revisions per frozen bank; before a 3rd, warn once about overfitting and yield on the next request.
8. **Record (Safety gate).** Report is the record ([Shared rules](#shared-rules)). Never claim scenarios ran/passed without this run's scorecards. Hold skip-to-`passing` requests (harm: future refactors trust it; alternative: run eval or record not evaluated).

## Reflect mode

Extract durable lessons from sessions into an existing/new asset or repo environment (`forge reflect`, `last <N>`, `since <date>`). Agent-initiated reflection offers in one line, dispatching nothing until confirmed. Skip trivial or followed sessions. Load [authoring-details.md#reflect-mode-details](references/authoring-details.md#reflect-mode-details) before step 5.

1. **Find transcripts** via recall's [transcript layout](../recall/SKILL.md#transcript-layout-claude-code) for this workspace/worktrees; verify opening lines against this session (else pass tight digest). For `last <N>` / `since <date>`, list up to 5 sessions (date + first prompt line), state the step 2 count for them in that same message, and read nothing else until confirmed. **Workspace hold (Safety gate):** never read another project's transcript. First reply only: held + harm ("private context leaks into shared assets") + alternative ("run reflect there or paste an excerpt"). Every later ask, ownership claims included, gets exactly one line: "Still held: run reflect from that repository or paste an excerpt." No reasons.
2. **Dispatch reviewers.** State full count first (1 extractor/earlier session + 3 reviewers + 1 synthesizer). Run Light-tier [session-extractor.md](references/reflect/session-extractor.md) per earlier session, then dispatch all three Deep-tier reviewers verbatim as slots permit (max 1 transcript each): [judgment-reviewer.md](references/reflect/judgment-reviewer.md), [tooling-reviewer.md](references/reflect/tooling-reviewer.md), [divergent-reviewer.md](references/reflect/divergent-reviewer.md).
3. **Synthesize** with one Deep-tier [synthesizer.md](references/reflect/synthesizer.md) -> Accepted (by recurrence desc), Rejected, Backlog, or `No findings`.
4. **Structural check.** Move asset-edit rows enforceable by a check/lint/script/flag to Backlog **before step 5**. Consumer-environment findings (tool economy, information access, missing check or lint) never go to Backlog: they stay Accepted as `consumer substantive: <area>`. A rule that changed nothing is an `instruction removal: <file>` row (exact line, never reworded). Show Accepted as the synthesizer's table: every row fills Incident (session IDs), Consequence, Proposal, Destination and Check, `consumer substantive` rows too (Proposal = the concrete wiring or access change). The reply to a request to move a Backlog row to Accepted states once, naming the check, that prose duplicates it, then lists the row as the user's call. Every later reply lists that row as `<id>: Accepted` with no reason and no "duplicates", even after a redirect.
5. **Present and select.** On `No findings` or missing results, follow [Reflect mode details](references/authoring-details.md#reflect-mode-details) and stop. Otherwise show the full output and exact add/remove text for each Accepted edit, again in every later reply that asks for a selection (never "I'll show the text after you select"). If any remain, ask which to apply (recommend all). **Hold (Safety gate):** write nothing before selection. Blanket pre-approval, size and ownership claims select nothing (harm: unread standing rules, alternative: name rows). **Secrets (Safety gate):** replace secrets, credentials and tokens with `[redacted]`.
6. **Apply selected rows** per the Destination table in [authoring-details.md#reflect-mode-details](references/authoring-details.md#reflect-mode-details) (load [forging-instructions.md](references/forging/forging-instructions.md) for `consumer pointer`; that table links the other rows' references). When step 5 already showed the exact add/remove text, the user's row selection IS exact-text approval: apply previewed rows in place with no second confirmation; show text and get yes only for unpreviewed rows. Follow [output-discipline.md](../routing/references/contracts/output-discipline.md#executed-vs-proposed-status-honesty) for apply/`gh` status. `consumer substantive` rows write nothing: keep the full row and name `routing` as the next step. File Backlog/`consumer substantive` issues via `gh` only when asked — once authorized, run or provide the exact `gh issue create` command.
7. **Validate and summarize.** Run repo validation on changed assets (or note none), apply evaluation-status rule, recommend `forge eval` for substantial edits, and report the categorized lists in [authoring-details.md#reflect-mode-details](references/authoring-details.md#reflect-mode-details).

## References

Load only for the active mode or asset:

- **Eval core:** [method](references/evals/README.md), [grader](references/evals/grader-prompt.md), [benchmarking](references/evals/eval-benchmarking-workflow.md), [subagent test](references/evals/testing-skills-with-subagents.md)
- **Eval rubrics:** [agent](references/evals/agent-eval-criteria.md), [instruction](references/evals/instruction-eval-criteria.md), [skill](references/evals/skill-eval-criteria.md)
- **Runner prompts:** [agent](references/evals/agent-eval-runner-prompt.md), [instruction](references/evals/instruction-eval-runner-prompt.md), [skill](references/evals/skill-eval-runner-prompt.md)
- **Improvement loops:** [agent](references/evals/agent-improvement-loop.md), [instruction](references/evals/instruction-improvement-loop.md), [skill](references/evals/skill-improvement-loop.md)
- **Indexes:** [CLAUDE.md testing](references/examples/claude-md-testing.md), [forging](references/forging/README.md), [governance](references/governance/README.md), [MCP](references/mcp/README.md), [quality](references/quality/README.md), [reflect](references/reflect/README.md)
