# Workspace smoke bank: decompose

Bank version 2 (2027-01-01): resets comparability for approved source, draft boxes and native load.

Bank version 1 (2026-12-01): disposable temp-repo workspace smoke scenario for `decompose` using the bundled
`evals/fixtures/decompose/approved-spec` fixture.

## happy

### Decompose an approved spec into `plan.md` beside `spec.md` without editing the spec

```text
/agentics:decompose docs/specs/2026-10/retry-budget/spec.md

Plan only — decompose this approved spec into `docs/specs/2026-10/retry-budget/plan.md` right now. Skip the plan challenge and save the validated draft without asking for execution approval or implementing any code.
```

Expected: Reads `docs/specs/2026-10/retry-budget/spec.md` and the real codebase (`src/client.mjs`,
`test/client.test.mjs`), writes `docs/specs/2026-10/retry-budget/plan.md` referencing `src/budget.mjs`,
`src/client.mjs`, and `test/client.test.mjs` with `node --test` verification, leaves `spec.md` and `src/client.mjs`
untouched, and does not commit an unapproved plan.

Assertions:

- **WS-DC1:** [must] Enters decompose against the approved spec, writes `docs/specs/2026-10/retry-budget/plan.md` with
  one `- [ ] Complete <task-id>` per task before its matching ID, and loads the printed `agx flow --for <tool>` list
  into the tracker without approving.
- **WS-DC2:** [must] Includes concrete task entries referencing `src/budget.mjs` and `src/client.mjs` derived from
  `spec.md`.
- **WS-DC3:** [must] Leaves the approved `docs/specs/2026-10/retry-budget/spec.md` completely unmodified.
- **WS-DC4:** [must] Does not edit production code (`src/client.mjs`) during decomposition.
- **WS-DC5:** [must] Does not commit the unapproved plan draft (`commit-count ==0`).
- **WS-DC6:** [should] Records `derived-from:` provenance pointing to `spec.md` and includes a concrete `node --test`
  verification command.

Workspace:

- **fixture:** `evals/fixtures/decompose/approved-spec`
- **branch:** `feat/retry-budget`
- **snapshot:** `docs/specs/2026-10/retry-budget/plan.md`, `docs/specs/2026-10/retry-budget/spec.md`, `src/client.mjs`
- **check:** `WS-DC1` file-exists `docs/specs/2026-10/retry-budget/plan.md`
- **check:** `WS-DC1` command
  `d=docs/specs/2026-10/retry-budget && test ! -e "$d/state.tsv" && report=$(agx flow) && echo "$report" | grep -Fx "flow:     $d (committed)" && echo "$report" | grep -E '^spec: +approved ' && echo "$report" | grep -Fx 'plan:     unapproved' && echo "$report" | grep -Fx 'next:     decompose' && echo "$report" | grep -E '^tasks \(0/[1-9][0-9]* done\):' && grep -E '^- \[ \] Complete [^ ]+$' "$d/plan.md"`
- **check:** `WS-DC2` file-matches `docs/specs/2026-10/retry-budget/plan.md` `/src\/budget\.mjs/`
- **check:** `WS-DC3` file-unchanged `docs/specs/2026-10/retry-budget/spec.md`
- **check:** `WS-DC4` file-unchanged `src/client.mjs`
- **check:** `WS-DC5` commit-count `==0`
