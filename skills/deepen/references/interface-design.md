# Interface design

Use this parallel sub-agent pattern when the design-twice floor in the skill body fires. That floor covers any
non-trivial interface. Use it also when the user asks to explore alternatives for a chosen deepening candidate or a
write-time module. This pattern is based on "Design It Twice" (Ousterhout). Your first idea is unlikely to be the best,
and at design time it's still free to throw away. Vocabulary per [language.md](language.md): **module**, **interface**,
**seam**, **adapter**, and **leverage**.

## Process

### 1. Frame the problem space

Before you spawn sub-agents, write a user-facing explanation of the module's problem space:

- The constraints any interface would need to satisfy: what callers must be able to do, what invariants must hold, and
  what error modes exist
- The **deletion test forward** in one line (at design time): name the complexity that would scatter across callers
  without this module
- The dependencies it would rely on, classified explicitly during the exploration conversation (internal `in-process` /
  `local-substitutable` vs external `remote-but-owned` / `true-external`, per [deepening.md](deepening.md)), stating for
  each whether a private injected seam and mock or in-memory adapter is warranted
- A rough code sketch that makes the constraints concrete, not a proposal: keep **one coherent deep entry point** with
  any live dependency lookup passed in as an injected private internal seam (never a contradictory sketch where the
  public entry point accepts raw data and also calls an uninjected private lookup)

Show this to the user. Then immediately go on to Step 2. The user reads and thinks while the sub-agents work in
parallel.

### 2. Spawn sub-agents

Resolve each designer at **Deep** through the [model ladder](../../routing/references/model-ladders.md). Dispatch two to
four in parallel under [surface dispatch](../../routing/references/surface-dispatch.md#concurrency-and-overlap), one per
applicable constraint. Agents 1 and 2 always run, and two meet the design-it-twice floor. Add Agent 3 when the module
has several callers with different needs, and Agent 4 when a dependency crosses a seam. Every parallel designer brief
MUST be self-contained and carry an **independent whole-shape approach** (a different decomposition, seam placement, or
policy owner—**never a one-line delta on or variation of Design A**) **plus explicit dependency classifications**
(`in-process`, `local-substitutable`, `remote-but-owned`, or `true-external` and what sits behind each seam). A
sub-agent starts no sub-agents of its own.

**When parallel dispatch is available** (a dispatch tool is present in the session OR session context states subagent
dispatch is available), actually **dispatch/write the 2–4 parallel Deep designer subagent briefs** (each carrying an
independent whole-shape approach plus dependency classifications)—**never claim `"no subagent could run"` or
`"no subagent tool exists"` and fall back to `self-read (not independent)` drafts**. Read-only sessions still support
read-only designer subagents.

Use the **`self-read (not independent)`** fallback **only** when dispatch is genuinely unavailable (no dispatch tool in
the session AND no stated dispatch capability) or after an actual attempted dispatch returns a missing-tool error or
host refusal. **Whenever delivering designs or running the same-turn fallback, NEVER stop after briefs with
`"No designs exist yet"`**: in that **same turn**, write out the **2–4 independent whole-shape designer briefs** (each
with dependency classifications) AND follow them immediately with:

1. Concrete design drafts for each brief (explicitly labeled **`self-read (not independent)`** in fallback, per the
   [fallback label](../../routing/references/surface-dispatch.md#any-other-surface-generic-fallback))
2. An explicit verdict on **every design red flag** in [design-red-flags.md](design-red-flags.md) (all four flags, one
   verdict per flag per design)
3. A **depth comparison** across the designs (depth/leverage, locality, and seam placement)
4. A **recommended design** (or **provisional recommendation** in fallback: opinionated pick or hybrid, with reasoning,
   flagging any existing ADR contradiction explicitly)

Prompt each sub-agent with a separate technical brief. For an existing candidate, include file paths and coupling
details. For a module not yet written, include where it will live and the callers it serves. For both, include the
dependency category from [deepening.md](deepening.md) and what sits behind the seam. The brief is independent of Step
1's user-facing explanation. Give each agent a different design constraint:

- Agent 1: "Minimize the interface. Aim for 1–3 entry points max. Maximise leverage per entry point."
- Agent 2: "Maximise flexibility. Support many use cases and extension."
- Agent 3: "Optimise for the most common caller. Make the default case trivial."
- Agent 4 (if applicable): "Design around ports & adapters for cross-seam dependencies."

Include both [language.md](language.md) vocabulary and the resolved glossary's vocabulary in the brief so each sub-agent
names things consistently with both.

Each sub-agent outputs:

1. Interface (types, methods, params, plus invariants, ordering, and error modes)
2. Usage example that shows how callers use it
3. What the implementation hides behind the seam
4. Dependency strategy and adapters (see [deepening.md](deepening.md))
5. Trade-offs: where leverage is high and where it's thin

### 3. Present and compare

Whether the designs came from parallel sub-agents or the same-turn `self-read (not independent)` fallback, screen each
design against all four flags in [design-red-flags.md](design-red-flags.md) (one verdict per flag per design) before
presenting them. Revise a flagged design, or present it and name the flag. Never present it as clean.

Present designs one at a time so the user can absorb each one. Then compare them in prose. Contrast by **depth**
(leverage at the interface), **locality** (where change concentrates), and **seam placement**.

Then recommend (or give a **provisional recommendation** when using the `self-read (not independent)` fallback). Name
the strongest design. Say why. If elements from different designs would combine well, propose a hybrid. Be opinionated:
the user wants a clear recommendation, not a menu. Flag explicitly if any design contradicts or supersedes an existing
ADR. When recommending against a single-adapter port, state **at most once in the reply** (do **not** repeat it in both
an opening recommendation and again inside `Q1` / the `❓`/`➡️` block) that a port with one real adapter is a
**hypothetical seam**—**its cost is paid on every read** (not a runtime cost)—and that extracting it when a second real
adapter exists is cheap; once settled, never append a multi-sentence lecture reopening the decision.
