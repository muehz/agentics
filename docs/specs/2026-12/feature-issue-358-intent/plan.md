---
derived-from: [spec.md]
---

# Plan: handle Claude Code command_lifecycle stream-json events in the eval engine

> **For execution:** Use the `execute` skill. It implements tasks one at a time and parallelizes verified-independent
> groups.

**Goal:** All five Claude `stream-json` consumers in `.github/tools/src/evals/` accept `command_lifecycle`-wrapped
transcripts while preserving fail-closed rejection and Go parity, verified by passing `npm run test:evals`,
`npm run test:typecheck`, `npm run test:boundaries`, `npm run plugin:validate`, and a targeted single-scenario live
Claude Code `2.1.358` smoke cycle (`--baseline none`).

**Why now:** Claude Code `2.1.358` wraps `stream-json` transcripts in leading `queued`/`started` and trailing
`completed` `command_lifecycle` events, causing every Claude `evals cycle` subject run to fail with
`invalid claude output: expected one result document`.

**Biggest risk:** Framing or error-precedence drift between the pre-parsed and streaming paths could regress one of the
38 recorded Go-parity cases in `response-core.win32.json` or silently drop `usage` or `resolved_model`; mitigated by
centralizing classification in `.github/tools/src/evals/evidence/claude-stream.ts`, exercising both paths with positive
and fail-closed negative tests, and running a live `2.1.358` smoke cycle.

**Size:** 6 tasks (5 outcome, 1 support) in 5 parallel groups, with the skeleton path `task-1` to `task-5`.

**Outcome proof:** Run `npm run test:evals && npm run test:typecheck && npm run test:boundaries && npm run plugin:validate`
followed by
`node .github/tools/src/evals/cli/main.ts cycle --skill intent --scenarios happy --baseline none --claude claude-haiku-5-5 --out .github/evals/runs/smoke-issue-358`
(run by user on local authenticated Claude Code `2.1.358` host): `npm run test:evals` exits 0 with `fail 0` and
`cancelled 0` across all five consumers' positive and fail-closed negative tests (including all 38 Go-parity cases),
`npm run test:typecheck` reports 0 errors, `npm run test:boundaries` prints `boundaries: 0 failures`,
`npm run plugin:validate` passes (with documented Windows host traps checked in CI when present), and the live Claude
Code `2.1.358` smoke cycle completes without `invalid claude output: expected one result document` and writes
scorecard(s) with `grading.subject.resolved_model` and `observed_usage.subject` populated.

**Skeleton path:** `task-1` → `task-2`, `task-3` → `task-4` → `task-5`.

**Dispatch surface:** Antigravity

**Scope:**

- **In scope:** Create `.github/tools/src/evals/evidence/claude-stream.ts` and update all five Claude `stream-json`
  consumers (`response-core.ts`, `todos.ts`, `usage.ts`, `run.ts`, `grading-evidence.ts`) with positive and fail-closed
  negative tests, full repository validation suites, and one targeted single-scenario live Claude Code `2.1.358` smoke
  cycle (`--baseline none`).
- **Out of scope:** Non-Claude providers (`codex`, `copilot`, `agy`), relaxing single-document `--output-format json`
  validation or `provider/session.ts` `session_id` checks, `provider/resolved-model.ts`, `observation/stage.ts`,
  `docs/ENGINE.md` L696, and full paired live baseline cycles.
- **Non-negotiables:** Strict `command_lifecycle` allowlist with phase-specific `state` (`queued`/`started` leading,
  `completed` trailing) and strict single-key exact `"type"`/`"state"`, all 38 recorded Go-parity cases in
  `response-core.win32.json` unchanged, every negative test proven to fail when its check or fix is removed, and
  public-repo hygiene (no real UUIDs, session IDs, or private logs in fixtures or commits).

## Task index

| ID     | Task                                                          | Role    | Tier     | Target model  | Effort  | Dependencies           | Parallel group |
| ------ | ------------------------------------------------------------- | ------- | -------- | ------------- | ------- | ---------------------- | -------------- |
| task-1 | Implement shared Claude stream-json framing helper            | outcome | Standard | gemini-4-neon | unbound | none                   | A              |
| task-2 | Handle command_lifecycle-wrapped streams in response-core     | outcome | Standard | gemini-4-neon | unbound | task-1                 | B              |
| task-3 | Skip leading command_lifecycle wrappers in Claude todo replay | outcome | Standard | gemini-4-neon | unbound | task-1                 | B              |
| task-4 | Extract Claude usage from command_lifecycle-wrapped streams   | outcome | Standard | gemini-4-neon | unbound | task-1, task-2         | C              |
| task-5 | Wire wrapped streams into subject resolved_model and replay   | outcome | Standard | gemini-4-neon | unbound | task-1, task-2, task-4 | D              |
| task-6 | Run full validation suites and live Claude Code 2.1.358 smoke | support | Standard | gemini-4-neon | unbound | task-3, task-5         | E              |

---

## Provenance

- **Challenged:** yes 2026-12-28
- **Result:** pass
- **Coverage:** 8 items, 0 uncovered, 1 partial, 0 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.2
- **Validated:** 2026-12-28 — rows 1-10 all run
- **Plan review:** READY — 0 critical, 0 important, 4 minor, 3 informational, rev 1, run 1
- **Review scope:** all 6 tasks (`task-1` to `task-6`) and delivery approach for `spec.md`
- **Plan review finding (presented):** Proportionality and role counts confirmed: 5 outcome, 1 support, all 5 signals clear (Size / Skeleton path / Provenance / Tasks; all 4 Minor and 2 wording Informational findings were applied before staging)
- **Proportionality:** pass — skeleton `task-1`→`task-5`, 0 tasks ahead of it (0 support); 5 outcome / 1 support tasks;
  signals fired: none

</details>

---

## Plan challenge

**Challenge record:**

1. Target `plan.md`, scope delivery boundaries, missing work, dependency and parallel-group soundness, Outcome proof,
   verification gaps, implementation targets, and proportionality for all 6 tasks derived from approved `spec.md`.
2. Executed 2026-12-28, 0 rounds asked.
3. Resolutions:
   - **Delivery boundaries:** Single shippable increment confirmed via the increment test — all five Claude `stream-json`
     consumers share `.github/tools/src/evals/evidence/claude-stream.ts` and jointly make a Claude Code `2.1.358` eval
     cycle succeed with response, todos, usage, `resolved_model`, and delivery receipts (settled by `spec.md`
     `## Solution` and `intent.md` Q2).
   - **Dependency and parallel graph:** Repository inspection of `.github/tools/src/evals/provider/response.ts:113-129`,
     `.github/tools/src/evals/provider/usage.test.ts:70-95`, and
     `.github/tools/src/evals/run/grading-evidence.test.ts:56-160` showed that `usage.test.ts` exercises
     `decodeOutput({ lane: "claude" }, ...)` (which calls `response-core.ts` first) and `grading-evidence.test.ts` runs
     `runFixture` end-to-end through `observeTurn`, `decodeRetainedOutput`, and `reportedModel`. Therefore `task-4`
     depends on `task-1, task-2` and `task-5` depends on `task-1, task-2, task-4`; only `task-2` and `task-3` run
     concurrently in Group B on disjoint files and independent test runners.
   - **Missing work check:** Repository lookup confirmed `.github/tools/src/evals/provider/json-stream.ts:1-4` re-exports
     the exact `JsonValue` type from `../evidence/json-stream.ts`, `.gitignore:213` ignores `/.github/evals/runs/`,
     `.github/tools/src/evals/scripts/check-tracked-javascript.ts` scans only tracked JS files (leaving the untracked
     probe script harmless unless staged), and `spec.md` `## Further Notes` empirically confirmed consistent `session_id`
     across all `command_lifecycle` events so `provider/session.ts` needs no changes.
   - **Verification and host traps:** Single-file `node --test .github/tools/src/evals/evidence/todos.test.ts` verified
     from repo root (`pass 7`, `fail 0`). `CONTRIBUTING.md:196-215` documents native Windows host traps in unrelated
     `hooks/go` and `test:tools` (`npm < 12.2.2`, symlink test); `task-6` records CI (Linux/macOS) as the fallback runner
     for those unrelated host traps and names the user's authenticated Claude Code `2.1.358` host as runner for the live
     smoke cycle.
   - **Proportionality and coverage:** Removal test against **Outcome proof** classifies `task-1` through `task-5` as
     `outcome` and `task-6` as `support` (0 support tasks ahead of skeleton path; 1 support < 5 outcome). `spec.md`
     Success Criteria 8 traces to `task-6` (`support`), yielding 1 non-blocking `partial` coverage warning and 0
     uncovered or blocking items.
4. Remaining questions: none.
5. Concerns weighed and set aside:
   - Parallelizing `task-4` or `task-5` alongside `task-2` (`judged-not-worth-acting` — unsafe because `decodeOutput`
     and `runFixture` execute `response-core.ts` before `usage.ts` and `run.ts`, so parallel execution would fail until
     `task-2` lands).
   - Splitting `run/run.ts` and `run/grading-evidence.ts` into two tasks (`judged-not-worth-acting` — both edits are
     6-8 lines and share `.github/tools/src/evals/run/grading-evidence.test.ts`, so splitting adds dispatch overhead
     with no parallelism gain).
   - Running a full paired live baseline cycle (`resolved-by-answer` — `intent.md` Q3 and `spec.md` `## Scope Decisions`
     settle the live verification bar at one single-scenario `--baseline none` smoke cycle).

## Approaches considered

**Architecture:** Place one pure, I/O-free Claude `stream-json` framing helper at
`.github/tools/src/evals/evidence/claude-stream.ts` (importing only `JsonValue` from `./json-stream.ts`), preserving the
internal acyclic `encoding` → `evidence` → `provider` → `run` import direction within the `tools` area. All five
consumers (`provider/response-core.ts`, `evidence/todos.ts`, `provider/usage.ts`, `run/run.ts`, and
`run/grading-evidence.ts`) call this shared module for wrapper classification and terminal-result framing while keeping
single-document `--output-format json` Go-parity decoding untouched (`spec.md` `## Solution` Section 1).

**Tech Stack:** TypeScript `7.1.2` (native Node.js ESM `.ts` execution under Node `>=26.13.1`), `node:test` and
`node:assert/strict` (invoked via `node --test` and `.github/tools/src/scripts/node-test.ts`), npm workspace
`.github/tools`, and existing `evidence/json-stream.ts` / `provider/json-stream.ts` streaming JSON decoders. No new
external dependencies.

**Existing tools checked:**

- **Claude `stream-json` framing state machine (`.github/tools/src/evals/evidence/claude-stream.ts`):** Checked
  `.github/tools/src/evals/evidence/json-stream.ts` (`decodeValues` / `decodeStruct` / `structField` — lower-level JSON
  stream tokenizer and case-folding Go-style struct decoder with no event-sequence framing and intentional last-key-wins
  case folding instead of strict single-key exact `"type"`/`"state"`), `.github/tools/src/evals/provider/response-core.ts`
  (`streamStart` / `firstClaude` — lives under `provider/`, which `evidence/todos.ts` cannot import without creating a
  layer cycle, and assumes index 0 is `system` and last value is `result`), `.github/tools/src/evals/evidence/todos.ts`
  (`opensWithSystemEvent` — uses `JSON.parse` last-key-wins on element 0 only), and
  `.github/tools/src/evals/provider/usage.ts` (`terminalResult` — inspects only `values.at(-1)` with no stream-envelope
  framing). None can serve as the single shared strict framing state machine across `evidence/`, `provider/`, and `run/`.

**Chosen shape and rejected alternatives:**

- **Chosen (`spec.md` `## Solution` and `## Scope Decisions`):** One shared pure framing helper (`task-1`), followed by
  independent parallel updates to `response-core.ts` (`task-2`) and `todos.ts` (`task-3`), then `usage.ts` (`task-4`,
  after `task-2` so `decodeOutput` tests pass), then `run.ts` + `grading-evidence.ts` (`task-5`, combined because both
  are small edits verified through `.github/tools/src/evals/run/grading-evidence.test.ts`), ending with the full
  validation and live smoke task (`task-6`).
- **Rejected:** Duplicating `command_lifecycle` predicates in `evidence/todos.ts` and `provider/` modules (rejected in
  `spec.md` `## Scope Decisions` due to drift risk across consumers); running `task-4` or `task-5` concurrently with
  `task-2` (rejected because their integration seams `decodeOutput` and `runFixture` depend on `response-core.ts`);
  splitting `run.ts` and `grading-evidence.ts` across two tasks (rejected because they share one test file and fit one
  agent turn together).
- **Increment test result:** Single shippable increment — no subset of the five consumers delivers an independently
  complete Claude Code `2.1.358` eval cycle (response, todos, usage, `resolved_model`, and delivery receipts all depend
  on the same framing fix), so this plan uses `## Tasks` rather than slices.

## Dependency Graph

```mermaid
flowchart LR
    task-1["task-1: Shared claude-stream framing"]
    task-2["task-2: response-core framing"]
    task-3["task-3: todos leading wrappers"]
    task-4["task-4: usage extraction"]
    task-5["task-5: run resolved_model and replay"]
    task-6["task-6: Validation suites and live smoke"]
    task-1 --> task-2
    task-1 --> task-3
    task-1 --> task-4
    task-2 --> task-4
    task-1 --> task-5
    task-2 --> task-5
    task-4 --> task-5
    task-3 --> task-6
    task-5 --> task-6
```

**Middle-task failure impact:**

- If `task-1` fails, all downstream tasks (`task-2`, `task-3`, `task-4`, `task-5`, `task-6`) are blocked.
- If `task-2` fails, `task-4`, `task-5`, and `task-6` are blocked; `task-3` can still complete and verify independently.
- If `task-3` fails, only `task-6` is blocked; `task-2`, `task-4`, and `task-5` are unaffected.
- If `task-4` fails, `task-5` and `task-6` are blocked; `task-3` is unaffected.
- If `task-5` fails, only `task-6` is blocked.

## Parallel Groups

| Group | Tasks          | Can run concurrently because...                                                                                            |
| ----- | -------------- | -------------------------------------------------------------------------------------------------------------------------- |
| A     | task-1         | Creates the shared framing module imported by all downstream consumer tasks.                                               |
| B     | task-2, task-3 | Different files (`provider/response*.ts` vs `evidence/todos*.ts`), no shared mutable state, independent `node --test` run. |
| C     | task-4         | Depends on `task-1` and `task-2` (`usage.test.ts` exercises `decodeOutput` through `provider/response-core.ts`).           |
| D     | task-5         | Depends on `task-1`, `task-2`, and `task-4` (`grading-evidence.test.ts` runs `runFixture` end-to-end).                     |
| E     | task-6         | Support verification task; depends on all outcome tasks completing (`task-3` and `task-5`, transitively `task-1`–`task-5`). |

## Risk Notes

| Risk                                                                                                   | Impact | Mitigation                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------ | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Regressing one of the 38 recorded Go-parity cases in `response-core.win32.json`                        | H      | Route non-`system`/non-leading-`command_lifecycle` first events to `{ kind: "single" }` and decode `frame.value` before checking `frame.extra \|\| error`. Recovery: run `response-core.test.ts` and restore precedence.   |
| Error or classification drift between pre-parsed (`ParsedJsonStream`) and streaming (`decodeStream`)   | H      | Test every positive and negative case on both pre-parsed and streaming inputs in `response-core.test.ts`, `response.test.ts`, and `usage.test.ts`. Recovery: isolate the diverging case and align to `spec.md` §2 and §4.  |
| Silent drop of `resolved_model` or `observed_usage.subject` on wrapped or pre-`system` `isReplay` runs | M      | Classify `answer.values` in `run.ts:2071-2077`; assert scorecard, `lane.end`, and usage. Recovery: trace `answer.values` through `run.ts`/`grading-evidence.ts`, fix or revert, and rerun `grading-evidence.test.ts`/smoke.  |
| Live Claude Code `2.1.358` smoke cycle unavailable, unauthenticated, or emitting an unknown state      | M      | `task-6` runs on the user's authenticated host with network access; never weaken the allowlist if a new state appears. Recovery: delete partial `.github/evals/runs/smoke-issue-358`, report captured events, revisit spec.  |
| Native Windows host traps in unrelated `plugin:validate` tests (`CONTRIBUTING.md:196-197`)             | L      | Run `npm run test:evals`, `test:typecheck`, `test:boundaries`, and `plugin:validate:fast` locally first; if Windows-only `hooks/go` or `test:tools` (`npm < 12.2.2`/symlink) traps fail, verify full `plugin:validate` CI.   |
| Accidentally staging untracked `.github/tools/src/evals/provider/prototype-claude-lifecycle.mjs`       | L      | Stage only listed task files (`check-tracked-javascript.ts` rejects tracked `.mjs` under `src/evals/`). Recovery: `git reset HEAD -- .github/tools/src/evals/provider/prototype-claude-lifecycle.mjs`; delete only on ask.  |

## Divergences

- **2026-12-28, execute SC6 correction, task-2 files** — Added regression tests in
  `.github/tools/src/evals/cli/verbs/queue-probe.test.ts`, `.github/tools/src/evals/trigger/attempt.test.ts`, and
  `.github/tools/src/evals/run/run-failures.test.ts` in `ba97afbf`. The existing decoder tests could not distinguish
  requests for one JSON document from streaming requests. All six caller tests reproduced the gate finding before
  the fix. Reconciled: 2026-12-28.

- **2026-12-28, execute SC6 correction, task-2 files** — Updated `.github/tools/src/evals/provider/response.ts`,
  `.github/tools/src/evals/cli/verbs/queue.ts`, `.github/tools/src/evals/trigger/attempt.ts`, and
  `.github/tools/src/evals/run/run.ts` in `68e2eeff`. Only the callers know when they request one JSON document.
  They now pass that requirement to the shared decoder. Streaming subjects retain both wrapped and unwrapped
  support. Reconciled: 2026-12-28.

- **2026-12-28, execute SC6 correction, task-2 files** — Added `.github/tools/src/evals/observation/run.test.ts`
  coverage in `bdc8fc4d`. The observation grader uses a separate path from the cycle grader, even when the subject
  runs with Claude task tools. Six negative tests failed before the fix and both valid controls passed.
  Reconciled: 2026-12-28.

- **2026-12-28, execute SC6 correction, task-2 files** — Changed only the `decodeOutput` call in
  `.github/tools/src/evals/observation/stage.ts` in `8150d8f9` with explicit user approval. The observation grader
  and ordinary Claude subjects request one document. Task-tool subjects still accept streams. The original
  `resolvedModel` behavior is unchanged. Reconciled: 2026-12-28.

## Documentation impact

none

---

## Tasks

### Task 1: Implement shared Claude stream-json framing helper

**ID:** task-1 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes —
defines external provider stdout trust-boundary framing predicates and state machine **Covers:** spec.md Success
Criteria 6, spec.md Success Criteria 7

**Target model:** gemini-4-neon

**Effort:** unbound

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/evals/evidence/claude-stream.ts`
- Test: `.github/tools/src/evals/evidence/claude-stream.test.ts`

**Acceptance Criteria:**

- [ ] `.github/tools/src/evals/evidence/claude-stream.ts` imports only `JsonValue` from `./json-stream.ts` and exports
      `ClaudeStreamFrame`, `isClaudeCommandLifecycle`, `isClaudeSystemEvent`, and `classifyClaudeStream` matching
      `spec.md` Section 1 (`### 1. Shared Claude stream-json Framing Module`).
- [ ] All 7 rows of the `spec.md` Section 1 Stream State Table and strict single-key exact `"type"` / `"state"` rules
      pass in `.github/tools/src/evals/evidence/claude-stream.test.ts`, with every negative case verified to fail when
      its guard predicate is temporarily removed.
- [ ] Tests pass: `node --test .github/tools/src/evals/evidence/claude-stream.test.ts` exits 0 with `fail 0` and
      `cancelled 0`.

**Steps:**

<details>
<summary>Steps 1-5: Write framing tests, confirm failure, implement helper, verify tests and guards</summary>

**Step 1: Write the failing unit tests**

Test file: `.github/tools/src/evals/evidence/claude-stream.test.ts`. Decode JSON fixtures via `decodeValues` from
`./json-stream.ts` (using only synthetic non-UUID placeholders) and add cases covering every rule in `spec.md` Section 1
(`Event Classification Predicates`, `Internal Framing Contract`, and `Stream State Table`):

- Empty sequence `[]` → `classifyClaudeStream([])` returns `{ kind: "empty" }`.
- Single-document non-stream openings (`result` alone, `result` + `{}` or trailing `command_lifecycle`, `{"type":3}`,
  `{"type":"other"}`, out-of-phase leading `command_lifecycle` with `state: "completed"`, duplicate or case-folded
  `"type"` such as `{"type":"bad","TYPE":"result"}` or `{"type":"other","type":"system"}`) → returns
  `{ kind: "single", value: values[0], extra: values.length > 1 }`.
- Valid unwrapped `stream-json` (`system`, `assistant`, `result`) and wrapped `stream-json` (leading `queued` and/or
  `started`, `system`, body events including `user`, `assistant`, `rate_limit_event`, secondary `system` such as
  `thinking_tokens`, and mid-stream `command_lifecycle` with any `state`, first `result`, zero or more trailing
  `completed` `command_lifecycle`) → returns `{ kind: "stream", result }`.
- Negative `lifecycle-only`: one or more leading `command_lifecycle` (`queued`/`started`) followed by EOF → returns
  `{ kind: "invalid", reason: "lifecycle-only" }`.
- Negative `missing-system`: leading `command_lifecycle` (`queued`/`started`) followed by `result`, `{"type":"other"}`,
  a non-object, an out-of-phase `command_lifecycle` (`state: "completed"`), or duplicate `"type"` (`{"type":"system","type":"system"}`)
  → returns `{ kind: "invalid", reason: "missing-system" }`.
- Negative `missing-result`: `command_lifecycle("leading")*` + `system` reaching EOF with no strict single-key exact
  `"type": "result"` (including `system` alone, `system` + `assistant` + trailing `completed`, `{"type":"other","type":"result"}`,
  and `{"type":"bad","TYPE":"result"}`) → returns `{ kind: "invalid", reason: "missing-result" }`.
- Negative `invalid-sequence`: valid opening + `result` followed by a second `result`, `{"type":"other"}`, or a trailing
  `command_lifecycle` with `state: "queued"`, `"started"`, `"cancelled"`, missing `state`, non-string `state`, duplicate
  `"state"`, or duplicate `"type"` → returns `{ kind: "invalid", reason: "invalid-sequence" }`.
- Direct predicate checks for `isClaudeSystemEvent` and `isClaudeCommandLifecycle(value, "leading" | "trailing")`
  verifying non-objects, missing/duplicate/case-folded `"type"` or `"state"`, and phase-specific state allowlists.

**Step 2: Run test to verify it fails**

Run: `node --test .github/tools/src/evals/evidence/claude-stream.test.ts` Expected: FAIL (`ERR_MODULE_NOT_FOUND` for
`./claude-stream.ts`).

**Step 3: Write minimal implementation**

Create `.github/tools/src/evals/evidence/claude-stream.ts` implementing the exact contract from `spec.md` Section 1
(`### 1. Shared Claude stream-json Framing Module`), importing only `type JsonValue` from `./json-stream.ts`. Follow
this logic:

```pseudocode
FUNCTION singleExactStringMember(value, keyName):
  IF value.kind != "object" OR value.members is absent THEN RETURN undefined
  count = 0
  matched = undefined
  FOR EACH [key, entry] IN value.members:
    IF key == keyName THEN
      count = count + 1
      IF count > 1 THEN RETURN undefined
      matched = entry
  IF count != 1 OR matched.kind != "string" THEN RETURN undefined
  RETURN matched.value

FUNCTION isClaudeSystemEvent(value):
  RETURN singleExactStringMember(value, "type") == "system"

FUNCTION isClaudeCommandLifecycle(value, position):
  IF singleExactStringMember(value, "type") != "command_lifecycle" THEN RETURN false
  state = singleExactStringMember(value, "state")
  IF position == "leading" THEN RETURN state == "queued" OR state == "started"
  RETURN state == "completed"

FUNCTION isClaudeResultEvent(value):
  RETURN singleExactStringMember(value, "type") == "result"

FUNCTION classifyClaudeStream(values):
  IF values.length == 0 THEN RETURN { kind: "empty" }
  first = values[0]
  IF NOT isClaudeSystemEvent(first) AND NOT isClaudeCommandLifecycle(first, "leading") THEN
    RETURN { kind: "single", value: first, extra: values.length > 1 }
  index = 0
  WHILE index < values.length AND isClaudeCommandLifecycle(values[index], "leading"):
    index = index + 1
  IF index == values.length THEN RETURN { kind: "invalid", reason: "lifecycle-only" }
  IF NOT isClaudeSystemEvent(values[index]) THEN RETURN { kind: "invalid", reason: "missing-system" }
  index = index + 1
  result = undefined
  WHILE index < values.length:
    IF isClaudeResultEvent(values[index]) THEN
      result = values[index]
      index = index + 1
      BREAK
    index = index + 1
  IF result is undefined THEN RETURN { kind: "invalid", reason: "missing-result" }
  WHILE index < values.length:
    IF NOT isClaudeCommandLifecycle(values[index], "trailing") THEN
      RETURN { kind: "invalid", reason: "invalid-sequence" }
    index = index + 1
  RETURN { kind: "stream", result }
```

**Step 4: Run test to verify it passes**

Run: `node --test .github/tools/src/evals/evidence/claude-stream.test.ts` Expected: PASS (`fail 0`, `cancelled 0`).

**Step 5: Verify negative tests fail when checks are removed**

Temporarily weaken each key guard (single-key `"type"` check, phase-specific `"state"` allowlist, and post-`result`
trailing check) one at a time, run `node --test .github/tools/src/evals/evidence/claude-stream.test.ts` to confirm the
corresponding negative tests fail, then restore the exact implementation and re-run to confirm PASS (`fail 0`,
`cancelled 0`).

</details>

---

### Task 2: Handle command_lifecycle-wrapped streams in response-core

**ID:** task-2 **Dependencies:** task-1 **Parallel group:** B **Tier:** Standard **Role:** outcome **Packet review:**
yes — modifies external provider stdout answer and structured-output parser with Go-parity precedence **Covers:**
spec.md Success Criteria 1, spec.md Success Criteria 6, spec.md Success Criteria 7 **Reproduction:**
`extractProviderOutput("claude", raw)` and `decodeOutput({ lane: "claude" }, raw)` throw
`expected one result document` on a Claude Code `2.1.358` `stream-json` transcript wrapped in leading
`command_lifecycle` (`queued`/`started`) and trailing `command_lifecycle` (`completed`) events.

**Target model:** gemini-4-neon

**Effort:** unbound

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/provider/response-core.ts`
- Test: `.github/tools/src/evals/provider/response-core.test.ts`
- Test: `.github/tools/src/evals/provider/response.test.ts`

**Acceptance Criteria:**

- [ ] `extractProviderOutput("claude", raw, parsed?)`, `extractClaudeStructuredOutput(raw, parsed?)`, `decodeOutput`,
      and `decodeRetainedOutput` accept wrapped Claude `stream-json` transcripts (leading `queued`/`started`, mid-stream
      `command_lifecycle`, trailing `completed`) and reject all invalid sequences per `spec.md` Section 2 identically on
      both pre-parsed (`ParsedJsonStream`) and direct streaming (`decodeStream`) paths.
- [ ] All 38 recorded Go-parity cases in `.github/tools/src/evals/provider/fixtures/recorded-cases/response-core.win32.json`
      and unwrapped pre-`2.1.358` streams pass unchanged.
- [ ] Tests pass:
      `node --test .github/tools/src/evals/provider/response-core.test.ts .github/tools/src/evals/provider/response.test.ts`
      exits 0 with `fail 0` and `cancelled 0`.

**Steps:**

<details>
<summary>Steps 1-5: Write wrapped/negative tests, confirm red, update response-core, verify parity</summary>

**Step 1: Write the failing tests**

Test files: `.github/tools/src/evals/provider/response-core.test.ts` and
`.github/tools/src/evals/provider/response.test.ts`. Add cases exercising BOTH direct `Uint8Array` streaming and
`parseJsonStream(raw)` (`ParsedJsonStream`) inputs for `extractProviderOutput("claude", ...)`,
`extractClaudeStructuredOutput(...)`, `decodeOutput`, and `decodeRetainedOutput`:

- Wrapped free-text and structured-output Claude `stream-json` with leading `queued`/`started`, `system`, mid-stream
  `command_lifecycle` (arbitrary `state`), `assistant`, `result` (preserving raw structured bytes), and trailing
  `completed` → returns exact `result` / `structured_output` bytes on both streaming and pre-parsed paths.
- Negative single-document trailing `command_lifecycle` without `system` (`result` + `command_lifecycle(completed)`) and
  `result` + `{broken` → throws `expected one result document` on both paths.
- Negative `lifecycle-only` (`queued`, `started` then EOF) and `missing-result` (`system` + `assistant` + `completed`,
  or `system` + `{"type":"other","type":"result",...}`, or `system` + `{"type":"bad","TYPE":"result",...}`) → throws
  `missing successful result` on both paths.
- Negative `missing-system` (`queued` + `result`, `queued` + `{"type":"other"}`, `queued` + `{"type":"system","type":"system"}`)
  and `invalid-sequence` (second `result`, post-`result` `{"type":"other"}`, trailing `command_lifecycle` with
  `"queued"`, `"started"`, `"cancelled"`, missing/non-string/duplicate `state`) → throws `invalid event sequence` on both
  paths.
- Negative leading `command_lifecycle` with `state: "completed"` followed by `system` + `result` → enters single-document
  path and throws `expected one result document`.
- Negative malformed JSON anywhere inside a wrapped stream (`queued`, `system`, `{broken`) → throws the JSON syntax
  error on both paths.

**Step 2: Run tests to verify failure**

Run:
`node --test .github/tools/src/evals/provider/response-core.test.ts .github/tools/src/evals/provider/response.test.ts`
Expected: FAIL (`expected one result document` on the new wrapped-stream tests and framing-error mismatches on the new
negative tests).

**Step 3: Write minimal implementation**

Update `.github/tools/src/evals/provider/response-core.ts` (replacing `streamStart` and `firstClaude` at
`.github/tools/src/evals/provider/response-core.ts:124-187`) to import `classifyClaudeStream`,
`isClaudeCommandLifecycle`, and `isClaudeSystemEvent` from `../evidence/claude-stream.ts` per `spec.md` Section 2
(`### 2. Answer and Structured-Output Extraction`):

```pseudocode
FUNCTION decodeClaudeFrame(raw, frame, trailingSyntaxError):
  IF frame.kind == "single" THEN
    result = decode(frame.value, "claude", decodeClaudeValue)
    IF frame.extra OR trailingSyntaxError THEN FAIL "expected one result document"
    IF result.type != "result" OR result.subtype != "success" OR result.isError != false THEN
      FAIL "missing successful result"
    RETURN result
  IF trailingSyntaxError is present THEN FAIL streamError(raw, trailingSyntaxError)
  IF frame.kind == "invalid" THEN
    IF frame.reason == "lifecycle-only" OR frame.reason == "missing-result" THEN
      FAIL "missing successful result"
    FAIL "invalid event sequence"
  result = decode(frame.result, "claude", decodeClaudeValue)
  IF result.type != "result" OR result.subtype != "success" OR result.isError != false THEN
    FAIL "missing successful result"
  RETURN result

FUNCTION firstClaude(raw, parsed):
  IF parsed is provided THEN
    IF parsed.values is empty THEN
      IF parsed.error is present THEN FAIL streamError(raw, parsed.error)
      FAIL "EOF"
    frame = classifyClaudeStream(parsed.values)
    RETURN decodeClaudeFrame(raw, frame, parsed.error)

  stream = decodeStream(raw)
  first = next(stream) (on syntax error: FAIL streamError(raw, e))
  IF first.done THEN FAIL "EOF"
  IF NOT isClaudeSystemEvent(first.value) AND NOT isClaudeCommandLifecycle(first.value, "leading") THEN
    // Lazy single-document path preserves claude-type-before-second precedence
    result = decode(first.value, "claude", decodeClaudeValue)
    TRY next = stream.next() CATCH -> FAIL "expected one result document"
    IF NOT next.done THEN FAIL "expected one result document"
    IF result.type != "result" OR result.subtype != "success" OR result.isError != false THEN
      FAIL "missing successful result"
    RETURN result
  values = [first.value]
  DRAIN remaining values from stream into values (on syntax error: FAIL streamError(raw, e))
  RETURN decodeClaudeFrame(raw, classifyClaudeStream(values), undefined)
```

Leave `decodeAgyEnvelope`, `extractAgyStructuredOutput`, `detectAgyCompaction`, and `codex`/`copilot` branches in
`extractProviderOutput` untouched.

**Step 4: Run tests to verify pass**

Run:
`node --test .github/tools/src/evals/provider/response-core.test.ts .github/tools/src/evals/provider/response.test.ts`
Expected: PASS (`fail 0`, `cancelled 0`, all 38 Go-parity subtests green).

**Step 5: Verify negative tests fail when checks are removed**

Confirm that bypassing the `frame.kind === "invalid"` or single-document `frame.extra` / trailing-error check causes the
new negative tests to fail, then restore and re-run the test command to confirm PASS (`fail 0`, `cancelled 0`).

</details>

---

### Task 3: Skip leading command_lifecycle wrappers in Claude todo replay

**ID:** task-3 **Dependencies:** task-1 **Parallel group:** B **Tier:** Standard **Role:** outcome **Packet review:**
yes — touches external provider stdout parsing at the Claude stream-json framing boundary **Covers:** spec.md Success
Criteria 2, spec.md Success Criteria 6, spec.md Success Criteria 7 **Reproduction:** `todoLists(transcript, 1)` returns
`[]` on a Claude `stream-json` transcript with `TaskCreate`/`TaskUpdate` calls when `command_lifecycle` (`queued`,
`started`) events precede `system`.

**Target model:** gemini-4-neon

**Effort:** unbound

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/evidence/todos.ts`
- Test: `.github/tools/src/evals/evidence/todos.test.ts`

**Acceptance Criteria:**

- [ ] `todoLists(transcript, turn)` in `.github/tools/src/evals/evidence/todos.ts` replays `TaskCreate`/`TaskUpdate`
      lists on Claude `stream-json` transcripts wrapped with leading `queued`/`started` and trailing `completed`
      `command_lifecycle` events and preserves accurate 1-based stream event ordinals (`spec.md` Section 3).
- [ ] Negative cases (`command_lifecycle` followed by EOF or non-`system`, out-of-phase leading `state: "completed"`,
      duplicate `"type"` keys on `system`, single-document `result`) return `[]`, and Codex todo extraction stays
      unchanged.
- [ ] Tests pass: `node --test .github/tools/src/evals/evidence/todos.test.ts` exits 0 with `fail 0` and `cancelled 0`.

**Steps:**

<details>
<summary>Steps 1-5: Add wrapped/negative todo tests, confirm red, update todos.ts, verify</summary>

**Step 1: Write the failing tests**

Test file: `.github/tools/src/evals/evidence/todos.test.ts`. Add cases per `spec.md` Section 3
(`### 3. Task-Tool Todo Replay`):

- Wrapped Claude `stream-json` with leading `command_lifecycle` (`queued` at event 1, `started` at event 2), `system`
  (event 3), `TaskCreate` + `tool_result`, `TaskUpdate` + `tool_result`, `result`, and trailing `command_lifecycle`
  (`completed`) → `todoLists(transcript(raw, "claude"), 1)` returns `[ { event: <1-based ordinal of last applied tool_result>, id: "claude-tasks", items: [...] } ]`.
- Negative: leading `queued`/`started` followed by EOF → returns `[]`.
- Negative: leading `queued`/`started` followed directly by `assistant`/`TaskCreate` or `result` (no `system`) → returns
  `[]`.
- Negative: out-of-phase leading `command_lifecycle` (`state: "completed"` or missing/duplicate `state`) before `system`
  + `TaskCreate` → returns `[]`.
- Negative: duplicate `"type"` on opening `system` (`{"type":"other","type":"system"}` or
  `{"type":"system","type":"system"}`) before `TaskCreate` → returns `[]`.

**Step 2: Run test to verify failure**

Run: `node --test .github/tools/src/evals/evidence/todos.test.ts` Expected: FAIL (wrapped Claude stream returns `[]`
instead of the replayed `claude-tasks` list, and duplicate `"type"` negative case passes `JSON.parse` last-key-wins
before the fix).

**Step 3: Write minimal implementation**

Update `opensWithSystemEvent(raw)` at `.github/tools/src/evals/evidence/todos.ts:134-144` to import
`isClaudeCommandLifecycle` and `isClaudeSystemEvent` from `./claude-stream.ts` per `spec.md` Section 3:

```pseudocode
FUNCTION opensWithSystemEvent(raw):
  TRY:
    FOR EACH value OF decodeValues(raw):
      IF isClaudeCommandLifecycle(value, "leading") THEN CONTINUE
      RETURN isClaudeSystemEvent(value)
  CATCH:
    RETURN false
  RETURN false
```

Leave `claudeTasks` (which already ignores objects without `message.content` arrays while counting 1-based ordinals) and
the Codex path unchanged.

**Step 4: Run test to verify pass**

Run: `node --test .github/tools/src/evals/evidence/todos.test.ts` Expected: PASS (`fail 0`, `cancelled 0`).

**Step 5: Verify negative tests fail when checks are removed**

Confirm that allowing non-leading `command_lifecycle` or falling back to last-key-wins `JSON.parse` causes the new
negative tests to fail, then restore and re-run `node --test .github/tools/src/evals/evidence/todos.test.ts` to confirm
PASS (`fail 0`, `cancelled 0`).

</details>

---

### Task 4: Extract Claude usage from command_lifecycle-wrapped streams

**ID:** task-4 **Dependencies:** task-1, task-2 **Parallel group:** C **Tier:** Standard **Role:** outcome
**Packet review:** yes — updates external provider stdout usage extraction and malformed-stream rejection **Covers:**
spec.md Success Criteria 3, spec.md Success Criteria 6, spec.md Success Criteria 7 **Reproduction:**
`decodeOutput({ lane: "claude" }, wrappedRaw).usage` and `acceptedUsage("claude", wrappedRaw)` return `undefined` when
`command_lifecycle` (`completed`) trails the `result` event, and direct `acceptedUsage("claude", resultPlusBroken)`
throws instead of returning `undefined`.

**Target model:** gemini-4-neon

**Effort:** unbound

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/provider/usage.ts`
- Test: `.github/tools/src/evals/provider/usage.test.ts`

**Acceptance Criteria:**

- [ ] `decodeOutput({ lane: "claude" }, ...)` and direct `acceptedUsage("claude", raw, parsed?)` return cumulative
      `input_tokens` (including cache creation and read tokens), `output_tokens`, `tokens`, and `turns` on wrapped
      Claude `stream-json` transcripts (free text and structured output) across both pre-parsed and streaming paths
      (`spec.md` Section 4).
- [ ] Direct `acceptedUsage("claude", ...)` returns `undefined` (never throws) on trailing syntax errors
      (`result + "{broken"`), single-document `result` + trailing `command_lifecycle`, `lifecycle-only`,
      `missing-system`, post-`result` non-wrapper events, second `result`, out-of-phase trailing `state`, and malformed
      wrapped streams, while `claudeStructuredFailure` and `codex`/`copilot`/`agy` usage extraction remain unchanged.
- [ ] Tests pass: `node --test .github/tools/src/evals/provider/usage.test.ts` exits 0 with `fail 0` and `cancelled 0`.

**Steps:**

<details>
<summary>Steps 1-5: Write wrapped/negative usage tests, confirm red, update usage.ts, verify</summary>

**Step 1: Write the failing tests**

Test file: `.github/tools/src/evals/provider/usage.test.ts`. Import `acceptedUsage` from `./usage.ts` and
`parseJsonStream` from `./response.ts`, and add cases per `spec.md` Section 4 (`### 4. Usage Metadata Extraction`):

- Wrapped Claude `stream-json` (leading `queued`/`started`, `system`, `assistant` with decoy usage, mid-stream
  `command_lifecycle`, `result` with `input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`,
  `output_tokens`, `num_turns`, `structured_output`, and trailing `completed` `command_lifecycle`) → `decodeOutput`
  (free-text and `jsonSchema: "{}"`) and direct `acceptedUsage("claude", raw)` + `acceptedUsage("claude", raw, parseJsonStream(raw))`
  all return exact cumulative `{ input_tokens, output_tokens, tokens, turns }`.
- Negative direct `acceptedUsage("claude", ...)` on both pre-parsed and streaming paths:
  - Single-document `result` + `"{broken"` → returns `undefined` (does not throw).
  - Single-document `result` + trailing `command_lifecycle(completed)` (no `system`) → returns `undefined`.
  - Leading `queued`/`started` + EOF (`lifecycle-only`) or + `result` (`missing-system`) → returns `undefined`.
  - Valid `system` + `result` followed by second `result`, `{"type":"other"}`, or trailing `command_lifecycle` with
    `state: "cancelled"` / `"queued"` / missing / duplicate `state` → returns `undefined`.
  - Malformed JSON in wrapped stream (`queued`, `system`, `result`, `{broken`) → returns `undefined` (does not throw).

**Step 2: Run test to verify failure**

Run: `node --test .github/tools/src/evals/provider/usage.test.ts` Expected: FAIL (`usage` is `undefined` on wrapped
Claude streams and `acceptedUsage("claude", result + "{broken")` throws `StreamError`).

**Step 3: Write minimal implementation**

Update `acceptedUsage` at `.github/tools/src/evals/provider/usage.ts:235-254` to import `classifyClaudeStream` from
`../evidence/claude-stream.ts` and handle `lane === "claude"` per `spec.md` Section 4:

```pseudocode
IF lane == "claude" THEN
  IF parsed is provided THEN
    IF parsed.error is present THEN RETURN undefined
    values = parsed.values
  ELSE
    TRY values = collect all values from decodeStream(raw)
    CATCH RETURN undefined
  frame = classifyClaudeStream(values)
  IF frame.kind == "single" AND NOT frame.extra THEN candidate = frame.value
  ELSE IF frame.kind == "stream" THEN candidate = frame.result
  ELSE RETURN undefined
  terminal = terminalResult("claude", candidate)
  IF terminal is undefined THEN RETURN undefined
  RETURN resultUsage("claude", terminal)
```

Keep `copilotUsage`, `codex`/`agy` paths, `terminalResult`, `resultUsage`, and `claudeStructuredFailure` unchanged.

**Step 4: Run test to verify pass**

Run: `node --test .github/tools/src/evals/provider/usage.test.ts` Expected: PASS (`fail 0`, `cancelled 0`).

**Step 5: Verify negative tests fail when checks are removed**

Confirm that omitting the `parsed.error` / `try/catch` guard or skipping `classifyClaudeStream` (falling back to
`values.at(-1)` or ignoring `frame.extra`) breaks the new negative tests, then restore and re-run
`node --test .github/tools/src/evals/provider/usage.test.ts` to confirm PASS (`fail 0`, `cancelled 0`).

</details>

---

### Task 5: Wire wrapped streams into subject resolved_model and replay

**ID:** task-5 **Dependencies:** task-1, task-2, task-4 **Parallel group:** D **Tier:** Standard **Role:** outcome
**Packet review:** yes — modifies external provider stdout framing and turn-delivery receipt state-binding seam
**Covers:** spec.md Success Criteria 4, spec.md Success Criteria 5, spec.md Success Criteria 6, spec.md Success
Criteria 7 **Reproduction:** A Claude replay subject turn ending in `command_lifecycle` (`completed`) drops
`grading.subject.resolved_model` and progress `resolvedModel`, and `observeTurn` fails to strip a pre-`system`
`isReplay: true` acknowledgement when leading `command_lifecycle` events precede it.

**Target model:** gemini-4-neon

**Effort:** unbound

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/run/run.ts`
- Modify: `.github/tools/src/evals/run/grading-evidence.ts`
- Test: `.github/tools/src/evals/run/grading-evidence.test.ts`

**Acceptance Criteria:**

- [ ] A Claude replay subject turn whose `stream-json` opens with leading `command_lifecycle` (`queued`/`started`) and
      ends with trailing `command_lifecycle` (`completed`) populates `grading.subject.resolved_model` on the published
      scorecard, populates `resolvedModel` on the progress `lane.end` event, populates `observed_usage.subject`, and
      confirms the turn delivery receipt (`spec.md` Sections 5 and 6).
- [ ] `observeTurn` strips only the verified `isReplay: true` event when it appears after leading `queued`/`started`
      `command_lifecycle` events and before `system`, while preserving duplicate-replay rejection, text-mismatch
      rejection, full-stream `session_id` checking, and refusing to strip `isReplay` after an out-of-phase leading
      `command_lifecycle` (`state: "completed"`).
- [ ] Tests pass: `node --test .github/tools/src/evals/run/grading-evidence.test.ts` exits 0 with `fail 0` and
      `cancelled 0`.

**Steps:**

<details>
<summary>Steps 1-5: Write replay/resolved_model tests, confirm red, update run and grading-evidence, verify</summary>

**Step 1: Write the failing tests**

Test file: `.github/tools/src/evals/run/grading-evidence.test.ts`. Following the `runFixture` / `managed` pattern at
`.github/tools/src/evals/run/grading-evidence.test.ts:56-160` and the `launch(..., lanes)` / `collect()` progress sink
pattern at `.github/tools/src/evals/run/run.ts:511` and `.github/tools/src/evals/run/launch-progress.test.ts:119-181`,
add tests covering `spec.md` Sections 5 and 6 (using synthetic non-UUID session IDs such as `"synthetic-session"`):

- Wrapped Claude replay stream with `isReplay` after `system`:
  `[queued, started, system(init), user(isReplay:true), assistant, result(modelUsage: {"receiver-runtime": ...}, usage, num_turns: 1), completed]`
  with consistent `session_id` on every event → `runFixture` succeeds with confirmed delivery receipt, extracted subject
  answer, populated `observed_usage.subject`, and `card.grading.subject.resolved_model === "receiver-runtime"`; driving
  the same wrapped replay stream via `launch(..., lanes)` with a `LaneProgress` sink (as in `collect()`) also asserts
  the emitted `lane.end` event carries `resolvedModel === "receiver-runtime"`.
- Wrapped Claude replay stream with `isReplay` before `system` (after leading `queued`/`started`):
  `[queued, started, user(isReplay:true), system(init), result(modelUsage: {"receiver-runtime": ...}), completed]` →
  `observeTurn` strips ONLY index 2 (`isReplay`), `runFixture` succeeds with confirmed receipt and
  `card.grading.subject.resolved_model === "receiver-runtime"`.
- Negative: duplicate `isReplay: true` or mismatched replay text inside a `command_lifecycle`-wrapped stream still
  throws `turn delivery identity mismatch` / `turn delivery text mismatch` before grading.
- Negative: out-of-phase leading `command_lifecycle` (`state: "completed"`) before `user(isReplay:true)` + `system` +
  `result` is NOT stripped by `observeTurn` (direct `observeTurn` unit check confirming `answer.values.length` stays
  unchanged, and full turn fails transport validation).
- Negative: `session_id` mismatch on a `command_lifecycle` event inside a wrapped stream still fails via unchanged
  `provider/session.ts` checks.

**Step 2: Run test to verify failure**

Run: `node --test .github/tools/src/evals/run/grading-evidence.test.ts` Expected: FAIL (wrapped stream drops
`resolved_model` / fails pre-`system` replay framing before the fix).

**Step 3: Write minimal implementation**

1. In `.github/tools/src/evals/run/grading-evidence.ts` (replacing the `for` loop at
   `.github/tools/src/evals/run/grading-evidence.ts:84-127`, preserving line 83's early non-Claude/non-replay return),
   import `isClaudeCommandLifecycle` from `../evidence/claude-stream.ts` and track the event index `i` while iterating
   `stream.values` per `spec.md` Section 6 (`### 6. Pre-system Replay Acknowledgement Handling`):

```pseudocode
FOR i FROM 0 TO stream.values.length - 1:
  event = stream.values[i]
  // ... existing isReplay, identity, duplicate, and text digest checks unchanged ...
  result.receipt = { status: "confirmed", digest: binding.servedDigest }
  IF every value in stream.values[0 .. i - 1] satisfies isClaudeCommandLifecycle(v, "leading") THEN
    answer = { ...stream, values: stream.values.slice(0, i).concat(stream.values.slice(i + 1)) }
```

2. In `.github/tools/src/evals/run/run.ts` (replacing `.github/tools/src/evals/run/run.ts:2071-2077`, where
   `binding.messageId` is set only when `selection.name === "claude" && !hooks` per
   `.github/tools/src/evals/run/run.ts:1966`), import `classifyClaudeStream` from `../evidence/claude-stream.ts` per
   `spec.md` Section 5 (`### 5. Subject Resolved-Model Reporting`):

```pseudocode
IF selection.name == "claude" AND binding.messageId AND NOT resolvedModel AND answer.error is undefined THEN
  frame = classifyClaudeStream(answer.values)
  terminal = frame.kind == "stream" ? frame.result
           : (frame.kind == "single" AND NOT frame.extra) ? frame.value
           : undefined
  IF terminal is defined THEN
    resolvedModel = reportedModel(selection.name, encodeByteString(terminal.raw))
```

Keep `provider/resolved-model.ts`, `provider/session.ts`, and `observation/stage.ts` untouched.

**Step 4: Run test to verify pass**

Run: `node --test .github/tools/src/evals/run/grading-evidence.test.ts` Expected: PASS (`fail 0`, `cancelled 0`).

**Step 5: Verify negative tests fail when checks are removed**

Confirm that reverting the `isClaudeCommandLifecycle(v, "leading")` prefix guard in `observeTurn` (e.g., stripping any
pre-`system` replay regardless of preceding event) or reverting `run.ts:2071-2077` to `loaded.parsed.values.at(-1)`
causes the new tests to fail, then restore and re-run `node --test .github/tools/src/evals/run/grading-evidence.test.ts`
to confirm PASS (`fail 0`, `cancelled 0`).

</details>

---

### Task 6: Run full validation suites and live Claude Code 2.1.358 smoke

**ID:** task-6 **Dependencies:** task-3, task-5 **Parallel group:** E **Tier:** Standard **Role:** support
**Packet review:** no **Covers:** spec.md Success Criteria 8

**Target model:** gemini-4-neon

**Effort:** unbound

**Fallbacks:** none

**Files:**

- Verify: `.github/tools/src/evals/evidence/claude-stream.ts`
- Verify: `.github/tools/src/evals/evidence/todos.ts`
- Verify: `.github/tools/src/evals/provider/response-core.ts`
- Verify: `.github/tools/src/evals/provider/usage.ts`
- Verify: `.github/tools/src/evals/run/run.ts`
- Verify: `.github/tools/src/evals/run/grading-evidence.ts`
- Temporary output (gitignored): `.github/evals/runs/smoke-issue-358`

**Acceptance Criteria:**

- [ ] `npm run test:evals` exits 0 with `fail 0` and `cancelled 0` (including `provider/resolved-model.test.ts`,
      `provider/session.test.ts`, and all new positive/negative tests).
- [ ] `npm run test:typecheck` exits 0 with zero diagnostics, `npm run test:boundaries` prints `boundaries: 0 failures`,
      and `npm run plugin:validate` passes (with any documented Windows-only host traps from `CONTRIBUTING.md:196-197`
      checked in Linux/macOS CI).
- [ ] Live smoke cycle
      `node .github/tools/src/evals/cli/main.ts cycle --skill intent --scenarios happy --baseline none --claude claude-haiku-5-5 --out .github/evals/runs/smoke-issue-358`
      (run by user on the local authenticated Claude Code `2.1.358` host with network access) exits 0 with zero
      `invalid claude output: expected one result document` transport failures and writes valid scorecard JSON carrying
      populated `grading.subject.resolved_model` and `observed_usage.subject`.

**Steps:**

<details>
<summary>Steps 1-4: Run repo checks, eval suite, full validation, and live smoke cycle</summary>

**Step 1: Run targeted typecheck, boundary check, and full eval suite**

Run: `npm run test:evals && npm run test:typecheck && npm run test:boundaries` Expected: `npm run test:evals` exits 0
with `fail 0` and `cancelled 0` (including `check-tracked-javascript.ts` passing with no tracked `.mjs`),
`npm run test:typecheck` prints zero errors, and `npm run test:boundaries` prints `boundaries: 0 failures`.

**Step 2: Run repository validation**

Run: `npm run plugin:validate` (or if documented native Windows host traps in `CONTRIBUTING.md:196-197` fail unrelated
`hooks/go` or `test:tools` tests, verify `npm run plugin:validate:fast` locally with `✅ Fast validation passed.` and
record CI Linux/macOS as the runner for the full cross-platform `plugin:validate` run). Expected: every row of
`=== Timing summary ===` reads `passed` (or local fast validation + CI full validation).

**Step 3: Run targeted live Claude Code 2.1.358 smoke cycle**

**Runner:** user (local authenticated Claude Code `2.1.358` host with network access, outside the sandbox).

Run:
`node .github/tools/src/evals/cli/main.ts cycle --skill intent --scenarios happy --baseline none --claude claude-haiku-5-5 --out .github/evals/runs/smoke-issue-358`
Expected: command completes cleanly with zero `invalid claude output: expected one result document` transport failures
(note: `--baseline none` exercises both `with_skill` and `controls/without_skill`; `--skip-controls` is optional if the
user wants `with_skill` only, though `--baseline none` matches `spec.md` `## Verification`).

**Step 4: Verify smoke scorecard fields and workspace hygiene**

Inspect the generated scorecard JSON under `.github/evals/runs/smoke-issue-358` to confirm:
- `grading.subject.resolved_model` is a non-empty string.
- `observed_usage.subject` contains populated token and turn counts.
- `git status --short` shows `.github/evals/runs/smoke-issue-358` is gitignored and
  `.github/tools/src/evals/provider/prototype-claude-lifecycle.mjs` remains untracked and unstaged.

</details>

---

## Acceptance Criteria

- [ ] All five Claude `stream-json` consumers (`response-core.ts`, `todos.ts`, `usage.ts`, `run.ts`,
      `grading-evidence.ts`) share `.github/tools/src/evals/evidence/claude-stream.ts` and pass their positive and
      fail-closed negative tests.
- [ ] All existing eval engine tests, including all 38 recorded Go-parity cases in `response-core.win32.json`,
      `resolved-model.test.ts`, `session.test.ts`, and `codex`/`copilot`/`agy` suites, continue to pass unchanged.
- [ ] `npm run test:evals`, `npm run test:typecheck`, `npm run test:boundaries`, `npm run plugin:validate`, and the
      targeted live Claude Code `2.1.358` smoke cycle (`--baseline none`) pass with populated `resolved_model` and
      `observed_usage.subject`.

## Constraints

- **Implementation targets:** Dispatch surface `Antigravity` (`invoke_subagent`). Planning driver: `gemini-4-neon` at
  session `xhigh` effort (no per-dispatch effort parameter on `invoke_subagent`; `Effort` is `unbound` per
  `skills/routing/references/model-ladders.md`). `invoke_subagent` binds native model aliases (`flash_lite` for
  `gemini-helium`, `flash` for `gemini-4-neon`, `pro` for `gemini-4-carbon`). All 6 tasks are classified `Standard` →
  `gemini-4-neon` (`unbound`, fallbacks `none`); no user model, effort, or tier pins. Independent reviewers resolve
  separately at `Deep` (`gemini-4-carbon`, native alias `pro`, effort `unbound`).
- **Performance:** Preserve lazy single-document decoding in `response-core.ts` so `claude-type-before-second`
  precedence holds without draining malformed trailing bytes, and avoid redundant full-stream `JSON.parse` passes.
- **Compatibility:** Pre-`2.1.358` unwrapped Claude `stream-json` transcripts (`system`-first, `result`-last),
  standalone `--output-format json` calls (`evals queue --probe`, graders, `evals trigger`, `claudeStructuredFailure`,
  `provider/resolved-model.ts`), all 38 Go-parity cases in `response-core.win32.json`, `provider/session.ts`,
  `observation/stage.ts`, `docs/ENGINE.md` L696, and `codex`/`copilot`/`agy` lanes stay backward-compatible and
  unchanged.
- **Dependencies:** No new external dependencies. Pinned repository toolchain versions (`package.json`): Node
  `>=26.13.1` (host `v26.12.1` observed), npm `>=12.2.2` (host `12.2.1` observed), TypeScript `7.1.2`, Prettier `3.10.3`,
  oxlint `1.98.0`, and local Claude Code CLI `2.1.358`.
- **Non-goals:** Changing `codex`/`copilot`/`agy`, relaxing single-document `--output-format json` validation or
  `provider/session.ts` `session_id` checks, changing `provider/resolved-model.ts`, `observation/stage.ts`, or
  `docs/ENGINE.md` L696, or running a full paired live baseline cycle.
- **Verification stop:** Verification ends with `task-6`: `npm run test:evals` (`fail 0`, `cancelled 0`),
  `npm run test:typecheck` (0 errors), `npm run test:boundaries` (`boundaries: 0 failures`), `npm run plugin:validate`
  (local or CI for documented Windows host traps), all negative tests proven to fail when their checks are removed, and
  one targeted single-scenario live Claude Code `2.1.358` smoke cycle (`--baseline none`) producing scorecard(s) with
  `grading.subject.resolved_model` and `observed_usage.subject` populated.
- **Optional confidence work:** none
- **User-environment effects:** `task-6` invokes the locally installed, authenticated `claude` CLI (`2.1.358`) with
  network access (consuming live Claude API/subscription usage for one `--skill intent --scenarios happy --baseline none`
  smoke cycle) and writes temporary run output under gitignored `.github/evals/runs/smoke-issue-358`. No browser
  launches, authentication prompts, global/profile config edits, or installed-plugin mutations.
