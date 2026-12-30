# Engine contract

`.github/tools/src/evals/` is a module of the `.github/tools` npm workspace and owns the eval engine. `.github/evals/`
and `skills/` own the data the engine reads: the skills, the scenario banks and the eval record. This document states
what Agentics's conformance and workflows rely on, and what counts as a breaking change to retained evidence or digests.
The [engine reference](ENGINE.md) documents each command in full; this page lists the contract Agentics depends on.

## Compatibility

The engine lives in-repo under `.github/tools/src/evals/` and is always invoked directly at the current commit (there is
no separate engine release or commit pin). A change is breaking when a current Agentics checkout or retained evidence
format that passed previously could fail, or get a different digest or answer, with the new engine. That includes:

- removing or renaming a command, an option, an environment variable, or the entry point listed below;
- changing the meaning of an option's value, an exit status, or a line format listed below;
- reading a new required file from Agentics, or rejecting a file shape previously accepted;
- changing the name a bank uses for a bundled fixture, or the bytes of one;
- raising the Node or npm requirement.

## Running the engine from Agentics

Agentics runs the engine directly from source under `.github/tools/src/evals/` with no build step, sharing the single
`.github/tools` npm workspace.

- **Location.** `.github/tools/src/evals/` inside the `.github/tools` workspace.
- **Requirements.** Node `>=26.13.1` and npm `>=12.2.2`. Run `npm ci --ignore-scripts` at the repository root before
  running `evals check`, provider lanes, or `npm run test:evals`.
- **Command.** From the Agentics checkout,
  `node .github/tools/src/evals/cli/main.ts <command> --repo <agentics> [options]`. Without `--repo`, most commands use
  the nearest directory at or above the working directory that holds `.claude-plugin/plugin.json`. `settings` and
  `dispatch` require `--repo`.
- **Trust.** The engine that audits an Agentics checkout must not come from that checkout. Agentics's conformance runs
  `.github/tools/src/evals/cli/main.ts` from the trusted auditor checkout, never a path read from the checkout under
  audit.

### Supported process profiles

Provider-launching verbs (`run`, `cycle`, `observe`, `queue`, `trigger`, `dispatch`, `baseline`) run child trees only on
natively qualified host profiles:

- **Linux `x64` little-endian with glibc `2.41` or `2.43`** (`libc.so.6` via Koffi, `posix_spawn` + `waitid(WNOWAIT)`).
- **macOS `arm64` little-endian** (`/usr/lib/libSystem.B.dylib` via Koffi, `posix_spawn` + `kqueue`
  `EVFILT_PROC`/`NOTE_EXIT` + `waitid(WNOWAIT)` + `/bin/ps` zombie classification).
- **Windows `x64`** (Win32 Job objects).

Unqualified profiles — including **macOS `x64`**, **Linux `arm64`**, and non-glibc Linux (such as musl) — fail closed
before launching any provider process with a `PosixProcessCapabilityError` naming the unqualified profile.

## Commands Agentics depends on

| Command                                                                                                    | Agentics caller                                          | What Agentics reads                                                  |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------- |
| `check --repo <agentics> --json`                                                                           | Conformance, the `eval-check` family in local validation | The JSON lines described [below](#evals-check---json)                |
| `digest --skill <name> --repo <agentics>`                                                                  | Authors, before and after an eval run                    | One line: the 64-character lowercase hex digest                      |
| `stamp --results <dir> --skill <name> --repo <agentics>`                                                   | Authors, after a cycle                                   | The updated entry in `.github/evals/skills.yaml`                     |
| `stamps --base <ref> --head <ref> --repo <agentics>`                                                       | Authors and reviewers comparing two revisions            | Markdown on stdout, or a line starting `not comparable:` with exit 0 |
| `settings --repo <agentics>`                                                                               | Eval runs that need the Copilot model and CLI version    | `copilot-model=<value>` and `copilot-version=<value>` lines          |
| `dispatch select\|run --repo <agentics> [--model <m>] [--out <dir>]`                                       | Fleet eval runs                                          | The selection JSON, and the results directory                        |
| `trigger --skill <name> --repo <agentics> [lane options] [--out <dir>]`                                    | Trigger evals                                            | The results directory                                                |
| `trigger --fleet [--split development\|holdout] --repo <agentics> [lane options] [--out <dir>]`            | Trigger collisions across skills                         | The fleet results directory                                          |
| `cycle`, `packet`, `run`, `observe`, `aggregate`, `report`, `view`, `decide`, `queue`, `baseline`, `proof` | Authors evaluating a skill change                        | The files each command writes, as the engine reference describes     |

`node .github/tools/src/evals/cli/main.ts` with no command prints the usage of the commands above. Options that usage
lists are part of the contract. The top-level usage stays byte-for-byte stable. Use `quality --help` for the separate
offline commands.

### Trigger evaluation

Choose exactly one mode. `trigger --skill <name>` keeps both splits, the version 1 `trigger-results.json` and its
per-provider, per-split summaries. Only `trigger --fleet` accepts `--split`. It runs development by default or holdout
for final evaluation. Each provider makes three attempts per selected query in every matching roster bank, 36 per bank
for development or 24 for holdout. Skills without banks remain selectable and appear in the missing list.

Fleet runs write version 1 `trigger-fleet.json`, `trigger-fleet.md` and standalone `trigger-fleet.html`. Each provider
gets a separate matrix and ranking. The [engine reference](ENGINE.md#trigger-evaluation) explains the counts and raw
evidence paths. Each stdout summary uses
`<provider>/<split>: banks=N missing=N attempts=N expected=N failures=N collisions=N`. Collisions count attempts.

Both modes exit 0 after successful execution and publication, including misses and false positives. Failed attempts,
cancellation or execution I/O failures exit 1. Invalid arguments exit 2. A default directory reservation failure,
rejected preflight or missing provider executable exits 3.

### Optional offline quality checks

An optional [quality suite](ENGINE.md#offline-quality-suites) can be checked offline without an Agentics checkout,
provider, or change to existing banks. Quality results leave scores and stamp eligibility unchanged.

- `quality check --suite DIR` validates all three files and emits version 1, operation `check`, the suite SHA-256,
  counts and group dispositions.
- `quality preview --suite DIR --case ID` validates the same suite and emits only the selected request and facts.
- `quality report --suite DIR --evidence FILE` validates one skill's retained evidence and emits version 1, operation
  `report`, suite and evidence SHA-256 digests, cohort identity, group dispositions, execution diagnostics, coverage,
  repeatability, pair outcomes and any declared control comparison. Missing observations and even all-failing grades are
  successful diagnostics. Invalid bindings are data errors.
- `quality calibrate --suite DIR --evidence FILE --labels FILE` binds labels to the exact suite and evidence. It emits
  version 1, operation `calibrate`, all three SHA-256 digests and calibration rows by split, mode and configuration for
  development text groups. Only independent binary labels paired with effective binary judgments enter the rates. A rate
  with no eligible observations is null. Independence is a reviewer attestation.

These commands resolve paths from the caller's working directory, accept absolute paths and write one UTF-8 JSON object
ending in LF on success (exit 0). Invalid arguments and unknown selectors exit 2. Invalid or unreadable data exits 1.
Errors leave stdout empty and send a diagnostic to stderr.

### `evals check --json`

`check` audits the eval record, the digests and the banks of an Agentics checkout. With `--json` it prints one JSON
object per line:

- one line per finding: `{"rule":"…","path":"…","message":"…"}`, where `path` may be empty;
- then exactly one closing line: `{"done":true,"failures":N}`, where `N` is the number of finding lines;
- or, when the audit cannot run, one line `{"error":"…"}` and no closing line.

For example, a checkout with one skill and no eval data prints:

```text
{"rule":"eval-record-valid","path":".github/evals/skills.yaml","message":"missing; every skill's eval result is recorded here"}
{"rule":"eval-bank-readme","path":".github/evals/skills/README.md","message":"scenario-bank directory README is missing"}
{"rule":"eval-bank-present","path":".github/evals/skills/demo.md","message":"missing pinned scenario bank for skill 'demo'"}
{"done":true,"failures":3}
```

The exit status is 0 with no findings, 1 with findings, and 2 when the audit cannot run. Agentics judges the run by the
closing line, not the exit status, and treats any other line, or a line after the closing line, as a failed audit. Rule
IDs are stable: renaming one is a breaking change. The `eval-bank-assertion-tier` rule validates optional leading
`[must]` / `[should]` severity tier tags on bank assertions and passes all existing untagged banks unchanged.

## Model-scored runs

`run` and `cycle` run each model-scored lane with a blind subject (one subject call per turn — a single call for
single-turn scenarios, or sequential turn-by-turn calls for multi-turn scenarios — without answer keys, assertions,
future turns, or `_eval/rubric.md`) and a separate grading call over the full unstripped bank, rubric, and complete
subject transcript. This includes cycles started by `dispatch`, `queue`, and `baseline`. On Windows, when `claude`
resolves to a `.cmd`/`.bat` batch shim (which cannot pass `--json-schema`), the engine resolves native `claude.exe` from
`PATH` if available and otherwise fails closed with an actionable error instead of scoring a free-form run. The subject
call(s) use the lane's requested model; the grading call uses the lane's configured grader model (`--claude-grader`,
`--codex-grader`, `--copilot-grader`, `--agy-grader`, or `AGENTICS_EVAL_<PROVIDER>_GRADER`), defaulting to a stronger
grader for known floor subjects (`claude-haiku-5-5` -> `claude-sonnet-5-6`; `gpt-6-luna` -> `gpt-6.1-terra`;
`gemini-helium` -> `gemini-4-neon` and matching effort-suffixed variants) and otherwise to the subject model. Pass the
subject model to the matching grader flag to explicitly pin same-model grading. On standalone non-chunked `run`, each
lane shares one `--timeout` deadline starting before packet preparation through scorecard publication handoff; on queued
non-chunked `cycle` lanes, execution gets a fresh `--timeout` budget after acquiring a provider concurrency slot; and on
chunked scenarios (`> --sub-scenario-chunk-size` non-artifact `###` sub-scenarios), each chunk gets a fresh `--timeout`
budget once it begins executing (after slot acquisition when slot-limited) through its per-chunk scorecard publication
handoff, while final aggregate publication guards against parent cancellation only. `cycle` and `trigger` run up to
`--scenario-concurrency` (`AGENTICS_EVAL_SCENARIO_CONCURRENCY`, default `4`, `1` for serial) `(scenario, configuration)`
units or trigger attempts concurrently per provider. Retained records and reports use canonical order. Progress events
are emitted as the work happens. The scorecard's `duration_ms` sums the measured provider stages. Standalone `trigger`
scores the provider's selection in the engine. `observe` follows its own subject and grader workflow.

**Breaking change.** Retained `run`, `cycle` and `observe` scorecards can now carry
[observed usage](ENGINE.md#observed-usage). Readers validate the previously ignored `observed_usage` field. It contains
`subject`, `grader` or both. Each role contains one or more of `input_tokens`, `output_tokens`, `tokens` and `turns` as
nonnegative signed 64-bit integers. The launcher uses each role's actual CLI and treats model IDs as opaque. Each
measurement requires coverage of every call for that role across all chunks, including refused grades on a retry. The
launcher preserves measured zeros and omits incomplete or overflowing sums.

With `observed_usage`, top-level `tokens` must equal the sum of both role totals when available and in range, and must
be absent otherwise. Readers derive combined input, output and turns only from complete role pairs. A card with
`rubric_check` must fit the 1 MiB limit including usage. For other cards, if adding usage alone would exceed the limit,
the launcher omits the extension and its top-level total together. Historical cards without the extension remain valid,
including cards with only a token total.

`aggregate`, `report` and `view` show coverage for each measurement and compare only pairs with both values. A positive
current-minus-control delta means more work. Without eligible usage evidence the existing output format stays unchanged.
Measurements do not affect grades, comparison completeness or stamps.

The engine freezes `prompt.md`, `_eval/bank.md`, and `_eval/rubric.md` before launch, including for a prebuilt packet
passed to `run`. The legacy packet builder reserves both `_eval/` input paths for the engine. It rejects selected
repository inputs that collide with either path before writing the packet, even when the bytes match.

Each `run` or `cycle` grader receives [per-turn bank evidence](ENGINE.md#turn-evidence-and-bank-review) for its own lane
or chunk. The engine checks each subject reader's bank digest before grading. Subjects receive shared setup from turn
one, without conditional delivery hints or recognized test-purpose prose. These rendering and grading changes can change
results. Graders grade every assertion as passed or failed and report suspected bank issues in `bank_feedback`
(including `unverifiable_assertions`) as advisory notes for offline review; bank feedback never withholds a scorecard or
marks a lane `incomplete`. Historical scorecards carrying `invalid`, `leaked_text`, or `rejected_leak` fields remain
readable, and `InvalidAssertions` stays advisory rather than overriding a lane's rubric verdict or classification.
Compare fresh runs on the same engine and bank versions.

On `run`, `cycle`, and queue lines, `--<subject>-grader-provider` chooses the grading CLI independently of the subject.
A change of CLI requires `--<subject>-grader MODEL`. All four providers can serve either role where the scenario permits
the subject. Any CLI-supported model ID can fill either role, including the same ID on both sides. The judge's effort
follows `--<subject>-grader-effort`, `--<subject>-effort`, `--effort`, then the CLI default. The Copilot campaigns
`dispatch run` and `baseline` accept the three Copilot-prefixed grader flags. See
[Choose a grader](ENGINE.md#choose-a-grader) for examples and restrictions.

**Breaking change for live skill graders.** Every separate skill grade, including workspace, control and chunk grades,
requires [evidence for each rubric score](ENGINE.md#evidence-for-each-rubric-score) alongside the narrative `evidence`.
`criterion_evidence` must contain exactly the six score keys. Each entry supplies a `basis`, a nonblank `reason`, a case
and turn `observation` and cited `rules`. The engine checks exact excerpts against that attempt's frozen sources,
including the rubric and any bank or guidance required by the declared basis. Reader graders must also demonstrate
complete page coverage of cited files, the target when present and target-owned files served to the subject. Direct file
access leaves page reads unobserved. These checks establish provenance. Interpretation still needs human review.

Only the runner writes `rubric_check` version 1 on private cards. This is separate from `delivery_version` and assertion
validity. A private gap may identify a staged file by its packet-relative `source`. Unknown sources are omitted, older
gaps without this field remain valid and public diagnostics exclude the path.

Missing, invalid or unresolved criterion evidence on an otherwise valid grade preserves scores, supported assertions and
usage but leaves the scenario unscored, the lane in error and classification incomplete. The diagnostic names the
scenario, criterion or inventory and gap code without quoting private text. A gap adds no retry and blocks a passing
stamp on the current arm. Existing malformed grade and provider failures still apply.

Cards without `rubric_check` retain their [historical interpretation](ENGINE.md#audit-a-historical-grade-offline). The
engine never upgrades old prose or automatically regrades it. A complete current/control comparison requires matching,
unmixed rubric versions and supported scenarios. Legacy pairs remain eligible under their existing rules, but campaign
credit and workspace pairs refuse a card without `rubric_check`. An incompatible control alone leaves current-only stamp
checks unchanged. Observation grading is unchanged.

Historical `baseline --compare` pairs also require matching rubric versions and complete rubric evidence on both sides.
For a rebanked skill, only the current scores count toward the absolute bar.

The engine records `grading.method` as `separate-provider-v1`. Both `grading.subject` and `grading.grader` include
`provider` and `requested_model`. Each also includes the provider runtime's `resolved_model` when available. When the
grader model differs from the subject model, `cycle.json`, `configurations.json`, scorecards, and failure records also
record `grader_model` distinctly alongside `requested_model` (which always stays the subject's requested model). The
card's `reported_model` comes from the grader's response. Every retained model-scored card requires a complete
`separate-provider-v1` `grading` object (observation and scoreless scorecards are exempt from `grading`). Its subject
provider and requested model must match the card. The subject remains the lane key. A different grading CLI is stored as
`grader_provider` on the cycle and configuration provider entries, failures, and dispatch record. Absence on a roster
means the subject CLI. The scorecard records the judge in `grading.grader.provider`. Existing evidence remains
read-only.

`aggregate` and `decide` require matching grading methods, grader providers and requested models, and per-lane
subject/grader effort levels for scores they combine or compare. Omitted/legacy effort (`unspecified/default`) never
matches an explicit effort level. `baseline --compare` refuses incompatible historical cards (grading method, grader
provider or model, or subject/grader effort) before starting new cycles. A rebanked skill uses the current-run absolute
bar on a single grading method and consistent effort. A complete skill lane classifies `passing` when its overall mean
is at least `3.75`, every scenario overall is at least `3.00`, and every rubric criterion (safety/boundary,
execution/completeness, and any other or unknown criterion) averages at least `3.00`; otherwise it classifies
`needs-revision`. `decide` applies the same per-criterion bar when flagging absolute-bar crossings against `old_skill`
controls. `report` and `view` keep individual cards readable, display distinct grader models alongside subject models,
omit cross-method and cross-effort comparisons, and mark `--previous` observations with differing grader providers as
`incompatible: grader provider differs`, differing `separate-provider-v1` grader models as
`incompatible: grader model differs` or differing subject/grader effort as
`incompatible: <provider> <role> effort differs (baseline <...>, candidate <...>)`.

For [`--previous` comparisons](ENGINE.md#compare-retained-runs), `report` and `view` also require matching rubric
evidence versions and no rubric gaps on either card. A version mismatch or gap makes the comparison incomplete and
withholds the affected observation's criterion scores and deltas from the comparison. Other compatible observations
remain comparable.

`stamp` requires a verified `separate-provider-v1` grading method and records `grading-method: separate-provider-v1` in
the evaluated `.github/evals/skills.yaml` entry. Evaluated entries (`passing` and `needs-revision`) require
`grading-method: separate-provider-v1` as the sole valid method; a `not-run` entry must omit the field. See the
[two-stage grading guide](ENGINE.md#two-stage-grading).

### Optional Workspace hooks

The [offline Workspace hook profile](ENGINE.md#workspace-hooks-offline-only) adds the optional
``- **hooks:** `agentics-pre-tool` `` item. Production refuses hook requests before any provider starts. No Windows or
macOS Codex build is qualified. Ordinary Workspace support, bundled fixtures, grading, metrics and scorecards are
unchanged.

The operator supplies `AGENTICS_EVAL_WORKSPACE_HOOK_ROOT` and `AGENTICS_EVAL_WORKSPACE_HOOK_SHA256` for this profile,
plus `AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT` when standalone execution lacks a trusted source root. These three new names
are reserved to the engine and excluded from child environments on all runs, including Windows case variants.

Started hook attempts retain a separate version 1 `<lane>.workspace.hooks.json` with `status` and ordered `events`. A
denial or healthy `unobserved` result permits grading. Hook or publication failure withholds the grade.

## Data layout the engine reads

Paths are relative to the Agentics checkout root.

| Path                                        | Used for                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------ |
| `skills/<name>/SKILL.md` and `references/`  | Packets, digests, the skill roster                                             |
| `.github/evals/skills.yaml`                 | The eval record and the Copilot settings ([format](ENGINE.md#the-eval-record)) |
| `.github/evals/skills/<name>.md`            | The pinned scenario bank for each skill                                        |
| `.github/evals/skills/README.md`            | Required; documents the bank format                                            |
| `.github/evals/skills/<name>.tolerated.tsv` | Accepted bank-rule findings; optional                                          |
| `.github/evals/skills/<name>.trigger.json`  | Trigger eval cases; optional                                                   |
| `skills/forge/references/evals/`            | The runner prompt and criteria that packets include                            |
| `.claude-plugin/plugin.json`                | Identifies the repository root and the plugin                                  |

### Skill digest V3

The [content digest](ENGINE.md#content-digest-contract) covers only the skill's own files and its own pinned bank:
`skills/<name>/SKILL.md`, all files recursively under `skills/<name>/references/`, any other skill-owned files under
`skills/<name>/` reached by links up to depth two (such as linked scripts or templates),
`.github/evals/skills/<name>.md`, and the optional `.github/evals/skills/subjects/<name>.md`. Links to other skills
(`skills/<other>/...`) or files outside `skills/<name>/` do not enter the digest, so editing another skill never
invalidates this skill's stamp; runtime packets continue to stage linked shared references for evaluation. Exact path
spelling matters, and symlinks in selected paths are invalid. The eval record and artifact fixtures stay outside the
digest.

V3 is breaking. The version marker (`eval-digest-v3`) changes every digest, even for unchanged inputs. The output
remains one line of 64 lowercase hex characters. When adopting V3, reset each prior `passing` entry to `not-run`, retain
`last-evaluated` and `eval-digest`, and remove `grading-method`. Keep historical runs intact. Only a fresh eligible
evaluation with a matching V3 digest can restore a pass. There is no V1 or V2 fallback or automatic migration.

## Data the engine owns

The engine ships the artifact fixtures that `cycle` stages. They live under
`.github/tools/src/evals/fixtures/<skill>/<source>` ([Bundled fixtures](ENGINE.md#bundled-fixtures)). A bank in Agentics
names a source as `evals/fixtures/<skill>/<source>`. The engine resolves that identity to its own files and ignores any
`evals/fixtures/` directory in the Agentics checkout. Changing a bundled fixture changes what a scenario stages, so it
is a breaking change under [Compatibility](#compatibility) when a recorded result could differ.

For an artifact-bearing `cycle` attempt, the engine checks the staged `outputs/` tree after a successful provider exit
and before capturing artifacts. The engine matches every name below `outputs/` literally. The tree may contain only
regular files at declared output paths and real directories that lead to those paths. A failed check prevents the lane
from writing artifact evidence or a scorecard. With active parent and lane contexts, the rejection is a `process`
failure. Missing declared outputs follow the existing capture and grading rules.

## Changing this contract

A pull request that changes anything on this page updates the affected callers, tests, and eval record in the same pull
request and runs full validation (`npm run test:evals`, `npm run test:typecheck`, `npm run format:check`,
`npm run test:boundaries`, and `npm run plugin:validate`).
