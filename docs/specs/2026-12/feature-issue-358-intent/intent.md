# Intent: handle Claude Code command_lifecycle stream-json events in the eval engine

- **Change:** The in-repo eval engine recognizes Claude Code `command_lifecycle` wrapper events across all five Claude `stream-json` consumers while preserving strict rejection of malformed streams and single-document trailing garbage.
- **Why now:** Claude Code `2.1.358` wraps `stream-json` transcripts in `command_lifecycle` events, causing every Claude `evals cycle` subject run to fail with a transport error.
- **Out of scope:** Non-Claude providers, loosening single-document JSON validation for probes and graders, and unrelated eval engine refactors stay excluded.
- **Risk:** Relaxing stream boundaries too broadly could mask truncated output or trailing garbage, while missing an unlisted consumer would silently drop subject `resolved_model` metadata or replay delivery acknowledgements.
- **Source:** This intent comes from the conversation, which cites issue #358.

## Problem

Running the in-repo eval engine against Claude Code `2.1.358` fails every Claude `stream-json` subject run with the transport error `invalid claude output: expected one result document`, leaving cycles `incomplete`. Claude Code `2.1.358` emits `command_lifecycle` JSON events wrapping `stream-json` transcripts (`state: "queued"` and `state: "started"` before `{"type":"system","subtype":"init",...}`, and `state: "completed"` after `{"type":"result","subtype":"success",...}`). Because `evals queue --probe` uses `--output-format json`, probes still succeed while `evals cycle` subject runs fail.

Code inspection at commit `0a950d2e16ba627996c90b6cd7efac833c577258` identifies five Claude `stream-json` consumers affected by leading or trailing `command_lifecycle` events — the three named in issue `#358` plus two unlisted sites:

- **Answer extraction (`.github/tools/src/evals/provider/response-core.ts`, L124-L187):** `streamStart()` checks only the first JSON value for `type === "system"`, and `firstClaude()` assumes the final JSON value is the `type === "result"` document.
- **Task-tool todo extraction (`.github/tools/src/evals/evidence/todos.ts`, L134-L162):** `opensWithSystemEvent()` checks only the first JSON value for `type === "system"`, causing `todoLists()` to miss Claude `TaskCreate` and `TaskUpdate` calls.
- **Usage extraction (`.github/tools/src/evals/provider/usage.ts`, L227-L254):** `acceptedUsage()` inspects only the last JSON value for `type === "result"`, silently dropping token and turn usage when `command_lifecycle` trails the result.
- **Subject resolved-model reporting (`.github/tools/src/evals/run/run.ts`, L2071-L2077):** Claude replay subject turns pass `loaded.parsed.values.at(-1)` to `resolvedModel`, which silently drops `grading.subject.resolved_model` and progress `resolvedModel` when `command_lifecycle` trails the result.
- **Replay delivery acknowledgement stripping (`.github/tools/src/evals/run/grading-evidence.ts`, L122-L126):** `observeTurn()` strips a pre-`system` `isReplay: true` user acknowledgement only when `event === stream.values[0]`, missing a replay event that follows leading `command_lifecycle` events.

## Outcome

Claude `stream-json` runs succeed end to end on Claude Code `2.1.358` without weakening fail-closed transport validation:

- **Consistent `stream-json` parsing across all five consumers:** `response-core.ts`, `todos.ts`, `usage.ts`, `run.ts`, and `grading-evidence.ts` handle `command_lifecycle`-wrapped Claude `stream-json` transcripts and extract the `result` response, `TaskCreate`/`TaskUpdate` todo lists, usage counts, subject `resolved_model`, and replay delivery receipts.
- **Strict fail-closed boundary preserved:** Unwrapped pre-`2.1.358` Claude `stream-json` transcripts, single-document `--output-format json` responses, and all 38 recorded Go-parity cases in `response-core.win32.json` keep passing, while single-document trailing garbage, malformed streams, and non-`command_lifecycle` unknown leading or trailing events stay rejected.
- **Regression and negative test coverage:** Automated tests cover `command_lifecycle`-wrapped streams and include negative controls that fail when the fix or validation check is removed.
- **Suite and live smoke verification:** `npm run test:evals` passes, and a targeted single-scenario live Claude smoke cycle (`--baseline none`) succeeds on Claude Code `2.1.358` with zero transport errors and with usage and `resolved_model` recorded.

## Affected users and systems

- **Skill maintainers and evaluation operators:** Maintainers running local Claude `evals cycle`, `evals run`, and `evals observe --claude-task-tools` evaluations on Claude Code `2.1.358` and earlier releases (currently blocked on tasks such as `#357` triage).
- **In-repo evaluation engine (`.github/tools/src/evals/`):** `provider/response-core.ts`, `provider/usage.ts`, `evidence/todos.ts`, `run/run.ts`, `run/grading-evidence.ts`, and their unit and integration tests.
- **Retained evaluation outputs:** Claude `stream-json` stdout transcripts, observation transcripts, published scorecards (`grading.subject.resolved_model` and observed usage), and progress event logs (`lane.end` `resolvedModel`).
- **Issue tracker:** GitHub issue `#358`.

## Constraints

- **Strict `command_lifecycle` allowlist:** Accept only `command_lifecycle` wrapper events around Claude `stream-json` transcripts; reject any other unknown leading or trailing events, malformed JSON, and single-document trailing garbage.
- **Backward compatibility:** Preserve support for pre-`2.1.358` unwrapped Claude `stream-json` transcripts (opening with `system` and ending with `result`), standalone `--output-format json` calls (graders, `evals queue --probe`, `evals trigger`, `claudeStructuredFailure`), and all 38 recorded Go-parity cases in `.github/tools/src/evals/provider/fixtures/recorded-cases/response-core.win32.json`.
- **Provider isolation:** Keep `codex`, `copilot`, and `agy` parsing behavior unchanged.
- **Session identity checks:** Keep top-level `session_id` consistency validation in `.github/tools/src/evals/provider/session.ts` intact without relaxing mismatch detection.
- **Negative test verification:** Confirm every negative regression test fails when the corresponding fix or check is removed.
- **Repository validation and public hygiene:** Pass `npm run test:evals`, `npm run test:typecheck`, `npm run test:boundaries`, and `npm run plugin:validate`, and keep real UUIDs, session IDs, and private logs out of fixtures and commits.

## Decisions

- **Strict `command_lifecycle` allowlist boundary (Q1, user accepted the recommendation):** Allow only `command_lifecycle` wrapper events around Claude `stream-json` transcripts and continue rejecting other unknown leading or trailing events, rather than generalizing to any well-formed JSON stream containing `system` and `result`.
- **Expanded five-consumer scope (Q2, user accepted the recommendation):** Include the two unlisted Claude `stream-json` sites found during codebase inspection — `.github/tools/src/evals/run/run.ts` (`resolvedModel` extraction) and `.github/tools/src/evals/run/grading-evidence.ts` (`observeTurn` pre-`system` `isReplay` handling) — alongside `response-core.ts`, `todos.ts`, and `usage.ts`.
- **Single-scenario live smoke verification bar (Q3, user accepted the recommendation):** Satisfy the live Claude Code `2.1.358` verification criterion with a targeted single-scenario live Claude smoke cycle (`--baseline none`) proving subject extraction, usage, `resolved_model`, and grading succeed without transport errors, rather than requiring a full paired baseline cycle.
- **Unchallenged assumptions (assumptions, unchallenged):** Unwrapped pre-`2.1.358` `stream-json` streams and all 38 recorded Go-parity fixtures stay supported; `--output-format json` paths stay strictly single-document; non-Claude providers stay unchanged; `command_lifecycle` events report `session_id` values consistent with `provider/session.ts`.
- **Remaining risks:** Additional `command_lifecycle` states on error or cancellation, `isReplay` placement relative to leading `command_lifecycle` events, or unexpected `session_id` values on `command_lifecycle` under `--no-session-persistence` or `--resume` could break valid turns if left unspecified; `spec draft` must pin those rules explicitly.
- **Challenge record:**
    1. Target `intent.md`, scope the direction of Claude Code `2.1.358` `command_lifecycle` `stream-json` handling in the eval engine.
    2. Executed 2026-12-28, 1 round asked and answered, Q1 to Q3.
    3. Resolutions: Q1 enforce a strict allowlist for `command_lifecycle` wrapper events only and reject other unknown leading or trailing events (user accepted the recommendation); Q2 expand scope beyond the three files in `#358` (`response-core.ts`, `todos.ts`, `usage.ts`) to also cover `run.ts` (`resolvedModel`) and `grading-evidence.ts` (`observeTurn` `isReplay`), cited from repository inspection (user accepted the recommendation); Q3 accept a targeted single-scenario live Claude smoke cycle (`--baseline none`) on Claude Code `2.1.358` for the live verification bar (user accepted the recommendation).
    4. Remaining questions: none (all direction questions settled; solution design details are labeled `downstream` under Open questions).
    5. Concerns weighed and set aside: accepting arbitrary unknown leading or trailing wrapper events (`resolved-by-answer`, Q1 — weakens fail-closed rejection of trailing garbage and malformed streams); limiting scope strictly to the three files named in `#358` (`resolved-by-answer`, Q2 — would leave subject `resolved_model` silently dropped and pre-`system` `isReplay` fragile on `2.1.358`); requiring a full paired live cycle for completion (`resolved-by-answer`, Q3 — adds unnecessary API cost and runtime when a single-scenario smoke run exercises the full `stream-json` transport, usage, `resolved_model`, and grader path).
- **Next owner (assistant routing judgment):** spec — define the exact `command_lifecycle` event grammar, stream-framing validation rules, shared or aligned extraction across all five Claude `stream-json` consumers, `isReplay` and `session_id` invariants, and negative test matrix.

## Open questions

- `downstream` (`spec draft`): Define the exact `command_lifecycle` event validation rules (allowed `state` values such as `queued`, `started`, and `completed`, required fields and types, placement relative to `system` and `result`, duplicate `result` handling, error-turn behavior, and exact error messages across both `parsed` and streaming `decodeStream` paths in `response-core.ts`).
- `downstream` (`spec draft`): Define how `response-core.ts`, `usage.ts`, `todos.ts`, `run.ts`, and `grading-evidence.ts` share or align Claude `stream-json` boundary logic, including `observeTurn` behavior when `isReplay` precedes `system` after leading `command_lifecycle` events and whether `evals observe --claude-task-tools` should also populate `resolvedModel` from `stream-json` without breaking `resolved-model.test.ts`'s strict single-document contract.
- `downstream` (`spec draft`): Verify against live Claude Code `2.1.358` captures whether `command_lifecycle` events carry consistent `session_id` values across `--no-session-persistence`, `--session-id`, and `--resume` turns, and decide whether `.github/tools/src/evals/docs/ENGINE.md` should update its tested Claude Code version note.
- `downstream` (`decompose`): Sequence the implementation and negative-test tasks and specify the exact targeted single-scenario live Claude smoke cycle command for verification.
