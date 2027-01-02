# Agentics evaluations

Evals run Agentics skills against isolated Git workspace fixtures and grade the results with deterministic checks and a
judge model. You need them when you add a skill or change what one does. No CI job runs live models. You run them
yourself and report the results in your pull request, as
[Evaluate a proposed skill change](../../CONTRIBUTING.md#evaluate-a-proposed-skill-change) describes.

## Layout

You need Node `>=26.13.1` and npm `>=12.2.2`. Install once from the repository root:

```sh
npm ci --ignore-scripts
```

This directory holds the evaluation suites and data:

- [`promptfoo/`](promptfoo/README.md): declarative Promptfoo suites (`providers.yaml`, per-skill configs, and
  `smoke.yaml`).
- `fixtures/`: isolated repositories copied into fresh temporary Git workspaces before each Promptfoo run.
- `consistency/`: consistency evaluations run via `npm run test:consistency`.
- [`holdout/`](holdout/README.md): unseen banks. Agents that optimize or fix a skill must never read or modify them.

Shared fixture-preparation and deterministic assertion helpers live in
[`.github/tools/src/promptfoo/`](../tools/src/promptfoo/helpers.ts) and are covered offline by `npm run test:tools`.

## Run an evaluation

Validate the repository and offline Promptfoo helpers before any paid run:

```sh
npm run plugin:validate
```

Then run a Promptfoo suite with `ANTHROPIC_API_KEY` set (see [Promptfoo eval suites](promptfoo/README.md) for all suite
commands and flags):

```sh
mkdir -p .github/evals/runs/promptfoo && \
  PROMPTFOO_CONFIG_DIR=.github/evals/runs/promptfoo \
  PROMPTFOO_DISABLE_TELEMETRY=1 \
  npx promptfoo eval -c .github/evals/promptfoo/smoke.yaml \
    --repeat 3 --no-cache --filter-providers '^(baseline|with-agentics)$' \
    -o .github/evals/runs/promptfoo/smoke.json
```

Inspect results in the Promptfoo viewer:

```sh
npx promptfoo view .github/evals/runs/promptfoo --no
```

## Eval lanes

The Promptfoo suites in [`promptfoo/providers.yaml`](promptfoo/providers.yaml) compare `baseline` (no plugin) against
`with-agentics` (native plugin loaded with explicit `/agentics:<skill>` invocation) and `with-agentics-natural` (plugin
loaded without the prefix) on Claude Haiku (`claude-haiku-5-5`) through `anthropic:claude-agent-sdk`.
`claude-sonnet-5-6` grades `llm-rubric` assertions so scores stay comparable across runs. Skills are written so smaller,
lower-cost models can follow them reliably.

## Where results go

Promptfoo writes run outputs to `.github/evals/runs/promptfoo`, which is ignored by Git. Run directories are temporary
and stay local. Report the suite, models, revision, pass rates for baseline vs. with-skill, and any failed assertion
details in your pull request's `## Verification` section. This repository is public, so keep raw transcripts and local
paths out of commits.
