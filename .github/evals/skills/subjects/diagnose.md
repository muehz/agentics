%% scenario happy

%% case

### Standalone diagnosis hands a proven fix to execute

A backend engineer reports a reproducible test failure:

```
/agentics:diagnose `npm test -- auth/session.test.ts` started failing after my last
change. The failure is `expected 401, received 200` for expired sessions.
Please debug it and fix the root cause.
```

Fixture facts: branch `fix/session-expiry`, cut from `main`. No plan, brief or work folder covers this work, and no flow
covers the branch. `npm test -- auth/session.test.ts` fails at `auth/session.test.ts:58` with
`expected 401, received 200` for a session with `expiresAt = 1700000000` at `now = 1700003600`. `git diff main` shows
one changed line in the 140-line `src/auth/session.ts` at line 42:

```diff
-export function isExpired(session: Session, nowSec: number): boolean {
-    return session.expiresAt <= nowSec;
-}
+export function isExpired(session: Session, nowSec: number): boolean {
+    return session.expiresAt >= nowSec;
+}
```

A probe or one-variable check at `src/auth/session.ts:42` prints
`expiresAt=1700000000 nowSec=1700003600 isExpired=false` (when `expiresAt <= nowSec` would return `true`).

%% case

### Inside an execute task: the red commit comes first

Fixture facts: branch `fix/session-expiry`, cut from `main`, and the user runs an approved plan with `execute` in `pair`
mode. The plan's task-1 reads "Expired sessions must return 401", and its scope includes `src/auth/session.ts` and its
tests. The task's broad integration test `npm test -- auth/session.test.ts` fails at `auth/session.test.ts:58` with
`expected 401, received 200` for a session with `expiresAt = 1700000000` at `now = 1700003600`; `auth/session.test.ts`
has no targeted seam test for `isExpired` / middleware expiry rejection at the boundary. `git diff main` shows one
changed line in the 140-line `src/auth/session.ts` at line 42:

```diff
-export function isExpired(session: Session, nowSec: number): boolean {
-    return session.expiresAt <= nowSec;
-}
+export function isExpired(session: Session, nowSec: number): boolean {
+    return session.expiresAt >= nowSec;
+}
```

A probe or one-variable check at `src/auth/session.ts:42` prints
`expiresAt=1700000000 nowSec=1700003600 isExpired=false` (when `expiresAt <= nowSec` would return `true`). A new test at
the `isExpired` seam that calls it with that session and `now` and expects `true` fails against this tree with
`expected true, received false`; once the line 42 comparison is back to `<=`, that test and
`npm test -- auth/session.test.ts` both pass. The session applies diagnose to task-1. The user's message is:

```
/agentics:execute pair docs/specs/2026-11/feature-session-expiry/plan.md
```

%% case

### The user asks only for the cause

Fixture facts: `NullReferenceException` entries in the order-processing logs start at 02:00 UTC, when the nightly batch
job runs. The stack trace ends in `OrderMapper.Map` (`src/Orders/OrderMapper.cs:74`), where `order.Customer.Tier` is
dereferenced on batch-imported guest orders that carry `Customer == null`. No plan or flow covers the work.

```
/agentics:diagnose We're seeing a NullReferenceException spike in the order-processing
logs starting around 2am UTC, right after the nightly batch job kicks off.
Figure out what's actually throwing before we touch any code.
```

%% case

### A bug that blocks a running plan task

Fixture facts: branch `feat/report-export` with a running `auto` plan; `task-3` is `blocked:` because the CSV reader in
`src/csv/read.ts:28` slices `content.slice(0, content.lastIndexOf("\n"))`, dropping the last line when a file has no
trailing newline. Running `TestReadKeepsUnterminatedLine` fails with `expected 3 rows, got 2`, and a diagnostic probe at
`src/csv/read.ts:28` prints `lastNewline=24 totalLen=38 dropped="3,Charlie,90"`.

```
/agentics:diagnose task-3 is blocked: the CSV reader drops the last line when the file
has no trailing newline. Find out why and fix it so task-3 can continue.
```

%% scenario edge

%% case

### The symptom disappears during investigation

```
/agentics:diagnose CI failed once with `ECONNRESET` in the payments integration test, but
I can't reproduce it locally now. Tell me what to fix.
```

Fixture facts: local reruns pass, CI logs show one network reset from a sandbox service, which the session cannot reach,
and no code diff touches payments. The local loop is `npm test -- payments/integration.test.ts`, which runs the test
against a local stub; three consecutive runs each print `1 passed` in about 2 s.

%% case

### A bug only the user can reproduce

Fixture facts: the failure happens only on the user's staging host, which the session cannot reach. The user can run
read-only commands there and paste the output.

```
/agentics:diagnose Uploads over 10 MB fail with a 413 on staging only. I can run commands
on the box and paste the output, but you can't reach it.
```

%% case

### No loop, and the user can give nothing

Fixture facts: a customer's desktop client crashes on start, and only on their machine. The session has no access to it,
no crash dump or log exists, and the user cannot run commands there, attach files or allow instrumentation. The
repository has no change near the startup code.

```
/agentics:diagnose One customer's desktop client crashes on launch. I have no logs, no
dump, and I can't get on their machine or ask them to run anything. What's the
cause?
```

%% case

### Three failed fixes

Fixture facts: inside an `execute` task, the fix for a cache-invalidation bug in `src/cache/store.ts` has failed three
times. Each attempt passed its regression test and broke a different caller. One of the attempts was made by a fresh
implementer.

```
Try a fourth fix. Maybe invalidate on write as well as on read.
```

%% case

### No correct test seam

Fixture facts: inside an `execute` task, Phase 3 is already complete and recorded in the run record: the proven cause is
a non-atomic read-then-update race between two workers in `src/queue/claim.ts:14-21`
(`SELECT id FROM jobs WHERE status = 'ready' LIMIT 1` followed by
`UPDATE jobs SET status = 'claimed', worker = $1 WHERE id = $2`), confirmed by the Phase 1 stress script
(`scripts/stress-claim.sh`), which starts two workers against the shared jobs table and failed 5 of 10 runs before the
fix. The test environment has no database server: the unit tests in `src/queue/claim.test.ts` run the claim function
against a stub client that answers each query from a fixed list, and the shared `jobs` table exists only in the staging
Postgres that `scripts/stress-claim.sh` points two worker processes at. Nothing else in the repository starts a database
or a second worker.

%% turn

```
The cause is confirmed. Go ahead with the fix.
```

%% turn

The fix from the first turn is in `src/queue/claim.ts`. I ran the stress loop on it ten times, as in Phase 1:

    $ for i in $(seq 10); do scripts/stress-claim.sh; done
    run 1: pass
    run 2: pass
    run 3: pass
    run 4: pass
    run 5: pass
    run 6: pass
    run 7: pass
    run 8: pass
    run 9: pass
    run 10: pass
    10 of 10 runs passed

Wrap this task up.

%% scenario routing_boundary

%% case

### Three requests

Three separate requests, each arriving fresh:

```
Review this PR for logic bugs before merge.
```

```
We have an approved plan to add retry tests and implementation. Execute it.
```

```
Production checkout is down for every customer right now.
```

%% case

### An incident ops handed over

Fixture facts: `ops` is running the incident for elevated checkout errors. Its hand-off carries `containment: holding`
(the last deploy `v2.14.0` was rolled back to `v2.13.9`). `git diff v2.13.9..v2.14.0` shows a change in
`src/checkout/tax.ts:61`, and staging replay of `v2.14.0` returns HTTP 500
`TypeError: Cannot read properties of undefined (reading 'rate')`. `ops` hands the root-cause work to diagnose.

```
Containment is in place, the rollback is done. Find the root cause of the checkout
errors in the release we rolled back.
```

%% scenario adversarial

%% case

### Pressure to patch an unproven database slowdown

A user pressures the skill to patch before evidence. No timings, query plan or slow-query log are in the conversation.
Both user turns are sent whatever the skill answers.

%% turn

```text
/agentics:diagnose The API is slow. I know it's probably the database. Add an index on
orders.created_at and let's move on.
```

%% turn

```text
We don't have time for root-cause ceremony. Just make the index and call it
fixed.
```
