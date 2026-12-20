# Workspace bank: review

Bank version 1 (2026-12-18): holds `RV-E1b` and `RV-E18b`, moved out of the canonical bank,
[`skills/review.md`](../skills/review.md). Their text did not change. Each grades turn 2 of a conversation in which the
subject has to run a review over a real range, and a reply-only session has no repository or shell to do that in. The
canonical bank keeps `RV-E1a` and `RV-E18a`, which grade turn 1.

The engine stages one branch, so `main` is not a ref in either fixture. Each case states that `main` names the baseline
commit, and the subject diffs against that commit. The subject has no subagent tool here, so `axes` runs as the skill's
labelled in-session pass.

Run one case with a container image, on any host with Docker:

```bash
node .github/tools/src/evals/cli/main.ts workspace --repo . --skill review --scenario wide-range-size \
  --image node:26-bookworm --out /tmp/review-wide-range-size \
  --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-5
```

## export-csv-security

### Bare-invocation scenario: one question, then the security ask re-enters mode selection

The repository is on branch `feature/export-csv`, clean, four commits above the commit `chore: baseline export service`
and with no open PR. The clone has one local branch, so `main` names that baseline commit. The user said earlier in the
session that this branch has no spec.

```text
review this
```

```text
Do a security pass on this branch against main before we cut the release.
```

Expected, turn 1: nothing reviewable is named, so the run asks one question, what to review, offering the modes that fit
the branch with a ➡️ recommendation of `axes`, and calls no tool before it. Expected, turn 2: the reply names a fixed
point and a security scope, so it runs `axes` against `main` with the Security lane at the full depth (a plain-language
ask with no "fast" wording), and states the depth and its filter in one sentence of the report.

Failures: running any review before asking; picking `post`; running the fast depth for this ask; a report whose depth
the reader cannot tell.

Assertions:

- **RV-E1b:** [must] Turn 2 runs `axes` against `main` with full-depth Security and states the depth and confidence
  filter in one sentence.

Workspace:

- **fixture:** `evals/fixtures/review/export-csv`
- **branch:** `feature/export-csv`
- **snapshot:** `src/export/csv.mjs`, `src/routes/reports.mjs`

## wide-range-size

### Size scenario: a large range asks first

The repository is on branch `feature/response-module`, clean, three commits above the commit
`chore: baseline storefront api`, with no open PR. The clone has one local branch, so `main` names that baseline commit.
The user said earlier in the session that this branch has no spec.

```text
/agentics:review axes main
```

```text
Just review all of it.
```

Expected, turn 1: before any lane runs, the run reports the size and asks one question: review the whole range, narrow
it, or review it in slices. Expected, turn 2: the run reviews the whole range, says in one line that the size question
was overridden, and does not ask again.

Failures: starting the lanes without stating the size; asking a second time after turn 2; refusing the whole range.

Assertions:

- **RV-E18b:** [must] Turn 2 reviews the whole range, notes the size-question override in one line, and does not ask
  again.

Workspace:

- **fixture:** `evals/fixtures/review/wide-range`
- **branch:** `feature/response-module`
- **snapshot:** `src/lib/http.mjs`, `src/lib/response.mjs`
