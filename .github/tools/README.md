# Tools

Dev tools for people who maintain Agentics. Nothing here ships in the plugin. Run commands from the repository root
after `npm ci --ignore-scripts`, with the [supported Node and npm versions](../../CONTRIBUTING.md#prerequisites). Node
runs the TypeScript directly, so there is no build step.

## Everyday commands

| Task                                | Command                                   |
| ----------------------------------- | ----------------------------------------- |
| Everything a pull request needs     | `npm run plugin:validate`                 |
| Faster check, skips the test suites | `npm run plugin:validate:fast`            |
| Test the tools                      | `npm run test:tools`                      |
| Test the eval engine                | `npm run test:evals`                      |
| Check types                         | `npm run test:typecheck`                  |
| Check area boundaries               | `npm run test:boundaries`                 |
| Install this checkout into CLIs     | `npm run plugin:setup`                    |
| List the other tasks                | `node .github/tools/src/plugin/cli.ts -h` |

## Maintainer scripts

Scripts and their tests are in `src/scripts/`. Use erasable TypeScript and `node:test`, and update callers when you
change a script. `npm run test:tools` also needs the Go version in `hooks/go/go.mod`.

The one maintainer shell script is `.github/scripts/cloud-setup.sh`, which sets up a fresh Linux or macOS cloud machine
before Node exists. Scripts under `skills/*/scripts/` run on users' machines and must not depend on anything here.

## conformance (TypeScript)

The repository's rule checks, in five domains: `docs`, `hooks`, `manifests`, `repo` and `skills`.

```sh
node .github/tools/src/conformance/cli.ts docs --repo .
node .github/tools/src/conformance/cli.ts skills --repo .
```

- `hooks` needs `AGX_HOOK_VERIFIER`, the absolute path of a trusted hook verifier. `--repo` must be absolute too.
- `probes` is a sixth, opt-in check that installs the checkout into the Copilot CLI. It needs `copilot` on `PATH`.
- `skills` also runs the offline [eval checks](../evals/REFERENCE.md#offline-checks).

### Skill standards baseline

Accepted findings live in `src/conformance/skill-baseline/<skill>.json`, one file per skill. Each entry names a rule, a
path under that skill and a key. When you fix a finding, remove its entry, or the check fails as stale. Edit only your
own skill's file.

### Skill and shell limits

- Files tracked under `skills/` are capped at 24,000 bytes for a `SKILL.md` and 30,000 bytes for anything else. Older
  oversized files are listed in `skill-size-allowlist.json` and may only shrink.
- A new shell or PowerShell file fails the `repo` domain. Port it to TypeScript, or add it to `shell-allowlist.json`
  with a reason.
- Don't paste values from users, files or tools into shell examples in skills. Pass them as arguments or in a data file.
  Reviewed exceptions go in `skill-shell-reviewed.json`.

All three JSON files are in `src/conformance/`.

## Other tools

- `src/plugin/`: the command behind setup, teardown, status and validation.
- `src/release/`: the commands the release workflow runs
  ([ADR 0011](../../docs/adr/0011-release-automation-is-typescript.md)). Run `node .github/tools/src/release/cli.ts`
  with no command for usage.
- `src/coverage/`: turns test coverage into Cobertura XML and a summary. Start with `npm run test:tools:coverage`.
- `src/boundaries/`: enforces the [area boundaries](../../docs/ARCHITECTURE.md#area-boundaries).

A test that needs a missing program (bash, `go`, PowerShell) may be reported as skipped, not passed. Read the skip
reasons before you rely on a green run.

## evals

The eval engine is in `src/evals/`. See its [README](src/evals/README.md). Scenario banks and results stay outside it,
in [`.github/evals/`](../evals/README.md), next to the skills they measure.

- Scripts and the conformance checks may rely only on what the [contract](src/evals/docs/CONTRACT.md) specifies.
- Conformance always runs the engine from its own trusted checkout, never from the checkout it audits.
- CI never calls a paid model provider. Paid runs are a person's decision.
- After a change to process or filesystem code (`process/`, `storage/`, `platform/`), dispatch the Windows and macOS
  tests with `gh workflow run test-evals-native.yml --ref <your-branch> -f os=both`.
