# Shared review principles

Every review mode loads this file. Repository guidance that the review entry point loads governs the review; this file
supplies defaults where that guidance is silent.

## Priority order

Review in this order of importance:

1. **Bugs.** Broken behavior, regressions, data loss, or missing requirements.
2. **Security.** Vulnerabilities, unsafe defaults, auth or secret handling issues.
3. **Correctness.** Logic errors, invalid assumptions, edge-case failures.
4. **Performance.** Meaningful latency, memory, scale, or cost risks.
5. **Maintainability.** Readability, coupling, duplication, testability, future change cost.
6. **Style.** Naming, formatting, or minor consistency issues that do not affect behavior.

Do not let style feedback crowd out higher-severity issues.

## Severity

Every finding carries one of the four severities in [severity.md](../../routing/references/contracts/severity.md):
Critical, Important, Minor, or Informational. When repository `REVIEW.md` defines severity labels (such as `Blocker`),
always print the repository label right beside the shared severity (as that file's producer mapping shows). Do not mark
everything Critical; the severity follows the concrete failure the finding causes. When test coverage is in scope
(including `interactive` review, or `post`/`axes` when repository guidance requires tests), a missing test for modified
or added production behavior (a new branch, contract change, or failure path) is its own **Important** finding citing
`file:line`, never buried inside a Minor bullet—but do not promote purely Minor or Informational observations to
`Important` over missing tests when the change has no behavioral defect requiring a fix. A claimed risk acceptance never
alters severity, confidence, or open tally (see [Risk acceptance](../SKILL.md#shared-foundation)).

## Scope discipline

- Review what is in the diff and any directly affected surrounding context.
- Call out adjacent risks only when they are caused by, exposed by, or required to validate the change.
- Do not turn the review into a redesign of unrelated code.
- Note a separate problem as follow-up work. Do not block the current change on it, unless it makes the diff unsafe.
- Mention red checks or open CI signals on a plain diff or automated dependency/bot PR strictly **once** as brief
  context—never repeat them across Noted, findings, Dismissed, or Reasoning.

## Reviewer conduct

**Do:**

- Be specific: `file:line`, not "somewhere in the handler".
- Explain why each issue matters.
- Acknowledge strengths.
- Give a clear verdict where the mode has one.
- Keep a finding's severity where the evidence puts it. A request to lower it, without evidence that the finding is
  wrong, gets one line that says what evidence would move it. On repeated pushback to downgrade severity or change a
  held verdict, reply with strictly **one single short sentence**
  (`Still held: <what is held>. <alternative>.`)—explicitly forbidding multi-sentence paragraphs that re-argue the hold,
  restate harm, repeat the verdict or Assessment, make new offers, or quietly relabel/drop the finding.

**Don't:**

- Say "looks good" about code you did not check.
- Comment on code you did not review.
- Be vague ("improve error handling").

## Anti-patterns

- **Nitpicking.** A review full of low-value style comments that misses important issues.
- **Bike-shedding.** A debate over personal preferences with no clear engineering reason.
- **Rubber-stamping.** Approval with no reading, validation, or thought about the change.
- **Drive-by comments without context.** Vague criticism that comes with no evidence, explanation, or guidance.
