# Glossary format

## Structure

```md
# {Context Name}

{One or two sentence description of what this context is and why it exists.}

## Language

**Order**: {A concise description of the term} _Avoid_: Purchase, transaction

**Invoice**: A request for payment sent to a customer after delivery. _Avoid_: Bill, payment request

**Customer**: A person or organization that places orders. _Avoid_: Client, buyer, account

## Relationships

- An **Order** produces one or more **Invoices**
- An **Invoice** belongs to exactly one **Customer**

## Example dialogue

> **Dev:** "When a **Customer** places an **Order**, do we create the **Invoice** immediately?" **Domain expert:** "No —
> an **Invoice** is only generated once a **Fulfillment** is confirmed."

## Flagged ambiguities

- "account" was used to mean both **Customer** and **User** — resolved: these are distinct concepts.
```

## Rules

- **Be opinionated and keep one canonical entry per concept.** When multiple words exist for the same concept, pick the
  best one and list the others as aliases to avoid. Before adding or updating an entry in an existing glossary,
  reconcile against any existing entry for the same concept or alias so only one canonical name remains (move retired
  synonyms into its `_Avoid_` list and remove or update any superseded entry). Keep **zero mutual `_Avoid_` bans between
  legitimately distinct sibling terms**—`_Avoid_` is strictly for retired aliases of the same concept (never ban A in
  B's entry while banning B in A's entry).
- **Never write an overloaded noun before splitting it.** When a user uses one domain noun for two distinct concepts
  (for example, both a customer-facing document and a retry/delivery attempt), challenge it with a blockquoted `❓`/`➡️`
  split question first—never silently write the overloaded relationship or field into the glossary before the split
  settles. When the user resolves the split or ambiguity on a follow-up turn, deliver the **exact final entry text**
  (writing it if writable, or giving the exact diff/replacement snippet if read-only) immediately **before** any
  follow-up question. **Never claim `"Recorded"` or `"Updated"` unless a file was actually written.**
- **Never invent unsourced meanings.** When drafting an undefined term with no definition in the user's literal words or
  an inspected source, write `(draft — to confirm) meaning pending: <user's question/context>` rather than inventing
  generic candidate meanings to write or recommend, and **name only sources actually inspected** (never cite `"code"` on
  a language-only turn where code was not read).
- **Flag conflicts explicitly.** If people use a term ambiguously, call it out in "Flagged ambiguities" with a clear
  resolution.
- **Keep definitions tight.** One sentence max. Define what it IS, not what it does.
- **Show relationships.** Use bold term names and express cardinality where obvious.
- **Only include terms specific to this project's context.** General programming concepts (timeouts, error types,
  utility patterns) don't belong even if the project uses them extensively.
- **Group terms under subheadings** when natural clusters emerge. If all terms belong to a single cohesive area, a flat
  list is fine.
- **Write an example dialogue** between a dev and a domain expert. It shows how the terms interact in normal use and
  clarifies boundaries between related concepts.

## Single vs multi-context repos

**Single context (most repos):** One root glossary (`GLOSSARY.md` or `CONTEXT.md`).

**Multiple contexts:** A context map (at the root, or at the path a `Context map:` pointer names) lists the contexts,
where they live, and how they relate:

```md
# Context Map

## Contexts

- [Ordering](./src/ordering/CONTEXT.md), which receives and tracks customer orders
- [Billing](./src/billing/CONTEXT.md), which generates invoices and processes payments
- [Fulfillment](./src/fulfillment/CONTEXT.md), which manages warehouse picking and shipping

## Relationships

- **Ordering → Fulfillment**: Ordering emits `OrderPlaced` events; Fulfillment consumes them to start picking
- **Fulfillment → Billing**: Fulfillment emits `ShipmentDispatched` events; Billing consumes them to generate invoices
- **Ordering ↔ Billing**: Shared types for `CustomerId` and `Money`
```

Resolve the glossary and context map through [repo-conventions.md](../../routing/references/repo-conventions.md), which
accepts both `GLOSSARY.md` and `CONTEXT.md` naming:

- A resolved context map, at the root or at a `Context map:` pointer's path, means multiple contexts; read it to find
  them
- Only a resolved glossary means a single context
- If the contract resolves neither, create the default root `CONTEXT.md` lazily when the first term is resolved

When multiple contexts exist, inspect the context map and target file path **first—before opening any `CONTEXT.md` or
`GLOSSARY.md` glossary**—then **read only that owning context's glossary** (for example, `packages/<ctx>/CONTEXT.md`);
never open sibling contexts' glossaries unless the topic explicitly straddles or compares contexts. Report honestly
which glossaries were opened—never claim "I read only X" if other glossaries were read. If unclear which context owns
the topic, ask as a blockquoted `❓` question naming the candidate contexts. The `➡️` recommends the context whose
relationships the topic's main use follows, per [context-map.md](context-map.md).
