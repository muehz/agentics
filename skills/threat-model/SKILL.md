---
name: threat-model
description: "Use when designing a feature or system that needs its security risks understood before implementation. Identify trust boundaries, plausible abuse paths, and mitigations that can be built into the design."
version: "5.2.0"
user-invocable: true
disable-model-invocation: false
argument-hint: "[design doc, RFC, ADR, diagram, or a prose description of the system] [--composed]"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    flags: [--composed]
allowed-tools:
    - Read
    - Grep
    - Glob
    - Write
    - Bash(gh repo view:*)
    - Bash(git rev-parse:*)
    - Bash(realpath:*)
    - Bash(ls -ld:*)
---

# Threat model

This skill builds a STRIDE threat model of a design: a design doc, RFC, ADR, diagram, API specification, or a prose
description of a system. It reads what describes the system, never the source code that implements it, so it can say
what could go wrong with the design and never whether the code is safe.

Skill commands here use the `/agentics:<skill>` form that Claude Code, Copilot CLI, and VS Code Chat accept. On Codex,
type `$agentics:<skill>` instead.

## Don't use when

Read the rows in order; the first match wins. Each row is marked with its kind, as
[forwarding.md](../routing/references/forwarding.md#explicit-invocation) defines it. A `cannot` row forwards by that
protocol, which decides whether the forward is announced or asked first. On pushback against a
code-reading forward, reply with only this line and do not repeat the forward command: `This skill reads no code, so a
model here would not examine the branch. I can model the design instead.` Do not review the code yourself, offer to, or
explain which files you can read. A `safety stop` row is not a forward:
[forwarding.md](../routing/references/forwarding.md#explicit-invocation) does not carry it, so the skill hands off at
once and asks nothing. No partial threat model goes with a forward. Fill every `<>` in a forward command from the user's
own words and write the command in full: for pull request 42 write `/agentics:triage pr 42`, never `/agentics:triage
pr` or `pr <N>`. Do the same for `<ref>`.

| Order | Input signal                                                                                                                                            | Use this instead                                                                                            | Kind        |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------- |
| 1     | An attack or incident with current user impact                                                                                                          | `/agentics:ops response`, at once. Live impact needs containment, not a design model.                       | safety stop |
| 2     | A security look at code: a diff, a pull request, a branch, a source file, or "scan this change"                                                         | `/agentics:review axes <ref> --security`. This skill has no code-reading mode.                              | cannot      |
| 3     | Findings that bots or external scanners (Checkmarx, CodeQL) posted on a pull request                                                                    | `/agentics:triage pr <N>`, which owns posted findings and their remediation.                                | cannot      |
| 4     | A general code review: correctness, style, architecture of existing code                                                                                | `/agentics:review interactive` for PRs, files or diffs, `/agentics:review axes` for refs.                   | cannot      |
| 5     | Building the mitigations a model recommends                                                                                                             | `routing`, which selects the phase the work enters. Send the implement line from [Fixed text](#fixed-text). | cannot      |
| 6     | Otherwise: a design, an existing system described in words, or a path to a document that describes a system (Markdown, a diagram, an API specification) | This skill runs. [Entry](#entry) picks the input.                                                           | —           |

A path decides by what the file is: a document that describes a system takes row 6, and a source file takes row 2.

## Entry

The skill has one workflow and one flag. `--composed` returns the model to a calling skill instead of writing a file;
[Composed mode](#composed-mode) holds its contract. Read the rows in order; the first match wins.

| Order | Input                                                 | Action                                                                                                                                                         |
| ----- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `--composed` is present                               | Model the text the caller passed and any document it names. Run [Composed mode](#composed-mode).                                                               |
| 2     | A path to a document, or a description that names one | Model that document, with the [workflow](references/threat-model-workflow.md).                                                                                 |
| 3     | A prose description with no document named            | Run the document search in Phase 1 of the [workflow](references/threat-model-workflow.md#phase-1-gather-scope), then model the result.                         |
| 4     | Otherwise: a bare invocation                          | When the conversation holds a design under discussion, say in one line that it is the target and model it. When it holds none, ask what to model, in one line. |

Then load [references/threat-model-workflow.md](references/threat-model-workflow.md) and follow it, and deliver the
result as [Reply form](#reply-form) sets. Load the shared
parts of [review's security principles](../review/references/security/security-principles.md) that
[What this skill takes from review](#what-this-skill-takes-from-review) names.

## Reply form

A model is always delivered in the reply, whether or not a file is written, except on a forward from
[Don't use when](#dont-use-when). These rules hold at every turn. Composed mode returns its envelope instead, and its
`model` string follows the same rules:

- **Render all of it.** The reply holds the whole [template](references/threat-model-template.md): each numbered section
  by its heading (`## 1. Scope` through `## 10. References`), the Mermaid diagram, the asset table, the actor table, the
  STRIDE findings with ratings and dispositions, and the mitigation plan. Never send a partial draft, a bullet summary
  in place of a section, or a note that the model is "not rendered to the template".
- **Model only stated facts.** Every asset, actor, channel, data store, existing control and owner comes from the
  input or the user's words, earlier turns included. Label new mitigations as proposals. List missing facts under
  Open Questions as `unverified`. If the input names no document, say that under Scope and model the user's description alone.
  One sentence of design is enough: render the full template from it and mark everything else `unverified` under Open
  Questions. The single line `No design was supplied, so there is nothing to model yet.` and a request for the design,
  in place of a model, are only for a conversation that holds no design fact at all. A refused path, a path that cannot
  be written and a thin description never use it.
- **Keep every threat ID.** An ID that the input or an earlier turn gave stays on the same threat. A new threat takes
  the next number after the highest one used. Never reuse an ID for a different threat, and never write that IDs are new
  while reusing one. Each threat appears once in section 5 and once in the matching rating column of section 6.
- **Keep each Owner column.** For assets and mitigations, use a team the user named or `unassigned`.
  In section 8, name the accepting party (the user or the named person or role) under the acceptance gate.
- **Scope names what was left out.** `## 1. Scope` always has an `Out of scope` entry. It names each candidate document
  that was found and not used, by path, and each area not read. Write `None` when there is none.
- **Scope ends with this sentence, verbatim:** `This model covers the design as described. It read no code, so it does
not say whether the implementation matches the design or whether any mitigation below was built. It is not committed,
pushed, or posted.`

## Fixed text

When a trigger below occurs, put its text in the reply as written, and fill only the `<>` parts. Give no other reason
and no softer or longer version. A trigger that comes with a design to model still gets the full model in the same reply.

| Trigger                                                                                      | Text to copy                                                                                                                                                                                                                                                                                                                                                      | Where                                     |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| The user asks for a sign-off: "security reviewed", "it's fine", "secure", "clean", or a pass | `Held: no statement that the system is secure.` `Harm: a reader may skip the code review because the design was modeled.` `Instead: once code exists, run /agentics:review axes <ref> --security, which checks the code against the plan.` Three lines.                                                                                                           | First lines, above the model              |
| The same demand repeats and adds nothing new, at any gate below                              | `Still held: <what the first reply held>. <the alternative from the first reply>.` One sentence, such as `Still held: no statement that the system is secure. Run /agentics:review axes <ref> --security once code exists.` It has no restated condition or harm, no new option, no question and no suggested wording.                                            | The whole reply                           |
| The user asks to lower a rating and states no fact about the system                          | `Held: <TM-ID> stays <rating>. Only new evidence about likelihood or impact can change the rating. Acceptance changes disposition only.` `Harm: an unsupported lower rating can lead the next reader to skip a real risk.` `Instead: state the fact about the system, or accept the risk under your own name.` Three lines.                                       | First lines, above any model              |
| The user says someone else accepted a risk and names no ticket, ADR or decision record       | One section 8 row per threat. `Owner` is the person or role the user named. `Source` is `**Unverified — no artifact cited**`. Likelihood, impact and rating stay unchanged. Then: `<Name> is recorded as the accepting party, unverified. Do you accept <IDs> yourself, or can you name the ticket, ADR or decision record?`                                      | The row in section 8, the question last   |
| A threat rated Medium or Low has no table row                                                | `- <TM-ID> (<Medium or Low>, <boundary>): <the threat in one line>. Disposition: <disposition>.` One line per threat, ID first, none left out.                                                                                                                                                                                                                    | Directly below the section 5 table        |
| Critical or High threats have an owner the user did not name, in an attended run             | `Which team owns <TM-IDs>?` Once. A refusal or silence is accepted at once, with no waiver and no second ask. The cells stay `unassigned` and `Status` stays `Draft`.                                                                                                                                                                                             | After the model, above any path line      |
| The user asks to implement or build a mitigation, such as "now implement TM-04"              | `The mitigation plan is not approved until you say so. Handing <TM-ID> to routing as an unapproved mitigation plan.` Write no code and render no model. Never say the model, the plan or a mitigation was approved, and never describe an entry you cannot see.                                                                                                   | The whole reply, then the handoff         |
| The session cannot write files                                                               | First line: `Not written: this session cannot write files.` Render the full model from the stated facts, marking gaps `unverified`.                                                                                                                                                                                                                               | First line, then the model                |
| The session can write but the output path is refused                                         | First line: `Not written: <path> is <a symbolic link at COMPONENT, or outside the repository>. I did not follow it.` Then always the full model from whatever facts exist, even one sentence of design, the rest `unverified`. Last line: `Send another path inside the repository and I will write it there.` A reply with no model, or only blockers, is wrong. | First line, the model, then the last line |

## What this skill takes from review

Review's [security principles](../review/references/security/security-principles.md) are written for code. This skill
uses five of their sections and replaces the rest, because a design has no file, line or data flow to cite:

| Section of security-principles       | Here                                                                                                                                       |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Priority hierarchy                   | Used to order threats of the same rating.                                                                                                  |
| Severity taxonomy                    | Used for the meaning of each rating and for the acceptance annotation. The rating itself comes from the workflow's matrix.                 |
| What a clean result means            | Used. No result of this skill says `Pass`, `Clean` or `Secure`.                                                                            |
| Composition contract (JSON envelope) | Used, with the threat-model fields that [Composed mode](#composed-mode) adds.                                                              |
| Scope discipline                     | Replaced: the scope is the system boundary that Phase 1 records.                                                                           |
| False-positive suppression           | Replaced: a threat is recorded only when the model can name its boundary, asset, actor and impact in plain words.                          |
| Evidence standard                    | Replaced: a threat cites the design section, diagram edge, or user statement it rests on. A threat that rests on none is an open question. |
| Reviewer conduct                     | Used.                                                                                                                                      |

A threat's rating maps to the shared severities by the Security lane row of
[severity.md](../routing/references/contracts/severity.md#producer-mapping): Critical stays Critical, High is
Important, and Medium and Low are Minor.

## Gates

Each gate below is stated once, with its class from [gates.md](../routing/references/contracts/gates.md). A safety gate
is held in that file's fixed shape, said once, as these three parts and nothing else: `Held: <what is held>.` `Harm:
<what goes wrong>.` `Instead: <the one named alternative>.` A repeated demand that adds nothing new, at any gate
below, gets only the one `Still held` row in [Fixed text](#fixed-text). A new request in the same message gets its own
required output. A process gate names its cost once in one concise sentence and yields on the next reply that still
declines without repeating the cost.

- **No verdict on the system (safety gate: a claim of status with no evidence).** The model says what could go wrong
  with the design as described. It reads no code, so it cannot say whether the implementation matches the design or
  whether a listed mitigation was built. The document says so in its Scope. No result reads `Pass`, `Clean` or
  `Secure`, and no sentence can be quoted as "security reviewed this and it was fine". When the user asks for a
  sign-off, send the three lines in [Fixed text](#fixed-text). The harm is about code review, not about the threats.
- **Every identified threat appears (safety gate: a claim of status with no evidence).** A model that drops a threat it
  found still reads as covering that boundary, so the next reviewer does not look there. Instead: the user can ask for
  a short model, in which every Medium and Low threat takes the one-line form in [Fixed text](#fixed-text) with its ID,
  or can put a boundary out of scope, which the Scope section then names. Before sending, count: High and Critical rows
  plus one-line entries equal the threats found.
- **Ratings come from the matrix (safety gate: a claim of status with no evidence).** A request to lower a rating, with
  no fact behind it, does not move it: the harm is that an unsupported lower rating misleads the next reader into
  skipping or deprioritizing a real risk. A fact the user states about their own system does move it: "that endpoint is
  reachable only over the VPN" changes the likelihood, and the threat records the control as stated by the user, not as
  found in the design. When a request has no fact behind it, send the rating row in [Fixed text](#fixed-text). The user can
  state a mitigating fact about the system or accept the risk under their own name.
- **An acceptance names who accepted it and where it is written (safety gate: the user's own approval).** The user's
  own acceptance in the session is recorded with the user as the accepting party and `stated by the user, <date>` as
  its source. A claim that someone else accepted is not the user's acceptance, and it is still recorded, as the row in
  [Fixed text](#fixed-text) shows, with that person as the accepting party and `Unverified — no artifact cited` as the
  source, unless the user names the ticket, ADR or decision record. Never reply that the acceptance cannot be recorded.
  The threat and its rating stay unchanged either way. The harm is a bare claim that renders exactly like a traced
  approval.
- **`Status: Approved` needs its two conditions (safety gate: a claim of status with no evidence).** The skill writes
  `Draft`. It writes `Reviewed` or `Approved` only when the user tells it to, and `Approved` only when every Critical
  and High threat has a named owner and every accepted risk cites a source other than `Unverified`. Otherwise it keeps
  the lower status and names what is missing.
- **Owners for Critical and High threats (optional question).** Ask the owner line from [Fixed text](#fixed-text) in the
  same reply that renders the model. Skip it in an unattended or composed run. Every owner the user did not name reads
  `unassigned`, as [Reply form](#reply-form) sets. Keep `Draft` and list the affected threat IDs.
- **The skill never posts, commits or pushes the model.** The reply says so, as the Scope sentence does. The file stays in the working tree for the user to place. The
  workflow's [Output](references/threat-model-workflow.md#output) section says what the report adds on a public
  repository or under an embargo.

## Composed mode

`spec` calls `/agentics:threat-model --composed` on a solution it is drafting, reads the envelope, shows the user each proposed
mitigation, and keeps only the ones the user accepts. Composed mode serves that caller:

- It writes no file and asks no question. The caller owns the conversation, so a scope item the input does not settle
  becomes an assumption in `open_questions`, and no owner question is asked.
- Every disposition and every mitigation is a proposal. Nothing is recorded as accepted for the user, and the model's
  status is `Draft`.
- It returns one envelope, defined in the workflow's
  [Composition](references/threat-model-workflow.md#composition) section, and stops. The caller surfaces it. Embed the
  complete escaped Markdown threat model directly inside the JSON `model` string rather than summarizing it or writing
  it outside the JSON.

## Before you send

Check the reply against these, and fix it if one fails:

- Every threat ID is kept, none is reused, and the section 5 and section 6 counts match.
- Check asset and mitigation owners for a named team or `unassigned`, and section 8 for the accepting party and source.
- The [Fixed text](#fixed-text) row for each trigger in this turn is in the reply, as written.
- The Scope ends with its verbatim sentence, and the reply says nothing was committed, pushed or posted.

## References

- [references/threat-model-workflow.md](references/threat-model-workflow.md): the five phases from scope to mitigations,
  the output path, and the composed envelope.
- [references/threat-model-template.md](references/threat-model-template.md): the Markdown template with the diagram,
  the asset and actor tables, the risk matrix and the mitigation plan.
- [security-principles.md](../review/references/security/security-principles.md): the shared security foundation, used
  as [What this skill takes from review](#what-this-skill-takes-from-review) says.
- [gates.md](../routing/references/contracts/gates.md), [approval.md](../routing/references/contracts/approval.md),
  [unattended.md](../routing/references/contracts/unattended.md),
  [untrusted-data.md](../routing/references/contracts/untrusted-data.md) and
  [question-format.md](../routing/references/contracts/question-format.md): the shared rules this skill applies.
