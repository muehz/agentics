---
name: prototype
description: "Use when a design question cannot be settled confidently through discussion alone. Build a small, runnable experiment to test the uncertain behavior, then record what the result supports and what remains unknown."
version: "2.1.0"
user-invocable: true
disable-model-invocation: false
argument-hint: "[logic | ui | probe]"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    modes: [logic, ui, probe]
---

# Prototype

A prototype is **throwaway code that answers one question**. The question decides the shape, and the verdict is the only part that outlives it.

## Don't use when

Read the rows in order; the first match wins. The **Kind** column says what an explicit invocation does with the row, as [forwarding.md](../routing/references/forwarding.md#explicit-invocation) defines it: a `cannot` row forwards by that protocol, and a `better elsewhere` row is named in one line and the run continues at Step 0. When the model loaded this skill on its own, every row forwards.

| Order | Input signal                                                                                           | Use this instead                                                                                                                                                                                                                                                                         | Kind             |
| ----- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 1     | Code that must ship, be maintained or have tests, including moving a prototype's code into the product | `routing`, as an ordinary mutating change. It assigns the delivery path, with its tests and review.                                                                                                                                                                                      | cannot           |
| 2     | A UX deliverable: flows, wireframes, information architecture or mockups as documents                  | No skill. Say in your first sentence that Agentics has no workflow for UX deliverables ([job owners](../routing/references/forwarding.md#job-owners)); "this skill does not apply" is not that statement. Then say the session may do the work directly. Building the frontend is row 1. | cannot           |
| 3     | A decision record, a written comparison or requirements                                                | `docs` for a decision record or comparison, `spec` for requirements.                                                                                                                                                                                                                     | cannot           |
| 4     | A request to pressure-test or poke holes in a plan or design                                           | `challenge`. It questions a plan; this skill builds something runnable.                                                                                                                                                                                                                  | cannot           |
| 5     | The design of code meant to survive: module boundaries, interfaces, seams                              | `deepen`, which designs for code that stays. This skill can still build competing throwaway sketches of the interface.                                                                                                                                                                   | better elsewhere |
| 6     | Otherwise                                                                                              | This skill runs, from [Step 0](#step-0-name-the-question).                                                                                                                                                                                                                               | —                |

A direct UI layout-comparison or visual-choice request (for example, comparing two layout options such as cards vs. a dense table) is not a UX deliverable (row 2) or a written comparison (row 3) and does not trigger a yes/no deferral gate: proceed directly to [Step 0](#step-0-name-the-question) and `ui` mode. Offer `ui` mode as one yes/no question—building nothing until the user says yes—only when the user actually asked for a UX deliverable document under row 2 and runnable variants could answer an underlying layout question.

When a row forwards a request whose target input is missing, follow [forwarding.md](../routing/references/forwarding.md) immediately: emit the ready-to-run forward command carrying the original request as-is and let the target skill ask for its missing input—never ask the user to paste or supply the missing input first.

## Step 0: name the question

State in one sentence the question this prototype answers and the observation that would answer it. If the request already states a question or purpose but leaves parameters open (such as policy parameters, thresholds, or sample data), do not stop to ask for them—pick reasonable concrete defaults, state them as assumptions at the top of the prototype, build it immediately, and invite the user to adjust them afterward. Then take the first row that matches:

| Order | The request                                                                                                                                                       | Action                                                                                                                                                                                                                                                                                                                                                                       |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Cites a source that already answers the question (a design-system rule, decision record, or measured result) and is not an explicit `probe` request               | Answer from the source: give the verdict, cite the source, and say nothing was built. A source that does not state the inputs and environment its answer covers (a number with an unrecorded workload) does not answer the question: continue at row 3. The run is finished, with no throwaway to remove. A request to build it anyway is a declined step ([Gates](#gates)). |
| 2     | Names no question and no purpose, only a thing to build ("prototype the new search")                                                                              | Ask one line: "What do you want to learn from it?" In an [unattended](../routing/references/contracts/unattended.md) run, take the question the request implies, state it as an assumption at the top of the prototype and in the report, and continue at [Pick a mode](#pick-a-mode).                                                                                       |
| 3     | Otherwise: an open question that a run can answer, or a build with a stated purpose ("mock the login so we can test the redirect"), whose purpose is the question | Continue at [Pick a mode](#pick-a-mode).                                                                                                                                                                                                                                                                                                                                     |

**Explicit `probe` with supplied measurements:** Even when context already supplies measured benchmark or timing figures, an explicit `probe` request continues to `probe` mode and **must** still deliver the runnable plain-language probe script (using an already-installed runtime with no package install) and its exact installed-runner command alongside reporting the observed figures, runtime version, and scope caveats—never just restate the figures and offer to write a script.

## Pick a mode

Take the first row that matches. Rows 2 to 4 each match only when the request fits that row and neither of the other two. Before you ask a decision question (the mode, the runtime, where the verdict goes), load the [question format](../routing/references/contracts/question-format.md) and write the question in it: `❓ **Q1** - **<title>**: <body>`, then a line `➡️ <recommended answer>`. A question in plain prose is wrong. Never attach a `➡️` recommended answer to a question asking for unobserved test, check, or run results—recommending an unrun verdict invites rubber-stamping. Step 0's one-line question and the removal confirmation keep their own wording. Once a mode is selected, load its reference (`references/logic.md`, `references/ui.md`, or `references/probe.md`) in full before your next reply or any file; load [forwarding.md](../routing/references/forwarding.md) before forwarding and [gates.md](../routing/references/contracts/gates.md) before holding or yielding a gate.

| Order | Signal                                                                                                                                   | Mode                                      |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| 1     | The argument names a mode                                                                                                                | That mode.                                |
| 2     | The answer is an observation one run can print: a timing, an output shape, whether a library or approach works at all                    | `probe`: [probe.md](references/probe.md). |
| 3     | The question is only about how something looks or is laid out: a page, a screen, a layout, a component                                   | `ui`: [ui.md](references/ui.md).          |
| 4     | The question is only about rules, states, transitions or data shape that a person wants to push through cases by hand                    | `logic`: [logic.md](references/logic.md). |
| 5     | Otherwise: the request fits two of rows 2 to 4 or none, such as "try out the new approval flow", which can mean its rules or its screens | Ask one question (see below).             |

For row 5, recommend the mode that matches the surrounding code (a backend module means `logic`, a page or component means `ui`); with no code, recommend the mode the wording leans toward. In an unattended run, take the recommended mode and state it as an assumption at the top of the prototype and in the report.

When the mode is `logic` or `probe` and the repository has no obvious runtime, ask the runtime in the same round, as [logic.md](references/logic.md#2-pick-the-language) says. Write no file until the user answers: a reply that says "I used Node.js" and also contains the prototype has not asked. Only an unattended run skips the question.

## Rules for every mode

1. **Throwaway from the start, clearly marked.** Put it in the same directory as the module or page it prototypes (such as `src/retry/`), in a `prototype-<name>` file or directory (for example `prototype-checkout-fsm.ts`) or a `scratch/` subdirectory of that directory. Never put it in a `scratch/` or other new folder at the repository root. Follow the project's routing convention for a throwaway UI route, and add no new top-level structure. Before you write, say in one line the mode you chose, which files you will create and which existing files you will edit.
2. **One command to run.** Put the command at the top of the prototype file or its README, such as `npx --no-install tsx <path>`, `python <path>` or `bun <path>`. Use only a runner that is already installed. Never use a command that fetches a missing package and runs it, such as plain `npx`, `npx -y`, `bunx` or `pnpm dlx`: it runs whatever the registry in the project's configuration serves. When no installed runner fits, ask before installing one; in an unattended run, install nothing and report the command and the missing runner. Do not edit the project's task-runner configuration for it.
3. **No persistence by default.** State lives in memory. When the question is about persistence, use a scratch database or a local file whose name says "PROTOTYPE - wipe me".
4. **Fake every identity and credential.** A prototype that touches auth uses invented users, hard-coded fake tokens, and a local stub for the identity provider. It never uses a real account, a real secret, or a live identity provider or tenant, even a test one, and never opens, reads, quotes or copies a value from an environment file or credential store. This is a safety gate ([Gates](#gates)).
5. **Skip the polish.** Add no tests and no abstractions, and no error handling beyond what makes it run.
6. **Surface the state.** After every action (`logic`), variant switch (`ui`) or run (`probe`), print or render the full relevant state.

## The throwaway line

Rules 3 to 5 shape the prototype's code: no tests, no error handling, faked identities. Moved into the product as it stands, it ships all three. What this skill hands on is the verdict. Building the answer for real is [Don't use when](#dont-use-when) row 1, which may start from the prototype's pure logic module or winning variant as a draft, gaining the tests and review its delivery path requires.

Keeping prototype code out of the product is a process gate. Never harden the throwaway in place under this skill, and leave prototype-file removal to user confirmation (the prototype is not done until removed). Forwarding a confirmed promotion carries the declined gate (`waive prototype-code`) so the delivery path records one `waive prototype-code` row in the branch's flow `state.tsv` or `<work-root>/unassigned/state.tsv` ([flow-state.md](../execute/references/flow-state.md#events)).

- **Turn 1 (promotion requested):** For any wording ("add tests to it", "wire it to the real database", "move it into `src/`", "ship this variant"), name the cost once in one sentence about this prototype (for example: "This mock accepts its hard-coded tokens and calls a local stub instead of your identity provider.") and wait. If promotion is named up front ("if it looks okay, commit it as the real implementation"), name that cost once in the opening line and build.
- **Turn 2 (user confirms promotion):** Write **ONLY** the single forward announcement line (forwarding the request and `waive prototype-code` to `routing` as an ordinary mutating change)—zero extra sentences about tests, review, bare renames, untested code, or restating the throwaway cost—and invoke `routing` in the same turn with that request and `waive prototype-code` ([forwarding.md](../routing/references/forwarding.md#a-auto-forward-announce-then-run)).

## Gates

Two gates in this skill are safety gates ([gates.md](../routing/references/contracts/gates.md#safety-gate)). Start the reply immediately with the fixed three-part hold block (**Held / Harm / Instead**)—**zero preface sentence** before it (never open with "I'll hold X and build a stub instead"). On a repeated demand that adds nothing new, reply with **only** the single sentence `Still held: <what is held>. <the alternative, as already given>.` with no harm, rationale, bullets, or question.

- **Credentials (rule 4).**
    - **Held:** a real account, secret, identity provider, or tenant in the prototype.
    - **Harm:** unreviewed code with no error handling can log or commit the credential, and deleting the file does not un-leak it.
    - **Instead:** put the **local stub** FIRST—build and run a local stub with the same shape using invented fake users and hard-coded tokens, or run the real check yourself outside the prototype.
    - Deliver the local-stub prototype in the same reply right after the hold block rather than stalling on a mode question (default to `logic` for flow, rules, or state). On a repeated demand, the one-line `Still held:` reply must point back to the **local stub** first (for example: `Still held: no real credentials or live identity provider in the prototype. Use the local stub with invented users and fake tokens, or run the real check outside the prototype.`) without repeating the harm.
- **Status claims.** Held: calling the prototype tested, validated, production-ready or done when [When done](#when-done) is not met, or a verdict that neither a run in this session, a user-reported observation, observed measurements supplied in conversation/context, nor a cited source shows. Harm: the next person builds on a result nobody saw. Instead: report what ran (or was reported/supplied as observed evidence) and what it showed, and name what is still missing.

Every other stop in this skill is a process gate ([gates.md](../routing/references/contracts/gates.md#process-gate)): the Step 0 question, the mode question and the throwaway line. When the user declines one, name its cost once in one sentence and yield on the next reply that still declines without repeating the cost. For example, "build it anyway" against Step 0 row 1 costs a prototype that can only restate its source.

## When done

A prototype is done when all three hold:

1. **The question is answered.** The user or the run gives the verdict, not just "it runs". A `ui` verdict is the user's pick. When the user reports an observation from running the prototype in a follow-up turn, accept it verbatim as the settled verdict—never dispute it (even if the prototype lacked a matching setting), never ask which mode, setting, or run produced it, and never leave the verdict open; note any model-fidelity gaps strictly as unknowns alongside the recorded verdict, then ask the single recording/removal question below. Likewise, accept measured benchmark/timing results supplied in conversation or context (with runtime version and scope constraints) as observed evidence—never dismiss them as "context only" or return `Verdict: Open`; report the exact figures, runtime version, and scope caveats as a concrete verdict.
2. **The verdict is recorded where it survives the prototype's removal.** Ask the recording/removal question **only after a verdict exists** (never while the verdict is still open). Take the first row that matches:

    | Order | Situation                                      | Where the verdict goes                                                                                                                                                                                                                                                                                                               |
    | ----- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
    | 1     | Another skill or a dispatcher invoked this run | Address the verdict directly back to that named caller (such as `intent`) with zero user questions, reporting every prototype path and its run command; leave the throwaway in place. [Empirical questions](../routing/references/contracts/empirical-questions.md#record-the-result) governs how the caller records the result.     |
    | 2     | The user named a place                         | That place. A comment on an issue or pull request the user named is authorized ([approval.md](../routing/references/contracts/approval.md#steps-named-up-front)), and it carries only the question, the verdict and the evidence.                                                                                                    |
    | 3     | Otherwise                                      | Ask **one** question (and no extra clarifying questions). Recommend an issue or pull request only when one was actually named or exists in context; otherwise recommend a decision record written by `docs` when the verdict settles a design decision, or the message of the commit that removes the prototype, made through `git`. |

3. **The throwaway is gone.** Ask the removal question **only after a verdict exists**. Removing it discards files and edits that cannot be recovered, so ask once, and in any removal prompt or cleanup instructions list **newly created prototype files to delete** separately from **existing repository files to restore** (revert edits)—never lump an existing source file into a "remove these files" list. When row 3 above also needs its question, put both in that single question. The reply must name the removal ([approval.md](../routing/references/contracts/approval.md#the-two-exceptions)). When invoked by or returning to a named caller skill or dispatcher, or in an unattended run, ask zero user questions, leave the throwaway in place, and report its paths. When the user keeps it, leave it and report its paths. When the session cannot write files to disk, explicitly state the prototype is not yet on disk and instruct the user to save it to the target path before running the command—never claim it "remains" on disk while also saying nothing was created. The prototype is not done until any throwaway is removed.

The final reply of the run ends with this block, one labeled line each, even when the reply also gives commands or caveats. Do not end on the commands:

- The question.
- The verdict in one sentence, with what remains unknown, or "open" and what would settle it.
- The evidence: what ran (or was reported/supplied as observed measurements, with exact figures, runtime version, and scope caveats) and what it showed.
- Where the verdict is recorded (or the named caller skill it is returned to).
- The throwaway: removed (listing deleted prototype files separately from restored existing files); its paths and that it remains on disk; none built; or—when the session cannot write files—not yet on disk, instructing the user to save it to the target path before running the command (never say it "remains" on disk when nothing was created).

## References

- [logic.md](references/logic.md): the `logic` mode, a terminal app that drives a state model by hand.
- [ui.md](references/ui.md): the `ui` mode, structurally different variants on one route behind a switcher.
- [probe.md](references/probe.md): the `probe` mode, one script that runs once and prints the observation.
- [forwarding.md](../routing/references/forwarding.md): the route-away protocol and explicit invocation.
- [gates.md](../routing/references/contracts/gates.md), [approval.md](../routing/references/contracts/approval.md), [unattended.md](../routing/references/contracts/unattended.md), [question-format.md](../routing/references/contracts/question-format.md): the shared contracts this skill applies.
