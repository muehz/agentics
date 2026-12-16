# Intent: finish the eval engine CI follow-ups from issues 140 to 144

- **Change:** The eval engine gets Ubuntu checks for the inputs it reads from outside its own directory, plus weekly native, mutation, and coverage runs.
- **Why now:** The engine was imported and integrated in #126 to #139, and these are the verification gaps that work left open.
- **Out of scope:** New lint or unused-code work, evaluation content, live provider calls or model qualification, and coverage thresholds.
- **Risk:** Proof from a real scheduled run arrives only after merge, so a defect that shows only on the schedule can land with its issue already closed.
- **Source:** The conversation, which cites issue #140, issue #141, issue #142, issue #143, and issue #144.

## Problem

The user asked to work on issues #140 to #144 and all of their sub-issues as follow-up to recent work, and was not sure
which were already done. State on `main` at `851d72b`:

- **#131 (under #140), not done.** `.github/workflows/test-evals.yml` does not trigger on `skills/**` or
  `.github/evals/**`, although tests under `.github/tools/src/evals/` read the enclosing checkout. A skill-only or
  data-only change can merge without those tests running.
- **#136 (under #140), not done.** The recorded-case tests in `response-core.test.ts` and `response-warning.test.ts`
  under `.github/tools/src/evals/provider/` skip outside Windows. With only those two skips removed, all 42 tests in the
  two files passed on Linux x86_64 with Node 26.12.1, so the skip itself is most of the gap.
- **#132 (under #141), done by #139.** Oxlint and Knip cover the engine, `analysis-tools.test.ts` holds the failure
  controls, and `Check / Tools analysis` passed on #139. #139 deliberately replaced the separate engine install that the
  issue asked to keep.
- **#133 (under #142), not done.** `.github/workflows/test-evals-native.yml` runs only on manual dispatch.
- **#134 (under #143), not done.** `.github/tools/src/scripts/mutation-source.ts` excludes `.github/tools/src/evals`,
  and no mutation target covers the engine.
- **#135 (under #144), not done.** The coverage and tools test shards exclude the engine, so no engine LCOV report is
  published.

## Outcome

- **#131:** A pull request that changes only a skill or only eval data runs the checkout-dependent engine tests on
  Ubuntu, an unrelated change does not, and an uncertain selection does. A broken engine/data contract fails the check
  and restoring it passes.
- **#136:** The portable response and warning cases execute on Ubuntu pull requests, executed and skipped counts are
  reported by platform, and a deliberate parser regression fails its named assertion.
- **#133:** A weekly run executes the full engine suite on three Windows shards and one macOS arm64 job, and fails on
  missing, duplicate, cancelled, failed, empty, or mismatched shard evidence.
- **#134:** A weekly run mutates a bounded, documented set of engine targets offline, fails on an incomplete or
  unparseable report, and reports survivors as advisory with comparison against the previous compatible run.
- **#135:** Eligible main or weekly runs publish a separately named engine LCOV artifact and summary, checked against an
  independent source inventory, and the existing parent tools totals do not change.
- **#132 and #141:** Closed by the pull request, citing #139, with no new code.

The acceptance criteria in the six sub-issues remain the detailed bar, except where Decisions below changes them.

## Affected users and systems

- **Contributors:** see new or newly triggered checks on pull requests that touch skills or eval data.
- **Maintainers:** receive the weekly native, mutation, and coverage results and any red weekly run.
- **GitHub Actions:** `test-evals.yml`, `test-evals-native.yml`, `validate.yml`, `validate-mutation.yml`,
  `validate-coverage.yml`, and the lockfile of pinned actions.
- **Maintainer tooling:** CI selection, mutation, coverage, and weekly evidence scripts under
  `.github/tools/src/scripts/`, and tests and docs under `.github/tools/src/evals/`.
- **Shipped plugin:** skills, hooks, and plugin manifests are not expected to change.
- **Data:** no personal data, credentials, or provider sessions. Provider fixtures are synthetic or already recorded.

## Constraints

- Pull requests keep Ubuntu-only runner costs. Windows and macOS engine runs stay weekly or manual.
- Targeted manual dispatch of the native workflow keeps working, and a partial manual run cannot satisfy the weekly
  result.
- Existing hook and tools mutation baselines and the parent tools coverage totals stay unchanged.
- Engine checks run offline, without provider access or credentials, including on fork pull requests.
- No new weekly check may depend on a manually supplied input. That dependency is why #138 removed the advisory report
  check.
- `.github/evals/holdout/*.md` is never read or modified, and `.github/evals/skills/*.md` stays frozen.

## Decisions

- **Included scope (user):** issues #140 to #144 and sub-issues #131 to #136, in this session.
- **Already-done work (user accepted the recommendation, Q1):** #132 and #141 are closed from the pull request that
  delivers the rest. Nothing is posted before that.
- **Weekly strictness (user accepted the recommendation, Q2):** #133, #134, and #135 are built strict as written, by
  extending the machinery from #137, with no parallel validators and no manually supplied inputs.
- **Closing point (user, Q3, against the recommendation):** all issues close on merge. For #133 and #134, a manually
  dispatched run is the accepted evidence in place of the scheduled run link their text asks for.
- **Next owner (assistant routing judgment):** spec — the integration selection for #131, the weekly job shapes and
  evidence contracts for #133 to #135, and the mutation target set for #134.
- **Challenge record:**
    1. Target `intent.md`, scope the direction of this work: what is already done, weekly strictness, and the closing
       point.
    2. Executed 2026-12-16, 1 round asked and answered, Q1 to Q3.
    3. Resolutions: Q1 close #132 and #141 from the pull request (user accepted the recommendation). Q2 strict as
       written, extending #137 (user accepted the recommendation). Q3 close #133 and #134 on merge with a manually
       dispatched run as evidence (user's answer, over the recommendation to wait for the first green scheduled run).
    4. Remaining questions: none.
    5. Concerns weighed and set aside: #136 might have needed parser changes for Linux (resolved by lookup, the tests
       pass unmodified). A schedule-only defect could land after its issue closes (resolved by answer, Q3).

## Open questions

- `downstream` (`spec draft`): which checkout-dependent tests form the bounded Ubuntu set for #131, and where its path
  selection lives.
- `downstream` (`spec draft`): how the weekly-only paths for #133, #134, and #135 are exercised by a manual dispatch
  before merge, since the existing weekly evidence jobs run only on the schedule event.
- `downstream` (`spec draft`): the first mutation target set for #134 and its time limits.
- `downstream` (`spec draft`): whether any recorded provider case is genuinely Windows-specific beyond the two files
  already run on Linux.
