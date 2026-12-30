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

## Audit a private campaign

Use `node .github/tools/src/evals/cli/main.ts audit --results .github/evals/runs/issue-193` for the campaign. Without a
`campaign.json` marker the command still reports ordinary run controls. Keep the entire campaign directory private. Use
relative paths inside that directory and preserve the original files unchanged.

1. Create `campaign.json` with `version` 1, `targetRevision` (the full lowercase Git commit ID), `skills` (all 26 names
   from the registry at `378ac9be`), `criteria` (criterion IDs), `mappings` (pairs of `original` and `current`), `runs`
   (paths ending in `.scorecard.json`), `corrections` (pairs of `original` and `replacement`) and `evidence` (links with
   `criterion`, `ref` and `path`). Use empty arrays for absent links and runs.
2. Independently freeze the required checks in a private UTF-8 JSON array, `inventory.json`. Each object gives
   `criterion`, `ref`, `sourceRevision`, `check`, expected `outcome` and `classification`. The linked proof repeats the
   identity and supplies the observed outcome and classification. For a non-case check include `kind` in both files. In
   the proof, `observation` pairs the check ID in `test`, `decision` or `measurement` with an integer `exitCode`,
   decision `value` or finite numeric `value`, respectively.
3. For a case, both files include a `case` object with the case fields below plus `bankPath` and `scorecard`. The proof
   includes `receipt` with status `confirmed` and the served digest in `digest`, and `prerequisite` with the required
   `id` and `met` set to true. Capture these two objects, `sourceRevision` and `case` independently from the run before
   collecting submissions. Pin that record's `path` and `digest` in the inventory's `origin`. List the live scorecard
   once in `runs`. For expired evidence, independently pin the proof's `retainedDigest` and set `expired` to true in the
   inventory. Include the assertion's `grade` with `id` and boolean `passed` in the retained case proof. Reuse requires
   proof of every check, including delivery and prerequisites.
4. Review each value for public release. Add a flat `publication` object to each approved inventory entry using exactly
   the keys below. Keep private identifiers out even when they look like ordinary codes. Review the actual observed
   result separately from the expected outcome. Never copy a submission's publication request automatically.
5. Record the approved target and SHA-256 of the exact frozen inventory bytes outside the submitted directory. Set
   `AGENTICS_EVAL_TARGET_REVISION` and `AGENTICS_EVAL_INVENTORY_SHA256` in the trusted audit process from that
   independent record. Both variables are required when using the environment. An explicit API pin
   `{ targetRevision, digest }` takes precedence as a pair, even if it fails validation. Use 40 lowercase hex digits for
   revisions and 64 for SHA-256 digests. Never obtain pins from a submitted marker, inventory, adjacent file or
   untrusted process environment. Missing or mismatched pins leave gaps.

### Review the PR table

The `publication` object contains `criterion` (such as `#193/recorded-grade`), `ref`, `sourceRevision`, `kind`, `check`,
`outcome` and `classification`. Use a positive issue number and a slash followed by an identifier. Identifiers and
reason codes begin with an ASCII letter and contain only ASCII letters, digits, periods, underscores and hyphens. Use
`pass` or `fail` for a `case` or `test`, a reviewed code for a `decision` and the number rendered as a string for a
`measurement`. Express equivalence through a reviewed check ID and result. Extra keys, including other numeric fields,
withhold the check.

For `kind` equal to `case`, also include `bankKind`, `bankVersion`, `inputDigest`, `skill`, `scenario`, `caseId`,
`turn`, `assertionId`, `configuration`, `lane`, `run`, `attempt`, `scorecardDigest`, `servedDigest` and `prerequisite`.
The version and turn are positive integers. The bank kind and skill identify `.github/evals/skills/<skill>.md` for
`canonical` or `.github/evals/workspace/<skill>.md` for `workspace`. Paths stay private.

Review the **Campaign evidence** Markdown before copying it into the pull request's **Verification** section. It orders
checks by criterion, skill, case and attempt, adds receipt and prerequisite results, and counts verified checks, genuine
skill failures and gaps separately. Each verified `skill-failure` records a failed assertion. Several criteria can
verify the same failure. Each keeps its row, and the failure count includes each scorecard digest and assertion ID pair
once.

Link one proof per criterion and reference. The audit checks every matching proof for contradictions. Duplicate links,
conflicting observations or incomplete verdicts leave a single `missing` row marked `unproven` for that check. Any
contradiction still takes precedence in the private result. A unique, reviewed contrary result shows `contradicted` and
`mismatch`. Other gaps can show `inventory-missing` or `unreviewed`. The table uses `withheld` if the criterion cannot
be published. Keep all gaps and the cycle and attribution summary. Never paste private API results, grader prose, raw
output or diagnostics.

Exit 1 means gaps or unavailable evidence. Exit 2 indicates malformed campaign input. Exit 0 requires complete coverage.
Individual checks currently leave the 26 cycle obligations and separate attribution open. This report cannot authorize a
new stamp, a correction or reuse based only on a digest.

## More

The [reference](REFERENCE.md) has every command and flag, run file formats, failure kinds, the
[rules for changing a scenario bank](REFERENCE.md#changing-a-pinned-bank) and the
[content digest](REFERENCE.md#content-digest-contract).
