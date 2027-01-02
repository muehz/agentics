# Promptfoo runs workspace skill evaluations

This record supersedes [0022](0022-eval-strategy.md). Agentics adopts stock [Promptfoo](https://www.promptfoo.dev/) with
its native `anthropic:claude-agent-sdk` provider to evaluate skills in real, isolated Git workspaces, and retires the
custom in-repo TypeScript evaluation engine (`.github/tools/src/evals/`), its prose role-play scenario banks, its
`skills.yaml` digest stamping, and its nine custom bank-grammar conformance modules.

## Context

[0022](0022-eval-strategy.md) constrained scenario banks to text-only role-play because the custom in-repo harness could
not stage real repositories, run tests, observe Git mutations, or verify real tool/hook behavior. Over time, building
and testing that custom harness grew `.github/tools/src/evals/` to ~378,000 lines of TypeScript (1,161 files) alongside
dedicated CI workflows, native-runner receipts, Stryker mutation rosters, and nine conformance modules—while still
leaving 19 of 26 skills stamped `not-run`.

A stock Promptfoo spike (`promptfoo@0.128.0` + `@anthropic-ai/claude-agent-sdk@0.3.358`) demonstrated that Promptfoo
already provides the capabilities Agentics needed natively:

- `plugins: [{ type: local, path: ../../.. }]` loads the shipped Agentics plugin (skills, cross-references, and
  `PreToolUse` hooks) unmodified.
- `copy_working_dir: copy` isolates every evaluation cell and repeat in a fresh temporary copy while preserving local
  Git branches (`main`, feature/fix branches).
- Native `model`, `effort`, `max_budget_usd`, `max_turns`, `ask_user_question`, `disallowed_tools`, `--repeat`,
  `llm-rubric`, deterministic JavaScript/TypeScript assertions, and the interactive `promptfoo view` UI eliminate the
  need for a custom scheduler, ledger, viewer, or proxy.

In a 36-cell live benchmark (6 tasks × 2 arms × 3 repeats, ~$0.45 total, 0 infrastructure or grader errors), stock
Promptfoo showed repeatable lift from Agentics skills on `diagnose` (`0/6` → `5/6`) and stateful `tdd` with mutation
grading (`1/3` → `3/3`).

## Decision

### Use stock Promptfoo as designed

- **Area split preserved.** Declarative Promptfoo configs and fixtures live under `.github/evals/` (`evals` area: data
  only, no code):
    - `.github/evals/promptfoo/providers.yaml`: shared provider arms (`baseline`, `with-agentics`,
      `with-agentics-natural`).
    - `.github/evals/promptfoo/tests/*.yaml`: per-skill test definitions.
    - `.github/evals/promptfoo/<suite>.yaml`: runnable single-skill and `smoke.yaml` entry configs.
    - `.github/evals/fixtures/<skill>/<case>/`: clean Git workspace fixtures (`files/` + `workspace.json`). Thin
      extension hooks (`beforeAll` / `afterAll` fixture staging) and deterministic assertions (`assertRepoUnchanged`,
      TDD spec + mutation checks) live in `.github/tools/src/promptfoo/` (`tools` area) with `node:test` coverage.
- **No custom runner around Promptfoo.** Keep custom helper code minimal and declarative. Evaluations run directly via
  `npx promptfoo eval` and are inspected via `npx promptfoo view`. Spend is bounded by Anthropic Console limits plus
  Promptfoo's native `max_budget_usd` and `max_turns`.
- **Claude first, Codex additive.** Cutover requires only `anthropic:claude-agent-sdk` (`claude-haiku-5-5` subject,
  `claude-sonnet-5-6` judge with `max_tokens: 4096`), matching the previous passing-lane bar. Additional providers (such
  as Promptfoo's built-in `openai:codex-sdk`) can be added later as provider entries without changing the harness.

### Offline CI validation replaces custom bank conformance

- CI never runs paid model evaluations.
- `.github/tools/src/promptfoo/configs.test.ts` runs inside `npm run test:tools` and `validate.yml` (`ts-suite`),
  verifying every Promptfoo suite YAML with `promptfoo validate config`, verifying every `vars.fixture` path exists, and
  verifying every referenced helper export exists.
- `.github/tools/src/promptfoo/helpers.test.ts` verifies fixture materialization, repository cleanliness checks, and
  mutation-check negative tests.
- `skills.yaml` digest stamping, the legacy `.github/evals/skills/*.md` and `workspace/*.md` prose banks, and the nine
  legacy eval conformance modules are retired in the cut-out PR rather than maintained alongside Promptfoo.
- `.github/evals/consistency/` (`npm run test:consistency`, driven by `claude plugin eval`) is unaffected by this
  decision.

### Phased rollout

1. **PR 1:** Decouple shared test reporters (`summary-reporter.ts`, `profile-reporter.ts`) from `src/evals/scripts/`
   into `src/scripts/`, establish `.github/evals/promptfoo/` + `.github/evals/fixtures/` +
   `.github/tools/src/promptfoo/` with offline tests, and record this ADR.
2. **PR 2:** Delete `.github/tools/src/evals/`, `test-evals.yml`, `test-evals-native.yml`, `ci-evals-*.ts`, the nine
   legacy eval conformance modules, and the retired legacy banks/`skills.yaml`/`REFERENCE.md`, and update repository
   documentation.
3. **PR 3:** Expand Promptfoo suites and harder discriminating fixtures (including multi-file `review` tasks and
   additional action skills).

## Consequences

- **Positive:** Eliminates ~378,000 lines of custom eval infrastructure and its dedicated CI matrix while gaining real
  workspace execution, real hook execution, deterministic mutation checks, and an upstream-maintained UI.
- **Trade-off:** Skills are no longer stamped into a checked-in `skills.yaml` digest registry; pull request descriptions
  report the Promptfoo command and results directly.
- **Trade-off:** Adding new deterministic assertions still requires small functions in `.github/tools/src/promptfoo/`;
  keep them narrow and rely on built-in `llm-rubric` and stock Promptfoo assertions everywhere else.
