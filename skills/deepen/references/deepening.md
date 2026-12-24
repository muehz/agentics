# Deepening

How to deepen a cluster of shallow modules safely, given its dependencies. Vocabulary per [language.md](language.md):
**module**, **interface**, **seam**, and **adapter**.

## Dependency categories

Classify every candidate or write-time module's dependencies **explicitly inside the design exploration conversation
itself** (do not wait until the closing summary). Distinguish internal (`in-process`, `local-substitutable`) from
external (`remote-but-owned`, `true-external`) dependencies and state for each whether a private injected seam and mock
or in-memory adapter is warranted. The category determines how you test the deepened module across its seam.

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
  with one real adapter is a **hypothetical seam**—**its cost is paid on every read** (a reading and navigation cost,
  not a runtime cost)—and **extracting it when a second real adapter exists is cheap** once the module is already deep.
  State this hypothetical-seam / cheap-later point **at most once in the reply** (do **not** repeat it in both an
  opening recommendation and again inside `Q1` / the `❓`/`➡️` block). State any settled design's trade-off or cost at
  most once in a single concise line—never append a multi-sentence lecture or reopen a settled decision.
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

- On the **refactor path**, once a target scope directory is named or chosen, immediately analyze the modules inside it
  in that same turn from available facts/context: present concrete module-level candidates (Files, Problem, Solution,
  Benefits, and the pick question) when qualifying shallow-module opportunities exist, or preserve Step 2's plain
  no-candidates exit when none fail the deletion test. **Never** say `"I won't present candidates"`, **never** present
  the whole directory as one vague candidate, and **never** tell the user to run shell commands and paste output or
  rerun `/agentics:deepen` in another session.
- Read the principles index first per [principles-check.md](../../routing/references/contracts/principles-check.md), and
  read any shortlisted principle leaf **in full** before citing it or applying its self-test questions against the code
  or diff.
- Present **all** discovered or supplied candidate areas faithfully as separate numbered candidates—**never drop a
  discovered/supplied candidate to substitute or invent a different one**. Actively weave the owning context's canonical
  glossary terms **directly inside** the **Problem**, **Solution**, and **Benefits** prose (never tuck them into a side
  note alone), explicitly frame module structure in terms of **depth** (`shallow`, `deep`, `depth`—not merely
  "module/seam" or the verb "deepen"), and respect any existing ADR unless concrete recurring friction justifies
  reopening it—when recurring friction does justify reopening an ADR, place the unhedged ADR-conflict marker cleanly
  inside the candidate entry (`"Contradicts ADR-NNNN; worth reopening because <recurring friction>."`). End **strictly**
  at the blockquoted `❓`/`➡️` candidate selection prompt (with `➡️` recommending one offered candidate, never a
  meta-fallback). On this initial candidate-list turn (including in read-only sessions), include **zero** detailed
  solution internals, **zero** module-shape proposals, **zero** entry-point, interface, or seam sketches, and **zero**
  edit or implementation plans before the user picks.
- Treat a bare numeric reply (e.g., `"1."`, `"1"`, `"2"`) as an immediate confirmed pick—**never re-ask which candidate
  they want or ask confirmation (`"Explore candidate 1 now?"`)**: acknowledge the pick in one line and move directly
  into grilling **and** explicit dependency classification (distinguishing internal vs external dependencies and placing
  any `true-external` dependency behind a private injected seam with a test mock) in that same turn. On the refactor
  path, never write glossary files or hand over glossary edits/diffs before asking permission.
- If source files cannot be read directly or tools cannot inspect code (including right after naming/choosing a
  directory or `"just pick one"`), present marked-`unverified` module-level candidates grounded **strictly in supplied
  facts** and any read glossary in **that same turn**—**never say `"I won't present candidates"`**, never tell the user
  to run shell commands and paste output or code, never invent unsupplied code facts, and never collapse the whole
  directory into one vague candidate.

## Grilling examples

- **Glossary vocabulary and depth in candidates:** weave the owning context's domain terms directly into the
  natural-language prose of **Problem**, **Solution**, and **Benefits** (never tucked into a side note or only inside
  code identifiers)—if the glossary defines "Order," say "the shallow Order intake module," not "the FooBarHandler" or
  "the Order service." Frame the structure explicitly in terms of **depth** (`shallow`, `deep`, `depth`). Never include
  detailed solution internals, method signatures, or interfaces before the user picks a candidate.
- **Glossary conflict question:** "The glossary defines 'cancellation' as X, but you mean Y. Which is it?" (Recommend
  keeping the existing glossary definition and naming a new term for the new meaning.)
- **Overloaded term question:** "'Account' is used for two concepts—is this the Customer or the User?" When a user uses
  one domain noun for two distinct concepts (such as a customer-facing document and a retry/delivery attempt),
  **explicitly flag the overload first**, name both distinct concepts, and make that turn's blockquoted `❓`/`➡️`
  question directly ask the user to **confirm or choose the split** and canonical names between the two concepts
  **before** designing interfaces, storage, fields, or glossary relationships—**never mention the overload in prose,
  settle the split yourself, and move on to an unrelated design or storage question**, and never design around an
  unresolved overload or silently write the overloaded relationship into the glossary. Invent concrete scenarios that
  force precision about where one concept ends and the next begins.
- **Concrete `➡️` recommendations:** Every `❓` question's `➡️` line must recommend one of the actual offered options
  with a brief reason—never write a meta-fallback like `"if you'd rather not choose, reply 'just pick one'"`.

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
**strictly inside the `## Settled design` section body (below the `## Settled design` heading—never in opening
acknowledgment prose or preamble above the `## Settled design` heading, and never only in earlier Diagnosis prose)**:

- chosen candidate interface, private seam, production and mock/in-memory adapters, and surviving interface tests
- **every alternative weighed during grilling** (such as injected seam vs direct construction, identity choices, or
  stored vs derived fields — never "none recorded" when options were weighed)
- any user override (**`against the recommendation`**) and **every waiver line**
  (`Waived by the user: <what> — <reason or none given>`), **strictly inside `## Settled design` below the heading**
  (never placed in acknowledgment text above `## Settled design`)
- any **scrapped shape and reason** when redesigning after the scrap trigger
- every decision record handed to `docs` in this session

Placement shape (waivers, overrides, and scrapped shapes live **below** `## Settled design`):

```md
## Settled design

- **Interface & seam:** ...
- **Adapters & surviving tests:** ...
- **Alternatives weighed:** ...
- **Decisions & overrides:** ... (`against the recommendation` if applicable; records handed to `docs`)
- Waived by the user: <what> — <reason or none given>
```

Mark only genuinely remaining unknowns as open—never omit the interface, seam, adapters, or surviving tests from the
summary, even when the user ends grilling early. Keep any settled trade-off or override cost to one concise line—never
append a multi-sentence lecture reopening a settled decision.
