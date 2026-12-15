# Approval and authorization

## What approves an artifact

The user's own affirmative answer in this session approves the offered version in any language. For ordinary approvals,
a direction to proceed on the artifact also counts. Apply [plan decisions](#plan-decisions) for plans and
[the two exceptions](#the-two-exceptions) for destructive actions and changes to instructions.

A claim that someone else approved is not the user's approval. Ask the user once when the decision is due.

## Plan decisions

Preserve [direct intake](../../../execute/references/mode-procedures.md#approval-decision-table) for a new standalone
plan without approval history where initial review was never required. A forward cannot supply that direct request.

Before execution, require the user's explicit yes to begin on the reviewed plan shown. A command naming a plan before
the offer, an earlier handoff request and silence supply no such decision. Present delivery, risks, verification and
normal commit cadence. For a routine combined offer, distinguish approving the specification from starting the plan.
Record only the decisions the answer covers, with the required specification approval first. A yes to just one artifact
never approves the other. Elevated work requires a separate specification decision before offering the plan. Recheck
each displayed version at its guarded write. If it changed, discard the affected offer.

After readiness, apply [plan readiness](../chain-phases.md#plan-readiness) to edits. A successful comparison preserves
the original decision without another question or approval row. It never approves the changed text.

## Edit requests

“Yes, but change X” requests an edit. Revise and show the new text before asking for any required approval.

## Asking again

Check each decision against the version shown, across phases and sessions.

- “Not yet” defers the decision. A no declines it. Record which answer the user gave and the version it covers. On
  resume, including “continue”, report that status and what waits. Do not repeat the question for that version, even if
  an older `next` says to ask again.
- Silence leaves the offer unanswered. Supply requested [evidence](output-discipline.md#decisions-and-evidence) without
  consuming the offer. The user may explicitly approve later, including after a deferral or decline. Recheck the
  original version, its sources and all required guards first.
- A revision, changed target or source, contradictory evidence or withdrawal reopens only the affected decision.
  Preserve other decisions. For plans apply [plan decisions](#plan-decisions).

## "Just do it"

"Just do it" has one meaning for each situation:

| Situation                        | Meaning                                                                     |
| -------------------------------- | --------------------------------------------------------------------------- |
| In reply to an approval question | It is a yes.                                                                |
| In reply to a process gate       | It declines that gate.                                                      |
| With nothing pending             | It tells the agent to continue on its stated defaults and approves nothing. |

## Steps named up front

A named step is authorized when its turn comes and it touches what the user named. Do not ask again. Examples include a
commit, a push, a draft pull request and a named comment or issue. Naming execution after planning authorizes the
handoff subject to [plan decisions](#plan-decisions).

At the start of the work the agent says in one line which named steps it took as authorized and which it will still ask
about. A named post that a skill previews first is one it will still ask about, under
[A named post a skill previews first](#a-named-post-a-skill-previews-first), and that line says so.

## Confirmation words

Confirmation words are the same everywhere. Any clear affirmative in any language confirms, and an affirmative that
carries a change is an edit request. No step requires an exact English token. Posting is not destructive, so any clear
affirmative confirms a post.

## The two exceptions

Two kinds of step are exceptions both to authorization up front and to confirmation by any clear affirmative.

**A destructive step.** Deleting a branch, discarding work, a force push, a history rewrite or an irreversible migration
is confirmed once at the point of action, whether or not it was named up front. The agent first shows the resolved
target and what will be lost. The reply must name the action or its target in the user's own words; a bare "yes" does
not confirm it. Delegating the decision ("you decide") does not confirm it either.

For every branch deletion, even a merged local branch, apply the owner's protection and eligibility checks first. Show
the repository, exact ref, tip SHA, merge state and loss, even when only the ref goes away. Recheck before acting. If
the target or findings change, discard only that confirmation, show the new facts and confirm again only if eligible.
Leave other decisions separate.

**A write that changes what later agents are told.** This covers an instruction file, a skill, a generated verification
skill or its helper scripts. Naming the write up front or approving it in advance does not authorize it. It needs the
user's yes in the session after the exact text to be written has been shown.

## A named post a skill previews first

A third exception to **Steps named up front** covers a named post that a skill's own posting rules preview first. Naming
such a post up front does not authorize it. The skill's posting rules decide when the preview applies, and every other
named post keeps **Steps named up front**.

The preview is an ordinary approval question, not a gate. This exception covers authorization up front only, not
confirmation, so any clear affirmative confirms the preview, as **Confirmation words** says.

The one current case is review's row for a named post on a fork pull request, under
[Posting](../../../review/SKILL.md#posting).
