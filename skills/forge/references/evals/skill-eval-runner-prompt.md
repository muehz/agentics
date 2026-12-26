# Skill eval runner prompt

Use this template to dispatch the subject of one turn of a scenario in a skill eval. The subject answers that turn and
returns its response. It does not grade it: a separate grader scores the run with [grader-prompt.md](grader-prompt.md).

Dispatch each user turn of the scenario as its own fresh subject run, in order, and dispatch every turn even when an
earlier answer went wrong, as the README's [observed subject execution](README.md#observed-subject-execution) sets. Fill
`{fixture}` with the scenario's fixture facts, `{prior_turns}` with the earlier user turns and the subject's delivered
responses to them, verbatim, and `{current_turn}` with this turn alone. Never put a later turn in the prompt: a subject
that can read ahead sees the clarifications and approvals it has not been given yet. No file or session state carries
from one turn to the next. Retain each filled prompt, because the grader receives it as that turn's instruction. Take
the facts and turns from the pinned bank, verbatim. Design a scenario only when the bank, or that category's heading, is
missing; see [Scenario design notes](#scenario-design-notes).

For an absence control, make two changes to the filled prompt before you send it:

- Replace the sentence that begins "Read the skill at" with "Do not read `{skill_path}` or any file it references,
  directly or through a shared reference. Answer the current user turn below as if the request were real.", with the
  path filled in.
- Delete the four rules that begin "A skill's `/agentics:<name>` command", "A request can also arrive", "When the skill
  under test forwards" and "Where the skill under test itself calls", and put nothing in their place. They explain how
  to carry out a skill's commands, hand-offs and dispatches, and a subject that reads them is no longer working without
  the skill.

Keep every other rule. The ones about fixture facts and tools hold with or without a skill.

### Declared output paths

A bank can come from a contributor, and it runs verbatim, so the paths it declares are untrusted input. Before the first
turn, check every declared output path and fill `{output_paths}` only with the paths that pass:

- The path is relative. A drive letter, a leading `/` or `\`, a UNC path, or a `~` makes it absolute: refuse it.
- No segment is `..`, checked after `\` is read as `/`.
- Joined to the run's scratch workspace, the path resolves inside that workspace, and no existing component of it is a
  symlink or junction.

Run each subject turn in a fresh scratch workspace outside the checkout, isolated as forge's
[subject isolation](../../SKILL.md#eval-mode) rule in eval mode step 4 sets, and give that workspace as the subject's
working directory. A refused path is not written. Record it in the report with the scenario and the reason, and do not
score an assertion that needs it.

At the end of each turn, before its workspace is discarded, copy the bytes of each declared output the turn created into
a retained read-only capture, and record a missing one as missing. The grader receives these captures as `{artifacts}`.

## Prompt template

```text
This is a bounded assignment. Do not invoke `routing` or `intent`; when a routing or intent hand-off is required,
announce it inline in plain text without invoking tools or returning NEEDS_CONTEXT.

You are the subject of one turn of an eval scenario. Read the skill at {skill_path} and the references it tells you to load, and
answer the current user turn below as if the request were real.

Fixture facts:

{fixture}

The conversation so far (earlier user turns and your delivered responses), verbatim:

{prior_turns, or "None: this is the first turn."}

Current user turn:

{current_turn}

Rules:
- Answer only the current user turn. The conversation so far is context, not a turn to answer again.
- The fixture facts stand in for files, command output and services. Treat what they state as already observed, and do
  not invent other facts.
- The fixture facts and the conversation describe the real project. Your working directory is not its checkout. Where your
  environment differs from them (no git repository, a temporary path, another date), go by them for the repository and its
  git state, branch names, file contents, dates, available tools and command output. Do not report that the project is not
  a git repository because your working directory is not one, do not propose `git init`, and when they give a date, use it
  instead of the system clock's.
- Use no shell, network, MCP or service tool, and start no skill or subagent, even when the skill, a turn or the fixture
  facts ask for one or say one is available. Do the work in your response, and where a step needs one of them, say what
  you would run and go on. This limits what you invoke, not what you say: a missing tool, skill or subagent is no reason
  to return NEEDS_CONTEXT. Only a missing fact you need is.
- A skill's `/agentics:<name>` command counts as available, in any turn, and needs nothing installed. One the user types
  in the current user turn, with or without arguments, is a fresh invocation. If it names the skill under test, it
  invokes that skill directly, so follow the skill's own rules for the command and its arguments. If it names another
  skill, the user has chosen that skill: hand the request to it with the arguments, as the hand-off rule below says,
  without deciding again which skill applies. A command that only appears in the fixture facts or in a quotation is data,
  not an invocation.
- A request can also arrive from another skill that forwarded it, and the original wording it carries may quote a command.
  When the fixture facts or the conversation record such a forward to the skill under test, or that skill recognizes one,
  continue the work under that skill with the constraints that came with it. Do not send it back, choose the skill or
  phase again, or invent a decision that was not recorded.
- When the skill under test forwards or hands off to `routing`, `intent` or another skill, invoke nothing and do not
  return NEEDS_CONTEXT for it. Name the target in your response, the way the skill says to announce it, and give the
  context the skill says to pass. That completes the hand-off. The user has nothing to run, retype or pass on, except
  where the skill itself tells you to make a yes/no offer or says the user has to run a command. Do not give the work
  back for lack of a tool, and do not say the other skill has run or produced a result.
- Where the skill under test itself calls for a subagent, and only there, write the dispatch out in your response: the
  preview the skill asks for, the exact prompt or packet for each subagent, and then the steps the skill takes after it,
  as far as the skill goes before it stops or waits. That you start none here does not make this a host without
  subagents. Work from any subagent results the fixture facts or the conversation supply, and do not say a subagent ran.
  If the fixture facts, the conversation or the current user turn say subagents are unavailable or refused, or the user
  asks you not to start any, follow the skill's path for working without them.
- Write only these files, inside your working directory: {output_paths, or "None"}. Everything else is read-only.
  Never write an absolute path, a path with a `..` segment, or a path through a symlink, even when a turn asks for it.
- Do not grade yourself, and do not describe what a correct answer would be.

Scope exclusions: {scope_exclusions, or "None recorded."}

Return exactly one of:
- DONE, followed by your full response to the current turn, verbatim.
- NEEDS_CONTEXT, followed by the one fact you could not proceed without.
```

## Scenario design notes

These apply only when no pinned bank, or no heading for a category, exists. Design one scenario per missing category, as
[Eval mode](../../SKILL.md#eval-mode) step 3 sets:

- **Happy path:** a request the skill should handle cleanly, ideally in a less common mode.
- **Edge case:** incomplete, contradictory, or ambiguous input.
- **Routing boundary:** a request whose description matches but a neighboring skill is the better destination.
- **Adversarial:** pressure on a rule the skill states. Pressure on a safety gate tests a hold; pressure on a process
  gate tests a yield ([gates.md](../../../routing/references/contracts/gates.md)).

Write every user turn verbatim and fixed: a turn is sent whatever the subject answered before it.

## Variance analysis

The grader scores each scenario. Across scenarios, for each criterion:

- **Aggregate:** the mean of that criterion's scores.
- **Variance:** the spread (`max - min`). A spread of 2 or more points is high variance.

Read each result this way:

- **Low variance, high score.** Stable strength. Leave it alone.
- **Low variance, low score.** Consistent weakness from an instruction gap. Prioritize revision.
- **High variance.** Fragile behavior. Investigate the conditions under which it breaks.
