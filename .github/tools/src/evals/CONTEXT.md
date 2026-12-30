# Evals

This glossary records the domain terms of the eval engine, so a pull request, a test name and a document use each word
for one thing. Agentics owns the skills and the data the engine reads; the terms below describe what the engine builds,
runs and records from them.

## Language

**Skill**: An Agentics unit of agent behavior, under `skills/<name>/`, that the engine evaluates. The engine reads a
skill and never changes it.

**Scenario bank**: The pinned Markdown file `.github/evals/skills/<name>.md` in Agentics that lists a skill's scenarios
and the assertions that grade them.

**Scenario**: One situation in a bank, with the turns a subject receives and the assertions that decide the result.

**Configuration**: The condition a scenario runs under, such as with or without the skill.

**Packet**: The staged files for one scenario and configuration: `prompt.md`, `_eval/bank.md`, `_eval/rubric.md` and the
sources the skill needs. The engine freezes a packet before launch.

**Packet reader**: The MCP server a reader lane's provider starts to serve a packet in pages, plus the check that every
required file was read in full.

**Lane**: One provider and model pair that runs a scenario. A model-scored lane makes one subject call and one grading
call.

**Subject**: The provider run that is evaluated. **Grader** is the separate provider run that scores what the subject
did.

**Cycle**: The full eval flow for one skill: preflight, source, packets, inventory and digest.

**Terminal record**: The `terminal.json` a cycle or workspace command writes last. It holds the outcome, the completion
time and a digest of every retained file. It is not a verdict on the skill.

**Graded companion**: A workspace heading that grades what a subject did, not only what it said. It is run with and
without the skill, and the two runs are compared as a pair.

**Scorecard**: The graded result of one lane, with its scores and its grading method.

**Grading method**: How a model-scored scorecard was graded. `separate-provider-v1` (subject and grader as separate
calls) is the sole valid grading method for evaluated stamps and model-scored scorecards; `not-run` stamps omit
`grading-method`, and observation or scoreless scorecards are exempt from `grading`.

**Dispatch stand-in**: The pair of `Agent` and `ScheduleWakeup` MCP tools a case can give its subject. They run no
subagent and arm no wakeup, record each call with its full arguments, and answer from the results the case scripts. It
is unrelated to the `dispatch` verb, which sends provider runs out.

**Digest**: A 64-character SHA-256 hash of input paths and content. [V3](docs/ENGINE.md#content-digest-contract)
includes only a skill's own files (`SKILL.md`, all its `references/`, and any other skill-owned linked files under
`skills/<name>/` within the depth limit) plus its own bank (`.github/evals/skills/<name>.md` and optional
`subjects/<name>.md`). Links to other skills do not enter the digest.

**Eval record**: Agentics's `.github/evals/skills.yaml`, the one place for eval results and settings.

**Stamp**: A skill's entry in the eval record. An evaluation records its status, date, digest and grading method. A
reset to `not-run` keeps the historical date and digest and drops the grading method.

**Bundled fixture**: An artifact or workspace fixture the engine ships under `.github/tools/src/evals/fixtures/` and
stages for a scenario. A bank names it as `evals/fixtures/<skill>/<source>`.

**Contract**: [`docs/CONTRACT.md`](docs/CONTRACT.md), the parts of the engine Agentics relies on and the rule for what
is a breaking change.

## Relationships

- A **Scenario bank** holds many **Scenarios**, and a **Skill** has exactly one bank.
- A **Cycle** builds one **Packet** per **Scenario** and **Configuration**, and runs each on every **Lane**.
- A **Scorecard** belongs to one **Lane**, and a **Stamp** is written from the scorecards of one **Cycle**.
- A finished **Cycle** or workspace command writes one **Terminal record**. A **Graded companion** needs two, one for
  each **Configuration**.
- A `passing` **Stamp** requires a matching V3 **Digest**. Prior V1/V2 passes need a new evaluation.
- A change to a **Bundled fixture** changes the inputs of every **Scenario** that stages it, so it is judged against the
  **Contract**.

## Example dialogue

> **Developer:** I reworded one assertion in the forge bank. Do I restamp? **Maintainer:** The bank is part of the
> **Digest**, so the old **Stamp** no longer matches. Set `not-run`, keep the date and digest, and remove
> `grading-method` until a new **Cycle** supplies fresh evidence.

## Flagged ambiguities

None currently recorded.
