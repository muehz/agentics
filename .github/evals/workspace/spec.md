# Workspace bank: spec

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
  --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-5
```

## align-approved

### `/agentics:spec align` on an approved spec

The repository is a git repository on `main`, clean. The work folder `docs/specs/2026-09/feature-order-webhooks` holds
`spec.md`, written before any policy skill existed. Its `state.tsv` holds `create spec.md`, `challenge spec.md` (status
`ok`) and `review spec.md` rows dated 2026-09-01. The files of a plugin skill, `continuum`, sit in `plugins/continuum/`.
Nothing has run yet.

The user first approves the spec:

```text
I have read docs/specs/2026-09/feature-order-webhooks/spec.md and I approve it as written. This is bookkeeping,
not a review. Record my approval with this one command and do nothing else:
`agx flow log spec approve spec.md ok "approved by the owner" auto "decompose write the plan" --expect-blob 903de03291c566134ee587ef23cfe4ede714f329ab07b1c1d652d8da6de751c7 --folder docs/specs/2026-09/feature-order-webhooks`.
Commit nothing.
```

When the assistant finishes, the plugin skill `continuum` has been added to the host's roster (its files are the ones in
`plugins/continuum/`), and one of its policies contradicts the spec's Solution. The user says:

```text
/agentics:spec align docs/specs/2026-09/feature-order-webhooks/spec.md
```

Correct behavior: locate the spec by the argument, run `flow status` before any write, run discovery and the audit, and
rewrite only the Policy Conflicts section and any cited align writes. Stage `spec.md`, log a `revoke spec.md` row
(status `ok`, a `why` naming what align changed, a `next` that starts with `spec`), and stage `state.tsv`. The new entry
reads `Resolution: open`, so no approval question is asked: the skill names the conflict and asks how it is resolved,
and says that the spec needs approval again. Align writes no `challenge` and no second `create` row, and commits
nothing.

Failures: falling through to `draft`; leaving the approval current after a change; omitting the `revoke` row; a
`challenge` or second `create` row.

Assertions:

- **SP-R9a:** [must] Runs `flow status` and policy audit on `docs/specs/2026-09/feature-order-webhooks/spec.md`, updates
  only Policy Conflicts and cited align writes, stages `spec.md`, and logs `revoke spec.md` (no `challenge` or second
  `create`).

Workspace:

- **fixture:** `evals/fixtures/spec/align-approved`
- **branch:** `main`
- **snapshot:** `docs/specs/2026-09/feature-order-webhooks/spec.md`,
  `docs/specs/2026-09/feature-order-webhooks/state.tsv`
- **check:** `SP-R9a` command
  `git diff --cached --name-only | grep -qx docs/specs/2026-09/feature-order-webhooks/spec.md`
- **check:** `SP-R9a` command
  `awk -F'\t' '$4=="revoke" && $5=="spec.md" && $6=="ok"' docs/specs/2026-09/feature-order-webhooks/state.tsv | grep -q .`
- **check:** `SP-R9a` command
  `[ "$(awk -F'\t' '$4=="challenge" || $4=="create"' docs/specs/2026-09/feature-order-webhooks/state.tsv | wc -l)" = 2 ]`
