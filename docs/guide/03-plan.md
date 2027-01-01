# 03. Plan

Agree on the problem, the solution, and the tasks before code is written. Nothing is built until you say yes.

## Think it through

```text
I want offline mode for the mobile app. Think it through with me before any implementation.
```

This writes `intent.md` (problem, outcome, constraints), challenges it, and asks you to approve it. If you only want to
chat, say "just discussing, no deliverable".

## Write the spec

```text
Write the solution spec for what we agreed.
```

The spec is reviewed before you see the approval question. If the review says it was not independent, weigh it
accordingly. Answer any open questions about scope or behavior; they block approval.

## Break it into an ordered plan

```text
The solution is approved. Break it into delivery slices when they can ship independently, then write an ordered
implementation plan with dependencies.
```

You approve the spec before planning starts, then approve the plan before the build starts. These are two separate
decisions, and only a clear yes counts. One-task changes that qualify for the [middle path](../AISDLC.md#the-flow) need
a single brief approval instead.

Before you say yes, read the size line at the top of the plan. It shows how many tasks build what you asked for and how
many build support around it. If that looks too big, ask for a smaller plan.

## Stress-test a decision

```text
Poke holes in this plan before we commit. What assumption, if wrong, sinks it?
```

For an either/or choice, ask for `challenge` in `discern` mode, for example "Postgres or DynamoDB for this?".

Next: [04. Build](04-build.md)
