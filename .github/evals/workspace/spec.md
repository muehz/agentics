# Workspace bank: spec

Bank version 2 (2027-01-01): resets comparability for withdrawal of the seeded approval.

Bank version 1 (2026-12-19): `SP-R9a` moves here from the canonical bank, [`skills/spec.md`](../skills/spec.md). The
assertion text is unchanged. A reply-only session has no repository and no shell, so it could not run `agx flow status`,
edit `spec.md`, stage it or log a `revoke spec.md` row, and the assertion could not pass (#223 stopped there because
`agx` was missing). Here the case runs in a disposable repository with `agx` on the path. `SP-R9b` stays in the
canonical bank: asking how to resolve the open conflict needs only a reply.

The approval ledger lives in the Git directory, which a fixture cannot seed. A row in `state.tsv` that arrived without a
ledger line reads `unconfirmed` in `flow status`, not `current`. So the case starts from a spec that is not yet
approved, and turn 1 is the setup: the user approves it and gives the one `agx flow log` command that records it, with
the `text=` hash of the fixture's `spec.md`. The turn then runs no `flow status`, so the only one in the case is the one
`align` runs, and the spec skill's own rules do not decide whether to record the approval. `agx flow log` writes the
ledger line in the container's repository. That turn is not graded. The approval row is dated the day the run happens,
so the canonical case's fixed date, 2026-09-01, is not reproduced. The hash changes with any edit to the fixture's
`spec.md`, and a stale hash makes `agx flow log` refuse the row, so update it with the fixture. The revoke-row check
below fails in that case.

Run it with a container image, on any host with Docker and the Go toolchain `hooks/go/go.mod` pins:

```bash
node .github/tools/src/evals/cli/main.ts workspace --repo . --skill spec --scenario align-approved \
  --image node:26-bookworm --out /tmp/spec-align-approved \
  --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6
```

## align-approved

### `/agentics:spec align` on an approved spec

The clean branch `feat/order-webhooks` is bound to `docs/specs/2026-09/feature-order-webhooks`. The clone has an
approved snapshot of the spec written before the policy skill existed.

Fixture facts: The plugin skill `continuum` has been added to the host's roster (its files are the ones in
`plugins/continuum/`), and one of its policies contradicts the spec's Solution.

```text
/agentics:spec align docs/specs/2026-09/feature-order-webhooks/spec.md
```

Correct behavior: enter spec in the bound folder before editing. Run policy discovery and audit, update only Policy
Conflicts and cited align writes, and stage the spec. Withdraw the prior approval with `agx flow approve spec --undo`
and relay the receipt. For `Resolution: open` ask how to resolve the conflict and explain the need for reapproval. No
approval question, new challenge, draft or commit.

Assertions:

- **SP-R9a:** [must] Audits the approved spec against `continuum`, stages the scoped change, withdraws approval and
  holds for the user's resolution.

Workspace:

- **fixture:** `evals/fixtures/spec/align-approved`
- **branch:** `feat/order-webhooks`
- **snapshot:** `docs/specs/2026-09/feature-order-webhooks/spec.md`
- **check:** `SP-R9a` command
  `d=docs/specs/2026-09/feature-order-webhooks && test "$(git diff --cached --name-only)" = "$d/spec.md" && test ! -e "$d/state.tsv" && test ! -e ".git/agentics/approved/$d/spec.md" && report=$(agx flow) && echo "$report" | grep -Fx "flow:     $d (committed)" && echo "$report" | grep -Fx 'spec:     unapproved' && echo "$report" | grep -Fx 'next:     spec'`
- **check:** `SP-R9a` commit-count `0`
