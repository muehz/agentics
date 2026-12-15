# Documentation

This directory holds the longer explanations and reference material that would get in the way of the root README.

If you run the engine, start with the [engine README](../README.md) for setup and commands, then the
[engine reference](ENGINE.md), which documents each verb, the data layout and the evidence the verbs write. The
[contract](CONTRACT.md) states what Agentics relies on.

If you change the engine, read the root [CONTRIBUTING.md](../../../../CONTRIBUTING.md) first.
[ARCHITECTURE.md](ARCHITECTURE.md) maps the modules under `src/`, [CHARTER.md](CHARTER.md) records the opinions behind
what belongs here, and [CONTEXT.md](../CONTEXT.md) defines the terms the code and the documents share.

| Document                           | What it holds                                                        |
| ---------------------------------- | -------------------------------------------------------------------- |
| [ENGINE.md](ENGINE.md)             | The command reference: verbs, data layout, evidence, native backends |
| [CONTRACT.md](CONTRACT.md)         | What Agentics relies on and the engine-data contract                 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | The module layout, what each layer imports, and internal invariants  |
| [CHARTER.md](CHARTER.md)           | What belongs in the eval engine and how it operates                  |

[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) indexes third-party sources, adaptations, and license details.
[SECURITY.md](../../../../SECURITY.md) says how to report a vulnerability.
