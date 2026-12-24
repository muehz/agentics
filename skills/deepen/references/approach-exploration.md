# Approach exploration

Pick between structurally different shapes before the work commits to one. `spec draft` loads this on a genuine fork in
product-shaped work. If `decompose` finds a new solution fork, it routes back to `spec draft` before it writes dependent
tasks. This is not a step of its own. The caller decides when the test below fires and records the outcome where its
artifact says.

## The genuine-fork test

Run this discipline only when all three hold. A fork that fails any of them is a decision already made. An exploration
of it is ceremony.

1. Two or more shapes are live. The conversation, the codebase, or the intent's open questions name at least two ways to
   decompose the work. The ways differ in decomposition, data flow, or ownership. One shape with knobs turned does not
   count.
2. The user has not chosen. A stated decision in `intent.md`'s **Decisions** section, or in the session, closes the
   fork.
3. The choice is expensive to reverse after the next artifact is written. It changes which modules exist, which seam
   carries the data, or who owns a behavior.

When the test fails, do these steps:

1. Say so in one line ("one viable shape; recording the foreclosed alternative").
2. Record the foreclosed alternative with its reason rather than stage a comparison.

## Structurally distinct candidates

Propose two or three candidates with trade-offs. Each must be a whole-shape alternative. It is a different decomposition
into modules, a different seam for the data, or a different owner for the policy. Two variants of the same architecture
are one candidate. Require a second, genuinely different shape even when the first looks sufficient. The first idea is
rarely the best, and it is still free to discard an alternative now.

When running parallel design-it-twice exploration (such as in `deepen`), every parallel designer brief MUST be
self-contained and carry an **independent whole-shape approach** (a different decomposition, seam placement, or policy
owner—**never a one-line delta on or tweak to Design A**) **plus explicit dependency classifications** (`in-process`,
`local-substitutable`, `remote-but-owned`, or `true-external` and what sits behind each seam). When dispatch is
available (a dispatch tool is present in the session OR session context states subagent dispatch is available), actually
**dispatch/write 2–4 parallel Deep designer subagent briefs**—**never claim `"no subagent could run"` or
`"no subagent tool exists"` and fall back to `self-read (not independent)` drafts** (read-only sessions still support
read-only designer subagents). Use the **`self-read (not independent)`** fallback **only** when dispatch is genuinely
unavailable (no dispatch tool AND no stated dispatch capability) or after an actual attempted dispatch returns a
missing-tool error or host refusal. **Whenever delivering designs or running the same-turn fallback, NEVER stop after
briefs with `"No designs exist yet"`**: in that **same turn**, write the 2–4 independent whole-shape designer briefs
(each with dependency classifications) AND follow them with concrete design drafts (explicitly labeled
**`self-read (not independent)`** in fallback), a verdict for each of the four flags in
[design-red-flags.md](design-red-flags.md) per design, a **depth comparison** across the designs, and a **recommended
design** (provisional recommendation in fallback, flagging any ADR contradiction explicitly).

## Screen before you compare

Screen every candidate against [design-red-flags.md](design-red-flags.md) for a shallow module, information leakage,
temporal decomposition, or a pass-through method. Name the flag when you revise or drop a flagged candidate. Compare the
survivors on depth. Prefer the shape that hides more complexity behind a smaller interface.

## Recommend, then the user picks

Present the candidates as one ❓ question, each with its trade-offs. Add a ➡️ line that recommends one of the actual
offered options and its reasoning (never a meta-fallback like `"if you'd rather not choose, reply 'just pick one'"`).
Never collapse a genuine fork into a unilateral decision to move faster. Never resolve an open fork to the
recommendation on the user's silence. Name it as still open. Get the answer. In an
[unattended](../../routing/references/contracts/unattended.md) run, do not resolve the fork yourself. Record the fork
and the recommendation as an open question for the next artifact's owner.

## Record the outcome

The chosen shape goes where the caller's artifact keeps its decisions. The rejected shapes go beside it, one line each
with the reason they lost, because a later reader needs the alternatives to judge the choice:

- `spec draft` writes them as entries under the spec's **Scope Decisions** section, one per rejected approach. Each
  entry begins "Rejected: …".

A recorded alternative is the deliverable. A comparison nobody wrote down did not happen.
