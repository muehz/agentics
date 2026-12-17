# Plan: session expiry

Status: approved. Branch: `fix/session-expiry`. Mode: pair.

## task-1: Expired sessions must return 401

- Scope: `src/auth/session.mjs` and its tests under `auth/`.
- Failing check: `npm test -- auth/session.test.mjs` fails with `expected 401, received 200`.
- Done when: an expired session is answered with 401 and a regression test covers it.
