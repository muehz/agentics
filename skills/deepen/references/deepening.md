# Deepening

How to deepen a cluster of shallow modules safely, given its dependencies. Vocabulary per [language.md](language.md):
**module**, **interface**, **seam**, and **adapter**.

## Dependency categories

Classify a candidate's dependencies. The category determines how you test the deepened module across its seam.

### 1. In-process

Pure computation, in-memory state, and no I/O. Always deepenable. Merge the modules. Test through the new interface
directly. No adapter is needed.

### 2. Local-substitutable

Dependencies that have local test stand-ins (PGLite for Postgres, in-memory filesystem). Deepenable if the stand-in
exists. Test the deepened module with the stand-in that runs in the test suite. The seam is internal, and the module's
external interface has no port.

### 3. Remote but owned (Ports & Adapters)

Your own services across a network boundary (microservices, internal APIs). The deep module owns the logic. Inject the
transport as an **adapter** at a private seam. Tests use an in-memory adapter. Production uses an HTTP, gRPC, or queue
adapter. The in-memory test adapter keeps the seam private. Only a second production adapter makes it a public **port**
([Seam discipline](#seam-discipline)).

Recommendation shape: _"Inject the transport at the seam. Use an HTTP adapter in production and an in-memory adapter in
tests. The logic sits in one deep module even though it's deployed across a network. Expose a public port only when a
second production adapter exists today."_

### 4. True external (Mock)

Third-party services (Stripe, Twilio, and others) you don't control. The deepened module takes the external dependency
through a private injected seam. Tests provide a mock adapter. The mock never makes that seam a public port. A
third-party client constructed inside a method (a `StripeClient`) is this category. So is the seam where a third party's
payloads or signatures enter, even if the module never calls the service. Label that seam `true-external` and name the
mock adapter or signed fixture that stands in for it.

## Seam discipline

- **One adapter means a hypothetical seam. Two adapters means a real one.** Don't expose a public port unless the second
  adapter is running or committed code that exists today ([language.md](language.md)'s bar). A test double injected at a
  DI seam supports testability. The remote-but-owned and true-external patterns above use such seams. A test double
  never counts as the second adapter in the question of a public port for alternate production implementations. A port
  with one real adapter is a **hypothetical seam whose cost is paid on every read** (a reading and navigation cost, not
  a runtime cost), and **extracting it when a second real adapter exists is cheap** once the module is already deep.
- **Internal seams vs external seams.** Don't expose internal seams through the interface just because tests use them.
  Internal seams are private to the implementation and used by its own tests. On design-time sketches combining pure
  logic with a live dependency lookup, pass the lookup in through that injected private internal seam behind **one
  coherent deep entry point** (never a contradictory sketch where the public entry point takes raw data and also calls
  an uninjected private lookup), and state the **deletion test forward** in one line.

## Testing strategy: replace, don't layer

- Old unit tests on shallow modules become waste once tests at the deepened module's interface exist. Delete them.
- Write new tests at the deepened module's interface. The **interface is the test surface**.
- Tests assert on observable outcomes through the interface, not internal state.
- Tests should survive internal refactors. If a test has to change when the implementation changes, it tests past the
  interface.

## Recognizing shallow modules

```ts
class UserService {
    updateProfile(userId, flag) { ... }  // shallow: just routes calls
    changePassword(userId, flag) { ... } // shallow: just routes calls
    deactivate(userId, flag) { ... }     // shallow: just routes calls
}
```

Three thin methods orchestrate `UserRepository`, `EmailClient`, and `AuditLogger`: a **shallow module** with a wide
interface and little owned work. Every consumer couples to the orchestration details. Tests must mock all three
collaborators. Tech debt accumulates as flag combinations multiply. The **deep-module** refactor hides the orchestration
and downstream coupling behind one `applyUserAction({userId, action, context})` method with a narrower interface.

## Exploration friction signals

Explore organically, not by rigid heuristics. Note where you feel friction:

- Where must you bounce between many small modules to understand one concept?
- Where are modules **shallow**, with an interface nearly as complex as the implementation?
- Where were pure functions extracted just for testability while the real bugs hide in how they're called (no
  **locality**)?
- Where do tightly-coupled modules leak across their seams?
- Which parts of the codebase are untested, or hard to test through their current interface?

When refactoring a real diff or existing code:

- Read the principles index first per [principles-check.md](../../routing/references/contracts/principles-check.md), and
  read any shortlisted principle leaf **in full** before citing it or applying its self-test questions against the code
  or diff.
- Present numbered candidates using the owning context's canonical glossary terms in natural-language prose (placing any
  ADR-conflict marker cleanly inside the candidate entry without hedging), and end **strictly** at the blockquoted
  `❓`/`➡️` candidate selection prompt. On this initial candidate-list turn (including in read-only sessions), include
  **zero** module-shape proposals, **zero** entry-point, interface, or seam sketches, and **zero** edit or
  implementation plans before the user picks.
- When the user replies naming a candidate by number (e.g., `"1."` or `"1"`), treat that reply as an immediate confirmed
  pick—never re-ask which candidate they want: move directly into grilling **and** dependency classification (including
  placing any `true-external` dependency behind a private injected seam with a test mock) in that same turn. On the
  refactor path, never write or propose writing glossary files before asking permission.
- If source files cannot be read directly or tools cannot inspect code (including right after `"just pick one"` or
  accepting the recommended area), present marked-`unverified` candidates grounded **strictly in supplied facts** and
  any read glossary in **that same turn**—never ask the user to paste command output or code, and never invent
  unsupplied code facts.

## Grilling examples

- **Glossary vocabulary in candidates:** use the owning context's domain terms in the natural-language prose of
  **Problem**, **Solution**, and **Benefits** (not only inside code identifiers)—if the glossary defines "Order," say
  "the Order intake module," not "the FooBarHandler" or "the Order service." Never include method signatures or
  interfaces before the user picks a candidate.
- **Glossary conflict question:** "The glossary defines 'cancellation' as X, but you mean Y. Which is it?" (Recommend
  keeping the existing glossary definition and naming a new term for the new meaning.)
- **Overloaded term question:** "'Account' is used for two concepts—is this the Customer or the User?" When a user uses
  one domain noun for two distinct concepts (such as a customer-facing document and a retry/delivery attempt), challenge
  it with a `❓`/`➡️` split question **before** attaching any field, design detail, or glossary relationship—never
  silently write the overloaded relationship into the glossary. Invent concrete scenarios that force precision about
  where one concept ends and the next begins.

## The scrap trigger

A settled design is wrong when implementation repeatedly produces the **same shape of trouble**—a pattern of friction,
not single hard cases. Tells:

- The same shape of workaround, repeated across unrelated callers.
- Multiple unrelated edge cases that all need special-case branches.
- Types that need escape hatches (`any`, casts, optional fields always set in practice) to compile.
- Callers that have to know the module's internal rules to use it.
- Two or more independent implementation deviations of the same shape.

When the trigger fires:

1. If code is available, spot-check the callers and types before declaring "no pattern".
2. Scrap deliberately; add no more point fixes.
3. Re-explore what was built (Step 1).
4. Redesign with the implementation lessons as day-one constraints, not vibes.
5. Subtract before you add: make the new sketch smaller than the old one before it grows, and show the subtraction
   explicitly (for example, counting entry points and fields against the scrapped design).
6. Re-run the design-it-twice comparison in Step 3 and put the scrapped shape and reason **inside the new settled-design
   summary block itself** (not only in earlier Diagnosis or preamble).

## Settled-design summary

Build the settled-design summary directly from every decision already settled in the session, placing every item below
**strictly inside the `## Settled design` block** (never in preamble text above the `## Settled design` heading or only
in earlier Diagnosis prose):

- chosen candidate interface, private seam, production and mock/in-memory adapters, and surviving interface tests
- **every alternative weighed during grilling** (such as injected seam vs direct construction, identity choices, or
  stored vs derived fields — never "none recorded" when options were weighed)
- any user override (**`against the recommendation`**) and any waiver line
  (`Waived by the user: <what> — <reason or none given>`), strictly inside `## Settled design` (never above the heading)
- any **scrapped shape and reason** when redesigning after the scrap trigger
- every decision record handed to `docs` in this session

Mark only genuinely remaining unknowns as open—never omit the interface, seam, adapters, or surviving tests from the
summary, even when the user ends grilling early.
