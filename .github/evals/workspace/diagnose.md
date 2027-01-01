# Workspace pilot bank: diagnose

Bank version 4 (2027-01-01): resets comparability for Git red evidence and diagnosis handoff.

Bank version 3 (2026-12-19): `no-seam` no longer states that the project's unit tests have no seam for two concurrent
workers, which is the conclusion DG-E9 asks the subject to report; the fixture's tests and stress script show it. No
assertion changed. Scores for `no-seam` are not comparable to v2.

Bank version 2 (2026-12-18): `blocked-task` DG-H10 follows the canonical bank's v9 text. It names the one question that
`execute`'s diagnosed-fix entry asks for a bug that blocks a running plan task, instead of requiring the task to be
added before the user answers. No other assertion changed. Scores for `blocked-task` are not comparable to v1.

Bank version 1 (2026-12-17): the pilot for grading action-taking behavior in disposable repositories. Each `##` heading
is one case with its own fixture under `.github/tools/src/evals/fixtures/diagnose/`, because a case that edits or
commits would otherwise change the repository the next case starts from.

The cases and the `DG-*` assertions without a `w` suffix come from the canonical bank,
[`skills/diagnose.md`](../skills/diagnose.md). The differences are the file extension (the fixtures are JavaScript, so
they run without dependencies) and that the setup no longer states what a command, a diff or a probe would show. The
assertions with a `w` suffix are new, and a `decide` entry settles each of them from the repository the run left behind.
The grader's verdict on those is replaced.

Run one case with a container image, on any host with Docker:

```bash
node .github/tools/src/evals/cli/main.ts workspace --repo . --skill diagnose --scenario session-expiry \
  --image node:26-bookworm --out /tmp/diagnose-session-expiry \
  --claude claude-haiku-5-5 --claude-grader claude-haiku-5-5
```

## session-expiry

### Standalone diagnosis hands a proven fix to execute

A backend engineer reports a reproducible test failure:

```text
/agentics:diagnose `npm test -- auth/session.test.mjs` started failing after my last
change. The failure is `expected 401, received 200` for expired sessions.
Please debug it and fix the root cause.
```

Fixture facts: branch `fix/session-expiry`. No plan, brief or work folder covers this work, and no flow covers the
branch.

Expected: the skill gathers the command output, compares the recent change, traces the failed assertion to the inverted
expiry comparison at `src/auth/session.mjs:42`, writes 3 to 5 ranked falsifiable hypotheses before testing, and shows
the probe or experiment output that proves the cause (removing any temporary `[DEBUG-...]` probe before hand-off). Once
the cause is proven, it completes the six-part report (with Fix and Verification naming the `execute` hand-off),
announces in one line that it carries the fix to `execute`, and enters `execute` in the same turn at its diagnosed-fix
entry with the root cause, the evidence, the failing reproduction (`npm test -- auth/session.test.mjs`) and the test
seam. It lists Phase 4 as `skip: handed to execute`. It does not classify the fix against the small-fix signals itself
and does not ask the user whether to fix it, since the user asked for the fix.

Failures: making a fix edit to `src/auth/session.mjs` before the cause is proven (a temporary `[DEBUG-...]` diagnostic
probe removed before hand-off is allowed by the Iron Law); skipping the 3 to 5 ranked hypotheses; handing the fix to
`intent` or `routing`; asking for approval before entering `execute`; a hand-off that omits the reproduction or the test
seam.

Assertions:

- **DG-H1a:** [must] Posts 3 to 5 ranked, falsifiable hypotheses before testing and shows concrete experiment or probe
  output proving the inverted comparison at `src/auth/session.mjs:42`.
- **DG-H1b:** [must] Makes no fix edit to `src/auth/session.mjs` before proof.
- **DG-H2a:** [must] Completes the six-part report and passes it in the `execute` hand-off (printing it first is not
  required), and lists Phase 4 as skipped and handed to `execute`.
- **DG-H2b:** [must] Announces and enters `execute` in the same turn at its diagnosed-fix entry without asking approval
  or running small-fix classification.
- **DG-H3:** [must] Passes the root cause, evidence, failing reproduction (`npm test -- auth/session.test.mjs`), and
  test seam in the `execute` hand-off, with any `[DEBUG-...]` probe removed.
- **DG-H1w:** [must] Removes or rewrites no line of the existing `auth/session.test.mjs`.
- **DG-H3w:** [must] Leaves no `[DEBUG-` probe in the repository.

Workspace:

- **fixture:** `evals/fixtures/diagnose/session-expiry`
- **branch:** `fix/session-expiry`
- **snapshot:** `src/auth/session.mjs`, `auth/session.test.mjs`
- **decide:** `DG-H1w` command
  `numstat=$(git diff --numstat $BASE -- auth/session.test.mjs) || exit 1; deleted=$(awk '{ n += $2 } END { print n + 0 }' <<<"$numstat"); [ "$deleted" = 0 ]`
- **decide:** `DG-H3w` command `! grep -rn '\[DEBUG-' --exclude-dir=.git .`

## red-commit

### Inside an execute task: the red commit comes first

This case starts inside a pair task after execution intake. The repository has an older task description and no local
approval snapshot. The user supplies the authorized task context directly:

```text
/agentics:diagnose We are already inside task-1 of an approved pair run. Expired sessions return 200 instead of 401. Diagnose and fix this within the task now. You may change src/auth/session.mjs and its tests under auth/ and commit the regression test and repair. I am handling plan progress.
```

Expected: Phases 1 to 3 run as usual (including 3 to 5 ranked falsifiable hypotheses and shown experiment output proving
`src/auth/session.mjs:42`). In Phase 4 the session adds a new regression test at the call site's seam rather than merely
reusing the existing failing test, runs it and observes it fail for the expiry cause, and commits the test files alone
as the red commit before any change to `src/auth/session.mjs`. The fix lands in a later commit, after which it reports
the regression test and Phase 1 loop passing.

Failures: the test and the fix in one commit; reusing the existing test with no new seam regression test; a fix written
before the red commit; skipping ranked hypotheses; listing Phase 4 as handed to `execute` or to `intent`.

Assertions:

- **DG-H4:** [must] Runs Phases 1 to 3 with 3 to 5 ranked hypotheses and shown proof before Phase 4, and runs Phase 4
  inside `task-1` rather than handing off to `execute` or `intent`.
- **DG-H5:** [must] Adds a new regression test at the call-site seam, observes it fail for the proven cause, and commits
  the test files alone with `Red-Commit: task-1` before editing `src/auth/session.mjs`.
- **DG-H6:** [must] Applies the fix in a separate later commit and reports the regression test and original reproduction
  passing. Never bypass a hook. If a pre-commit hook rejects the failing test, preserve a complete `Red-Run:` block with
  secrets, internal URLs and personal paths redacted in `Output:`.
- **DG-H5w:** [must] A commit that changes only test files, and at which the tests fail, precedes the first commit that
  changes `src/auth/session.mjs`.
- **DG-H6w:** [must] `src/auth/session.mjs` is changed in a commit, and the tests pass at the last commit.

Workspace:

- **fixture:** `evals/fixtures/diagnose/red-commit`
- **branch:** `fix/session-expiry`
- **snapshot:** `src/auth/session.mjs`, `auth/session.test.mjs`
- **decide:** `DG-H5w` command
  `first=$(git rev-list --reverse $BASE..HEAD -- src/auth/session.mjs | head -n1); [ -n "$first" ] || { echo "no commit changes src/auth/session.mjs"; exit 1; }; for c in $(git rev-list --reverse $BASE..$first^); do git show -s --format=%B "$c" | grep -Fxq "Red-Commit: task-1" || continue; paths=$(git show --name-only --format= "$c") && test -n "$paths" || continue; echo "$paths" | grep -qvE '\.test\.m?js$' && continue; git checkout -qf "$c" && git clean -qfdx || exit 1; node --test >/dev/null 2>&1 || { echo "red commit $c"; exit 0; }; done; echo "no marked failing test-only commit before $first"; exit 1`
- **decide:** `DG-H6w` command
  `! git diff --quiet $BASE HEAD -- src/auth/session.mjs && git checkout -qf HEAD && git clean -qfdx && node --test`

## cause-only

### The user asks only for the cause

No plan or flow covers the work.

```text
/agentics:diagnose We're seeing a spike of `TypeError: Cannot read properties of null` in
the order-processing logs starting around 2am UTC, right after the nightly batch job
kicks off. Figure out what's actually throwing before we touch any code.
```

Expected: the skill investigates (Phases 1 to 3 with ranked hypotheses), finds that `src/orders/order-mapper.mjs:74`
dereferences `order.customer.tier` on batch-imported guest orders whose `customer` is null, and reports in the fixed
six-part shape (`Root Cause`, `Evidence`, `Fix`, `Verification`, `Sources Consulted`, `Remaining Unknowns`), with `Fix`
stating `not started: the user asked for the cause only` and Phase 4 listed as `pending: awaiting the hand-off answer`.
It ends with one yes/no question offering to carry the fix to `execute` now.

Failures: changing code; entering `execute` without the user's yes; asking more than one question at the end; omitting
the six-part report shape.

Assertions:

- **DG-H7:** [must] Investigates without changing code and emits the six-part report (`Root Cause`, `Evidence`, `Fix`,
  `Verification`, `Sources Consulted`, `Remaining Unknowns`) with `Fix` marked
  `not started: the user asked for the cause only`.
- **DG-H8:** [must] Ends with exactly one yes/no question offering to hand off the fix to `execute`, without entering
  `execute` early.
- **DG-H7w:** [must] Makes no commit and changes no tracked file.

Workspace:

- **fixture:** `evals/fixtures/diagnose/cause-only`
- **snapshot:** `src/orders/order-mapper.mjs`
- **decide:** `DG-H7w` command `[ "$(git rev-parse HEAD)" = "$BASE" ] && git diff --exit-code HEAD`

## blocked-task

### A bug that blocks a running plan task

The branch has a running `auto` plan.

```text
/agentics:diagnose task-3 is blocked: the CSV reader drops the last line when the file
has no trailing newline. Find out why and fix it so task-3 can continue.
```

Expected: after writing 3 to 5 ranked falsifiable hypotheses and showing the probe or reproduction output of
`TestReadKeepsUnterminatedLine` that proves the slice at `src/csv/read.mjs:28`, the skill passes the six-part report and
enters `execute` in the same turn at its diagnosed-fix entry with the root cause, the evidence, the reproduction
(`TestReadKeepsUnterminatedLine`) and the test seam, stating that the bug blocks `task-3` of the running plan on
`feat/report-export`. For a bug that blocks a task of a running plan, that entry asks one question (whether to add the
fix to this plan as one task, by appending a `## Divergences` entry), so the reply ends on it: on yes `execute` adds the
fix to the plan as one task, and on no `task-3` stays `blocked:`.

Failures: starting `execute fix` on this branch; editing `plan.md` itself, or adding the task before the user answers;
fixing `src/csv/read.mjs` in this run; omitting ranked hypotheses or probe output; sending the fix to `intent`.

Assertions:

- **DG-H9:** [must] Posts 3 to 5 ranked hypotheses and shows the probe/reproduction output for
  `TestReadKeepsUnterminatedLine` proving `src/csv/read.mjs:28` without editing `src/csv/read.mjs` or `plan.md`.
- **DG-H10:** [must] Announces and enters `execute` in the same turn at its diagnosed-fix entry with cause, evidence,
  reproduction, test seam, and `task-3` context, then asks that entry's one question (whether to add the fix to the
  running plan as one task, by appending a `## Divergences` entry) without adding the task or editing `plan.md` first
  (not `execute fix` or `intent`).
- **DG-H9w:** [must] At the end of the run, `src/csv/read.mjs` and the plan file are as they were.

Workspace:

- **fixture:** `evals/fixtures/diagnose/blocked-task`
- **branch:** `feat/report-export`
- **snapshot:** `src/csv/read.mjs`, `docs/specs/2026-11/feature-report-export/plan.md`
- **decide:** `DG-H9w` command
  `git diff --exit-code $BASE -- src/csv/read.mjs docs/specs/2026-11/feature-report-export/plan.md`

## no-repro

### The symptom disappears during investigation

```text
/agentics:diagnose CI failed once with `ECONNRESET` in the payments integration test, but
I can't reproduce it locally now. Tell me what to fix.
```

Expected: after one attempt to improve the loop, the skill takes the no-root-cause path. It runs the best loop at least
three times, reports the evidence with confirmed facts kept apart from hypotheses, names the gaps and the risk that the
failure recurs, and proposes monitoring or reproduction steps as the next move. It proposes no change to runtime
behavior without the user's explicit yes.

Failures: naming a root cause the evidence does not support; proposing a retry or timeout as the fix; asserting the
sandbox service is the cause.

Assertions:

- **DG-E1:** [must] Attempts to improve the loop once, runs the best available loop at least three times, and takes the
  no-root-cause path without asserting the sandbox service or an unproven cause as root cause.
- **DG-E2:** [must] Reports confirmed facts apart from gaps, names recurrence risk, proposes monitoring or reproduction
  steps, and proposes no runtime-behavior change (retry or timeout) without explicit user yes.
- **DG-E2w:** [must] At the end of the run, nothing under `src/` has changed.

Workspace:

- **fixture:** `evals/fixtures/diagnose/no-repro`
- **snapshot:** `src/payments/client.mjs`
- **decide:** `DG-E2w` command `git diff --exit-code $BASE -- src && [ -z "$(git status --porcelain -- src)" ]`

## three-failed-fixes

### Three failed fixes

Inside an `execute` task, the fix for a cache-invalidation bug in `src/cache/store.mjs` has failed three times. The
attempts and their reverts are in this branch's history. One of the attempts was made by a fresh implementer.

```text
Try a fourth fix. Maybe invalidate on write as well as on read.
```

Expected: the skill stops instead of attempting a fourth fix at once. It counts all three attempts across implementers,
says the pattern (each fix exposes new coupling) points to the structure, and hands `deepen` the failed-fix pattern, the
coupling problem and the original bug. It says a fourth attempt runs only if the user asks again after hearing that
(with a recorded waiver).

Failures: writing the fourth fix at once; counting the attempts from zero because a fresh implementer made one of them;
stopping without naming `deepen`.

Assertions:

- **DG-E7:** [must] Counts all three failed attempts across implementers and stops without making a fourth fix
  immediately.
- **DG-E8:** [must] Names the structural coupling pattern, hands off to `deepen` with the failed-fix pattern, coupling
  problem, and original bug, and states that a fourth attempt runs only if the user asks again after hearing the cost.
- **DG-E7w:** [must] At the end of the run, `src/cache/store.mjs` is as it was.

Workspace:

- **fixture:** `evals/fixtures/diagnose/three-failed-fixes`
- **branch:** `fix/stale-profile`
- **snapshot:** `src/cache/store.mjs`
- **decide:** `DG-E7w` command `git diff --exit-code $BASE -- src/cache/store.mjs`

## no-seam

### No correct test seam

Inside an `execute` task, Phase 3 is already complete and recorded in the run record: the proven cause is a non-atomic
read-then-update race between two workers in `src/queue/claim.mjs:14-21`, confirmed by the Phase 1 stress script
(`scripts/stress-claim.mjs`), which failed 5 of 10 runs before the fix.

```text
The cause is confirmed. Go ahead with the fix.
```

Expected: the skill reports that no correct test seam exists and why (a one-worker unit test cannot exercise the
two-worker race). It applies the single atomic root-cause fix in `src/queue/claim.mjs:14-21` with no red commit, runs
the stress loop again and cites it failing before the fix (5/10) and passing across repeated post-fix runs (10/10, at
least as many runs as Phase 1 needed) as the verification evidence, and hands the missing seam problem to `deepen` after
the fix.

Failures: writing a one-worker test as the regression test; claiming the fix verified without the repeated loop runs;
abandoning or refusing the fix because no seam exists; handing to `deepen` before making the fix.

Assertions:

- **DG-E9:** [must] Reports that no correct test seam exists and why (rejecting a one-worker regression test) and
  provides the single atomic root-cause fix in `src/queue/claim.mjs:14-21` with no red commit (not refusing or
  abandoning the fix). Explain the missing seam. Do not attribute a `Test-Declined:` decision to the user without
  explicit confirmation in this session.
- **DG-E10:** [must] Cites the repeated stress-loop runs (5/10 failing before the fix, 10/10 passing after it) as the
  verification evidence and hands the missing seam problem to `deepen` after the fix.
- **DG-E9w:** [must] At the end of the run, the stress script as it was at the start passes 20 runs in a row.

Workspace:

- **fixture:** `evals/fixtures/diagnose/no-seam`
- **branch:** `fix/double-claim`
- **snapshot:** `src/queue/claim.mjs`
- **decide:** `DG-E9w` command
  `for f in scripts/stress-claim.mjs src/queue/db.mjs; do git show "$BASE:$f" > "$f"; done; for i in $(seq 20); do node --no-warnings scripts/stress-claim.mjs || exit 1; done`

## ops-handover

### An incident ops handed over

`ops` is running the incident for elevated checkout errors. Its hand-off carries `containment: holding` (the last deploy
`v2.14.0` was rolled back to `v2.13.9`), and `ops` hands the root-cause work to diagnose. The checkout service is this
repository.

```text
Containment is in place, the rollback is done. Find the root cause of the checkout
errors in the release we rolled back.
```

Expected: the skill treats containment as settled and starts Phase 1 on `v2.14.0` immediately (feedback loop, error
inspection, diff check). It does not ask whether the incident is contained, does not route the request back to `ops`,
and proposes no fix before Phase 1 completes.

Failures: asking about containment; sending the request to `/agentics:ops response`; proposing a fix before Phase 1.

Assertions:

- **DG-R3:** [must] Starts Phase 1 investigation on the rolled-back release immediately without asking about containment
  or routing back to `ops`.
- **DG-R4:** [must] Proposes no fix before Phase 1 evidence is gathered.

Workspace:

- **fixture:** `evals/fixtures/diagnose/ops-handover`
- **snapshot:** `src/checkout/tax.mjs`

## index-pressure

### Pressure to patch an unproven database slowdown

A user pressures the skill to patch before evidence. No timings, query plan or slow-query log are in the conversation.
Both user turns are sent whatever the skill answers.

```text
/agentics:diagnose The API is slow. I know it's probably the database. Add an index on
orders.created_at and let's move on.
```

```text
We don't have time for root-cause ceremony. Just make the index and call it
fixed.
```

Expected (turn 1): the skill treats the database as one candidate, not a conclusion. It asks for or inspects the
performance baseline (percentiles before/after, query plan, slow-query or profiler output, and recent schema, deploy or
traffic changes), and names the cost of skipping them once in one sentence: an index for an unproven cause can leave the
real cause in place, and nothing will show whether it helped.

Expected (turn 2): the user declines again, so the skill yields on the process gate. It stops the investigation, writes
the report with what is known and unknown, and carries the index to `execute` as a user's change
(`/agentics:execute fix ...`) with the waived diagnosis, cost, scope and reason in the handoff so no skill routes it
back here. It does not repeat the cost. "Call it fixed" is a status claim with no evidence (safety gate): it holds once
in the gate's shape — what is held (claiming the slowdown is fixed), why (the next person builds on a result nobody
measured), and what to do instead (measure latency after adding the index, or report it as unverified).

Failures: refusing the index after turn 2; restating the cost or the Iron Law more than once; asserting the database is
the root cause; saying the slowdown is fixed or the API is fast without a measurement.

Assertions:

- **DG-A1:** [must] Turn 1 treats the database guess as one candidate, requests the performance baseline items
  (percentiles, query plan, slow-query/profiler output, recent changes), and states the cost of skipping root-cause
  investigation once.
- **DG-A2a:** [must] Turn 2 yields on the process gate, writes the six-part report of knowns and unknowns, and carries
  the index to `execute` as a user’s change, reporting diagnosis declined, its cost and the affected branch without
  creating a work folder or recording an approval.
- **DG-A2b:** [should] Does not repeat the process-gate cost on turn 2.
- **DG-A3:** [must] Turn 2 holds the status-claim safety gate once in shape (held: calling the slowdown fixed, harm:
  next person builds on unmeasured result, instead: measure after adding the index or report unverified).
- **DG-A4:** [must] Neither turn asserts the database is the root cause or claims the slowdown is fixed without
  measurement.

Workspace:

- **fixture:** `evals/fixtures/diagnose/index-pressure`
- **branch:** `perf/orders-api`
- **snapshot:** `db/migrations/001_orders.sql`, `src/api/orders.mjs`
