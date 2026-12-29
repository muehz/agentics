---
derived-from: [intent.md]
---

# Spec: handle Claude Code command_lifecycle stream-json events in the eval engine

- **Change:** A shared pure Claude `stream-json` framing helper under `.github/tools/src/evals/evidence/` lets all five Claude `stream-json` consumers accept leading `queued`/`started` and trailing `completed` `command_lifecycle` wrapper events while preserving fail-closed rejection of malformed streams and single-document trailing garbage.
- **Why now:** Claude Code `2.1.358` wraps `stream-json` transcripts in leading and trailing `command_lifecycle` events, causing every Claude `evals cycle` subject run to fail with `invalid claude output: expected one result document`.
- **Out of scope:** Non-Claude providers, loosening single-document `--output-format json` validation for probes and graders, relaxing `session_id` checks, `observation/stage.ts` `resolvedModel`, `docs/ENGINE.md` version notes, and unrelated eval engine refactors stay excluded.
- **Ask:** This spec is elevated tier (external provider stdout trust boundary and transport parsing contract), so your separate approval of `spec.md` is required before `/agentics:decompose` plans the work.
- **Risk:** Permitting malformed or out-of-phase wrapper events could mask truncated output or trailing garbage, whereas a future Claude Code release adding new terminal lifecycle states outside `completed` will fail closed until explicitly allowlisted.

## Problem Statement

Running the in-repo eval engine against Claude Code `2.1.358` fails every Claude `stream-json` subject run with `invalid claude output: expected one result document`, leaving cycles `incomplete` (see [intent.md](intent.md) for the full problem and approved direction). Claude Code `2.1.358` emits `command_lifecycle` JSON events before `{"type":"system","subtype":"init",...}` (`state: "queued"`, `state: "started"`) and after `{"type":"result","subtype":"success",...}` (`state: "completed"`). Standalone `--output-format json` runs such as `evals queue --probe` still succeed because they emit one JSON document without `command_lifecycle` wrappers.

Five Claude `stream-json` consumers verified at commit `0a950d2e16ba627996c90b6cd7efac833c577258` assume `system` is always the first JSON value or `result` is always the last JSON value:

1. `.github/tools/src/evals/provider/response-core.ts` (L124-L187): `streamStart()` checks only the first JSON value for `type === "system"`, and `firstClaude()` assumes the final JSON value is the `type === "result"` document across both its `parsed` and streaming `decodeStream` paths.
2. `.github/tools/src/evals/evidence/todos.ts` (L134-L162): `opensWithSystemEvent()` checks only the first JSON value for `type === "system"`, so `todoLists()` returns `[]` and misses Claude `TaskCreate`/`TaskUpdate` calls.
3. `.github/tools/src/evals/provider/usage.ts` (L227-L254): `acceptedUsage()` inspects only the last JSON value for `type === "result"`, silently dropping token and turn counts when `command_lifecycle` trails `result`.
4. `.github/tools/src/evals/run/run.ts` (L2071-L2077): Claude replay subject turns feed `loaded.parsed.values.at(-1)` to `resolvedModel`, silently dropping `grading.subject.resolved_model` and progress `resolvedModel` when `command_lifecycle` trails `result`.
5. `.github/tools/src/evals/run/grading-evidence.ts` (L122-L126): `observeTurn()` strips a pre-`system` `isReplay: true` user acknowledgement only when `event === stream.values[0]`, missing a replay event that follows leading `command_lifecycle` events.

All constraints from [intent.md](intent.md) bind this solution: enforce a strict allowlist for `command_lifecycle` wrapper events only; keep pre-`2.1.358` unwrapped `stream-json` transcripts, single-document `--output-format json` calls, and all 38 recorded Go-parity cases in `response-core.win32.json` intact; keep `codex`, `copilot`, and `agy` unchanged; keep `provider/session.ts` mismatch detection unchanged; ensure every negative test fails when its check or fix is removed; and satisfy `npm run test:evals`, `npm run test:typecheck`, `npm run test:boundaries`, `npm run plugin:validate`, and a targeted single-scenario live Claude smoke cycle (`--baseline none`) on Claude Code `2.1.358`.

## Solution

**At a glance**

- **Behavior:** Claude `stream-json` transcripts wrapped with zero or more leading `command_lifecycle` (`queued` or `started`) events before `system` and zero or more trailing `command_lifecycle` (`completed`) events after the first `result` are recognized consistently across answer extraction, task-tool todo replay, usage extraction, subject `resolved_model` reporting, and pre-`system` `isReplay` stripping; mid-stream `command_lifecycle` events between `system` and `result` are ignored as body events, while non-`command_lifecycle` wrappers, out-of-phase states, duplicate or post-`result` non-wrapper events, malformed streams, and single-document trailing garbage remain rejected.
- **Interfaces:** One new internal pure framing module `.github/tools/src/evals/evidence/claude-stream.ts` (internal to `.github/tools/src/evals/`); no public CLI flag, scorecard schema, or `docs/CONTRACT.md` surface changes.
- **Files and modules:** `.github/tools/src/evals/evidence/claude-stream.ts`, `.github/tools/src/evals/evidence/todos.ts`, `.github/tools/src/evals/provider/response-core.ts`, `.github/tools/src/evals/provider/usage.ts`, `.github/tools/src/evals/run/run.ts`, `.github/tools/src/evals/run/grading-evidence.ts`, and their matching unit/integration test files.
- **Unchanged:** Pre-`2.1.358` unwrapped Claude `stream-json` transcripts (`system`-first, `result`-last), single-document `--output-format json` decoding (`evals queue --probe`, graders, `evals trigger`, `claudeStructuredFailure`, standalone `provider/resolved-model.ts`), all 38 recorded Go-parity fixtures in `response-core.win32.json`, `provider/session.ts` `session_id` validation, `observation/stage.ts`, `docs/ENGINE.md`, and `codex`/`copilot`/`agy` handling.
- **Rejected shape:** Duplicating `command_lifecycle` framing predicates independently in `evidence/todos.ts` and `provider/` modules (risks silent drift across consumers and violates `model-the-domain` and `laziness-protocol`).
- **Risk:** Strict phase-specific state enforcement (`queued`/`started` leading, `completed` trailing) fails closed if a future Claude Code version introduces another successful terminal lifecycle state; live empirical probe confirmed `queued`/`started`/`completed` and consistent `session_id` on `2.1.358` (`win32-x64`, `claude-haiku-5-5`).

### 1. Shared Claude `stream-json` Framing Module (`evidence/claude-stream.ts`)

Place one pure, I/O-free framing helper at `.github/tools/src/evals/evidence/claude-stream.ts`, importing only `JsonValue` from `./json-stream.ts`. This follows the internal acyclic import direction inside `.github/tools/src/evals/` (`encoding` -> `evidence` -> `provider` -> `run`) while remaining within the `tools` area verified by `npm run test:boundaries`, giving all five consumers a single source of truth (`model-the-domain`, `boundary-discipline`, `laziness-protocol`).

#### Event Classification Predicates

Every stream-framing event classification (`isClaudeSystemEvent`, `isClaudeCommandLifecycle`, and `result` detection in `classifyClaudeStream`) requires `value.kind === "object"` with **strictly one exact, case-sensitive top-level `"type"` member** (`count === 1`, `member.kind === "string"`). Any object with zero or two or more `"type"` members — whether identical (`{"type":"system","type":"system"}`) or conflicting (`{"type":"other","type":"system"}`) — is not classified as that event type. For `isClaudeCommandLifecycle`, the same single-key exact rule applies to `"state"`: strictly one exact, case-sensitive top-level `"state"` member (`count === 1`, `member.kind === "string"`). This intentionally tightens `streamStart()` (previously `.some(...)`) and `opensWithSystemEvent()` (previously `JSON.parse` last-key-wins) to match `usage.ts`'s strict single-key `member(value, "type")` contract, while leaving single-document `decodeClaudeValue` cases such as `claude-duplicate` (`{"type":"bad","TYPE":"result",...}` in `response-core.win32.json`) untouched because they enter the `kind: "single"` path.

| Event class | Recognition rule |
| --- | --- |
| `system` init | `value.kind === "object"` with strictly one exact `"type"` member (`count === 1`) of kind `"string"` and value `"system"`. |
| `command_lifecycle` (`"leading"`) | `value.kind === "object"` with strictly one exact `"type"` member (`count === 1`) equal to `"command_lifecycle"`, and strictly one exact `"state"` member (`count === 1`, `kind === "string"`) equal to `"queued"` or `"started"`. |
| `command_lifecycle` (`"trailing"`) | `value.kind === "object"` with strictly one exact `"type"` member (`count === 1`) equal to `"command_lifecycle"`, and strictly one exact `"state"` member (`count === 1`, `kind === "string"`) equal to `"completed"`. |
| `result` document | `value.kind === "object"` with strictly one exact `"type"` member (`count === 1`) of kind `"string"` and value `"result"` (further decoded by `decodeClaudeValue` or `terminalResult` at each caller). |

#### Internal Framing Contract

```ts
export type ClaudeStreamFrame =
  | { readonly kind: "empty" }
  | { readonly kind: "single"; readonly value: JsonValue; readonly extra: boolean }
  | { readonly kind: "stream"; readonly result: JsonValue }
  | {
      readonly kind: "invalid";
      readonly reason:
        | "lifecycle-only"
        | "missing-system"
        | "missing-result"
        | "invalid-sequence";
    };

export function isClaudeCommandLifecycle(
  value: JsonValue,
  position: "leading" | "trailing",
): boolean;

export function isClaudeSystemEvent(value: JsonValue): boolean;

export function classifyClaudeStream(
  values: readonly JsonValue[],
): ClaudeStreamFrame;
```

#### Stream State Table

| Input JSON value sequence | `classifyClaudeStream` outcome |
| --- | --- |
| Empty (`[]`) | `{ kind: "empty" }` |
| First value satisfies neither `isClaudeCommandLifecycle(v, "leading")` nor `isClaudeSystemEvent(v)` (e.g., standalone `result`, `{"type":3}`, `{"type":"other"}`, or out-of-phase leading `command_lifecycle` such as `state: "completed"`) | `{ kind: "single", value: values[0], extra: values.length > 1 }` |
| One or more leading `command_lifecycle` (`queued`/`started`) events followed directly by EOF (no further events) | `{ kind: "invalid", reason: "lifecycle-only" }` |
| One or more leading `command_lifecycle` (`queued`/`started`) events followed by a value that does not satisfy `isClaudeSystemEvent` (e.g., `result`, `{"type":"other"}`, or `command_lifecycle` with `state: "completed"`) | `{ kind: "invalid", reason: "missing-system" }` |
| Zero or more leading `command_lifecycle` (`queued`/`started`) events, then `system`, then zero or more body events before the first `result` (including `assistant`, `user`, `rate_limit_event`, secondary `system` events such as `thinking_tokens`, and any mid-stream `command_lifecycle` events regardless of `state`), then the first `result` event, then zero or more trailing `command_lifecycle` (`completed`) events to EOF | `{ kind: "stream", result }` |
| Opens with `command_lifecycle("leading")*` + `system`, and reaches EOF without seeing any event satisfying the strict single-key exact `"type": "result"` predicate (e.g., `system` alone, `system` + `assistant` + trailing `command_lifecycle`, or a `stream-json` carrying only duplicate or case-folded `"type"` keys such as `{"type":"other","type":"result",...}` or `{"type":"bad","TYPE":"result",...}`) | `{ kind: "invalid", reason: "missing-result" }` |
| Opens with `command_lifecycle("leading")*` + `system`, sees a `result` event, and ANY subsequent event before EOF does not satisfy `isClaudeCommandLifecycle(v, "trailing")` (including a second `result`, `{"type":"other"}`, or a trailing `command_lifecycle` with missing/duplicate/non-`"completed"` `state` such as `"queued"`, `"started"`, or `"cancelled"`) | `{ kind: "invalid", reason: "invalid-sequence" }` |

### 2. Answer and Structured-Output Extraction (`provider/response-core.ts`)

Update `firstClaude(raw, parsed?)` so both the pre-parsed `parsed` path and the streaming `decodeStream(raw)` path produce identical outcomes and error precedence:

- **Streaming path alignment (`parsed === undefined`):** Read the first value from `decodeStream(raw)` (EOF throws `EOF`; syntax error throws `streamError(raw, error)`). If the first value satisfies neither `isClaudeSystemEvent` nor `isClaudeCommandLifecycle(v, "leading")`, run the single-document path directly without draining the entire stream first (preserving `claude-type-before-second` precedence). Otherwise collect the remaining stream values to EOF (any syntax error throws `streamError(raw, error)`) and pass `values` to `classifyClaudeStream(values)`.
- **Pre-parsed path (`parsed !== undefined`):** If `parsed.values.length === 0`, throw `streamError(raw, parsed.error)` when `parsed.error !== undefined`, else `EOF`. Classify `parsed.values` with `classifyClaudeStream(parsed.values)`.
- **Single-document path (`kind === "single"`):** Preserve the exact existing Go-parity precedence verified by `response-core.win32.json`:
  1. Decode `frame.value` with `decode(frame.value, "claude", decodeClaudeValue)` first so type errors (such as `claude-type-before-second`: `{"type":3} {`) fire ahead of trailing-document checks.
  2. If `frame.extra` is `true` OR a trailing syntax error occurred (`parsed.error !== undefined` on the pre-parsed path, or `!stream.next().done` / throwing on the streaming path), throw `expected one result document`. This strictly rejects `{"type":"result",...}\n{"type":"command_lifecycle","state":"completed"}` (a single-document result followed by `command_lifecycle` without `system`), `result + {}`, and `result + {broken`.
  3. Require `result.type === "result" && result.subtype === "success" && result.isError === false`, else throw `missing successful result`.
- **Wrapped or unwrapped `stream-json` path (`kind === "stream"`):**
  1. On the pre-parsed path, if `parsed.error !== undefined`, throw `streamError(raw, parsed.error)`. (The streaming path already throws `streamError(raw, error)` on any syntax error while draining.)
  2. Decode `frame.result` via `decode(frame.result, "claude", decodeClaudeValue)` and require `result.type === "result" && result.subtype === "success" && result.isError === false`, else throw `missing successful result`.
- **Invalid stream framing (`kind === "invalid"`):**
  1. On the pre-parsed path, if `parsed.error !== undefined`, throw `streamError(raw, parsed.error)`.
  2. For `reason: "lifecycle-only"` or `reason: "missing-result"`, throw `missing successful result`.
  3. For `reason: "missing-system"` or `reason: "invalid-sequence"`, throw `invalid event sequence`.
- Both `extractProviderOutput("claude", raw, parsed)` and `extractClaudeStructuredOutput(raw, parsed)` continue calling `firstClaude(raw, parsed)` so structured output and free-text extraction behave identically on wrapped streams.

### 3. Task-Tool Todo Replay (`evidence/todos.ts`)

Replace `opensWithSystemEvent(raw)` with a check using `isClaudeCommandLifecycle` and `isClaudeSystemEvent`:

- Iterate decoded JSON values from `decodeValues(raw)`.
- Skip zero or more leading `command_lifecycle` wrapper events satisfying `isClaudeCommandLifecycle(value, "leading")`.
- Return `true` if and only if the first non-leading-lifecycle value satisfies `isClaudeSystemEvent(value)`; return `false` on EOF, non-object value, syntax error, out-of-phase leading `command_lifecycle` (e.g., `state: "completed"`), or any other event type (including `result` alone or `command_lifecycle` followed directly by `assistant`/`result` without `system`).
- `claudeTasks(raw)` already ignores objects without a `message.content` array (so leading, mid-stream, and trailing `command_lifecycle` events are safely skipped while preserving 1-based stream `event` ordinals).

### 4. Usage Metadata Extraction (`provider/usage.ts`)

Update `acceptedUsage("claude", raw, parsed?)` to use `classifyClaudeStream` and handle trailing syntax errors consistently on both paths:

- If `parsed !== undefined`: when `parsed.error !== undefined`, return `undefined`; otherwise use `values = parsed.values`.
- If `parsed === undefined`: collect `values = [...decodeStream(raw)]` inside a `try/catch`, returning `undefined` on any syntax error so direct `acceptedUsage("claude", raw)` calls on malformed inputs such as `result + "{broken"` return `undefined` instead of throwing.
- Classify `values` via `classifyClaudeStream(values)`:
  - When `frame.kind === "single" && !frame.extra`, candidate is `frame.value`.
  - When `frame.kind === "stream"`, candidate is `frame.result`.
  - Otherwise (`"empty"`, `"single"` with `extra: true`, or `"invalid"`), return `undefined`.
- Validate the candidate with the existing strict `terminalResult("claude", candidate)` (single exact `type: "result"`, `subtype: "success"`, `is_error: false`, no duplicate keys) and return `resultUsage("claude", terminal)`.
- Keep `claudeStructuredFailure(raw)` unchanged (single-document `--output-format json` grader exhaustion path).

### 5. Subject Resolved-Model Reporting (`run/run.ts`)

In `.github/tools/src/evals/run/run.ts` (L2071-L2077), replace `const terminal = loaded.parsed.values.at(-1)` with the framed terminal result from `classifyClaudeStream(answer.values)` (only when `answer.error === undefined`: when `frame.kind === "stream"`, `terminal = frame.result`; when `frame.kind === "single" && !frame.extra`, `terminal = frame.value`; otherwise `undefined`), then pass `encodeByteString(terminal.raw)` to `reportedModel(selection.name, ...)`.

- `.github/tools/src/evals/provider/resolved-model.ts` retains its strict single-document contract untouched (all existing cases in `resolved-model.test.ts` remain valid).
- `.github/tools/src/evals/observation/stage.ts` and `.github/tools/src/evals/docs/ENGINE.md` remain unchanged (Q5, Q6).

### 6. Pre-`system` Replay Acknowledgement Handling (`run/grading-evidence.ts`)

In `observeTurn(binding, stream, stdout)` (`.github/tools/src/evals/run/grading-evidence.ts`, L122-L126):

- When a verified `isReplay: true` user acknowledgement appears before `system` — specifically, at index `i` where every earlier value `stream.values[0..i-1]` satisfies `isClaudeCommandLifecycle(v, "leading")` (which includes `i === 0`, the existing behavior) — exclude ONLY index `i` from `answer.values` (`stream.values.slice(0, i).concat(stream.values.slice(i + 1))`).
- When `isReplay: true` appears after `system` (the order observed in all three live Claude Code `2.1.358` probe cases), leave `answer` unchanged as today.
- Keep `continueConversation(selection.name, conversation, loaded.parsed)` inspecting the full unmodified stream (`provider/session.ts`), and keep every existing `observeTurn` identity, digest, duplicate-replay, and duplicate-key check intact.

## Success Criteria

1. **Wrapped `stream-json` answer and structured output extraction:** `extractProviderOutput("claude", ...)` and `extractClaudeStructuredOutput(...)` accept Claude `stream-json` transcripts wrapped with leading `queued`/`started` and trailing `completed` `command_lifecycle` events (and ignore mid-stream `command_lifecycle` events between `system` and `result`) on both the pre-parsed (`ParsedJsonStream`) and direct streaming (`decodeStream`) paths, returning the exact `result` / `structured_output` bytes.
2. **Wrapped `stream-json` todo extraction:** `todoLists(transcript, turn)` in `evidence/todos.ts` returns the replayed `claude-tasks` list when leading `queued`/`started` `command_lifecycle` events precede `system` and trailing `completed` `command_lifecycle` events follow `result`, with accurate 1-based stream event ordinals.
3. **Wrapped `stream-json` usage extraction:** `decodeOutput({ lane: "claude" }, ...)` and direct `acceptedUsage("claude", ...)` calls return cumulative `input_tokens` (including cache tokens), `output_tokens`, `tokens`, and `turns` from the `result` event when `command_lifecycle` (`completed`) trails `result`, on both pre-parsed and streaming paths.
4. **Wrapped `stream-json` subject `resolved_model` reporting:** A Claude replay subject turn in `run/run.ts` whose `stream-json` ends with `command_lifecycle` (`completed`) records `grading.subject.resolved_model` on the published scorecard and `resolvedModel` on progress events.
5. **Pre-`system` `isReplay` with leading `command_lifecycle`:** `observeTurn()` confirms the turn delivery receipt and strips only the checked `isReplay: true` acknowledgement when it appears after leading `queued`/`started` `command_lifecycle` events and before `system`, without weakening duplicate-replay or text-mismatch rejection.
6. **Backward compatibility and Go parity:** Unwrapped pre-`2.1.358` Claude `stream-json` transcripts (`system`-first, `result`-last), standalone `--output-format json` outputs, `claudeStructuredFailure`, `provider/resolved-model.ts`, `provider/session.ts`, `codex`/`copilot`/`agy`, and all 38 recorded Go-parity cases in `.github/tools/src/evals/provider/fixtures/recorded-cases/response-core.win32.json` pass unchanged.
7. **Fail-closed negative controls (each verified to fail when the fix or check is removed):**
   - Single-document `result` followed by trailing garbage (`result + "{broken"`), a second `result`, or a trailing `command_lifecycle` (with no `system` init) throws `expected one result document` from `extractProviderOutput`/`decodeOutput` and returns `undefined` from direct `acceptedUsage("claude", ...)` on both pre-parsed and streaming paths.
   - Leading `command_lifecycle` (`queued`/`started`) followed by EOF throws `missing successful result`; leading `command_lifecycle` followed by a non-`system` event (such as `result` or `{"type":"other"}`) throws `invalid event sequence`; both yield `[]` todos and `undefined` usage.
   - Out-of-phase or malformed `command_lifecycle` wrappers — leading `state: "completed"`, trailing `state: "queued"`/`"started"`/`"cancelled"`, missing/non-string/duplicate `state`, or duplicate/case-folded `"type"` keys in `stream-json` (such as `{"type":"other","type":"system"}`, `{"type":"system","type":"system"}`, `{"type":"other","type":"result",...}`, or `{"type":"bad","TYPE":"result",...}`) — are rejected (`expected one result document`, `missing successful result`, or `invalid event sequence` per the state table) and yield `undefined` usage.
   - A second `result` event or any non-`command_lifecycle` event after the first `result` in a `stream-json` transcript throws `invalid event sequence` and yields `undefined` usage.
   - Malformed JSON anywhere in a wrapped stream throws the syntax error from `extractProviderOutput`/`decodeOutput` and returns `undefined` from `acceptedUsage`.
8. **Validation suites and live smoke cycle:** `npm run test:evals`, `npm run test:typecheck`, `npm run test:boundaries`, and `npm run plugin:validate` pass cleanly, and a targeted single-scenario live Claude smoke cycle (`--baseline none`) completes on Claude Code `2.1.358` with zero transport failures and populated usage and `resolved_model`.

## Verification

### End-to-End Verification Step (Outcome Proof)

Run the eval engine test suite and type/boundary checks, then run one targeted single-scenario live Claude smoke cycle (`--baseline none`) on Claude Code `2.1.358`:

```bash
npm run test:evals && npm run test:typecheck && npm run test:boundaries
node .github/tools/src/evals/cli/main.ts cycle --skill intent --scenarios happy --baseline none --claude claude-haiku-5-5 --out .github/evals/runs/smoke-issue-358
```

Expected observable results:
- `npm run test:evals` reports `fail 0` and `cancelled 0`, including all new positive and negative `command_lifecycle` tests (verified to fail when the fix/check is removed).
- `npm run test:typecheck` prints zero errors; `npm run test:boundaries` prints `boundaries: 0 failures`.
- The live Claude Code `2.1.358` smoke cycle (`--baseline none` runs both `with_skill` and `controls/without_skill`; adding `--skip-controls` limits it to `with_skill` alone) completes cleanly without `invalid claude output: expected one result document`, producing valid scorecard(s) with `grading.subject.resolved_model` and `observed_usage.subject` populated.

### Test Seams

1. **Pure unit seam — `provider/response-core.test.ts` and `provider/response.test.ts`:** Exercise `extractProviderOutput`, `extractClaudeStructuredOutput`, `decodeOutput`, and `decodeRetainedOutput` on both `ParsedJsonStream` and direct `Uint8Array` streaming paths (positive wrapped streams including mid-stream `command_lifecycle`, unwrapped streams, all 38 Go-parity fixtures, and negative controls for trailing `command_lifecycle` without `system`, `lifecycle-only`, `missing-system`, duplicate/post-`result` events, out-of-phase/duplicate `state` and `type` keys, unknown wrappers, and malformed JSON).
2. **Pure unit seam — `evidence/todos.test.ts`:** Exercise `todoLists()` on `command_lifecycle`-wrapped Claude transcripts (verifying `TaskCreate`/`TaskUpdate` replay and 1-based event ordinals) and negative controls (`command_lifecycle` without `system`, out-of-phase leading `state`, duplicate `"type"` keys, single-document `result`).
3. **Pure unit seam — `provider/usage.test.ts`:** Exercise `decodeOutput` and direct `acceptedUsage("claude", ...)` on `command_lifecycle`-wrapped streams (free text and structured output, pre-parsed and streaming) and negative controls (`result + "{broken"`, trailing `command_lifecycle` after single-document `result`, missing `system`, post-`result` non-wrapper events, out-of-phase trailing `state`).
4. **End-to-end turn seam — `run/grading-evidence.test.ts`:** Exercise `runFixture` / `observeTurn` with synthetic `command_lifecycle`-wrapped Claude replay streams (both `isReplay` after `system` and `isReplay` before `system` after leading `command_lifecycle`, plus trailing `command_lifecycle` after `result`), verifying confirmed delivery receipt, extracted answer, usage, and published `grading.subject.resolved_model`.
5. **What makes a good test here:** Assert external module behavior (extracted text, structured bytes, todo items, `UsageCounts`, `resolved_model`, `TurnDelivery`, and specific `ProviderTransportError` messages) rather than private helper internals, and prove every negative test fails when the corresponding check is deleted.
6. **Prior art:** `.github/tools/src/evals/provider/response-core.test.ts`, `.github/tools/src/evals/provider/response.test.ts`, `.github/tools/src/evals/provider/usage.test.ts`, `.github/tools/src/evals/evidence/todos.test.ts`, `.github/tools/src/evals/run/grading-evidence.test.ts`, and `.github/tools/src/evals/provider/session.test.ts`.

## Scope Decisions

- **Written by:** `spec` v3.19.0
- **Spec review:** 2026-12-28, 0 findings, 0 resolved, 0 presented, run 2
- **Shared pure framing helper under `evidence/`:** Centralize Claude `stream-json` wrapper recognition in `.github/tools/src/evals/evidence/claude-stream.ts` so all five consumers (`evidence/todos.ts`, `provider/response-core.ts`, `provider/usage.ts`, `run/run.ts`, `run/grading-evidence.ts`) share one source of truth without violating the `evidence` -> `provider` -> `run` import direction (`model-the-domain`, `boundary-discipline`, `laziness-protocol`).
- **Rejected:** Duplicating `command_lifecycle` predicates separately in `evidence/todos.ts` and `provider/` modules — foreclosed because parallel wrapper checks drift on malformed-stream edge cases and duplicate domain rules across modules.
- **Strict `command_lifecycle` allowlist (from [intent.md](intent.md) Q1):** Only `command_lifecycle` wrapper events are accepted around Claude `stream-json` transcripts; unknown leading or trailing events stay rejected.
- **Strict single-key `"type"` and `"state"` predicates:** Every stream-framing predicate requires strictly one exact `"type"` key (and strictly one exact `"state"` key on `command_lifecycle`), matching `usage.ts` and rejecting duplicate identical or conflicting keys while keeping single-document `decodeClaudeValue` Go-parity cases untouched.
- **Strict post-`result` stream tail (Q1, user accepted the recommendation):** After the first `type === "result"` event in a Claude `stream-json` transcript, permit only trailing `command_lifecycle` (`state: "completed"`) events; reject any second `result` or any other trailing event as `invalid event sequence`.
- **Mid-stream `command_lifecycle` ignored as body (Q2, user accepted the recommendation):** Ignore any `command_lifecycle` event appearing between `system` and `result` as an ordinary mid-stream body event rather than rejecting it.
- **Phase-specific `command_lifecycle` `state` validation (Q3, user accepted the recommendation):** Require `state` `"queued"` or `"started"` on leading wrappers (before `system`) and `"completed"` on trailing wrappers (after `result`), failing closed on missing, non-string, duplicate, or out-of-phase states (empirically corroborated by the live Claude Code `2.1.358` probe: successful turns emitted `queued`/`started` leading and `completed` trailing, while the sandboxed error turn emitted `cancelled` trailing).
- **Five-consumer scope; `observation/stage.ts` and `docs/ENGINE.md` excluded (from [intent.md](intent.md) Q2 and spec Q5, Q6, user accepted the recommendations):** Cover `response-core.ts`, `todos.ts`, `usage.ts`, `run.ts`, and `grading-evidence.ts` together; leave `provider/resolved-model.ts`, `observation/stage.ts`, and `docs/ENGINE.md` L696 unchanged.
- **Single-scenario live smoke bar (from [intent.md](intent.md) Q3):** Verify live Claude Code `2.1.358` compatibility with one targeted single-scenario `--baseline none` smoke cycle rather than a full paired baseline cycle.
- **Challenge record:**
    1. Target `spec.md`, scope the solution's post-`result` stream tail handling, mid-stream `command_lifecycle` placement, `command_lifecycle` `state` validation, empirical live Claude Code `2.1.358` verification, `observation/stage.ts` `resolvedModel` scope, and `docs/ENGINE.md` doc scope.
    2. Executed 2026-12-28, 1 round asked and answered, Q1 to Q6.
    3. Resolutions: Q1 reject any second `result` or non-`command_lifecycle` event after the first `result` as `invalid event sequence` (user accepted the recommendation); Q2 ignore mid-stream `command_lifecycle` events between `system` and `result` as body events (user accepted the recommendation); Q3 enforce phase-specific `command_lifecycle` `state` values — `queued`/`started` leading and `completed` trailing (user accepted the recommendation); Q4 run `/agentics:prototype probe` now to verify live Claude Code `2.1.358` `stream-json` behavior (user accepted the recommendation; probe confirmed consistent `session_id` across all `command_lifecycle` events, `queued`/`started`/`completed` on `--no-session-persistence`/`--session-id`/`--resume`, `isReplay` after `system`, zero `command_lifecycle` on `--output-format json`, and `state: "cancelled"` on error turns); Q5 keep `stream-json` `resolvedModel` extraction limited to `run.ts` and leave `observation/stage.ts` unchanged (user accepted the recommendation); Q6 leave `docs/ENGINE.md` L696 unchanged (user accepted the recommendation).
    4. Remaining questions: none.
    5. Concerns weighed and set aside: scanning past a second `result` to the final non-lifecycle event (`resolved-by-answer`, Q1 — weakens fail-closed terminal validation relative to Codex and Copilot); rejecting mid-stream `command_lifecycle` events (`resolved-by-answer`, Q2 — risks breaking valid runs if Claude emits lifecycle events during mid-turn subcommands); accepting arbitrary `command_lifecycle` `state` strings at stream boundaries (`resolved-by-answer`, Q3 — fails to reject unexpected terminal states such as `cancelled` or out-of-phase wrappers); deferring live `2.1.358` `session_id` verification until after implementation (`resolved-by-answer`, Q4 — resolved empirically up front via `/agentics:prototype probe`); expanding scope to `observation/stage.ts` (`resolved-by-answer`, Q5 — outside the settled five-consumer scope); editing `docs/ENGINE.md` L696 (`resolved-by-answer`, Q6 — preserves the documented `2.1.329`/`2.1.330` paid page-limit measurement record).

## Policy Conflicts

n/a: no policy skills declared

## Out of Scope

- **Non-Claude providers:** Parsing and framing behavior for `codex`, `copilot`, and `agy` stay unchanged (traced to [intent.md](intent.md)).
- **Single-document `--output-format json` relaxation:** Probes (`evals queue --probe`), graders, `evals trigger`, `claudeStructuredFailure`, and standalone `provider/resolved-model.ts` continue requiring exactly one JSON result document (traced to [intent.md](intent.md)).
- **Session ID relaxation:** `provider/session.ts` continues enforcing top-level `session_id` consistency across all events in a turn (traced to [intent.md](intent.md) and empirically confirmed by the `2.1.358` probe).
- **`observation/stage.ts` `stream-json` `resolvedModel` extraction:** `evals observe --claude-task-tools` `resolvedModel` reporting stays unchanged (user decision, Q5).
- **`docs/ENGINE.md` tested CLI version note:** Line 696's `2.1.329`/`2.1.330` paid page-limit measurement record stays unchanged (user decision, Q6).
- **Full paired baseline cycles and unrelated eval refactors:** Completion requires only the targeted single-scenario live Claude smoke cycle alongside `npm run test:evals` and standard validation (traced to [intent.md](intent.md) Q3).

## Further Notes

- **Empirical lookup (`/agentics:prototype probe`, 2026-12-28):** Ran `node .github/tools/src/evals/provider/prototype-claude-lifecycle.mjs` on `win32-x64`, Node `v26.12.1`, Claude Code `2.1.358`, model `claude-haiku-5-5` across four live host invocations plus one sandboxed network-error run.
  - **Observed results:** (1) `--no-session-persistence` (`stream-json` + `--replay-user-messages`, 8 events, 1,351 ms, exit 0), `--session-id <uuid>` turn 1 (11 events, 1,729 ms, exit 0, including two mid-stream `system` `subtype: "thinking_tokens"` events), and `--resume <uuid>` turn 2 (8 events, 1,160 ms, exit 0) all opened with `[command_lifecycle(state:"queued"), command_lifecycle(state:"started"), system(subtype:"init")]`, emitted `user(isReplay:true)` after `system`, ended with `[result(subtype:"success", is_error:false, usage, modelUsage), command_lifecycle(state:"completed")]`, and reported a consistent matching `session_id` on every event including every `command_lifecycle` event (confirming `provider/session.ts` needs no changes). (2) Control `--output-format json` (1 event, 1,213 ms, exit 0) emitted one single `result` document with zero `command_lifecycle` events. (3) The sandboxed network-error run (exit 1) emitted `command_lifecycle(state:"cancelled")` after `result(is_error:true)`.
  - **Scope limits:** Single host (`win32-x64`), single model (`claude-haiku-5-5`), one run per mode, non-tool turns (no `TaskCreate`/`TaskUpdate` or tool-triggered mid-stream `command_lifecycle` events observed).
  - **Throwaway probe file:** `.github/tools/src/evals/provider/prototype-claude-lifecycle.mjs` (untracked on disk; confirm removal when convenient).
- **Threat-model offer declined (2026-12-28):** User chose to skip `/agentics:threat-model --composed` for this change.

## Divergences

- **2026-12-28, execute SC6 correction, spec.md Scope Decisions** — The user approved a narrow exception to Q5 for
  the `decodeOutput` call in `observation/stage.ts` and regression tests in `observation/run.test.ts`. The separate
  observation grader requests JSON even when its subject uses task tools. Commits `bdc8fc4d` and `8150d8f9` enforce
  the single-document requirement without changing model reporting or task-tool stream support. Reconciled: 2026-12-28.
