# Severity

Give every published finding one shared severity. Keep its local or repository label alongside it. Consumers use the
shared severity for counts and verdicts.

| Severity      | Meaning                                                                        | Effect                                 |
| ------------- | ------------------------------------------------------------------------------ | -------------------------------------- |
| Critical      | Data loss, a security compromise, or the changed behaviour broken for everyone | Blocks. Judgment alone never lowers it |
| Important     | A defect in required behaviour, a broken contract, or a failed required check  | Blocks until fixed, accepted, deferred |
| Minor         | A real defect or deviation that does not block                                 | Counted and listed                     |
| Informational | Context                                                                        | Listed, never counted                  |

## Producer mapping

Use Minor in new review templates. Keep existing repository terms such as `Nit` and assign the shared severity by
consequence.

| Producer                                                           | Critical   | Important          | Minor           | Informational |
| ------------------------------------------------------------------ | ---------- | ------------------ | --------------- | ------------- |
| Security lane                                                      | Critical   | High               | Medium, Low     | context       |
| Standards lane                                                     |            | `HARD`             | `SOFT`          |               |
| Spec lane (each status sets severity in the per-requirement table) |            | `MISSING`, `WRONG` |                 | `ADDED`       |
| Check-weakening, controller audit, red-commit check                |            | Important          | Minor           |               |
| `execute` quality and aggregate reviewers                          | critical   | important          | minor           |               |
| `ops` audit, `triage` and other sources using these ratings        | `CRITICAL` | `HIGH`             | `MEDIUM`, `LOW` |               |
| CI, Copilot or a person, which state no severity                   | by meaning | by meaning         | by meaning      |               |

For the last row and for `explain` critiques, use the consequence in the first table. Judge impact independently of the
critic’s `structural`, `concern` or `observation` label and recommendation bucket.

## Rules

- Count open Critical, Important and Minor findings by severity across recommendation buckets. List Informational
  context separately. A bucket alone never changes severity or closes a finding. Even in Dismissed, a blocker stays open
  without cited evidence disproving it or a disposition the workflow permits and documents.
- A Minor finding from the Security lane goes into the pull-request body where it may be posted. Where it is withheld
  (an unfixed finding on a public repository, or an embargo), it goes to the user in the session. Other Minor findings
  stay in the report.
- A blocking finding of a brief, spec or plan review is the exception to "accepted, deferred" in the Important row: it
  is closed only by a fix or a revision of the artifact.
- Reserve `P1` to `P4` for [incident priority](../../../ops/references/shared-principles.md#severity-p1-to-p4) in new
  text. Preserve attributed external labels and interpret
  [existing story priorities](../../../decompose/references/coverage-check.md#inventory-units) in place.
- Derive verdicts from the open tally. When a producer returns a fixed token, lane counts or a specialist verdict,
  preserve that format. The caller computes the shared tally and any applicable readiness. No verdict grants approval.

## Verdicts

| Producer                                     | No open Critical or Important | Open Important, each a bounded fix | Anything else   |
| -------------------------------------------- | ----------------------------- | ---------------------------------- | --------------- |
| Brief, packet, plan and spec reviewers       | `READY`                       | `REVISE`                           | `REVISE`        |
| Quality and aggregate reviewers              | `CLEAR`                       | `FINDINGS`                         | `FINDINGS`      |
| `review` interactive                         | Approve                       | Approve with fixes                 | Request changes |
| `review` axes (tallies per lane, no verdict) | none                          | none                               | none            |
| `gate`                                       | READY                         | NOT READY                          | NOT READY       |

A bounded fix changes neither the approach nor an interface, so a fix that changes an interface is Request changes. The
plan reviewer's third verdict, "Major rework", is removed; a plan that needs it returns `REVISE` with a Critical
finding.
