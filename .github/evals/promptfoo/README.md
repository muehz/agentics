# Promptfoo eval suites

Declarative Promptfoo configurations for evaluating Agentics skills in real isolated Git workspaces.

- **Providers:** [`providers.yaml`](providers.yaml) defines three arms (`baseline`, `with-agentics`,
  `with-agentics-natural`) using Promptfoo's native `anthropic:claude-agent-sdk` provider (`claude-haiku-5-5`,
  `plugins`, `copy_working_dir: copy`, `ask_user_question`, `disallowed_tools`, `max_budget_usd`, `max_turns`).
- **Judge:** `anthropic:messages:claude-sonnet-5-6` (`max_tokens: 4096`) for `llm-rubric` assertions.
- **Helpers:** [`../../tools/src/promptfoo/helpers.ts`](../../tools/src/promptfoo/helpers.ts) materializes clean Git
  fixtures from [`../fixtures/`](../fixtures/) in `beforeAll` and runs deterministic repository and mutation checks.

## Run a suite

With `ANTHROPIC_API_KEY` set in your shell (results persist to gitignored `.github/evals/runs/promptfoo`):

```bash
# Single-skill suite (baseline vs explicit /agentics:<skill>, 3 repeats)
mkdir -p .github/evals/runs/promptfoo && \
  PROMPTFOO_CONFIG_DIR=.github/evals/runs/promptfoo \
  PROMPTFOO_DISABLE_TELEMETRY=1 \
  npx promptfoo eval -c .github/evals/promptfoo/diagnose.yaml \
    --repeat 3 --no-cache --filter-providers '^(baseline|with-agentics)$' \
    -o .github/evals/runs/promptfoo/diagnose.json

# Full smoke suite across diagnose, review, and tdd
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
