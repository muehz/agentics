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

### Count finished cycles

The audit finds finished runs itself. It walks the campaign directory and treats the first directory on each path that
holds `terminal.json` as one run, whether or not `runs` lists its cards. List the cards anyway, because an unlisted one
leaves a gap. Copy whole output directories into the campaign and never save anything inside a run root: an added file
fails verification, and a run saved inside another can go unseen or keep the campaign incomplete. A record below another
run's unfinished output, below a directory named `packets` or directly in the campaign directory is reported and never
selected. The audit follows no links and reports each one.

These fields of the [terminal record](../tools/src/evals/docs/ENGINE.md#terminal-record) decide what a run is for:

| Field         | Use                                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------- |
| `kind`        | `cycle` belongs to a skill's canonical unit, `graded` to one workspace heading, and `smoke` never counts |
| `outcome`     | Only `complete` can be selected. A graded run uses the outcome of its Claude lane. Neither is a verdict  |
| `completedAt` | Orders the attempts                                                                                      |
| `attempt`     | Tells attempts apart and names a rerun                                                                   |
| `metadata`    | Must match the unit's target                                                                             |
| `lanes`       | Each Claude lane's `run`, `attempt`, delivery, scorecard and grade digests bind its cards                |
| `inventory`   | Every file must still match its digest here                                                              |

#### Unit entries

A unit is one skill's whole cycle or one workspace heading with its control. Add one entry for each to `inventory.json`,
beside the criterion entries. Any other key, or a second entry for the same unit, makes it malformed.

| Key           | Content                                                                                                                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `unit`        | `canonical` or `workspace`                                                                                                                                                                             |
| `skill`       | One of the 26 skill names                                                                                                                                                                              |
| `heading`     | The workspace heading. Leave it out of a canonical entry                                                                                                                                               |
| `target`      | `path` and SHA-256 `digest` of the target record                                                                                                                                                       |
| `companions`  | Canonical entries only: every workspace heading the skill needs, or `[]`. Without this list the skill never counts, and a graded heading outside it is a conflict                                      |
| `terminals`   | SHA-256 of the `terminal.json` of every finished run of this unit, whatever its result, for both sides of a pair                                                                                       |
| `expired`     | Proof for runs whose raw files are gone: `terminal` (`path` and `digest` of the kept record) and `files` (pairs of `path` in the original run and its `retained` copy)                                 |
| `setAside`    | Records that cannot be ordered: `path`, `digest`, `replacement` (the top-level `attempt` of the rerun) and, for a workspace unit only, `configuration`                                                 |
| `publication` | Reviewed values: `heading`, `assertions` (IDs), `attempts` (`attempt`, `completedAt`, `outcome`, `terminalDigest`, `inventoryDigest`) and `revisions` (full commit IDs). Everything else is `withheld` |

An expired run needs these files of every Claude lane. Each must match its digest in the kept record, and the audit
judges them by the rules for a live run. For the control of a cycle, all paths start with `controls/without_skill/`.

| Run    | Files                                                                                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Both   | The delivery, scorecard and grade file, and `_eval/bank.md` and `prompt.md` of the lane's packet                                                                               |
| Cycle  | `_eval/subject-input.md` of the packet                                                                                                                                         |
| Graded | `claude.workspace.json` and `claude.workspace.checks.json`                                                                                                                     |
| Either | With an `observation` on the card: its `.review.json`, `.prompt.txt` and `.stdout` files. With captured artifacts: `claude.artifact-inputs.json` and each captured `.bin` file |

The evidence for each rubric score needs no file of its own, because its result is on the scorecard.

Every assertion also needs its own expired case entry, as in step 3 above, under a criterion other than
`#193/cycle-evidence`. A case for a graded companion uses `bankKind` `workspace` and `inputDigest` `none`. An assertion
whose heading holds several separate conversations has no single message to cite, so it needs no entry. If the grader's
feedback questions an assertion and the claim can no longer be checked, the assertion stays a gap. A claim the audit
cannot parse does the same to every assertion on that card.

#### Write a target record

Write the target from the target revision before anyone collects a run, and never copy a value from a submitted run. It
is a JSON object with `version` 1, `revision`, `unit`, `skill`, `heading` (`none` for a cycle), `lane` (`claude`) and
`runs`. `runs` holds `cycle`, or `with_skill` and `without_skill` for a workspace unit. `TargetProtocol` in
[`report/equivalence.ts`](../tools/src/evals/report/equivalence.ts) defines every field, and no other field is allowed.

Check out the target revision and call the functions below from a script outside the checkout. Their paths start at
`.github/tools/src/evals/`. Work on the platform the runs will use, because the fixture, `agx` and image digests and the
base commit can depend on it. A cycle target with fewer scenarios or another control can match a run but never earns
credit.

| Field                                          | Value                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `protocol`, `kind`                             | `1`, and `cycle` or `graded`                                                                                                                                                                                                                                                                                                                     |
| `skillDigest`                                  | `computeRootDigest(checkout, skill)` from `digest/digest.ts`                                                                                                                                                                                                                                                                                     |
| `engineDigest`                                 | `engineContentDigest()` from `runs/terminal.ts`, called in the checkout whose engine will run                                                                                                                                                                                                                                                    |
| `packets[].identity`                           | `identity` from `buildConfiguration` in `packet/configuration.ts`, with `depth` 2, `artifactPrompt` from `packet/artifact-prompt.ts` and a new `outputDir` for each packet                                                                                                                                                                       |
| `packets[].promptDigest`, `subjectInputDigest` | SHA-256 of `prompt.md` and `_eval/subject-input.md` in that `outputDir`. A workspace packet has `subjectInputDigest` `none`                                                                                                                                                                                                                      |
| `control`, `scenarios`                         | For a cycle, `{"configuration": "without_skill", "digest": "none"}` and all four scenarios. For a workspace side, `none` and its one heading                                                                                                                                                                                                     |
| `scenarioSubset`, `controlsSkipped`            | `false` for a cycle, `none` for a workspace side                                                                                                                                                                                                                                                                                                 |
| `subScenarioChunkSize`                         | The `--sub-scenario-chunk-size` the cycle will use, `1` by default. `none` for a workspace side                                                                                                                                                                                                                                                  |
| `fixtureDigest`                                | `none` for a cycle. Otherwise `fixtureDigest` from `cli/verbs/workspace.ts`, given what `loadWorkspaceFixture` in `workspace/stage.ts` returns for the bank's declaration and `bundledFixtureRoot` from `cycle/bundled-fixtures.ts`                                                                                                              |
| `lanes[].baseCommit`                           | `none` for a cycle. Otherwise `baseCommitSha` from `stageWorkspaceRepo` in `workspace/stage.ts`, given the same fixture. Call its `release()` afterwards                                                                                                                                                                                         |
| `imageDigest`                                  | `none` without `--image`. Otherwise start a container from the image and take the 64 digits after `sha256:` from `docker inspect --format {{.Image}} <container>`                                                                                                                                                                                |
| `agxDigest`                                    | `none` without `--image` or if the heading declares `agx` as `absent`. Otherwise the SHA-256 of the file that `stageAgx` in `workspace/agx.ts` builds                                                                                                                                                                                            |
| `lanes[].gradingMethod`                        | `separate-provider-v1`                                                                                                                                                                                                                                                                                                                           |
| `lanes[].sessions`                             | One entry for each distinct combination that the heading's cases use. `access` is `container` with `--image`, `workspace` for a workspace unit without it, `artifacts` if the heading declares outputs and `read-only` otherwise. `reader` is `true` for these lanes. `dispatch` is `true` for a case or heading that declares a dispatch script |
| `lanes[].artifactSources`                      | `path` and SHA-256 `digest` of each source under `Artifacts:`, read from `fixtures/<skill>/`, or `[]`                                                                                                                                                                                                                                            |
| `provider`                                     | For `subject` and `grader`: the provider, the model and effort to request (`none` when unset), `resolvedModel` and `internalModels`. The grader also has `maxUnreportedResults`, how many results may name no model                                                                                                                              |
| `environment`                                  | `platform`, `architecture` and `nodeVersion` as `process.platform`, `process.arch` and `process.version` report them where the runs will happen, and `cliVersions` for each CLI                                                                                                                                                                  |
| `equivalentEnvironments`                       | Other environments that may count, each with the `path` and `digest` of a JSON record that shows equal capabilities and isolation, or `[]`                                                                                                                                                                                                       |

Build both sides of a cycle as `cycle` does. For each scenario, build `with_skill` first and pass its `sharedInputs` to
the `without_skill` call. Without them the control's `shared` and prompt digests are wrong. A workspace side is built
alone, with `workspaceBank` instead, so its two sides have different `shared` digests. Get that bank from
`readWorkspaceBank` in `packet/workspace-bank.ts`. Its first argument is an opened root, not a path: pass
`await openRoot(checkout)` from `storage/root.ts` and close the root afterwards.

To learn the resolved and internal models, make one short request outside the campaign with the same CLI, model, effort
and stream output. The `modelUsage` keys of its `result` event name every model that answered. The one you asked for is
`resolvedModel`, and the others belong in `internalModels`. Take the Claude version from `claude_code_version` in the
`init` event or from `claude --version`. `vendorReport` in `provider/resolved-model.ts` reads both from saved output.

Use one pair of models for the whole campaign: `claude-haiku-5-5` as the subject and `claude-sonnet-5-6` as the grader.
The audit does not check which models they are. It requires every skill's cycle target and every target of a heading
listed in `companions` to name the same provider, requested model, effort and `resolvedModel` for the subject, and the
same for the grader. An alias that resolves to another model therefore counts as another pair. `internalModels` may
differ. If any of the others differs, each of these units gets `target-models-differ` and no skill counts, because
nothing shows which pair was meant. Only corrected targets clear it, and a run that followed the other pair then needs a
rerun.

If a run does not match, `protocol-different` names the fields that differ, such as `packets.promptDigest` or
`lanes.sessions`. Compute that value again from the target revision. If the target is right, the run used other content
or settings and needs a rerun. If the target is wrong, correct it from the checkout, pin its new digest and note why.
The codes `conflict` and `unknown` without `protocol-different` mean the difference is not proven.

#### How an attempt is selected

For each unit, and separately for each side of a companion, the audit selects the latest complete attempt without
reading its grades.

- A selected attempt with failed assertions counts, and the failures are reported.
- A selected attempt with an invalid or unproven assertion, an unconfirmed delivery, a card awaiting review, an unlisted
  card or no pinned digest leaves a gap. An earlier pass is never used instead. A later clean rerun clears the gap.
- A selected attempt whose grader left a rubric score without
  [supported evidence](../tools/src/evals/docs/ENGINE.md#evidence-for-each-rubric-score) leaves the gap `rubric-gap` in
  the same way, even if every assertion passed. This holds for either side, live or expired.
- A card without the result of that check, such as one from an older engine, gets `rubric-gap` too, whatever the other
  cards have. Choose a target revision whose engine checks the evidence.
- An unfinished or partial attempt, or one that provably followed another protocol, is listed and skipped. If the
  difference cannot be proven, the attempt keeps its place and leaves a gap. An unnamed model and a session that was
  never recorded prove nothing. The same holds for an expired run, where the kept record pinned for its unit is enough.
- Two attempts that finished at the same time, or one attempt ID with two records, conflict.
- A record that fails verification blocks its unit, and a rerun alone does not clear it. Leave the record in place, add
  a `setAside` entry that names the rerun, and pin the rerun. Nothing that finished before the rerun can be selected.
- A digest in `terminals` whose record is gone, renamed or edited gives `terminal-lost` and blocks its unit in the same
  way. Restore the record, or add a `setAside` entry with its last path and pinned digest that names the rerun. A digest
  pinned in the wrong unit gives the same code, so move it to the unit its record belongs to.
- A damaged record that names no skill makes the campaign incomplete.
- A review receipt earns credit only if the record's own inventory lists it. One added after the run finished does not.

An edited record needs two `setAside` entries, one with the digest that was found and one with the digest that was
pinned. If a rerun is itself lost, change the first entry to name the newer rerun.

The audit cannot see everything, so note these cases yourself:

- A lost run whose record was never pinned leaves nothing to find. Pin each record as soon as its run finishes, whatever
  its result. If only the passes are pinned, a lost failure goes unnoticed and an earlier pass counts.
- If the record that was set aside is lost or unreadable, nothing shows that the rerun finished after it, or which side
  of a pair it was. Check both, because a wrong `configuration` there is not detected.
- A cycle that could not publish its record returns `Incomplete` when it runs and cannot block an earlier pass later.

The output starts with `N/26 skills verified`. A skill counts when its cycle and every companion have no gap, even if
assertions failed. The same line then adds how many skills have failed assertions, including skills that don't count.
Quote the whole line.

A `failed with-skill assertions` line names each cycle and each workspace heading with failures, so a companion's
failure stays visible beside a passing cycle. A gap of another unit doesn't hide a failure. A unit's failures are not
published until its own gaps are cleared, including a gap only in its control. The exceptions are `companions-missing`,
`companions-conflict` and `target-models-differ`, which say nothing about the unit's own evidence. For the skills that
don't count, `rerun` lines name the whole cycle, or the heading with its control, and give the reason codes a rerun can
clear. `unresolved` lines give the codes that need a change to the pinned files, the retained proof or the listed runs
instead. One unit can have both.

**Finished attempts** lists every attempt with its state. For a selected one it also shows what the comparison rests on:

- `environment` is `same` for the target's own environment, `equivalent` for one listed in `equivalentEnvironments` with
  verified evidence, and `unproven` otherwise. The values and the evidence stay private.
- `targetRevision`, `skillRevision` and `engineRevision` are the commits of the target, of the skill that ran and of the
  engine that ran it. Each shows only if `revisions` in the unit's `publication` lists it. Invalid entries are ignored
  and don't affect credit.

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
Individual checks never settle the 26 cycle obligations, but a contradicted check of `#193/cycle-evidence` keeps that
criterion from being verified until it is resolved. A single assertion from step 3 can be verified while its skill does
not count, for example because of a `rubric-gap`. `#193/cycle-evidence` stays open until all 26 skills count and no
record leaves the campaign incomplete. Separate attribution always stays open, so a campaign currently exits 1. This
report cannot authorize a new stamp, a correction or reuse based only on a digest.

## More

The [reference](REFERENCE.md) has every command and flag, run file formats, failure kinds, the
[rules for changing a scenario bank](REFERENCE.md#changing-a-pinned-bank) and the
[content digest](REFERENCE.md#content-digest-contract).
