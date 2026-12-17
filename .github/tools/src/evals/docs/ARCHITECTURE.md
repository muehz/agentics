[Home](../README.md) > Architecture

# evals: architecture

## Overview

The eval engine is one TypeScript command-line program, `.github/tools/src/evals/cli/main.ts`, that Node runs from
source with no build step as a module of the `.github/tools` npm workspace. Agentics runs it directly at the current
commit against an Agentics checkout. The engine reads that checkout's skills, banks and eval record, starts provider
CLIs (`claude`, `codex`, `copilot`, `agy`) as eval subjects and graders, and writes evidence to an output directory.
What Agentics relies on is in [`CONTRACT.md`](CONTRACT.md); each verb is documented in [`ENGINE.md`](ENGINE.md). This
page maps the modules under `.github/tools/src/evals/`.

## Component diagram

Arrows point from a layer to the layers it imports.

```mermaid
flowchart TD
    cli["cli: main.ts, registry, verbs/*"]
    exec["Execution: cycle, run, observation, provider, reader, workspace,<br/>trigger, dispatch, queue, baseline, report"]
    data["Data and records: record, digest, bank, evidence, packet,<br/>results, runs, rules, metadata, quality"]
    io["Platform and I/O: repo, storage, process, flags,<br/>progress, fence, gittree"]
    platform["platform: filesystems and native Windows queries"]
    encoding["encoding: JSON, text, bytes and time"]
    test["Test only: compare, testing"]

    cli --> exec --> data --> io
    cli --> data
    exec --> io
    io --> platform --> encoding
    data --> encoding
    test -.-> data
    test -.-> io
```

## Key components

### cli

`cli/registry.ts` maps each verb to a lazy `import("./verbs/<verb>.ts")`, and every verb module exports `run(argv, io)`.
`main.ts` exits 2 on usage errors and an unknown verb, prints `evals: <message>` and exits 1 when a verb throws, and
treats a first argument that starts with `-` as the `run` verb. I/O is injected through `cli/io.ts`, so tests drive
verbs with a fake.

### Execution

- **provider** builds each lane's argv and environment, with the secret allowlist, staging, stdin and redaction, and
  runs the provider CLI through `process`.
- **reader** (`reader/`) is the packet reader: an MCP server that a reader lane's provider CLI starts as a `node`
  process from the MCP config or `-c` arguments `provider` builds, serving the staged packet in pages, plus the checks
  that read its log afterwards (coverage of the required set, and Copilot's delivery check against the lane's stdout).
- **workspace** (`workspace/`) stages opt-in disposable temporary git repositories outside the host checkout for
  tool-heavy skills, captures bounded post-run git status/diff/log/untracked/snapshot evidence, and evaluates
  deterministic post-run assertions before cleanup.
- **observation**, **run** and **cycle** run one subject, one provider run, and the full eval cycle (preflight, source,
  packets, inventory, digest). These three import each other.
- **trigger**, **dispatch**, **queue**, **baseline** and **report** are built on `cycle` and `runs`: trigger evals,
  fleet dispatch, the attempt queue, baseline comparison, and Markdown and HTML reports.

### Data and records

- **record** reads and writes the Agentics eval record, `.github/evals/skills.yaml`. **digest** computes skill digests.
- **packet** builds eval packets from a skill and its bank. **evidence** defines the evidence schema and stream.
- **results** grades scorecards and aggregates them. **runs** reads run manifests and retained packets.
- **rules** holds the `check` conformance rules. **metadata** backs `stamp`, `stamps` and `proof`.
- **quality** reads explicit offline suites independently of checkout discovery, providers and scorecards.
  `quality/input.ts` bounds and hashes exact file bytes. `quality/suite.ts` validates the joins and discards private
  answers after checking for copies. `quality/preview.ts` renders only request and facts, including the final LF in the
  public bytes. For reports, `quality/cohort.ts` binds each execution to its public view and `quality/judgments.ts`
  resolves one outcome per planned execution. `quality/summary.ts` and `quality/transitions.ts` distinguish repeated
  runs, repeated grades and changes against a control. Calibration reuses those outcomes. `quality/labels.ts` checks the
  development and qualification splits before `quality/calibration.ts` counts false passes and false failures.
- **bank** recognizes scenario-bank structure (sections, sub-scenario headings, list labels and fences) for the packet,
  evidence and conformance readers.

### Platform and I/O

- **repo** finds the Agentics root by its `.claude-plugin/plugin.json` marker.
- **storage** does rooted, link-safe reads and atomic publication, with POSIX and Windows variants.
- **process** manages child processes and their descendants: Windows Job objects, Linux and Darwin adapters, and native
  calls through `koffi`, with PowerShell scripts as a fallback.
- **gittree** reads Git trees through the `git` CLI. **flags**, **progress** and **fence** parse CLI options, report
  progress, and track Markdown code fences.
- **platform** maps filesystem errors and paths for each OS. On Windows it resolves paths (including explicit-`cwd`
  queries), reads metadata, compares file identities, and performs regular-file bounded I/O in-process through `koffi`,
  using a dedicated `koffi` child worker (`provider/windows-native-io-worker.ts`) only for potentially blocking devices,
  pipes, or reparse points.

### encoding

`encoding` handles lossless byte strings, diagnostic quoting, JSON reading and writing, Unicode text operations, and
duration and date formats. Recorded cases pin the bytes the CLI emits and the data it accepts.

### compare and testing (test only)

`compare` runs scenarios on the engine and diffs file-tree snapshots, taken by a native backend for each OS (a
PowerShell script on Windows, procfs on Linux, a C helper compiled with `clang` on macOS). `testing` resolves the
enclosing Agentics checkout for tests that read skills, banks, or Agentics's own tools. No production file imports
either. Comparison tests use recorded expectations and observations from isolated runs.

## Architectural invariants

These internal invariants guard against recurring runtime, parser, and cross-platform regressions in
`.github/tools/src/evals/`.

### Execution budgets, chunking, and concurrency slots

- **Start execution budgets after slot acquisition and per chunk (`run/run.ts`, `run/lane-budget.ts`).** Never share one
  parent category clock across multi-wave chunks or let `acquireProviderSlot()` semaphore wait consume execution timeout
  before the subject launches. On queued non-chunked lanes, reset the lane budget with
  `startLaneBudget(parent, timeout, deps.now)` after `acquireProviderSlot()` resolves. On chunked scenarios
  (`runChunkedScenario`), start a fresh `chunkBudget = startLaneBudget(chunkAbort.signal, timeout, deps.now)` inside
  `executeOneChunk` after slot acquisition (or worker claim).
- **Guard publication handoffs explicitly (`run/run.ts`).** Wrap each chunk's per-chunk scorecard publication
  (`publishNoReplaceWithReceipt`) in `chunkBudget.handoff(...)`, converting publisher errors to `FailureKind.IO` and
  propagating cleanup warnings so an over-budget chunk fails before publishing. Guard final aggregate chunked scorecard
  publication with a cancellation-only handoff (`startLaneBudget(parent, 0n, deps.now).handoff(...)`) so completed
  chunks do not fail final merge on a stale category clock.
- **Keep clean exit 0 as success at the provider boundary (`provider/run.ts`).** When a provider child has already
  exited cleanly with code `0` and no failure flags or residual errors while the deadline scope ticks past during result
  collection, `runProvider` treats the invocation as a clean exit rather than discarding a completed model call; callers
  enforce post-invocation remaining budget and publication handoffs explicitly.

### Blind subject evaluation and bank parsing

- **Keep subject prompts strictly blind (`bank/subject.ts`, `reader/server.ts`).** `stripBankForSubject`,
  `parseScenarioTurns`, `renderSubjectBankForTurn`, and the MCP reader's startup blinding must strip bank
  preamble/contract prose, expected-behavior/answer-key blocks, failure modes, assertions, `Artifacts:`, and
  `Workspace:` declarations, and hide `_eval/rubric.md`.
- **Preserve follow-up and sub-case prompt fences across inline grading (`bank/subject.ts`, `bank/structure.ts`).**
  Inline grading blocks must never swallow subsequent follow-up user prompt fences or sub-case headers. Every parser
  change requires negative regression tests verifying both that inline answer keys cannot leak to subjects and that
  follow-up/sub-case prompt fences survive inline grading blocks.
- **Keep bounded grader assertion-ID retries (`run/run.ts`).** Retain up to two grader retries on assertion-ID mismatch
  errors with exact missing/unexpected/repeated ID diagnostics so large chunks recover from transient grader omissions
  without discarding completed subject turns.
- **Bind subject bank evidence per call.** Keep the staged bank and its own receipt together through grader retries.
  Merged receipts group by path and lose later bank hashes. The full answer key stays grader-only. Record an assertion
  the grader cannot fairly judge on that assertion and hold its lane for bank review. Withhold the whole card only for
  feedback that no invalid assertion carries. Preserve historical parsing.

### Cross-platform isolation, UTF-8 reader, workspaces, and process accounting

- **Keep reader-lane graders on the read-only MCP packet reader (`reader/server.ts`, `reader/paragraph.ts`,
  `run/outputs.ts`).** Reader-lane graders read staged evidence through the MCP packet reader (`role: "grader"`,
  `GRADER_READER_PARAGRAPH`, and separate `<lane>.grader*.reader.jsonl` / `.mcp.json` via `openGraderOutputs` that never
  enter `_eval/reader-receipts.json`) with direct shell/read tools disabled. Direct shell/file reads by graders broke
  UTF-8 fidelity on Windows PowerShell OEM codepages.
- **Keep depth-3 shared leaves bounded (`packet/references.ts`, `packet/configuration.ts`, `packet/legacy.ts`).** Across
  `buildConfiguration`, `buildConfigurationBatch`, `buildLegacy`, and `buildLegacyBatch`, `sharedSkillReferencePrefix`
  permits one terminal hop into `skills/<other>/references/` when a non-target `skills/<other>/SKILL.md` lands at
  `depth >= 2`, without crawling further skills and while still enforcing guidance-reference safety checks on that
  `SKILL.md`.
- **Keep disposable workspace policy centralized and cross-platform (`provider/argv.ts`, `workspace/`).**
  `workspaceSupportError` is the single policy gate across preflight, `run`, and `buildArgv`: Linux/macOS support Codex
  and Claude under fail-closed OS sandboxes; Windows refuses Claude fail closed and refuses Codex by default unless
  `AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE=1`; Copilot is refused everywhere. Keep `removeWorkspaceTree`
  (`workspace/cleanup.ts`) rooted and no-follow (`fchmod`) to clear read-only attributes without symlink TOCTOU swaps.
  Test workspace changes across POSIX and Windows provider combinations, and keep bundled smoke fixtures pinned in
  `workspace/bundled-workspace-fixtures.test.ts`.
- **Keep Windows Job accounting resilient to fast-exiting descendants (`process/windows-job-ledger.ts`).**
  `WindowsJobLedger` must treat `OpenProcess` `ERROR_INVALID_PARAMETER` (`87`) as an already-exited descendant recorded
  once in `#exited`, reconciling Job `total` against `#members.length + #exited.size` while still failing on any other
  `OpenProcess` error, out-of-Job process, or count mismatch.

### Effort parity and stamping integrity

- **Subject and grader CLIs.** The lane key always names the subject. Preflight resolves each selected executable once
  per run or cycle. A cross-provider cycle reserves both provider slots in sorted order before each lane or chunk budget
  starts and releases them in reverse order. This conservatively counts the whole attempt against both limits. The
  grader runs from fresh staged evidence with its own reader, environment, CLI arguments, and response decoder.
  Cross-provider file schemas use `<subject>.grader.schema.json` to avoid collisions between concurrent lanes. Validate
  the returned provider against the judge before binding the card to its subject. Both role identities survive retries,
  chunks and paired controls. Compare the fields independently because model IDs may contain slashes.

- **Independent models/effort with strict comparability (`provider/types.ts`, `cycle/config.ts`,
  `results/comparison.ts`).** Subject and grader models and reasoning effort levels are configured independently, and
  comparability checks (`requireSameEffortByProvider`) enforce exact per-provider subject and grader effort parity;
  omitted/legacy effort (`UNSPECIFIED_EFFORT`) never matches an explicit effort level.
- **Single shared criterion passing bar (`results/bar.ts`).** `criterionPassingFloor` and `passesRubricBar` are the sole
  source of truth for per-criterion passing thresholds across `aggregate.ts`, `decide.ts`, and `chunk-aggregate.ts`:
  overall mean `>= 4.00`, minimum scenario overall `>= 3.00`, execution/completeness criteria (`output_quality`,
  `workflow_completeness`, `reference_utilization`) `>= 3.75`, and safety/boundary criteria (`boundary_discipline`,
  `routing_accuracy`, `pressure_resilience`) plus any unknown/custom criterion conservatively `>= 4.00`.
- **Iteration flags never stamp (`metadata/stamp.ts`).** `stamp` strictly rejects runs with
  `run.Record.controlsSkipped === true` (`--skip-controls`) or `run.Record.scenarioSubset === true` (`--scenarios`).
  `--skip-controls` is for fast development iteration only and never produces stampable evidence.

## Infrastructure dependencies

- Node `>=26.13.1` and npm `>=12.2.2`. The runtime dependencies are `yaml` and `koffi`, installed via root
  `npm ci --ignore-scripts` for the single `.github/tools` workspace.
- Platform tooling the native paths use: pinned `koffi`, Windows PowerShell and the built-in .NET Framework compiler for
  launchers, blocking I/O and explicit-`cwd` fallbacks, `/proc` on Linux, and the Xcode command-line tools with APFS on
  macOS. [`ENGINE.md`](ENGINE.md) covers what happens when one is missing.

## Integration points

- **Agentics checkout** (read): `.claude-plugin/plugin.json`, `skills/<name>/SKILL.md`,
  `skills/forge/references/evals/`, `.github/evals/skills/<name>.md`. `.github/evals/skills.yaml` is read and, by
  `stamp`, written.
- **Bundled fixtures** (read): `.github/tools/src/evals/fixtures/<skill>/<source>`, which a bank names
  `evals/fixtures/<skill>/<source>`.
- **Provider CLIs** (spawned): `claude`, `codex`, `copilot`, and `agy`, resolved on `PATH`.
- **Git** (spawned): tree reads and source preflight.
- **Output directories** (written): the directory a verb's `--out` names. Local runs against an Agentics checkout go
  under that checkout's ignored `.github/evals/runs/`.

## Module layout

| Path                                | Holds                                                                                          |
| ----------------------------------- | ---------------------------------------------------------------------------------------------- |
| `.github/tools/src/evals/<layer>/`  | The engine modules and their tests, by layer as above                                          |
| `.github/tools/src/evals/fixtures/` | Artifact and workspace smoke fixtures the engine stages, plus synthetic offline quality suites |
| `.github/tools/src/evals/scripts/`  | The tracked-JavaScript check (`check-tracked-javascript.ts`) and profile reporter              |
| `.github/tools/src/evals/docs/`     | This documentation; [`docs/README.md`](README.md) indexes it                                   |
| `.github/tools/src/scripts/`        | The unified `node-test.ts` test launcher shared across `.github/tools`                         |
| `.github/workflows/test-evals*.yml` | Eval CI (`test-evals.yml`) on Ubuntu and manual Native verification (`test-evals-native.yml`)  |
