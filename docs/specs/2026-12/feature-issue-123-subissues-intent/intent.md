# Intent: Expand skill evaluation coverage

- **Change:** Maintainers can verify which skill gets selected, what it changes in a disposable workspace and whether its current behavior passes evaluation.
- **Why now:** Sixteen skills lack discovery queries, workspace coverage is incomplete and the current Forge references lack a passing evaluation.
- **Out of scope:** This work excludes reopening #166, resolving the separate disputes in #203 and repeating valid evaluations solely because an issue names them.
- **Risk:** A passing response can describe a change the skill never made, and a historical pass can describe content that has since changed.
- **Source:** The user requested one intent for [#123](https://github.com/muehz/agentics/issues/123) and all four children.

## Problem

At `378ac9be`, 11 of 26 skills have disposable workspace banks and 10 have discovery query sets. A bank's presence alone
does not establish that a command ran under a live hook or that the expected change occurred. Users also need the
assistant to select the right skill when another skill handles a similar request.

The ten-skill list in #108 is outdated. [#321](https://github.com/muehz/agentics/pull/321) recorded passes for all 26.
[#319](https://github.com/muehz/agentics/pull/319) subsequently changed two Forge evaluation references and reset
`forge` to `not-run`. Its recorded digest differs from the current digest. All 25 passing entries match their current
inputs. No skill is marked `needs-revision`.

## Outcome

- [#107](https://github.com/muehz/agentics/issues/107) covers the remaining tool-mutating skills with disposable,
  zero-dependency fixtures. Maintainers can observe the expected changes or refusals and reproduce each check from
  the workspace guide. Live `agx` PreToolUse cases show how `git`, `execute`, `gh`, `gate` and `ops` respond to hook decisions.
- [#108](https://github.com/muehz/agentics/issues/108) is satisfied when all 26 skills have current passing stamps.
  An incomplete run or genuine failure stays visible until resolved.
- [#109](https://github.com/muehz/agentics/issues/109) gives every skill versioned discovery queries drawn from accepted
  jobs and nearby requests it should route elsewhere. All sets pass conformance and baseline discovery checks.
- [#166](https://github.com/muehz/agentics/issues/166) counts as completed through [#204](https://github.com/muehz/agentics/pull/204),
  which addressed repeated demands after a decision was already explained.

## Affected users and systems

Users depend on correct skill selection and observable tool behavior. Skill authors and reviewers rely on the eval
runner, workspace fixtures, hook evidence, discovery results and the stamp registry in `.github/evals/skills.yaml`.

## Constraints

- Keep workspace changes disposable. Distinguish unsupported or skipped hook runs from verified live behavior.
- Keep discovery results separate from behavioral stamps. Follow the 10 positive and 10 near-negative query rule,
  with 12 development and 8 holdout queries and both classes in each split.
- Keep pinned scenario banks frozen during skill improvement. Never read or change `.github/evals/holdout/*.md`.
  Preserve the evidence for failures and report lane verdicts with any stamp change.

## Decisions

- **Scope (user):** One intent covers the parent and all children. Count existing coverage where it meets the issue
  criteria. Check remaining gaps across all tool-mutating skills, including `intent`, `spec`, `gate`, `review`, `docs`,
  `triage`, `ops` and `forge`.
- **Challenge record:**
    1. **Target and scope:** `intent.md`, the current evidence gap, passing standard and treatment of completed work.
    2. **Execution:** 2026-12-27, one round asked and answered, Q1 to Q3.
    3. **Resolutions:** Q1, the user would close #108 if all pass. The digest check leaves only `forge` outstanding,
       so retain #108 for that gap. Q2, the user chose a complete Claude Haiku cycle with a baseline, superseding
       the original paired-provider requirement. Q3, the user accepted #204 as completed work for #166.
    4. **Remaining questions:** Two downstream questions for spec draft, listed below.
    5. **Concerns set aside:** Q1 rules out rerunning the original ten by default. Q3 keeps the separate assertion
       disputes in #203 outside this effort.
- **Next owner (assistant routing judgment):** spec — define the observable workspace and discovery checks and the
  evidence needed to verify the remaining stamp.

## Open questions

- **Downstream (spec draft):** Which existing workspace cases prove the requested behavior, and what evidence will
  distinguish live hook decisions from ordinary command results on each supported runner?
- **Downstream (spec draft):** How will reviewers reproduce the discovery baseline and verify stamp freshness against
  the final skill content?
