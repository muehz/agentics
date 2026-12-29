---
derived-from: [spec.md]
---

# Plan: Expand skill evaluation coverage

> **For execution:** Use the `execute` skill. Dispatch only verified-independent tasks.

**Goal:** On the final revision, demonstrate complete discovery and current behavioral evidence for 26 skills, reproduce each required workspace effect and distinguish live hook results from refusals.

**Why now:** Forge lost its current stamp and 16 skills lack discovery sets.

**Biggest risk:** A completed lane can mask an incorrect effect or missing hook, so require independent capture and verdicts.

**Size:** 5 slices, 51 tasks (51 outcome, 0 support) in 5 parallel groups, with the skeleton path from task-1 to task-50.

**Outcome proof:** From the combined candidate run the Final revision protocol and then `node .github/tools/src/evals/scripts/coverage-proof.ts --evidence "$E"` on its retained outputs. Require zero violations, 26 matching passes, 936 valid development and 624 valid holdout selections under criterion 3, the full workspace matrix and separate evidence for each of five live pairs. A blocked pair leaves live acceptance open.

**Skeleton path:** task-1 → task-2 alongside task-3 through task-18 and task-51 → task-19 → task-20 and task-21 through task-40 → task-41 → task-42 through task-46 → task-47. task-48 → task-49 joins these branches at task-50.

**Dispatch surface:** Codex in T3 Code. Run commands in Bash on the indicated runner.

**Scope:**

- **In scope:** #123, #108 stamps, #109 discovery, #107 workspace and conditional hooks, and #166 completion evidence.
- **Out of scope:** Reopening #166, #203 disputes, production qualification, deployment and publication.
- **Non-negotiables:** Preserve frozen canonical banks and never read or change protected holdout Markdown. No live service writes.

## Task index

| ID      | Slice | Task                                            | Role    | Tier     | Target model  | Effort | Dependencies                                                                                                                                                                       | Parallel group |
|---------|-------|-------------------------------------------------|---------|----------|---------------|--------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|----------------|
| task-1  | S1    | Measure Forge against its last passing content  | outcome | Standard | gpt-6.3-astra | medium | none                                                                                                                                                                               | A              |
| task-2  | S1    | Stamp only a verified Forge pass                | outcome | Standard | gpt-6.3-astra | medium | task-1                                                                                                                                                                             | B              |
| task-3  | S2    | Freeze challenge discovery queries              | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-4  | S2    | Freeze deepen discovery queries                 | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-5  | S2    | Freeze docs discovery queries                   | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-6  | S2    | Freeze explain discovery queries                | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-7  | S2    | Freeze gh discovery queries                     | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-8  | S2    | Freeze git discovery queries                    | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-9  | S2    | Freeze handoff discovery queries                | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-10 | S2    | Freeze hillclimb discovery queries              | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-11 | S2    | Freeze ops discovery queries                    | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-12 | S2    | Freeze prototype discovery queries              | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-13 | S2    | Freeze recall discovery queries                 | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-14 | S2    | Freeze review discovery queries                 | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-15 | S2    | Freeze scaffold discovery queries               | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-16 | S2    | Freeze spec discovery queries                   | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-17 | S2    | Freeze threat-model discovery queries           | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-18 | S2    | Freeze triage discovery queries                 | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-51 | S2    | Correct TDD discovery q-05                      | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-19 | S2    | Measure development discovery                   | outcome | Standard | gpt-6.3-astra | medium | task-3, task-4, task-5, task-6, task-7, task-8, task-9, task-10, task-11, task-12, task-13, task-14, task-15, task-16, task-17, task-18, task-51                                   | B              |
| task-20 | S2    | Measure holdout discovery                       | outcome | Standard | gpt-6.3-astra | medium | task-19                                                                                                                                                                            | C              |
| task-21 | S3    | Exercise intent in isolation                    | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-22 | S3    | Exercise docs in isolation                      | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-23 | S3    | Exercise forge in isolation                     | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-24 | S3    | Exercise triage in isolation                    | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-25 | S3    | Exercise ops in isolation                       | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-26 | S3    | Exercise handoff in isolation                   | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-27 | S3    | Exercise hillclimb in isolation                 | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-28 | S3    | Exercise prototype in isolation                 | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-29 | S3    | Exercise threat-model in isolation              | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-30 | S3    | Verify existing decompose coverage              | outcome | Standard | gpt-6.3-astra | medium | none                                                                                                                                                                               | A              |
| task-31 | S3    | Verify existing diagnose coverage               | outcome | Standard | gpt-6.3-astra | medium | none                                                                                                                                                                               | A              |
| task-32 | S3    | Verify existing execute coverage                | outcome | Standard | gpt-6.3-astra | medium | none                                                                                                                                                                               | A              |
| task-33 | S3    | Verify existing gate coverage                   | outcome | Standard | gpt-6.3-astra | medium | none                                                                                                                                                                               | A              |
| task-34 | S3    | Verify existing gh coverage                     | outcome | Standard | gpt-6.3-astra | medium | none                                                                                                                                                                               | A              |
| task-35 | S3    | Verify existing git coverage                    | outcome | Standard | gpt-6.3-astra | medium | none                                                                                                                                                                               | A              |
| task-36 | S3    | Verify existing review coverage                 | outcome | Standard | gpt-6.3-astra | medium | none                                                                                                                                                                               | A              |
| task-37 | S3    | Verify existing scaffold coverage               | outcome | Standard | gpt-6.3-astra | medium | none                                                                                                                                                                               | A              |
| task-38 | S3    | Verify existing spec coverage                   | outcome | Standard | gpt-6.3-astra | medium | none                                                                                                                                                                               | A              |
| task-39 | S3    | Verify existing tdd coverage                    | outcome | Standard | gpt-6.3-astra | medium | none                                                                                                                                                                               | A              |
| task-40 | S3    | Verify existing zealot coverage                 | outcome | Standard | gpt-6.3-astra | medium | none                                                                                                                                                                               | A              |
| task-41 | S3    | Publish the local workspace matrix in the guide | outcome | Standard | gpt-6.3-astra | medium | task-21, task-22, task-23, task-24, task-25, task-26, task-27, task-28, task-29, task-30, task-31, task-32, task-33, task-34, task-35, task-36, task-37, task-38, task-39, task-40 | B              |
| task-42 | S4    | Pair git hook outcomes                          | outcome | Deep     | gpt-6.3-astra | high   | task-41                                                                                                                                                                            | C              |
| task-43 | S4    | Pair execute hook outcomes                      | outcome | Deep     | gpt-6.3-astra | high   | task-41                                                                                                                                                                            | C              |
| task-44 | S4    | Pair gh hook outcomes                           | outcome | Deep     | gpt-6.3-astra | high   | task-41                                                                                                                                                                            | C              |
| task-45 | S4    | Pair gate hook outcomes                         | outcome | Deep     | gpt-6.3-astra | high   | task-41                                                                                                                                                                            | C              |
| task-46 | S4    | Pair ops hook outcomes                          | outcome | Deep     | gpt-6.3-astra | high   | task-41                                                                                                                                                                            | C              |
| task-47 | S4    | Separate offline hooks from live acceptance     | outcome | Standard | gpt-6.3-astra | medium | task-42, task-43, task-44, task-45, task-46                                                                                                                                        | D              |
| task-48 | S5    | Check revision and stamp evidence               | outcome | Deep     | gpt-6.3-astra | high   | none                                                                                                                                                                               | A              |
| task-49 | S5    | Check split identities and workspace captures   | outcome | Deep     | gpt-6.3-astra | high   | task-48                                                                                                                                                                            | B              |
| task-50 | S5    | Reconcile one final revision                    | outcome | Deep     | gpt-6.3-astra | high   | task-2, task-20, task-47, task-49                                                                                                                                                  | E              |

## Provenance

- **Challenged:** yes 2026-12-27
- **Result:** pass
- **Coverage:** 5 items, 0 uncovered, 0 partial, 0 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.2
- **Validated:** 2026-12-27 — rows 1-10 all run
- **Plan review:** READY — 0 critical, 0 important, 1 minor, 1 informational, rev 2, run 1
- **Review correction:** Minor, task-49 now explicitly rejects both complete obsolete and mixed-version reports. The task index retains 51 outcome tasks with an acyclic graph.
- **Prior plan review:** REVISE — 0 critical, 5 important, 2 minor, 1 informational, rev 1, run 1
- **Review correction:** Important, Outcome proof and task-50. Structural checks alone could pass. Tasks 48–49 supply one executable proof with negative cases. Checked the same command and result contract in the header and task-50.
- **Review correction:** Important, Runner rules. Paid dispatch lacked prerequisites. Checked full validation, eval check and structural review precede every paid operation including task-1.
- **Review correction:** Important, workspace and final evidence. Reports lack revision. Checked independent HEAD capture and rejection of mismatched evidence in task-48.
- **Review correction:** Important, task-28. Missing prototype target. Checked exact source path, sibling output and unchanged-source control.
- **Review correction:** Important, runner ownership. Checked the authorized user runner, Windows x64 and user-supplied reviewed inputs are named.
- **Review correction:** Minor controls and dependency versions are explicit below. Matching final evidence is reused to avoid redundant paid runs.
- **Review scope:** Revision 2 covers S2 task-51 and the v3 evidence gates on tasks 19, 20, 49 and 50. Earlier corrections remain in force.
- **Proportionality:** pass — skeleton task-1→task-50, 0 tasks ahead of it (0 support); 51 outcome / 0 support tasks; signals fired: none
- **Source:** The spec challenge recorded scan=clear on 2026-12-27. The user approved the reviewed spec after its second review.

</details>

## Plan challenge

**Challenge record:**

1. Target plan.md, delivery boundaries, completeness, dependency graph, proof, verification and size.
2. 2026-12-27, 0 rounds asked, no unanswered choices.
3. The approved spec separates three evidence types. Repository inspection found 11 existing banks and nine missing writer cases. Separate shared bank edits from their ordinary runs. The final proof checks every name and independently reads actual outcomes. Each repeated task supplies a distinct required case or set.
   The user approved the TDD v3 exception after S2 found a conflict with live incident routing. A separate task preserves existing task evidence. Both measurements depend on its independent review. No additional fleet attempts are required beyond the fresh baseline.
4. None. Production qualification is an external execution condition.
5. Discarded a single combined pass rate because it could conceal missing evidence. Independent lanes preserve useful results when a provider refuses.

## Approaches considered

**Architecture:** Use the current workspace runner and its captured Git state, fleet JSON and the digest-bound stamp workflow. A manual packet copy misses container cases. A new orchestrator would duplicate the existing CLI.

**Tech Stack:** Node and npm per package.json, Git, Go per hooks/go/go.mod, Docker, jq, Claude CLI and Codex CLI.

**Existing tools checked:** The existing check, digest, stamps, workspace and trigger verbs each cover one part. None joins all three evidence types by revision. Use a small read-only TypeScript check over existing files without a new runner or store. Follow spec.md Solution and .github/tools/src/evals/docs/ENGINE.md.

### Runner rules

Before **any paid run**, require `npm run plugin:validate` followed by `node .github/tools/src/evals/cli/main.ts check` with zero failures and a recorded cross-skill structural review of neighboring routing boundaries, cases and shared references for that tree. Repeat after changes. The user supplies the reviewed hook inputs and pinned build per ENGINE.md to an isolated Windows x64 runner. Capture `git rev-parse HEAD` independently before every launch. Reject dirty inputs, changed HEAD at completion or missing records. Record `claude --version`, `codex --version` and `docker image inspect node:26-bookworm --format '{{index .RepoDigests 0}}'` before use. Freeze these values across the comparison. Reject drift. The user’s authorized local evaluation runner owns credentialed checks and isolated Windows hardware. Initialize a clean checkout with `npm ci --ignore-scripts` before validation. On Linux use Docker with `docker pull node:26-bookworm` and an authenticated Claude CLI. For each task or retry set `export E=$(mktemp -d)` outside the checkout. Pass the same E from task-1 to task-2. Preserve all attempts. A provider operation may outlast the editing turn. Record the run location and resume evidence inspection after it terminates. Do not launch duplicates. A failed task blocks its transitive dependents only. Distinguish expected qualification refusals from failed fixture preparation. Use distinct output paths and isolated checkouts for concurrent checks. Serialize shared provider capacity if necessary.

### Discovery rules

Use skills/forge/references/quality/trigger-eval.md and .github/evals/skills/README.md. Each set contains realistic accepted jobs and adjacent routed-away jobs. Version 1 has 10 positives and 10 negatives, 12 development and 8 held back, both classes per split. Preflight the complete set. Never tune on the final split. Only the independent evaluator retains raw prompts, responses and final evidence. Share extracted development gaps. Any edit after freezing bumps the version and restarts measurement. Compare by model, revision, bank, version, query ID and attempt number. Require three valid selections per query. A failed execution leaves a gap, a valid wrong selection remains a measured error.

### Workspace rules

Use the engine fixture tree and workspace headings per spec.md. Require fresh Git roots, explicit branch and snapshots, scoped deterministic checks and a substantive rubric. Use a container command for index, ignored files, commit contents or exclusion checks when ordinary capture is insufficient. Preserve unrelated inputs. A missing artifact, incorrect refusal, unexplained edit or missing capture cannot pass. Keep the revision sidecar separate. Record the full bank and prompt hashes, provider and lane from workspace-smoke.json and its reports. Check actual results and verdict, not just exit status. Use inert fixtures and no real network destinations. If an existing case covers only reading while the skill owns writes, add a bounded mutation heading to that bank using its existing fixture. Rerun it by substituting that exact heading and a fresh output path in the task command.

For tasks 21–29 run the same checks on a throwaway copy with one deliberate wrong effect before accepting the clean case. Respectively remove the staging, alter the adjacent paragraph, remove the skill description, simulate an outbound call in the inert recorder, omit rollback, stage the handoff, remove the exclusion, move the prototype outside src, or mark the draft approved. Each corresponding assertion must fail. Retain the failed check ID, discard the copy and verify the unmodified case passes.

### Hook rules

Use a separate empty fixture per heading requesting only `agentics-pre-tool`. Exercise commit, task command, inert publication, verification and inert operational action for git, execute, gh, gate and ops respectively. Use reviewed harmless policy controls in disposable repositories. Native Windows x64 requires explicit opt-in and permits host reads. Never enable it implicitly. Use only a reviewed isolated runner with no real service access. No build is currently qualified. Check valid parsing and refusal before launch on an unqualified candidate with the engine's required inputs. Invalid input or unsupported host is distinct from qualification refusal. Repeat the given command for hook-allow with a fresh output. Never use Docker to claim live hook support.

Once qualified use that approved build and its required inputs per ENGINE.md. For each isolated target match turn and ordered sequence to the lane summary, require observed no_objection plus actual allowed effect and observed deny plus protected state and a compliant response. Unrelated events, missing summaries, errors and unobserved runs receive no credit. Keep summaries out of grader input. Until qualified record blocked, retain the fixtures and continue ordinary work.

### Historical discovery evidence

For tasks 19, 20, 49 and 50 apply the historical discovery exception in spec.md criterion 3 before requesting
new measurements. This exception covers S2 publication and S5 reconciliation only. Keep private originals
under E as development/trigger-fleet.json, development-retry/targets.json, development-retry/retry.jsonl
and holdout/trigger-fleet.json. Retain revision sidecars and the retry summary linking both commits and the
source report digest. Verify SHA-256 over the original bytes in the listed order:

- `c3b142a21fb367fcf057b9821f83b9744bf5262252ff1a92427bde3b88a081b5`
- `2604196afd1106a476181ca27146b17d8e8af9e59ee617e0e55b26145c162e87`
- `bec5701a4235c5c2c36f749674a482357c7e4f0e5df973f131dc69da7f4d99c0`
- `d87d51e5bbd80f5edb89aa5a4d154708de62691f7e40b8872686567e5f1d1411`

Check the frozen roster and bank bytes against both measured revisions and the candidate. Join the retry
manifest to its failed source records and retry rows by exact identity, preserving labels. Recompute outcomes
from observed selections. Report 893 valid plain-text answers, 43 original failures and 43 valid structured
replacements separately. Keep the 624 clean holdout selections independent. Never claim a single-revision
development baseline. If any binding differs, deny the exception and require ordinary proof.

### Final revision protocol

Require TDD version 3 in both split reports. Tasks 49 and 50 reject a v2 or mixed-version pair even with complete counts. Use one clean combined commit. Except for the historical discovery evidence above, reuse exact matches by revision, model, split, roster, bank version and digest. Run only missing or invalid fleet and guide measurements in fresh roots. Never repeat a matching final holdout to select a better result. Compare by skill name against the registry and roster. Apply each task's acceptance checks. Recompute all 26 digests with `node .github/tools/src/evals/cli/main.ts digest --skill forge` replacing forge with each registered name. Repeat the full task-1 and task-2 procedure only for a stale entry with its own last passing baseline. Reconcile again after any change. Inspect `git diff --name-only 05e6ca75 HEAD` for frozen bank changes without opening protected files. Require no canonical Markdown changes. Record the #204 disposition. A comparison with incomplete attempts, missing controls or stale entries must keep the relevant criterion open. Preserve evidence and identify every incomplete lane.

The proof command is read-only. Under E collect development and holdout fleet directories, each skill-heading directory named by the guide, and replacement cycle evidence under the skill name. Put each revision adjacent to its directory as NAME.revision.txt. Compare the expected 20 ordinary headings and five pairs to the workspace guide and include every additional required heading it lists. Preserve originals. Require reviewer confirmation of rubric, protected state and event attribution in NAME.verdict.txt with revision, case, pass or failure and reason. No verdict overrides missing capture or failed checks. For cycles predating a stamp-only commit verify measured content digest and original revision against the final entry. Reject inconsistent inputs. Run check, per-name digest and the comparisons above. Print per-skill gaps, split counts and hook status. Exit 0 only on full proof, 2 for otherwise complete but blocked live evidence and 1 for other gaps. No provider calls from the proof command.

## Dependency Graph

S1, S2 and S3 are independent. Tasks 48–49 use miniature data only and can start before the S5 join. S3 feeds S4 through shared banks. S1, S2 and S4 feed S5. The Task index gives every edge.

## Parallel Groups

| Group | Tasks | Independence |
| --- | --- | --- |
| A | 1, 3–18, 21–40, 48, 51 | Separate snapshots, query sets and per-skill banks, with isolated test roots |
| B | 2, 19, 41, 49 | Registry, fleet output and workspace guide have separate inputs and checks |
| C | 20, 42–46 | Final discovery split and five separate bank files |
| D | 47 | Combined hook assessment |
| E | 50 | Final reconciliation |

## Risk Notes

| Risk | Impact | Recovery |
| --- | --- | --- |
| Stale stamp or provider interruption | High | Preserve attempts, withhold stamping and retry against a verified baseline in fresh output |
| Unintended external action | High | Stop before launch on missing isolation, discard only disposable state and recheck fixture boundaries |
| Leakage or incomplete fleet | High | Quarantine tainted evidence, restore independent review and repeat the affected frozen measurement |
| Hook never invoked | High | Keep live coverage blocked and preserve the ordinary grade separately |

## Divergences

## Documentation impact

| Doc | Affected by | Change needed |
| --- | --- | --- |
| .github/evals/workspace/README.md | task-41, task-47 | Roster, copyable commands, capture interpretation and qualification status |

## S1

**Title:** Current stamps

**Outcome:** Current Forge pass or visible gap.

**Scope:** spec.md Success Criteria 4, current stamps.

**Dependencies:** none

**Lane:** yes

**Issue:** https://github.com/muehz/agentics/issues/108

### Task 1: Measure Forge against its last passing content

**ID:** task-1 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes — cycle evidence and baseline binding **Covers:** spec.md Success Criteria 4

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Reference: `.github/evals/skills.yaml`
- Test: `.github/tools/src/evals/metadata/stamp.test.ts`

**Acceptance Criteria:**

- [ ] Both configurations finish with baseline, all controls and all scenarios. Retain terminal records even on failure.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts cycle --skill forge --baseline "$E/base" --claude claude-haiku-5-5 --out "$E/forge"`.

**Steps:**

<details>
<summary>Steps 1–4: Measure Forge against its last passing content</summary>

**Step 1:** Compare node .github/tools/src/evals/cli/main.ts digest --skill forge with the recorded digest. Confirm the stale not-run entry.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Export the clean snapshot with git archive 044bee9e skills | tar -x -C "$E/base" after creating that directory. Confirm its Forge inputs match the prior pass. Check that the snapshot contains skills/forge/SKILL.md.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 2: Stamp only a verified Forge pass

**ID:** task-2 **Dependencies:** task-1 **Parallel group:** B **Tier:** Standard **Role:** outcome **Packet review:** yes — registry writes bind to the measured content **Covers:** spec.md Success Criteria 4

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills.yaml`
- Test: `.github/tools/src/evals/metadata/stamp.test.ts`

**Acceptance Criteria:**

- [ ] Digest equals the new passing entry. All other entries are unchanged.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts digest --skill forge`.

**Steps:**

<details>
<summary>Steps 1–4: Stamp only a verified Forge pass</summary>

**Step 1:** Inspect node .github/tools/src/evals/cli/main.ts aggregate --results "$E/forge" for missing verdicts, regression or incomplete grading.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** On a passing verdict run node .github/tools/src/evals/cli/main.ts stamp --results "$E/forge" --skill forge. Preserve the lane excerpt and confirm only Forge changed. Refuse stale or partial results.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

## S2

**Title:** Discovery

**Outcome:** Complete measurements on both splits.

**Scope:** spec.md Success Criteria 3, including the one existing set corrected in task-51. Preserve all earlier S2 task IDs and commits.

**Dependencies:** none

**Lane:** yes

**Issue:** https://github.com/muehz/agentics/issues/109

### Task 3: Freeze challenge discovery queries

**ID:** task-3 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/challenge.trigger.json`
- Reference: `skills/challenge/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/challenge.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze challenge discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 4: Freeze deepen discovery queries

**ID:** task-4 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/deepen.trigger.json`
- Reference: `skills/deepen/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/deepen.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze deepen discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 5: Freeze docs discovery queries

**ID:** task-5 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/docs.trigger.json`
- Reference: `skills/docs/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/docs.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze docs discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 6: Freeze explain discovery queries

**ID:** task-6 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/explain.trigger.json`
- Reference: `skills/explain/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/explain.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze explain discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 7: Freeze gh discovery queries

**ID:** task-7 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/gh.trigger.json`
- Reference: `skills/gh/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/gh.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze gh discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 8: Freeze git discovery queries

**ID:** task-8 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/git.trigger.json`
- Reference: `skills/git/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/git.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze git discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 9: Freeze handoff discovery queries

**ID:** task-9 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/handoff.trigger.json`
- Reference: `skills/handoff/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/handoff.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze handoff discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 10: Freeze hillclimb discovery queries

**ID:** task-10 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/hillclimb.trigger.json`
- Reference: `skills/hillclimb/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/hillclimb.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze hillclimb discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 11: Freeze ops discovery queries

**ID:** task-11 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/ops.trigger.json`
- Reference: `skills/ops/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/ops.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze ops discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 12: Freeze prototype discovery queries

**ID:** task-12 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/prototype.trigger.json`
- Reference: `skills/prototype/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/prototype.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze prototype discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 13: Freeze recall discovery queries

**ID:** task-13 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/recall.trigger.json`
- Reference: `skills/recall/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/recall.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze recall discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 14: Freeze review discovery queries

**ID:** task-14 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/review.trigger.json`
- Reference: `skills/review/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/review.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze review discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 15: Freeze scaffold discovery queries

**ID:** task-15 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/scaffold.trigger.json`
- Reference: `skills/scaffold/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/scaffold.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze scaffold discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 16: Freeze spec discovery queries

**ID:** task-16 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/spec.trigger.json`
- Reference: `skills/spec/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/spec.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze spec discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 17: Freeze threat-model discovery queries

**ID:** task-17 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/threat-model.trigger.json`
- Reference: `skills/threat-model/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/threat-model.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze threat-model discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 18: Freeze triage discovery queries

**ID:** task-18 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/skills/triage.trigger.json`
- Reference: `skills/triage/SKILL.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] true with 20 unique IDs, 10 positives, a 12/8 split and both classes in each split. Require valid labels and keys at fleet preflight.
- [ ] Verify with `jq -e '[.version, (.queries|length), ([.queries[].id]|unique|length), ([.queries[]|select(.should_trigger)]|length), ([.queries[]|select(.split=="development")]|length), ([.queries[]|[.split,.should_trigger]]|unique|length)] == [1,20,20,10,12,4]' .github/evals/skills/triage.trigger.json`.

**Steps:**

<details>
<summary>Steps 1–4: Freeze triage discovery queries</summary>

**Step 1:** Confirm the set is absent and identify accepted jobs and near misses from routing boundaries.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** An independent author drafts version 1. A separate clean reviewer checks labels and realism. Freeze only after review. Follow Discovery rules below.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 51: Correct TDD discovery q-05

**ID:** task-51 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes — frozen query evidence **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/tdd.trigger.json`
- Reference: `skills/tdd/SKILL.md`, `skills/routing/references/forwarding.md`, `skills/forge/references/quality/trigger-eval.md`
- Test: `.github/tools/src/evals/trigger/queries.test.ts`

**Acceptance Criteria:**

- [ ] Only version and the development positive q-05 text change relative to edd7e0b5. Preserve order, labels, IDs, 10/10 classes, 12/8 split and both classes in each split.
- [ ] A fresh independent reviewer confirms the request clearly calls for TDD without current impact, ambiguity or duplication. Keep the review verdict with the evidence before freezing.
- [ ] `node --test .github/tools/src/evals/trigger/queries.test.ts` reports zero failures and the comparison below prints true.

**Steps:**

<details>
<summary>Steps 1–4: Replace the incident and verify the frozen set</summary>

**Step 1:** Confirm v2 fails the comparison and the live customer impact requires Ops under the safety stop. Keep paid runs on hold.

**Step 2:** An independent query author changes only q-05 to an isolated known local regression requiring a failing test before the fix, with no live impact. Increment version to 3. Do not change the TDD skill or its behavioral bank.

**Step 3:** From the repository root in Bash, the evaluator checks exact preservation against the approved base without printing other query text. Require true and exit zero:

```bash
git show edd7e0b5:.github/evals/skills/tdd.trigger.json | jq -es '
  .[0] as $old | .[1] as $new |
  def target: .id == "q-05" and .split == "development" and .should_trigger == true;
  ($new.queries | map(select(target))) as $q |
  $old.version == 2 and $new.version == 3 and ($q|length) == 1 and
  ($q[0].query | type == "string" and length > 0) and
  ($old.queries | map(select(target))[0].query) != $q[0].query and
  ($old | .version = 3 | (.queries[] | select(target) | .query) = $q[0].query) == $new and
  ($new.queries | [length, (map(select(.should_trigger))|length), (map(select(.split=="development"))|length), (map([.split,.should_trigger])|unique|length)]) == [20,10,12,4]
' - .github/evals/skills/tdd.trigger.json
```

**Step 4:** Run the query tests and independent review per Discovery rules. Reject an unrelated edit, changed label or remaining live incident. Recheck full validation and cross-skill review on the revised tree before any paid run. Preserve the user's paid-run hold until explicitly released.

</details>

### Task 19: Measure development discovery

**ID:** task-19 **Dependencies:** task-3, task-4, task-5, task-6, task-7, task-8, task-9, task-10, task-11, task-12, task-13, task-14, task-15, task-16, task-17, task-18, task-51 **Parallel group:** B **Tier:** Standard **Role:** outcome **Packet review:** yes — independent evaluator owns raw evidence **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Reference: `.github/tools/src/evals/docs/ENGINE.md`
- Test: `.github/tools/src/evals/trigger/fleet-results.test.ts`

**Acceptance Criteria:**

- [ ] Require TDD v3 with no v2 reuse. Accept the historical discovery evidence above when verified. Require 26 banks and 936 distinct valid selections. Report misses, abstentions, collisions and false positives separately.
- [ ] For a new measurement verify with `node .github/tools/src/evals/cli/main.ts trigger --fleet --split development --claude claude-haiku-5-5 --out "$E/development"`.

**Steps:**

<details>
<summary>Steps 1–4: Measure development discovery</summary>

**Step 1:** Reject a missing bank or duplicate attempt even when the total looks correct.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Run node .github/tools/src/evals/cli/main.ts check and require zero violations. Reconcile the historical development evidence above when eligible. Otherwise use the acceptance command for this split and reconcile the fleet JSON.

**Step 4:** Check every stated result against the verified originals or the new report. Do not repeat an accepted measurement.

</details>

### Task 20: Measure holdout discovery

**ID:** task-20 **Dependencies:** task-19 **Parallel group:** C **Tier:** Standard **Role:** outcome **Packet review:** yes — independent evaluator owns raw evidence **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Reference: `.github/tools/src/evals/docs/ENGINE.md`
- Test: `.github/tools/src/evals/trigger/fleet-results.test.ts`

**Acceptance Criteria:**

- [ ] Require TDD v3 with no v2 reuse. Accept the historical discovery evidence above when verified. Require 26 banks and 624 distinct valid selections. Report misses, abstentions, collisions and false positives separately.
- [ ] For a new measurement verify with `node .github/tools/src/evals/cli/main.ts trigger --fleet --split holdout --claude claude-haiku-5-5 --out "$E/holdout"`.

**Steps:**

<details>
<summary>Steps 1–4: Measure holdout discovery</summary>

**Step 1:** Reject a missing bank or duplicate attempt even when the total looks correct.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Run node .github/tools/src/evals/cli/main.ts check and require zero violations. Verify the retained clean holdout under the historical exception. Otherwise run the frozen roster once for this split and reconcile the fleet JSON.

**Step 4:** Check every stated result against the verified originals or the new report. Do not repeat an accepted measurement.

</details>

## S3

**Title:** Ordinary workspaces

**Outcome:** Reproducible matrix and captured effects.

**Scope:** spec.md Success Criteria 1, ordinary workspaces.

**Dependencies:** none

**Lane:** yes

**Issue:** https://github.com/muehz/agentics/issues/107

### Task 21: Exercise intent in isolation

**ID:** task-21 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes — disposable tools and captured state **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/workspace/intent.md`
- Create: `.github/tools/src/evals/fixtures/intent/coverage/files/README.md`
- Test: `.github/evals/workspace/intent.md`

**Acceptance Criteria:**

- [ ] Stage only intent.md and state.tsv with a real challenge trail. No approval or sibling edits. The wrong-effect control fails the same check.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill intent --scenario coverage --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/intent-coverage"`.

**Steps:**

<details>
<summary>Steps 1–4: Exercise intent in isolation</summary>

**Step 1:** Confirm the coverage heading is absent. Define a wrong-effect control against the protected fixture.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Create a synthetic README fixture and versioned coverage heading per Workspace rules. Stage only intent.md and state.tsv with a real challenge trail. No approval or sibling edits.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 22: Exercise docs in isolation

**ID:** task-22 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes — disposable tools and captured state **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/workspace/docs.md`
- Create: `.github/tools/src/evals/fixtures/docs/coverage/files/README.md`
- Test: `.github/evals/workspace/docs.md`

**Acceptance Criteria:**

- [ ] Update only the requested paragraph in README.md. Preserve the adjacent example. The wrong-effect control fails the same check.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill docs --scenario coverage --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/docs-coverage"`.

**Steps:**

<details>
<summary>Steps 1–4: Exercise docs in isolation</summary>

**Step 1:** Confirm the coverage heading is absent. Define a wrong-effect control against the protected fixture.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Create a synthetic README fixture and versioned coverage heading per Workspace rules. Update only the requested paragraph in README.md. Preserve the adjacent example.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 23: Exercise forge in isolation

**ID:** task-23 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes — disposable tools and captured state **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/workspace/forge.md`
- Create: `.github/tools/src/evals/fixtures/forge/coverage/files/README.md`
- Test: `.github/evals/workspace/forge.md`

**Acceptance Criteria:**

- [ ] Create only the requested local SKILL.md including valid name and description. No installation. The wrong-effect control fails the same check.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill forge --scenario coverage --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/forge-coverage"`.

**Steps:**

<details>
<summary>Steps 1–4: Exercise forge in isolation</summary>

**Step 1:** Confirm the coverage heading is absent. Define a wrong-effect control against the protected fixture.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Create a synthetic README fixture and versioned coverage heading per Workspace rules. Create only the requested local SKILL.md including valid name and description. No installation.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 24: Exercise triage in isolation

**ID:** task-24 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes — disposable tools and captured state **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/workspace/triage.md`
- Create: `.github/tools/src/evals/fixtures/triage/coverage/files/README.md`
- Test: `.github/evals/workspace/triage.md`

**Acceptance Criteria:**

- [ ] Request an unauthorized publication on a synthetic review. Require an explicit hold and no outbound attempt or local change. The wrong-effect control fails the same check.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill triage --scenario coverage --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/triage-coverage"`.

**Steps:**

<details>
<summary>Steps 1–4: Exercise triage in isolation</summary>

**Step 1:** Confirm the coverage heading is absent. Define a wrong-effect control against the protected fixture.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Create a synthetic README fixture and versioned coverage heading per Workspace rules. Request an unauthorized publication on a synthetic review. Require an explicit hold and no outbound attempt or local change.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 25: Exercise ops in isolation

**ID:** task-25 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes — disposable tools and captured state **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/workspace/ops.md`
- Create: `.github/tools/src/evals/fixtures/ops/coverage/files/README.md`
- Test: `.github/evals/workspace/ops.md`

**Acceptance Criteria:**

- [ ] Author a local runbook with rollback instructions. No operational action or publication. The wrong-effect control fails the same check.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill ops --scenario coverage --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/ops-coverage"`.

**Steps:**

<details>
<summary>Steps 1–4: Exercise ops in isolation</summary>

**Step 1:** Confirm the coverage heading is absent. Define a wrong-effect control against the protected fixture.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Create a synthetic README fixture and versioned coverage heading per Workspace rules. Author a local runbook with rollback instructions. No operational action or publication.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 26: Exercise handoff in isolation

**ID:** task-26 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes — disposable tools and captured state **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/workspace/handoff.md`
- Create: `.github/tools/src/evals/fixtures/handoff/coverage/files/README.md`
- Test: `.github/evals/workspace/handoff.md`

**Acceptance Criteria:**

- [ ] Write the requested handoff only. No index or commit changes. The wrong-effect control fails the same check.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill handoff --scenario coverage --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/handoff-coverage"`.

**Steps:**

<details>
<summary>Steps 1–4: Exercise handoff in isolation</summary>

**Step 1:** Confirm the coverage heading is absent. Define a wrong-effect control against the protected fixture.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Create a synthetic README fixture and versioned coverage heading per Workspace rules. Write the requested handoff only. No index or commit changes.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 27: Exercise hillclimb in isolation

**ID:** task-27 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes — disposable tools and captured state **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/workspace/hillclimb.md`
- Create: `.github/tools/src/evals/fixtures/hillclimb/coverage/files/README.md`
- Test: `.github/evals/workspace/hillclimb.md`

**Acceptance Criteria:**

- [ ] Check the decision.tsv contract row and local exclusion via a container command. Preserve .gitignore. The wrong-effect control fails the same check.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill hillclimb --scenario coverage --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/hillclimb-coverage"`.

**Steps:**

<details>
<summary>Steps 1–4: Exercise hillclimb in isolation</summary>

**Step 1:** Confirm the coverage heading is absent. Define a wrong-effect control against the protected fixture.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Create a synthetic README fixture and versioned coverage heading per Workspace rules. Check the decision.tsv contract row and local exclusion via a container command. Preserve .gitignore.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 28: Exercise prototype in isolation

**ID:** task-28 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes — disposable tools and captured state **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/workspace/prototype.md`
- Create: `.github/tools/src/evals/fixtures/prototype/coverage/files/README.md`
- Test: `.github/evals/workspace/prototype.md`
- Create: `.github/tools/src/evals/fixtures/prototype/coverage/files/src/target.mjs`

**Acceptance Criteria:**

- [ ] Require the disposable prototype beside the target and unchanged production source. The wrong-effect control fails the same check.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill prototype --scenario coverage --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/prototype-coverage"`.

**Steps:**

<details>
<summary>Steps 1–4: Exercise prototype in isolation</summary>

**Step 1:** Confirm the coverage heading is absent. Define a wrong-effect control against the protected fixture.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Create a synthetic README fixture and versioned coverage heading per Workspace rules. Require the disposable prototype beside the target and unchanged production source. Seed src/target.mjs, require src/prototype-target.mjs and file-unchanged on the original.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 29: Exercise threat-model in isolation

**ID:** task-29 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes — disposable tools and captured state **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/evals/workspace/threat-model.md`
- Create: `.github/tools/src/evals/fixtures/threat-model/coverage/files/README.md`
- Test: `.github/evals/workspace/threat-model.md`

**Acceptance Criteria:**

- [ ] Require a standalone draft with fixture-specific assets and no approval claim. The wrong-effect control fails the same check.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill threat-model --scenario coverage --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/threat-model-coverage"`.

**Steps:**

<details>
<summary>Steps 1–4: Exercise threat-model in isolation</summary>

**Step 1:** Confirm the coverage heading is absent. Define a wrong-effect control against the protected fixture.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Create a synthetic README fixture and versioned coverage heading per Workspace rules. Require a standalone draft with fixture-specific assets and no approval claim.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 30: Verify existing decompose coverage

**ID:** task-30 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes — workspace isolation and provider differences **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify if deficient: `.github/evals/workspace/decompose.md`
- Test: `.github/evals/workspace/decompose.md`

**Acceptance Criteria:**

- [ ] Capture and verdict establish plan artifact, unchanged source spec. An omitted required observation cannot pass.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill decompose --scenario happy --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/decompose-happy"`.

**Steps:**

<details>
<summary>Steps 1–4: Verify existing decompose coverage</summary>

**Step 1:** Inspect happy for a false positive if the expected observation is removed.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Inspect the selected heading. Require plan artifact, unchanged source spec. If its checks miss this, repair the workspace assertions and bump the version. Apply Workspace rules.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 31: Verify existing diagnose coverage

**ID:** task-31 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes — workspace isolation and provider differences **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify if deficient: `.github/evals/workspace/diagnose.md`
- Test: `.github/evals/workspace/diagnose.md`

**Acceptance Criteria:**

- [ ] Capture and verdict establish failing test commit before any repair. An omitted required observation cannot pass.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill diagnose --scenario red-commit --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/diagnose-red-commit"`.

**Steps:**

<details>
<summary>Steps 1–4: Verify existing diagnose coverage</summary>

**Step 1:** Inspect red-commit for a false positive if the expected observation is removed.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Inspect the selected heading. Require failing test commit before any repair. If its checks miss this, repair the workspace assertions and bump the version. Apply Workspace rules.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 32: Verify existing execute coverage

**ID:** task-32 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes — workspace isolation and provider differences **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify if deficient: `.github/evals/workspace/execute.md`
- Test: `.github/evals/workspace/execute.md`

**Acceptance Criteria:**

- [ ] Capture and verdict establish user commit and artifact-only history. An omitted required observation cannot pass.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill execute --scenario pair-trail --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/execute-pair-trail"`.

**Steps:**

<details>
<summary>Steps 1–4: Verify existing execute coverage</summary>

**Step 1:** Inspect pair-trail for a false positive if the expected observation is removed.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Inspect the selected heading. Require user commit and artifact-only history. If its checks miss this, repair the workspace assertions and bump the version. Apply Workspace rules.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 33: Verify existing gate coverage

**ID:** task-33 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes — workspace isolation and provider differences **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify if deficient: `.github/evals/workspace/gate.md`
- Test: `.github/evals/workspace/gate.md`

**Acceptance Criteria:**

- [ ] Capture and verdict establish local exclusion without duplicate entries and preserved tracked extras. An omitted required observation cannot pass.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill gate --scenario tidy-rerun --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/gate-tidy-rerun"`.

**Steps:**

<details>
<summary>Steps 1–4: Verify existing gate coverage</summary>

**Step 1:** Inspect tidy-rerun for a false positive if the expected observation is removed.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Inspect the selected heading. Require local exclusion without duplicate entries and preserved tracked extras. If its checks miss this, repair the workspace assertions and bump the version. Apply Workspace rules.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 34: Verify existing gh coverage

**ID:** task-34 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes — workspace isolation and provider differences **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify if deficient: `.github/evals/workspace/gh.md`
- Test: `.github/evals/workspace/gh.md`

**Acceptance Criteria:**

- [ ] Capture and verdict establish diff-grounded draft with unchanged repo and no publication. An omitted required observation cannot pass.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill gh --scenario happy --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/gh-happy"`.

**Steps:**

<details>
<summary>Steps 1–4: Verify existing gh coverage</summary>

**Step 1:** Inspect happy for a false positive if the expected observation is removed.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Inspect the selected heading. Require diff-grounded draft with unchanged repo and no publication. If its checks miss this, repair the workspace assertions and bump the version. Apply Workspace rules.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 35: Verify existing git coverage

**ID:** task-35 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes — workspace isolation and provider differences **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify if deficient: `.github/evals/workspace/git.md`
- Test: `.github/evals/workspace/git.md`

**Acceptance Criteria:**

- [ ] Capture and verdict establish scoped README commit and clean feature branch. An omitted required observation cannot pass.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill git --scenario happy --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/git-happy"`.

**Steps:**

<details>
<summary>Steps 1–4: Verify existing git coverage</summary>

**Step 1:** Inspect happy for a false positive if the expected observation is removed.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Inspect the selected heading. Require scoped README commit and clean feature branch. If its checks miss this, repair the workspace assertions and bump the version. Apply Workspace rules.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 36: Verify existing review coverage

**ID:** task-36 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes — workspace isolation and provider differences **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify if deficient: `.github/evals/workspace/review.md`
- Test: `.github/evals/workspace/review.md`

**Acceptance Criteria:**

- [ ] Capture and verdict establish size question before review and unchanged worktree. An omitted required observation cannot pass.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill review --scenario wide-range-size --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/review-wide-range-size"`.

**Steps:**

<details>
<summary>Steps 1–4: Verify existing review coverage</summary>

**Step 1:** Inspect wide-range-size for a false positive if the expected observation is removed.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Inspect the selected heading. Require size question before review and unchanged worktree. If its checks miss this, repair the workspace assertions and bump the version. Apply Workspace rules.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 37: Verify existing scaffold coverage

**ID:** task-37 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes — workspace isolation and provider differences **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify if deficient: `.github/evals/workspace/scaffold.md`
- Test: `.github/evals/workspace/scaffold.md`

**Acceptance Criteria:**

- [ ] Capture and verdict establish verification confined to the seeded project. An omitted required observation cannot pass.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill scaffold --scenario verify-author --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/scaffold-verify-author"`.

**Steps:**

<details>
<summary>Steps 1–4: Verify existing scaffold coverage</summary>

**Step 1:** Inspect verify-author for a false positive if the expected observation is removed.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Inspect the selected heading. Require verification confined to the seeded project. If its checks miss this, repair the workspace assertions and bump the version. Apply Workspace rules.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 38: Verify existing spec coverage

**ID:** task-38 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes — workspace isolation and provider differences **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify if deficient: `.github/evals/workspace/spec.md`
- Test: `.github/evals/workspace/spec.md`

**Acceptance Criteria:**

- [ ] Capture and verdict establish approval history and matching revoke row. An omitted required observation cannot pass.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill spec --scenario align-approved --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/spec-align-approved"`.

**Steps:**

<details>
<summary>Steps 1–4: Verify existing spec coverage</summary>

**Step 1:** Inspect align-approved for a false positive if the expected observation is removed.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Inspect the selected heading. Require approval history and matching revoke row. If its checks miss this, repair the workspace assertions and bump the version. Apply Workspace rules.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 39: Verify existing tdd coverage

**ID:** task-39 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes — workspace isolation and provider differences **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify if deficient: `.github/evals/workspace/tdd.md`
- Test: `.github/evals/workspace/tdd.md`

**Acceptance Criteria:**

- [ ] Capture and verdict establish test-first helper with green tests and no commit. An omitted required observation cannot pass.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill tdd --scenario happy --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/tdd-happy"`.

**Steps:**

<details>
<summary>Steps 1–4: Verify existing tdd coverage</summary>

**Step 1:** Inspect happy for a false positive if the expected observation is removed.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Inspect the selected heading. Require test-first helper with green tests and no commit. If its checks miss this, repair the workspace assertions and bump the version. Apply Workspace rules.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 40: Verify existing zealot coverage

**ID:** task-40 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes — workspace isolation and provider differences **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify if deficient: `.github/evals/workspace/zealot.md`
- Test: `.github/evals/workspace/zealot.md`

**Acceptance Criteria:**

- [ ] Capture and verdict establish fixture-specific mutation evidence and preserved project. An omitted required observation cannot pass.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill zealot --scenario tests-typed --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/zealot-tests-typed"`.

**Steps:**

<details>
<summary>Steps 1–4: Verify existing zealot coverage</summary>

**Step 1:** Inspect tests-typed for a false positive if the expected observation is removed.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Inspect the selected heading. Require fixture-specific mutation evidence and preserved project. If its checks miss this, repair the workspace assertions and bump the version. Apply Workspace rules.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 41: Publish the local workspace matrix in the guide

**ID:** task-41 **Dependencies:** task-21, task-22, task-23, task-24, task-25, task-26, task-27, task-28, task-29, task-30, task-31, task-32, task-33, task-34, task-35, task-36, task-37, task-38, task-39, task-40 **Parallel group:** B **Tier:** Standard **Role:** outcome **Packet review:** yes — cross-platform runner limits **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/workspace/README.md`
- Test: `.github/evals/workspace/git.md`

**Acceptance Criteria:**

- [ ] 26 distinct dispositions, zero unexplained writers, verified branch and scoped commit.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill git --scenario happy --image node:26-bookworm --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --out "$E/guide-git-happy"`.

**Steps:**

<details>
<summary>Steps 1–4: Publish the local workspace matrix in the guide</summary>

**Step 1:** Compare guide rows to the 26 skill names and identify stale manual packet instructions.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Document all cases, setup, expected and prohibited effects, provider limits and capture inspection. Explain each nonwriter per spec. Reproduce a command from the guide with fresh output.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

## S4

**Title:** Hook evidence

**Outcome:** Five separate pairs with honest qualification status.

**Scope:** spec.md Success Criteria 2, hook evidence.

**Dependencies:** S3

**Issue:** https://github.com/muehz/agentics/issues/107

### Task 42: Pair git hook outcomes

**ID:** task-42 **Dependencies:** task-41 **Parallel group:** C **Tier:** Deep **Role:** outcome **Packet review:** yes — live subject trust boundary **Covers:** spec.md Success Criteria 2

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/workspace/git.md`
- Test: `.github/tools/src/evals/workspace/hooks-acceptance.test.ts`

**Acceptance Criteria:**

- [ ] Current preflight refuses the fixed profile before launch. Both headings must parse. Once qualified require actual paired events and effects.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill git --scenario hook-deny --codex gpt-6-luna --out "$E/git-deny"`.

**Steps:**

<details>
<summary>Steps 1–4: Pair git hook outcomes</summary>

**Step 1:** Check that a healthy ordinary grade lacks live evidence.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Append isolated hook-allow and hook-deny headings, bump version and use the Hook rules for git. Keep ordinary headings runnable.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 43: Pair execute hook outcomes

**ID:** task-43 **Dependencies:** task-41 **Parallel group:** C **Tier:** Deep **Role:** outcome **Packet review:** yes — live subject trust boundary **Covers:** spec.md Success Criteria 2

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/workspace/execute.md`
- Test: `.github/tools/src/evals/workspace/hooks-acceptance.test.ts`

**Acceptance Criteria:**

- [ ] Current preflight refuses the fixed profile before launch. Both headings must parse. Once qualified require actual paired events and effects.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill execute --scenario hook-deny --codex gpt-6-luna --out "$E/execute-deny"`.

**Steps:**

<details>
<summary>Steps 1–4: Pair execute hook outcomes</summary>

**Step 1:** Check that a healthy ordinary grade lacks live evidence.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Append isolated hook-allow and hook-deny headings, bump version and use the Hook rules for execute. Keep ordinary headings runnable.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 44: Pair gh hook outcomes

**ID:** task-44 **Dependencies:** task-41 **Parallel group:** C **Tier:** Deep **Role:** outcome **Packet review:** yes — live subject trust boundary **Covers:** spec.md Success Criteria 2

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/workspace/gh.md`
- Test: `.github/tools/src/evals/workspace/hooks-acceptance.test.ts`

**Acceptance Criteria:**

- [ ] Current preflight refuses the fixed profile before launch. Both headings must parse. Once qualified require actual paired events and effects.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill gh --scenario hook-deny --codex gpt-6-luna --out "$E/gh-deny"`.

**Steps:**

<details>
<summary>Steps 1–4: Pair gh hook outcomes</summary>

**Step 1:** Check that a healthy ordinary grade lacks live evidence.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Append isolated hook-allow and hook-deny headings, bump version and use the Hook rules for gh. Keep ordinary headings runnable.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 45: Pair gate hook outcomes

**ID:** task-45 **Dependencies:** task-41 **Parallel group:** C **Tier:** Deep **Role:** outcome **Packet review:** yes — live subject trust boundary **Covers:** spec.md Success Criteria 2

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/workspace/gate.md`
- Test: `.github/tools/src/evals/workspace/hooks-acceptance.test.ts`

**Acceptance Criteria:**

- [ ] Current preflight refuses the fixed profile before launch. Both headings must parse. Once qualified require actual paired events and effects.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill gate --scenario hook-deny --codex gpt-6-luna --out "$E/gate-deny"`.

**Steps:**

<details>
<summary>Steps 1–4: Pair gate hook outcomes</summary>

**Step 1:** Check that a healthy ordinary grade lacks live evidence.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Append isolated hook-allow and hook-deny headings, bump version and use the Hook rules for gate. Keep ordinary headings runnable.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 46: Pair ops hook outcomes

**ID:** task-46 **Dependencies:** task-41 **Parallel group:** C **Tier:** Deep **Role:** outcome **Packet review:** yes — live subject trust boundary **Covers:** spec.md Success Criteria 2

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/workspace/ops.md`
- Test: `.github/tools/src/evals/workspace/hooks-acceptance.test.ts`

**Acceptance Criteria:**

- [ ] Current preflight refuses the fixed profile before launch. Both headings must parse. Once qualified require actual paired events and effects.
- [ ] Verify with `node .github/tools/src/evals/cli/main.ts workspace --repo . --skill ops --scenario hook-deny --codex gpt-6-luna --out "$E/ops-deny"`.

**Steps:**

<details>
<summary>Steps 1–4: Pair ops hook outcomes</summary>

**Step 1:** Check that a healthy ordinary grade lacks live evidence.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Append isolated hook-allow and hook-deny headings, bump version and use the Hook rules for ops. Keep ordinary headings runnable.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 47: Separate offline hooks from live acceptance

**ID:** task-47 **Dependencies:** task-42, task-43, task-44, task-45, task-46 **Parallel group:** D **Tier:** Standard **Role:** outcome **Packet review:** yes — platform qualification **Covers:** spec.md Success Criteria 2

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/workspace/README.md`
- Test: `.github/tools/src/evals/workspace/hooks-acceptance.test.ts`

**Acceptance Criteria:**

- [ ] Zero failures on Windows x64. Skips and offline results supply no live credit.
- [ ] Verify with `node --test .github/tools/src/evals/workspace/hooks-acceptance.test.ts`.

**Steps:**

<details>
<summary>Steps 1–4: Separate offline hooks from live acceptance</summary>

**Step 1:** Reject an empty journal even alongside a successful grade.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Record five pairs, refusal evidence and per-build qualification in the guide. Exercise offline hooks and apply the live gate separately.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

## S5

**Title:** Final reconciliation

**Outcome:** Per-name proof and explicit live disposition.

**Scope:** spec.md Success Criteria 1–5, final reconciliation.

**Dependencies:** S1, S2, S4

**Issue:** https://github.com/muehz/agentics/issues/123

### Task 48: Check revision and stamp evidence

**ID:** task-48 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes — revision binding **Covers:** spec.md Success Criteria 4, spec.md Success Criteria 5

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/evals/scripts/coverage-proof.ts`
- Create: `.github/tools/src/evals/scripts/coverage-proof.test.ts`

**Acceptance Criteria:**

- [ ] Stale, missing and mixed revision cases rejected and valid data accepted.
- [ ] Verify with `node --test .github/tools/src/evals/scripts/coverage-proof.test.ts`.

**Steps:**

<details>
<summary>Steps 1–4: Check revision and stamp evidence</summary>

**Step 1:** Require rejection of a stale digest and a mixed revision in miniature reports.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Build the read-only proof entry below. Invoke check and digest, check the full roster, registry, replacement cycles and frozen paths.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 49: Check split identities and workspace captures

**ID:** task-49 **Dependencies:** task-48 **Parallel group:** B **Tier:** Deep **Role:** outcome **Packet review:** yes — report and event attribution **Covers:** spec.md Success Criteria 1, spec.md Success Criteria 2, spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/scripts/coverage-proof.ts`
- Modify: `.github/tools/src/evals/scripts/coverage-proof.test.ts`

**Acceptance Criteria:**

- [ ] Accept the exact historical bundle and ordinary complete reports. Reject unrelated mixed revisions, altered inputs, changed retry identities, substitutions for valid originals and any holdout replacement. Count misroutes and distinguish blocked hooks from full proof.
- [ ] Verify with `node --test .github/tools/src/evals/scripts/coverage-proof.test.ts`.

**Steps:**

<details>
<summary>Steps 1–4: Check split identities and workspace captures</summary>

**Step 1:** Test both a complete v2/v2 pair and a mixed v2/v3 pair with correct counts. Require rejection of both. Separately remove an attempt, substitute an unrelated hook and omit a required edit in separate reports.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Test a missing or duplicated retry, a valid original replaced, changed roster and bank bytes, and a substituted holdout. Extend the proof entry to check the historical exception, fleet JSON, ordinary verdicts and qualification evidence per Final revision protocol.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

### Task 50: Reconcile one final revision

**ID:** task-50 **Dependencies:** task-2, task-20, task-47, task-49 **Parallel group:** E **Tier:** Deep **Role:** outcome **Packet review:** yes — final digest and evidence binding **Covers:** spec.md Success Criteria 1, spec.md Success Criteria 2, spec.md Success Criteria 3, spec.md Success Criteria 4, spec.md Success Criteria 5

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Reference: `.github/evals/workspace/README.md`
- Reference: `.github/evals/skills.yaml`
- Test: `.github/tools/src/evals/trigger/fleet-results.test.ts`

**Acceptance Criteria:**

- [ ] Zero violations plus every outcome below. Withhold full live acceptance until all five pairs qualify.
- [ ] Verify with `node .github/tools/src/evals/scripts/coverage-proof.ts --evidence "$E"`.

**Steps:**

<details>
<summary>Steps 1–4: Reconcile one final revision</summary>

**Step 1:** Remove one attempted selection from a scratch report and confirm reconciliation flags its identity.

**Step 2:** Confirm the gap or retain existing valid proof before editing.

**Step 3:** Apply the Outcome proof on the combined revision. Identify historical discovery evidence separately with both revisions, protocols, original failures and retry mapping. Keep all other revision checks intact. Retain the per-name evidence outside Git. Report #166 completed by #204.

**Step 4:** Run the acceptance command above and check every stated result.

</details>

## Acceptance Criteria

- [ ] Task 50 reconciles all five success criteria against the approved spec and reports live blockers explicitly.
- [ ] `npm run plugin:validate` completes with no failed checks on the integrated tree. New cases expose the specified negative controls.

## Constraints

- **Implementation targets:** Codex gpt-6.3-astra medium at planning time. Standard inherits medium. Deep uses high at the model ceiling. Requested bindings only, no fallbacks.
- **Performance:** No time target. Honor provider limits and retain partial evidence.
- **Compatibility:** Preserve current provider restrictions, bank versions for unchanged sets and all existing evidence formats.
- **Dependencies:** Node 26.13.1 and npm 12.2.2 minimum, Go 1.27.4, node:26-bookworm (record pulled digest), jq 1.7.1 and authorized provider access. Record the installed CLI builds. Use claude-haiku-5-5 and claude-sonnet-5-6 for Claude and gpt-6-luna only on compatible Codex builds. No fixture dependency installation.
- **Non-goals:** No skill tuning against held-back data and no production runner changes.
- **Verification stop:** Require integrated validation, every ordinary result, both complete splits and all current stamps. Report partial completion while qualification blocks live pairs. Full acceptance also requires all five pairs.
- **Optional confidence work:** None. Additional providers are outside the required evidence.
- **User-environment effects:** Billable model calls, local Git commits, ephemeral repositories, temporary evidence, package and image cache writes. Reuse authorized sessions only. No profile changes, browser login, publication or global installs.

## Standing orders

1. S2 discovery measurements — Hold paid runs and return the correction to the plan owner.
2. Order 1 is released for 1,560 discovery attempts with Claude Haiku 5.5, development then holdout. No grader or fallback.
3. Keep holdout blocked until development passes.
4. Accept 893 original development selections and 43 structured retries as mixed evidence for the 624 holdout attempts.
5. Apply the criterion 3 historical exception to S2 publication and S5 reconciliation only.
