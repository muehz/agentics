# Intent: Strengthen Go hook correctness and performance verification

- **Change:** Maintainers can reproduce failures in hook decisions, parsing costs, flow history and release recovery.
- **Why now:** CI fuzzes only two of the six existing Go targets, and local latency measurements cannot enforce a portable work limit.
- **Out of scope:** This effort excludes unrelated subsystems, release redesign, live publication and changes to intended behavior without a separate decision.
- **Risk:** Checks that repeat production assumptions can pass even when a guard or recovery decision is wrong.
- **Source:** The user requested one intent for [#124](https://github.com/muehz/agentics/issues/124) and all five children.

## Problem

Every pre-tool call depends on prompt, consistent parsing. A parser can give the same wrong answer on every run,
and fixed examples cover only some combinations of shell syntax, wrappers and malformed input. The
[validation workflow](../../../../.github/workflows/validate.yml) fuzzes only FuzzParse and FuzzNormalize, leaving
FuzzScan, FuzzReadGit, FuzzCall and FuzzJSONCodecParity without active CI fuzzing. A change that multiplies the
work on a large input can still pass functional tests.

Raw strings represent some closed sets of decisions, including rule severity and outcome kind. An invalid value
can travel between components before a check detects it. Replayed flow histories and interrupted releases also
create combinations of states that individual examples cannot establish are safe to repeat.

## Outcome

Contributors can reproduce a failure from the reported seed, input or transition history and identify the
violated contract. Maintainers can demonstrate that each family of checks detects representative violations.

- [#111](https://github.com/muehz/agentics/issues/111) covers every existing fuzz target plus flow ledger loading,
  settings, path handling and the full pre-tool path. Checks cover panic freedom, determinism, fail-closed handling
  of malformed requests and denials that never echo secret content. CI retains crashing inputs for reproduction.
- [#112](https://github.com/muehz/agentics/issues/112) compares inert examples with real POSIX and PowerShell
  parsers. For each case the hook recovers the same command and arguments or marks the construct opaque so guards
  fail closed. Required interpreters must participate on the designated runners.
- [#113](https://github.com/muehz/agentics/issues/113) demonstrates that replay, repeated headers and interleavings
  of the same combined history preserve flow location and status. Standard shell wrappers preserve command and
  release guard denials. Seeded standard-library generators make failures repeatable.
- [#116](https://github.com/muehz/agentics/issues/116) makes excess allocations and parser or scanner work on
  large inputs fail the standard Go suite independently of machine speed. Maintainers can find the bounds,
  their rationale and the procedure for deliberately revising them.
- [#117](https://github.com/muehz/agentics/issues/117) reduces invalid internal decisions and checks flow approval
  and merge transitions and release recovery against independent models. Repeating or resuming a transition must
  preserve required approvals and completed effects without skipping prerequisites or duplicating work.

## Affected users and systems

Coding assistant users rely on predictable guard decisions and responsive tool calls. Contributors depend on
reproducible CI failures. Maintainers rely on accurate flow state and safe release retries. The affected systems
include Go hooks, provider payloads, the flow ledger, Go and TypeScript checks, and validation and release workflows.

## Constraints

Preserve external representations, provider contracts and existing Go and TypeScript behavior except where a
demonstrated defect violates an established contract. Keep shell comparisons inert and release checks isolated
from publication. Retain deterministic checks on pull requests. Evaluate a longer weekly fuzz run within the
available CI budget. Wall-clock latency alone cannot decide whether parsing work is bounded.

## Decisions

- **Scope (user):** Treat the parent and all five children as one outcome with shared verification.
- **Challenge record:**
    1. The discussion examined the direction, scope, success criteria and risks for `intent.md`.
    2. On 2026-12-27 the user answered one round covering Q1 through Q6.
    3. The user explicitly accepted all six recommendations.
        - Q1. Correct defects required to meet established contracts. Seek a separate decision for new behavior.
        - Q2. Treat the named targets as a minimum and include equivalent gaps within the named subsystems.
        - Q3. Separate domains at compile time, prevent invalid construction where practical and validate external
          inputs while preserving their representations.
        - Q4. Demonstrate that representative violations fail the checks, including transition and work violations.
        - Q5. Bound pull-request feedback time, reserve extended exploration for scheduled runs and measure costs
          before setting numerical limits.
        - Q6. Cover partial completion and recovery across Go, TypeScript and the current
          [release workflow](../../../../.github/workflows/release.md), including attestation within staging.
    4. Three questions remain downstream for spec draft. No direction decisions remain open.
    5. The user ruled out silently changing policy (Q1), relying on self-confirming checks (Q4) and placing
       extended exploration on every pull request (Q5).
- **Next owner (assistant routing judgment):** spec — define the verification contracts, evidence and measured limits.

## Open questions

- **downstream — spec draft:** Which cases, reference results and deliberate violations establish independent
  coverage of parsing, guard decisions, flow histories and release recovery?
- **downstream — spec draft:** Which closed domains and construction boundaries need stronger guarantees, and
  how will compatibility be demonstrated?
- **downstream — spec draft:** What measured allocation, work and CI limits apply, and how should fuzz time be
  divided between pull requests and scheduled runs?
