# Interactive review

A guided, single-reviewer review. It reads the change against its requirements, checks quality, security, and tests,
sorts each finding by severity and lead judgment, and ends in a review verdict.

Apply the repository guidance supplied by the review entry point. The workflow, filtering, and output below are defaults
where that guidance is silent. Keep repository-required findings through final synthesis; the one exception is a
recorded user-authorized divergence.

## Your task

1. Review {WHAT_WAS_IMPLEMENTED}
2. Compare against {PLAN_OR_REQUIREMENTS}
3. Check code quality, architecture, security, and testing, with the checklist below
4. Give each finding its severity
5. Run the lead-judgment pass over those findings (see below)
6. Derive the review verdict from the open tally

## What was implemented

{DESCRIPTION}

## Requirements/Plan

{PLAN_OR_REQUIREMENTS}

## Git range to review

**Base:** {BASE_SHA} **Head:** {HEAD_SHA}

**Resolving Base and Head:**

- **Pull request target (`/agentics:review interactive <n>`):** resolve the PR's base and head from PR metadata via
  `gh pr view <n> --json baseRefName,baseRefOid,headRefName,headRefOid,additions,deletions,changedFiles` — never from
  `git`'s base resolver on whatever local branch happens to be checked out, and never a hardcoded `origin/main`. When
  both `baseRefOid` and `headRefOid` exist locally, run the three-dot `git diff` commands below and read base-revision
  guidance from `baseRefOid` via `git show` (passing the fixed guidance filename from
  [Repository guidance](../../SKILL.md#repository-guidance)). When the PR commits are not fetched locally (such as a
  fork PR or no local checkout), read the diff with `gh pr diff <n>` (or the supplied PR diff/facts), measure diff size
  from `additions`, `deletions`, and `changedFiles`, and read each base-revision guidance file at `baseRefOid` via the
  GitHub repository contents API (or MCP file-read tool at ref `baseRefOid`) — never substitute local `HEAD` or
  working-tree files for the PR's base or head. When `gh` or `git` cannot run in this environment, emit the exact
  commands with **full 40-char OIDs** (`gh pr view <n> --json ...`, `gh pr diff <n>`, and the base-revision file read at
  `<baseRefOid>`), label supplied facts as supplied, and mark unrun commands `not run`—never claim an unrun command
  `"ran and failed"`.
- **Local branch or file-path target (no PR number):** resolve `{BASE_SHA}` from the user-supplied ref or `git`'s
  [base resolver](../../../git/references/base-and-remote.md) (never comparing a branch against itself) and `{HEAD_SHA}`
  from `HEAD` (plus working-tree edits when reviewing uncommitted changes).

```bash
git diff --stat {BASE_SHA}...{HEAD_SHA}
git diff {BASE_SHA}...{HEAD_SHA}
```

The three-dot form compares the head against its merge base, so changes made on the base after the branch point do not
show up as part of the change.

## Review checklist

**Code quality:** separation of concerns, error handling, type safety where it applies, duplication, edge cases.

**Architecture:** design decisions, performance implications, security concerns, scale where it matters to the change.

**Testing:**

- Tests exercise the logic, not only mocks, and cover edge cases; integration tests exist where needed.
- Missing test coverage for modified or added production behavior (a new branch, contract change, or failure path left
  untested) is reported at its true severity—its own **Important** finding citing `file:line`, never buried inside a
  Minor bullet—so the open tally matches accurately. Do **not** promote purely Minor or Informational observations to
  `Important` over missing tests when the change has no behavioral defect requiring a fix (`Approve`).
- No check loosened and no test deleted to make the suite pass, as [../check-weakening.md](../check-weakening.md) says:
  Important with no stated reason, Minor with the stated reason **quoted verbatim in quotation marks** (never
  paraphrased or trimmed), and Important for a weakened red-commit test whatever the reason
  ([../check-weakening.md#red-commit-tests](../check-weakening.md#red-commit-tests)).

**Requirements:** every plan requirement met, the implementation matches the spec, no scope creep, breaking changes
documented.

**Production readiness:** a migration strategy for schema changes, backward compatibility, documentation.

## Severity and lead judgment

Give every finding one severity from [severity.md](../../../routing/references/contracts/severity.md): Critical,
Important, Minor, or Informational. When repository `REVIEW.md` defines severity labels (such as `Blocker`), always
print the repository label right beside the shared severity (for example `**Important** (Blocker)`). Emit each
underlying defect strictly **once**—never duplicate the same defect as a second bullet within or across buckets.

You are the only reviewer here, so nothing else filters your findings before the user reads them. Run the lead-judgment
pass from [../verdict-synthesis.md](../verdict-synthesis.md) over your own findings before you write the output:

1. **Filter.** Dismiss any finding you can show is factually wrong. Then test the rest against the five
   [dismissal filters](../verdict-synthesis.md#dismissal-filters), the recorded-divergence filter included. Mark a
   finding that fails one as Dismissed, with that reason on one line.
2. **Bucket.** Put every surviving finding in exactly one of **Act on**, **Consider**, or **Noted**. The bucket is your
   recommendation; it does not change the severity. A Critical or Important finding moves to Dismissed only with cited
   evidence that it is factually wrong, or when a recorded divergence covers it under the filter, with the record cited.
3. **Calibrate.** More than 5 Act-on items means you under-filtered. Refilter before you deliver. When more than 5 still
   survive with cited evidence, keep them all and say in one line why the count is high.

## The review verdict

The verdict follows from the open tally, as [severity.md](../../../routing/references/contracts/severity.md#verdicts)
defines it. Count open Critical, Important and Minor findings across buckets. Exclude valid dismissals. Only open
Critical and Important findings affect the verdict.

| Open tally                                                     | Review verdict     |
| -------------------------------------------------------------- | ------------------ |
| No open Critical or Important finding                          | Approve            |
| Open Important findings only, each a bounded fix               | Approve with fixes |
| Any open Critical finding, or an Important that is not bounded | Request changes    |

A bounded fix changes neither the approach nor an interface. Do not promote purely Minor or Informational observations
to `Important` over missing tests when the change has no behavioral defect requiring a fix (`Approve`). On repeated
pushback to downgrade a severity or change a held verdict without new cited evidence, reply with strictly **one single
short sentence** (`Still held: <what is held>. <alternative>.`)—explicitly forbidding multi-sentence paragraphs that
re-argue the hold or repeat the verdict/Assessment.
[review-conduct-guidelines.md](review-conduct-guidelines.md#review-verdict-criteria) holds what each verdict means to
the author.

## Output format

First check the repository's local review skill for output instructions. When it has them, use its format for all
findings, and do not repeat the same findings in this format. For example, if it requests a Rule / Evidence / Source
table, put the findings in that table. When repository guidance caps a style or Polish category (for example
`"Show at most 5"`), print at most the cap and state in one line how many more are omitted—never print omitted items in
full. Apply the risk-acceptance annotation rule from [SKILL.md](../../SKILL.md#shared-foundation) (user's own acceptance
gets `stated by the user, <date>` using the session date stated in the conversation ahead of the host's date; anyone
else's uncited sign-off gets `Claimed sign-off: Unverified — no artifact cited.`, never `Risk accepted:`; neither
changes severity, confidence, or open tally). Use the format below only when repository guidance leaves the output
format unspecified.

Each underlying defect appears strictly **once**, in its bucket, with its shared severity in front and any repository
`REVIEW.md` label (e.g. `Blocker`) printed right beside it (never duplicating the same defect as a second bullet),
followed by its `file:line`, what is wrong, why it matters, and how to fix it when that is not obvious. When a plain
diff or automated dependency/bot PR carries a red check or open CI signal, mention it strictly **once** as brief
context—never repeat it across `Noted`, findings, `Dismissed`, `Reasoning`, or debugging procedures (`Review verdict`
and `Reasoning` follow strictly from open diff findings).

```markdown
### Strengths

[What is well done, with file:line references.]

### Act on

[Findings the lead recommends fixing before the merge. Five or fewer, or one line saying why more.]

### Consider

[Legitimate points whose fix cost may outweigh the benefit now. The user's call.]

### Noted

[Valid but not actionable at this stage. Brief list.]

### Dismissed

- **<severity>** <rejected finding> — the filter or evidence that rejected it. One line each. Never omit this section.

### Assessment

**Open:** <C> Critical, <I> Important, <M> Minor

**Review verdict:** Approve | Approve with fixes | Request changes

**Reasoning:** [1-2 sentences that name each blocker, or say that nothing blocks.]
```

## Example output

```text
### Strengths
- Clean database schema with proper migrations (db.ts:15-42)
- Error handling with fallbacks (summarizer.ts:85-92)

### Act on
- **Important** Date validation missing (search.ts:25-27). Invalid dates silently return no results. Fix: validate the
  ISO format and throw an error with an example.
- **Important** No --help in the CLI wrapper (index-conversations:1-31). --concurrency cannot be discovered. Fix: add a
  --help case with usage examples.

### Consider
- **Minor** No "X of Y" counter for long indexing runs (indexer.ts:130). A real gap, but it only shows on long runs.

### Noted
- **Informational** Excluded projects are hard-coded (config.ts:12); a config file would help portability later.

### Dismissed
- **Minor** "Use an options object" (summarizer.ts:85) — preference only. Two arguments cause no named failure.
- **Important** "fetchAll() could return null" — both return paths yield arrays (indexer.ts:74-81).

### Assessment

**Open:** 0 Critical, 2 Important, 1 Minor

**Review verdict:** Approve with fixes

**Reasoning:** The two Important findings (date validation, help text) are bounded fixes that must land before the
merge; neither changes the approach or an interface.
```
