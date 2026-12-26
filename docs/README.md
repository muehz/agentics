# Agentics documentation

## Using Agentics

| Read                                 | For                            |
| ------------------------------------ | ------------------------------ |
| [Guide](guide/README.md)             | Setup and day-to-day prompts   |
| [Hooks](../hooks/README.md)          | What gets blocked and why      |
| [Provider pages](surfaces/README.md) | What works on each coding tool |
| [Delivery flow](AISDLC.md)           | Stages and where you approve   |

## Changing Agentics

| Read                                                         | For                                   |
| ------------------------------------------------------------ | ------------------------------------- |
| [Contributing](../CONTRIBUTING.md)                           | Setup, checks, and pull request rules |
| [Architecture](ARCHITECTURE.md)                              | How the repository fits together      |
| [Charter](CHARTER.md)                                        | What belongs in the plugin            |
| [Decision records](adr/)                                     | Why things are the way they are       |
| [Evaluations](../.github/evals/README.md)                    | Testing how skills behave             |
| [Eval engine](../.github/tools/src/evals/README.md)          | The tool that runs those tests        |
| [Release runbook](maintainers/release-runbook.md)            | Release settings and failed releases  |
| [Secret patterns](maintainers/secret-pattern-maintenance.md) | Updating the secret detector          |
| [Model IDs](maintainers/model-ids.md)                        | Renaming a model                      |
| [Renames](RENAMES.md)                                        | Renamed and retired skills and hooks  |
| [Third-party notices](../THIRD_PARTY_NOTICES.md)             | Borrowed material and licenses        |

`specs/` holds the work folders that agents write while delivering a change. They are records, not documentation.

A [monthly reminder](../.github/workflows/reminders.yml) opens an issue to review third-party sources.
