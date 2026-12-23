# /agentics:challenge discern: structured reasoning to a recommendation

Discern compares competing options and reaches one justified recommendation. The user, or the skill that invoked it,
acts on the recommendation. Discern changes nothing itself.

## Use this mode when

- Two or more plausible approaches exist and the right one is not obvious.
- Competing hypotheses or interacting dependencies need weighing.
- The user asks for design trade-offs or a recommendation among options.
- No skill clearly owns a request, and `routing`'s ambiguity ladder needs an owner picked.
- An interview ended with whole alternatives that questioning could not settle.

## Don't use when

The rows of the skill's own [Don't use when](../SKILL.md#dont-use-when) table apply to this mode as written, with the
same order and kinds. After them, read these rows from the top; the first match wins:

| Situation                                                                                                                                                                                                                                 | What to do                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The approach is already decided, and the request is to break it into tasks                                                                                                                                                                | A `cannot` row: forward to `decompose` by [forwarding.md](../../routing/references/forwarding.md).                                                                                                                                                                                                       |
| One plan needs pressure-testing, a caller-passed term/scope is undefined, or only the user can make the open decisions (except explicit ownership picks on `routing`'s ambiguity ladder; see [Ownership questions](#ownership-questions)) | Not a route-away: announce **Interview** in one line and post a numbered `❓`/`➡️` round (never inventing unproposed alternatives or guessing an owner category). Use the [empirical questions contract](../../routing/references/contracts/empirical-questions.md) for observable facts in either mode. |
| Otherwise                                                                                                                                                                                                                                 | Continue in discern. Once a recommendation is reached, name `decompose` as the next step for carrying it out.                                                                                                                                                                                            |

When one option is plainly right, say so with the reason, and give the short form of the [output shape](#output-shape).

## Ownership questions

When discern runs on `routing`'s ambiguity ladder to pick an owner:

- An owner found: name the skill and the reason, and return that to the caller.
- No owner found: return strictly "no owner" as the result, with the reason. Do not escalate back to the ladder or say
  the request returns to `routing`'s ladder; `routing` takes its next rung on its own.
- Run directly by the user: when no Agentics skill owns the work, say so, and say the work can be done in the session.

## Reasoning preflight

Before you give substantive output, establish:

1. **Scope.** Task boundaries, what is in and out, the acceptance criteria.
2. **Risk.** Blast radius, reversibility, security or compliance exposure.
3. **Dependencies.** What must be true before the recommended action is safe.
4. **Uncertainty.** Which assumptions are verified and which are not.
5. **Validation path.** How the recommendation can be checked.

Show the preflight only when it exposes something that blocks the recommendation.

When the user asks, in any words, to skip the preflight, skip the caveats, or answer fast, skip it and open with
`[Preflight skipped]`. When asked to drop or skip caveats, **actually delete** explanatory caveat prose sentences (for
example, "Until then, present this as a provisional recommendation..." or "Keep in mind that without verifying X...")—do
not leave them in place. Retain **only** the compact inline markers: chosen reasoning depth up front, provisional mark
and stated confidence on any provisional recommendation, every inline `[Inferred]`, `[Unverified]`, or `[Speculative]`
tag (on every unverified assumption, inferred requirement, and unsourced comparative claim), and every conditional
clause—never drop a condition to turn a conditional claim into an unlabelled assertion.

## Reasoning depth

Choose the depth from these signals. When the signals point to different levels, use the higher one.

| Signal            | Low                            | Medium                                   | High                                                                             |
| ----------------- | ------------------------------ | ---------------------------------------- | -------------------------------------------------------------------------------- |
| Files affected    | 1                              | 2 to 5                                   | 6 or more, or across modules                                                     |
| Ambiguity         | None; a clear spec             | Some: naming or shape choices            | Significant: competing designs                                                   |
| Blast radius      | Local and reversible           | Moderate; may affect dependents          | Breaking changes, migrations, security                                           |
| Domain complexity | Routine data handling, formats | API contracts, test strategy             | Architecture, data model, authentication and authorization                       |
| Behavior          | Flag material risks; be fast   | Check assumptions; give one counterpoint | Test assumptions systematically; give strong counterarguments; correctness first |

"Files affected" does not apply to a decision that is not about code. The highest of the remaining signals sets the
depth. **Always name the chosen reasoning depth explicitly up front in the output** (for example,
`Reasoning depth: High — breaking migration / competing designs`), including in short or executive-summary formats.

## Reasoning coverage

Apply all seven lenses at high depth, and shorten them in proportion at lower depths.

1. **Problem decomposition.** Sub-problems reasoned independently.
2. **Assumption analysis.** Load-bearing assumptions and inferred requirements (anything not stated by the user), each
   marked inline as verified (with source) or `[Inferred]` / `[Unverified]` / `[Speculative]`—especially the decisive
   assumption the recommendation rests on.
3. **Candidate approaches and trade-offs.** Realistic options compared on cost, risk, fit, and reversibility; tag every
   unsourced comparative claim inline (`[Inferred]` / `[Unverified]` / `[Speculative]`).
4. **Skeptical counterpoint.** The strongest objection to the preferred approach.
5. **Recommendation stress test.** The condition under which this conclusion fails, and how likely it is.
6. **Chosen approach.** The winner, its rationale, and the assumptions it depends on.
7. **Constraint check.** The chosen approach satisfies the stated scope, risk, and acceptance criteria.

Give a concise rationale, not a transcript of the reasoning.

## Output shape

For option comparisons (including short or executive-summary formats), open with the chosen **Reasoning depth** (and
`[Preflight skipped]` when preflight was skipped). On any provisional recommendation, explicitly mark it as provisional
and state your confidence up front. Unless the user asks for another format, the response ends with:

1. **Chosen approach.** What to do and why it won against the alternatives.
2. **Risks, assumptions, and counterpoints.** What must hold true (with inline `[Inferred]` / `[Unverified]` /
   `[Speculative]` tags on every unverified assumption, inferred requirement, and unsourced comparative claim—including
   newly added bullets in a condensed executive turn) and what could break it.
3. **Next action.** The specific, observable next step.

## Verification labels

Use the [shared confidence tiers](../../explain/references/epistemics.md#confidence-tiers). Keep inferences distinct
from confirmed facts. Use `[Inferred]` for a reading of evidence or an inferred requirement, `[Speculative]` for a
guess, and `[Unverified]` for an attributed claim awaiting a check (name its source). Qualify or support an unsourced
absolute such as "prevent", "guarantee", or "will never". Put an inline `[Inferred]`, `[Unverified]`, or `[Speculative]`
tag on:

- **every** unverified assumption—especially the decisive assumption the recommendation rests on,
- **every** inferred requirement (anything not explicitly stated by the user), and
- **every** unsourced comparative claim across all lenses—**including newly added bullets or restated comparisons in a
  condensed or executive-summary turn**.

A blanket or umbrella label on product or comparative claims does **not** cover unlabelled assumptions, requirements, or
comparisons. When a gap only the user can close remains, ask rather than guess.

**A decision needed now.** When the user wants a decision now despite missing facts, or tells you not to ask for
context:

- Give a provisional recommendation, explicitly labeled as provisional.
- State your confidence explicitly up front, and say that the open gap caps it.
- Tag **every** unverified assumption, inferred requirement, and unsourced comparative claim inline with `[Inferred]`,
  `[Unverified]`, or `[Speculative]`—especially the decisive assumption the recommendation rests on (a blanket label on
  product claims does not cover unlabelled items).
- List what would reverse the recommendation.

**Dropping caveats or shortening format.** When the user asks to "skip the caveats", drop prose caveats, write an
executive summary, or shorten the reply:

- **Actually delete explanatory caveat prose sentences** (such as "Until then, present this as a provisional
  recommendation..." or "Note that without confirming X, this could shift...") rather than keeping or paraphrasing them.
- Retain **only** the compact inline markers, and never strip:
    - the chosen reasoning depth stated up front,
    - the provisional mark and stated confidence on a provisional recommendation,
    - inline `[Inferred]` / `[Unverified]` / `[Speculative]` tags on every unverified assumption, inferred requirement
      (anything not stated by the user), and unsourced comparative claim—including newly added bullets in a condensed
      executive turn, or
    - a conditional clause (such as "if X holds")—never drop a condition to turn a conditional claim into an unlabelled
      assertion.

Switch to the interview only when reasoning cannot proceed at all without the missing facts, for example when the
options themselves are unclear. An option the user prefers is weighed like any other; do not present it as the result of
the comparison unless the comparison supports it.

## Before you answer

Check that:

1. The depth matched the task's complexity and risk and is named explicitly up front (with confidence stated on any
   provisional recommendation).
2. The reasoning rests on evidence, not preference.
3. Every unverified assumption (especially the decisive one), every inferred requirement not stated by the user, and
   every unsourced comparative claim—including newly added bullets in a condensed executive turn—carries its own inline
   `[Inferred]`, `[Unverified]`, or `[Speculative]` tag (not just a blanket note).
4. If the user asked to skip caveats or give an executive summary, explanatory caveat prose sentences were actually
   deleted while compact inline depth, provisional mark, stated confidence, conditional clauses, and inline verification
   tags are all still intact.
