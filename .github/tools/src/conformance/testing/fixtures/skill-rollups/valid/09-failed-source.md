<!-- agentics:triage:rollup -->
<!-- agentics:triage:execution:1790000000-12345 -->

## Triage summary

**Verdict:** 2 fixed · **1 needs you** | **Head:** `9c1d2e3f` | **Validation:** tests passed

> [!IMPORTANT]
> **Needs your decision (@jdoe)**
>
> 1. **Checkmarx One:** failed — the specialist for this source produced no result.

<details open>
<summary><strong>Addressed findings</strong> · 2 fixed</summary>
<dl><dd>

| Finding | Source | Severity | Outcome |
| :--- | :--- | :--- | :--- |
| [Null check](https://example.invalid/r/1)<br><sub>`src/a.ts:10`</sub> | Copilot Review | Important | Fixed · `11111111` |
| [Retry cap](https://example.invalid/r/2)<br><sub>`src/b.ts:20`</sub> | Copilot Review | Minor | Fixed · `22222222` |

<sub>2 replies posted</sub>

</dd></dl>
</details>

<details>
<summary><strong>Sources &amp; coverage</strong> · 1 completed · 1 failed</summary>
<dl><dd>

| Source | Status | Found | Fixed | Accepted | Dismissed | Needs you |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| Copilot Review | Completed | 2 | 2 | 0 | 0 | 0 |
| Checkmarx One | Failed | — | — | — | — | — |
| **Total** | | **2** | **2** | **0** | **0** | **0** |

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
- **Validation:** `npm test` passed.
- **Execution:** `1790000000-12345`

</dd></dl>
</details>
</h6>

> _Written by an AI agent_
