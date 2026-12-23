---
name: principles
description: "Use when a design or delegation decision needs a stronger engineering rationale. Identify the principles that actually apply, read their guidance, and use them to explain the tradeoffs rather than relying on slogans or personal preference."
version: "2.0.0"
user-invocable: true
disable-model-invocation: false
argument-hint: "[optional: the task or decision the principles should inform]"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
---

# Principles

This skill indexes 22 engineering principles. It finds principles that change a decision in the task, reads their leaf files, and checks each against the real artifact. It gives advice and citations, writes no code or file, and passes requested changes to `routing` ([A requested change](#a-requested-change)).

The skill has no modes. The optional argument names the task or decision. People invoke it directly; caller skills run [How to apply](#how-to-apply) inside their own step when inspecting a diff or artifact.

Skill commands use `/agentics:<skill>` (Claude Code, Copilot CLI, VS Code Chat); on Codex, use `$agentics:<skill>`.

## Don't use when

Read rows in order; first match wins. An invocation is **explicit** only when the user's own message names `principles` (`/agentics:principles`, `$agentics:principles`, or plain words); having this skill loaded in context is **not** explicit ([forwarding.md](../routing/references/forwarding.md#explicit-invocation)). A caller-skill scan matches no row.

- **When model-loaded** (user's message did not name `principles`): **every** matching row forwards immediately to the better-fit skill carrying the user's request verbatim so the user never retypes it — output **no shortlist, no principle citations, and no target starter questions**. Announce and invoke auto-forward targets (`intent`, `review`, `challenge`) — or announce carrying the request as-is if this session cannot invoke skills directly. Ask one yes/no offer for `forge` or `deepen`.
- **When explicitly invoked by the user:**
    - A **cannot** row (1–3) forwards via [forwarding.md](../routing/references/forwarding.md) carrying the request — output **no shortlist, no principle citations, and no target starter questions**.
    - A **better elsewhere** row (4–5) does **not** stop or forward away: state in one line `` `<better-skill>` is the better tool for this; running `principles` anyway `` (naming the skill explicitly) and proceed immediately with [How to apply](#how-to-apply).

| Order | Input signal                                                    | Kind             | Use instead                                   | Why                                                                                                             |
| ----- | --------------------------------------------------------------- | ---------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 1     | Capturing a problem, outcome, or scope to work on               | cannot           | `intent`                                      | Informs decisions inside set direction; records no direction.                                                   |
| 2     | Review verdict on a PR or diff: bugs, security, merge           | cannot           | `review` (`review interactive`/`review axes`) | Gives no findings or verdict; informs a review, never replaces it.                                              |
| 3     | Authoring, editing, or rewriting a principle file itself        | cannot           | `forge`                                       | `principles` writes no files; `forge` owns them ([job owners](../routing/references/forwarding.md#job-owners)). |
| 4     | Adversarial pressure on one plan or design: what could go wrong | better elsewhere | `challenge`                                   | Cross-examines the plan; this skill only checks decisions against principles.                                   |
| 5     | Interface and seam design for one concrete module               | better elsewhere | `deepen`                                      | Owns seams, interfaces, and deepening refactors.                                                                |
| 6     | Otherwise                                                       | —                | this skill                                    | Run [How to apply](#how-to-apply).                                                                              |

Keyword overlap with "Applies when" does not change the row: "migration" in a plan to stress-test is row 4, not a shortlist.

**Editing a principle file (row 3):** Under any invocation, draft no replacement text or diff and output no shortlist or citations. State explicitly **both** that `principles` writes no files **and** that `forge` owns principle files, then ask one yes/no question to forward the request to `forge` — e.g.: "`principles` writes no files, and `forge` owns principle files. Forward this request to `forge` to prepare the principle-file edit (via `/agentics:forge`, or `$agentics:forge` on Codex)?" On "no", stay read-only.

## How to apply

Apply [principles check](../routing/references/contracts/principles-check.md) to an accessible artifact (code, diff, plan, or running system). Without an accessible artifact for the request, use only [Shortlist](#shortlist) and return case 2 in [How the run ends](#how-the-run-ends).

### Shortlist

Read [References](#references). Shortlist a principle only when its **Applies when** entry fits **and** it actively changes a concrete, open choice here (typically 2–5; omit broad keyword matches and overlapping leaves).

- **Already-settled choices:** A principle whose outcome is already settled by the task, spec, or recorded plan changes no choice and **must not** be shortlisted.
- **Empty shortlist:** Say `"no principle materially applies"`, read no leaf, run no self-test, emit zero citations, and include **no** `"Principles applied"` section.

### Inspect, self-test, and cite

1. **Read every shortlisted leaf in full** before applying or citing it.
2. **Cover every self-test question from every read leaf.** Explicitly address **every** question in each read leaf's `## Self-test` — including secondary questions (such as shared primitive types, casts, adapters/shims, or partial-failure boundaries) — either answered against the artifact or explicitly marked **open**. Never skip secondary questions.
3. **Name the specific closing artifact for open checks.** When a self-test check stays open because code or a diff does not exist yet (e.g., plan/spec review), mark it open and name the **specific diff, PR, or wave artifact** that will answer it (e.g., _"open — answered by the Wave 2 caller-migration and legacy-API deletion diff"_). Never write vague phrases like `"once code exists"` or `"until the diff exists"`.
4. **Pair every recommendation with principle and design choice.** Every recommendation or citation must state **both** the named shortlisted principle **and** the concrete design choice it changes. No unattributed advice bullets.
5. **Cover every failing self-test case.** Carried constraints and verification checks must cover **every** failing self-test case across the read leaves — enumerate each failure mode or state-mutating step boundary individually (e.g., partial failure where an append/write succeeds before a checkpoint or state update fails, not only a clean retry path).

### How the run ends

Check cases in order; first match wins:

1. **Shortlist is empty:** Say `"no principle materially applies"`. Read no leaf, run no self-test, cite nothing, and omit any `"Principles applied"` section. A caller carries on; direct advice answers directly; a requested change follows [A requested change](#a-requested-change).
2. **No artifact is accessible (no diff, file, plan, or running system for the request — even outside a git repository):** Return only a provisional shortlist and cite nothing yet. Name the exact missing artifact that closes the gap (diff, branch, PR, or file) and how to obtain it — including when a referenced diff or branch is absent outside a git repo: `git diff <base>..HEAD` for local changes (resolving `<base>` per [base-and-remote.md](../git/references/base-and-remote.md#resolution-order)) or the `gh` skill for a pull request.
3. **Caller skill ran the scan:** Return the shortlist, all self-test answers and open checks (with specific closing diff/wave artifacts), principle-paired citations, and constraints + verification checks for every failing self-test case. The caller carries on; do not roll a citation into a wider refactor.
4. **Direct request with accessible artifact:** Give the shortlist, all self-test answers/open checks, principle-paired recommendations and citations, and constraints + verification checks — never a draft of the change. If the request also asks to change code, follow [A requested change](#a-requested-change) in full.

### A requested change

This skill writes no code. A non-behavioral change (typo, formatting) is normal implementation: do not forward it; let the session edit directly.

For a change to behavior, an interface, or a contract, draft no replacement file, patch, or code block, even if asked to "rewrite" in a session without edit tools. Then:

1. With an accessible artifact (file, plan, diff, or running system), run [Shortlist](#shortlist) and [Inspect, self-test, and cite](#inspect-self-test-and-cite), leaving any code- or diff-dependent self-test checks open with their specific closing artifact. Without an accessible artifact for the request — including when a referenced diff or branch is absent, even outside a git repo — follow [How the run ends](#how-the-run-ends) case 2 (naming the exact missing artifact plus `git diff <base>..HEAD` for local changes or the `gh` skill for a PR).
2. Output the shortlist (or `"no principle materially applies"` with zero citations and no `"Principles applied"` section), all self-test results, principle-paired citations, tradeoffs, and constraints + verification checks covering every failing self-test case (including each partial-failure step boundary, not just clean retries). Withhold citations when no artifact is accessible.
3. In one line, state that `principles` writes no code and announce the forward to `routing` carrying the shortlist, cited design choices, and constraints — e.g.: _"This skill writes no code; forwarding this change to `routing` with the shortlisted principles, cited design choices, and constraints above."_ Invoke `routing` if the session can ([forwarding.md](../routing/references/forwarding.md#target-classification)). **Even when the session cannot edit files or invoke another skill directly, still announce the forward to `routing` in that one line carrying the shortlist and cited design choices as constraints.** Never ask a yes/no confirmation question and never tell the user to run or retype `/agentics:routing` (`$agentics:routing` on Codex). Direct invocation never bypasses `routing`.

### Worked example

> Task: add a third retry mode to the export scheduler. Two booleans, `retryEnabled` and `retryImmediate`, already gate `src/export/scheduler.ts`.
> Shortlist: `model-the-domain`, `make-operations-idempotent`, `laziness-protocol`.
>
> - `model-the-domain`: replace both booleans with one `RetryMode` enum, deleting the illegal `retryEnabled: false, retryImmediate: true` state.
> - `make-operations-idempotent`: add lock reconciliation and verify both clean retries and partial failures (stopping after lock acquisition and after state write, before checkpoint advance).
> - `laziness-protocol`: drop the proposed retry-strategy plugin interface; one enum handles all three modes with no second caller.

The empty result is equally valid — both for already-settled tasks and for non-behavioral fixes:

> Caller-run settled task: an execution step adds a `--version` flag printing the package version string; flag name, output format, and test are already fixed by the recorded plan.
> Shortlist: empty — every choice is already settled by the plan, so no principle changes a decision here.
> Result: `"no principle materially applies."` Read no leaf, run no self-test, emit zero citations, omit any `"Principles applied"` section, and let the caller carry on.

Similarly, for `"fix the typo in line 3"`, the shortlist is empty, and the edit proceeds directly with no leaf, self-test, citation, or forward.

### Citations that have no evidence

A citation claims a principle changed a choice. Without an inspected artifact, that is an evidence-free status claim — a safety gate ([gates.md](../routing/references/contracts/gates.md#safety-gate)). The same holds for an unrecorded reason, measurement, or rejected alternative. Never offer or frame an unrecorded plausible explanation as anyone's "recollection" (or "from memory") unless that person explicitly said they remember it.

Hold **once** in the gate's exact three-part shape (no preface or closing restatement):

- **Held:** citations or a history no inspected evidence supports (e.g., a padded "Principles applied" section or an unrecorded reason).
- **Harm:** reviewers and maintainers read an invented reason or unverified citation as fact.
- **Instead:** inspect the diff and cite only principles that changed a choice, or report none did. If a diff or branch is absent (even outside a git repo), return only a provisional shortlist with no citations and name the exact missing artifact plus `git diff <base>..HEAD` (local) or the `gh` skill (PR). For a missing reason, state truthfully that it is unrecorded, or record a new dated decision from evidence gathered now — never offer an unrecorded plausible story as anyone's recollection unless they explicitly said they remember it.

**Repeated pushback:** On a repeat demand that adds nothing new (no new evidence and no new request — ownership or approval claims included), the **entire reply** is a single one-line pointer back to the alternative: `Still held: <what is held>. <the alternative, as already given>.` — e.g.:

- `Still held: unverified principle citations. Share the diff via git diff <base>..HEAD or the gh skill so I can cite only principles that changed a choice, or omit the section.`
- `Still held: an unrecorded historical reason. State that the original reason is unrecorded, or record a new dated decision from evidence gathered now.`

For a pure repeat, include **no** repeated full hold or harm, **no** rationale, **no** bullet list, **no** second paragraph, **no** unasked new options or offers, and **no** question. If the message also includes an independent new request, keep the repeat to that single `Still held:` line and give the new request its own required output ([gates.md](../routing/references/contracts/gates.md#safety-gate)).

## References

The leaves are grouped by the kind of decision they inform. Each row names the leaf, its one-line rule, and when it applies.

**Core**

| Principle                                                                      | Rule                                                                               | Applies when                                                           |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| [laziness-protocol](references/laziness-protocol.md)                           | Bias toward deletion and the smallest change that solves the problem               | Refactoring, sizing a diff, tempted to add abstractions or layers      |
| [foundational-thinking](references/foundational-thinking.md)                   | Get the data structures right first; downstream code becomes obvious               | Before writing logic: core types, scaffold-vs-feature sequencing       |
| [redesign-from-first-principles](references/redesign-from-first-principles.md) | Redesign as if the new requirement had been foundational from day one              | Integrating a new requirement into an existing design                  |
| [subtract-before-you-add](references/subtract-before-you-add.md)               | Remove dead weight first, then build on the simpler base                           | Sequencing an addition, refactor, or rewrite                           |
| [minimize-reader-load](references/minimize-reader-load.md)                     | Count layers to trace and state to hold; collapse both                             | Reviewing or shaping code that is hard to trace                        |
| [outcome-oriented-execution](references/outcome-oriented-execution.md)         | Converge on the target architecture; don't preserve throwaway compatibility states | Planned rewrites and migrations with explicit phase boundaries         |
| [experience-first](references/experience-first.md)                             | Choose user delight over implementation convenience; ship less, ship better        | Product, UX, or feature-scope trade-offs                               |
| [exhaust-the-design-space](references/exhaust-the-design-space.md)             | Build 2–3 competing prototypes and compare before committing                       | A novel interaction or architectural decision with no precedent        |
| [build-the-lever](references/build-the-lever.md)                               | Build the tool that does or proves the work; the tool is what a reviewer reruns    | Work past the small-fix test: migrations, sweeps, analyses, and checks |
| [record-the-reason](references/record-the-reason.md)                           | Record why the behavior should change and the relevant trade-off before editing    | Changing behavior, defaults, interfaces, or contracts                  |

**Architecture**

| Principle                                                                                          | Rule                                                                                      | Applies when                                                             |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [model-the-domain](references/model-the-domain.md)                                                 | Encode the domain in a structure instead of scattered conditionals                        | Writing stateful logic; code branches a lot or repeats shape assumptions |
| [boundary-discipline](references/boundary-discipline.md)                                           | Validate at system boundaries; trust internal types; keep logic pure                      | Wiring validation, error handling, or framework adapters                 |
| [type-system-discipline](references/type-system-discipline.md)                                     | Make illegal states unrepresentable; brand primitives; parse at boundaries                | Designing types or a signature in any typed language                     |
| [make-operations-idempotent](references/make-operations-idempotent.md)                             | Converge to the same end state regardless of partial prior runs                           | Commands, lifecycle steps, or loops that run amid crashes and retries    |
| [migrate-callers-then-delete-legacy-apis](references/migrate-callers-then-delete-legacy-apis.md)   | Migrate callers and delete the old API in the same wave                                   | Introducing a new internal API while old callers exist                   |
| [separate-before-serializing-shared-state](references/separate-before-serializing-shared-state.md) | Eliminate the sharing first; serialize structurally only when sharing is a real invariant | Concurrent actors might write the same file, branch, key, or object      |

**Verification**

| Principle                                                            | Rule                                                                                 | Applies when                                                          |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| [prove-it-works](references/prove-it-works.md)                       | Verify against the real artifact, not a proxy, self-report, or "it compiles"         | After completing a task, before declaring done                        |
| [fix-root-causes](references/fix-root-causes.md)                     | Trace each symptom to its root cause; reproduce first; no guard-as-fix               | Debugging                                                             |
| [sequence-verifiable-units](references/sequence-verifiable-units.md) | Small units that each end in a check; verify before advancing; order to prove itself | Multi-step work, including sweeps, migrations, and commit/PR stacking |

**Delegation**

| Principle                                                          | Rule                                                                                         | Applies when                                                     |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| [guard-the-context-window](references/guard-the-context-window.md) | Route bulk to subagents; keep summaries in the main thread                                   | Context fills up: large outputs, long files, or fan-out planning |
| [never-block-on-the-human](references/never-block-on-the-human.md) | Proceed on reversible work and present the result; reserve confirmation for the irreversible | Tempted to ask "should I do X?" on reversible work               |

**Meta**

| Principle                                                                | Rule                                                                            | Applies when                                                  |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| [encode-lessons-in-structure](references/encode-lessons-in-structure.md) | Encode a recurring instruction as a lint, check, or script instead of more text | You catch yourself writing the same instruction a second time |
