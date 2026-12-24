# ADR Format

ADRs live in the directory [repo-conventions.md](../../routing/references/repo-conventions.md) resolves (default
`docs/adr/`) and use sequential numbering: `0001-slug.md`, `0002-slug.md`, etc.

Use the resolved existing ADR directory (for example, `docs/decisions/` if it already exists; `deepen` hands off to it
and `docs` writes there unless the user names a path)—**never create a duplicate `docs/adr/`** when another ADR
directory exists. Create the default `docs/adr/` directory lazily only when the contract resolves none and the first ADR
is needed.

## Template

```md
# {Short title of the decision}

{1-3 sentences: what's the context, what did we decide, and why.}
```

That's it. An ADR can be a single paragraph. The value is in recording _that_ a decision was made and _why_ — not in
filling out sections.

## Optional sections

Only include these when they add genuine value. Most ADRs won't need them.

- **Status** frontmatter (`proposed | accepted | deprecated | superseded by ADR-NNNN`) — useful when decisions are
  revisited
- **Considered Options** — only when the rejected alternatives are worth remembering
- **Consequences** — only when non-obvious downstream effects need to be called out
- **Revisit when** — the signal or condition that reopens the decision, such as a load threshold, a vendor change, or an
  expired constraint

## When a decision changes

The code is the source of truth for _what_ the system does; an ADR records _why_. For unsolicited `deepen` refactor
candidates, respect an existing ADR unless concrete recurring friction justifies reopening it, keeping the contradiction
cleanly in focus without hedging; changed constraints and recorded **Revisit when** conditions (such as a load
threshold, a vendor change, or an expired constraint) remain valid reasons to revisit or supersede an ADR even before
recurring implementation friction appears. When the code moves on from an ADR, write a new ADR for the new decision,
record the previous approach in its **Considered Options** (why it was adopted and why it was replaced), and either mark
the old ADR `superseded by ADR-NNNN` or remove it and let Git keep its history, matching the repository's convention.
Remove any ADR that no longer passes the bar below.

## Numbering

Scan the resolved ADR directory for the highest existing number and increment by one.

## When to offer an ADR

`deepen` offers an ADR only for a decision that passes this test. `docs` reads the same test and states its result in
one line when it writes a record; a record the user asks for is written either way. All three of these must be true:

1. **Hard to reverse** — the cost of changing your mind later is meaningful
2. **Surprising without context** — a future reader will look at the code and wonder "why on earth did they do it this
   way?"
3. **The result of a real trade-off** — there were genuine alternatives and you picked one for specific reasons

If a decision is easy to reverse, skip it — you'll just reverse it. If it's not surprising, nobody will wonder why. If
there was no real alternative, there's nothing to record beyond "we did the obvious thing." The cost of recording
obvious or routine decisions is real: **a log of obvious decisions hides the surprising ones** (burying the load-bearing
trade-offs future readers actually need; never argue the opposite).

**When the user asks whether a decision warrants an ADR, or whenever advising against an unnecessary ADR for an obvious
or reversible decision**, give a **single one-line verdict** explicitly evaluating the three-part worth-recording test
(**hard to reverse**, **surprising without context**, **real trade-off**) (**no multi-line per-criterion checklist**,
and never justify an ADR merely as `"because you asked"`) and state once clearly: **a log of obvious decisions hides the
surprising ones**.

In `deepen`, when the user requests a decision record directly, evaluate it explicitly against the three-part
worth-recording test (**hard to reverse**, **surprising without context**, **real trade-off**) in a single one-line
verdict (no multi-line per-criterion checklist; never justify it merely as `"because you asked"`) and **hand it off
immediately and unconditionally to `docs` (`build` mode) at the resolved existing ADR directory**—**never decline,
defer, or make a qualifying or directly requested handoff conditional** on doubts, open questions, a failing test, or
glossary overlap. Put any failing-test cost ("a log of obvious decisions hides the surprising ones") or other doubt
**after the handoff as a one-line non-blocking note**. In `docs`, write a directly requested decision record instead of
handing it off, and state the three-part test result in one line (naming which part failed if it does).

### What qualifies

- **Architectural shape.** "We're using a monorepo." "The write model is event-sourced, the read model is projected into
  Postgres."
- **Integration patterns between contexts.** "Ordering and Billing communicate via domain events, not synchronous HTTP."
- **Technology choices that carry lock-in.** Database, message bus, auth provider, deployment target. Not every library
  — just the ones that would take a quarter to swap out.
- **Boundary and scope decisions.** "Customer data is owned by the Customer context; other contexts reference it by ID
  only." The explicit no-s are as valuable as the yes-s.
- **Deliberate deviations from the obvious path.** "We're using manual SQL instead of an ORM because X." Anything where
  a reasonable reader would assume the opposite. These stop the next engineer from "fixing" something that was
  deliberate.
- **Constraints not visible in the code.** "We can't use AWS because of compliance requirements." "Response times must
  be under 200ms because of the partner API contract."
- **Rejected alternatives when the rejection is non-obvious.** If you considered GraphQL and picked REST for subtle
  reasons, record it — otherwise someone will suggest GraphQL again in six months.
