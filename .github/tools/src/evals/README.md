# evals

The eval engine for the Agentics skills: a TypeScript command-line program that checks scenario banks, builds eval
packets, runs provider lanes, digests skills and stamps results.

The engine lives in-repo under `.github/tools/src/evals/` as a module of the single `.github/tools` npm workspace and
reads its eval data from the enclosing Agentics checkout (skills under `skills/`, scenario banks under
`.github/evals/skills/`, and the eval record at `.github/evals/skills.yaml`). [`docs/CONTRACT.md`](docs/CONTRACT.md)
states the engine contract, and [`docs/ENGINE.md`](docs/ENGINE.md) documents the verbs, the data layout and the evidence
they write. [`docs/README.md`](docs/README.md) indexes the rest of the documentation.

## Requirements

- Node `>=26.13.1` (CI runs `26.13.1`). Node runs the erasable TypeScript sources directly, so there is no build step.
- npm `>=12.2.2`. Node 26 bundles npm 11, so run `npm install --global npm@12.2.2` first.
- Git on `PATH` for the test suite and commands that read Git trees.

### Supported process profiles

Managed provider launches (`run`, `cycle`, `observe`, `queue`, `trigger`, `dispatch`, `baseline`) require a natively
qualified OS, architecture, and C library profile:

| OS      | Architecture   | C library / backend                          | Status      |
| ------- | -------------- | -------------------------------------------- | ----------- |
| Linux   | `x64` (LE)     | glibc `2.41`, `2.43` (`libc.so.6` via Koffi) | Qualified   |
| macOS   | `arm64` (LE)   | `libSystem.B.dylib` (`kqueue` + `waitid`)    | Qualified   |
| Windows | `x64`          | Win32 Job objects                            | Qualified   |
| macOS   | `x64`          | `libSystem.B.dylib` (no native CI runner)    | Unqualified |
| Linux   | `arm64` / musl | —                                            | Unqualified |

Unqualified profiles (including macOS `x64`, Linux `arm64`, and non-glibc Linux) fail closed with a
`PosixProcessCapabilityError` naming the refused profile before any provider process starts.

## Commands

Run these from the repository root.

| Task                      | Command                                                     |
| ------------------------- | ----------------------------------------------------------- |
| Install dependencies      | `npm ci --ignore-scripts`                                   |
| Typecheck                 | `npm run test:typecheck`                                    |
| Check formatting          | `npm run format:check`                                      |
| Check area boundaries     | `npm run test:boundaries`                                   |
| Run the eval engine tests | `npm run test:evals`                                        |
| Run one engine test file  | `node --test .github/tools/src/evals/<path>/<name>.test.ts` |

`AGENTICS_TEST_CONCURRENCY` (or `AGX_TEST_CONCURRENCY`) sets how many test files run at once.

CI runs the engine tests on Ubuntu in `.github/workflows/test-evals.yml`, which picks its mode (full, integration or
none) from the diff. The Native workflow (`.github/workflows/test-evals-native.yml`) runs them on Windows and macOS.
Validate calls it weekly, and it can be dispatched by hand. Both workflows verify without setting up Go (omitting
`actions/setup-go`). Dispatch Native with `gh workflow run test-evals-native.yml -f os=both` after a change to
platform-specific code (`process/`, `storage/`, or `platform/`). The
[testing notes](docs/ARCHITECTURE.md#compare-and-testing-test-only) describe the modes, the native legs, and the engine
mutation and coverage jobs.

## Running against Agentics

Run the CLI directly from the Agentics repository root:

```sh
node .github/tools/src/evals/cli/main.ts check --json
```

Most verbs accept `--repo <agentics>` (defaulting to the enclosing Agentics checkout); `settings` and `dispatch` require
`--repo`. Node runs the engine directly from source under `.github/tools/src/evals/` with no build step. Because the
engine runs directly from source and dynamically loads modules, PowerShell helpers, and vectors during execution, avoid
editing `.github/tools/src/evals/` in the same worktree while a long `queue` or `cycle` is running (use a separate
worktree for concurrent edits).

`cycle` and `trigger` run up to 4 scenarios or attempts concurrently per provider by default (`--scenario-concurrency`
or `AGENTICS_EVAL_SCENARIO_CONCURRENCY`; pass `1` for serial execution).

`npm run test:evals` automatically resolves the enclosing Agentics checkout for tests that read skills, banks, or
Agentics's own tools.

## Dispatch stand-in

A case can give its subject an `Agent` and a `ScheduleWakeup` tool that run nothing, record every call and answer from
results the case scripts, with `%% dispatch` in its subject input or `dispatch`, `agent` and `schedule` keys in a
`Workspace:` block. It works with a Claude subject only. [The engine reference](docs/ENGINE.md#the-dispatch-stand-in)
has the format, the record and what the grader is told.

## Security

Report a vulnerability privately; [`SECURITY.md`](../../../../SECURITY.md) says how.
