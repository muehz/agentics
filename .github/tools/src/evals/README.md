# evals

The command-line program that evaluates Agentics skills. It checks scenario banks, runs a skill against them, grades the
answers and records results. To evaluate a skill, start with the [evaluations overview](../../../evals/README.md). This
page is for working on the engine.

The full detail is in two places:

- [`docs/ENGINE.md`](docs/ENGINE.md): every command, the data layout and the files each run writes.
- [`docs/CONTRACT.md`](docs/CONTRACT.md): what the rest of the repository relies on.

## Requirements

- Node `>=26.13.1` and npm `>=12.2.2`. Node 26 bundles npm 11, so run `npm install --global npm@12.2.2` first. There is
  no build step.
- Git on `PATH`.

### Supported process profiles

Commands that start a model provider run only on these systems:

| OS      | Architecture   | C library            | Status      |
| ------- | -------------- | -------------------- | ----------- |
| Linux   | `x64`          | glibc `2.41`, `2.43` | Qualified   |
| macOS   | `arm64`        | `libSystem.B.dylib`  | Qualified   |
| Windows | `x64`          | Win32 Job objects    | Qualified   |
| macOS   | `x64`          | `libSystem.B.dylib`  | Unqualified |
| Linux   | `arm64` / musl | any                  | Unqualified |

On an unqualified or unlisted Linux or macOS profile, the command stops with a `PosixProcessCapabilityError` before any
provider starts.

## Running against Agentics

Run from the repository root after `npm ci --ignore-scripts`:

```sh
node .github/tools/src/evals/cli/main.ts check --json
```

Most commands take `--repo <agentics>` and default to the enclosing checkout. `settings` and `dispatch` require it.

The engine loads files from the checkout while it runs. Don't edit this directory in the same worktree while a long
`queue` or `cycle` is running. Use a separate worktree.

## Changing the engine

| Task                      | Command                                                     |
| ------------------------- | ----------------------------------------------------------- |
| Typecheck                 | `npm run test:typecheck`                                    |
| Check formatting          | `npm run format:check`                                      |
| Check area boundaries     | `npm run test:boundaries`                                   |
| Run the eval engine tests | `npm run test:evals`                                        |
| Run one test file         | `node --test .github/tools/src/evals/<path>/<name>.test.ts` |

CI runs these tests on Ubuntu. After a change to `process/`, `storage/` or `platform/`, also run the Windows and macOS
tests with `gh workflow run test-evals-native.yml -f os=both`.

[`docs/README.md`](docs/README.md) lists the module map, terms and fixture guide. Report a vulnerability privately, as
[`SECURITY.md`](../../../../SECURITY.md) says.
