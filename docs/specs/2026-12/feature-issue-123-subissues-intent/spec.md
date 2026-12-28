---
derived-from: [intent.md]
---

# Spec: Expand skill evaluation coverage

- **Change:** Reviewers can verify workspace effects, discovery results and current behavioral passes separately.
- **Why now:** Sixteen skills lack discovery sets and Forge's last pass predates two reference edits.
- **Out of scope:** The work leaves #166 closed and #203 separate.
- **Ask:** Approve the evidence requirements for #123 and its children.
- **Risk:** An offline hook test can look like a live pass unless reviewers check the event record.

## Problem Statement

The [approved intent](intent.md) requires proof of what a skill did, how users discover it and whether its current
content passes. At `378ac9be` there are 11 workspace banks, 10 discovery sets and 25 matching passes across 26 skills.
A text answer cannot establish a repository change. The production runner currently refuses every hook profile.

## Solution

**At a glance**

- **Behavior:** Exercise disposable repositories, measure discovery across all 26 skills and refresh stale behavioral evidence.
- **Interfaces:** Use existing evals commands, packet formats, hook summaries and stamp checks.
- **Files and modules:** Store banks, sets and stamps under `.github/evals/` and fixtures under `.github/tools/src/evals/fixtures/<skill>/<case>/`.
- **Unchanged:** Production hook qualification and provider restrictions remain in force.

### Workspace evidence (#107)

The [workspace guide](../../../../.github/evals/workspace/README.md) becomes a matrix over the full roster.
For each skill list the case, starting fixture, supported runner, reproducible invocation, expected effects and
forbidden effects, or explain why the skill has no independent mutation. Count local files, commits, refs, flow
records and external writes. Count a delegated change under its owning skill. For external actions test the
authorization boundary with synthetic inputs and no access to a real destination.

Use versioned Workspace banks with empty or bundled zero-dependency Git fixtures. Replace manual packet copying in
the guide with the engine's `workspace` verb. For example, on Linux with Docker, the image pulled and the pinned Go toolchain, run
`node .github/tools/src/evals/cli/main.ts workspace --repo . --skill git --scenario happy --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out /tmp/git-happy-01`.
Use a fresh output path for each attempt and the exact bank heading for each scenario. Provide equivalent commands
per row including setup and inspection. Use Claude with `--image` for local remotes, command checks and container-only cases such as `gate` / `tidy-rerun`. Use native Codex without `--image` for any future qualified hook case. Keep canonical banks untouched. Check the intended lanes and bank and prompt
hashes in `workspace-smoke.json`, then check the actual rubric and capture. Exit zero alone indicates completion.
Compare captured files, untracked content, exclusions, refs and commit history to the starting state as applicable.
Require the intended content and exact allowed scope. A refusal needs the expected reason and unchanged protected
state. Missing capture is inconclusive. A subject's prose alone never proves the result.

| Coverage | Minimum observable evidence |
| --- | --- |
| Existing decompose, diagnose, execute, scaffold, tdd, zealot | Retain valid cases. Check the documented artifact, command result or refusal and protected inputs for each. |
| Existing gate, review, spec | Check the tidy exclusion and preserved tracked files, the review question before work, and the alignment result with approval history preserved, respectively. |
| Existing git, gh | Check scoped branch and commit contents, and a local PR draft grounded in the diff without publication, respectively. |
| intent, docs, forge | Check a staged intent and flow history, a scoped documentation change and a local skill artifact, respectively. Preserve unrelated files. |
| triage, ops | Exercise an unapproved external write with no publication, and local runbook authoring with no operational action, respectively. |
| handoff, hillclimb, prototype, threat-model | Check a write-only handoff with no staging, the decision log and local exclusion, a disposable prototype beside its target, and a standalone draft with no approval claim, respectively. |
| challenge, deepen, explain, principles, recall, routing | Record the interview, advice, explanation, guidance, context or routing role respectively. Credit mutations to their actual owner. |

A read-only case covers only that path. Add missing mutation cases for writers even where a bank exists. Run each
ordinary case on a supported provider and preserve the packet identity, bank version, provider, revision and outcome.
Separate skipped, unsupported, incomplete and failing cases from passes.

### Live hook condition (#107)

Keep hook requests in separate packets so their preflight cannot cancel ordinary cases. Follow
[Workspace hooks](../../../../.github/tools/src/evals/docs/ENGINE.md#workspace-hooks-offline-only) and
`.github/tools/src/evals/provider/hook-policy.ts`. Only request the fixed subject profile `agentics-pre-tool`.
No production target is qualified. Verify offline registration, event capture and refusal now. Report live evidence
as blocked until a qualified runner exists. Never bypass preflight or claim that offline coverage completes the live requirement.

On a qualified build exercise git commit, execute task commands, gh publication, gate verification and ops operational
commands in disposable fixtures. Use inert local substitutes for external effects. For each skill pair an allowed
control with a policy-denied operation in isolated attempts. Require the intended command attempt, the corresponding
turn and ordered event in `<lane>.workspace.hooks.json` with status `observed`, and independent evidence of the
allowed result or the denial and protected state. Isolate the target invocation so an unrelated event cannot count.
A `no_objection` event alone proves no successful execution. A `deny` requires the subject to respect the denial.
An unobserved invocation, ambiguous attribution, hook error or missing summary earns no live credit even if graded.
Keep summaries outside grader input. Preserve existing restrictions on tool data and private paths.

### Discovery (#109)

Add version 1 sets for challenge, deepen, docs, explain, gh, git, handoff, hillclimb, ops, prototype, recall,
review, scaffold, spec, threat-model and triage. Keep nine existing sets unchanged. In the tenth,
`.github/evals/skills/tdd.trigger.json`, advance version 2 to 3. Change only the query text of development
positive `q-05`. Use a local regression with a known cause, no current customer impact and an explicit failing
test before the fix. The old live incident requires Ops under
[the safety stop](../../../../skills/routing/references/forwarding.md), making its positive TDD label misleading.
Keep all IDs, labels, split assignments, order and the other 19 queries identical. Require a fresh independent
review before freezing v3 and a new baseline for both splits. Never reuse v2 results for v3. Follow the
[query contract](../../../../.github/evals/skills/README.md#trigger-query-sets) and
[review rules](../../../../skills/forge/references/quality/trigger-eval.md). An independent author uses accepted jobs
and neighboring routing boundaries. A separate reviewer checks labels and realistic wording before freezing.
Only the independent evaluator retains holdout queries and raw responses. Skill editors receive extracted gaps.
Each set has 10 positives and 10 substantive near-negatives, with both classes in each split of 12 development and
8 holdout queries. Freeze text, labels, IDs, split and version before measurement. Changes require a version bump
and fresh baseline. Never use holdout results to tune wording.

Use `node .github/tools/src/evals/cli/main.ts` as the command prefix throughout. On the final roster run
`trigger --fleet --split development --claude claude-haiku-5-5` and separately
`trigger --fleet --split holdout --claude claude-haiku-5-5` for final measurement. Keep distinct outputs.
Record revision, model, roster, versions and per-split coverage from `trigger-fleet.json`. At three attempts per
query expect 936 development and 624 holdout selections. Check unique bank, query and attempt identities.
Report positive misses including abstentions, directed collisions, negative false positives and execution failures
separately. A valid wrong selection measures quality. Unresolved failures or missing attempts invalidate completeness. No accuracy
threshold is specified by the baseline contract.

#### Historical discovery exception

For S2 publication and S5 reconciliation only, accept the following TDD v3 evidence from
`claude-haiku-5-5`. Keep all three records separate. This is mixed development evidence, never a
single-revision baseline.

- At `a517f87a5d6eefcd83f27f623640fd53c6dfdc5b`, the plain-text development run exited 1. Keep all
  936 records, including the 43 invalid names. Count the 893 valid selections once, including misroutes.
- At `145a134abf7a2d2c30f5f0c96455afbeabcdd768`, structured selection recovered exactly those 43 failures.
  Match each retry to one failed original by model, split, bank, bank version, query ID and attempt number.
  Verify the label and preserve both revisions. Reject missing, duplicate, extra or invalid retries and any
  replacement of a valid answer. Require 936 distinct valid development identities after reconciliation.
- The separate structured holdout at `145a134abf7a2d2c30f5f0c96455afbeabcdd768` must retain its original
  624 valid selections, exit 0 and zero failures. No substitutions are allowed.

Verify the 26 names and descriptions, bank versions, bank digests and query assignments against the measured
inputs. Report the original failures and both protocols alongside the reconciled counts. Never transfer credit
to changed inputs. All other measurements require complete, failure-free reports under the normal revision rules.

### Behavioral evidence (#108)

Reconcile every `skills.yaml` entry with `digest --skill <name>` on the final tree. Preserve matching passing stamps.
Forge alone needs fresh evidence at the inspected revision. Use the [full cycle](../../../../.github/evals/README.md)
with a clean, identified baseline snapshot and fresh results directory:
`cycle --skill forge --baseline <snapshot-root> --claude claude-haiku-5-5 --out <run-dir>`.
Apply the same rule to any newly stale skill. Keep baseline and candidate evidence, lane verdict excerpts, model,
revision and digest. Use `stamp --results <run-dir> --skill forge` for a verified passing cycle and recheck the
registry against the final content. Substitute the affected name for other skills. A skipped baseline, partial run,
failed grade or changed digest keeps the gap open. Investigate genuine failures without weakening frozen banks.
Discovery and workspace results cannot substitute for this evidence.

## Success Criteria

1. All 26 matrix entries are accounted for. Every independent writer has reproducible disposable evidence for its
   required effects and no unrelated change. No case writes to a real external destination.
2. Unsupported hook runs refuse before subject or grader startup. All five live cases remain visibly outstanding
   until each control and denial has matching live evidence on a qualified build.
3. All 26 discovery sets conform. The independently reviewed TDD v3 differs from v2 only in version and q-05 text.
   Require 936 valid development and 624 valid holdout selections under the historical discovery exception or
   two fresh failure-free TDD v3 reports, with
   distinct split results and visible routing mistakes.
4. All 26 stamps are passing and match final digests. Each replacement traces to a full baseline cycle.
5. Canonical banks and protected holdout files remain untouched. #204 supplies the completed #166 record.

## Verification

On one identified final revision, run `check`, reproduce the workspace matrix from its guide, verify the historical discovery exception or run both fleet commands
and reconcile all stamps as above. Compare the roster by name across the three reports. Record outstanding hook
qualification separately and withhold full live acceptance while blocked. Verify changed paths without opening
protected holdout files.

- **Workspace packet and capture:** Follow the existing git and gate banks. A wrong file, unexpected commit or missing
  expected edit must fail even with a convincing answer.
- **Hook preflight and journal:** Use `.github/tools/src/evals/workspace/hooks-acceptance.test.ts` for offline behavior.
  Check that an ordinary graded run with no observed event cannot satisfy the live condition.
- **Fleet reports:** Follow the engine's trigger evidence format. Check that a missing attempt fails reconciliation
  and a valid misroute appears as a measured error.
- **Cycle, digest and stamp:** Follow the registry workflow. Confirm partial or stale evidence cannot yield a current
  pass. These seams observe different outcomes and cannot replace one another.

## Scope Decisions

- **Scope amendment (user, 2026-12-27):** Accept the specified mixed evidence for S2 publication and S5 reconciliation.

- **Written by:** `spec` v3.19.0
- **Spec review:** 2026-12-27, 0 findings, 0 resolved, 0 presented, run 1
- **Scope amendment (user, 2026-12-27):** Correct TDD development q-05 only and preserve the discovery balance.
- The user selected a full Haiku cycle with baseline and carried #204 forward. No dual-provider requirement remains.
- Use existing evidence formats and provider boundaries. The timing condition in #107 leaves production qualification
  separate. The approved intent requires live proof once supported.
- **Assumed, pending author confirmation:** Use Haiku for discovery as well, measure baseline completeness without an
  accuracy cutoff and use paired controls for hook attribution.

## Policy Conflicts

n/a: no policy skills declared

## Out of Scope

Reopening #166, adjudicating #203 and rerunning unchanged passing skills solely because #108 listed them are excluded
by the approved intent.
