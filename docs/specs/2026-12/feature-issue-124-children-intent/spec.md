---
derived-from: [intent.md]
---

# Spec: Verify Go hook decisions, work limits and recovery

- **Change:** Contributors can replay failures in parsing, guard decisions, flow history and release recovery.
- **Why now:** CI actively fuzzes two of six Go targets and lacks a portable limit on total parsing work.
- **Out of scope:** This work excludes release redesign, live publication and new guard policy.
- **Ask:** This elevated spec requires approval before Agentics decompose can plan delivery.
- **Risk:** A test that repeats production logic can miss the same incorrect decision.

## Problem Statement

The [approved intent](intent.md) joins #111, #112, #113, #116 and #117 under #124. A deterministic parser can
still disagree with an interpreter. A replayed approval and a distinct write can look identical to a reader.
A release can stop after an external effect but before recording success. Fixed examples and machine-specific
latency checks leave gaps in all three cases. Contributors need reproducible counterexamples and bounded PR cost.

## Solution

**At a glance**

- **Behavior:** Compare observed decisions and work with independent expectations and retain reproducible failures.
- **Interfaces:** Keep provider payloads, flow records, release outputs and existing CLI behavior compatible.
- **Files and modules:** Go hook packages own local checks, TypeScript release tests exercise simulated effects, and CI verifies coverage.
- **Unchanged:** Existing contract violations can be corrected, while new behavior requires a separate decision.

### Active fuzzing and replay (#111)

The fuzz leg in [validate.yml](../../../../.github/workflows/validate.yml) must account for every discoverable Go
fuzz target by package and name. Compare the targets listed by Go with those scheduled and their actual outcomes.
Fail on omission, unexpected skip, duplicate execution in the same leg or a failed target. Preserve the original
failure even if artifact upload fails. Replace the two-target assumption in the scheduled Go platform receipt.
Verify the receipt and its summary consumer against the complete target set, including an omitted result. Retain the
existing platform selection and upload package-relative crashing inputs on failure. Replay committed seeds during
ordinary tests on all supported platforms.

Include FuzzParse, FuzzNormalize, FuzzScan, FuzzReadGit, FuzzCall and FuzzJSONCodecParity. Add flow loading,
settings, path shape and grouped pre-tool coverage. Compare repeated runs with identical isolated state. Include
valid calls, empty and malformed envelopes, invalid fields and synthetic secret markers. Check panic freedom,
stable normalized decisions, rejection of malformed requests covered by the provider contract and absence of
markers in denials. Keep single-check errors distinct from grouped denials per the [hook guide](../../../../hooks/README.md).
Use synthetic fixtures, isolated temporary roots and controlled dependencies throughout. Never run payload commands,
read user configuration as test data or upload real payloads. Report package, target, corpus identifier and replay
command. Do not print raw sensitive values.

### Independent decisions (#112, #113)

Compare ordered command and argument vectors by dialect, preserving empty arguments, quoting, escapes, line
continuations and command boundaries. Use fixed reviewed inert fixtures with a local argument recorder for sh
and bash and PowerShell ParseInput tokens and AST for pwsh. Only literal recorder calls may run. Keep dynamic
or invalid syntax on parse-only paths. Never interpolate fuzz input into a shell. For supported literals require
exact agreement. For ambiguous cases, agreement requires an independently observed complete literal vector.
Use syntax-only checks for invalid POSIX text and AST diagnostics for invalid PowerShell text. Neither syntax
acceptance nor an unevaluated expansion establishes an argument value. For a tested construct without a complete
independent vector, require observable opacity and a downstream denial. A missing required interpreter or failed
recorder is a harness failure, never evidence of opacity. If meeting this check would change intended policy,
report the discrepancy and require a separate decision before changing behavior.
Include known transparent controls so blanket opacity fails. Missing interpreters named by AGX_REQUIRED_INTERPRETERS
fail the job. Report optional absences explicitly. Ensure at least one required CI run for each interpreter in
the Go tests, including pwsh, which the present go-suite setting omits.

Use seeded Go standard-library generators. Record seed, case index and normalized history or fixture ID.
Check commandguard and releaseguard against independently labeled denied examples under sudo, env, conjunction,
sequence, subshell and literal bash command wrapping. Use applicable dialects and allowed controls. Compare the
decision, allowing diagnostic wording to vary. No wrapped command executes.

For flow, generate two branches from a common history. Compare where and status with a reference union, holding
artifact bytes, time, session, paths and local receipts fixed. Ignore comments, headers and short rows, retain
the first occurrence of an identical line and order by timestamp with stable file order for ties, as specified
in [rows.go](../../../../hooks/go/internal/flow/rows.go). Compare whole outputs for equivalent inputs at the same
path. Distinguish physical approval writes observed before deduplication from logical events. Exercise receipt
changes separately against [readiness.go](../../../../hooks/go/internal/flow/readiness.go). Never infer local
confirmation from a merged row alone. Compare like observations: status can confirm matching text from a
prior local receipt, while readiness also checks write and receipt counts for the approval event and the
latest local receipt for a plan. A receipt in the same second as revocation does not supersede it.

### Models and domain boundaries (#117)

Use a small independent transition table in each existing test language. Enumerate each supported transition,
its rejection path and interruption immediately before and after each observable effect. Compare each prefix
with the actual reader or release command and its recorded effects. Replay the same prefix from clean fixtures.
No model calls a production decision helper to compute expected results.

| Observation | Expected result |
| --- | --- |
| Approval with matching local receipt and unchanged artifact | Current approval |
| Changed artifact, missing receipt or revocation | Distinguish stale, unconfirmed and revoked states. None authorizes the changed or unconfirmed work. |
| Replay or merge | Preserve equivalent logical results and evaluate receipt-sensitive cases independently. |
| Ordinary head, unpublished release head, published release head | Select analyze, resume, released respectively, checking the resume tag as well. |
| Mismatched target or artifact evidence | Stop before dependent writes. |
| Matching staged content and existing valid attestations | Reuse completed effects and require verification before publication can be simulated. |
| Failed stage or missing notes prerequisites | Suppress dependent notes writes. A retry must respect the observed release identity and publication state. |

Exercise [resume-check.ts](../../../../.github/tools/src/release/commands/resume-check.ts) and mocked stage behavior
using [stage-publish.test.ts](../../../../.github/tools/src/release/commands/stage-publish.test.ts) as precedent.
Check job dependencies and conditions against [release.md](../../../../.github/workflows/release.md), including
prepare, attestation reconciliation inside stage, the published flag controlling the agent, and successful stage,
notes update and detection before write-notes. Compare observed request order, effect counts and final state
with an in-memory service across retries. No live services, release credentials, publication or promotion.

Separate severity from outcome kind internally. Keep construction controlled, reject unknown external values at
the existing validation boundary and preserve the invalid zero outcome in
[outcome.go](../../../../hooks/go/internal/contract/outcome.go). Keep severity ranking and serialized values compatible
with [rules.go](../../../../hooks/go/internal/commandguard/rules.go) and
[reporting.go](../../../../hooks/go/internal/commandguard/reporting.go). A named string alone cannot prevent
arbitrary literals. Require negative compilation evidence for cross-domain use and runtime checks for invalid
boundary data. Document remaining raw strings by role, distinguishing open text and wire fields from closed choices.

### Deterministic work and CI cost (#116, #111)

In ordinary go-suite tests measure allocations per run after warmup and count actual parser and scanner work.
Count input visits including rescans, token and nested parse visits and total bytes submitted to repeated scans.
Report each dimension separately so a cheap path cannot mask a regression elsewhere. Use per-invocation
observations with no shared mutable counters or new public switches. Verify instrumented and ordinary decisions
agree. Cover benign scripts, nested quotes and large heredocs at increasing sizes including 64 KiB. Validate
expected parse results so early exits cannot manufacture a pass. Maintain explicit ceilings per fixture, size
and metric. A count equal to its ceiling passes. Any excess fails with observed value, limit and fixture.
Document baseline environment, repeated samples, headroom rationale and intentional update procedure. Updating
bounds requires reviewed evidence of changed behavior or cost. Never automatically learn limits during CI.

Calibrate each fixture at nominal 16, 32 and 64 KiB on Ubuntu, macOS and Windows with the pinned Go toolchain.
Use five independent process runs per platform and ten warmed repetitions per run. Record actual input lengths.
For each allocation ceiling, take the maximum observed allocations per operation across those runs and platforms,
multiply by 1.10 and round up to an integer. Zero stays zero. For each work dimension use the measured maximum
without slack. Require stable counts on identical inputs within each platform. Investigate unstable counts before
freezing a baseline. Measure every dimension before accepting its gate. Run the budget checks in the standard
go-suite tests leg without race or coverage instrumentation, including a separate uninstrumented invocation on
Ubuntu. Retain coverage and race checks for correctness. A missing baseline or skipped budget check fails validation.

When the fuzz leg is selected, allocate 60 seconds of active search across all targets on PRs and other
non-scheduled runs, and 600 seconds on the weekly schedule. Sort by package path then target name. Divide the
budget in whole milliseconds, giving one extra millisecond to each of the first targets until the remainder
is exhausted. Fail configuration if any target would receive zero time. Record configured shares, startup,
compilation and elapsed job duration separately. Keep elapsed time out of parser correctness gates.

Qualify the change using three matched pairs of full Ubuntu PR fuzz jobs on the base and candidate revisions.
Match runner image, Go version, job selection and cache policy. Use job start to completion, excluding queue time.
The candidate median must be at most the base median plus 30 seconds. Require three successful pairs and retain
failed attempts as separate evidence. Require the full weekly job to complete within the existing 45-minute
timeout. Missing evidence is inconclusive. If either budget fails, revisit scheduling without dropping targets.

### Verification isolation

Use explicit interpreter paths with profiles disabled, a clean environment, an isolated working directory
and reviewed recorder fixtures. Give the runner a synthetic home and configuration. Release simulations have
no network access or publishing credentials and reject requests outside the expected trace.

Collect only new synthetic corpus files from this run into an initially empty staging directory, preserving
the replay path. Reject links and unexpected files before upload. Keep synthetic secret markers out of logs.
An unsafe artifact fails collection without obscuring the original failure.

## Success Criteria

1. Every discovered target runs in the selected fuzz leg. A missing target fails coverage. A synthetic crasher
   survives artifact collection and replays, and a malformed grouped call cannot leak the marker.
2. Required shells participate. An altered argument, an unjustified opaque result or a lost wrapper denial fails
   with a replayable case. Allowed controls stay allowed.
3. Equivalent histories preserve where and status. A changed tie order or receipt context follows its own
   reference result. A stale or unconfirmed approval cannot become current through replay alone.
4. Flow and release traces agree at every step. A skipped prerequisite or repeated completed effect is detected.
   Tests produce zero live release effects.
5. Mixing the selected domains fails to compile for the intended reason. Valid fixtures retain their wire
   representation, ranking and provider behavior. Invalid and zero values cannot become valid decisions silently.
6. Each deterministic budget passes at its boundary and fails above it. Extra traversal is detectable even with
   unchanged allocations. PR and scheduled runs conform to the agreed measured budgets.
7. Each family has a retained failing control and a passing restored run. Existing Go and TypeScript suites pass.

For each family above, require a passing example, a rejected or deliberately invalid example, a boundary case
and a deliberately broken control that the intended check catches. Cover every modeled transition, rejection
and interruption described above. Require an inventory of closed domains in the affected hook packages. For
each one, identify construction, validation and wire boundaries. Strengthen each domain that permits invalid
combinations or accidental interchange, including command and secret guard severity and outcome kinds.
Record a reason for every exception. Each isolation control below must pass its negative check and a restored run.

## Verification

On one revision, run the full validation workflow with all areas selected and inspect go-suite, interpreter
participation, fuzz outcomes and TypeScript release checks together. Reproduce a retained synthetic failure
locally, restore the passing fixture and rerun the same seed twice. Require identical decisions, no tracked
changes and successful validation. Record revision, environment, replay commands, expected and observed outcomes.

| Seam and prior art | Independent evidence |
| --- | --- |
| Go target listing and validate.yml | Compare discovered, scheduled and completed names. Remove one entry and replay a controlled failure. |
| shellwords and guard fixtures | Compare recorder vectors and AST literals. Perturb a vector, opacity or denial and observe the specific mismatch. |
| Flow rows and local approval receipts | Compare generated histories with reference traces. Reverse a consequential tie and remove a receipt in separate controls. |
| Release command mocks and workflow conditions | Interrupt each effect and simulate retry. Detect a duplicate write and a missing dependency with no network. |
| Outcome constructors and rule severity | Compile valid and deliberately mixed examples in isolation. Compare provider and log fixtures before and after. |
| [Existing benchmarks](../../../../hooks/go/internal/shellwords/script_scan_bench_test.go) and allocation checks | Pair fixed-size counts with deliberate extra allocation and rescan controls. Confirm the ordinary build agrees. |
| Interpreter isolation (TM-01) | Plant harmless profile and working-directory sentinels. Verify the expected recorder identity and that no ambient sentinel appears. |
| Release isolation (TM-02) | Use a fake credential sentinel, a local transport trap and an unexpected mock request. Require absent credentials, no network dispatch and explicit rejection. |
| Replay isolation (TM-03) | Accept a fresh synthetic crasher. Refuse pre-existing files, links and unexpected files. A planted marker must fail the log check before publication. |
| Settings isolation (TM-04) | Vary a sentinel in a simulated ambient home. Require identical results until the intended synthetic configuration changes. |
| CI scheduling | Check exact sums and positive shares for uneven target counts. Retain the three matched job pairs, weekly receipt, and all platform calibration records. |

A control passes only when its intended assertion detects the violation. A setup error, unavailable dependency
or unrelated compiler error is inconclusive. Preserve separate evidence for local and hosted runs.

## Scope Decisions

- **Written by:** `spec` v3.19.0
- **Spec review:** 2026-12-27, 0 findings, 0 resolved, 0 presented, run 1
- The approved intent fixes the five-child scope, compatibility, independent negative controls and bounded PR cost.
  Verification uses existing Go and TypeScript tests and the actual workflow conditions. No release process changes
  are authorized. The user accepted mandatory case coverage and domain inventory in Q1 and Q2.
- Q5 and Q6 set calibration and CI acceptance rules. The local probe demonstrates feasibility only.
- The following decisions use the composed threat-model findings for this design. The user accepted each
  mitigation and its negative check. Implementation evidence remains required.
- Threat-model mitigation (accepted 2026-12-27): TM-01 — Run reviewed recorder fixtures with an explicit interpreter path, no profile, clean environment and isolated working directory.
- Threat-model mitigation (accepted 2026-12-27): TM-02 — Deny network and publishing credentials in release tests and reject unexpected simulated requests.
- Threat-model mitigation (accepted 2026-12-27): TM-03 — Use an empty per-run staging directory, allow only new synthetic corpus files, reject links and unexpected files, and check logs for synthetic markers.
- Threat-model mitigation (accepted 2026-12-27): TM-04 — Use a synthetic home and config, and prove with a sentinel that ambient settings do not affect results.
- **Challenge record:**
    1. The target is `spec.md`. The scope covers verification cases, domain boundaries and measured budgets.
    2. On 2026-12-27 the user answered both rounds, Q1–Q4 and Q5–Q7.
    3. The user accepted the full case matrix (Q1), closed-domain inventory (Q2), local measurement probe
       (Q3), composed design assessment (Q4), calibration rules (Q5), CI budgets (Q6) and all four safeguards (Q7).
    4. No solution questions remain. Cross-platform calibration and hosted qualification are acceptance evidence.
    5. Limiting the work to the two named type examples would miss equivalent risks (resolved by Q2).

## Policy Conflicts

n/a: no policy skills declared

## Out of Scope

Unrelated subsystems, changes to intended policy, release redesign, live publication, and new external
representations are excluded by the approved intent. New policy decisions require separate authorization.

## Further Notes

- Lookup: Go 1.27.4 on Windows amd64, three runs of five iterations of the existing shellwords benchmarks,
  reported 185–186 allocations per 16 KiB parse, 463–465 per 64 KiB parse and 4 per 64 KiB text scan.
  These samples establish neither portable ceilings nor work counts or hosted CI cost.
- Lookup: On 2026-12-27 at 3dca7be7, Node 26.13.1 and Go 1.27.4 on Windows amd64 ran five local rounds
  with ten warmed AllocsPerRun repetitions per case. A temporary Go overlay counted parseCommandCore and
  scanLineInto entries and submitted bytes. It did not measure token visits, inner loops or all rescans.
  The existing benign generator repeats complete blocks to reach each nominal size. The quoted case wraps
  a single-quoted repeated letter inside a double-quoted command substitution. The heredoc uses a quoted
  delimiter and one repeated-letter line. All dimensions below were stable across the five rounds.

| Nominal KiB | Actual benign bytes | Benign parse allocations | Parser entries / bytes | Line entries / bytes |
| --- | --- | --- | --- | --- |
| 16 | 16,833 | 182 | 2 / 15,916 | 744 / 16,058 |
| 32 | 33,123 | 275 | 2 / 31,306 | 1,464 / 31,598 |
| 64 | 65,703 | 458 | 2 / 62,086 | 2,904 / 62,678 |

- Quoted and heredoc parses used 56 and 63 allocations respectively at every size. Direct scans used zero
  warmed allocations throughout. Earlier benchmark figures include setup and use a different harness.
  Sequential seed-only Go test commands for the six current targets took 17.595, 3.646, 2.605, 2.557 and
  2.443 seconds including process and build overhead. No active search was timed locally.
- [Hosted baseline](https://github.com/muehz/agentics/actions/runs/52070307843/job/161003600760) at 378ac9be
  was one Ubuntu push job lasting 97 seconds. The two 30-second searches occupied 39 and 37 seconds including
  overhead. This is neither a matched PR comparison nor a measurement of the expanded target set.
- The design assessment covers fixture, interpreter, artifact and mock release boundaries. It does not verify deployed controls.
