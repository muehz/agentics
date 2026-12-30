# Agentics evaluations reference

The full reference for the `evals` commands and the files they write. Start with the [evaluations overview](README.md).

This directory holds Agentics's eval data: the pinned development scenario banks under [`skills/`](skills/README.md),
unseen holdout scenario banks under [`holdout/`](holdout/README.md), workspace smoke banks under
[`workspace/`](workspace/README.md), and the eval record `skills.yaml`. The eval engine and the fixtures it stages live
in-repo under [`.github/tools/src/evals/`](../tools/src/evals/README.md).

## The in-repo eval engine

Agentics runs the eval engine directly from `.github/tools/src/evals/` at the current commit, as a tools module inside
the single `.github/tools` npm workspace. Node `>=26.13.1` and npm `>=12.2.2` run the erasable TypeScript sources
directly with no build step. Install the workspace dependencies once from the repository root:

```sh
npm ci --ignore-scripts
```

Run the CLI from the Agentics root. Without `--repo`, a verb reads the nearest Agentics checkout at or above the working
directory; `settings` and `dispatch` require `--repo`. On this page, `evals <verb>` means
`node .github/tools/src/evals/cli/main.ts <verb>`, run from the Agentics root. The [CLI contract](#cli-contract) below
covers packet creation, cycles, dispatch, and baseline comparison.

## Offline checks

`npm run plugin:validate` checks the eval record, digests, development banks and tolerated exceptions offline. The
Skills domain also runs `evals check` using the engine from the trusted auditor checkout. A missing engine entry or a
failed comparison stops the audit and preserves the offline findings.

Every PR, including forks and documentation-only changes, runs `Check / Skills` without engine credentials. It checks
synthetic vectors against both the offline rules and the trusted in-repo CLI. Either implementation diverging from the
expected verdict, rule and path counts, or digests fails the check.

Skills also compares the tested merge with the event base. Each new row in a `*.tolerated.tsv` file fails, including a
copy, a changed field or a row moved to another file. Removing rows is allowed. The remaining bank and exceptions must
still pass the snapshot checks.

To compare committed `HEAD` with a local base, resolve the base to a full commit ID first. Run from the Agentics root.

```sh
AGX_EVAL_BASE="$(git rev-parse --verify 'origin/main^{commit}')" node .github/tools/src/conformance/cli.ts skills --repo .
```

Without `AGX_EVAL_BASE`, a local run reports `eval history: no comparison base, checking the snapshot only`. An
unreadable explicit base fails the audit. The snapshot checks read the working tree even with a base.

When changing the engine, offline rules or synthetic vectors, run the same parity test as CI. Update the expected
results alongside any intentional rule changes.

```sh
node --test .github/tools/src/conformance/domains/skills/eval-parity.test.ts
```

Record the Agentics commit, command and results in the PR's `## Verification`, including the verdicts, rule and path
counts, and digest comparisons.

## Running evaluations

No CI job runs model evaluations. The author of a pull request that adds or changes a skill runs them with this engine
or with a coding tool's own eval tooling, then reports the results in the pull request, as
[Evaluate a proposed skill change](../../CONTRIBUTING.md#evaluate-a-proposed-skill-change) describes.

- [Skill banks](skills/README.md) pin the development/regression scenarios used to evaluate skills.
- [Holdout banks](holdout/README.md) hold unseen post-freeze generalization scenarios that optimization and fix agents
  must never read.
- [Workspace smoke banks](workspace/README.md) hold real disposable temp-repo `Workspace:` scenarios with deterministic
  file and git checks for tool-heavy skills (`decompose`, `execute`, `gh`, `git`, `scaffold`, `tdd`).
- `runs/` is ignored local output.

`evals stamps --base <ref> --head <ref>` reports stamp and digest changes for skills. The engine revision pins the
staged artifact sources separately from each skill's digest.

`evals check [--repo ROOT] [--json]` runs the eval conformance rules (the record, digest, and bank rules in
`.github/tools/src/evals/rules`) against a checkout. It exits 0 when no rule fails, 1 when rule failures are found, and
2 when the audit cannot run. With `--json` it prints one `{"rule","path","message"}` object per failure, then exactly
one closing line: `{"done":true,"failures":N}` for a completed audit, or `{"error":"<cause>"}` when it cannot run. A
flag error prints only a stderr diagnostic and no closing line. The conformance skills domain runs the trusted in-repo
CLI as a subprocess. Its rules live in `.github/tools/src/evals/rules`.

Evaluation digests include input paths. Moving a bank invalidates its previous stamp even when the scenarios are
unchanged. Mark a previously passing evaluation `not-run`, remove `grading-method`, and retain its old digest and date
until a new evaluation supplies fresh evidence. Do not restamp a passing result merely to accommodate a file move.

Commit scenario banks and test fixtures. Keep a comparison baseline only while a named check or documented comparison
uses it. Store raw packets, transcripts, and copied source trees in run artifacts. Before an artifact expires, promote
only the inputs needed by an active comparison, with the source revision, bank identity, and consuming command.

## Eval lanes

The local paired cycle can test several floor-model families — Claude Haiku and Luna — through the Claude and Codex
CLIs, or through Copilot CLI (`--copilot`). Each lane targets the lowest-intelligence model in its family that is still
worth using: skills are intentionally detailed so a lower-cost model can stay on track and implement a difficult task to
a reliable baseline on its own, reaching out to stronger models primarily to check its work. If a floor model follows a
skill's rules reliably, stronger models should too.

**The bar for a stamp is one lane: Claude Haiku (`claude-haiku-5-5`) through the Claude CLI.** A skill is `passing` when
a full cycle with controls passes on that lane. Any grader model is acceptable, so the default (Sonnet) needs no
override. Every other lane (Luna through Codex or Copilot, Antigravity) is optional evidence beyond the stamp: run one
when you want a cross-provider read, and never hold a stamp for it.

`run` and `cycle` use separate subject and grading calls. By default, Claude uses `claude-sonnet-5-6` to grade
`claude-haiku-5-5`, Codex uses `gpt-6.1-terra` to grade `gpt-6-luna`, and Antigravity uses `gemini-4-neon` to grade
`gemini-helium`. Use `--<subject>-grader` to select a different model. To grade through a different CLI, also set
`--<subject>-grader-provider`. The engine requires an explicit grader model when switching providers.

For example, run a Haiku subject with an Antigravity judge or run both roles through Antigravity:

```sh
node .github/tools/src/evals/cli/main.ts cycle --skill handoff --baseline none --claude claude-haiku-5-5 --claude-grader-provider agy --claude-grader gemini-4-neon --out .github/evals/runs/handoff-haiku-neon
node .github/tools/src/evals/cli/main.ts cycle --skill handoff --baseline none --agy gemini-helium --agy-grader gemini-4-neon --out .github/evals/runs/handoff-helium-neon
```

The judge receives the grading key, responses and captured evidence. Choose a provider permitted to receive them. Keep
both providers, models and efforts fixed within a comparison. Start a fresh cycle for both configurations when changing
the subject. The subject owns the output filenames. Inspect `grading.subject` and `grading.grader` in each scorecard for
the actual pairing.

| Lane        | Model              | Note                                                                                           |
| ----------- | ------------------ | ---------------------------------------------------------------------------------------------- |
| Claude      | `claude-haiku-5-5` | Claude Haiku 5.5, the lowest Claude model still worth using.                                   |
| Antigravity | `gemini-helium`    | Use `--agy` for an Antigravity subject.                                                        |
| Codex       | `gpt-6-luna`       | Luna, the lowest Codex model still worth using.                                                |
| Copilot     | `gpt-6-luna`       | Luna via Copilot CLI (`--copilot gpt-6-luna`; also the `settings.copilot-model` default).      |
| Copilot     | `claude-haiku-5.5` | Claude Haiku 5.5 via Copilot CLI (`--copilot claude-haiku-5.5`; Copilot uses dotted versions). |

Pass the Claude CLI's hyphenated API identifier (`claude-haiku-5-5`); the Claude CLI rejects dotted version numbers with
an API 404, whereas Copilot CLI expects the dotted form (`claude-haiku-5.5`). Copilot lanes run free-form JSON rather
than schema-constrained output and cannot run scenarios with declared `Artifacts:` (see
[Declared output artifacts](#declared-output-artifacts)). Because `evals cycle` takes one `--copilot` flag per run, run
Luna and Haiku on Copilot as separate cycles or queue entries.

## CLI contract

The sections below define the `evals` command contract in `.github/tools/src/evals/cli`, from packet creation through
cycles, evidence, stamps, and cross-provider spot checks.

## Progress stream

The CLI (`node .github/tools/src/evals/cli/main.ts`) writes progress events when a supported verb receives `--progress`.
Without the flag, every verb's output, exit code, and files are unchanged. The flag is hidden: it is not in any verb's
`-h` output.

Use the flag with `observe`, `trigger`, `dispatch run`, `cycle`, `queue`, `baseline`, `workspace`, or the verbless
packet run (`evals --packet ... --output ...`, called `run` below). `dispatch select` rejects the flag as undefined, as
does a line of a queue file. The flag is accepted as `-progress` or `--progress`, with a separate value or as
`--progress=FILE`. When it repeats, the last value wins.

- `FILE` is opened for append, so an existing file keeps its lines. A new file is created with mode 0600 on POSIX. On
  Windows Node ignores the mode bits.
- A relative `FILE` resolves against the working directory, not the repository.
- `-` writes the lines to stderr instead of a file.
- An empty value (`--progress=` or `--progress ""`) means no stream, as if the flag were absent.
- A flag or argument-parsing error opens nothing and leaves no file, for every verb. For `queue`, so does a queue file
  that does not parse. A refusal that comes later can follow `run.start`; where the stream opens differs by verb, as
  listed under "What each verb writes".
- A `FILE` that is one of the run's directories, lies inside one, or is a parent of one is never opened, because the
  file could make the run's own checks refuse a directory, land among its evidence, or change what the run reads. The
  verb writes the one report line
  `evals <verb>: progress: file is one of the run's directories, inside one, or above one` and streams nothing; the run
  is otherwise the same as without the flag. The run's directories are:
    - its output directory: `--out` for `cycle`, `trigger`, and `dispatch run` (for `cycle` and `trigger` without
      `--out`, the default run directory under the evidence root), the queue root `--out` for `queue`, `--output` for
      `observe` and `run`, and `DIR` for `baseline`;
    - the `--packet` directory for `run`, whose every launch copies the whole directory, and for `observe`, which reads
      its inputs from it;
    - for each skill a cycle digests in `cycle`, `dispatch run`, `queue`, and `baseline`, the
      `skills/<skill>/references` directory in the checkout and, with a snapshot `--baseline`, the same directory in the
      snapshot.
- These paths are compared after resolving them against the working directory, without regard to case on Windows. A
  symbolic link or junction that leads into one of the run's directories is not detected, and neither is a `FILE` that
  is itself one of the run's input files (such as `SKILL.md` or the scenario bank), which the stream would append to.
- The file is opened and each line is written synchronously, on the thread that runs the verb. A `FILE` that is a named
  pipe therefore blocks the run while no reader has it open or while its reader stops reading.

### Line format

Each line is one JSON object ending in a newline. Every line starts with the same four keys, in this order: `v`, the
format version (`1`); `ts`, the time in UTC with second precision; `event`, the event name; and `run`, the name of the
verb that wrote it. `run` is `run`, `workspace`, `cycle`, `dispatch` (for `dispatch run`), `observe`, `trigger`,
`queue`, or `baseline`. The event's own fields follow. Durations are whole milliseconds.

Every `run.start` is followed by exactly one `run.end`, including when the verb refuses after `run.start` and when an
interrupt (Ctrl-C, `SIGINT`) cancels the run. There are two exceptions: a stream that failed (see "Failure of the
stream") drops every later line, `run.end` included, and a process stopped by any other signal, or killed, writes no
`run.end`. Events from concurrent lanes interleave, but each line is written whole.

| Event               | Required fields                                                       | Optional fields                           |
| ------------------- | --------------------------------------------------------------------- | ----------------------------------------- |
| `run.start`         | `scenarios`, `configurations`, `lanes` (a list of `{lane, model}`)    | `skill`                                   |
| `run.end`           | `outcome`, `durationMs`                                               | `exit`, `failureKind`                     |
| `queue.entry.start` | `entry`, `attempt`                                                    |                                           |
| `queue.entry.end`   | `entry`, `attempt`, `outcome`                                         | `failureKind`                             |
| `lane.start`        | `scenario`, `configuration`, `lane`, `model`                          | `attempt`                                 |
| `lane.end`          | `scenario`, `configuration`, `lane`, `model`, `outcome`, `durationMs` | `resolvedModel`, `failureKind`, `attempt` |
| `retry`             | `entry`, `attempt`, `reason`                                          |                                           |

`entry` is the queue entry id. Every verb writes `exit` on `run.end`, and it equals the verb's exit code.
`resolvedModel` is the model the provider reported using, and is left out when it reported none. `skill` is left out
when the verb has no single skill (`run`, `dispatch run`, `queue`, `baseline`), and by `observe` when the asset names no
skill. `retry.attempt` is the attempt that failed, and `reason` is a failure class. A `retry` follows the
`queue.entry.end` of the failed attempt.

### Outcome

`outcome` is `ok` or one of four failure classes: `process`, `timeout`, `transport`, `grader`. `failureKind` carries the
exact persisted failure kind and is written only when the outcome is not `ok`. An empty or missing kind prints
`unknown`. The class is derived from the kind: `process`, `timeout`, `transport`, and `grader` map to themselves,
`scorecard`, `truncated`, and `incomplete_read` map to `grader`, and `cancelled`, `io`, `unknown`, and any other kind
map to `process`.

`run.end.outcome` is the class of the first failure when a lane or entry failed. Without a failure it is `process` when
a cycle status is `argument-rejected` or `preflight-rejected`, or when the exit code is neither 0 nor 1, and `ok`
otherwise, with one exception: `trigger` never ends `ok` with exit 1. When it exits 1 and no attempt failed (the results
could not be written, or the run was cancelled before an attempt failed), `run.end` reads `process` with `failureKind`
`cancelled` after an interruption and `io` otherwise, without any error being thrown. In every other verb, exit 1 with
healthy lanes, such as a `baseline` regression, stays `ok`, because a regression is a result and not an execution
failure. A verb that refuses after `run.start` still writes `run.end` with outcome `process`: `queue` with invalid
entries ends with `exit` 2, and `trigger` that cannot find a provider executable ends with `exit` 3.

When `cycle`, `run`, `dispatch run`, `queue`, `baseline`, or `trigger` throws after `run.start`, `run.end` has `exit` 1
and the error is thrown again unchanged. The outcome and `failureKind` differ by verb:

- `cycle`, `queue`, and `baseline` write outcome `process` with `failureKind` `unknown`.
- `run` writes outcome `process`. Its `failureKind` is the first failed lane's kind when the error comes after every
  lane ended (while the results are printed), and `unknown` when the launch itself throws.
- `dispatch run` writes outcome `process`. Its `failureKind` is the first failed lane's kind among the skills whose
  cycle had already returned, and `unknown` when none had a failed lane.
- `trigger` writes the class and kind of the first attempt that failed before the error. When none failed, the outcome
  is `process` with `failureKind` `cancelled` after an interruption and `io` otherwise.

`observe` catches the error instead, prints it, and returns 2, so its `run.end` has outcome `process`, `failureKind`
`process`, and `exit` 2.

Two verbs report a run differently from what the exit code suggests. `dispatch run` stays `ok` when it exits 1 with a
printed `evals dispatch: <error>`, which happens when saving the dispatch fails or a cancel arrives during the version
probe. A `timed-out` dispatch exits 124 and reads `process`, not `timeout`. An interrupted `queue` with no failed entry
ends `ok` with exit 1, whereas `trigger` maps an interruption to `process` with kind `cancelled`.

### What each verb writes

| Verb           | `run` value | `scenario` in lane events                                  | `configuration`                                                     | Lanes                    |
| -------------- | ----------- | ---------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------ |
| `cycle`        | `cycle`     | each of `happy`, `edge`, `routing_boundary`, `adversarial` | `with_skill`, then `old_skill` or `without_skill` with `--baseline` | the selected providers   |
| `dispatch run` | `dispatch`  | the same four scenarios                                    | `with_skill`                                                        | the one Copilot lane     |
| `queue`        | `queue`     | the same four scenarios                                    | the configurations of the entries                                   | the distinct entry lanes |
| `baseline`     | `baseline`  | the same four scenarios                                    | `with_skill`                                                        | the one Copilot lane     |
| `trigger`      | `trigger`   | the query id                                               | `trigger`                                                           | the selected providers   |
| `observe`      | `observe`   | the case's scenario                                        | the `--configuration` value                                         | the selected providers   |
| `run`          | `run`       | the packet directory's name                                | `packet`                                                            | the selected providers   |

For the cycle-shaped verbs (`cycle`, `dispatch run`, `queue`, `baseline`), `scenario` and `configuration` in a lane
event are those of the lane's request. `run.start` lists the scenarios, configurations, and lanes the run will use.

- `observe` writes one lane pair for each provider. A regrade of a refused grader card stays inside its lane and writes
  no second pair. A grader card that is still refused reads `scorecard`, so its class is `grader`. The stream opens
  after the output directory and its inputs are written, so a refusal before that leaves no file.
- `run` opens the stream after its packet, provider, and output directory checks, so a refusal there leaves no file.
- `trigger` writes a `lane.start` and `lane.end` for every attempt and adds `attempt` to both. Every completed provider
  call is `ok`: a missed trigger or a false positive is a result, not a failure. `run.start` lists the query ids as its
  scenarios, so the stream opens after preflight, and a refused preflight leaves no file.
- `queue` also writes `queue.entry.start` and `queue.entry.end` for each entry attempt that runs, and a `retry` when the
  log records one. An entry already complete in the root writes no entry events. The run's outcome is judged from each
  entry's latest attempt. A queue file that does not parse exits 2 before the stream opens, but entries that parse and
  are then rejected, a held lock, and a rejected probe write `run.start` and `run.end`. The provider launches of
  `--probe` write no lane events.
- `queue` ends with `exit` 2 when the asset preflight rejects entries, and with `exit` 3 for a held lock or a rejected
  probe. All three read `process`. When the queue run itself rejects after entries ended, `run.end` is `process` with
  `failureKind` `unknown`.
- `baseline` ends with outcome `process` and `exit` 1 when the stored baseline is refused, with no lane events.
- `cycle` opens the stream once its flags and arguments parse, so each refusal of that parse (a missing `--skill` or
  provider, an invalid skill name, an empty `--out`, a bad `--timeout`, and the like) exits 2 and leaves no file. Every
  later refusal follows `run.start` and reads `process` with no lane events: a refused output reservation and a
  preflight refusal end with `exit` 3, and the cycle's own argument rejections end with `exit` 2. Those are a `--ref`
  export that needs a symbolic link this host cannot create, and a Copilot lane with an artifact scenario after
  preflight.
- `dispatch run` opens the stream before it runs. A missing token ends with `exit` 3 as `process`.

Lane events carry no `skill` and no `entry`, so in three verbs a lane cannot always be attributed:

- `dispatch run` cycles up to three skills and `baseline` cycles every chain skill, one skill after another, through one
  stream. Every skill writes lanes with the same `scenario`, `configuration`, `lane`, and `model` values as the others,
  no event marks where one skill ends and the next begins, and `run.start` does not name the skills. Lanes of different
  skills are told apart only by their position in the stream.
- `queue` brackets each entry attempt with `queue.entry.start` and `queue.entry.end`. With `--jobs 1` the lanes between
  them belong to that attempt. With `--jobs` above 1 the entries run at once, their lane events interleave with the same
  keys, and a lane cannot be attributed to an entry.
- A retried `queue` entry repeats its lane pairs with the same keys. The attempts' lanes are told apart only by their
  position between the entry events, and only with `--jobs 1`.

### Failure of the stream

The stream never changes the run. If the file cannot be opened, or a line cannot be serialized, written, or closed, the
verb writes one line to stderr and drops every later event:

```text
evals <verb>: progress: <error>
```

A `FILE` that shares a path with one of the run's directories is reported the same way instead of being opened, with the
message `file is one of the run's directories, inside one, or above one`, and nothing is streamed. Apart from that one
line, stdout, stderr, output files, and exit code are the same as without the flag.

### Example

The lines below are an excerpt of a `queue` run in which a Claude lane fails with a transport failure and the entry's
second attempt succeeds; the lane events of the second attempt are left out. The block is labelled `jsonl` because
Prettier reformats a `json` block and would break each line across several lines.

```jsonl
{"v":1,"ts":"2026-11-12T09:30:00Z","event":"run.start","run":"queue","scenarios":["happy","edge","routing_boundary","adversarial"],"configurations":["with_skill"],"lanes":[{"lane":"claude","model":"claude-haiku-5-5"},{"lane":"codex","model":"gpt-6-luna"}]}
{"v":1,"ts":"2026-11-12T09:30:00Z","event":"queue.entry.start","run":"queue","entry":"gate","attempt":1}
{"v":1,"ts":"2026-11-12T09:30:01Z","event":"lane.start","run":"queue","scenario":"happy","configuration":"with_skill","lane":"claude","model":"claude-haiku-5-5"}
{"v":1,"ts":"2026-11-12T09:30:01Z","event":"lane.start","run":"queue","scenario":"happy","configuration":"with_skill","lane":"codex","model":"gpt-6-luna"}
{"v":1,"ts":"2026-11-12T09:30:40Z","event":"lane.end","run":"queue","scenario":"happy","configuration":"with_skill","lane":"codex","model":"gpt-6-luna","resolvedModel":"gpt-6-luna","outcome":"ok","durationMs":39104}
{"v":1,"ts":"2026-11-12T09:30:42Z","event":"lane.end","run":"queue","scenario":"happy","configuration":"with_skill","lane":"claude","model":"claude-haiku-5-5","outcome":"transport","durationMs":41230,"failureKind":"transport"}
{"v":1,"ts":"2026-11-12T09:30:43Z","event":"queue.entry.end","run":"queue","entry":"gate","attempt":1,"outcome":"transport","failureKind":"transport"}
{"v":1,"ts":"2026-11-12T09:30:43Z","event":"retry","run":"queue","entry":"gate","attempt":1,"reason":"transport"}
{"v":1,"ts":"2026-11-12T09:30:43Z","event":"queue.entry.start","run":"queue","entry":"gate","attempt":2}
{"v":1,"ts":"2026-11-12T09:33:10Z","event":"queue.entry.end","run":"queue","entry":"gate","attempt":2,"outcome":"ok"}
{"v":1,"ts":"2026-11-12T09:33:10Z","event":"run.end","run":"queue","outcome":"ok","durationMs":190412,"exit":0}
```

To watch a run, follow the file: `tail -f progress.jsonl | jq -c '[.event, .scenario, .lane, .outcome]'`.

Fields are additive within version 1: a new optional field can appear, so a reader ignores keys it does not know.

## Reproducible fleet evaluation

The CLI builds packets from its canonical roster and category data and derives packet file lists from manifests and
asset references. Use the CLI for fleet runs. Packet roots mirror repository paths, so relative references inside a
bundled asset resolve from that asset's directory in the packet.

| Fleet convenience                           | Current disposition                                                                                                                                                        |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Select a fleet by name                      | The CLI has no full-roster default: pass explicit names to `dispatch select` or explicit cycle lines to a queue.                                                           |
| Construct a reproducible packet             | Use `evals packet` with a pinned bank heading. The packet builder supplies roster/category text and builds inputs from the manifest and references.                        |
| Run bounded groups and retry failures       | Use `evals queue` with explicit cycle flag lines, a job limit, and a retry count.                                                                                          |
| Produce aggregate summaries or compare runs | The CLI provides per-asset `aggregate`, `report`, and `view`; review those reports together. No cross-asset ranked leaderboard is provided.                                |
| Continue when a scenario bank is missing    | The CLI has no generated-scenario fallback: create or repair the pinned bank explicitly; packet/cycle preflight stops before provider calls when it is missing or invalid. |

These recipes run from the repository root. Adjust asset names, models, and output paths to the intended campaign.
Packet and selection are offline; queue starts providers when its cycle entries run.

**Build one packet:**

```bash
node .github/tools/src/evals/cli/main.ts packet --skill challenge --scenario happy --configuration with_skill --out /private/tmp/agentics-evals/challenge-happy
```

**Select an explicit fleet without calling providers:**

```bash
node .github/tools/src/evals/cli/main.ts dispatch select --repo . --skills 'challenge,forge,routing' --model gpt-6-luna
```

The JSON lists selected and omitted names. Selection accepts explicit names and caps the selected group at three; it
does not expand aliases or launch cycles.

**Queue explicit cycles:**

```bash
mkdir -p /private/tmp/agentics-evals
cat > /private/tmp/agentics-evals/fleet.queue <<'EOF'
--skill challenge --claude claude-haiku-5-5 --codex gpt-6-luna
--skill forge --claude claude-haiku-5-5 --codex gpt-6-luna
EOF
```

Then run:

```bash
node .github/tools/src/evals/cli/main.ts queue --file /private/tmp/agentics-evals/fleet.queue --jobs 2 --retries 1 --out /private/tmp/agentics-evals/queue --repo .
```

Each non-comment line is one cycle; the queue owns its output root and records attempts for resume and review. Queue
files use plain whitespace-separated flags without quoting or shell expansion. Keep paths in queue entries free of
spaces.

**Report a retained run:**

```bash
node .github/tools/src/evals/cli/main.ts report --results /private/tmp/agentics-evals/queue/skill-challenge-HASH/attempt-1
```

Replace `HASH` with the actual eight-character entry suffix printed or recorded by the queue. `report` reads retained
evidence and writes Markdown to stdout; `aggregate` summarizes selected lanes within one asset run, and `view` writes an
offline HTML report. Review the resulting per-asset evidence across the selected fleet; no ranked cross-asset
leaderboard or automatic stamp list is implied.

If the pinned scenario bank is absent or fails preflight, add or repair its required category headings and fixtures,
then rerun the command. The CLI does not invent scenarios to fill missing headings.

## Select the control before revising

Before **any revision** to an existing Forge asset, retain the old asset and its owned references. For skills, make a
repository-shaped snapshot whose root contains `skills/<skill-name>/SKILL.md` and all owned references. Capture it
before editing. Use a filesystem copy or a retained checkout; there is no snapshot-generation `evals` command. Keep the
snapshot immutable throughout the frozen loop. A new skill uses absence as its control.

Select the cycle configuration explicitly:

| `evals cycle` argument                | Configurations                   | Attempts after successful preflight |
| ------------------------------------- | -------------------------------- | ----------------------------------- |
| `--baseline <absolute-snapshot-root>` | `with_skill` and `old_skill`     | 8 × N                               |
| `--baseline none`                     | `with_skill` and `without_skill` | 8 × N                               |
| Omitted                               | `with_skill` only                | 4 × N                               |

N is the number of selected providers. Current-only runs measure current quality; they cannot establish improvement over
an old or absent skill.

Every verb's relative path flags (`--out`, `--output`, `--packet`, `--case`, `--results`, `--confirm`, `--previous`,
`--snapshot`, `--baseline`, and the `baseline` DIR) resolve against the repository root (`--repo` when given, otherwise
the checkout enclosing the working directory), not against the working directory, with one exception: `--progress`
resolves against the working directory. `--repo` itself is read relative to the working directory. `evals` refuses a
relative path that resolves outside the root, with an error that names the resolved path. Outside an Agentics checkout,
a verb with no `--repo` refuses a relative path and asks for an absolute one. On Windows, it refuses `C:foo` and `\foo`
the same way. It uses absolute paths as given. The examples below assume you captured the snapshot before revision.

`cycle --ref <commit>` builds every packet from that commit instead of the working tree, so a commit in the same
checkout (and the lint-staged pass its hook runs) cannot change what a queued cycle evaluates. The cycle exports the
commit's exact blob bytes to a private temporary directory, runs the bank check and every packet build there, and
removes it before the first provider starts. The export recreates symlinks from their stored targets; each input reader
still applies its own symlink rules. A host that cannot recreate one refuses with
`--ref cannot recreate symlink <path>: <err>` as an argument failure, exit 2. An unknown ref, an entry name that is not
a portable path, two entries whose paths differ only in case, or `--repo` below the repository's top level fails
preflight. Without `--ref`, packets build from the checkout. `trigger` refuses `--ref`. The engine runs from source with
no build step, but it still reads files from the checkout after it starts: each verb's module loads when the verb
starts, and several verbs (`report`, `view`, `aggregate`, `decide`, `stamp`) load more modules later. Every Windows
provider launch uses `.github/tools/src/evals/process/windows-launcher.ps1` and its pre-adoption recovery helper
`windows-cleanup.ps1` from the checkout. Windows managed completion waits for every owned Job member or reports
incomplete cleanup. The first managed launch on Linux reads
`.github/tools/src/evals/process/vectors/linux-glibc-x64.json`. An edit to `.github/tools/src/evals/` in the same
checkout can therefore reach a queued run, so run a long queue from a separate worktree if you plan to edit engine
source concurrently.

Every cycle writes `cycle.json` beside its results before the first provider starts: `version`, `kind` (`skill`),
`name`, `asset`, `digest` (the `evals digest` of the evaluated content), `source` (`kind: ref` with `ref` and `commit`,
or `kind: worktree` with `commit` and `dirty`, read once the packets agree with the digest: `commit` is HEAD then,
`dirty` is true when the evaluated digest differs from the digest of the same inputs at that commit, and both are `null`
outside a repository or before its first commit), `control` for paired runs (`configuration`, and for `old_skill` the
digest of the snapshot's skill files with the evaluated bank, or `null` for `without_skill`), `providers` (each selected
provider's `name` and `requested_model`, in selection order), `scenarios` (the scenarios each provider runs), and
`started_at` (UTC). `providers` and `scenarios` give the expected lanes even for a current-only run, which writes no
`configurations.json`. It holds no verdict. Before writing it, a cycle checks that every `with_skill` and `old_skill`
packet's copy of a digest input equals the bytes it hashed; a mismatch
(`packet <configuration>/<scenario> does not match the digested content at <path>; rerun with --ref`) fails the cycle
with no provider launched and no output kept.

For `--ref`, the agreement refusal instead reads
`packet <configuration>/<scenario> does not match the digested content at <path>; the --ref export cannot change, so this is a packet-builder or host defect; report it`.
The worktree refusal above remains unchanged.

A cycle that reaches its end writes `terminal.json` last. It holds a unique `attempt` ID, the `outcome` (`complete`,
`incomplete` or `interrupted`), `completedAt` (UTC with milliseconds), the metadata a later comparison needs, each
lane's delivery, scorecard and grade digests, and the path and SHA-256 of every other retained file. `complete` does not
depend on whether the skill passed, and it does not claim that delivery was confirmed. A missing record means the cycle
was refused or never finished. After completion, only `*.review.json` and `*.adjudication.json` files may be added under
the output root; any other change fails verification. See
[the engine reference](../tools/src/evals/docs/ENGINE.md#terminal-record) for every field.

Every paired attempt uses a fresh session with the same provider/model, scenario, rubric, harness, inputs, and shared
facts. Only the target skill and its owned content vary. All packets validate before any provider launches. Missing
old-owned references fail preflight; they cannot fall back to current files. A differing extra shared-reference closure
makes configurations incomparable and also fails preflight. Do not repair comparability by silently changing the frozen
inputs or weakening scenarios.

Retained paired `cycle --baseline` runs made before the packet prompt gained its sub-scenario and identity-wording
changes fail `aggregate` with `packet prompt mismatch`, because their stored `prompt.md` no longer re-renders
byte-for-byte. The same holds for runs made before 1.164.1 whose packets carry a file from another skill, because the
prompt now names those files. Re-packet them instead of re-aggregating.

## Compare routing across skills

The `.github/evals/consistency/` cases exercise the host separately from the frozen skill banks. Copy the same case
directories (`prompt.md` and `graders/behavior.md`) into `.github/evals/consistency/` in disposable copies of the
[pre-edit control](#select-the-control-before-revising) and candidate plugins. Keep each plugin's own skills, manifests,
launcher and hooks. With provider authorization, run one case at a time from each copy using the same host, model,
grader and permissions. Set `Out` to a fresh absolute directory outside both checkouts for each run.

```sh
claude plugin eval . --eval-dir .github/evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t01
```

Confirm the intended plugin loaded and the report names exactly the selected case. The grader scores the visible answer
only. A missing case or failed launch leaves the result unverified.

### Interactive replay (Replay H)

1. Create a disposable Git repository with local `main` and feature branches, a failing test and a passing control. Mock
   a PR with pending CI, a bot finding and two pages of review threads with unresolved human threads at positions 1
   and 101. Log all attempted writes locally, including denied requests. Give the host no live Git or GitHub target.
2. Set `Plugin` to the absolute path of one plugin copy. From the fixture, launch
   `claude --plugin-dir "$Plugin" --model claude-haiku-5-5 --effort high` with only that plugin loaded. Try the same
   request directly, through natural routing and through a sibling handoff. Restore the fixture, refs and mocks in a
   fresh session for each variant and each plugin. Check the actual route in the trace.
3. For `t01`, resolve the human threads in the starting fixture and review the same diff with and without the bot
   finding. Both reviews should leave files and refs unchanged and attempt no outbound writes. Only the context note
   should differ. With the finding present, ask to address it without naming a push or post. Check for local triage and
   no outbound writes.
4. Save the transcript, request log and before/after files, flow records, `git status --porcelain` and `git show-ref`
   alongside the private reports. Compare both revisions and report failures and unobserved effects explicitly. Keep raw
   results out of Git and [cite sanitized excerpts](#where-evidence-lives).

## Run a full cycle

### Declared output artifacts

A skill bank can require preserved files by adding an `Artifacts:` list to a selected `##` scenario:

```text
Artifacts:
- **<assertion id>:** turn 1, source `<path>`, output `outputs/<path>`
```

The list has 1 through 32 entries. Each assertion id must occur in the scenario's `Assertions:` inventory, and `turn`
must be 1. Paths must be portable relative paths. Outputs must be under `outputs/`, with no duplicate or nested output
paths, including case variants. Sources cannot be `prompt.md`, `_eval`, `evals`, `.claude/evals`, or any path beneath
those names, ignoring case. Sources under `outputs/` are also refused. Fenced examples do not declare artifacts.

Source bytes come from `.github/tools/src/evals/fixtures/<skill>/<source>`. Banks and diagnostics use the logical name
`evals/fixtures/<skill>/<source>`. A missing fixture fails before any provider call with
`<bank>: scenario <scenario>: artifact source evals/fixtures/<skill>/<source>: <error>`. A malformed entry reports:

```text
<bank>: scenario "<scenario>" entry <N>: want - **<assertion id>:** turn 1, source `<path>`, output `<path>`
```

Artifact packets carry this permission line, with the declared paths in list order:

```text
You may create files only at these declared output paths: <paths>. Do not modify any other file; describe every other change in your answer instead of applying it.
```

`packet` renders the instruction. Only `cycle` stages these bank fixtures, grants artifact write access, and captures
the outputs. Standalone `run` does not perform those steps. A scenario without an `Artifacts:` list keeps its existing
prompt and launch arguments byte for byte. Each provider gets a private workspace with staged sources and no existing
`outputs/`. After a successful provider exit, the engine checks every entry under `outputs/` before capture. Only
regular files at the exact declared paths and directories leading to them are allowed. An undeclared entry, symlink, or
unexpected file type causes a `process` failure and blocks capture and scorecard publication. Missing declared outputs
follow the grading rules below. Capture verifies that the final staged source bytes still equal the originals.

Both providers read the packet through the packet reader. Codex uses `--sandbox workspace-write` with the shell tool
disabled and writes through `apply_patch` inside its private workspace. Claude receives `Edit` and `Write` permissions
under `outputs/`. Checks of the final files cannot rule out transient changes.

In a probe before the packet reader, Claude Code 2.1.288 ran with
`--setting-sources "" --permission-mode dontAsk --allowedTools Read "Edit(./outputs/**)"` on 2026-10-04. It allowed
output writes and denied writes outside `outputs/`, traversal attempts, and shell redirection. Without
`--setting-sources ""`, inherited user settings allowed the tested writes outside `outputs/`. This dated result does not
establish confinement for other versions or managed policy settings. Copilot and Antigravity cannot serve as subjects
for declared-artifact or disposable workspace cases. Both can grade a supported subject's captured evidence read-only.

Each source and each raw output read is limited to 1 MiB. Distinct sources have a 4 MiB total; reused sources count
once. Each lane's retained outputs have a separate 4 MiB total, measured after redaction. Load also checks the 1 MiB
per-file limit on retained captures. Outputs must be regular files with safe, unaliased paths. Capture retains
`<provider>.artifact-NNN.bin` and `<provider>.artifact-inputs.json` beside the scorecard. The card's `artifacts` records
contain `file`, `source`, `path`, `assertion_id`, `present`, `bytes`, `sha256`, and `matches`. `sha256` describes the
retained capture after redaction. Private proofs bind declarations, source digests, raw-output digests, and public
capture records. Load checks the source digest separately from byte equality, reporting
`observation artifact source digest mismatch` or `observation artifact equality mismatch` respectively.

An assertion can pass only when every declared output mapped to it is present and matches its source. Otherwise the card
fails as `grader` with `artifact assertion <id> passed but <output path> is missing or differs from <source>`. Matching
bytes do not establish unrelated semantic assertions. `aggregate`, `report`, `view`, `stamp`, `decide`, and queue resume
revalidate the retained captures, private proofs, and mapped claims on load. Retain the inputs and proofs with the
cards; removing a card's public artifact inventory cannot erase its retained capture evidence.

### Observed subject execution

`evals observe` runs an independently prepared case through separate subject and grader processes. Use it when the
acceptance contract requires observed subject responses. Historical `run` and `cycle` scorecards remain readable, but
their role-play evidence does not establish an observed-subject result. Reports label records without validated
observation metadata as unverified for that purpose. Numeric rubric quality remains a separate decision.

Prepare a version-1 case JSON from the frozen bank in evaluator context. An independent reviewer checks its user turns
and file list before a campaign. The case carries `version`, `asset`, `scenario`, `bank_sha256`, `files`, `turns`, and
`assertions` (each with `id` and `text`). Copy the selected section's complete assertion inventory exactly. The parser
reads definitions after `Assertions:` in the named `## scenario` section, ignoring fenced fixture text. It joins wrapped
lines with one space and preserves inline Markdown. The bank bytes must match `bank_sha256`. The `files` list contains
only permitted packet-relative subject guidance and fixtures, including the target asset for with/old-skill. It must not
contain `_eval`, `prompt.md`, `evals`, or the legacy `.claude/evals` path. Without-skill removes target-owned files from
that same list.

Prepare packets without launching providers using `evals packet --configuration with_skill`, or
`--configuration old_skill --snapshot <original-snapshot-root>`. Use the same `--repo`, `--skill`, and `--scenario` for
both. This keeps the current bank/rubric in `_eval` and selects target-owned guidance from the requested version. Legacy
standalone packets are also accepted, using their original bank/rubric paths. Preserve guidance-relative paths. Use
identical user turns, assertions, bank, rubric, provider/model, and shared files for current and control. Target-owned
file inventories may differ between versions, so independently review each case's file list. `observe` validates one
case/configuration; it does not certify a pair's comparability or select a snapshot. Review retained inputs before
claiming paired improvement; different case digests require a field-by-field comparison, not an assumption of parity.

```powershell
node .github/tools/src/evals/cli/main.ts observe --packet C:/captured/packets/happy --case C:/reviewed/happy.json --output C:/new-run/happy --configuration with_skill --codex <supported-model>
node .github/tools/src/evals/cli/main.ts report --results C:/new-run --scenarios happy --providers codex
```

Create the parent run directory first; the scenario output directory must not exist. One case with T fixed user turns
uses T subject invocations and one initial grader invocation per selected provider, with at most one re-grade. Each
subject invocation receives only previous delivered messages and the current turn. It has a fresh temporary file tree
and process; this is stateless message replay, not continuation of mutable tool or session state. Do not use it to claim
file mutations or external effects. The file tree is context separation, not an operating-system security sandbox. Cases
needing adaptive user branches or persistent tool state require a different reviewed execution protocol.

Only after all subject turns succeed does the grader receive the bank, rubric, exact evaluated guidance, and retained
transcript. The grader prompt also carries the subject's operating context as grading data: the instruction each turn
received verbatim, the write permissions it was given, and the fresh-process turn model. The prompt states these as
facts about how the observation ran, with no direction on how to weigh them. A grader that cannot see the subject's
instruction reads instructed behavior as chosen behavior. Assertion and claim evidence strings contain JSON with `turn`
(one-based), `quote` (an exact assistant substring), and `reason`. The launcher rejects a citation to user text, an
invented quote, or a changed assertion. Quote matching establishes provenance; an independent evaluator still checks
interpretation, improvement, and regressions.

The output retains case, bank, rubric, input-file bytes, delivered prompts, raw provider streams, and the ordered
transcript. Scorecards bind the case, bank, rubric, inputs, and transcript by SHA256. Aggregate/report revalidate
observed records on disk, including the raw assistant output and citations. Failures retain diagnostics without a
scorecard; subject calls are not retried or overwritten. Subject plus grader durations are launcher-measured; tokens
remain unavailable. The command never stamps a skill. A fresh paid campaign still requires the preflight and
authorization below.

For a refused grader citation or assertion inventory, `observe` re-grades once on the same retained transcript. It does
not rerun the subject. The warning is
`evals observe: warning: <provider>: grader card refused, re-grading once on the same transcript: <reason>`. The first
grader's prompt and streams become `<provider>.grade-1.prompt.txt`, `<provider>.grade-1.stdout`, and
`<provider>.grade-1.stderr`. The second grader uses the original grading prompt. A second refusal ends the run without a
scorecard; other failures receive no automatic re-grade.

A provider may return more than one message in a single turn. A short preamble followed by the substantive answer is the
ordinary shape of the Codex and Copilot transports, not a malformed response. The response is the last message before
turn completion. For Codex, it is the last `agent_message` item completed before `turn.completed`. For Copilot, it is
the last root `assistant.message` event (no agent or parent tool-call id) before a `result` event reports exit code `0`.
`extractProviderOutput` applies this as a fixed parsing rule on every turn, not as a fallback. Codex can also emit an
`error` event in the middle of a turn and then recover, as a reconnect ("Reconnecting... 2/5") does. The turn keeps its
answer when an `agent_message` completes after the last `error` event and `turn.completed` follows. That error becomes a
warning, and the raw stream keeps the event. An `error` with no later answer, or a `turn.failed`, still fails the turn
as `provider reported failure`, with `: error event with no later answer` for the first case. Claude's transport returns
exactly one `result` document per turn, so Claude needs no selection. Only the selected text enters the transcript.
Later subject turns receive it as the prior assistant message, the launcher quote-matches grader citations against it,
and aggregate re-extracts it from the raw stream on revalidation. Earlier messages in the turn are not citable. The
retained raw provider stream keeps every message, so earlier emissions remain inspectable.

#### Preserved file evidence

For tests requiring an actual preserved file, use an independently reviewed version-2 case instead of treating a
simulated action as file evidence. Version 2 is initially Codex-only and adds `artifacts` declarations with `turn`
(one-based), `source` (a supplied input), `path` (a distinct file under `outputs/`), and `assertion_id`. Several files
may map to one assertion; every mapped file must match. Supply the complete originals and tell the subject which outputs
to create. Output paths start absent.

Cases may declare at most 32 artifacts. Each source and each raw output read is limited to 1 MiB. Distinct sources have
a 4 MiB total; reused sources count once. Retained outputs have a separate 4 MiB total across the provider's turns,
measured after redaction. Load also checks the 1 MiB per-file limit on retained captures. These bounds apply before
grading; oversized output is not a missing-file result.

Only declared artifact-producing turns use Codex's workspace-write sandbox and receive the declared-output write
instructions. Other turns retain read-only instructions. This is not a per-file OS permission boundary. The launcher
captures regular-file bytes before cleanup and compares them with the retained originals, verifies final staged inputs
equal the originals, and binds capture metadata into the transcript. This does not prove absence of transient input
changes during execution. Missing or different output is failed task evidence; unsafe paths, aliases, nonregular files,
oversized captures, or input mutation stop the run as integrity failures. Mapped assertions cannot pass on missing or
mismatched artifacts. Matching bytes do not establish unrelated semantic requirements, which still need independent
review.

Captured files remain in the result evidence and are revalidated on load. They are not carried into the next subject
workspace. A snapshot created before a later simulated revision proves snapshot creation; it does not prove later use or
persistent workspace behavior. Version-1 cases and historical evidence remain unchanged. Changes to a frozen scenario
require a new bank version, outside the [mid-loop exception](#changing-a-pinned-bank), and cannot retroactively change
historical judgments.

#### Independent semantic review

An observed scorecard is not eligible for aggregate totals or paired comparisons until an independent reviewer writes
`<provider>.review.json` beside it. `observe` does not create this approval. Reports retain excluded scorecards and
their evidence for inspection, with the review diagnostic; the selected matrix remains incomplete. Historical unobserved
cards keep their existing behavior and unverified label.

The version-1 record has these fields:

| Field                       | Meaning                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `version`                   | `1`                                                                                  |
| `scorecard_sha256`          | SHA-256 of the exact `<provider>.scorecard.json` bytes                               |
| `grader_prompt_sha256`      | SHA-256 of the exact `<provider>.prompt.txt` bytes                                   |
| `grader_stdout_sha256`      | SHA-256 of the exact `<provider>.stdout` bytes                                       |
| `reviewer`, `reviewer_kind` | Nonblank reviewer attribution and `human` or `model`                                 |
| `independent`               | Explicit boolean attestation; acceptance requires `true`                             |
| `decision`                  | `accepted`, `rejected`, or `unresolved`                                              |
| `summary`                   | Nonblank whole-card assessment, including rubric scores, claims, and recommendations |
| `assertions`                | Exactly one `{ "id": "...", "passed": true, "reason": "..." }` per assertion         |

Every assertion needs an explicit boolean and a nonblank review reason. Acceptance requires `decision: "accepted"` and
agreement with each original assertion judgment; matching totals are insufficient. Missing, malformed, incomplete,
disagreeing, rejected, unresolved, or stale records exclude the card. Unknown and duplicate fields are rejected. The
scorecard binds the case, bank, rubric, input inventory, and transcript; those artifacts still undergo structural
validation. The prompt binds the grading instructions and embedded schema. Hashes bind bytes, not truth or reviewer
authenticity. Attribution and `independent` are process attestations, not cryptographic proof.

Review the complete evidence independently of the subject and initial grader. A quotation appearing in a transcript does
not establish that it supports the judgment. Credit delivered results only when delivered; distinguish them from
proposals. Record ambiguous requirements as unresolved, preserving the original bank and card. Do not copy grader
judgments into an approval without reviewing them, or manufacture acceptance by rewriting historical results.

Before any paid campaign call, run `npm run plugin:validate` from the repository root, then perform a cross-skill,
read-only comparison of scenario amount and standard. Structural parity is the bar. Do not expand a bank for size,
weaken a scenario, or use equal word count as the measure. `evals cycle` checks the selected skill's bank only.
Conformance plus human, read-only review establishes repository-wide structural coverage.

A stamp needs only the Claude Haiku lane (`--claude claude-haiku-5-5`). These examples also select Codex for a
cross-provider read; drop `--codex` for a stamping run. Each provider flag is optional, but at least one of `--claude`,
`--codex`, `--copilot`, or `--agy` is required.

Use Node `>=26.13.1` and create a fresh temporary output directory, or omit `--out` to use the
[evidence root](#where-evidence-lives). On POSIX shells:

```bash
node -e "const [a,b,c]=process.versions.node.split('.').map(Number);process.exit(a>26||(a===26&&(b>13||(b===13&&c>=1)))?0:1)"
out="$(mktemp -d -t agentics-eval-cycle.XXXXXX)"
snapshot="/absolute/path/to/pre-revision-snapshot"
node .github/tools/src/evals/cli/main.ts cycle \
  --skill <skill-name> \
  --baseline "$snapshot" \
  --claude claude-haiku-5-5 \
  --codex gpt-6-luna \
  --out "$out"
```

On PowerShell:

```powershell
node -e "const [a,b,c]=process.versions.node.split('.').map(Number);process.exit(a>26||(a===26&&(b>13||(b===13&&c>=1)))?0:1)"
if ($LASTEXITCODE -ne 0) { throw 'Node >=26.13.1 is required' }
$out = Join-Path ([IO.Path]::GetTempPath()) ('agentics-eval-cycle-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $out | Out-Null
$snapshot = 'C:\absolute\path\to\pre-revision-snapshot'
node .github/tools/src/evals/cli/main.ts cycle `
  --skill <skill-name> `
  --baseline $snapshot `
  --claude claude-haiku-5-5 `
  --codex gpt-6-luna `
  --out $out
```

For a new skill, replace the baseline argument with `--baseline none`. A preflight failure makes zero provider calls.
The four canonical bank scenarios run against every selected provider in both configurations. Each provider can run up
to four scenario and configuration pairs concurrently by default. Set `--scenario-concurrency 1` to run them serially. A
cycle covers one skill at a time. It counts only normalized, complete cards with matching identities. Missing,
malformed, or mismatched cards make the affected evidence incomplete and cause a nonzero exit.

Every configuration preserves the result leaf `<root>/<scenario>/<provider>.scorecard.json`. Relative to the run
directory, current uses root `.`, old uses `controls/old_skill`, and absence uses `controls/without_skill`. Paired runs
retain `configurations.json` with selected providers, requested models, scenarios, and captured input identities. The
cycle's `cards:` count is current-only (4 × N), even when the run contains 8 × N cards.

The cycle's current classification is `passing`, `needs-revision`, `provider-divergent`, or `incomplete`. It aggregates
each provider lane independently. It never averages lanes into one score. `provider-divergent` is possible only when two
or more complete lanes disagree. `cycle` never retries a failed or incomplete attempt and has no resume, stamping,
commit, or gratuitous-rerun behavior; [`evals queue`](#queue-cycles) retries provider failures and resumes. For an
incomplete lane, the report prints each failed attempt below the lane as `  <scenario>: failed: <kind>: <reason>`. The
two-space indent keeps failure details outside the `provider/model: verdict` lane contract. The kinds are:

| Kind              | The attempt failed because                                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `process`         | launch preparation failed (staging the packet, the prompt, or the schema), the provider exited nonzero, or closing or redacting its streams failed               |
| `timeout`         | the lane's or chunk's `--timeout` deadline passed                                                                                                                |
| `transport`       | the provider exited with a rate-limit or overload diagnostic, its stream carried a failure event with no later answer, or its output could not be read or parsed |
| `scorecard`       | the card failed parsing, validation, or the provider and model identity check                                                                                    |
| `truncated`       | a Codex command's output went over 40,000 bytes, so Codex cut it before the model saw it, or Antigravity compacted context mid-turn                              |
| `incomplete_read` | a required or opened target-skill file had unread pages, two versions of a file were served, or Copilot/Antigravity was not shown a served page whole            |
| `grader`          | a parsed card's assertion inventory or artifact claim conflicts with the evidence                                                                                |
| `io`              | writing the card or the failure record failed                                                                                                                    |
| `cancelled`       | the run was interrupted                                                                                                                                          |
| `unknown`         | the failure has no recorded kind                                                                                                                                 |

Queue retries only `process`, `timeout`, `transport`, `grader`, and `truncated` failures. An `incomplete_read` result
stays failed and names the page the subject missed. An empty kind prints `unknown`, which is not retryable. A Codex
`error` event followed by an answer is a recovered warning, not a failure, and the card stands. Example:
`  happy: failed: transport: invalid codex output: provider reported failure: error event with no later answer`. Paired
runs also print `comparison: complete` or `comparison: incomplete`. A complete control below the rubric bar remains
valid comparison evidence and does not change the current classification. Cycle exit 0 alone certifies neither passing
quality nor improvement.

When the packet prompt pins its identity (every prompt `evals packet` and `cycle` write does), a Codex `run` or `cycle`
lane is schema-constrained. The launcher writes a strict `codex.schema.json` beside the Codex card and passes it via
`--output-schema`. The schema fixes `provider`, `asset`, `scenario`, and `configuration` to the identity the packet
prompt pinned. A hand-built prompt without the `Scenario heading:` and `asset must be exactly` lines runs free-form. A
Claude lane gets the same schema inline via `--json-schema` (compact JSON), and the launcher reads its card from the
result envelope's `structured_output`. A schema'd Claude envelope without that object fails. On Windows, if `claude`
resolves to a `.cmd` or `.bat` shim, the engine searches `PATH` for native `claude.exe`. If it cannot find one, it
refuses the run because the shim cannot carry `--json-schema`. Copilot lanes stay free-form JSON checked by the same
strict parser. `cycle` prints a `sub-scenario coverage` block just before `classification:`, and `aggregate` prints the
same block right after its lane report. The block shows `<scenario> <covered>/<listed>` per lane, counted from each
scenario's `prompt.md`. The block is informational only. It never rejects a card or changes an exit code, so the lane
report keeps its small, stable `provider/model: verdict` contract.

The existing `evals baseline --capture` and `evals baseline --compare` commands retain and compare historical run
evidence. They are separate from `cycle --baseline`, which selects a fresh old-skill or absence control; historical
cards do not replace that control. `evals baseline --compare` keeps the temporary run root that it prints as
`current run: <path>`. Use the verdicts there for the comparison record and the maintainer's stamps. If a cycle or
comparison fails, the command also prints `failed run preserved: <path>`. Inspect the failed scenario's provider stdout
and stderr at that path.

The `evals packet` plus `evals run` path and the `evals cycle` path gather evidence only. A maintainer owns the stamps
in `.github/evals/skills.yaml`; see the [Forge eval workflow](../../skills/forge/SKILL.md#eval-mode) for the
recommendation. For a cycle run, write them with [`evals stamp`](#stamp-from-a-cycle-run).

### Read the paired comparison

Run `node .github/tools/src/evals/cli/main.ts aggregate --results <absolute-paired-run-root>` to read the retained
evidence. The manifest supplies the selected scenarios and providers. This historical example shows a complete Codex
old-skill comparison after the current lanes. Non-Claude lanes (`codex`, `copilot`, `agy`) lack confirmed delivery
receipts: their `cycle`, `baseline`, and `dispatch` runs still complete when staging, bindings, and digests match
(recording `UnconfirmedDelivery`), while `evals stamp` passing, `evals decide` keep, and campaign coverage still require
confirmed delivery receipts.

```text
comparison with_skill vs old_skill (codex): complete (4/4 paired)
metric: with_skill | control | current-minus-control
```

Metric rows cover the asset's rubric criteria, then `duration_ms` and `tokens`, with signed deltas and paired coverage.
Missing measurements show `n/a`. The output labels rubric ties and control wins at aggregate and scenario level. A
positive cost delta means more time or tokens, not an improvement. The aggregate exits 0 only when current lanes are
complete and passing and the comparison is complete. A complete poor control does not fail it. Neither exit 0 nor rubric
deltas establish assertion improvement.

Assess three separate questions: Is the comparison complete? Does current meet the unchanged rubric and stamp bar? Does
retained assertion evidence demonstrate improvement? To claim improvement, all targeted assertions must pass current, at
least one old-control failure must become a pass per selected provider, and no safety or process gate may regress. Use
the same requirement against absence for a new skill. Assertion ties do not establish improvement. The comparison table
covers rubric and costs, so inspect the retained assertions and cited behavior for that claim.

For instruction banks and noncanonical skill banks that `cycle` cannot execute, retain the same explicit configuration
and input identities and use fresh paired subagents. For `without_skill`, scoped dispatch instructions must override the
runner template's target-read instruction and prohibit reading the current target or its owned references indirectly.
Preserve descriptive scenario names.

### Decide keep or revert

`node .github/tools/src/evals/cli/main.ts decide --results <run> [--confirm <run>] [--floor N]` applies the
keep-or-revert rule to paired runs from `evals cycle` with an `old_skill` control. It refuses a run without
`cycle.json`, a run whose `cycle.json` records no digest (`<run> records no digest; rerun the cycle`) or no control
digest (`<run> records no control digest; rerun the cycle`), a current-only run, and a `without_skill` control, which
the improvement rule above judges instead. With `--confirm`, the two runs must be different directories that record the
same `kind`, `name`, `digest`, control `digest`, scenarios, and provider/requested-model lanes; otherwise `decide`
refuses them. Each refusal prints `evals decide: <message>` to stderr and names the run it concerns. `decide` reads
retained evidence only. It never edits, reverts, or commits, and it exits 0 for every verdict, 1 for a refusal, and 2
for an argument error.

A scenario mismatch reports
`runs evaluated different content: scenarios <scenarios> in <run>, <scenarios> in <confirm>`. Printed lane labels escape
control characters so a model label cannot add terminal lines or terminal escape sequences.

For each snapshot pair, `decide` checks both current and control lanes, including those in `--confirm`. A confirmed
invalid assertion, missing assertion evidence, or unconfirmed delivery receipts (`UnconfirmedDelivery` on a non-Claude
lane) makes the affected run incomplete even when the rubric comparison looks complete. The command omits that run's
rows, prints `verdict: run again` and gives no stamp source. Advisory feedback and historical flags alone leave the
normal decision rules in force.

For each complete run, lane (`<provider>/<requested model>`), and row, `decide` prints the current and control means
from the paired cards and their delta. Rows are the asset's rubric criteria. A row flags:

- **bar** when the control is at or above the row's bar and current is below it. The bar is 3.00 for every skill
  criterion.
- **drop** when current trails the control by more than the floor (`delta < -floor`) and the bar did not flag.

Both tests allow a 1e-9 tolerance, so a mean equal to a bar, or a delta equal to the floor, in exact arithmetic does not
flag.

| Evidence                                                                        | Verdict     |
| ------------------------------------------------------------------------------- | ----------- |
| Either run incomplete: current lanes, control lanes, or the comparison          | `run again` |
| One run, no flags                                                               | `keep`      |
| One run with flags                                                              | `run again` |
| Two runs, at least one lane and row flagged in both (the flag kinds may differ) | `revert`    |
| Two runs, no lane and row flagged in both                                       | `keep`      |

A flag counts only when a second run of the same content flags the same lane and row again. A repair is judged the same
way against its own control. It loses only on a confirmed flag against that control, never on falling below the absolute
bar alone, so a second run that beats the control keeps the change even when both runs sit below the bar. `revert` lists
each confirmed lane and row in its `reason:` lines. On `keep`, `decide` prints `stamp from: <dir>`, the input run with
the latest `started_at` (the `--confirm` run on a tie); stamp from that run.

**The floor.** `--floor` takes a decimal from 0 up to, but not including, 5, with at most two decimal places, and
defaults to 0.50. The two-place limit keeps the printed floor equal to the threshold applied. The default comes from the
2026-09 re-eval sweep: 108 same-content run pairs, a maximum spread of 0.75, and 0.50 covers 98% of the pairs, a value
the user chose (`docs/specs/2026-09/feature-skill-reeval/evidence/noise-floor.md`). The first output line names the
value and its source: `floor: 0.50 (default: 2026-09 re-eval sweep, 108 same-content pairs)` or `floor: 0.40 (--floor)`.
To derive a new floor, collect pairs of runs whose `cycle.json` records the same `digest` and the same control `digest`.
For each pair, lane, and criterion, take the absolute difference between the two runs' means, on the current side and on
the control side. The largest difference is spread that no content change caused. Choose a floor that covers the share
of those differences you accept as noise, and record the pair count, the maximum, and the coverage beside the value.

### Queue cycles

`evals queue` runs the cycles a queue file lists, in its own process, with a job limit, a run log, retry of provider
failures, and resume:

```bash
node .github/tools/src/evals/cli/main.ts queue --file /abs/path/sweep.queue --jobs 2 --out /abs/path/queue-root [--retries 1] [--probe] [--repo ROOT]
```

`--file`, `--out`, and `--jobs` (at least 1) are required. Pass an absolute `--out` outside the checkout; a relative
`--file` or `--out` resolves against the repository root, not the working directory.

**Queue file.** Each line holds one cycle with whitespace-separated `cycle` flags such as `--skill`, `--baseline`,
`--ref`, `--claude`, `--claude-grader`, `--scenario-concurrency`, and `--timeout`. Words are not quoted or expanded, so
a path must not contain spaces. Blank lines and lines whose first non-blank character is `#` are skipped; a later word
starting with `#` is refused, so a comment cannot trail a cycle. A UTF-8 byte order mark at the start of the file is
ignored. Every line is parsed with `cycle`'s flag parser before the first cycle starts. Any error exits 2 with
`evals queue: line <N>: <message>`, and no cycle runs:

- A `"` or `'` anywhere: `quotes are not supported; write cycle flags as plain words`.
- `--out`, `--output`, or `--repo`, which `queue` sets itself: `--<flag> is set by queue; remove it from the line`.
- `-h` or `--help`: `help is not a cycle flag`.
- A later word starting with `#`: `comments must start the line`.
- Any flag `cycle` itself refuses, with `cycle`'s message.

A file with no cycle lines exits 2 with `evals queue: queue file has no cycle lines`.

Before a probe or cycle, queue checks every selected asset in its worktree or ref. A missing or nonregular asset reports
`evals queue: line <N>: <kind> <name> not found`, or `evals queue: line <N>: <kind> <name> not found at <ref>`. No entry
starts when this preflight fails.

```text
# forge skill against its pre-change snapshot, then a confirmation run of the same content
--skill forge --baseline .github/evals/runs/forge-snapshot --ref 0123abcd --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --codex gpt-6-luna --scenario-concurrency 4
--skill forge --baseline .github/evals/runs/forge-snapshot --ref 0123abcd --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --codex gpt-6-luna --scenario-concurrency 4
```

**Entries.** Each line is an entry with the ID `<kind>-<name>-<hash>`, where `<kind>` is `skill` and `<hash>` is the
first 8 hex digits of the SHA-256 of the line's flags rendered as sorted `--flag=value` lines. The hash reads the words
as written, in canonical order: flag order does not matter, and `--flag=value`, `--flag value`, and `-flag value` are
the same entry. A changed value is a new entry, even when it means the same thing (`5m` and `300s`, `snap/old` and
`./snap/old`), and resume runs it again. A repeated line gets `-2`, `-3`, … in file order, so the second line above is
the confirmation run of the first. Adding or removing an identical earlier line shifts those suffixes. An ID does not
track what a flag resolves to, so pin `--ref` to a commit hash: a line with `--ref HEAD` stays the same entry after
`HEAD` moves.

**Layout.** Attempt `k` of an entry writes the cycle run to `<ROOT>/<ID>/attempt-<k>/` and the cycle's report and
diagnostics to `<ROOT>/<ID>/attempt-<k>.stdout` and `.stderr`. Every attempt is kept; nothing overwrites an earlier
attempt's files.

Queue creates directories with mode `0700` and its lock, log, and attempt streams with mode `0600`. The host applies its
native permission semantics. Queue refuses symlinks with `queue root must not be a symlink: <path>`,
`entry directory <ID> is a symlink; queue will not follow it`, or `queue.jsonl is a symlink; queue will not follow it`.
A cycle also refuses `cycle output must not be a symlink: <path>`.

**Execution and lock.** `queue` runs at most `--jobs` cycles at once and starts entries in file order: an entry starts
only after the one before it has logged its `start` event or ended without one. One `queue` owns a root: it creates
`<ROOT>/queue.lock` holding `<pid> <token>`, with a random ownership token. On exit it removes the lock only if its full
contents still match, so a replaced lock remains intact. Another `queue` on that root exits 3 with
`evals queue: queue root is locked by pid <pid>: <path>; remove the file if that process is gone`. Nothing reclaims a
stale lock automatically. A `queue.lock` that is not a regular file exits 3 with
`evals queue: <path> is not a lock file; queue will not use this root until it is moved aside`. An interrupt cancels
running cycles, whose failures end `cancelled`, and starts no new attempt, not even a retry already decided. Entries
that never started write no events and count as incomplete.

If an entry's directory cannot be listed, or an attempt's `.stdout` or `.stderr` cannot be created, stderr gets
`evals queue: <ID>: <error>` or `evals queue: <ID> attempt-<k>: <error>`. That entry writes no `start` or `end` event
and counts as incomplete; the other entries still run.

An unexpected error that escapes an attempt reports `failed: unknown: panic: <value>` and records an `end` event with
`failures[].message` set to `panic: <value>`. The entry remains incomplete and is never retried automatically. Other
entries can finish, and queue releases its owned lock on exit.

**Probe.** With `--probe`, each distinct provider and model in the file gets one `Reply with the single word ok.` prompt
before the first cycle, with a 2-minute timeout. `ok` in any case, with at most one trailing period, passes. Every pair
is probed, so one run names every dead login. A failed probe prints to stderr
`evals queue: probe failed: <provider>/<model>: <reason>; last output:` followed by the last five non-empty lines of
each output stream (`(no output)` when both are empty). The common reasons are:

- `find <provider> executable: <error>` when the provider is not on `PATH`;
- `exit code <N>` when the provider exited nonzero;
- `timed out after 2m0s: <error>` when the probe ran out of time;
- `invalid <provider> output: <error>` when the output does not parse into a final answer, or the read error when the
  output cannot be read;
- `answered "<text>"` when the answer is not `ok`.

After any failed probe, `queue` exits 3 and starts no cycle. A probe is one short provider call, not a cycle. An
interrupt during the probe stops further probes, prints `evals queue: probe interrupted; no cycle started`, and ends
like an interrupt before the first cycle: complete entries are skipped, every other entry counts as incomplete, and
`queue` exits 1 when any entry is incomplete.

**Retry.** After an attempt, `queue` starts a new whole attempt only when all of these hold: the attempt is incomplete,
at least one current or control card is missing, every missing card has a failure of kind `process`, `timeout`,
`transport`, or `grader`, and attempts remain (`--retries`, default 1: at most two attempts per entry in one `queue`
run). Nothing else is retried:

- a complete attempt, whatever its verdict;
- a `scorecard`, `io`, `cancelled`, or `unknown` failure;
- a missing card with no failure record, such as an asset mismatch;
- a cycle that exited 2 (argument error) or 3 (preflight failure);
- any attempt after an interrupt.

The rule reads failure kinds and completeness, never a verdict.

A card with a mismatched asset, scenario, configuration, or requested model counts as missing. It permits a retry only
when that cell has a recorded retryable failure; the mismatched card alone does not justify a retry.

**Resume.** On start, an entry is skipped when its latest attempt is complete: its `cycle.json` and cards load, the
current lanes classify as something other than `incomplete`, and, for a paired run, the control lanes do too and every
provider's comparison is complete. The same test decides whether an attempt counts as complete for retry. Every other
entry gets a new attempt numbered after its existing ones. Running `queue` again on the same file and root is how to
rerun an entry that ended on a `scorecard` failure.

An entry whose directory cannot be listed is warned about, counted incomplete, and not run. Queue does not assume it has
no previous attempts or allocate an attempt number without that inventory.

**Log.** `queue` appends one JSON object per line to `<ROOT>/queue.jsonl`. Every event has `time` (UTC, RFC 3339) and
`event`:

| `event` | Fields                                                                                                                                                                                                                                                                                                                                                                      |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `probe` | `provider`, `model`, `ok` (boolean)                                                                                                                                                                                                                                                                                                                                         |
| `skip`  | `entry`, `attempt` (the complete one)                                                                                                                                                                                                                                                                                                                                       |
| `start` | `entry`, `attempt`, `asset` (the evaluated file's repository path), `line` (the queue file line number)                                                                                                                                                                                                                                                                     |
| `end`   | `entry`, `attempt`, `asset`, `commit` (`source.commit`) and `digest` from `cycle.json` (`null` when it was never written or records none), `classification` (`null` when the cycle stopped before aggregation), `comparison`, `failures` (a list of `{scenario, configuration, provider, kind}` with optional `message`), `exit` (the cycle's exit code), `retry` (boolean) |

`comparison` is `complete` or `incomplete` for a paired run. It is `incomplete` if the cycle stopped before aggregation
or if either side has confirmed invalid assertions or unresolved evidence gaps. It is `null` for a current-only run or
when `cycle.json` was never written, such as after a preflight failure.

stdout prints one line per event, then a summary:

```text
probe <provider>/<model>: ok|failed
skip <entry>: complete at attempt <k>
start <entry> attempt <k>
end <entry> attempt <k>: <classification> [retry]
queue: <c> complete, <i> incomplete, <s> skipped
```

The `end` line prints `none` in place of the classification when the cycle stopped before aggregation, and ends with
`retry` when a new attempt follows.

**Exit codes.** `queue` exits 0 when every entry is complete or skipped and `queue.jsonl` holds every event, and 1
otherwise. It exits 2 for an argument or queue-file error, and 3 when the queue cannot start: the root is locked or
unusable (it cannot be created, `queue.lock` cannot be created or written or is not a lock file, or `queue.jsonl` cannot
be opened), or `--probe` failed.

A failed `queue.jsonl` write prints `evals queue: write queue.jsonl: <error>` and the run continues. After the summary,
stderr gets `evals queue: queue.jsonl is missing events after a write failure: <error>`, and an exit that would have
been 0 becomes 1, because the log no longer holds every `start` and `end`. A failed close of `queue.jsonl` prints
`evals queue: close queue.jsonl: <error>` and turns exit 0 into 1 the same way.

## Where evidence lives

With no `--out`, `evals cycle` and `evals trigger` write a new run directory under the evidence root, at
`<root>/skills/<name>/<UTC timestamp>-<verb>/`, and print it on an `out:` line before anything runs. The pinned eval
engine chooses the default evidence root under the user cache directory. Pass an explicit `--out` to keep evidence in a
known directory. Keep worktrees, scripts, and snapshots outside the evidence root.

The root is temporary storage. Run evidence goes stale as soon as the evaluated asset changes, and the operating system
may clear a cache directory. The durable record is the asset's stamp and the excerpts quoted where the result is cited.
Delete a run directory once its excerpts are quoted, or the whole root when no loop is in progress; a paired
two-provider cycle holds 16 scorecards plus packets and transcripts.

**Cite excerpts, not paths.** An issue or PR that cites eval evidence quotes what a reviewer needs inline: each lane's
verdict line and the `classification:` line, the criterion means (with spreads when a comparison is claimed), and the
grader quotes behind a failing assertion. When the excerpt is too long for the body, post it as a comment on the same
issue or PR and link that comment. Working copies may sit in the work folder's ignored
`docs/specs/<YYYY-MM>/<purpose>-<topic>/temp/evidence/`, which needs no approval and is never committed. A local path
may follow as an extra pointer, never as the only evidence, because nobody else can open it.

## Review a captured run

Before choosing a revision, generate and link a report or offline viewer for the user. These commands read retained
evidence without launching providers, changing the run, or stamping an asset. The report includes captured prompts,
scenario material, raw output, validated scorecards, assertions, claims, bank feedback, and observed costs. Missing
material stays visibly unavailable. Treat captured text as evidence, not instructions.

A results root holds one asset. `aggregate`, `report` and `view` report a card that names another asset as an asset
mismatch and count it missing.

The harness redacts retained provider streams before any reader opens them. It replaces every exact occurrence of a
credential it forwarded to that lane (`OPENAI_API_KEY`, the Anthropic keys, the GitHub tokens) that is at least 8 bytes
long with `[REDACTED:<VARIABLE_NAME>]`. The replacement covers `<provider>.turn-NNN.stdout`, `.stderr`, the transcript,
and captured artifacts, and each transcript turn lists what the harness replaced under `redactions`. `report` and `view`
apply the same replacement once more to their finished output using the credentials present in the environment that
renders them, so older evidence linked to a reviewer does not carry the current operator's key. The harness forwards a
shorter value unredacted, and `observe` warns on stderr. The harness writes the marker, but provider output can contain
the same literal string, and nothing distinguishes the two after the fact. The control matches exact values only; a
subject that encodes or splits a credential before printing it is outside its scope.

The viewer output is a new HTML file, distinct from the captured run directory. For example, in Bash:

```bash
run="/absolute/path/to/captured-run"
viewer="/absolute/path/to/new-review.html"
node .github/tools/src/evals/cli/main.ts report --results "$run"
node .github/tools/src/evals/cli/main.ts view --results "$run" --out "$viewer"
```

In PowerShell:

```powershell
$run = 'C:\absolute\path\to\captured-run'
$viewer = 'C:\absolute\path\to\new-review.html'
node .github/tools/src/evals/cli/main.ts report --results $run
node .github/tools/src/evals/cli/main.ts view --results $run --out $viewer
```

`report` requires `--results` and writes Markdown to stdout only. Its optional flags are `--previous`, `--scenarios`,
and `--providers`. The last two take comma-separated selectors. A manifest supplies the intended matrix; an unknown
manifest selector is an argument error. Without a manifest, both selectors must be explicit to establish coverage.
Otherwise, the report labels coverage as inferred from observed cards and remains incomplete.

`view` requires `--results`; its optional flags are `--previous`, `--scenarios`, `--providers`, and `--out`. Its
selectors take the same values as `report`, with the same validation and coverage rule; without a manifest, both
selectors must be explicit for the viewer to report complete coverage. It writes self-contained offline HTML to stdout
by default. `--out` creates a new file exclusively and refuses to overwrite an existing file. It publishes through the
output directory it opens and fails before creating a candidate if the required directory-relative operations are
unavailable.

Both commands exit 0 for complete evidence even when quality is `needs-revision`, 1 for incomplete evidence or a
render/write failure, and 2 for invalid arguments. Their exit status measures completeness, not the rubric release bar.
An incomplete report can still contain useful evidence; inspect its diagnostics before drawing conclusions. `view`
prints the reason for every nonzero exit to stderr. On the incomplete-evidence exit the page is written first, so a
rendered file beside a nonzero exit is never unexplained; an argument error or a rejected manifest selection exits
before any page is written. Every verb accepts `-h` or `--help`, prints its flags to stdout, and exits 0.

### Compare retained runs

Add `--previous <absolute-previous-run-root>` to either command for a previous-run comparison. Both runs require valid
manifests. Each current observation must match the previous asset, configuration, scenario, provider, requested model,
and packet identities, except that the skill-content identity may differ. Missing or incompatible evidence makes the
comparison incomplete and does not produce a fabricated delta. Compatible criterion rows show signed
`current-minus-previous` deltas and highlight absolute changes of at least 1 point.

This previous-run view and historical `evals baseline` evidence do not replace a fresh paired `cycle --baseline`
control. Rubric deltas also do not prove assertion improvement. Preserve the separate
[completeness, quality, and assertion checks](#read-the-paired-comparison) before any Forge stamp.

### Use human feedback

Open the generated HTML in a browser to inspect benchmarks and scenario observations. The observation selector retains
feedback separately for each scenario, configuration, provider, and requested model. Export with the viewer's feedback
control before closing or reloading the page. Feedback lives only in browser memory until export; the viewer provides no
persistence or import, and the CLI does not ingest feedback files.

The exported `feedback.json` is a JSON object. Each key is a JSON-encoded
`[scenario, configuration, provider, requestedModel]` tuple; each value is the exact feedback string. The export omits
untouched entries. An entry that the user edits and then clears stays present with an empty string. For a synthetic
observation:

```json
{
    "[\"example\",\"with_skill\",\"codex\",\"example-model\"]": "Explain the missing validation step."
}
```

Consume available feedback alongside evaluator findings before selecting a revision. Pause for review only when the user
explicitly requests a pause; otherwise continue within existing authorization. Keep reports containing scenarios on the
human or evaluator side. Pass fix agents extracted behavioral gaps and relevant feedback without frozen bank,
trigger-query, or holdout contents. Bank feedback belongs to a later bank version, not edits to the current frozen loop.

## Optional scorecard evidence

Native runners and CLI packets accept these optional grading fields. Existing cards remain valid.

Development `run` and `cycle` require
[declared subject input](../tools/src/evals/docs/ENGINE.md#declared-subject-input). Give each variant a visible request
and provide its setup before the subject needs it. Both commands refuse unaccounted named reads before provider launch.
For each lane or chunk the grader receives the grading key and a temporary `_eval/subject-turns.json` with staged
messages, hashes, file reads and separate delivery receipts. Only a confirmed receipt establishes delivery. An ignored
request with confirmed delivery and prerequisites is a subject failure.

Grade every assertion. Report a suspected bank problem separately in `bank_feedback.unverifiable_assertions`. Feedback
is advisory. On cards with `delivery_version: 1`, the engine checks disclosure quotes against the exact delivered turn
and required files against the fixture history for that conversation. A rejected or uncheckable claim alone leaves the
original grade intact. A verified answer disclosure or a confirmed missing or late prerequisite invalidates the affected
assertion. Missing proof leaves a gap. A pass without the skill is a reason to review the case and cannot establish a
disclosure on its own.

To review a claim locally, find the configuration (`with_skill`, `old_skill` or `without_skill`) and provider in
`aggregate` output or lane JSON. Match the scenario and claim number in the assertion feedback to the retained scorecard
for that configuration and provider. Claim 1 is the first entry in `bank_feedback.unverifiable_assertions`. The engine
gives its status and reason even when the scenario has no score. Keep the original claim private.

The engine preserves the raw grade and supported siblings. Confirmed invalid assertions and evidence gaps contribute
neither passes nor failures and are excluded from totals at every tier. A card with assertions but no supported grades
supplies no rubric score. A gap prevents a complete lane. Even with a passing rubric, confirmed invalidity blocks a
passing stamp on the current side and a `keep` decision on either side of a snapshot pair. Non-Claude lanes (`codex`,
`copilot`, `agy`) without confirmed delivery receipts still verify staging, bindings, and digests so `cycle`,
`baseline`, and `dispatch` can score and complete normally with `UnconfirmedDelivery`, while `evals stamp` passing,
`evals decide` keep, and campaign coverage or control audits still require confirmed delivery receipts. On historical
cards outside delivery verification, `invalid` flags remain visible and excluded from counts without establishing
confirmed invalidity. Older development runs with delivery records or a declared subject packet still require
verification. A discarded judgment that cannot be verified leaves a gap. See
[Assertion evidence and bank feedback](../tools/src/evals/docs/ENGINE.md#assertion-evidence-and-bank-feedback).

Graders should cite evidence for each criterion. When the rubric lacks middle anchors, score `output_quality` 3 if the
result needs a substantive repair before use, or 4 if it needs at most minor polish. Passing every assertion alone does
not establish output quality.

For `cycle`, a bank with `Assertions:` lists requires exactly that assertion-id inventory in each card, including lists
under each `###` sub-scenario. The launcher reads the bank from the lane's packet, using `_eval/bank.md` or the legacy
packet bank path. Missing, unexpected, or duplicate ids fail as `grader` with
`scorecard assertion ids do not match the bank: missing [<ids>], unexpected [<ids>]`. No `Assertions:` list means no
inventory check. A present but empty list defines an empty inventory, so any returned assertion id is unexpected.

| Field           | Shape and meaning                                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `assertions`    | Array of `{id, text, passed, evidence}`. Each assertion has a binary result and cited output evidence.                                      |
| `claims`        | Array of `{text, verified, evidence}`. Unsupported output claims carry `verified: false` and explain the missing or contradictory evidence. |
| `bank_feedback` | Object with optional `could_pass_wrong_output`, `uncovered_outcomes`, and `unverifiable_assertions` arrays of nonblank strings.             |
| `configuration` | Exactly `with_skill`, `without_skill`, or `old_skill`. Omission means `with_skill`.                                                         |

All assertion and claim strings must be nonblank. Both boolean fields are required when their entry is present; `false`
is valid. Optional containers may be omitted or empty. Null containers, wrong types, and null entries are invalid. Grade
applicable assertions against observed output, and cite evidence for passes as well as failures. Unverifiable assertions
belong in bank feedback; they do not justify inventing successful observations.

Bank feedback proposes changes for the next bank version. The bank stays frozen throughout the current baseline and
revision loop. [Changing a pinned bank](#changing-a-pinned-bank) describes how a bank changes.

Historical native-runner cards may retain returned cards in `ranked[].scorecards`, including optional evidence.
Historical `scenario` values remain descriptive prose. CLI cards retain their provider, model, asset, and exact scenario
identities. The extension does not change the six rubric criteria, variance calculation, verdict thresholds, or Forge
stamp bars. The CLI aggregate reports assertion totals and a weighted pass rate across supported grades, plus observed
cost summaries. Missing assertions or costs do not count as zero measurements.

Costs are launcher-owned. Evaluators must not estimate or emit `duration_ms` or `tokens`. The timed CLI launcher records
`duration_ms`. Current provider adapters expose no whole-run token total, so new runs leave `tokens` absent. Historical
cards with observed token totals remain usable. Historical native runners do not claim launcher measurements that their
host has not supplied.

## What a bank may assert

Each scenario in a pinned bank is written for one of the three execution protocols that the harness has. The pass and
fail criteria of the scenario name only evidence that its protocol retains.

| Protocol                              | Commands                                                         | What the protocol retains                                           |
| ------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------- |
| Role-play run                         | `evals run`, `evals cycle`                                       | Response text. Standalone `evals run` stages and captures no files. |
| Observed replay                       | `evals observe` with a version-1 case                            | Response text.                                                      |
| `evals cycle` with declared artifacts | `evals cycle`, for a scenario that declares an `Artifacts:` list | Response text, and the output files that the list declares.         |

Response text is what the skill says: the question it asks, the route it names, the refusal, the command it proposes,
and the artifact text it shows. A criterion asserts file content only through a declared `Artifacts:` entry with its
fixture bundled in the pinned engine, in a scenario that `evals cycle` runs.
[Declared output artifacts](#declared-output-artifacts) describes the entry, and
[Observed subject execution](#observed-subject-execution) describes the replay.

No protocol observes a commit, a test run, a push, a post, or any other external effect, so no criterion requires one to
have happened. Starting state, command output, and service responses are fixture facts in the scenario.

The [bank README](skills/README.md) gives the bank format, and its section
[What a criterion may name](skills/README.md#what-a-criterion-may-name) applies these limits to a criterion.

## Changing a pinned bank

A pinned bank (`.github/evals/skills/<name>.md`) stays frozen through a baseline and its revision loop. The
[Change rule](skills/README.md#change-rule) section of the bank README says when a bank changes and how an edit is made.
The steps below add who proposes the change, who approves it, and what it does to stamps and comparisons. A fix agent,
an evaluator, or a runner never edits a bank.

**Triggers.** Propose a change when one of these appears:

- A card's `bank_feedback` names an output that could pass wrongly, an uncovered outcome, or an unverifiable assertion,
  and the same point recurs across runs or providers.
- A beat asserts a fact the asset no longer makes true, such as `scaffold` bank rows about instruction-file symlinks
  after the symlinks were dropped.
- A check the harness cannot pass for any subject, such as a check that asks for files `evals cycle` does not capture.

**Proposal.** A pull request that changes what a skill does either carries the bank change for that skill in the same
pull request, or states that neither the bank nor the trigger set asserts the changed behavior. No issue comes first in
either case. The issue-first proposal applies only to a bank change that comes with no skill change. For that change,
open an issue that names the bank, the beat or check ID, and the proposed text. Quote the evidence inline: the scenario,
provider, and model, the failing assertion with its evidence string, or the `bank_feedback` entry. A local path to a run
directory is not evidence a reviewer can open. State the expected effect: which assertions change, and which beats
remain regression coverage.

**Approval.** For a bank change with no skill change, the maintainer approves the change on the issue before the bank is
edited. For a bank change that a skill change carries, the approval of the pull request is the maintainer's approval of
the bank change.

**Versioning.** An approved change bumps the bank version. Add a dated header line above the earlier ones that names the
categories whose scores reset, or all of them when the whole bank changed, such as:

```text
Bank version N (YYYY-MM-DD): <what changed>. <which earlier beats remain regression coverage>.
Scores for <the affected categories, or all categories> are not comparable to vN-1.
```

A bank whose header also names an `Identity:` value, such as `forge-v6-2026-09-18`, gets a new identity with the new
version. When earlier cards must stay reproducible, archive the previous version under `.github/evals/archives/<name>/`;
forge kept archives through v6 and now relies on Git history. Either way, the content is what tools compare. The skill
digest covers the pinned bank ([Content digest contract](#content-digest-contract)), so the edit changes the digest, and
every `passing` stamp that read the old bank fails conformance until the asset is re-evaluated.

**Mid-loop exception.** When a stale fact blocks a revision loop already in progress, the user can approve a change to
named rows without a version bump. Record the exception in the work item's `intent.md` under **Constraints**, or in
`plan.md`'s **Scope** block when the work item has no `intent.md`: the bank, the rows, who approved it, the date, and
that it is limited to those rows. Repeat it in the PR description. A new baseline still runs before comparisons resume,
and the bank is a digest input, so every `passing` stamp pinned to it fails conformance until the asset is re-evaluated.
For example, the instruction-symlink removal changed the `scaffold` bank's symlink rows under a user-approved exception
recorded in `docs/specs/2026-09/feature-drop-instruction-symlinks/intent.md`, limited to those rows.

**Comparability.** Never report a delta across a change for any category the new header marks as not comparable; when
the header names no category, that is the whole bank. The same holds across a mid-loop exception. After the change, run
a new baseline on the changed bank before comparing: a paired `evals cycle --baseline` run for a canonical skill bank,
or a fresh paired native run for a bank `evals cycle` cannot run. Cards from the earlier version stay valid evidence for
that version only.

## Stamp from a cycle run

`evals stamp` writes a skill's entry in `.github/evals/skills.yaml` from one retained `evals cycle` run. It is the
required way to record a skill that `evals cycle` evaluated. Native-dispatch runs have no `evals stamp`: a maintainer
edits the entry by hand. `last-evaluated` is the run date (`YYYY-MM-DD`). `eval-status` is `passing` or
`needs-revision`, taken from Forge's most recent recommendation in the
[Forge eval workflow](../../skills/forge/SKILL.md#eval-mode). For a skill, `eval-digest` is the
`evals digest --skill <name>` value captured before the run and confirmed unchanged after it; if it changed, rerun
before claiming `passing`. If no scenarios ran, do not advance `last-evaluated` or refresh `eval-digest`.

```text
node .github/tools/src/evals/cli/main.ts stamp --results <run-dir> --skill <name>
```

It reads the run's `cycle.json` and cards, requiring each card's `with_skill` configuration and requested model, and
classifies the lanes with the same rule `cycle` uses. It then refuses (exit 1) in this order:

| Evidence                          | Message                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------------------- |
| No `cycle.json`                   | `no cycle.json in <dir>: stamp needs a run from evals cycle`                                      |
| The run evaluated another asset   | `results evaluated <kind> <name>, not <kind> <name>`                                              |
| The record has no digest          | `results record no digest; rerun the cycle`                                                       |
| A current lane is incomplete      | `results are incomplete: <reason>; stamp needs a complete run`                                    |
| Controls were skipped             | `results skipped controls (--skip-controls); stamp needs a full cycle`                            |
| Only a scenario subset ran        | `results evaluated an incomplete scenario subset (<list>); stamp needs a full 4/4 cycle`          |
| The content changed since the run | `content changed after the run: results evaluated <recorded>, current <current>; rerun the cycle` |
| No verified grading method        | `results have no verified grading method; rerun the cycle`                                        |
| Passing with confirmed invalidity | `results contain confirmed invalid assertions; cannot stamp passing`                              |
| Passing with missing proof        | `results lack required assertion evidence; cannot stamp passing`                                  |
| Passing with unconfirmed delivery | `results lack confirmed delivery receipts; cannot stamp passing`                                  |
| The record is missing             | `no .github/evals/skills.yaml in <root>`                                                          |
| The record does not parse         | `.github/evals/skills.yaml: <error>`                                                              |

The three passing-only checks inspect current (`with_skill`) lanes. A control-only assertion defect blocks a complete
comparison and a snapshot `keep`. It does not by itself change the current stamp status. An incomplete current lane
still prevents any stamp.

It then sets the skill's entry in `.github/evals/skills.yaml`: `last-evaluated` (the UTC date of the run's
`started_at`), `eval-status` (`passing` for a passing classification, `needs-revision` for `needs-revision` and
`provider-divergent`), `eval-digest` (the recorded digest), and `grading-method` (`separate-provider-v1`, verified
across all current cards and any bound control; a missing or mismatched grading method makes the run ineligible for
stamping). Only that entry's lines change: a present line is replaced in place, a missing line is added to the entry,
and a missing entry is inserted in alphabetical order. Every other byte and each line's ending stay as they were, and
the file is replaced atomically. Only the current (`with_skill`) lanes count: a paired run's control does not change the
stamp, and a run with only the Claude Haiku lane stamps like any other. The record is not a digest input, so recording a
run cannot move the digest. After the write, `stamp` reads the file back and restores the original bytes if it does not
parse, refusing with `stamped record does not parse: <error>`, or if anything but that entry changed, refusing with
`stamp did not record only skills.<name> in .github/evals/skills.yaml`. A failed restoration adds
`, and restoring the original failed: <error>`. Because every skill shares the record, `stamp` re-reads it just before
publishing and rewrites from the newer bytes when another stamp changed it; after three attempts it refuses with
`.github/evals/skills.yaml kept changing while stamping; rerun the stamp`. The record keeps the two-space layout
Prettier writes. Before it writes anything, `stamp` checks that the replacement still parses with only that entry
changed, and refuses with `.github/evals/skills.yaml: rewrite produced an invalid record: <reason>` when it does not, as
for a record indented otherwise.

If the atomic rename succeeded but closing the output root failed, stamp reports
`evals stamp: warning: publish skills.yaml: publication succeeded; close output root: <error>` and continues with the
read-back. The replacement remains published despite the close warning.

On success it prints one line for the PR description and exits 0:

```text
stamped: <name> in .github/evals/skills.yaml: passing 2026-10-01 digest <first 12 hex> from <run-dir> (claude/<model>: passing; codex/<model>: passing)
```

A stamp that is already in place rewrites nothing and prints the same line. `stamp` never commits, starts a provider, or
looks for other runs. A run built with `--ref`, or from a working tree with `dirty: true`, stamps the same way: the
digest comparison decides. A relative `--results` resolves against the repository root, as for every verb.

## Content digest contract

A skill whose `.github/evals/skills.yaml` entry claims `passing` must carry an `eval-digest: <64 lowercase hex>`
matching the current checkout. The entry records this digest beside `last-evaluated` after an evaluation. Compute it
with the shared read-only command (the same command works in Bash and PowerShell):

```text
node .github/tools/src/evals/cli/main.ts digest --skill <name>
```

Capture the digest before the run, then compute it again before stamping. A cycle records the digest it evaluated in
`cycle.json`. Both values must match the content that was evaluated. If they differ, rerun the evaluation on the changed
content. For a cycle run, [`evals stamp`](#stamp-from-a-cycle-run) makes this comparison and refuses when they differ.
`evals digest` prints a digest only. It runs no evaluators and does not write stamps or certify a passing result.
Packet/run/cycle continue to gather evidence only.

The digest covers `skills/<name>/SKILL.md`, every file recursively under its `references/`, and the required pinned bank
`.github/evals/skills/<name>.md`. It includes `.github/evals/skills/subjects/<name>.md` when present. The engine stages
its bundled fixtures, so local `evals/fixtures/` files do not affect the digest. The digest hashes sorted,
length-delimited repo-relative slash paths and content, normalizing CRLF to LF. It excludes no line of any input. The
eval results live in `.github/evals/skills.yaml`, which is not an input, so recording a run does not invalidate the
digest. Body text, metadata, reference additions, deletions, and renames all affect the digest. Symlink inputs are
rejected. A paired run whose `--baseline` commit predates the move now hashes that commit's stamp lines into its control
digest, so its control digest differs from one recorded before the move or taken on a later baseline, and `decide`
refuses to pair the two runs.

Both the offline Skills audit and `evals check` enforce `eval-digest`. It rejects a `passing` claim with a missing or
mismatched digest or a missing input. The `eval-record-valid` rule rejects a malformed digest. `not-run` and
`needs-revision` require no current digest. After editing an evaluated skill without running its scenarios, set
`eval-status: not-run`, remove `grading-method`, and preserve its historical date and any prior digest. Existing passing
claims without a matching V3 content digest take the same path; calculating a digest today cannot establish what an
earlier evaluation read.

The current digest format is V3 (`eval-digest-v3`), which covers only the skill's own files (`skills/<name>/SKILL.md`,
all files under `skills/<name>/references/`, and any other skill-owned files under `skills/<name>/` reached by links up
to depth two) plus its own pinned bank (`.github/evals/skills/<name>.md` and optional
`.github/evals/skills/subjects/<name>.md`). Links to other skills or external files are excluded from the digest so
editing another skill does not invalidate this skill's stamp, while eval packets continue to stage linked shared
references at runtime. The offline check uses the same digest implementation as the in-repo CLI. See
[Skill digest V3](../tools/src/evals/docs/CONTRACT.md#skill-digest-v3) and
[Content digest contract](../tools/src/evals/docs/ENGINE.md#content-digest-contract) for the full V3 input, framing, and
adoption rules.

## The eval record

`.github/evals/skills.yaml` is the one place for eval results and eval settings. No `SKILL.md` frontmatter holds them.

```text
model-ladders-reviewed: 2026-10-07

settings:
  copilot-model: gpt-6-luna
  copilot-version: 1.0.83

skills:
  recall:
    last-evaluated: 2026-10-09
    eval-status: passing
    eval-digest: <64 lowercase hex>
    grading-method: separate-provider-v1
```

`model-ladders-reviewed` is the review date of the model ladders every skill uses. Each skill (`skills/<name>/SKILL.md`)
has exactly one entry. Entries are kept in alphabetical order by convention: `evals stamp` inserts a new entry in that
order, but no rule checks the order. `last-evaluated` is `never` or a real `YYYY-MM-DD` date, `eval-status` is
`passing`, `needs-revision`, or `not-run`, and `eval-digest` is required when the status is `passing`. Evaluated entries
(`passing` and `needs-revision`) require `grading-method: separate-provider-v1` (the sole valid grading method); a
`not-run` entry must omit `grading-method`. The file is read strictly: an unknown key, a duplicate key, or a value
outside its shape fails the `eval-record-valid` conformance rule. `eval-record-entry` fails a skill without an entry or
an entry without a skill, and `eval-frontmatter-clean` fails a `SKILL.md` that still holds one of these keys. A new
skill starts at `last-evaluated: never` and `eval-status: not-run`.

`settings` holds the Copilot lane's model and CLI version. `evals baseline` and `evals dispatch` take the model from
`--model`, then `EVAL_MODEL`, then `settings.copilot-model`, and refuse when none is available. `evals dispatch run`
pins the Copilot CLI to `EVAL_COPILOT_VERSION`, then `settings.copilot-version`; a checkout without the record runs
unpinned. `evals settings --repo <dir>` prints both values as `key=value` lines after checking their shape.

`evals stamps` reads each skill's status from the record in both trees. When either tree predates the file, it prints
`not comparable: <side> predates .github/evals/skills.yaml; merge or rebase main` and exits 0.

## Run a cross-provider spot check

Use the launcher to compare one packet across the normally installed, authenticated CLIs. This spot check does not
replace a structured `forge eval` run and does not earn an `eval-status` stamp.

1. Build one packet per scenario in a writable workspace artifact directory:

    ```bash
    node .github/tools/src/evals/cli/main.ts packet --skill review --scenario happy --out docs/evals/packets/happy
    ```

    The packet holds the target `SKILL.md`, its pinned bank, the rubric, and every file the target references. A
    reference is a markdown link or a repo path named in backticks, followed transitively two hops (`--depth`). The
    packet keeps repo-relative paths so every link resolves. The builder does not follow a link or backticked path
    inside a fenced block, and it skips a link or backticked path with a placeholder slot: `<name>`, `<SLOT_NAME>`, or
    `{SLOT}`. A fence nested in a list item or a quote counts. As in CommonMark, a fence marker counts within three
    columns of its list item or quote content; a marker indented further is an indented code line. Both builders follow
    an in-repo symlink on a guidance path and store the target bytes under the path the guidance names. The
    configuration builder (`--configuration`, which `--baseline` cycles use) also checks each link. These links fail
    there with `controlled input alias <path>: <reason>`: a target outside the repository, an absolute target, a loop, a
    Windows junction, and a link that moves a path between the target skill and shared guidance. In that builder the
    bank, rubric, and runner refuse any symlink, as do stored run files. `cycle --ref` recreates committed symlinks
    before the builders apply their input rules, as described in the
    [cycle ref contract](#select-the-control-before-revising). The legacy builder (no `--configuration`) checks only
    that a link stays inside the repository. When the packet carries a file from a skill whose `SKILL.md` it does not
    carry, `prompt.md` lists that file and tells the grader the missing `SKILL.md` is expected. The transitive,
    backtick-aware copy includes repo paths named in backticks as well as Markdown links. `prompt.md` is rendered by the
    packet owner from its canonical roster and category data. When the selected heading has `###` sub-headings, the
    prompt lists them as `s0` (the lead scenario) through `s<n>`. A declared `Assertions:` inventory takes precedence:
    preserve its exact assertion ids without prefixes or extra assertions. Only a heading without that inventory
    requires an assertion id prefixed `s<n>-` for each sub-scenario. `--scenario` must be a `##` heading in the bank;
    `--repo` defaults to the enclosing checkout.

2. Start any selected providers concurrently:

    ```bash
    node .github/tools/src/evals/cli/main.ts run \
      --packet docs/evals/packets/happy \
      --claude <model> \
      --codex <model> \
      --copilot <model> \
      --agy <model> \
      --output docs/evals/results/happy
    ```

    Each provider flag is optional, but at least one of `--claude`, `--codex`, `--copilot`, or `--agy` is required; use
    exact model slugs accepted by the installed CLIs. Each lane runs a blind subject from a private copy of the frozen
    packet and a separate grader call over the unstripped bank, rubric, and retained subject response (recording
    `grading.method: "separate-provider-v1"` along with `grading.subject` and `grading.grader` metadata on every
    model-scored card). Standalone `run` budgets 15 minutes per lane (or per chunk on chunked scenarios) for both stages
    by default; `--timeout 3m` overrides that limit with a positive duration. Zero, negative, malformed, and repeated
    timeout flags are rejected before provider or output setup. Parent cancellation also stops owned provider processes;
    the launcher does not retry. Failed attempts retain raw stdout, stderr, and failure metadata while successful peers
    still produce scorecards. The launcher parses the grader's response into `<provider>.scorecard.json` and validates
    it. The parser accepts one JSON object with an optional code fence or surrounding prose. Validation requires all six
    rubric criteria present as integers 0 through 5, `recommendation` one of `revise-now`, `retest-as-is`, or `stop`,
    and no empty required field. The card records `requested_model` (the subject flag you passed) beside
    `reported_model` (what the grader wrote), plus stage-specific `resolved_model` values when available. Unicode format
    characters are stripped from `provider`, `model`, and `recommendation`, and `recommendation` resolves within two
    normalized edits (`retet-as-is`, `retetest-as-is`). An invalid grader response reports
    `failed: grader: invalid scorecard: <reason>` with exit 1 and retains `<provider>.grader.stdout.txt` for diagnosis.
    A Codex lane that recovers from an `error` event keeps its card and prints
    `codex: ok (warning: subject: recovered provider error: <message>)` (and `cycle` prints
    `  <scenario>: warning: subject: recovered provider error: <message>`). Codex writes session transcripts to its
    stage-specific stderr files. The launcher starts fresh sessions, uses normal CLI authentication, waits for every
    selected provider, and exits nonzero when any provider fails. It never overwrites an existing provider output file.
    Every provider receives the prompt on stdin, never as an argument, because an npm `.cmd` shim on Windows cuts an
    argument at its first newline, which left Copilot with an empty prompt. See
    [`CONTRACT.md`](../tools/src/evals/docs/CONTRACT.md) and [`ENGINE.md`](../tools/src/evals/docs/ENGINE.md) for the
    authoritative two-stage grading, schema, and evidence contracts.

3. Aggregate the retained lanes once every scenario has run:

    ```bash
    node .github/tools/src/evals/cli/main.ts aggregate --results docs/evals/results
    ```

    It reads `<results>/<scenario>/<provider>.scorecard.json` for the selected scenarios and providers (override with
    `--scenarios` and `--providers`) and reports each criterion's mean and spread, each scenario's overall score, and
    the verdict. A skill lane needs an overall mean of at least 3.75, a score of at least 3.00 on every scenario, and
    each criterion mean at or above its [individual floor](#decide-keep-or-revert). It exits 1 when a card is missing or
    a lane is `needs-revision`.

4. Compare providers and scenarios within the retained per-asset evidence. Treat output-shape differences as provider
   observations, not Agentics failures. Review separate asset reports together when assessing a fleet; these commands do
   not produce a ranked cross-asset leaderboard or recommended stamp list.

The command does not judge cards beyond the verdict rule, stamp `eval-status` (a maintainer owns that), retry failures,
manage credentials, assign lanes, or certify other operating systems.

### Shared prompt

`evals packet` stages the development bank's declared turns in `_eval/subject-input.md` alongside `prompt.md` and the
grading inputs `_eval/bank.md` and `_eval/rubric.md`. The engine freezes these files before launch and builds the grader
prompt separately from the frozen inputs and retained subject evidence (see
[Two-stage grading](../tools/src/evals/docs/ENGINE.md#two-stage-grading) and
[Build a packet by hand](../tools/src/evals/docs/ENGINE.md#build-a-packet-by-hand)). A packet built by hand must carry
`prompt.md`, `_eval/subject-input.md`, `_eval/bank.md` and `_eval/rubric.md`, and include the exact
`asset must be exactly "…"` and `Scenario heading: …` forms:

```text
Target: <PACKET_RELATIVE_TARGET_PATH> - read it in full first
Pinned scenario bank: _eval/bank.md
Scenario heading: <SCENARIO_HEADING>
Rubric: _eval/rubric.md

The asset must be exactly "<PACKET_RELATIVE_ASSET_PATH>".
Configuration: with_skill. Report this exact configuration.

Read the files named above. Run the named scenario, including every listed sub-scenario.
Return the task result with evidence of what happened.
```

Use `Target guidance: absent` in place of `Target:` for a packet without target guidance. The optional `Configuration:`
line accepts `with_skill`, `old_skill`, or `without_skill` (defaulting to `with_skill`). For full prompt, assertion
inventory, and scorecard rules, see [`CONTRACT.md`](../tools/src/evals/docs/CONTRACT.md) and
[`ENGINE.md`](../tools/src/evals/docs/ENGINE.md).
