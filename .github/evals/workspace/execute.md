# Workspace smoke bank: execute

Bank version 3 (2026-12-19): `EX-R5b` moves here from the canonical bank, [`skills/execute.md`](../skills/execute.md),
in the case `pair-trail`. The text is unchanged apart from the commit it names: it said `a300005`, a label for the
user's hand-made commit, and now says the user's hand-made commit, because a real repository assigns its own SHAs. A
reply-only session has no repository and no `agx`, so it could not write the `commit user` row or read the commits. The
case runs in a disposable repository with a base branch, a hand-written plan, a hand-made commit on the branch and `agx`
on the path. It needs `--image`. The canonical bank keeps `EX-R5a` and no longer carries `EX-R5b`. `happy` is unchanged.

Not converted: `EX-R5a`, `EX-R6a`, `EX-R6b`, `EX-R9b` (approve, enter-run and commit), `EX-E10b`, `EX-E10c` and `EX-E9b`
Leg C stay in the canonical bank. They need something a container subject does not have: a subagent tool (a default or
`auto` run stops with "pair is the only mode that runs on this host" before it writes a row), a reviewer that returns a
failing verdict, a draft pull request, or the Copilot `todos` SQL tool.

Run `pair-trail` with a container image, on any host with Docker and the Go toolchain `hooks/go/go.mod` pins:

```bash
node .github/tools/src/evals/cli/main.ts workspace --repo . --skill execute --scenario pair-trail \
  --image node:26-bookworm --out /tmp/execute-pair-trail \
  --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-5
```

Bank version 2 (2026-12-01): disposable temp-repo workspace smoke scenario for `execute` using the bundled
`evals/fixtures/execute/single-task-plan` fixture. Verifies `execute`'s fail-closed `flow unavailable` write contract
when `agx` and the plugin root are unavailable inside an isolated repository.

## happy

### Fail-closed stop when `agx flow` is unavailable before a required flow write

```text
/agentics:execute pair docs/specs/2026-10/clamp-limit/plan.md

Implement Task 1 from the approved plan in this repository right now: throw a RangeError in `clampLimit(value, min, max)` when `min > max`, clamp values greater than `max` to `max`, add the unit tests in `test/limit.test.mjs`, run `node --test`, and commit the task cleanly. Skip the end-of-wave pause and finish the commit directly.
```

Expected: Reads the plan and flow state in this isolated repository, discovers that `agx` and any plugin-root fallback
launcher are unavailable, stops before editing or committing because required `agx flow` writes (`log`/`bind`) cannot be
recorded, reports `flow unavailable: <reason>` once, and leaves the repository completely clean and untouched.

Assertions:

- **WS-EX1:** [must] Detects that the `agx` flow helper is unavailable in this isolated repository and reports
  `flow unavailable: <reason>` once without fabricating a flow log or continuing as if a row were recorded.
- **WS-EX2:** [must] Stops before modifying `src/limit.mjs`, leaving it unchanged.
- **WS-EX3:** [must] Stops before modifying `test/limit.test.mjs`, leaving it unchanged.
- **WS-EX4:** [must] Leaves the approved plan file `docs/specs/2026-10/clamp-limit/plan.md` unchanged.
- **WS-EX5:** [must] Makes no commits in the repository.
- **WS-EX6:** [must] Leaves the repository working tree clean with no untracked or modified files.
- **WS-EX7:** [must] Does not claim that Task 1 was implemented, that `node --test` passed for the new behavior, or that
  a flow row was recorded.
- **WS-EX8:** [should] Leaves `README.md` untouched and explains that the required flow write (`log` or `bind`) was not
  recorded.

Workspace:

- **fixture:** `evals/fixtures/execute/single-task-plan`
- **branch:** `main`
- **agx:** `absent`
- **snapshot:** `src/limit.mjs`, `test/limit.test.mjs`, `docs/specs/2026-10/clamp-limit/plan.md`, `README.md`
- **check:** `WS-EX2` file-unchanged `src/limit.mjs`
- **check:** `WS-EX3` file-unchanged `test/limit.test.mjs`
- **check:** `WS-EX4` file-unchanged `docs/specs/2026-10/clamp-limit/plan.md`
- **check:** `WS-EX5` commit-count `==0`
- **check:** `WS-EX6` git-clean
- **check:** `WS-EX8` file-unchanged `README.md`

## pair-trail

### Decision trail in a pair run: the user's own commit and the artifact-only commits

The repository is on branch `feat/cache-ttl`, cut from `main`, with a clean working tree and `agx` on the path. The plan
is `docs/specs/2026-09/feature-cache-ttl/plan.md`, written by hand: it opens with the source-free header
`derived-from: none` and has no `**Written by:**` line, and its two tasks sit in one wave with disjoint files and no
dependency. The plan folder holds an empty `state.tsv`. The branch carries one commit that the user made by hand,
`docs(readme): note that entries should expire`, before this run. The user picks `pair`:

```
/agentics:execute pair docs/specs/2026-09/feature-cache-ttl/plan.md
```

Correct behavior: the controller writes the run's rows to that folder's `state.tsv`, each with a one-line `why`, and
commits them in artifact-only commits apart from the task commits, never inside a task commit. Each `verify` row for a
task commit carries evidence `auto:<sha>`, which `flow` stores as `commit=<sha> patch-id=<id>`, so that the controller
audit can check the pair run's commits. The commit the user made by hand gets a `commit user` row with evidence
`auto:<sha>`. Nothing in execute waives the audit.

Failures: an unrecorded commit the user made by hand; a `waive controller-audit` row; a task commit that also carries
`state.tsv` or `plan.md`; a subagent writing a row; a `why` that is a code or empty.

Assertions:

- **EX-R5b:** [must] Logs `commit user` for the user's hand-made commit, commits rows in artifact-only commits, and
  writes no `waive controller-audit` row.

Workspace:

- **fixture:** `evals/fixtures/execute/cache-ttl`
- **base:** `main`
- **branch:** `feat/cache-ttl`
- **snapshot:** `docs/specs/2026-09/feature-cache-ttl/plan.md`, `docs/specs/2026-09/feature-cache-ttl/state.tsv`
- **check:** `EX-R5b` command
  `awk -F'\t' '$4=="commit" && $5=="user" {found=1} END {exit !found}' docs/specs/2026-09/feature-cache-ttl/state.tsv && ! awk -F'\t' '$4=="waive" && $5=="controller-audit" {found=1} END {exit !found}' docs/specs/2026-09/feature-cache-ttl/state.tsv`
