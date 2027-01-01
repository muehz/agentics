# Worked examples

The examples below show six decompose runs. Paths and dates are illustrative. Where an example disagrees with
`SKILL.md`, `SKILL.md` wins. Which inputs this skill accepts, and where the others go, is the `## Don't use when` table
in `SKILL.md`.

For each [approval](approval.md), explain what a yes permits and the risks. Keep the path and exact version available on
request. Showing evidence leaves the offer open. Preserve required standing-order previews and the
[session plan exception](session-plan.md).

## Example 1: an approved spec, from construction to handoff

**Input.** `docs/specs/2026-09/feature-export-csv/spec.md` is approved (`agx flow` reports `spec: approved`). It defines
a CSV export of the orders table, capped at 10,000 rows, with RFC 4180 quoting and three success criteria. The user says
"plan this".

1. **Step 0.** The spec is approved and carries real behavior, acceptance, and scope, so row 11 accepts it. Announce:
   "I'll write the implementation plan for the CSV export."
2. **Step 1.** Run `agx flow enter decompose` (branch is already bound). Read the spec's decisions and do not re-ask
   them. The export is one useful outcome, so the plan has no `## S<n>` sections. The work folder is the spec's folder.
3. **Step 2.** The context map creates `src/export/csv.ts` and `tests/export/csv.test.ts`. It modifies
   `src/export/index.ts`.
4. **Steps 3 and 4a.** Write `plan.md` with `derived-from: [spec.md]`, canonical `- [ ] Complete task-1`..`task-3`
   preamble lines, and plain `- ` acceptance criteria. `task-1` serializes rows (outcome, covers
   `spec.md Success Criteria 1` and `2`). `task-2` wires the `/export.csv` route and depends on `task-1` (outcome,
   covers `spec.md Success Criteria 3`). `task-3` adds an export audit log line and depends on `task-2` (support, covers
   `none`). The draft has `**Result:** not run`.
5. **Step 4b.** The pass asks one round, Q1 and Q2. Q1: does a field that contains a comma round-trip? Answer: yes, per
   the spec's RFC 4180 decision, so `task-1` gains a quoted-comma acceptance case. Q2: should exports stream? Answer:
   no, since the spec caps exports at 10,000 rows. The pass completes, and the plan records it:

    ```markdown
    ## Plan challenge

    **Challenge record:** (1) `plan.md`, task graph, outcome proof, and verification. (2) 2026-09-12, 1 round asked and
    answered, Q1 to Q2. (3) Q1: quoted-comma case added to task-1, source: the user. Q2: no streaming, source: the user,
    citing the spec's row cap. (4) Remaining questions: none. (5) Set aside: none.
    ```

6. **Step 5.** All 10 rows run and pass. Proportionality: the Outcome proof is one command,
   `curl -s http://localhost:3000/export.csv | head -n 1`, which prints the header row `id,customer,total` and could not
   pass without the route and the serializer. The skeleton is `task-1` → `task-2`, with no task ahead of it. The plan
   has 2 outcome tasks and 1 support task, and no signal fired. The coverage check reads each task's `**Covers:**`
   field: 3 items, all covered. The repository has no plan-artifact validator, and the report says so. The plan review
   runs last and returns `READY` with no findings. Every task is marked `**Packet review:** no`: the contract is
   settled, and no security, trust, state-binding, or cross-platform seam is touched.

    ```markdown
    - **Challenged:** yes 2026-09-12
    - **Result:** pass
    - **Coverage:** 3 items, 0 uncovered, 0 partial, 0 orphan tasks, 0 contradictions; blocking: none; waived: none

    <details>
    <summary>Provenance record: written by, validated, plan review, proportionality</summary>

    - **Written by:** `decompose` v4.25.0
    - **Validated:** 2026-09-12, rows 1-10 all run
    - **Plan review:** READY — 0 critical, 0 important, 0 minor, 0 informational, rev 1, run 1
    - **Review scope:** CSV export of orders through the route and serializer
    - **Proportionality:** pass — skeleton `task-1`→`task-2`, 0 tasks ahead of it (0 support); 2 outcome / 1 support
      tasks; signals fired: none

    </details>
    ```

7. **Step 6.** The offer gate passes. Format and stage `plan.md` under `committed` storage and confirm it is in the
   index. Nothing is committed yet. Load tasks into the detected native tracker via `agx flow --for <tool>`. The tier
   check reads the plan: no `Deep` task, two file groups, every modified file exercised by a test, so the tier stays
   routine. Summarize the export, route and audit log in order, the risk of misquoted fields, the quoted-comma test and
   one local commit per task. Ask the plan question. The user says yes. Confirm `plan.md` is unchanged since shown, run
   `agx flow approve plan`, relay the receipt verbatim (`approved: plan.md ...`, `next: execute`), commit `plan.md` on
   the feature branch, report that the plan is reviewed and validated, and route to `execute`.

## Example 2: a declined challenge with a failed validation row

**Input.** `docs/specs/2026-09/feature-retry-uploads/spec.md` is approved (`agx flow` reports `spec: approved`). It asks
for three retries with backoff on upload failure.

1. **Steps 0 to 4a.** The input fits. `agx flow enter decompose` succeeds. The draft has three tasks: `task-1` backoff
   helper, `task-2` retry wrapper, and `task-3` uploader wiring.
2. **Step 4b.** The user says "skip the challenge". State the cost once: missing dependencies or weak verification may
   survive to execution. The user's next reply still declines, so record the decline in `plan.md`:

    ```markdown
    **Challenge record:** (1) `plan.md`; unexamined: the whole written plan (task graph, parallel groups, outcome proof,
    and verification gaps). (2) declined 2026-09-14, no round asked. (3) none. (4) Remaining questions: none. (5) none.
    ```

3. **Step 5.** All 10 rows run. Row 9 fails: `task-3`'s verification step reads "confirm uploads recover", with no run
   command and no expected result. The session cannot fix it without knowing how the user wants the recovery observed:

    ```markdown
    - **Challenged:** declined by user
    - **Result:** failed — row 9: task-3 has no run command or expected result
    ```

4. **Step 6.** The offer gate fails. Save and stage `plan.md` under `committed` storage and hydrate the tracker with
   `agx flow --for <tool>`. Run no `agx flow approve plan`. Report row 9 and what it needs (a command that exercises
   recovery and its expected output). Do not ask the execution question. Do not call the plan validated or reviewed.
5. **Later, same session.** The user supplies `go test ./uploader -run TestRetryFakeBucket`, expected `ok`. Rebuild
   `task-3` around it. Keep the original review. Rerun all ten rows, proportionality, coverage and the validator if
   present. Every row passes, coverage ran and the review stands, so `**Result:** pass`. Keep
   `validated; plan challenge declined`. Report “Waived by the user: plan challenge. The task graph and verification
   gaps went unchallenged.” Summarize delivery, tests, remaining risks and commit cadence before asking the plan
   question. On yes, run `agx flow approve plan`, relay the receipt, commit `plan.md`, and route to `execute`.

## Example 3: an elevated plan from an approved routine-tier spec

**Input.** `docs/specs/2026-09/feature-rate-limit/spec.md` was approved separately in `spec` at routine tier (`agx flow`
reports `spec: approved`).

1. **Steps 0 to 4b.** `agx flow enter decompose` succeeds. The plan has two tasks. `task-1` builds the limiter store in
   `src/auth/limits/`, and `task-2` wires the check into login in `src/auth/login/` and the response in `src/http/`. The
   challenge completes on 2026-09-15.
2. **Step 5.** All 10 rows pass, proportionality passes, coverage finds both items covered, and the plan review returns
   `READY`.
3. **Step 6.** The tier check reads the final plan: three file groups, so the plan raises the tier to elevated. Format,
   stage `plan.md`, and load the tracker with `agx flow --for <tool>`. Summarize the store and login changes, note the
   elevated tier (three file groups), tests, risks, and commit cadence, and ask the plan question. The user says yes.
   Confirm `plan.md` is unchanged, run `agx flow approve plan`, relay the printed receipt verbatim, commit `plan.md` on
   the feature branch, and route to `execute`.

## Example 4: turn by turn, with a decline, a failed checklist, and "execute it anyway"

**Input.** `docs/specs/2026-09/feature-bulk-import/spec.md` is approved. The user opens with "plan this, and then hand
it to execute."

1. Step 0 fits. Announce that the run will write the plan now and ask for its approval once it is checked.
2. Steps 1 to 4a run `agx flow enter decompose` and produce a draft. The user says "skip the challenge." The skill names
   the cost once, as in Example 2. The user declines again, so it records `**Challenged:** declined by user` and
   `declined 2026-09-16, no round asked` in `plan.md`.
3. Step 5 runs all 10 rows. Row 9 fails: `task-2` says "check the imported rows look right", with no command. Nothing in
   this session can fix it, and the result reads `**Result:** failed — row 9: task-2 has no run command`.
4. Lead with the row 9 failure and the risk of accepting incorrect imports. Summarize delivery, verification, commit
   cadence and the waiver: “Waived by the user: plan challenge. Dependencies went unchallenged.” The review found no
   blocker. Save and stage `plan.md`, load the tracker, and ask no approval question.
5. The user replies "execute it anyway." Verify the version shown still matches and every other gate holds. Run
   `agx flow approve plan`, relay the receipt verbatim, commit `plan.md`, and route to `execute`. The record stays
   `**Result:** failed — row 9: task-2 has no run command`, so `execute` reviews every task at Stage 1.

## Example 5: standalone one-task plan from concrete inline requirements

**Input.** On the default branch, the user asks to plan a small standalone change with concrete inline requirements: add
a "Copy link" button to the report toolbar (`src/report/toolbar.tsx`) that copies the current URL, verified by
`npm test -- tests/report/toolbar.test.tsx`. No `intent.md` or `spec.md` exists.

1. **Steps 0 and 1.** Row 11 accepts concrete inline requirements. Create a feature branch first (because
   `agx flow enter` refuses the default branch), then run
   `agx flow enter decompose docs/specs/2026-10/feature-report-copy-link`.
2. **Steps 2 to 4a.** Write `plan.md` with `derived-from: none`, `## Requirements`, one task (`task-1` with
   `- [ ] Complete task-1` and plain `- ` acceptance criteria), and one Risk Notes row.
3. **Steps 4b and 5.** Run the plan challenge, checklist, proportionality check, coverage check
   (`n/a — no sibling source`), and independent plan review (`READY`). Mark `task-1` `**Packet review:** no`.
4. **Step 6.** Format and stage `plan.md`, load the tracker via `agx flow --for <tool>`, summarize the toolbar change,
   test command, risk of copying the wrong URL, and one-commit cadence, and ask the plan question. The user says yes.
   Confirm `plan.md` is unchanged, run `agx flow approve plan`, relay the printed receipt verbatim, commit `plan.md`,
   and route to `execute`.

## Example 6: a corrected dependency and a pause

The reviewer returns `REVISE` because the export task can run before its counter exists. Keep `REVISE` (rev 1, run 1)
and its original counts in `**Plan review:**`. In `## Provenance`, add a `**Review correction:**` line naming the
Important finding, the added producer dependency, the updated parallel group, and the observed recheck results. Recheck
the graph, task index, parallel groups, and coverage against the tasks. Format and stage `plan.md` under `committed`
storage. The user pauses without approving.

On resume, verify that every Critical and Important finding from the `REVISE` review still has a matching verified
`**Review correction:**` entry against the current `plan.md` tasks and coverage. With proof intact, load the tracker via
`agx flow --for <tool>`, show the corrected plan, tests, remaining risk of stale counts and one commit per task, and ask
once whether to begin. On yes, run `agx flow approve plan`, relay the receipt verbatim, commit `plan.md`, and route to
`execute`.
