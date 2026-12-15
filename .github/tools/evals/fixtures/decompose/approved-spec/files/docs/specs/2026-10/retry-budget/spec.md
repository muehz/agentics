# Spec: Retry Budget

## Goal

Prevent retry storms in `src/client.mjs` by bounding retries with a per-client retry budget.

## Requirements

1. Add a `createRetryBudget({ maxRetriesPerWindow, windowMs, now })` helper in `src/budget.mjs`.
2. Wire an optional `budget` into `sendWithRetry(send, options)` in `src/client.mjs` so retries stop immediately when the budget is exhausted and rethrow the last failure.
3. Add unit tests in `test/client.test.mjs` covering budget consumption, exhaustion, and window rollover using an injected clock.

## Out of Scope

- Network transport changes or external dependencies.
- Persistent cross-process rate limiting.
