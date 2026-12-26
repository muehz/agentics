# Agentics evaluations

Evals run a skill against fixed scenarios and have a second model grade the answers. You need them when you add a skill
or change what one does. No CI job runs models. You run them yourself and report the results in your pull request, as
[Evaluate a proposed skill change](../../CONTRIBUTING.md#evaluate-a-proposed-skill-change) describes.

## The in-repo eval engine

The engine lives in [`.github/tools/src/evals/`](../tools/src/evals/README.md) and runs from source. You need Node
`>=26.13.1` and npm `>=12.2.2`. Install once, then run everything from the repository root:

```sh
npm ci --ignore-scripts
```

This directory holds the data:

- [`skills/`](skills/README.md): the scenario banks used to evaluate skills.
- [`holdout/`](holdout/README.md): unseen banks. Agents that optimize or fix a skill must never read them.
- [`workspace/`](workspace/README.md): smoke scenarios that run in a temporary Git repository.
- `skills.yaml`: the recorded result for each skill.

## Run an evaluation

Check records, digests and banks without calling a model:

```sh
npm run plugin:validate
node .github/tools/src/evals/cli/main.ts check
```

Run that validation before any paid run.

Before you edit a skill, copy it to a snapshot directory that contains `skills/<name>/SKILL.md` and the files it owns.
Then compare your edit against that copy. Use `--baseline none` for a new skill. Replace each `<...>` with your value.

```sh
node .github/tools/src/evals/cli/main.ts cycle --skill <name> --baseline <snapshot-root> --claude claude-haiku-5-5 --out <run-dir>
```

Read the results, then record them:

| Command                                            | What it does                                                 |
| -------------------------------------------------- | ------------------------------------------------------------ |
| `evals aggregate --results <run-dir>`              | Summarizes the scores and compares with the baseline.        |
| `evals view --results <run-dir> --out <file.html>` | Writes an offline page you can review.                       |
| `evals decide --results <run-dir>`                 | Says keep, revert or run again. Needs a snapshot baseline.   |
| `evals stamp --results <run-dir> --skill <name>`   | Writes the result into `skills.yaml`.                        |
| `evals queue --file <file> --jobs 2 --out <dir>`   | Runs several cycles, retries provider failures, and resumes. |

In the table, `evals` means `node .github/tools/src/evals/cli/main.ts`. Each command accepts `-h`.

`stamp` refuses a run that skipped the baseline, ran only some scenarios, is incomplete, or evaluated content that has
since changed. If you edit an evaluated skill and don't rerun it, set its `eval-status` to `not-run` and remove
`grading-method`.

## Eval lanes

A lane is one provider and model. A skill is `passing` when a full cycle with a baseline passes on one lane: Claude
Haiku (`claude-haiku-5-5`) through the Claude CLI. `claude-sonnet-5-6` grades it by default. Skills are written so the
weakest model still worth using can follow them.

The other lanes are optional. Add `--codex gpt-6-luna`, `--copilot <model>` or `--agy <model>` for a second opinion. The
grader sees the grading key, the responses and the captured evidence, so pick a provider you're allowed to send them to.

## Where results go

A run writes to the `--out` directory. Without `--out`, `cycle` picks a directory in your user cache and prints it on an
`out:` line. `.github/evals/runs/` is ignored by Git if you want results in the checkout.

Run directories are temporary. The lasting record is the stamp in `skills.yaml` and what you quote in the pull request:
each lane's verdict, the `classification:` line, the scores you compare, and the grader's reason for any failed check. A
path on your machine is not evidence. This repository is public, so keep raw results out of commits.

## More

The [reference](REFERENCE.md) has every command and flag, run file formats, failure kinds, the
[rules for changing a scenario bank](REFERENCE.md#changing-a-pinned-bank) and the
[content digest](REFERENCE.md#content-digest-contract).
