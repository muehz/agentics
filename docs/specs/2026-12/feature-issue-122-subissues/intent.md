# Intent: Make CI quality checks dependable across skills, providers and toolchains

- **Change:** Give contributors reliable PR checks and maintainers recurring evidence about test strength and platform compatibility.
- **Why now:** A green PR can skip static eval rules, and several checks run only when a maintainer starts them.
- **Out of scope:** Model-backed evaluation in CI, changes to the external eval engine, and changes to hook enforcement policy.
- **Risk:** A green result could conceal missing coverage, or a captured fixture could expose private data in this public repository.
- **Source:** The conversation requests issue #122 and its five subissues, #106, #110, #114, #115 and #118.

## Problem

A contributor can submit a skill with a stale evaluation record and still see a successful Skills check. The
[eval rules](../../../../evals/README.md#the-engine-is-a-sibling-clone) depend on a sibling checkout that CI lacks.
[Validate](../../../../.github/workflows/validate.yml) runs native manifest validation for Claude Code and Antigravity.
For Copilot CLI and Codex, reviewers have only the repository's own checks to rely on in CI.

Maintainers lack consistent analysis for unused code and other findings across Go hooks and TypeScript tools.
The existing weekly run skips mutation testing, Windows dispatch, native smoke tests and the macOS and Windows
test suites. When a hook blocks a legitimate command, turning the report into a shareable regression case still
requires manual reconstruction.

## Outcome

- [#106](https://github.com/muehz/agentics/issues/106) — On every PR, including forks, Check / Skills rejects
  an invalid record in `evals/skills.yaml`, a stale digest where a current one is required, a malformed skill bank
  or an addition to a shrink-only `.tolerated.tsv` file. Each violation has a negative test that fails if its
  check is removed. The checks run without a sibling clone, external credentials or model calls.
- [#110](https://github.com/muehz/agentics/issues/110) — For each supported pinned Copilot CLI or Codex validator,
  an invalid manifest fails CI. Maintainers can tell which version ran and what was actually checked.
- [#114](https://github.com/muehz/agentics/issues/114) — Maintainers can reproduce CI analysis locally for Go
  hooks and TypeScript tools, including unused Go code, unused TypeScript exports and Go advisory checks.
- [#115](https://github.com/muehz/agentics/issues/115) — Weekly mutation reports for Go and TypeScript highlight
  new survivors, account for known equivalents and flag incomplete runs or missing comparison data.
- [#118](https://github.com/muehz/agentics/issues/118) — Maintainers can turn a sanitized `PreToolUse` payload or
  relevant `guard.log` entry into a redacted regression case. Weekly runs exercise Windows hook dispatch and the
  Go and TypeScript suites on macOS and Windows, plus native smoke tests on Intel macOS and Windows ARM64.
  A missing required run is visible in the result.

## Affected users and systems

Contributors and fork authors rely on PR checks. Reviewers and maintainers rely on validation summaries, scheduled
runs, local checks and the mutation equivalence ledger. Hook users supply examples that may contain commands,
environment values, local paths or credentials. The work touches GitHub Actions, skill evaluation metadata and
banks, provider manifests, Go hooks, TypeScript maintainer tools and the hook regression fixtures.

## Constraints

- Keep PR runners Ubuntu-only. Keep provider checks read-only and noninteractive. Verify pinned provider tools
  by checksum or lockfile. Preserve the existing repository manifest checks.
- Pin the analysis tools. Issue #114 names staticcheck, deadcode and govulncheck for Go and requires linting
  and unused-code checks for TypeScript. Keep external requirements out of `hooks/go/go.mod`.
- Respect `.github/mutation/equivalent.json`. Keep raw histories, credentials, environment values and private
  paths out of fixture output and diagnostics. Never execute a captured command.
- Document the eval gate and provider pin updates in the relevant eval, architecture and provider guides.
  Document mutation triage and safe fixture capture in the contributor and hook guides.

## Decisions

- The user requested one direction covering [#122](https://github.com/muehz/agentics/issues/122) and all its
  subissues. GitHub listed the five children above on 2026-12-14, all open with no further children.
- Local lookup on 2026-12-14 found no validation command in `plugin --help` for Copilot CLI 1.0.124 or
  Codex CLI 0.167.0. This observation covers only those versions. The
  [Copilot guide](../../../surfaces/copilot-cli.md#no-native-validator) distinguishes installing a plugin
  from validating its manifest.
- **Q1. Provider coverage.** Require Agentics manifest checks for both providers and native validation wherever
  the pinned CLI supports it. Document unsupported versions explicitly. Installing or listing a plugin cannot
  establish manifest validity.
- **Q2. PR failures.** Require reproducible checks on PRs. Run live advisory checks on a schedule and report
  findings and service failures to maintainers. Feed changes and outages must not block unrelated PRs.
- **Q3. Existing findings.** Resolve all confirmed findings before closing #114. Document the reason for each
  false positive. A baseline of unresolved findings would leave the cleanup incomplete.
- **Q4. Mutation feedback.** Weekly reports across both languages are sufficient. Survivors are advisory.
  Accept the delay in feedback to keep the cost of mutation runs off PRs.
- **Q5. Platform coverage.** Include both native smoke tests in the weekly run. The other jobs do not exercise
  both architectures. Keep PRs Ubuntu-only.
- **Q6. Fixture fidelity.** If redaction removes a detail needed to reproduce the block, write no fixture and
  explain what the maintainer must recreate with synthetic data. Claim reproduction only when the regression
  harness demonstrates the original block with the sanitized case.
- **Challenge record:**
    1. Target `intent.md`, covering the shared direction, coverage boundaries and evidence for #122 and its five children.
    2. 2026-12-14, one round asked and answered, Q1 to Q6.
    3. The user explicitly selected all six recommendations in this conversation. Q1 to Q6 above record each answer.
    4. No direction questions remain. The two design questions below belong to the specification.
    5. Q1 rules out treating installation as validation. Q2 keeps feed availability out of PR decisions.
       Q3 accepts the cleanup cost. Q4 accepts delayed feedback. Q5 accepts the extra weekly runner cost.
       Q6 gives privacy priority when a case cannot be reproduced safely.
- **Next owner (assistant routing judgment):** spec — define the checks, reporting and evidence needed to verify
  each outcome.

## Open questions

- **downstream (spec draft)** — How will the standalone eval checks demonstrate agreement with the pinned
  engine as its rules evolve?
- **downstream (spec draft)** — Which earlier result makes a valid comparison for identifying new mutation
  survivors, and how should the report describe a first run or an incomplete comparison?
