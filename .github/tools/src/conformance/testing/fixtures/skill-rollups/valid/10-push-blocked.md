<!-- agentics:triage:rollup -->
<!-- agentics:triage:execution:1790000000-12345 -->

## Triage summary

**Verdict:** **1 needs you** | **Head:** `9c1d2e3f` | **Validation:** tests passed (not pushed)

> [!IMPORTANT]
> **Needs your decision (@jdoe)**
>
> 1. **Push:** not pushed — the PR branch moved during the run; fixes for Copilot Review and Checkmarx One stay on the local branches named in the session report.

<details open>
<summary><strong>Addressed findings</strong> · 5 fixed (not pushed) · 1 dismissed</summary>
<dl><dd>

| Finding | Source | Severity | Outcome |
| :--- | :--- | :--- | :--- |
| [Fix 1](https://example.invalid/r/1)<br><sub>`src/a.go:10`</sub> | Copilot Review | Important | Fixed (not pushed) |
| [Fix 2](https://example.invalid/r/2)<br><sub>`src/b.go:20`</sub> | Copilot Review | Important | Fixed (not pushed) |
| [Fix 3](https://example.invalid/r/3)<br><sub>`src/c.go:30`</sub> | Copilot Review | Minor | Fixed (not pushed) |
| [SQL query](https://example.invalid/scan/1)<br><sub>`src/db.go:40`</sub> | Checkmarx One | Important | Fixed (not pushed) |
| [Path clean](https://example.invalid/scan/1)<br><sub>`src/path.go:50`</sub> | Checkmarx One | Important | Fixed (not pushed) |
| [Test SQL helper](https://example.invalid/scan/1)<br><sub>`test/fixtures/sql.go:9`</sub> | Checkmarx One | Minor | Dismissed (not applicable; test-only helper) |

<sub>no replies posted — cited SHAs are not on remote</sub>

</dd></dl>
</details>

<details>
<summary><strong>Sources &amp; coverage</strong> · 2 push blocked</summary>
<dl><dd>

| Source | Status | Found | Fixed | Accepted | Dismissed | Needs you |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| Copilot Review | Push Blocked | 3 | 3 | 0 | 0 | 0 |
| Checkmarx One | Push Blocked | 3 | 2 | — | 1 | 0 |
| **Total** | | **6** | **5** | **0** | **1** | **0** |

</dd></dl>
</details>

---

<h6>
<details>
<summary>Run info · Base sync: up to date</summary>
<dl><dd>

<!-- agentics:triage:section:base-sync -->
- **Base sync:** Up to date — `main` was already an ancestor of the PR head.
<!-- agentics:triage:section-end:base-sync -->
- **Validation:** `go test ./...` passed locally; push aborted.
- **Execution:** `1790000000-12345`

</dd></dl>
</details>
</h6>

> _Written by an AI agent_
