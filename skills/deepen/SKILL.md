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

Design **deep modules** (much behaviour behind a small interface): place seams while writing code, and refactor shallow modules into deep ones for testability and AI-navigability. Deepen **proposes**—it writes no code, modules, or decision records, and never reports work as done, merged, or landed. Deliverables: candidate list, settled-design summary, glossary entries, and decisions handed to `docs`. Skill commands: `/agentics:<skill>` (Codex: `$agentics:<skill>`).

## When to use

- Shaping a new module's seam, interface, and testability before code exists
- Rippling changes, unclear seams, tight coupling, hard-to-write tests, or growing overhead
- Conflicting domain terms, or a design decision needing ADR judgment

## Don't use when

Read rows top-down; first match wins. **Kind** governs explicit invocations ([forwarding.md](../routing/references/forwarding.md#explicit-invocation)): `cannot` forwards; `better elsewhere` is named in one line and runs here. When self-loaded, every row forwards.

| If the task is…                                    | Use instead | Kind             | Why                                                                    |
| -------------------------------------------------- | ----------- | ---------------- | ---------------------------------------------------------------------- |
| Applying a decided refactor/design (code, callers) | `routing`   | cannot           | Deepen writes no code; `routing` picks the delivery path.              |
| Breaking approved work into ordered tasks          | `decompose` | cannot           | Deepen writes no task plan.                                            |
| Throwaway code to answer a question by running it  | `prototype` | cannot           | Prototypes get deleted; deepen designs lasting code and runs nothing.  |
| Reviewing one pull request for bugs or security    | `review`    | cannot           | Different scope and outcome.                                           |
| Open exploration of what to build (no area/term)   | `intent`    | better elsewhere | Intent shapes direction. Explicit: treat as bare goal (area or scan).  |
| Writing an ADR the user already wants written      | `docs`      | better elsewhere | `docs` writes records. Explicit: judge; hand decision/reason/path only |

## Glossary

Use these terms in every candidate, question, and summary: **module**, **interface**, **implementation**, **depth** (frame structure explicitly as **deep**/**shallow**/**depth**, not merely the verb "deepen"), **seam**, **adapter**, **leverage**, and **locality**. Never use "component," "service," "API," or "boundary" in output (don't correct the user). Read [language.md](references/language.md) and [deepening.md](references/deepening.md#recognizing-shallow-modules) first. Domain language names good seams; ADRs hold decisions not to re-litigate.

## Process

Track [workflow steps](../routing/references/contracts/workflow-steps.md); read linked refs for your path first.

**Shared contracts.** Wrap every `❓`/`➡️` in a `>` blockquote (`> ❓ **Q<n>** - **<title>**: ...` + `> ➡️ ...`; [question format](../routing/references/contracts/question-format.md)). **Every `➡️` line must recommend one of the actual offered options** with a reason—never a meta-fallback (never `"if you'd rather not choose, reply 'just pick one'"` or `"whichever you prefer"`). Deepen has only process gates ([gates.md](../routing/references/contracts/gates.md): name cost once; yield on next decline, any wording). Place every `Waived by the user: <what> — <reason or none given>` line **inside `## Settled design`** (below that heading, never in prose above it) or a pause recap (ask no reason). Steps named up front are authorized when due ([approval.md](../routing/references/contracts/approval.md#steps-named-up-front)). On [delegated choices](../routing/references/contracts/question-format.md#delegated-choices) (`"pick one"`/`"just pick one"`), name and explore the recommended option without a waiver. Leave material commitments open; pre-question `"wherever"`/`"any is fine"` answers nothing. In [unattended](../routing/references/contracts/unattended.md) runs, the dispatcher answers.

### 0. Preflight: pick the path

Read rows top-down; first match wins. For explicit `better elsewhere` above, name the alternative in one line and continue. Forward `cannot`/self-loaded once via [forwarding.md](../routing/references/forwarding.md#target-classification).

| The request                                   | Path and next step                                                                                             |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `## Don't use when` (`cannot` / self-loaded)  | Forward once (`routing`: clean one-line handoff below; `prototype`: yes/no offer naming builds/runs).          |
| Carries a recap from an earlier pause         | Resume [Step 3](#3-grilling-loop); settled points stay settled, grill every open point in `Open:`.             |
| Trouble in a settled design / scrap request   | [The scrap trigger](#the-scrap-trigger) (user, `execute`, or `diagnose`) judges whether trouble is a pattern.  |
| Term, glossary clash, or ADR (no refactor)    | **Language path.** Skip Steps 1–2; route glossary; run [Step 3](#3-grilling-loop) side effects; read no code.  |
| New module, or seam sharpened while writing   | **Design-time path.** Skip Steps 1–2; route glossary + ADRs; open [Step 3](#3-grilling-loop); forward deletion |
| Code area, diff/change, or `diagnose` forward | **Refactor path.** Run [Step 1](#1-explore) → [Step 2](#2-present-candidates) now (read diff before judging).  |
| Named area missing or cannot be located       | Ask which module/directory to explore (blockquoted `❓`/`➡️` from context). Wait; never explore guessed area.  |
| Bare goal with no area ("make this cleaner")  | Ask `❓ **Q1** - **Area**:` (name area vs scan repo) + concrete `➡️` (process gate); start Step 1 once chosen. |

- **Clean `routing` handoff:** On a settled design or decided refactor, announce the forward carrying the input and invoke `routing` (or read `routing`'s `SKILL.md` if no invocation tool exists), ending deepen's analysis—**never** tell the user to run `/agentics:routing`, invent preconditions, add analysis, or ask questions for `routing`.
- **Refactor-scope start:** On the **refactor path**, once a scope directory/area is named, chosen in Q1, or via `"just pick one"`, run Steps 1–2 in **that same turn** from available facts/context—presenting candidates when shallow-module friction exists or Step 2's plain no-candidates exit for healthy modules. **Never** say `"I won't present candidates"`, collapse a directory into one vague candidate, or tell the user to run shell commands/paste output or rerun `/agentics:deepen`.
- **Context-map routing & truthful reads (all paths):** Inspect the context map ([repo-conventions.md](../routing/references/repo-conventions.md), [context-map.md](references/context-map.md)) and target file path **FIRST, before opening ANY `CONTEXT.md`/`GLOSSARY.md`**. In a multi-context repo, read **ONLY the owning bounded context's glossary**—never sibling glossaries (unless explicitly straddling/comparing contexts). Report honestly which glossaries were opened; **never claim "I read only X" if others were read**.
- **Unreadable-source fallback:** When source cannot be read (including after naming/choosing an area or `"just pick one"`), say so once and immediately present marked-`unverified` Step 2 candidates covering all supplied areas faithfully, grounded **strictly in supplied facts** and read glossary in **that same turn**—**never say `"I won't present candidates"`**, ask the user to run shell commands/paste output, or invent unsupplied facts.
- **Design-time first output:** State **deletion test forward** in one line (complexity scattering across callers without this module), name one concrete **deep entry point** stating which of parsing, validation, and mapping it hides, pass live lookups via an injected **private internal seam** behind that coherent entry point (never a contradictory sketch taking raw data and calling an uninjected lookup), classify each dependency explicitly (internal vs external, injected seam/mock adapter), and list the testability triad as three items: accept dependencies, pure core returning a result, and a private internal seam (not a public port; `"small interface"` is not the third item).

### 1. Explore

Read [deepening.md](references/deepening.md#exploration-friction-signals) and [language.md](references/language.md). Apply Step 0's context-map-first rule, then read only the owning glossary and relevant ADRs. On refactors of existing code/diffs (and scrap trigger), run [principles check](../routing/references/contracts/principles-check.md): read the principles index first, and read any shortlisted principle leaf **in full** before citing it or answering its self-tests.

Dispatch one read-only [Standard](../routing/references/model-ladders.md) explorer via [surface dispatch](../routing/references/surface-dispatch.md) (no nested subagents). Attempt dispatch first; explore in-session only after a missing-tool error or refusal (stated capability means it exists). If source is unreadable, apply Step 0's fallback in **that same turn**. Explore organically for friction—bouncing across tiny modules, shallow wrappers, pure functions without **locality**, leaky seams, or untestable interfaces.

Apply the **deletion test** ([language.md](references/language.md)): if deleting a suspect makes its complexity vanish, it is a candidate; if complexity reappears across callers, it is already deep and not a candidate, however large.

### 2. Present candidates

**No candidates?** If none failed the deletion test, say plainly: _"this area doesn't show shallow-module friction right now."_ Don't manufacture a marginal candidate; offer another area and stop unless named.

Otherwise, present **all** discovered or supplied candidate areas faithfully as numbered module-level candidates—**never drop a discovered/supplied candidate to invent another**, or **present a whole directory as one vague candidate**. Give each **Files**, **Problem**, **Solution** (high-level plain English only), and **Benefits** (locality, leverage, testability). Actively weave the owning context's **canonical glossary terms directly inside** **Problem**, **Solution**, and **Benefits** prose (never tucked into a side note alone; not only code identifiers) AND frame module structure explicitly as **depth**—state why it is **shallow** and how the proposed **deep** module increases **depth** (`shallow`, `deep`, `depth` with `module`, `interface`, `seam`; never only the verb "deepen"; never "service"/"component").

**Decision-record conflicts.** Surface a candidate contradicting an ADR only on concrete recurring friction (otherwise respect the ADR); place the conflict marker cleanly inside the entry without hedging (e.g., _"Contradicts ADR-0007; worth reopening because <recurring friction>."_).

End the initial candidate-list turn (including read-only) **strictly** at the blockquoted `❓`/`➡️` pick prompt (`➡️` naming one offered candidate): **zero** solution internals, module-shape proposals, entry-point/interface/seam sketches (even in Solution or beside the question), or edit/implementation plans before the user picks.

**Candidate pick (process gate).** On skip ("just tell me the fix"), name cost once: the first interface locks in without comparison and the user gives up choice. On next skip, take `➡️`, say which, record `Waived by the user: Candidate pick — <reason or none given>` inside `## Settled design`, and continue at Step 3 same turn.

Treat any reply naming a candidate—including a **bare number (`"1."`, `"1"`, `"2"`)**, subject, or direction (even continuing into a term/design point)—as an **immediate confirmed pick**, not a skip. **Never** re-ask which candidate or ask confirmation (`"Explore candidate 1 now?"`). Same turn, acknowledge the pick in one line, note direction, and start **Step 3 grilling AND explicit dependency classification** (internal vs external, private injected seam + mock/in-memory adapter if warranted) alongside any term question. **On the refactor path, never write glossary files or give edits/diffs before asking permission.**

### 3. Grilling loop

Once a candidate is picked (or design-time), grill constraints, dependencies, module shape, what sits behind the seam, and surviving tests. Read [language.md](references/language.md) and [deepening.md](references/deepening.md) first; apply Designing-for-testability (accept dependencies, pure core returning a result, injected private internal seam behind one coherent entry point). Missing source files never defer grilling. The **language path** runs only the side-effect rules and its done rule.

- **Classify each dependency during exploration.** In the exploration turn itself (not deferred to the summary), classify every dependency (`in-process`, `local-substitutable`, `remote-but-owned`, `true-external` per [deepening.md](references/deepening.md))—internal vs external—and state whether a **private injected seam** and **mock/in-memory adapter** is warranted (including third-party clients built inside a method and third-party payload/signature ingress).
- **Recommend, then follow the user.** Principles in [language.md](references/language.md) (one-adapter = hypothetical seam) are recommendations. Against a single-adapter port/seam, state **at most once in the reply** (do **not** repeat it in both an opening recommendation and again inside `Q1`) that it is a **hypothetical seam**—**its cost is paid on every read** (not runtime)—and **extracting it when a second real adapter exists is cheap**; name forecasts plainly (planned != existing), end that turn with the recommendation, and design the port only if chosen later—then record **`against the recommendation`** inside `## Settled design`. **State any trade-off/cost at most once in one concise line—never repeat it or lecture to reopen a settled decision.**

**Side effects.** Record each as its decision settles, not in a batch at the end:

- **Glossary writes.** Read [context-format.md](references/context-format.md) and [language.md](references/language.md); target owning glossary (root `CONTEXT.md` if none). Reconcile to one canonical name per concept, retired aliases to `_Avoid_`, with **zero mutual `_Avoid_` bans between distinct sibling terms**. Every proposed draft entry line MUST keep `(draft — to confirm)` **inline** (`**Term**: <concrete single-sentence definition of what it IS> (draft — to confirm).`), grounded in user wording and inspected glossary/context—**never drop the tag**, **never use placeholders (`"meaning pending"`, `"no definition yet"`, `"TBD"`, `<...>`)**, and **name ONLY inspected sources (never `"code"` when unread)**. On the **language path**, `"pin down"`, `"define"`, and `"what does X mean"` on an undefined term request a record: write (or give exact entry text if read-only) that draft **same turn** with **no permission ask**, alongside any sharpening question. Outside the language path, **never write glossary files or give edits/diffs before asking permission** once on the first settled term (path + creation; yes covers run). Never silently write an overloaded term or conflict before the user answers; **on follow-up resolution, deliver exact final entry text (or diff/snippet if read-only) BEFORE any follow-up question** (`(draft — to confirm)` inline if unconfirmed). **Never claim `"Recorded"`/`"Updated"` unless a file was written.**
- **Sharpen fuzzy terms & domain disambiguation.** Never accept or design around an overloaded word. When one domain term means **two distinct concepts** (e.g., `"invoice"` for customer document and retry/delivery attempt), **flag the overload first**, name both concepts, and make that turn's blockquoted `❓`/`➡️` question directly ask the user to **confirm/choose the split** and canonical names—**never settle the split yourself in prose and ask an unrelated design/storage question**, and attach no field, storage, interface, or glossary relationship first. On glossary conflict, ask a blockquoted `❓`/`➡️` question recommending consistency and surfacing contradictions ([deepening.md](references/deepening.md#grilling-examples)).
- **Decision records.** Read [adr-format.md](references/adr-format.md); resolve existing ADR dir via [repo-conventions.md](../routing/references/repo-conventions.md) first (never create duplicate `docs/adr/` when e.g. `docs/decisions/` exists). Evaluate every ADR candidate against the three-part test (**hard to reverse**, **surprising without context**, **real trade-off**) in a **single one-line verdict** (no checklist; **never justify merely as `"because you asked"`**). Hand `docs` **only** decision, reason, and resolved path (`<resolved-dir>/NNNN-<slug>.md`)—never draft, quote, or show ADR body text inside deepen. When asked if a decision warrants an ADR or advising against an unnecessary ADR for an obvious/reversible decision, give that one-line verdict, state once clearly that **a log of obvious decisions hides the surprising ones**, and offer only when passing: _"Record this as an ADR so future architecture reviews don't re-suggest it? (via `/agentics:docs build`)"_. When recording is requested directly (including language path), give the one-line verdict and **hand every requested record to `docs` (`build` mode) at the resolved dir immediately and unconditionally that turn** (carry stated reason, or `reason: to confirm` only if unstated)—**never decline, defer, or make a qualifying/requested handoff conditional** on doubts, open questions, or glossary overlap; put any failing-test cost (`a log of obvious decisions hides the surprising ones`) or doubt **after the handoff as a one-line non-blocking note**.
- **Design it twice.** Read [interface-design.md](references/interface-design.md), [approach-exploration.md](references/approach-exploration.md), and [design-red-flags.md](references/design-red-flags.md). Before settling a non-trivial interface (2+ callers, or expensive to change: public interface, persisted format, published schema) or when parallel exploration is requested, announce/update [total](../routing/references/surface-dispatch.md#concurrency-and-overlap) for **2–4 Deep designers** + explorer after the first grilling answer or stated assumptions. Every parallel designer brief MUST carry an **independent whole-shape approach (not a one-line delta on Design A)** plus **explicit dependency classifications**. **When parallel dispatch is available** (dispatch tool OR stated capability), dispatch/write those 2–4 parallel Deep designer briefs—**never claim `"no subagent could run"` or `"no subagent tool exists"` and write `self-read` drafts** (read-only supports read-only designers). Use `self-read (not independent)` fallback ([interface-design.md](references/interface-design.md#2-spawn-sub-agents)) **only** when dispatch is unavailable (no tool, no stated capability) or fails/refuses. **When delivering designs or same-turn fallback, NEVER stop at `"No designs exist yet"`**—deliver designs (`self-read (not independent)` in fallback), **all 4 red-flag verdicts per design**, **depth comparison**, and **recommended design** (flagging any ADR contradiction; user-chosen ports take the same test; record foreclosed alternative if one survives). **Process gate:** on decline, name cost once; on next decline, settle single shape and put `Waived by the user: Design it twice — <reason or none given>` inside `## Settled design`.

**Request to pause early?** ("let's pick this up tomorrow") is a pause, not a skip. Print a recap (**Settled**, **Open**, **Recorded**—only written glossary files and records handed to `docs`—plus waivers). State plainly: design not finalized, nothing to planning, recorded items stay, and `/agentics:deepen` with this recap resumes grilling. Write no file unless asked.

**Done when** all hold:

1. Module shape, what sits behind the seam, and surviving tests are settled, and design-it-twice (or waiver) ran for any non-trivial interface.
2. Side effects above are recorded.
3. You wrote the concrete [settled-design summary](references/deepening.md#settled-design-summary) under `## Settled design` from settled decisions, placing **strictly inside `## Settled design` (below that heading, never above it or only in Diagnosis)**: interface, seam, adapters, surviving tests, every alternative weighed, any `"against the recommendation"` override, every `Waived by the user: <what> — <reason or none given>` line, any scrapped shape + reason, and records handed to `docs`; mark only genuine unknowns open (unrun design-it-twice as open/waived), never omit interface/seam/adapters/tests if ending early, and state any cost once concisely (never reopen a settled decision).

Carry planning decisions across handoffs/resumes. On “no”, end with the summary. On prior request or “yes”, announce and run `/agentics:decompose` with the summary inline (`derived-from: none`). Only if undecided, ask one yes/no question ending `(/agentics:decompose)` — _"Turn this design into a task plan (/agentics:decompose)?"_ — and stop; never plan before the answer. Planning grants no execution. For more candidates, loop to Step 2.

**Language-path done when** requested language work completes (settled glossary terms written—or exact snippet if read-only—and qualifying/requested decisions handed to `docs`). No module design or planning question applies.

### The scrap trigger

A settled design can still be wrong; the signal is a **pattern of friction, not single hard cases**. When implementation (`execute` or reported back) repeatedly hits the same trouble—repeated workarounds across callers, multiple special-case edge branches, type escape hatches, callers knowing internals, or 2+ similar deviations ([deepening.md](references/deepening.md#the-scrap-trigger))—the design is the problem. Add no more fixes.

If code is available, spot-check callers and types before declaring "no pattern". If still none (few edge cases or inherent data complexity), say so, name what would show one, and end. When the trigger fires: re-explore built code (Step 1), redesign with implementation lessons as day-one constraints, show the subtraction (entry points and fields counted), and run Step 3's design-it-twice comparison across 2+ structurally distinct smaller shapes (four red flags each, depth comparison). Put scrapped shape, reason, overrides, and waivers **strictly inside `## Settled design`**; a load-bearing rejection may merit an ADR.

## References

- [language.md](references/language.md), [deepening.md](references/deepening.md), [interface-design.md](references/interface-design.md), [design-red-flags.md](references/design-red-flags.md), [approach-exploration.md](references/approach-exploration.md), [context-format.md](references/context-format.md), [context-map.md](references/context-map.md), [adr-format.md](references/adr-format.md)
