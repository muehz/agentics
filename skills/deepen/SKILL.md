---
name: deepen
description: "Use when changes keep spreading across modules, a module's seams feel wrong, a new module's interface needs shaping before it is written, or people use conflicting names for the same concept. Find the underlying design problem and propose refactors grounded in the code. It writes no code: applying a decided refactor is an ordinary change."
version: "3.1.0"
user-invocable: true
disable-model-invocation: false
argument-hint: "[codebase area, module being designed, or term to pin down]"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
---

# Deepen

Design **deep modules** (much behaviour behind a small interface) across the lifecycle: place seams and size interfaces while writing code, and refactor shallow modules into deep ones for testability and AI-navigability.

Deepen **proposes**. It writes no code, modules, or decision records, and never reports work as done, merged, or landed. Deliverables: a candidate list, settled-design summary, glossary entries, and decisions handed to `docs`.

Skill commands use `/agentics:<skill>` (Codex: `$agentics:<skill>`).

## When to use

- Designing a new module's seam, interface, and testability before code exists
- Rippling changes, unclear seams, tight coupling, hard-to-write tests, or growing mental overhead
- Conflicting domain terms, or a design decision needing ADR judgment

## Don't use when

Read rows top-down; first match wins. **Kind** governs explicit invocations ([forwarding.md](../routing/references/forwarding.md#explicit-invocation)): `cannot` forwards; `better elsewhere` is named in one line and the run continues here. When self-loaded, every row forwards.

| If the task is…                                          | Use this instead                     | Kind             | Why                                                                                          |
| -------------------------------------------------------- | ------------------------------------ | ---------------- | -------------------------------------------------------------------------------------------- |
| Applying a decided refactor: code, moving callers/files  | `routing` (ordinary mutating change) | cannot           | Deepen writes no code; `routing` picks the delivery path.                                    |
| Breaking approved work into ordered tasks                | `decompose`                          | cannot           | Deepen writes no task plan.                                                                  |
| Throwaway code to answer a question by running it        | `prototype`                          | cannot           | Prototypes learn fast and get deleted; deepen designs lasting code and runs nothing.         |
| A review of one pull request for bugs or security        | `review`                             | cannot           | Different scope and outcome.                                                                 |
| Open exploration of what to build (no module/area/term)  | `intent`                             | better elsewhere | Intent shapes direction. Explicit: treat as bare goal (area or scan).                        |
| Writing a decision record the user already wants written | `docs`                               | better elsewhere | `docs` writes records. Explicit: judge it; hand `docs` decision, reason, path (no ADR text). |

## Glossary

Use these terms consistently in every candidate, question, and summary: **module**, **interface**, **implementation**, **depth** (deep/shallow), **seam**, **adapter**, **leverage**, and **locality**. Never use "component," "service," "API," or "boundary" in that output (don't correct the user's words). Read [language.md](references/language.md) and [deepening.md](references/deepening.md#recognizing-shallow-modules) before designing or reviewing.

Domain language names good seams. Decision records hold decisions not to re-litigate.

## Process

Track [workflow steps](../routing/references/contracts/workflow-steps.md). Read the linked reference files for your path before producing outputs.

**Shared contracts.** Wrap every `❓`/`➡️` question round in a Markdown `>` blockquote (`> ❓ **Q<n>** - **<title>**: ...` with `> ➡️ ...`; [question format](../routing/references/contracts/question-format.md)). Gates use [gates.md](../routing/references/contracts/gates.md) classes; deepen has only process gates (name cost once; yield on the next declining reply, in any wording). Record any waiver strictly **inside the `## Settled design` block** (never in preamble text above the heading), or in a pause recap, as `Waived by the user: <what> — <reason or none given>` (ask for no reason). Steps named up front are authorized when their turn comes ([approval.md](../routing/references/contracts/approval.md#steps-named-up-front)). For [delegated choices](../routing/references/contracts/question-format.md#delegated-choices) ("pick one"), name and explore the recommended candidate without a waiver. Leave material commitments open; a pre-question "wherever"/"any is fine" answers nothing. In [unattended](../routing/references/contracts/unattended.md) runs, the dispatcher answers questions.

### 0. Preflight: pick the path

Read rows top-down; first match wins. The last row catches everything else.

| The request                                   | Path and next step                                                                                                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Matches a `## Don't use when` row             | Forward once ([forwarding.md](../routing/references/forwarding.md#target-classification); carry input, no starter Q). `prototype`: yes/no offer naming builds/runs. |
| Carries a recap from an earlier pause         | Resume at [Step 3](#3-grilling-loop); settled points stay settled, and grill every open point in `Open:`.                                                           |
| Trouble in a settled design / scrap request   | [The scrap trigger](#the-scrap-trigger) (from user, `execute`, or `diagnose`) judges whether trouble is a pattern.                                                  |
| Term, glossary clash, or ADR (no refactor)    | **Language path.** Skip Steps 1–2. Route glossary below; read Step 3 language/ADR refs; work [Step 3](#3-grilling-loop) side-effect rules only; never explore code. |
| New module, or seam sharpened while writing   | **Design-time path.** Skip Steps 1–2. Route glossary below + read relevant ADRs, then open [Step 3](#3-grilling-loop). Apply the deletion test _forward_.           |
| Code area, diff/change, or `diagnose` forward | **Refactor path.** Continue at [Step 1](#1-explore). For a diff or change, read the diff itself—not only its description—before judging it.                         |
| Named area missing or cannot be located       | Ask which module or directory to explore (blockquoted `❓`/`➡️` from wording or active area). Wait; never explore a guessed area.                                   |
| Bare goal with no area ("make this cleaner")  | Ask `❓ **Q1** - **Area**:` (name area vs scan repo) + `➡️` (process gate: unrequested code). On `"just pick one"`, take `➡️`, say which, start Step 1 same turn.   |

- **Context-map routing & truthful reads (all paths):** Inspect the context map ([repo-conventions.md](../routing/references/repo-conventions.md), [context-map.md](references/context-map.md)) and target file path **FIRST, before opening ANY `CONTEXT.md`/`GLOSSARY.md` glossary**. In a multi-context repo, read **ONLY the owning bounded context's glossary**—never open sibling contexts' glossaries (unless the topic explicitly straddles or compares contexts). Report honestly which glossaries were opened; **never claim "I read only X" if other glossaries were read**.
- **Bare-goal unreadable-source fallback:** When source files are unreadable or tools cannot inspect code (including right after `"just pick one"` or accepting the recommended area), say so once and present marked-`unverified` Step 2 candidates grounded **strictly in supplied facts** and any read glossary in **that same turn**—never ask the user to paste command output or code, and never invent unsupplied code facts.
- **Design-time first output:** Run the **deletion test forward** in one line (naming the complexity that would scatter across callers without this module), name one concrete **deep entry point** stating which of parsing, validation, and mapping it hides, show any live lookup passed via an injected **private internal seam** behind that one coherent entry point (never a contradictory sketch taking raw data and calling an uninjected private lookup), and list the testability triad as three items: accept dependencies, keep core logic pure returning a result, and a private internal seam (not a public port; "small interface" is not the third item). On refactor/scrap runs, run Step 1's principles check when inspecting code or a diff.

### 1. Explore

Read [deepening.md](references/deepening.md#exploration-friction-signals) and [language.md](references/language.md). Apply Step 0's context-map-first rule before opening any glossary, then read only the owning glossary and relevant ADRs. On a refactor covering existing code or a real diff (and at the scrap trigger), run [principles check](../routing/references/contracts/principles-check.md): read the principles index first, and read any shortlisted principle leaf **in full** before citing it or answering its self-test questions.

Dispatch one read-only [Standard](../routing/references/model-ladders.md) explorer via [surface dispatch](../routing/references/surface-dispatch.md) (starts no subagents). Attempt dispatch first; explore in-session only after a missing-tool error or refusal (a stated capability means it exists). If source files cannot be read directly, apply Step 0's unreadable-source fallback in **that same turn**. Explore organically for friction—bouncing across tiny modules, shallow wrappers, pure functions extracted without **locality**, leaky seams, or untestable interfaces.

Apply the **deletion test** ([language.md](references/language.md)) to each suspect: if deleting it makes its complexity vanish, it is a pass-through candidate; if complexity reappears across callers, it is already deep and not a candidate, however large.

### 2. Present candidates

**No candidates?** If no suspect failed the deletion test, say plainly: _"this area doesn't show shallow-module friction right now."_ Don't manufacture a marginal candidate; offer a different area and stop unless the user names one.

Otherwise, present a numbered list of deepening opportunities, each with **Files**, **Problem**, **Solution** (plain English), and **Benefits** (locality, leverage, testability). In that prose, use the owning context's **canonical glossary terms** (not only code identifiers) and explicitly use **module**, **interface**, **seam**, and **depth** (`shallow`/`deep`, never "service" or "component").

**Decision-record conflicts.** Surface a candidate contradicting an ADR only when concrete recurring friction warrants a revisit; place the ADR-conflict marker cleanly inside the candidate entry without hedging (e.g., _"Contradicts ADR-0007; worth reopening because <recurring friction>."_). Don't list every forbidden refactor.

End the initial candidate-list turn (including in read-only sessions) **strictly** at the blockquoted `❓`/`➡️` candidate selection prompt: include **zero** module-shape proposals, **zero** entry-point, interface, or seam sketches (even in Solution or beside the question), and **zero** edit or implementation plans before the user picks.

**Candidate pick (process gate).** If the user skips it ("just tell me the fix"), name cost once: the first interface that comes to mind gets locked in without comparison, and the user gives up choice. On the next skip, take the recommended candidate, say which, record `Waived by the user: Candidate pick — <reason or none given>` inside `## Settled design`, and continue at Step 3 same turn.

When the user replies naming a candidate by number (e.g., `"1."` or `"1"`), subject, or direction (even while continuing into a term or design point), treat it as an **immediate confirmed pick**, not a skip—never re-ask which candidate they want. In that **same turn**, state the pick, note any user-supplied direction for the summary, and move directly into **Step 3 grilling AND dependency classification** (identifying true external dependencies behind a private injected seam with a test mock), alongside any glossary question; **on the refactor path, never write or propose writing glossary files before asking permission**.

### 3. Grilling loop

Once a candidate is picked (or on the design-time path), grill constraints, dependencies, module shape, what sits behind the seam, and surviving tests. Read [language.md](references/language.md) and [deepening.md](references/deepening.md) first; apply Designing-for-testability (accept dependencies, pure core returning a result, injected private internal seam behind one coherent entry point). A missing source file never defers grilling. The **language path** carries no design tree: apply only the side-effect rules below and its done rule.

- **Classify each dependency** ([deepening.md](references/deepening.md)), stating its explicit category label (`in-process`, `local-substitutable`, `remote-but-owned`, or `true-external`) for every seam and adapter strategy, including a third-party client built inside a method and the seam where a third party's data enters (behind a private injected seam with a test mock).
- **Recommend, then follow the user.** Principles in [language.md](references/language.md) (including one-adapter = hypothetical seam) are recommendations. Against a single-adapter port, state once that a port with one real adapter is a **hypothetical seam whose cost is paid on every read** (not a runtime cost), and **extracting it when a second real adapter exists is cheap**; name forecasts plainly (planned is not existing), end that turn with the recommendation, and design the port only in a later reply if still chosen—then record **`against the recommendation`** inside `## Settled design` without restating cost.

**Side effects.** Record each as its decision settles, not in a batch at the end:

- **Glossary writes.** Read [context-format.md](references/context-format.md) and [language.md](references/language.md); target the owning context's glossary (root `CONTEXT.md` only when none resolves). Reconcile against existing entries for the same concept so one canonical name remains, moving retired aliases to `_Avoid_` with **zero mutual `_Avoid_` bans between legitimately distinct sibling terms** (never ban A in B's entry while banning B in A's). On the **language path**, `"pin down"`, `"define"`, and `"what does X mean"` on an undefined/unsourced term request a record: in that **same turn** with **no permission ask**, write a concrete one-sentence `(draft — to confirm)` entry alongside any sharpening question (grounded in the user's literal wording and any inspected glossary, or code only if read; **never invent candidate meanings**, withhold the draft, or use angle-bracket placeholders). If `meaning pending:` is used (`<Term> — (draft — to confirm) meaning pending: <user's question/context>`), **name ONLY sources actually inspected (never cite `"code"` on a language-only turn where code was not read)**, and recommend grounding in a concrete scenario or inspected source. Outside the language path (refactor or design-time), **never write or propose writing glossary files before asking permission** once on the first settled term (path + creation; yes covers the run). Never silently write an overloaded relationship or conflict before the user answers; **when the user resolves an overloaded/ambiguous term on a follow-up turn, deliver the exact final entry text (or exact diff/replacement snippet if read-only) immediately BEFORE any follow-up question** (`(draft — to confirm)` if unsourced). **Never claim `"Recorded"` or `"Updated"` unless a file was actually written.**
- **Sharpen fuzzy terms.** Don't accept the first word offered. Challenge one domain noun used for two distinct concepts (e.g., `"invoice"` for both a customer-facing document and a retry/delivery attempt) **first in that turn** with a blockquoted `❓`/`➡️` split question proposing distinct names **before attaching any field, design question, or glossary relationship**; for a glossary conflict, ask a blockquoted `❓`/`➡️` question recommending consistency and surfacing code/user contradictions ([grilling examples](references/deepening.md#grilling-examples)).
- **Decision records.** Read [adr-format.md](references/adr-format.md); judge against its three-part test and hand passing ones to `docs` (`docs` never requires deepen first). Resolve the existing ADR dir via [repo-conventions.md](../routing/references/repo-conventions.md) first—never create duplicate `docs/adr/` when an existing dir like `docs/decisions/` exists. Hand `docs` **only** decision, reason, and resolved path (`<resolved-dir>/NNNN-<slug>.md`)—never draft, quote, or show ADR body text inside deepen, even as a simulation. When asked whether a decision warrants an ADR, give a **single one-line verdict** (no multi-line per-criterion checklist) and state the cost of logging obvious decisions (**a log of obvious decisions hides the surprising ones**). Offer a record only when passing (e.g., load-bearing rejection): _"Record this as an ADR so future architecture reviews don't re-suggest it? (via `/agentics:docs build`)"_. When asked for records directly (including language path), give a single one-line verdict and **hand every requested record to `docs` (`build` mode) at the resolved dir immediately that turn** (carry stated reason, or `reason: to confirm` only if unstated anywhere). Never hold handoff over doubts, failing test, or glossary overlap—put any failing-test cost (`a log of obvious decisions hides the surprising ones`, never the opposite) or doubt **after the handoff as a one-line non-blocking note**.
- **Design it twice.** Read [interface-design.md](references/interface-design.md), [approach-exploration.md](references/approach-exploration.md), and [design-red-flags.md](references/design-red-flags.md). Before settling any non-trivial interface (2+ callers, or expensive to change: public interface, persisted format, published schema), announce/update [total](../routing/references/surface-dispatch.md#concurrency-and-overlap) for **2–4 Deep designers** + any explorer, and dispatch in parallel right after the first grilling answer or stated assumptions with distinct constraints for **2–4 structurally distinct whole-shape designs** (never falsely claim no subagent tool exists when dispatch is stated). When stated subagent dispatch **cannot actually execute** in the session (e.g., read-only or single-agent tool environment, or after a missing-tool error/refusal), **do not stop after printing designer briefs**: in that **same turn**, write the 2–4 distinct designer briefs **AND** follow them with concrete design drafts explicitly labeled **`self-read (not independent)`** ([fallback](../routing/references/surface-dispatch.md#any-other-surface-generic-fallback)), a verdict for each design red flag, a depth comparison across the designs, and a provisional recommendation. Screen every design against all four flags (one verdict per flag per design) and compare survivors on depth before presenting the settled design (or record excluded alternative if one survives); user-chosen ports take the same test. **Process gate:** if declined, name cost once; on next decline, settle single shape and record `Waived by the user: Design it twice — <reason or none given>` inside `## Settled design`.

**Request to pause early?** ("let's pick this up tomorrow") is a pause, not a skip. Print a recap with **Settled**, **Open**, and **Recorded** (only glossary files actually written and records handed to `docs`), plus any waivers. State plainly: design not finalized, nothing to planning, recorded items stay as-is, and `/agentics:deepen` with this recap resumes grilling. Write no file unless asked.

**Done when** all hold:

1. Module shape, what sits behind the seam, and surviving tests are settled, and design-it-twice (or recorded waiver) has run for any non-trivial interface.
2. Side effects above are recorded.
3. You wrote the concrete [settled-design summary](references/deepening.md#settled-design-summary) under `## Settled design` from every settled decision, placing **strictly inside `## Settled design`** (never in preamble text above the heading or only in Diagnosis): interface, seam, adapters, surviving tests, every alternative weighed, any `"against the recommendation"` override, any `Waived by the user: <what> — <reason or none given>` line, any scrapped shape + reason, and records handed to `docs`; mark only remaining unknowns open and never omit interface, seam, adapters, or tests. Even when the user declares the design settled/done, still emit this summary (marking unrun design-it-twice open/waived) and apply the planning rule below.

Carry planning decisions across handoffs and resumes. On “no”, end with the summary. On prior request or “yes”, announce and run `/agentics:decompose` with the summary as inline requirements (`derived-from: none`). Only if undecided, ask one yes/no question ending with `(/agentics:decompose)` — _"Turn this design into a task plan (/agentics:decompose)?"_ — and stop; never plan before the answer. Planning grants no execution. For more candidates, loop to Step 2.

**Language-path done when** requested language work is completed (settled glossary terms written—or exact snippet delivered if read-only—and qualifying/requested decisions handed to `docs`). No module design or planning question applies.

### The scrap trigger

A settled design can still be wrong; the signal is a **pattern of friction, not single hard cases**. When implementation (`execute`, or reported back) repeatedly hits the same shape of trouble—repeated workarounds across callers, multiple special-case edge branches, type escape hatches, callers knowing internals, or 2+ similar deviations (full tells and checklist in [deepening.md](references/deepening.md#the-scrap-trigger))—the design is the problem. Add no more fixes.

If code is available, spot-check callers and types before declaring "no pattern". If still no pattern (a few edge cases or inherent data complexity), say so, name what would show one, and end. When the trigger fires: re-explore built code (Step 1), redesign with implementation lessons as day-one constraints, show the subtraction against the scrapped design (entry points and fields counted), and run the full Step 3 design-it-twice comparison across 2+ structurally distinct smaller shapes (four red flags each, depth comparison). Put scrapped shape, reason, overrides, and waivers **strictly inside `## Settled design`**; a load-bearing rejection may merit an ADR.

## References

- [language.md](references/language.md), [deepening.md](references/deepening.md), [interface-design.md](references/interface-design.md), [design-red-flags.md](references/design-red-flags.md), [approach-exploration.md](references/approach-exploration.md), [context-format.md](references/context-format.md), [context-map.md](references/context-map.md), [adr-format.md](references/adr-format.md)
