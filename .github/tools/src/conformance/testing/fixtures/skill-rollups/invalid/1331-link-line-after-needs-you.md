want: earlier-pass link renders outside Run info
<!-- agentics:triage:rollup -->
<!-- agentics:triage:execution:1790000000-12345 -->

## Triage summary

Earlier triage pass: [rollup of 2026-11-04](https://example.invalid/1)

**Verdict:** 6 fixed · **1 needs you** · 1 accepted | **Head:** `a1b2c3d4` | **Validation:** tests passed

> [!IMPORTANT]
> **Needs your decision (@jdoe)**
>
> 1. **Important** · [Go suite (macos-15, tools-rest)](https://example.invalid/job/2) — fails non-deterministically; no source fix is supported. (`Checks`)

<details open>
<summary><strong>Addressed findings</strong> · 6 fixed · 1 accepted</summary>
<dl><dd>

| Finding | Source | Severity | Outcome |
| :--- | :--- | :--- | :--- |
| [Transaction scope](https://example.invalid/r/1)<br><sub>`db/tx.go:31`</sub> | Copilot Review | Important | Fixed · `8bf374e5` |
| [Raw-batch replay](https://example.invalid/r/2)<br><sub>`db/batch.go:64`</sub> | Copilot Review | Important | Fixed · `c8f94ee4` |
| [Emergency record](https://example.invalid/r/3)<br><sub>`db/emergency.go:18`</sub> | Copilot Review | Important | Fixed · `8e432a58` |
| [Hand-off scope](https://example.invalid/r/4)<br><sub>`api/handoff.go:55`</sub> | Copilot Review | Minor | Fixed · `5857b0b7` |
| [Fresh-read](https://example.invalid/r/5)<br><sub>`api/read.go:29`</sub> | Copilot Review | Minor | Fixed · `f9f6e0e3` |
| [Dev CORS](https://example.invalid/r/6)<br><sub>`api/cors.go:14`</sub> | Copilot Review | Minor | Accepted (permissive CORS on dev-only endpoint is deliberate) |
| [Format](https://example.invalid/job/1) | Checks | Minor | Fixed · `a1b2c3d4` |

<sub>6 replies posted</sub>

</dd></dl>
</details>

<details>
<summary><strong>Sources &amp; coverage</strong> · 2 completed</summary>
<dl><dd>

| Source | Status | Found | Fixed | Accepted | Dismissed | Needs you |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| Copilot Review | Completed | 6 | 5 | 1 | 0 | 0 |
| Checks | Completed | 2 | 1 | — | — | 1 |
| **Total** | | **8** | **6** | **1** | **0** | **1** |

</dd></dl>
</details>

<details>
<summary><strong>Check run details</strong> · 2 sections</summary>
<dl><dd>

<!-- agentics:triage:section:checks:108511819201 -->
<details><summary>Format: fixed (run 2026-10-02)</summary>

Fixed in `a1b2c3d4`.

</details>
<!-- agentics:triage:section-end:checks:108511819201 -->

<!-- agentics:triage:section:checks:108511819244 -->
<details><summary>Go suite (macos-15, tools-rest): needs you (run 2026-10-02)</summary>

Flaky shard; no source fix supported.

</details>
<!-- agentics:triage:section-end:checks:108511819244 -->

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
- **Validation:** `go test ./...` passed.
- **Execution:** `1790000000-12345`

</dd></dl>
</details>
</h6>

> _Written by an AI agent_
