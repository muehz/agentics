# Language

Shared vocabulary for every suggestion this skill makes. Use these terms exactly. Don't substitute "component,"
"service," "API," or "boundary."

## Terms

**Module** Anything with an interface and an implementation. Deliberately scale-agnostic. It applies equally to a
function, class, package, or tier-spanning slice. _Avoid_: unit, component, service.

**Interface** Everything a caller must know to use the module correctly. Includes the type signature, but also
invariants, ordering constraints, error modes, required configuration, and performance characteristics. _Avoid_: API,
signature (too narrow, because both refer only to the type-level part of the interface).

**Implementation** What's inside a module: its body of code. It is distinct from **Adapter**. A thing can be a small
adapter with a large implementation (a Postgres repo) or a large adapter with a small implementation (an in-memory
fake). Reach for "adapter" when the seam is the topic. Use "implementation" otherwise.

**Depth** The amount of behaviour a caller (or test) can exercise per unit of interface they have to learn. A module is
**deep** when a large amount of behaviour sits behind a small interface. A module is **shallow** when the interface is
nearly as complex as the implementation. Frame candidate and design prose explicitly in terms of **depth**
(`shallow`/`deep`/`depth`), not merely `"module/seam"` or the verb `"deepen"`.

**Seam** _(from Michael Feathers)_ A place where you can alter behaviour without an edit in that place. The _location_
at which a module's interface lives. The choice of where to put the seam is its own design decision, distinct from what
goes behind it. _Avoid_: boundary (overloaded with DDD's bounded context).

**Adapter** A concrete thing that satisfies an interface at a seam. Describes _role_ (what slot it fills), not substance
(what's inside).

**Leverage** What callers get from depth. More capability per unit of interface they have to learn. One implementation
pays back across N call sites and M tests.

**Locality** What maintainers get from depth. Change, bugs, knowledge, and verification concentrate at one place rather
than spread across callers. Fix once, fixed everywhere.

## Principles

- **Depth is a property of the interface, not the implementation.** A deep module can be internally composed of small,
  mockable, swappable parts. Those parts just aren't part of the interface. A module can have **internal seams**
  (private to its implementation, used by its own tests) as well as the **external seam** at its interface.
- **The deletion test.** Imagine that you delete the module. If complexity vanishes, the module hid nothing (it was a
  pass-through). If complexity reappears across N callers, the module hid real complexity. At design time, apply it
  _forward_ explicitly in one line: name the complexity that would scatter across callers without the module; if you
  can't name it, the module may not be needed.
- **The interface is the test surface.** Callers and tests cross the same seam. If you want to test _past_ the
  interface, the module is probably the wrong shape. Redesign before you write it.
- **One adapter means a hypothetical seam. Two adapters means a real one.** Don't add the port until the second adapter
  is **running or committed code that exists today**. Planned, roadmapped, or promised adapters are hypothetical, as are
  stubs, placeholders, or TODO-shaped interfaces that reserve the seam. If someone reframes a forecasted need as "the
  second adapter," name it. A port with one real adapter is a **hypothetical seam**—**its cost is paid on every read**
  (a reading and navigation cost, not a runtime cost)—and may never be used; **extracting it when a second real adapter
  exists is cheap** because the module is already deep. State this hypothetical-seam / cheap-later point **at most once
  in the reply** (do **not** repeat it in both an opening recommendation and again inside `Q1` / the `❓`/`➡️` block).
  This is a recommendation about the user's design: state any settled design's trade-off or cost at most once in a
  single concise line, and when the user still wants the port, design it and record **against the recommendation**
  inside the settled-design summary block itself—never append a multi-sentence lecture or reopen a settled decision.
- **Glossary writes on the language path.** In a multi-context repo, inspect the context map and target file path
  **first—before opening any glossary**—then read **only** the owning bounded context's glossary (never opening sibling
  contexts' glossaries unless the topic explicitly straddles or compares contexts, per
  [context-map.md](context-map.md#routing-a-topic-to-a-context)), and route writes **only** to the owning bounded
  context's glossary. Report honestly which glossaries were opened; never claim `"I read only X"` if other glossaries
  were read. `"pin down"`, `"define"`, and `"what does X mean"` on an undefined term count as a request to record a
  draft: in that **same turn** with **no permission ask**, write (or deliver the exact draft entry/snippet if read-only)
  a **concrete single-sentence definition of what the concept IS** keeping **`(draft — to confirm)` inline on the entry
  line** (`**Term**: <concrete single-sentence definition> (draft — to confirm).`) directly to the owning/resolved
  glossary alongside any sharpening question, grounded in the user's literal wording and any inspected glossary or
  context (or code only if code was actually read). **Never drop the inline `(draft — to confirm)` marker** on any
  proposed draft glossary entry line, **never write a placeholder** (`"meaning pending"`, `"no definition yet"`,
  `"TBD"`, or angle-bracket `<...>`), never withhold the draft, and **name only sources actually inspected—never cite
  `"code"` on a language-only turn where code was not read** (the sharpening question's `➡️` recommends one of the
  actual offered options, never a meta-fallback). Outside the language path (on the refactor or design-time path), never
  write glossary files or hand over glossary edits/diffs before asking permission once on the first settled term. When
  the user uses one domain noun for two distinct concepts (such as a customer-facing document and a retry/delivery
  attempt), **explicitly flag the overload first**, name both distinct concepts, and make that turn's blockquoted
  `❓`/`➡️` question directly ask the user to **confirm or choose the split** and canonical names—**never merely mention
  the overload in prose, settle the split yourself, and move on to an unrelated design or storage question**, and never
  design around the overload, attach fields/storage, or silently write the overloaded relationship into the glossary
  before the split settles. When the user resolves an overloaded or ambiguous term on a follow-up turn, **deliver the
  exact final entry text (writing it if writable, or providing the exact diff/replacement snippet if read-only)
  immediately BEFORE any follow-up question** (keeping `(draft — to confirm)` inline if unconfirmed). Reconcile against
  any existing entry for the same concept so one canonical name remains, moving retired aliases into `_Avoid_` with
  **zero mutual `_Avoid_` bans between legitimately distinct sibling terms** (never ban A in B's entry while banning B
  in A's entry). **Never claim `"Recorded"` or `"Updated"` unless a file was actually written.**
- **When you design an interface, ask whether you can do any of these:**
    - Reduce the number of methods
    - Simplify the parameters
    - Hide more complexity inside

## Designing for testability

Decide these while the interface is still on paper (testability needs **no public port** — pass dependencies in, keep
core logic pure and returning results, and use a **private internal seam**):

1. **Accept dependencies, don't create them.**

    ```typescript
    // Testable
    function processOrder(order, paymentGateway) {}

    // Hard to test
    function processOrder(order) {
        const gateway = new StripeGateway();
    }
    ```

2. **Return results, don't produce side effects.**

    ```typescript
    // Testable
    function calculateDiscount(cart): Discount {}

    // Hard to test
    function applyDiscount(cart): void {
        cart.total -= discount;
    }
    ```

3. **Private internal seam.** Put the seam that tests use inside the module, as a private injected adapter, never in the
   public interface. A small interface helps too (fewer methods and params, simpler test setup) but is not this item.
   When pure logic needs a live dependency lookup, keep **one coherent deep entry point** with the lookup passed in at
   that injected private internal seam—never a contradictory sketch where the public entry point accepts raw data and
   also calls an uninjected private lookup internally:

    ```typescript
    // Coherent: one deep entry point + injected private internal seam for the live lookup
    function createOrderPricer(lookupRate: (sku: string) => Promise<Money>) {
        return async function priceOrder(rawPayload: unknown): Promise<PricedOrder> {
            const order = parseAndValidate(rawPayload);
            const rate = await lookupRate(order.sku);
            return computeTotal(order, rate); // pure core returning a result
        };
    }

    // Contradictory: takes raw data at the public entry point, then calls an uninjected live lookup
    async function priceOrder(rawPayload: unknown): Promise<PricedOrder> {
        const order = parseAndValidate(rawPayload);
        const rate = await db.lookupRate(order.sku); // uninjected seam!
        return computeTotal(order, rate);
    }
    ```

## Relationships

- A **Module** has exactly one **Interface** (what it presents to callers and tests).
- **Depth** is a property of a **Module**, measured against its **Interface**.
- A **Seam** is where a **Module**'s **Interface** lives.
- An **Adapter** sits at a **Seam** and satisfies the **Interface**.
- **Depth** produces **Leverage** for callers and **Locality** for maintainers.

## Rejected framings

- **Depth as ratio of implementation-lines to interface-lines** (Ousterhout): This rewards a padded implementation. We
  use depth-as-leverage instead.
- **"Interface" as the TypeScript `interface` keyword or a class's public methods**: This is too narrow. Interface here
  includes every fact a caller must know.
- **"Boundary"**: overloaded with DDD's bounded context. Say **seam** or **interface**.
