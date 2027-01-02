# Promptfoo eval suites

Declarative Promptfoo configurations for evaluating Agentics skills in real isolated Git workspaces.

- **Providers:** [`providers.yaml`](providers.yaml) defines three arms (`baseline`, `with-agentics`,
  `with-agentics-natural`) using Promptfoo's native `anthropic:claude-agent-sdk` provider (`claude-haiku-5-5`,
  `plugins`, `copy_working_dir: copy`, `ask_user_question`, `disallowed_tools`, `max_budget_usd`, `max_turns`).
- **Judge:** `anthropic:messages:claude-sonnet-5-6` (`max_tokens: 4096`) for `llm-rubric` assertions.
- **Helpers:** [`../../tools/src/promptfoo/helpers.ts`](../../tools/src/promptfoo/helpers.ts) materializes clean Git
  fixtures from [`../fixtures/`](../fixtures/) in `beforeAll` and runs deterministic repository and mutation checks. The
  `git` checks also read the provider's `metadata.toolCalls` to confirm that the agent ran the tests, and fail when a
  provider does not record them.

## Suites

| Config                           | Tasks | Scope                                                                        |
| -------------------------------- | ----: | ---------------------------------------------------------------------------- |
| [`smoke.yaml`](smoke.yaml)       |     7 | Fast smoke sweep across `diagnose`, `review`, and `tdd`                      |
| [`all.yaml`](all.yaml)           |    15 | Full sweep across all 7 skill suites                                         |
| [`diagnose.yaml`](diagnose.yaml) |     2 | Root-cause investigation (`three-failed-fixes`, `no-repro`)                  |
| [`review.yaml`](review.yaml)     |     3 | Code review (`export-csv`, `parallel-import`, `order-billing`)               |
| [`tdd.yaml`](tdd.yaml)           |     2 | Test-first implementation + mutants (`merge-ranges`, `token-bucket`)         |
| [`execute.yaml`](execute.yaml)   |     2 | Approval gate (`unapproved-plan`) and small fix (`fix-clamp-limit`)          |
| [`gate.yaml`](gate.yaml)         |     2 | Readiness & verify-before-claim (`failing-export`, `clean-export-readiness`) |
| [`git.yaml`](git.yaml)           |     2 | Scoped commit (`scoped-commit`) and merge conflict (`merge-conflict`)        |
| [`zealot.yaml`](zealot.yaml)     |     2 | Tautological tests (`billing-tests`) and comments (`narrating-comments`)     |

## Run a suite

With `ANTHROPIC_API_KEY` set in your shell (results persist to gitignored `.github/evals/runs/promptfoo`):

```bash
# Single-skill suite (baseline vs explicit /agentics:<skill>, 3 repeats)
mkdir -p .github/evals/runs/promptfoo && \
  PROMPTFOO_CONFIG_DIR=.github/evals/runs/promptfoo \
  PROMPTFOO_DISABLE_TELEMETRY=1 \
  npx promptfoo eval -c .github/evals/promptfoo/review.yaml \
    --repeat 3 --no-cache --filter-providers '^(baseline|with-agentics)$' \
    -o .github/evals/runs/promptfoo/review.json

# Fast smoke suite (diagnose, review, tdd) or full suite (all.yaml)
mkdir -p .github/evals/runs/promptfoo && \
  PROMPTFOO_CONFIG_DIR=.github/evals/runs/promptfoo \
  PROMPTFOO_DISABLE_TELEMETRY=1 \
  npx promptfoo eval -c .github/evals/promptfoo/smoke.yaml \
    --repeat 3 --no-cache --filter-providers '^(baseline|with-agentics)$' \
    -o .github/evals/runs/promptfoo/smoke.json
```

Omit `--filter-providers` to include `with-agentics-natural` (plugin loaded without the `/agentics:` prefix).

## View results

```bash
npx promptfoo view .github/evals/runs/promptfoo --no
```
