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
- The dependencies it would rely on, and which category they fall into (see [deepening.md](deepening.md))
- A rough code sketch that makes the constraints concrete, not a proposal: keep **one coherent deep entry point** with
  any live dependency lookup passed in as an injected private internal seam (never a contradictory sketch where the
  public entry point accepts raw data and also calls an uninjected private lookup)

Show this to the user. Then immediately go on to Step 2. The user reads and thinks while the sub-agents work in
parallel.

### 2. Spawn sub-agents

Resolve each designer at **Deep** through the [model ladder](../../routing/references/model-ladders.md). Dispatch two to
four in parallel under [surface dispatch](../../routing/references/surface-dispatch.md#concurrency-and-overlap), one per
applicable constraint. Agents 1 and 2 always run, and two meet the design-it-twice floor. Add Agent 3 when the module
has several callers with different needs, and Agent 4 when a dependency crosses a seam. Each must produce a
**structurally distinct whole-shape** interface for the module (a different decomposition, seam placement, or policy
owner—not minor variants of one shape). A sub-agent starts no sub-agents of its own.

When the session or context states subagent dispatch is available (a stated capability means dispatch exists), issue the
2–4 parallel designer dispatches—**never falsely claim no subagent tool exists** when dispatch capability is stated.
When stated subagent dispatch **cannot actually execute** in the session (for example, in a read-only or single-agent
tool environment, or after a missing-tool error or refusal), **do not stop after printing designer briefs**: in that
**same turn**, write out the **2–4 structurally distinct whole-shape designer briefs** AND follow them immediately with:

1. Concrete design drafts for each brief, explicitly labeled **`self-read (not independent)`** (per the
   [fallback label](../../routing/references/surface-dispatch.md#any-other-surface-generic-fallback))
2. An explicit verdict on **every design red flag** in [design-red-flags.md](design-red-flags.md) (all four flags, one
   verdict per flag per design)
3. A **depth comparison** across the designs (depth/leverage, locality, and seam placement)
4. A **provisional recommendation** (opinionated pick or hybrid, with reasoning)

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
the user wants a clear recommendation, not a menu. When recommending against a single-adapter port, state once that a
port with one real adapter is a **hypothetical seam whose cost is paid on every read** (not a runtime cost), and that
extracting it when a second real adapter exists is cheap.
