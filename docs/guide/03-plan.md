# 03. Plan

Shape work before code. The planning chain moves from intent to a solution spec to delivery slices and a plan. Intent
challenges direction and asks you to approve it. Spec defines the solution and gets an independent review before any
approval question. Decompose checks how to deliver it. On routine work you can approve the spec and agree to start the
plan in one reply. Elevated work, such as a public contract, auth or a migration, requires separate decisions. The
[Agentics AI SDLC](../AISDLC.md) describes the whole flow, the risk tiers, and the small-fix path that skips these
artifacts.

Planning changes to unfamiliar code goes better after the [Understand](side-understand.md) side page: how it works and
why it is that way.

## Think it through first

```text
I want offline mode for the mobile app. Think it through with me before any implementation.
```

Why this phrasing works: "think it through with me" plus "before any implementation" signals intent to build without
asking for code yet, which is exactly [`intent`](../../skills/intent/SKILL.md)'s territory. It captures the problem,
outcome, affected users and systems, constraints, and decisions in `intent.md`, challenges that direction, then asks you
to approve it. Spec starts only after your yes. If you only want to chat about an idea with no intent to build, say so
("just discussing, no deliverable") and no lifecycle skill fires.

## Write it down, slice it up

```text
Write the solution spec for what we agreed.
```

Why this phrasing works: [`spec`](../../skills/spec/SKILL.md) defines solution behavior, the interfaces and files
involved, and one end-to-end verification step in the seven required sections of `spec.md`. A fresh reviewer subagent
reviews every spec, and you see its findings with the approval question. On a host that cannot dispatch a subagent, the
session reads the spec against the reviewer charter itself, records a self-read, and the approval question says the
review was not independent. A spec with an open policy conflict gets no approval question. Spec does not split delivery
work.

If you end the discussion early, the session lists outstanding questions, recommendations and who can settle them. Only
your answers count as decisions. An unresolved question about scope, behavior, permission or acceptance blocks both
approval paths. So does uncertainty about whether a question affects the solution. Resume with just those questions.
Optional implementation details stay open for planning and allow approval to proceed.

On routine work, [`decompose`](../../skills/decompose/SKILL.md) drafts the plan before you decide on the spec. On
elevated work you approve the spec first. Either way, decompose tests whether the outcomes can ship independently and,
when they can, writes the slice sections inside one shared `plan.md`. "What we agreed" anchors the spec to the intent
output instead of reopening settled direction.

## Break it into an ordered plan

```text
The solution is approved. Break it into delivery slices when they can ship independently, then write an ordered
implementation plan with dependencies.
```

Why this phrasing works: a reviewed spec gives [`decompose`](../../skills/decompose/SKILL.md) the settled input it
requires: approved on elevated work, or still awaiting the combined question on routine work. Decompose owns the
independent-delivery test, and one shared `plan.md` whose slice sections carry the breakdown; it does not redefine the
solution. When two or more slices share no files and depend on no unmerged slice, it marks them as lanes that separate
sessions can build at the same time. It challenges the dependencies and checks the plan's size and coverage.

Each proposal gets one initial plan review. If the reviewer finds a blocking error, such as a missing dependency,
Decompose keeps that verdict. It records each correction and checks it against the finding, then checks coverage on the
corrected plan. On resume it reuses the review and checks that the evidence matches that review and the corrected
version. A missing review, mismatched evidence, a later failed check or an unresolved blocker keeps the plan in draft.
Gaps in required coverage need a correction or an authorized waiver. Corrections do not repeat the whole review. A
different proposal before approval gets its own review.

You'll see what will ship, what could go wrong, how the work will be checked and when commits happen. Decompose asks
once whether to begin. On routine work you can say “I approve the spec. Wait to start the plan.” Only a clear yes to
starting the version shown sends work to [04. Build](04-build.md). Silence and requests for edits leave the decision
open. If the version changes before approval is recorded, you'll see a fresh offer.

[Routing](02-routing.md#show-where-the-work-stands) explains when later edits can proceed within that scope. Ask for an
ephemeral plan if you want session-only storage.

## Read the card and the size line before you approve

Every new plan `decompose` produces opens with the provenance header, then a short card: the goal, why now, the ask, the
biggest risk, and a size line. The outcome proof, the skeleton path, and the scope follow, and then a task index with
one row per task. A plan written before this card rule has no card and no task index, and `decompose` leaves it that way
unless you ask it to convert the plan. [Skim rules](../../skills/decompose/references/skim-rules.md) defines a legacy
plan.

```text
**Size:** 8 tasks (6 outcome, 2 support) in 3 parallel groups, with the skeleton path task-1 to task-3.
**Outcome proof:** the command you run, and the result it must produce
**Skeleton path:** the tasks that first make that command produce that result
```

Read the size line first. It says how much of the plan builds the thing you asked for and how much builds machinery
around it. The `## Provenance` block shows `Challenged`, `Result`, and `Coverage` in plain view. Its other rows,
including the `Proportionality` line with the full counts and the signals that fired, sit in a folded block. Open it
when the size line looks wrong. A plan can pass all ten validation rows and still be several times the work your request
needs, because each of those rows only checks one task at a time.

When the numbers look wrong, the skill says so before it hands off, names the smaller plan in one line, and offers to
reorder or resize. When the support share, an unexamined bespoke build, or environment fit trips a signal, the offer
leads with the resize and lists each deferred item with the demand that would bring it back. Otherwise it leads with the
reorder. You can decline. The plan then records `override by user` and keeps the size you chose. You still decide
whether to begin.

## Apply pressure before committing

```text
Poke holes in this plan before we commit. What assumption, if wrong, sinks it?
```

Why this phrasing works: "poke holes" triggers standalone [`challenge`](../../skills/challenge/SKILL.md), which
cross-examines the named plan or scope in rounds. Each question carries a recommended answer. For a genuine either/or
("Postgres or DynamoDB for this?"), ask for the `challenge` skill's `discern` mode: structured comparison instead of
interrogation. The lifecycle skills also invoke challenge at their own boundaries: intent for direction, spec for
solution gaps, and decompose for the written task graph.

Substantive design work also gets a pass from [`principles`](../../skills/principles/SKILL.md). Ask "which engineering
principles apply here, and what does each one change about the approach?" A principle citation is only meaningful with
the decision it changed.

**Pitfall:** don't ask for a plan while the direction or solution is still being discussed. `decompose` plans from a
reviewed spec, writes the delivery graph, and challenges that graph before validation and execution approval. "Maybe we
should do X. Plan it." skips the phases where X gets pressure-tested, and the plan inherits every untested assumption.
Intent challenges the problem, outcome, and scope first, and spec defines the solution. Later reviews preserve those
answers and examine only what the next artifact introduces.

Next: [04. Build](04-build.md)
