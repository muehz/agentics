# Documentation

This directory holds the longer explanations and reference material for the eval engine under
`.github/tools/src/evals/`.

If you run the engine, start with the [engine README](../README.md) for setup and commands, then the
[engine reference](ENGINE.md), which documents each verb, the data layout and the evidence the verbs write. The
[contract](CONTRACT.md) states what Agentics relies on.

If you change the engine, read the root [CONTRIBUTING.md](../../../../../CONTRIBUTING.md) first.
[ARCHITECTURE.md](ARCHITECTURE.md) maps the modules under `.github/tools/src/evals/`,
[`.github/tools/README.md`](../../../README.md#evals) and [`docs/ARCHITECTURE.md`](../../../../../docs/ARCHITECTURE.md)
record the engine's operating principles, and [CONTEXT.md](../CONTEXT.md) defines the terms the code and the documents
share.

| Document                           | What it holds                                                        |
| ---------------------------------- | -------------------------------------------------------------------- |
| [ENGINE.md](ENGINE.md)             | The command reference: verbs, data layout, evidence, native backends |
| [CONTRACT.md](CONTRACT.md)         | What Agentics relies on and the engine-data contract                 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | The module layout, what each layer imports, and internal invariants  |
| [FIXTURES.md](FIXTURES.md)         | How provider parser fixtures replay and how to add a redacted case   |

[THIRD_PARTY_NOTICES.md](../../../../../THIRD_PARTY_NOTICES.md) indexes third-party sources, adaptations, and license
details. [SECURITY.md](../../../../../SECURITY.md) says how to report a vulnerability.
