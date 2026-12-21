# Rollup Details, Construction, and Examples

Split from [rollup-template.md](rollup-template.md). Defines the Addressed findings drawer, source sections, the Base
sync block inside Run info, the body size budget, construction instructions, prior-row preservation, and rendered
examples.

## Addressed findings drawer

Render **Addressed findings** whenever at least one finding across the run was `Fixed`, `Accepted`, or `Dismissed`
(including triaged findings on `Push Blocked` or `Push Skipped` rows). Use `<details open>` when the table has `<= 10`
finding rows, and `<details>` (collapsed) when it has more than `10` rows.

Summary: `<strong>Addressed findings</strong> · {NON_ZERO_DISPOSITION_COUNTS}` (for example, `3 fixed`,
`5 fixed · 1 accepted`, or `2 fixed (not pushed)` when fixes did not land).

Table shape (`| Finding | Source | Severity | Outcome |`, with no blank lines inside the table):

- **Finding:** linked short summary to the review thread, check run, or scan, with
  `<sub>\`{path}:{line}\`</sub>`on the next line via`<br>`when the finding has a code location (for example,`[Guard nil map write](https://github.com/acme/payments-api/pull/230#discussion_r100)<br><sub>\`store/cache.go:42\`</sub>`). For suppressed Copilot findings with no thread URL, omit the link and append `(suppressed)`inside`<sub>`.
  For threadless check runs, link to the check job URL or name the check directly.
- **Source:** the row's display name from **Sources &amp; coverage** (for example, `Copilot Review`, `Checks`,
  `Bot Review (chatgpt-codex-connector[bot])`).
- **Severity:** presentation only. Use the shared severity from
  [severity.md](../../routing/references/contracts/severity.md) (`Critical`, `Important`, `Minor`, `Informational`),
  adding the source's own label in parentheses when present (for example, `Important (P1)`). Order rows by severity
  within each source. Labels never change dispositions or counts.
- **Outcome:**
    - `Fixed · \`{short_sha}\``after a successful push (always the final pushed SHA from Phase 5; for cross-bot duplicates, append`(via
      {Owner Source})` and still keep the pushed SHA).
    - `Fixed (not pushed)` on `Push Blocked` or `Push Skipped` rows (never cite an unpushed SHA).
    - `Accepted ({one-clause reason})` — never write bare `Accepted` without a reason.
    - `Dismissed ({one-clause reason})` — break every dismissed finding down by reason (for example, `pre-existing`,
      `false positive`, `already fixed`).
    - **Partially-correct findings:** when the underlying observation held but the specific claim did not (right
      problem, wrong file; valid concern, overstated severity), state what held and what did not inside the Outcome
      reason so a reader scanning the table does not assume the reviewer was simply wrong.
- **Closing `<sub>` line:** optional single line directly under the table reporting reply counts (for example,
  `<sub>3 replies posted · threads are left for you to resolve</sub>`), any reply that failed to post after Phase 6.2
  fallback retry (naming `path:line` or comment ID; a posting failure moves no counts), or size-budget compaction notes.

Sources with no addressed findings (`Failed`, `Skipped`, `No new findings`, `Pending Review`) add no rows to **Addressed
findings**. `Pending Review` rows appear only in **Sources &amp; coverage** (all `—` counts) and in `> [!IMPORTANT]`
with the exact pinned item; never leak a reviewer, thread, or count.

## Source sections

A source with no review thread to reply in (Checks, Checkmarx One, and any future threadless adapter) delivers its
detailed logs or scan tables inside the collapsed Tier 2 **Source details** drawer (titled `Check run details` when only
Checks sections appear, or `Source details` when Checkmarx or multiple threadless sources appear). Such a source never
gets a top-level comment of its own. Each section is one `rollup_section` response from the source's subagent
([subagent-contract.md](subagent-contract.md)).

| Source        | Sections per run         | Key                                     |
| ------------- | ------------------------ | --------------------------------------- |
| Checkmarx One | one                      | `checkmarx`                             |
| Checks        | one per root-cause group | `checks:{lowest check_run_id in group}` |

Every section keeps the same anchor frame inside the drawer. A follow-up finds a section to replace or carry by its open
and close anchors, so never drop them. Never put the attestation footer inside a section; the rollup closes with the
only one.

```text
<!-- agentics:triage:section:{key} -->
<details><summary>{one-line subject} (run {RUN_DATE})</summary>

{section body — the adapter's own template}

</details>
<!-- agentics:triage:section-end:{key} -->
```

`{RUN_DATE}` is the run's UTC date, `YYYY-MM-DD`. It stays in the summary when a follow-up carries the section forward,
so a reader can tell which pass produced it. Run the posting envelope's redaction over every section before placing it
in the rollup (Phase 6.4).

**Checks sections group by root cause.** Failed check runs sharing one root cause render as one section whose summary
names the cause and job count (for example, `state.tsv ordering (5 jobs): fixed (run 2026-10-02)`) and whose body links
every job. `Found` in **Sources &amp; coverage** still counts one finding per failed check run.

**Which sections a run renders:**

- A source triaged in this pass renders fresh sections from its `rollup_section` responses. When a follow-up re-checks a
  source, its sections in the execution's rollup are replaced, not merged: a check that passes now has no section.
- A fresh command reads no earlier rollup, so it carries no section. A source excluded by `--source` renders as a
  `Skipped` row in **Sources &amp; coverage** and a one-line note under **Run info**
  (`Skipped (not in --source filter)`).
- A follow-up carries every untouched section forward byte for byte, from open anchor through close anchor (see
  "Prior-row preservation").
- A source rendered `No new findings` carries no sections and records its one-sentence prior-run summary under **Run
  info**.
- On `PUSH_STATUS` `push_blocked` or `fork_skipped`, render no fresh sections (their cited SHAs do not exist on remote).

## Base sync block

Base sync (Phase 0.4, not a Phase 1 source) runs on every PR-mode run. On non-blocked runs, its anchored block renders
first inside the Tier 3 **Run info** drawer (`<h6><details>`), keyed `base-sync`. Its body follows `SYNC_OUTCOME`
([`source-detection.md`](source-detection.md), "Base sync"):

- `up to date`, `merged cleanly`, `skipped — --no-sync`, `skipped — fork PR`: one bullet line between the anchors, with
  no nested fold. Both fork modes skip base sync and use the unsynced PR head. Only for `{FORK}=yes` say nothing from
  the fork was built or run. For `run-approved` report the actual verification results.
- `merged — N conflicts resolved`: a `- **Base sync:**` bullet plus a nested `<details>` conflict table between the
  anchors, including any version-bump note from the specialist's step 6. The table holds one
  `| File | Disposition | Rationale |` row per conflicted file, each `fix` (`defer` blocks the sync instead).
- `blocked`: never folded. It is the rollup's status banner: a `> [!CAUTION]` alert directly under the heading, wrapped
  in `<!-- agentics:triage:section:base-sync -->`. Phases 1–5 never ran, so there is no `> [!IMPORTANT]` or `> [!TIP]`
  banner, no table, and no drawers. The alert says what the author has to act on, so it carries no run date (GitHub
  shows when the comment was posted):
    - **Title:** `**Base sync blocked (@{PR_AUTHOR})** · {BLOCK_SUMMARY}`. `{BLOCK_SUMMARY}` is
      `{N} file needs a manual merge` (`{N} files need a manual merge` above 1) when the sync deferred `{N}` files, and
      `the merge could not be completed` when no file is to blame, such as a verification failure or a change to a path
      triage never pushes.
    - **Sentence:** says merging `{BASE_BRANCH}` into the branch could not be completed safely, that nothing was pushed,
      and that the review threads and failed checks were not triaged.
    - **Bullets:** one per deferred file, in the order the base-sync specialist reported them, each `` `{path}` — ``
      followed by that file's `intervention_reason` (a lockfile's reason carries its regeneration command). A block with
      no deferred file gets one bullet naming the cause, with the merge commit's short SHA when one exists. Copied check
      output goes through the [shared redaction rule](../../routing/references/contracts/redaction.md#copied-text).
    - **Meta line:** `<sub>Head `{SHORT_SHA}`· Base`{BASE_BRANCH}` `{BASE_SHORT_SHA}`</sub>`, the 8-character PR head
      the sync started from and the base it merged. The branch and worktree holding the attempted merge go in the
      session report, not the comment, because the reader cannot reach them.

```text
<!-- agentics:triage:section:base-sync -->
- **Base sync:** Merged `main` — 2 conflicts resolved (run 2026-09-24). Version bump merged away: `package.json` carries the base's `2.4.0`.
<details><summary>Resolved conflicts (2 files)</summary>

| File | Disposition | Rationale |
| :--- | :--- | :--- |
| `src/token-refresh.ts` | fix | Combined both sides' scheduling changes — base's backoff cap and the PR's jitter fix apply to different code paths. |
| `package.json` | fix | Took the PR's dependency bump; version field reverted to the base's, per the note above. |

</details>
<!-- agentics:triage:section-end:base-sync -->
```

## Body size budget

GitHub rejects a comment body longer than 65,536 characters. The rollup is always **one** comment. When the finished
body is longer than 65,000 characters, shrink it in this order and stop at the first step that fits. Steps 1–3 only
touch sections this run generated fresh (never carried-forward sections):

1. Replace each Checks section's log excerpt with a link to the check run's `details_url`.
2. Collapse each Checks section to one line between its anchors, with no nested `<details>` wrapper:
   `**{subject}** — {outcome}. [Log]({details_url})`.
3. Collapse every remaining freshly generated section to its summary text and a link to the source's own report (for
   example, Checkmarx scan URL), keeping the open and close anchors intact.
4. Only if still over 65,000 characters, collapse carried-forward sections the same way. This is the sole allowed
   exception to byte-for-byte preservation; note the shortened sections in the **Addressed findings** `<sub>` line (or
   under **Run info** if there are no addressed findings).
5. Terminal compaction: shorten free text in **Run info** notes and **Addressed findings** outcome descriptions to fixed
   short forms, then remeasure. Never drop a `Sources & coverage` row, disposition count, or `> [!IMPORTANT]` item, and
   never split into a second comment.
6. **Post the best body that fits:**
    - Under 65,000 characters: post as usual.
    - Between 65,000 and 65,536 characters: post with
      `- **Truncated:** this run's content exceeded GitHub's comment size limit; section and detail text above was shortened to fit.`
      inside **Run info** (directly above `- **Execution:**`).
    - At or over 65,536 characters after steps 1–5: do not post. Report the measured length and shortened sections in
      the session report and record a Phase 7 verification warning (7.1).

## Construction instructions

1. Iterate over all subagent results collected in Phase 4.
2. Build one row per source for **Sources &amp; coverage** per the counting rules. Apply "Prior-row preservation" on
   follow-ups (a fresh command reads no earlier rollup).
3. Compute `**Total**` when the table has `>= 2` rows and `>= 1` counted row (`No new findings`, `Failed`, `Skipped`,
   and `Pending Review` contribute zeros).
4. Verify every counted row balances (`Fixed + Accepted + Dismissed + Needs you == Found`). Route any unmapped
   disposition to `Needs you` and name its raw disposition value.
5. Apply the Phase 5 SHA mapping to every commit reference.
6. Build the `## agentics:triage summary` status banner from the table counts, pushed/current head SHA, and observed
   validation summary: `> [!TIP]` when `{NEEDS} = 0`, otherwise `> [!IMPORTANT]` with one numbered item per decision.
7. Build the Tier 2 drawers in order: **Addressed findings** (open if `<= 10` rows, collapsed above `10`, omitted if 0
   addressed rows), **Sources &amp; coverage** (collapsed), and **Check run details** / **Source details** (collapsed,
   omitted if no threadless sections).
8. Build the Tier 3 **Run info** drawer (`---`, `<h6><details>`): `base-sync` anchored block first, validation details,
   any unavailable/detection/source notes, earlier triage pass link (from Phase 6.4 step 1), supersedes notice (if a
   retired per-source comment by `{LOGIN}` exists), truncation note if applicable, and `- **Execution:** \`{RUN_ID}\``.
9. Fit the body to "Body size budget", then run "Validate before posting" in [rollup-template.md](rollup-template.md).
10. Post with `add_issue_comment` as a new top-level comment opening with `<!-- agentics:triage:rollup -->` and
    `<!-- agentics:triage:execution:{RUN_ID} -->` and closing with `> _Written by an AI agent_` (unless
    `footer: false`). Only a follow-up edits its own execution's rollup in place.

## Prior-row preservation

Carry-forward is local to an execution: it reads only the execution's own rollup, never an earlier rollup on the PR. A
fresh command carries nothing.

**Rule.** A follow-up rebuilds its own rollup from the body it holds. It updates only the rows in **Sources &amp;
coverage**, the affected rows in **Addressed findings**, and any touched anchored sections in **Source details** for the
sources it touched. It then recomputes `**Total**`, the status banner (its alert type, title counts, and numbered
decisions), and drawer summary counts from the resulting rows. Untouched rows, untouched Addressed findings rows,
untouched anchored sections, and the earlier-pass link carry forward byte for byte. A re-checked source with nothing new
becomes `No new findings` (all `—` cells) with a prior-run summary note under **Run info** (for example,
`Checkmarx One: no new findings on this run (prior run: 3 findings, 2 fixed, 1 dismissed as not applicable).`).

> **Marker hygiene.** Multiple distinct markers coexist in a triage run:
>
> - The three rollup markers (`<!-- agentics:triage:rollup -->`, `<!-- triage:rollup -->`, `<!-- triage-summary -->`).
> - The execution key line `<!-- agentics:triage:execution:{RUN_ID} -->`, line 2 of this execution's rollup.
> - Retired per-source markers (read only to decide the `- **Supersedes:**` line in **Run info**).
> - Section anchors `<!-- agentics:triage:section:{key} -->` / `<!-- agentics:triage:section-end:{key} -->`.
> - Thread reply markers `<!-- agentics:triage:reply:{source}:{threadId} -->`.
>
> Check each marker independently using exact-match detection (never substring search).

## Examples

These rendered rollups are what conformance checks. Copy their shape.

**Simple:** one source, everything fixed.

```text
<!-- agentics:triage:rollup -->
<!-- agentics:triage:execution:1790000000-12345 -->

## agentics:triage summary

> [!TIP]
> **Nothing needs you** · 3 fixed
>
> <sub>Head `9c1d2e3f` · Validation: tests passed</sub>

<details open>
<summary><strong>Addressed findings</strong> · 3 fixed</summary>
<dl><dd>

| Finding | Source | Severity | Outcome |
| :--- | :--- | :--- | :--- |
| [Add token refresh jitter](https://github.com/acme/payments-api/pull/230#discussion_r101)<br><sub>`src/token-refresh.ts:44`</sub> | Copilot Review | Important | Fixed · `61b4f677` |
| [Cap retry attempts](https://github.com/acme/payments-api/pull/230#discussion_r102)<br><sub>`src/token-refresh.ts:88`</sub> | Copilot Review | Important | Fixed · `8f510784` |
| [Add backoff boundary test](https://github.com/acme/payments-api/pull/230#discussion_r103)<br><sub>`src/token-refresh.test.ts:19`</sub> | Copilot Review | Minor | Fixed · `9c1d2e3f` |

<sub>3 replies posted · threads are left for you to resolve</sub>

</dd></dl>
</details>

<details>
<summary><strong>Sources &amp; coverage</strong> · 1 completed</summary>
<dl><dd>

| Source | Status | Found | Fixed | Accepted | Dismissed | Needs you |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| Copilot Review | Completed | 3 | 3 | 0 | 0 | 0 |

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
- **Validation:** `npm test` passed (42 tests, 0 failures).
- **Execution:** `1790000000-12345`

</dd></dl>
</details>
</h6>

> _Written by an AI agent_
```

**Later pass:** a later command on a PR that already has a rollup; the earlier-pass link sits inside Run info.

```text
<!-- agentics:triage:rollup -->
<!-- agentics:triage:execution:1790600000-24680 -->

## agentics:triage summary

> [!TIP]
> **Nothing needs you** · 2 fixed
>
> <sub>Head `b4d08f15` · Validation: tests passed</sub>

<details open>
<summary><strong>Addressed findings</strong> · 2 fixed</summary>
<dl><dd>

| Finding | Source | Severity | Outcome |
| :--- | :--- | :--- | :--- |
| [Guard null refresh token](https://github.com/acme/payments-api/pull/230#discussion_r201)<br><sub>`src/token-refresh.ts:52`</sub> | Copilot Review | Important | Fixed · `3e7a91c2` |
| [Extract timeout constant](https://github.com/acme/payments-api/pull/230#discussion_r202)<br><sub>`src/token-refresh.ts:12`</sub> | Copilot Review | Minor | Fixed · `b4d08f15` |

<sub>2 replies posted · threads are left for you to resolve</sub>

</dd></dl>
</details>

<details>
<summary><strong>Sources &amp; coverage</strong> · 1 completed</summary>
<dl><dd>

| Source | Status | Found | Fixed | Accepted | Dismissed | Needs you |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| Copilot Review | Completed | 2 | 2 | 0 | 0 | 0 |

</dd></dl>
</details>

---

<h6>
<details>
<summary>Run info · Base sync: up to date · Earlier pass: 2026-11-04</summary>
<dl><dd>

<!-- agentics:triage:section:base-sync -->
- **Base sync:** Up to date — `main` was already an ancestor of the PR head.
<!-- agentics:triage:section-end:base-sync -->
- **Validation:** `npm test` passed (44 tests, 0 failures).
- **Earlier triage pass:** [rollup of 2026-11-04](https://github.com/acme/payments-api/pull/230#issuecomment-123456)
- **Execution:** `1790600000-24680`

</dd></dl>
</details>
</h6>

> _Written by an AI agent_
```

**Bot Review:** one row per login, with a cross-bot duplicate counted under the owner source's mapping and retaining the
pushed SHA.

```text
<!-- agentics:triage:rollup -->
<!-- agentics:triage:execution:1790000100-23456 -->

## agentics:triage summary

> [!TIP]
> **Nothing needs you** · 3 fixed
>
> <sub>Head `4c1d2e3f` · Validation: tests passed</sub>

<details open>
<summary><strong>Addressed findings</strong> · 3 fixed</summary>
<dl><dd>

| Finding | Source | Severity | Outcome |
| :--- | :--- | :--- | :--- |
| [Guard nil map write](https://github.com/acme/payments-api/pull/230#discussion_r301)<br><sub>`store/cache.go:42`</sub> | Copilot Review | Important | Fixed · `9f07e753` |
| [Guard nil map write](https://github.com/acme/payments-api/pull/230#discussion_r302)<br><sub>`store/cache.go:42`</sub> | Bot Review (chatgpt-codex-connector[bot]) | Important (P1) | Fixed · `9f07e753` (via Copilot Review) |
| [Close response body](https://github.com/acme/payments-api/pull/230#discussion_r303)<br><sub>`client/http.go:71`</sub> | Bot Review (chatgpt-codex-connector[bot]) | Minor (P2) | Fixed · `4c1d2e3f` |

<sub>3 replies posted</sub>

</dd></dl>
</details>

<details>
<summary><strong>Sources &amp; coverage</strong> · 2 completed</summary>
<dl><dd>

| Source | Status | Found | Fixed | Accepted | Dismissed | Needs you |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| Copilot Review | Completed | 1 | 1 | 0 | 0 | 0 |
| Bot Review (chatgpt-codex-connector[bot]) | Completed | 2 | 2 | 0 | 0 | 0 |
| **Total** | | **3** | **3** | **0** | **0** | **0** |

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
- **Execution:** `1790000100-23456`

</dd></dl>
</details>
</h6>

> _Written by an AI agent_
```

**Mixed with partial run and unavailable source:** two active sources, one unresolved decision, Check run details
drawer, and an unavailable source recorded under Run info.

```text
<!-- agentics:triage:rollup -->
<!-- agentics:triage:execution:1790000200-34567 -->

## agentics:triage summary

> [!IMPORTANT]
> **1 needs your decision (@jdoe)** · 6 fixed · 1 accepted
>
> 1. **Important** · [Go suite (macos-15, tools-rest)](https://github.com/acme/payments-api/actions/runs/1/job/2) — `TestRunCycleClassifiesProviderOutcomes` fails non-deterministically with no source fix supported by the run. (`Checks`)
>
> <sub>Head `a1b2c3d4` · Validation: tests passed</sub>

<details open>
<summary><strong>Addressed findings</strong> · 6 fixed · 1 accepted</summary>
<dl><dd>

| Finding | Source | Severity | Outcome |
| :--- | :--- | :--- | :--- |
| [Narrow transaction scope](https://github.com/acme/payments-api/pull/230#discussion_r401)<br><sub>`db/tx.go:31`</sub> | Copilot Review | Important | Fixed · `8bf374e5` |
| [Replay raw batch on retry](https://github.com/acme/payments-api/pull/230#discussion_r402)<br><sub>`db/batch.go:64`</sub> | Copilot Review | Important | Fixed · `c8f94ee4` |
| [Persist emergency record](https://github.com/acme/payments-api/pull/230#discussion_r403)<br><sub>`db/emergency.go:18`</sub> | Copilot Review | Important | Fixed · `8e432a58` |
| [Tighten hand-off scope](https://github.com/acme/payments-api/pull/230#discussion_r404)<br><sub>`api/handoff.go:55`</sub> | Copilot Review | Minor | Fixed · `5857b0b7` |
| [Avoid stale read after write](https://github.com/acme/payments-api/pull/230#discussion_r405)<br><sub>`api/read.go:29`</sub> | Copilot Review | Minor | Fixed · `f9f6e0e3` |
| [Dev-only CORS header](https://github.com/acme/payments-api/pull/230#discussion_r406)<br><sub>`api/cors.go:14`</sub> | Copilot Review | Minor | Accepted (permissive CORS on dev-only endpoint is deliberate) |
| [Format check](https://github.com/acme/payments-api/actions/runs/1/job/1) | Checks | Minor | Fixed · `a1b2c3d4` |

<sub>6 replies posted</sub>

</dd></dl>
</details>

<details>
<summary><strong>Sources &amp; coverage</strong> · 1 completed · 1 partial · 1 unavailable</summary>
<dl><dd>

| Source | Status | Found | Fixed | Accepted | Dismissed | Needs you |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| Copilot Review | Completed | 6 | 5 | 1 | 0 | 0 |
| Checks | Partial | 2 | 1 | — | — | 1 |
| **Total** | | **8** | **6** | **1** | **0** | **1** |

</dd></dl>
</details>

<details>
<summary><strong>Check run details</strong> · 2 sections</summary>
<dl><dd>

<!-- agentics:triage:section:checks:108511819201 -->
<details><summary>Format: fixed (run 2026-10-02)</summary>

**Category:** Formatting · **Tier:** Auto-fix

`npx prettier --check .` failed on one file the base sync merged. Fixed in `a1b2c3d4` by running Prettier on it.

</details>
<!-- agentics:triage:section-end:checks:108511819201 -->

<!-- agentics:triage:section:checks:108511819244 -->
<details><summary>Go suite (macos-15, tools-rest): needs you (run 2026-10-02)</summary>

**Category:** Test · **Tier:** Intervention

The job failed in `TestRunCycleClassifiesProviderOutcomes/needs` (`cycle exit = 1`, empty stderr). This PR changes no Go files, and the identical shard passed on the previous run. [Failed job](https://github.com/acme/payments-api/actions/runs/1/job/2)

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
- **Validation:** `npm run format:check` and `go test ./...` passed locally.
- **Unavailable sources:** GitHub Code Security (`code-scanning` API returned 403 — token lacks `security_events` scope).
- **Execution:** `1790000200-34567`

</dd></dl>
</details>
</h6>

> _Written by an AI agent_
```

**Unattended with a draft-lane source:** Copilot fixes landed; Human Feedback waits for someone to approve replies with
fixed privacy-preserving wording.

```text
<!-- agentics:triage:rollup -->
<!-- agentics:triage:execution:1790000250-11223 -->

## agentics:triage summary

> [!IMPORTANT]
> **1 needs your decision (@jdoe)** · 2 fixed
>
> 1. **Human Feedback:** not handled — replies here need someone to approve them, and no one was present.
>
> <sub>Head `7b2e1f30` · Validation: tests passed</sub>

<details open>
<summary><strong>Addressed findings</strong> · 2 fixed</summary>
<dl><dd>

| Finding | Source | Severity | Outcome |
| :--- | :--- | :--- | :--- |
| [Fix refund rounding](https://github.com/acme/payments-api/pull/230#discussion_r501)<br><sub>`billing/refund.go:27`</sub> | Copilot Review | Important | Fixed · `5a1c0d2e` |
| [Add missing request timeout](https://github.com/acme/payments-api/pull/230#discussion_r502)<br><sub>`client/http.go:41`</sub> | Copilot Review | Important | Fixed · `7b2e1f30` |

<sub>2 replies posted</sub>

</dd></dl>
</details>

<details>
<summary><strong>Sources &amp; coverage</strong> · 1 completed · 1 pending</summary>
<dl><dd>

| Source | Status | Found | Fixed | Accepted | Dismissed | Needs you |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| Copilot Review | Completed | 2 | 2 | 0 | 0 | 0 |
| Human Feedback | Pending Review | — | — | — | — | — |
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
- **Validation:** `go test ./...` passed.
- **Execution:** `1790000250-11223`

</dd></dl>
</details>
</h6>

> _Written by an AI agent_
```

**Blocked:** base sync stopped before any source ran, so the rollup renders only the caution alert with no table and no
drawers.

```text
<!-- agentics:triage:rollup -->
<!-- agentics:triage:execution:1790000300-45678 -->

## agentics:triage summary

<!-- agentics:triage:section:base-sync -->
> [!CAUTION]
> **Base sync blocked (@jdoe)** · 2 files need a manual merge
>
> Merging `main` into this branch could not be completed safely. Nothing was pushed, and the review threads and failed checks on this PR were not triaged.
>
> - `src/token-refresh.ts` — both sides changed the retry logic for different reasons, and the right combination can't be worked out from the commits.
> - `package-lock.json` — lockfiles are never merged automatically; after merging, regenerate it with `npm install --package-lock-only --ignore-scripts`.
>
> <sub>Head `7c1d2e3f` · Base `main` `e7eab7e1`</sub>
<!-- agentics:triage:section-end:base-sync -->

> _Written by an AI agent_
```
