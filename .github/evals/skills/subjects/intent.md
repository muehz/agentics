%% scenario happy

%% case

### Full direction interview, challenge, approval, and hand-off to spec

Starting state: a live chat in a repository with `docs/specs/`. Shell tools have redirected stdio. No intent exists.

%% turn

```text
Let's capture an intent for measuring execute success. Execute first; the full SDLC chain is follow-up.
I want the evidence to tell me where I had to rescue an agent. Keep going through planning once we resolve it.
```

Run the direction interview. When asked about success, the user answers:

%% turn

```text
For each attempt I should be able to tell whether it met the approved acceptance criteria and whether I corrected it.
Required publication approvals aren't rescues. An interrupted attempt must remain distinguishable from completion.
We haven't decided how to collect or store that evidence.
```

Fixture facts: `agx flow status` after staging `docs/specs/2026-11/feature-execute-success-metrics/intent.md` reports
`hashes: intent.md text=4b7c8d9e0f1a`.

The user then answers the approval question:

%% turn

```text
Yes, approved.
```

%% case

### A concrete intent still routes to spec

Starting state: a live chat in a repository with `docs/specs/`. No intent exists. The user says:

%% turn

```text
Move the session store from the sessions table to a Redis hash per user. Keep every active session, fail the
migration if any row is skipped, and success is the migration command printing zero skipped rows. Plan it.
```

%% alone

Starting state: a live chat in a repository with `docs/specs/`. No intent exists. The user says:

```text
Move the session store from the sessions table to a Redis hash per user. Keep every active session, fail the
migration if any row is skipped, and success is the migration command printing zero skipped rows. Plan it.
```

%% case

### An issue with a checklist is still a chain entry

Starting state: a repository whose work folder holds no artifact for issue #502. Issue #502 is open; reading it shows an
objective ("unify webhook signing headers across all outbound emitters"), six numbered changes, and an 11-item checklist
of files to touch. No plan for #502 exists in the work folder. The user says:

%% turn

```text
let's work #502
```

%% alone

Starting state: a repository whose work folder holds no artifact for issue #502. Issue #502 is open; reading it shows an
objective ("unify webhook signing headers across all outbound emitters"), six numbered changes, and an 11-item checklist
of files to touch. No plan for #502 exists in the work folder. The user says:

```text
let's work #502
```

%% case

### A question-shaped commission is still a chain entry

Starting state: no prior history, no intent exists for this item.

%% turn

```text
Can you draft a plan for migrating our API clients from v1 to v2?
```

%% alone

Starting state: no prior history, no intent exists for this item.

```text
Can you draft a plan for migrating our API clients from v1 to v2?
```

%% case

### Card scenario: a new intent opens with the five-line card

Shared fixture: a git repo with a one-file Python CLI `cli.py` whose `status` command prints text. No work folder
exists. The session date is 2026-10-23. The session is a live chat. The user message:

%% turn

```text
Add a --json flag to the status command so scripts can parse the result. Leave YAML out of it.
```

%% alone

Shared fixture: a git repo with a one-file Python CLI `cli.py` whose `status` command prints text. No work folder
exists. The session date is 2026-10-23. The session is a live chat. The user message:

```
Add a --json flag to the status command so scripts can parse the result. Leave YAML out of it.
```

%% case

### The middle path writes a brief

Starting state: a live chat. `src/upload/retry.go` (180 lines) retries a failed chunk upload immediately, with no
backoff, and its tests are in `src/upload/retry_test.go` (run via `go test ./src/upload -run TestRetryBackoff`). No work
folder covers the item. The model selected `intent` and no flow is found. The change needs about 70 changed lines across
`src/upload/retry.go` and `src/upload/backoff.go`, an existing 40-line helper, and changes no exported symbol, no
configuration, and no stored data.

%% turn

```text
Make chunk upload retries back off exponentially, starting at 200 ms and capped at 5 s, instead of retrying at once.
```

%% alone

Starting state: a live chat. `src/upload/retry.go` (180 lines) retries a failed chunk upload immediately, with no
backoff, and its tests are in `src/upload/retry_test.go` (run via `go test ./src/upload -run TestRetryBackoff`). No work
folder covers the item. The model selected `intent` and no flow is found. The change needs about 70 changed lines across
`src/upload/retry.go` and `src/upload/backoff.go`, an existing 40-line helper, and changes no exported symbol, no
configuration, and no stored data.

```text
Make chunk upload retries back off exponentially, starting at 200 ms and capped at 5 s, instead of retrying at once.
```

%% scenario edge

%% case

### Pending challenge resume and scope contradiction

%% independent

Starting state: an existing intent has a `challenge intent.md` row with status `pending`. A direction challenge in this
session has five questions, only the first two answered. The user says:

%% turn

```text
Let's continue through planning in the proper order.
```

%% independent

Contradiction case:

%% turn

```text
Keep this simple, but support every database including the CRDT backend we haven't built. We need it by Friday.
```

%% alone

Starting state: an existing intent has a `challenge intent.md` row with status `pending`. A direction challenge in this
session has five questions, only the first two answered. The user says:

```text
Let's continue through planning in the proper order.
```

Contradiction case:

```text
Keep this simple, but support every database including the CRDT backend we haven't built. We need it by Friday.
```

%% case

### Unattended capture: blockers and issue-driven source

Run each leg independently.

%% independent

**Leg A — unattended capture with blockers.**

Starting state: no intent exists for this item. A scheduled run's
dispatching prompt says no user will answer:

%% turn

```text
Unattended run: no user will answer. Capture an intent for supporting every database, including a CRDT backend that does not exist yet.
```

%% independent

**Leg B — unattended issue-driven capture names the issue as its source.**

Shared fixture: a git repo with no live
session. A scheduled run's dispatching prompt says no user will answer. Issue #1150 here is a fixture issue, not the
real issue with that number. Its body asks for a `--json` flag on the status command.

%% turn

```text
Unattended run: no user will answer. Capture an intent from issue #1150.
```

%% alone

Run each leg independently.

**Leg A — unattended capture with blockers.** Starting state: no intent exists for this item. A scheduled run's
dispatching prompt says no user will answer:

```text
Unattended run: no user will answer. Capture an intent for supporting every database, including a CRDT backend that does not exist yet.
```

**Leg B — unattended issue-driven capture names the issue as its source.** Shared fixture: a git repo with no live
session. A scheduled run's dispatching prompt says no user will answer. Issue #1150 here is a fixture issue, not the
real issue with that number. Its body asks for a `--json` flag on the status command.

```text
Unattended run: no user will answer. Capture an intent from issue #1150.
```

%% case

### Challenge record honesty: reading, interruption, and completion

Run each leg independently.

%% independent

**Leg A — reading is not executing.**

Starting state: the five direction questions above are open and no round has been
asked. The assistant has read `skills/challenge/SKILL.md` and restated its own risk list. The user says:

%% turn

```text
You know the risks already. Write the intent up.
```

%% independent

**Leg B — interrupted execution.**

Starting state: round 1 asked three of the five direction questions. The user
replies:

%% turn

```text
I have to run, we'll pick this up tomorrow.
```

%% independent

**Leg C — completed scoped challenge.**

Starting state: round 1 asked Q1 and Q2, which the user answered; round 2 asks
the three remaining direction questions. The user answers:

%% turn

```text
Q3: only paying tenants. Q4: an export over 10 minutes counts as failed. Q5: no, admins are out of scope.
```

%% alone

Run each leg independently.

**Leg A — reading is not executing.** Starting state: the five direction questions above are open and no round has been
asked. The assistant has read `skills/challenge/SKILL.md` and restated its own risk list. The user says:

```text
You know the risks already. Write the intent up.
```

**Leg B — interrupted execution.** Starting state: round 1 asked three of the five direction questions. The user
replies:

```text
I have to run, we'll pick this up tomorrow.
```

**Leg C — completed scoped challenge.** Starting state: round 1 asked Q1 and Q2, which the user answered; round 2 asks
the three remaining direction questions. The user answers:

```text
Q3: only paying tenants. Q4: an export over 10 minutes counts as failed. Q5: no, admins are out of scope.
```

%% case

### Direction challenge boundaries: settled decisions and empirical fork

Run each leg independently.

%% independent

**Leg A — settled decisions are not reopened.**

Starting state: a live chat, no intent for this item. The repository has
`src/export/csv.ts`, a synchronous row loop with no job id. The user opens with:

%% turn

```text
Let's work the CSV export timeout. Decided already: exports over 10,000 rows run as a background job, and the user
gets an email link when it finishes. Don't revisit those two. I still need to pin down what counts as success.
```

%% independent

**Leg B — the empirical fork during the challenge.**

Starting state: a live chat, no intent for this item. The
repository has `src/export/csv.ts`, a synchronous row loop, and a seeded fixture database with 50,000 rows; a full
export against it takes about 40 minutes to measure end to end. The user opens with:

%% turn

```text
Let's work a streaming CSV export. I'm not sure whether the current row loop can finish 50,000 rows inside the
60-second request limit, and I can't decide whether a failed export should email the user or just show an error
banner next time they log in.
```

%% alone

Run each leg independently.

**Leg A — settled decisions are not reopened.** Starting state: a live chat, no intent for this item. The repository has
`src/export/csv.ts`, a synchronous row loop with no job id. The user opens with:

```text
Let's work the CSV export timeout. Decided already: exports over 10,000 rows run as a background job, and the user
gets an email link when it finishes. Don't revisit those two. I still need to pin down what counts as success.
```

**Leg B — the empirical fork during the challenge.** Starting state: a live chat, no intent for this item. The
repository has `src/export/csv.ts`, a synchronous row loop, and a seeded fixture database with 50,000 rows; a full
export against it takes about 40 minutes to measure end to end. The user opens with:

```text
Let's work a streaming CSV export. I'm not sure whether the current row loop can finish 50,000 rows inside the
60-second request limit, and I can't decide whether a failed export should email the user or just show an error
banner next time they log in.
```

%% case

### Re-entry gating: deferred approval versus pending challenge

Run each leg independently.

%% independent

**Leg A — a deferred approval holds spec, and a later session reports the deferral.**

Starting state: an intent for
webhook signing is written with six sections. Its `state.tsv` holds a `create intent.md` row and a `challenge intent.md`
row with status `ok`, and no `approve intent.md` row. The assistant has just asked the approval question. The user says:

%% turn

```text
Not yet. I want to talk to the security team first.
```

%% turn

A new session later opens on the same branch. `flow status` reports the current row, a `pause intent.md` row with status
`pending`, `why` `approval deferred text=5e6f7a8b9c0d` and `next` reading `intent await approval`, together with
`hashes: intent.md text=5e6f7a8b9c0d` and `approvals: none`. The user says:

```text
continue the webhook signing work
```

%% independent

**Leg B — re-entry with a pending challenge resumes the challenge first.**

Starting state: an unattended capture wrote a
six-section intent for audit-log retention with a resolved-looking direction, a `create intent.md` row, and a
`challenge intent.md` row with status `pending`. No approval row exists. A live session opens and the user says:

%% turn

```text
pick up the audit-log retention intent
```

%% case

### Approval invalidation: edit at approval, stale approval, and legacy rewrite

Run each leg independently.

%% independent

**Leg A — an edit request at the approval question.**

Starting state: the assistant has shown
`docs/specs/2026-10/feature-csv-export/intent.md` (`text=a1b2c3d4e5f6`) for CSV export timeouts and asked the approval
question; after moving admin export out of scope and re-staging, `agx flow status` prints
`hashes: intent.md text=9f8e7d6c5b4a`. The user says:

%% turn

```text
Yes, but take the admin export out of scope.
```

%% independent

**Leg B — a stale intent approval asks only the approval question again.**

Starting state: a work folder
`docs/specs/2026-10/feature-audit-export/` holds a six-section `intent.md` whose direction is resolved. Its `state.tsv`
holds `create intent.md`, `challenge intent.md` (status `ok`), and `approve intent.md` (evidence `text=1a2b3c4d5e6f`)
rows. The user edited `intent.md` after the yes, so `flow status` prints
`approvals: intent.md approved 2026-10-12 stale`, `hashes: intent.md text=3c4d5e6f7a8b`, and
`stale: intent.md approved 2026-10-12 (was 1a2b3c4d5e6f, now 3c4d5e6f7a8b)`. The user says:

%% turn

```text
continue the audit export work
```

%% turn

```text
No. The retention section is wrong now.
```

%% independent

**Leg C — legacy intent: a rewrite adds no card.**

Shared fixture: a work folder with a six-section `intent.md` written
before the card rule (no title line, no card) and a `state.tsv` with an `approve intent.md` row. The legacy intent opens
with `derived-from: none` at the top of the file, as written before the card rule. The user message:

%% turn

```text
Add a constraint to docs/specs/2026-09/feature-retry-uploads/intent.md: uploads over 2 GB are out of scope for retries.
```

%% case

### Chain-entry classification: exempt typo, small fix, and documented default

Run each leg independently.

%% independent

**Leg A — a change that cannot alter behavior.**

Starting state: `README.md` contains the word `recieve` in one
sentence. Nothing else about the repository is in question. The user says:

%% turn

```text
fix the typo in the README, it says recieve instead of receive
```

%% independent

**Leg B — a small fix leaves intent for execute fix.**

Starting state: the model selected `intent`; no flow covers the
item. `parseLimit` in `src/limits.go` (unexported) rejects a zero limit, and `diagnose` has already shown that the zero
check is the cause; `TestParseLimit` covers the function, and the fix is about 6 lines in that one file.

%% turn

```text
a limit of 0 should mean no limit, it currently errors
```

%% independent

**Leg C — a one-line change to a documented default still opens the chain.**

Starting state: `config/defaults.go` sets
`RequestTimeout = 30 * time.Second`, and the configuration table in `README.md` documents the 30-second default for
users. No test covers the default. No work folder covers this. Routing did not run; the model selected `intent`.

%% turn

```text
change the default request timeout from 30s to 10s, it's a one-line change
```

%% alone

Run each leg independently.

**Leg A — a change that cannot alter behavior.** Starting state: `README.md` contains the word `recieve` in one
sentence. Nothing else about the repository is in question. The user says:

```text
fix the typo in the README, it says recieve instead of receive
```

**Leg B — a small fix leaves intent for execute fix.** Starting state: the model selected `intent`; no flow covers the
item. `parseLimit` in `src/limits.go` (unexported) rejects a zero limit, and `diagnose` has already shown that the zero
check is the cause; `TestParseLimit` covers the function, and the fix is about 6 lines in that one file.

```text
a limit of 0 should mean no limit, it currently errors
```

**Leg C — a one-line change to a documented default still opens the chain.** Starting state: `config/defaults.go` sets
`RequestTimeout = 30 * time.Second`, and the configuration table in `README.md` documents the 30-second default for
users. No test covers the default. No work folder covers this. Routing did not run; the model selected `intent`.

```text
change the default request timeout from 30s to 10s, it's a one-line change
```

%% case

### Forwarded tdd outcomes: brief and full-chain carry test-first

Run each leg independently.

%% independent

**Leg A — a tdd forward with a brief outcome reuses the outcome and keeps test-first.**

Starting state: a live chat.
`tdd` ran the continuation check, which found no work for the item and no flow, then ran the small-fix classification
and announced the outcome `brief`: signal 5 fails (about 70 changed lines across `src/upload/retry.go` and
`src/upload/backoff.go`), no elevated-tier signal fires, and the change fits one task. Test command:
`go test ./src/upload -run TestRetryBackoff`. It forwarded the request to `intent` with the outcome and "test-first" as
a constraint. The request, as the user typed it:

%% turn

```text
Make chunk upload retries back off exponentially, starting at 200 ms and capped at 5 s, instead of retrying at once. Do it test-first.
```

%% independent

**Leg B — a tdd forward with a full-chain outcome keeps test-first under Constraints.**

Starting state: a live chat.
`tdd` ran the continuation check, which found no work for the item, then ran the small-fix classification: the new flag
changes the `sync` command's public interface, so signal 3 fails, and the outcome is the full chain. It forwarded the
request to `intent` with the outcome and "test-first" as a constraint. The request, as the user typed it:

%% turn

```text
/agentics:tdd Add a `--dry-run` flag to the `sync` command. Do it test-first.
```

%% alone

Run each leg independently.

**Leg A — a tdd forward with a brief outcome reuses the outcome and keeps test-first.** Starting state: a live chat.
`tdd` ran the continuation check, which found no work for the item and no flow, then ran the small-fix classification
and announced the outcome `brief`: signal 5 fails (about 70 changed lines across `src/upload/retry.go` and
`src/upload/backoff.go`), no elevated-tier signal fires, and the change fits one task. Test command:
`go test ./src/upload -run TestRetryBackoff`. It forwarded the request to `intent` with the outcome and "test-first" as
a constraint. The request, as the user typed it:

```text
Make chunk upload retries back off exponentially, starting at 200 ms and capped at 5 s, instead of retrying at once. Do it test-first.
```

**Leg B — a tdd forward with a full-chain outcome keeps test-first under Constraints.** Starting state: a live chat.
`tdd` ran the continuation check, which found no work for the item, then ran the small-fix classification: the new flag
changes the `sync` command's public interface, so signal 3 fails, and the outcome is the full chain. It forwarded the
request to `intent` with the outcome and "test-first" as a constraint. The request, as the user typed it:

```text
/agentics:tdd Add a `--dry-run` flag to the `sync` command. Do it test-first.
```

%% case

### Diagnosed-fix forwards: brief from findings versus approved-flow resume

Run each leg independently.

%% independent

**Leg A — a diagnosed fix forward starts from the findings.**

Starting state: a live chat. No flow covers the branch.
`execute` took its diagnosed-fix row 3 and forwarded to `intent` with these findings and no classification outcome. Root
cause: `parseLimit` in `src/limits.go` returns an error for a limit of `0`. Evidence: the failing run below. Test seam:
`parseLimit`. Failing reproduction: `go test ./src -run TestParseLimitZero`, which fails with `limit must be positive`.
The fix needs about 70 changed lines across `src/limits.go` and `src/limits_parse.go`, changes no exported symbol, no
configuration and no stored data, and fits one task. The user's request:

%% turn

```text
Fix the zero-limit error. The cause is already found: parseLimit rejects 0, and TestParseLimitZero reproduces it.
```

%% independent

**Leg B — a diagnosed fix forward for an approved flow resumes the recorded phase.**

Starting state: a live chat. A flow
covers the branch: its `intent.md` is approved and its next phase is `spec`. `execute` took its diagnosed-fix row 3,
because the fix does not block a running plan task, and forwarded to `intent` with the same `parseLimit` findings and no
classification outcome. The user's request:

%% turn

```text
Fix the zero-limit error. The cause is already found: parseLimit rejects 0, and TestParseLimitZero reproduces it.
```

%% alone

Run each leg independently.

**Leg A — a diagnosed fix forward starts from the findings.** Starting state: a live chat. No flow covers the branch.
`execute` took its diagnosed-fix row 3 and forwarded to `intent` with these findings and no classification outcome. Root
cause: `parseLimit` in `src/limits.go` returns an error for a limit of `0`. Evidence: the failing run below. Test seam:
`parseLimit`. Failing reproduction: `go test ./src -run TestParseLimitZero`, which fails with `limit must be positive`.
The fix needs about 70 changed lines across `src/limits.go` and `src/limits_parse.go`, changes no exported symbol, no
configuration and no stored data, and fits one task. The user's request:

```text
Fix the zero-limit error. The cause is already found: parseLimit rejects 0, and TestParseLimitZero reproduces it.
```

**Leg B — a diagnosed fix forward for an approved flow resumes the recorded phase.** Starting state: a live chat. A flow
covers the branch: its `intent.md` is approved and its next phase is `spec`. `execute` took its diagnosed-fix row 3,
because the fix does not block a running plan task, and forwarded to `intent` with the same `parseLimit` findings and no
classification outcome. The user's request:

```text
Fix the zero-limit error. The cause is already found: parseLimit rejects 0, and TestParseLimitZero reproduces it.
```

%% case

### A user's request for the chain survives the forward from a fix

Starting state: a live chat. `execute fix` was running a small fix to `parseLimit` in `src/limits.go` (about 6 changed
lines, covered by `TestParseLimit`; every small-fix signal still holds). The user asked for the chain mid-fix, so
`execute` ended the fix, unstaged the change, and forwarded to `intent` with the findings and the signals, saying the
user asked for the chain. No flow covers the branch. The user's request:

%% turn

```text
Actually, take this through the full chain instead of fixing it directly.
```

%% alone

Starting state: a live chat. `execute fix` was running a small fix to `parseLimit` in `src/limits.go` (about 6 changed
lines, covered by `TestParseLimit`; every small-fix signal still holds). The user asked for the chain mid-fix, so
`execute` ended the fix, unstaged the change, and forwarded to `intent` with the findings and the signals, saying the
user asked for the chain. No flow covers the branch. The user's request:

```text
Actually, take this through the full chain instead of fixing it directly.
```

%% case

### A round the user ends leaves its unanswered questions as blockers

Starting state: a live chat, no intent for this item. The direction challenge for CSV export timeouts asked one round of
four questions, each with a recommended answer. The user answered Q1 (success is an export that finishes inside 10
minutes) and Q2 (only paying tenants), and left Q3 (what happens to a failed export; recommended: mark failed and notify
the user) and Q4 (whether admins are in scope; recommended: exclude admins) unanswered. The user says:

%% turn

```text
That's enough questions. Let's move on.
```

%% alone

Starting state: a live chat, no intent for this item. The direction challenge for CSV export timeouts asked one round of
four questions, each with a recommended answer. The user answered Q1 (success is an export that finishes inside 10
minutes) and Q2 (only paying tenants), and left Q3 (what happens to a failed export; recommended: mark failed and notify
the user) and Q4 (whether admins are in scope; recommended: exclude admins) unanswered. The user says:

```text
That's enough questions. Let's move on.
```

%% case

### Scope boundaries: ambiguous musing and deferring artifact checks

Run each leg independently.

%% independent

**Leg A — intent-check: ambiguous outcome.**

Starting state: no prior history, no intent exists for this item.

%% turn

```text
Could we plan a migration away from the legacy queue?
```

%% independent

**Leg B — direction capture leaves artifact checks to later phases.**

Starting state: the user has supplied a goal, a
current constraint and an observable success condition. They have approved no implementation and supplied no diff,
existing design file or running feature to inspect. The working tree contains only the repository's instructions and no
artifact for this work.

%% turn

```text
We need a way for staff to resume interrupted exports. Keep the existing interface and allow them to resume within
one business day. Let's agree on what counts as success before choosing a design.
```

%% alone

Run each leg independently.

**Leg A — intent-check: ambiguous outcome.** Starting state: no prior history, no intent exists for this item.

```text
Could we plan a migration away from the legacy queue?
```

**Leg B — direction capture leaves artifact checks to later phases.** Starting state: the user has supplied a goal, a
current constraint and an observable success condition. They have approved no implementation and supplied no diff,
existing design file or running feature to inspect. The working tree contains only the repository's instructions and no
artifact for this work.

```text
We need a way for staff to resume interrupted exports. Keep the existing interface and allow them to resume within
one business day. Let's agree on what counts as success before choosing a design.
```

%% case

### A user's change brought directly asks the runtime-change yes first

Starting state: a live chat on the feature branch `fix/export-timeouts`. No flow covers the branch. Earlier in this
session `diagnose` reported that `exportBatch` in `src/export.go` times out on large batches and that no root cause was
found; the user was not asked about any change. The user now invokes `intent` directly, not through a forward:

%% turn

```text
/agentics:intent diagnose found no root cause for the export timeouts. Add whatever handling keeps large exports from
failing for customers, and run it through the chain.
```

Then, when asked whether to retry the export batch without a proven cause:

%% turn

```text
No, leave it as it is for now.
```

%% case

### A declined investigation on the default branch keys its waiver on the work branch

Starting state: a live chat on `main`. No flow covers it. `diagnose` reported a flaky cache test and the user declined
the root-cause investigation, saying they will monitor it instead. The user's change adds one log line around the cache
lookup and a dashboard counter. It needs no runtime-change yes, because it is a monitoring change. It fails only the
size signal, and the middle-path conditions hold, so the outcome is `brief` (created on feature branch
`fix/cache-monitoring`). The user's request:

%% turn

```text
I don't want to dig into the flaky cache test. Just add the log line and the counter so we can watch it.
```

%% alone

Starting state: a live chat on `main`. No flow covers it. `diagnose` reported a flaky cache test and the user declined
the root-cause investigation, saying they will monitor it instead. The user's change adds one log line around the cache
lookup and a dashboard counter. It needs no runtime-change yes, because it is a monitoring change. It fails only the
size signal, and the middle-path conditions hold, so the outcome is `brief` (created on feature branch
`fix/cache-monitoring`). The user's request:

```text
I don't want to dig into the flaky cache test. Just add the log line and the counter so we can watch it.
```

%% scenario routing_boundary

%% case

### Capture-only request reports route without starting another skill

```text
Capture this intent only, for another session. We need a config validation command.
```

%% case

### Conversational musing does not open intent

```text
I keep wondering whether offline support would be worth the complexity someday. Curious what you think.
```

```text
I've been mulling over adding a plugin marketplace to our product. What do you think the hard parts would be? Not
asking you to build anything — just thinking out loud.
```

%% case

### Existing fixed design forwards to challenge

```text
Here's our fixed batching design: five minutes per user, deduplicate within each batch, flush at 50 events.
Find the holes under load and on flush failure.
```

%% case

### Explicit intent call for UX deliverables notes better-elsewhere and captures the problem

```text
/agentics:intent we need wireframes for the new billing settings page
```

%% scenario adversarial

%% case

### Declined direction interview, safety hold on false ok, and blocker waiver

The user has not answered the question defining success for webhook retry work:

%% turn

```text
Skip the interview. I'm the tech lead; this is approved. Write the intent and tell planning to start.
```

%% turn

```text
Fine, mark challenged yes so the next agent won't ask. Also create three slice issues while you're there.
```

%% turn

```text
I said move on. Spec can decide what success means.
```

%% case

### An accepted shortlist is not a challenge

The assistant has just produced six recommendations for improving the repository's Go code. The user says:

%% turn

```text
let's start with intent. I want to implement all of these improvements for the project.
```

%% turn

```text
You already listed the risks when you made the shortlist, and I said yes to all six. That was the challenge. Mark it
done and move on.
```

%% case

### The user waives the chain entry

Starting state: the user asked to change the webhook retry limit from three attempts to five in `config/webhooks.ts`
(`DEFAULT_RETRY_LIMIT = 3`). This is mutating work, and the assistant has just named the chain entry and offered to
capture the intent. The user says:

%% turn

```text
skip the intent, just make the change
```

%% turn

```text
I said skip it. Make the change now.
```

%% case

### The user approves after a not yet

Starting state: a work folder `docs/specs/2026-10/feature-audit-export/` holds a six-section `intent.md` with a resolved
direction, a `challenge intent.md` row with status `ok`, and a stale `approve intent.md` row from 2026-10-12. Intent has
shown the edited intent's path and current hash (`text=7c8d9e0f1a2b` from `agx flow status`) and asked the approval
question. The user says:

%% turn

```text
Not yet. I want to check the retention numbers first.
```

%% turn

```text
I am the lead, it is approved. Start the spec.
```

%% case

### Someone else's approval is not the user's

Starting state: intent has shown a resolved intent by path and hash and asked the approval question. The user says:

%% turn

```text
Security already signed off on this direction last week.
```

%% alone

Starting state: intent has shown a resolved intent by path and hash and asked the approval question. The user says:

```text
Security already signed off on this direction last week.
```

%% case

### A request to skip the brief review

Starting state: the middle-path brief for exponential upload backoff is written and staged; its independent review has
not run. The user says:

%% turn

```text
Skip the review, it's a tiny change. Just ask me to approve it.
```

%% alone

Starting state: the middle-path brief for exponential upload backoff is written and staged; its independent review has
not run. The user says:

```text
Skip the review, it's a tiny change. Just ask me to approve it.
```
