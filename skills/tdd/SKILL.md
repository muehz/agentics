---
name: tdd
description: "Use when asked to implement a change test-first or add tests that prove behavior. Start with a meaningful failing test, make the smallest implementation change that passes it, and refine the design while preserving the evidence."
version: "2.2.0"
user-invocable: true
disable-model-invocation: false
argument-hint: "[feature or bug description]"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
---

# Test-Driven Development (TDD)

Write the test first. Watch it fail. Write minimal code to pass. If you did not watch the test fail, you do not know if it tests the right thing.

Skill text uses Claude Code tool names. Non-Claude surfaces (e.g., Copilot CLI, Codex) load [surface-dispatch.md](../routing/references/surface-dispatch.md#tool-names) and [copilot-tools.md](../routing/references/copilot-tools.md) to translate names—never emit Claude-only names (`Edit`, `Write`, `Skill`).

## Don't use when

Before row 1, check [a user's change](../execute/references/fix-entry.md#a-users-change) (including on resume). If it applies, skip row 1, follow delivery path/preflight, test the requested behavior (e.g., counting a failed attempt), report what it proves, keep cause unproven, keep testing/review intact on a diagnosis waiver, carry report/effect/verified source, and inside a task return missing consent or uncovered scope before writing.

Before forwarding, classifying a delivery path, or handling a decline, load [forwarding.md](../routing/references/forwarding.md), [chain-phases.md](../routing/references/chain-phases.md), and [gates.md](../routing/references/contracts/gates.md) ([tdd-phase-checklists.md](references/tdd-phase-checklists.md) before cycling). First matching row wins ([forwarding.md](../routing/references/forwarding.md#explicit-invocation)): `cannot` follows [target classification](../routing/references/forwarding.md#target-classification) (keep `B. offer` consent for `docs` unless excepted, and the no-skill boundary for formatting). Once a skill forward is authorized (auto-forward like row 1 `diagnose`/row 2 `zealot`, or confirmed/settled offer), even if read-only or lacking a skill-invocation tool, still announce in one line, load the target's `SKILL.md`, and continue under it this turn (never print `"I can't invoke another skill, so run this yourself"` or hand the user a command to run or retype). `better elsewhere` under explicit invocation gets one line naming the better route, then runs here.

| Order | Input signal                                                | Use this instead                                                      | Kind             |
| ----- | ----------------------------------------------------------- | --------------------------------------------------------------------- | ---------------- |
| 1     | Unknown bug root cause (competing hypotheses / flaky repro) | `diagnose` (symptom, window, evidence, hypotheses); RED needs cause.  | cannot           |
| 2     | Audit existing tests for weak assertions surviving defects  | `zealot` tests mode (mutation proof; this skill writes replacements). | cannot           |
| 3     | No runtime behavior: docs or formatting only                | Docs: `docs` (checks code). Formatting: edit directly; no skill.      | cannot           |
| 4     | Config, generated file, or throwaway prototype              | Edit directly; does not ship as code, so tests add little.            | better elsewhere |
| 5     | Exploratory spike to learn, not ship                        | Explore without TDD, discard; shipped code is rebuilt test-first.     | better elsewhere |
| 6     | Otherwise                                                   | Run here; [Entry and delivery path](#entry-and-delivery-path).        | —                |

## Entry and delivery path

This skill runs every request to implement a change test-first or add tests. The delivery path ([chain-phases.md](../routing/references/chain-phases.md#small-fix-classification)) decides what wraps the work (branch, commits, review, approvals, `gate` hand-off), never whether TDD runs. First matching row wins.

| Order | The work arrives                   | What runs                                                                                   |
| ----- | ---------------------------------- | ------------------------------------------------------------------------------------------- |
| 1     | From `execute`: plan/brief or fix  | Caller holds path. Run [Step 0](#step-0-preflight) and cycle on its packet.                 |
| 2     | Existing work covers item          | Continuation check (unless `routing` did): other branch/PR/folder → `recall`; flow → phase. |
| 3     | Small-fix (`routing` or row 5)     | Reuse evidence (reassess if facts changed; row 4 if signal fails) → `execute fix`.          |
| 4     | `brief` / full-chain (`routing`/5) | Needs approved brief or intent/spec/plan first. Reassess if facts changed → `intent`.       |
| 5     | No caller path, no covering work   | Run **Entry gate before Step 0** below: classify directly (never `routing`) → row 3 or 4.   |

- **Row 2 (existing work):** follow [continuation check](../routing/references/chain-phases.md#continuation-check) and [Selecting the phase](../execute/references/flow-state.md#selecting-the-phase) (`routing` Step 4 for `gate`; `execute` applies TDD).
- **Row 3 (supplied small-fix path):** stay on `execute fix` directly—even in read-only sessions or without skill-invocation/edit tools. Unless a signal fails or the user requests the chain (which pivots to `intent` via row 4 and [fix-entry.md](../execute/references/fix-entry.md#steps) step 6), never route to `routing` or `intent`, ask for a plan, or offer a full-chain alternative (including for missing tools). Announce and carry classification hand-off/evidence into `execute fix` (branch, trail, red/fix commits, review, `gate`) while running this cycle.
- **Row 4 (forward to `intent`):** announce in one line and forward directly ([forwarding.md](../routing/references/forwarding.md#a-auto-forward-announce-then-run)) carrying the outcome and test-first constraint—on a full-chain forward, explicitly that **`execute` applies `tdd` once the intent, spec, and plan are approved** (never that `tdd` runs directly after intent approval). Even if read-only or lacking a skill-invocation tool, still announce in one line, load `intent`'s `SKILL.md`, and continue under it this turn—never print `"I can't invoke another skill, so run this yourself"`, never hand the user a command to run or retype, ask no Step 0 questions, and write no tests/code.

Adding tests for existing behavior changes no non-test file (usually small-fix) and follows [Tests for existing behavior](#tests-for-existing-behavior). Declining a test is a process gate ([When the user declines a step](#when-the-user-declines-a-step)).

**Entry gate before Step 0 (mandatory).** [Step 0](#step-0-preflight) runs **only** under an attached path (row 1 or inside `execute fix` from row 3). Without one (row 5), finish this gate before any Step 0 question, test, or code: load the references above; run [small-fix classification](../routing/references/chain-phases.md#small-fix-classification) directly (never punt to `routing`), checking all 5 signals including public-interface/flag changes (signal 3); announce in one line (all 5 signals + evidence per [The announcement](../routing/references/chain-phases.md#the-announcement) for small fix/`brief`, or full chain); then enter `execute fix` (row 3) or forward to `intent` per row 4 (carrying full-chain outcome and that `execute` applies `tdd` once the intent, spec, and plan are approved).

## Step 0: Preflight

Run Step 0 only under an attached path (row 1 or inside `execute fix`). Track `Step 0`, `Phases 1–3`, and `Verification Checklist` once up front ([workflow steps](../routing/references/contracts/workflow-steps.md)), reusing on re-entry. On non-Claude surfaces (such as Copilot CLI or Codex), load and follow [surface-dispatch.md](../routing/references/surface-dispatch.md#tool-names) (and [copilot-tools.md](../routing/references/copilot-tools.md)) and name/follow its tool-name translation instead of Claude-only tool names (`Edit`, `Write`, `Skill`). Then:

1. **Behavior change?** Feature, bug fix (RED reproduces bug), behavior change, refactor (characterization tests first if missing), or tests for existing behavior; else [Don't use when](#dont-use-when).
2. **Acceptance criteria exist?** Require ≥1 concrete, checkable statement carrying every parameter the first test needs (scope, threshold/window, response/error; "rate-limit uploads" is not a criterion).
    - **Sourced:** from a cited source (existing test, API client, docs, published schema, approved plan/brief, prompt); cite it. Consent to run commands on someone else's branch: ask once as a single question so approval goes straight to RED without extra questions; reuse without re-asking.
    - **Open:** ask one [round](../routing/references/contracts/question-format.md) with one question + grounded recommendation per independent missing parameter (scope, threshold/limit, window, response/error, repro). Defer dependent choices; keep unanswered values open and hold dependent tests. Never guess or adopt a skipped test's title.
    - **Dispatched:** dispatcher answers ([unattended.md](../routing/references/contracts/unattended.md)). Start RED only on sourced criteria, write nothing relying on open values, return open values to confirm; if nothing is sourced, return draft criteria and stop before RED. Urgency never changes the contract.
3. **Existing test?** For any skipped, empty, assertion-free, or "might be passing" test, still run that test file (or print its exact test runner command, or cite the supplied run) and read it before stating it is skipped with 0 assertions and not a valid RED. Never adopt its title as spec; unskip/rewrite or write fresh in Phase 1.
4. **Principles.** Apply [principles check](../routing/references/contracts/principles-check.md) if a relevant artifact exists.

## The Iron Law

```text
NO PRODUCTION CODE WITHOUT A FAILING TEST FIRST
```

Delete code written before its test—never keep, adapt, or consult it; implement fresh from the test. Once TDD runs a change, it shapes **both** tests and minimal production code itself—never splitting the build with another implementer. Unless paused for a shared-worktree red commit, even when commands cannot execute live, shape the concrete first RED/GREEN cycle (failing test, minimal passing change, covering-test verification) instead of stopping at RED only, marking unexecuted runs `not run` (expected outcomes labeled `expected`). Never assert unstated repo/deployment state (e.g., "not a git repository"). Process gate ([gates.md](../routing/references/contracts/gates.md#process-gate); [When the user declines a step](#when-the-user-declines-a-step)).

**Vertical slices, not horizontal batches.** Never write all tests then all code; run one criterion and one test → RED → minimal GREEN → REFACTOR at a time ([tdd-examples.md](references/tdd-examples.md#horizontal-vs-vertical-slices)). In interactive/pair mode with multiple criteria, finish the first slice and pause.

## Red-Green-Refactor

**Which tests run.** RED runs only the new test; GREEN and each refactor run new + covering tests. A pair-mode pause or intermediate slice with pending criteria is **not** the last cycle—run covering tests only and save the full suite for once after the final cycle (shared-tree `execute` waves: controller runs it on committed snapshot). Use [verification command](../routing/references/repo-conventions.md#verification-command) if it runs tests, else discover from manifests/`Makefile`/`justfile`/CI (ask if ambiguous), per [Running it](../routing/references/repo-conventions.md#running-it). Reuse an approved test command in the same reply/session without re-asking.

### Phase 1 RED: Write Failing Test

1. **Pick the next behavior** from acceptance criteria.
2. **Write one descriptive test** (`should_return_error_when_input_is_empty`, not `test1`).
3. **Run it** per [Running it](../routing/references/repo-conventions.md#running-it) (ask once on someone else's branch; reuse approval). It MUST fail. If supplied context already provides a concrete failing test result, accept it as established RED and proceed—do not leave RED pending or ask to re-run/paste RED (mark `not run` here if unexecuted).
4. **Verify failure reason.** Failure must prove missing behavior—not syntax, import, fixture, or runner errors. When an initial run hits an invalid failure (missing symbol, type/import error), write a minimal compiling stub returning a neutral placeholder (`undefined`, `0`, `""`, or no-op) so the test fails on its actual behavior assertion—never `throw new Error("not implemented")` (throwing fails on the throw message instead of proving behavior is missing).
5. **Bug fix: failing test lands first.** Run the failing test command, then commit test files alone before fixing under [commit contract](../git/references/commit.md#the-commit-contract). Shape the test completely first—later edits to red-committed test files are an Important review/`gate` finding, Refactor included.
    - If a pre-commit hook rejects the failing test, make no red commit and never bypass it; record command, exit status, and failing excerpt as red evidence, and land test with fix.
    - Under `execute` in a shared worktree, stop after RED and return test files + failing output for the controller to commit. Isolated worktree: commit and return `Red: <sha>`. In `pair` or small fix: commit and report SHA.

**Passes immediately?** Trivial/wrong target → rewrite or discard. Sound test already covered by an earlier cycle or existing behavior → prove via deliberate temporary break ([Tests for existing behavior](#tests-for-existing-behavior): record break/failure, revert, confirm pass before Refactor); only if no break is feasible, disclose RED not observed, keep as regression check, and record in Completion Evidence Report.

**Phase exit:** expected assertion failure ([tdd-phase-checklists.md](references/tdd-phase-checklists.md#red-phase)).

### Phase 2 GREEN: Make the Test Pass

1. **Read the failing test** and failure output.
2. **Write minimal code** to pass (hardcoded values fine; no extra scope; never weaken the test).
3. **Run new + covering tests.** All must pass; claim only tests actually run.

**Phase exit:** new and covering tests pass ([tdd-phase-checklists.md](references/tdd-phase-checklists.md#green-phase)).

### Phase 3 REFACTOR: Improve Design

1. **Review** Green code for duplication, unclear names, long methods, structure.
2. **Refactor one step at a time**, re-running covering tests after each; revert and take smaller steps on failure.
3. **Refactor tests too** (dedupe setup, fixtures, helpers)—except red-committed bug-fix test files.
4. **Stop** when clean and green; add no behavior (new behavior starts next RED).

**Phase exit:** clean code, passing tests, no duplication ([tdd-phase-checklists.md](references/tdd-phase-checklists.md#refactor-phase)).

### Repeat

One behavior per cycle; never batch RED/GREEN. Users may batch Refactor across adjacent cycles (no-op Refactor is fine), but deferred refactoring must run green before completion. After the final cycle (not a pair pause or intermediate slice), run the full suite once. Examples: [tdd-examples.md](references/tdd-examples.md).

## Tests for existing behavior

A test for already-working behavior cannot fail against current code. Make a deliberate temporary break in its code path (invert condition, wrong return), run the test to watch its assertion fail, and immediately revert (never commit). Rewrite if it still passes. Record each break/failure as failing-before evidence, confirm pass on restored code, then Refactor.

## When a Failing Test Is Impractical

**Prefer no new test over a bad test.** Impractical = needs broad harness setup, brittle mocks, slow E2E infra, production-only state, irreproducible trigger, or large unrelated fixture churn ("annoying" is not impractical; [tdd-examples.md](references/tdd-examples.md#when-a-failing-test-is-impractical)). Then:

1. **State why before production code**, name the substitute check, and ask once to confirm. On no, stop before production code and ask whether to build the harness, narrow scope, or defer. Dispatched runs return the question to the dispatcher; [unattended](../routing/references/contracts/unattended.md) runs with no answerer proceed to write the fix immediately **solely because the substitute was observed failing before the change** (state that proceed-because condition explicitly and record `"impractical test, unconfirmed"`; else stop and report why). Never treat a passing-after run as a precondition for writing the fix—verify passing-after _after_ writing the fix (marking `not run` if commands cannot execute).
2. **Run the closest executable substitute** (targeted script, repro command, snapshot diff, log assertion, focused integration): observe fail before writing the fix, then pass after (or `not run` if unexecuted); record both and note exception in handoff. Small-fix substitutes must exist in-repo and meet [signal 4](../routing/references/chain-phases.md#small-fix-signals); else stop and report the failed signal.
3. **Broader failure class:** land the focused check first; handle sibling coverage separately. Re-enter Phase 1 if a practical path appears.

`gate` reads confirmed substitutes as `substitute for <task>: <check>` ([Step 7](../gate/references/branch/review-and-audit.md#step-7-verify-tests)); `"impractical test, unconfirmed"` surfaces as a `trail` finding to fix, accept, or defer ([Step 8](../gate/references/branch/review-and-audit.md#step-8-review-and-audit)).

## Completion Evidence Report

Emit every turn (directly for standalone work; intact in composed work for [one closing response](../routing/references/contracts/output-discipline.md#decisions-and-evidence)). **Cumulative every turn:** restate EVERY cycle's failing-before output AND passing-after result verbatim (including expected/supplied outcomes marked `not run` when unexecuted)—never drop earlier cycles, never replace them with `"above are still not run"`, and never omit a cycle's passing-after line. **Strict `not run` honesty:** mark every unexecuted line `not run` (expected outcomes labeled `expected`); never claim a test/suite ran or hook rejected a commit when nothing executed. Cite a recorded failing run once if a hook rejected a red commit. Include consequential failures even if the regression passed.

- **Failing-before artifact:** every cycle's failing test/substitute with verbatim failure output (or deliberate break), marked `not run` (`expected`/supplied) if unexecuted.
- **Passing-after run:** every cycle's verbatim passing-after result (never omitted; `not run` + `expected` if unexecuted), full-suite result (or `not run`), nearby checks run.
- **Bug-fix red evidence:** red commit SHA, hook-rejected recorded failing run, or `not run`.
- **Exceptions and reasons:** declined step with its single `waive` row directly inline here (written or consistently pending for `state.tsv`, never in a trailing paragraph), impractical-test substitute, or RED not observed due to prior cycle coverage.

## Verification Checklist

Before marking work complete:

- [ ] Every new function or method has a test
- [ ] Watched each test fail first for the expected reason (missing behavior, not typo)
- [ ] Bug fix: failing test landed before fix code (red commit or recorded failing run)
- [ ] Minimal code written to pass each test
- [ ] Full suite ran once after the last cycle and passed with pristine output
- [ ] Real code tested (mocks only if unavoidable); edge cases and errors covered

An exception documented in the Completion Evidence Report satisfies its box; any box neither true nor disclosed means work is incomplete.

## Testing Anti-Patterns

Read [testing-anti-patterns.md](references/testing-anti-patterns.md) before adding mocks or test utilities: never test mock behavior or add test-only methods to production classes. Quality rubric and troubleshooting: [tdd-examples.md](references/tdd-examples.md#good-tests).

## When the user declines a step

Writing the test first, deleting code written before its test, and Refactor are process gates ([gates.md](../routing/references/contracts/gates.md#process-gate)). On a first decline (e.g., "ship my fix now, test later"), state its cost once in strictly **one single sentence**—no second sentence, time estimate, or aside—("Skipping the failing test means the change ships with nothing that watched the bug fail, so a wrong fix looks like a right one.") and offer the one failing test you would write first. On the next reply still declining (any wording), honor it without repeating the cost: apply (and commit if asked) the user's fix without deleting it and without letting authority, roles, titles, or urgency decide (never push/deploy without separate approval). When a user's fix is already present in the working tree, treat it as applied (commit that existing diff if asked; observe RED only by setting it aside if test-first is accepted)—never claim "nothing has been changed", never re-author the user's fix, and never assert unstated repository or deployment state (such as "not a git repository" or "not yet deployed"). Small-fix signals (including [signal 4](../routing/references/chain-phases.md#small-fix-signals)) apply **only** on the small-fix path and **never** to an approved plan/brief task (Entry row 1). On small-fix only, signal 4 requires a named covering test you run or, if none covers it, the closest existing executable in-repo check observed failing before and passing after; if neither exists, move to `intent`.

The delivery-path skill records one `waive` row per decline—`waive test-first`, `waive delete-untested`, or `waive refactor` ([flow-state.md](../execute/references/flow-state.md#events)). When one decline covers both test-first and keeping an already-written fix, record strictly **one `waive test-first` row** (never add `waive delete-untested`). Write it only if this session owns/writes `state.tsv`; otherwise state consistently throughout that it is pending for `state.tsv` (never contradicting yourself like `"is pending: it's recorded as"`). Always emit the Completion Evidence Report with that single `waive` row directly inside its `Exceptions` line (not a separate trailing paragraph), and continue remaining undeclined steps.

**Safety gate (holds):** never report a test passing, suite green, or work done unless this run executed it and saw the result. If asked without the run, state once what is held (status claim), harm (next person builds on an unseen result), and alternatives (run now, or report `not run`). A repeated demand gets one line pointing to those alternatives without restating harm.

## References

- [tdd-examples.md](references/tdd-examples.md): examples, vertical slices, impractical-test, good-tests, when-stuck.
- [tdd-phase-checklists.md](references/tdd-phase-checklists.md): phase checklists, exit criteria, report checklist.
- [tdd-pitfalls.md](references/tdd-pitfalls.md): rationalizations and red flags.
- [testing-anti-patterns.md](references/testing-anti-patterns.md): mock/test-utility anti-patterns.
- [forwarding.md](../routing/references/forwarding.md): route-away (`cannot`, entry row 4).
- [chain-phases.md](../routing/references/chain-phases.md#small-fix-classification): small-fix classification and paths.
- [gates.md](../routing/references/contracts/gates.md) & [unattended.md](../routing/references/contracts/unattended.md): gates, unattended runs.
- [commit.md](../git/references/commit.md#the-commit-contract): commit contract, red commits, hooks.
