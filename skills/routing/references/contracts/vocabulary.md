# Vocabulary

User-visible text uses the terms in this file. An internal term (a tier, a row kind, a step number) appears only with
its plain meaning beside it.

| Term              | Plain meaning                                                                                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| routine tier      | Standard review depth for work without elevated risk.                                                                                                                                                         |
| elevated tier     | Deeper review for a public interface or contract change, auth, a trust boundary, [data handling](#data-handling), a migration, or risk raised by planning or the user.                                        |
| safety gate       | A gate that protects something the user cannot take back or accept on behalf of others.                                                                                                                       |
| repository policy | A rule a settings file switches, held while the setting is on, whatever is said in the session.                                                                                                               |
| process gate      | Any gate that is neither a safety gate nor a repository policy: it names its cost once and yields on the next reply that still declines.                                                                      |
| waiver            | The user's decision to proceed without a [process check](gates.md#process-gate). Report the check and what remains unverified. No reason is required.                                                         |
| unattended        | A run in which the dispatching prompt says no user will answer, or the invocation is non-interactive and the prompt or host context says so, or the user said in this conversation that they will not answer. |
| Critical          | A finding of data loss, a security compromise, or the changed behaviour broken for everyone.                                                                                                                  |
| Important         | A finding of a defect in required behaviour, a broken contract, or a failed required check.                                                                                                                   |
| Minor             | A finding of a real defect or deviation that does not block.                                                                                                                                                  |
| Informational     | A finding that gives context.                                                                                                                                                                                 |

A term that is not in the table is written with its plain meaning beside it until the table gains it.

## Data handling

Storing, exporting, or deleting personal, customer, or credential data, or changing who can read that data.
