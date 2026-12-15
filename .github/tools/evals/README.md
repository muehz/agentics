# evals

The eval engine for the Agentics skills: a TypeScript command-line program that checks scenario banks, builds eval
packets, runs provider lanes, digests skills and stamps results.

The engine lives in-repo under `.github/tools/evals/` and reads its eval data from the enclosing Agentics checkout
(skills under `skills/`, scenario banks under `.github/evals/skills/`, and the eval record at
`.github/evals/skills.yaml`). [`docs/contract.md`](docs/contract.md) states the engine contract, and
[`docs/engine.md`](docs/engine.md) documents the verbs, the data layout and the evidence they write.
[`docs/README.md`](docs/README.md) indexes the rest of the documentation.

## Requirements

- Node 26 or later (CI runs 26.12.1). Node runs the TypeScript sources directly, so there is no build step.
- npm 12.2.2 or later. Node 26 bundles npm 11, so run `npm install --global npm@12.2.2` first.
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

Run these from `.github/tools/evals/`.

| Task                 | Command                                        |
| -------------------- | ---------------------------------------------- |
| Install dependencies | `npm ci --ignore-scripts`                      |
| Typecheck            | `npm run typecheck`                            |
| Check formatting     | `npm run format:check`                         |
| Run all tests        | `npm test`                                     |
| Run the engine tests | `node scripts/node-test.ts "src/**/*.test.ts"` |
| Measure coverage     | `npm run test:coverage`                        |

`AGENTICS_TEST_CONCURRENCY` sets how many test files run at once.

CI installs dependencies, checks types and formatting, and runs the full test suite on Ubuntu
(`.github/workflows/evals-ci.yml`). The Native workflow (`.github/workflows/evals-native.yml`) checks types and tests on
Windows and macOS. Both workflows verify with Go removed from `PATH`. Start Native from the Actions tab or with
`gh workflow run evals-native.yml -f os=both` after a change to platform-specific code (`src/process`, `src/storage`, or
`src/platform`).

## Running against Agentics

Run the CLI directly from the Agentics repository root:

```sh
node .github/tools/evals/src/cli/main.ts check --json
```

Most verbs accept `--repo <agentics>` (defaulting to the enclosing Agentics checkout); `settings` and `dispatch` require
`--repo`. Node will not run TypeScript from inside `node_modules`, so Agentics runs the engine directly from source
under `.github/tools/evals/`. Because the engine runs directly from source and dynamically loads modules, PowerShell
helpers, and vectors during execution, avoid editing `.github/tools/evals/src/` in the same worktree while a long
`queue` or `cycle` is running (use a separate worktree for concurrent edits).

`cycle` and `trigger` run up to 4 scenarios or attempts concurrently per provider by default (`--scenario-concurrency`
or `AGENTICS_EVAL_SCENARIO_CONCURRENCY`; pass `1` for serial execution).

Tests that read a whole Agentics checkout or run Agentics's own tools skip unless `AGENTICS_CHECKOUT` names one. Give an
absolute path, because a test may run from another directory:

```sh
AGENTICS_CHECKOUT="$(git rev-parse --show-toplevel)" npm test
```

The other tests use the pinned snapshot in [`src/testing/agentics-fixture/`](src/testing/agentics-fixture/).

## Security

Report a vulnerability privately; [`SECURITY.md`](../../../SECURITY.md) says how.
