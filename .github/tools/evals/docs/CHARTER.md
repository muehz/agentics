# Charter

This page records the opinions behind what belongs in this repository. A change that goes against one of them needs the
opinion changed first, in a pull request that says why.

## 1. Engine code and eval data stay cleanly separated

The skills, the scenario banks, the eval record and the baselines live outside `.github/tools/evals/` so they change
alongside the skills they measure. `.github/tools/evals/` owns the program that reads them, its bundled fixtures, and
the [contract](contract.md) that data follows.

## 2. Agentics relies on a stated contract, nothing else

Agentics's conformance suite and workflows depend on what [`contract.md`](contract.md) lists: the commands and options,
the line formats, the data layout and the exit statuses. Anything else is internal and may change freely.

## 3. The engine that audits a checkout never comes from that checkout

Agentics conformance runs `.github/tools/evals/src/cli/main.ts` from the trusted auditor checkout, found by module
location, never from a path the audited checkout names. The engine reads the fixtures it stages from its own files for
the same reason.

## 4. Run from source, with no build step

Node strips the types and runs the TypeScript directly, so the sources use erasable syntax only and nothing is compiled
or committed as output. The engine is not installed under `node_modules`, because Node will not strip types there.

## 5. Few dependencies, all pinned

The runtime depends on `yaml` and `koffi`, each at an exact version. A new runtime dependency needs a reason that a
small module of our own cannot meet. Development tooling is pinned in the lockfile the same way, and workflows pin every
action to a commit.

## 6. Keep output and evidence readable

Agentics uses the engine's command output and retained evidence. Tests pin JSON and text encodings, byte ordering, and
diagnostics. Where output depends on the host, tests exercise native operations.

## 7. Evidence over assertion

A verb that grades a skill writes the evidence for the grade: the packet, the provider output, the scorecard. A result
that cannot be read back from retained evidence does not count. The engine reports what it observed, and a lane that did
not read what it was given fails rather than guesses.

## 8. Paid runs are a person's decision

CI runs the typecheck, the formatting check and the tests. It never calls a paid provider. Provider lanes run when a
person starts them, and a pull request reports what was and was not run.

## 9. Platform code is proven on the platform

Process and filesystem operations use different APIs on Windows, Linux and macOS. A change under `src/process`,
`src/storage` or `src/platform` runs the Native workflow (`.github/workflows/evals-native.yml`) on Windows and macOS
before it merges.
