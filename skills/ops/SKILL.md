---
name: ops
description: "Use when an outage or security incident needs coordinated response: contain the impact, restore service, and preserve evidence. Also use for postmortems, incident drills, and runbooks. Ordinary development failures belong to diagnose."
version: "2.2.0"
user-invocable: true
disable-model-invocation: false
argument-hint: "response | postmortem [incident-id] | drill [scenario | runbook-path] | author [from-postmortem <id> | <name>] | audit [path]; aliases: live/now/active→response, retro/pm→postmortem, tabletop/gameday/exercise/test→drill, create/new→author, review/check→audit"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    modes: [response, postmortem, drill, author, audit]
    mode-aliases:
        live: response
        now: response
        active: response
        retro: postmortem
        pm: postmortem
        tabletop: drill
        gameday: drill
        exercise: drill
        test: drill
        create: author
        new: author
        review: audit
        check: audit
---

# Ops

Responds to incidents, runs postmortems and drills, and maintains runbooks. Reliability (outages, regressions, data integrity) and security (breach, exploit, leaked credential) branch at declaration.

Use the [host's command syntax](../routing/references/contracts/output-discipline.md#skill-command-syntax) for handoffs (`/agentics:<skill>` on Claude Code, Copilot CLI and VS Code Chat; `$agentics:<skill>` on Codex; `/<skill>` on Antigravity; keep mode and flags).

## Don't use when

Current user impact, full or partial, triggers the [safety stop](../routing/references/forwarding.md#explicit-invocation). Start `response` immediately per [Which mode?](#which-mode). Otherwise read from the top; first match wins. **Kind** governs explicit invocation per [forwarding.md](../routing/references/forwarding.md#explicit-invocation): `cannot` forwards; `better elsewhere` is named in one line up front and runs here. On model auto-load, every row forwards.

| Input signal                                                                            | Use this instead                         | Kind             | Why                                                                                        |
| --------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------ |
| A bug, test failure, or regression to root-cause, with no current user impact           | `diagnose`                               | better elsewhere | Under explicit `response`, state in one line up front `diagnose` fits better, then run P4. |
| A proactive threat model of a design, with no active incident                           | `threat-model`                           | cannot           | This skill responds to incidents; it does not assess a design.                             |
| Proactive code security review naming security, a vulnerability, or a class like auth   | `/agentics:review axes --security`       | cannot           | Code-scoped security review belongs to `review`.                                           |
| A pull request or diff to review for bugs or logic errors, with no active incident      | `/agentics:review interactive`           | cannot           | Review gives a local verdict on the PR or diff.                                            |
| Pull request findings or check-run failures that have not reached users                 | `triage`                                 | cannot           | A flagged PR or failing check is a signal, not an incident, until users are affected.      |
| Prose or reference docs: README, guide, architecture explainer, or endpoint/OpenAPI ref | `docs`                                   | cannot           | A runbook is a procedure under pressure, not reference or training material.               |
| System/process change needing approval, impact analysis, or a change-board rollback     | `/agentics:gate change`                  | cannot           | That is a change record, not a repeatable operational procedure.                           |
| Committing a runbook file or closing out its branch                                     | `/agentics:git commit`, `/agentics:gate` | cannot           | Those land the content. This skill produces it.                                            |

## Workflow

Once mode is known, load [references/shared-principles.md](references/shared-principles.md) (severity, branch, roles, blameless rule, evidence, runbook rules) and the mode's workflow file. Announce the mode in one line, once. Track [phases and checklists](../routing/references/contracts/workflow-steps.md) without delaying containment.

Use [question-format.md](../routing/references/contracts/question-format.md) for every numbered decision question in one blockquote, keeping number and title in **separate** bold spans: `❓ **Q1** - **Title**:` (NEVER `❓ **Q1 - Title:**`), always followed by a `➡️` recommendation line. Reuse settled answers; group independent choices in one round. For active incidents give containment first and follow the branch sequence below, including its rules for uncertainty.

### Which mode?

Read the rows from the top; the first match wins.

| Order | The invocation or the conversation                                                                                       | Mode                        |
| ----- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| 1     | Production or users affected now ("down", "outage", "breach", "paged", "alert firing"), no resolution language, no drill | `response`                  |
| 2     | Its first word is a mode or an alias from the frontmatter                                                                | that mode                   |
| 3     | Describes a resolved incident ("is over", "resolved", "restored") or asks for a retro or postmortem                      | `postmortem`                |
| 4     | Asks to rehearse or exercise (drill, tabletop, game day)                                                                 | `drill`                     |
| 5     | Asks to check, audit, or review an existing runbook                                                                      | `audit`                     |
| 6     | Asks to write a runbook                                                                                                  | `author`                    |
| 7     | Otherwise                                                                                                                | ask the mode question below |

A drill scenario's name ("region outage") and a past incident are not current impact, so row 1 does not take them. A request that matches row 1 never waits for a mode question: `/agentics:ops new outage in checkout` is `response`.

With row 7, call no tools, load no reference and draft nothing before the answer:

> ❓ **Q1** - **Mode**: Respond to an active incident (`/agentics:ops response`), write a postmortem (`/agentics:ops postmortem`), run a drill (`/agentics:ops drill`), write a runbook (`/agentics:ops author`), or audit one (`/agentics:ops audit`)?
>
> ➡️ The mode the conversation points at: postmortem when an incident was just resolved, audit when a runbook path is in context; `response` when nothing points, because a missed active incident costs more than a downgrade.

Follow [output discipline](../routing/references/contracts/output-discipline.md#verbatim-drafts-and-zero-placeholders). In working drafts mark each missing fact `[open: …]` with the specific gap. Preserve template parameters and required GAP labels. Use `[redacted]` for withheld sensitive values.

### /agentics:ops response

Coordinate an active incident: declare, assemble, contain, resolve, and hand off. Follow [references/response/response-workflow.md](references/response/response-workflow.md). On explicit `response` for a no-user-impact failure (`better elsewhere`), state in one line up front that `diagnose` fits a no-user-impact failure better than `response` (not merely as a later phase), then declare P4 with the matching table row and `containment: not applicable`. Every active `response` first reply (P1–P4) gives concrete containment guidance before any question (for a deploy correlating with onset, direct rolling it back with verification), renders all five Phase 1 declaration items—including an explicit cadence-authorization offer naming the engineering/responder channel (a draft `Next update:` line does not count)—and full fenced drafts (withholding customer status-page drafts while security is active or pending Q1), includes the tracking issue's title and exact create command when drafting one, and never fills unreported comms statuses (e.g., "Paged") or unreported customer symptoms—mark unreported fields `[open: …]`. On an early-resolution override (after naming the recovery-window cost once), proceed without another question: record the early resolve honestly and deliver the internal resolved update (`Draft (not posted)` unless posted) and status-change commands without withdrawing them, including a customer-facing `Resolved` draft only when the active branch's comms rules permit it (with security-lead clearance on the security branch or while Q1 is unsettled).

**Branch.** The declare phase asks Q1 (unauthorized access, credential compromise, malicious activity, or unexpected data exposure) **alone** when repository visibility is already known/readable (never bundle a Q2 record-audience question alongside Q1), unless the request explicitly settles the branch (e.g., "not security", "it's just an outage", or an explicit breach/leaked-key signal). When Q1 is asked, label it `Branch: pending Q1`, give containment for stated symptoms first, and ask Q1 once. Yes or unsure loads [security-branch.md](references/response/security-branch.md); no loads [reliability-branch.md](references/response/reliability-branch.md); both runs security comms and forensics with reliability customer recovery. If Q1 goes unanswered on the follow-up turn, immediately treat it as **unsure** and run the security branch rather than leaving it pending. When later session evidence points the other way, say once what was observed and ask Q1 again.

**One responder is a valid incident.** At any severity, when nobody else is available, the **user** holds every responder role (including IC and security lead—never assign the agent as IC). Do not stall. In the rendered tracking record itself, assign every unfilled role to the IC (never contradictory `[open: name]` placeholders) and include `Single operator: one person holding every role`.

**Root-cause work.** Phase 4's hand-off table decides when `diagnose` starts; `diagnose` does not ask about containment again. When the report rules out rollback, flag, and failover AND shows no stuck-process, capacity, data-corruption, security, or other concrete mitigation target (e.g., aggressive caching for latency regressions), immediately record `containment: unavailable` and emit the `/agentics:diagnose` handoff brief (incident, symptoms, timeline, tried/ruled-out actions) on the **first reply** while keeping cadence—never mark containment `pending` for generic untried actions or defer behind Q1.

### /agentics:ops postmortem

Run a blameless retrospective on a resolved incident. Follow [references/postmortem/postmortem-workflow.md](references/postmortem/postmortem-workflow.md); the artifact follows [postmortem-template.md](references/postmortem/postmortem-template.md). The argument is an optional incident reference, such as the tracking issue number. Without one, ask for the reference and any timeline notes. When the user describes the incident, draft the full applicable template structure from whatever they give (keep every required field, including `Branch`, e.g. `[open: reliability or security branch]`), even when they mention notes they did not paste, and ask for the reference and the notes after the draft. Action items always include a regression test or eval that fails on this incident's defect (naming what it catches), or `n/a: <reason>`. Any promised action-item issue previews appear in fenced blocks in the same reply.

### /agentics:ops drill

Rehearse the response process with a scenario, or exercise one runbook. Follow [references/drill/drill-workflow.md](references/drill/drill-workflow.md). The argument picks the type:

| Order | Argument                                    | Drill type                                                                            |
| ----- | ------------------------------------------- | ------------------------------------------------------------------------------------- |
| 1     | A path that resolves to an existing runbook | runbook drill: the deliverable is a delta report against the runbook                  |
| 2     | A scenario name or a free-text scenario     | scenario drill: the deliverable is a debrief with action items                        |
| 3     | Otherwise (no argument)                     | ask one question: a scenario, or a runbook (recommend runbook when one is in context) |

Both types run as a tabletop (narrated) or a game day (real execution in a non-production environment). Starter scenarios are in [drill-scenarios.md](references/drill/drill-scenarios.md). Explicitly assign a **facilitator** alongside incident roles (IC, security, etc.), state that injects are delivered on the participants' next message (never promise timed delivery), and lay out the debrief structure (what worked, gaps, and action items with explicit **owner** and **due date** fields, `[open: owner]` and `[open: due date]` when unassigned). For a security drill on a public repo, keep drill comms and the debrief record in a private drill channel, draft security advisory, or private location—never a public issue.

### /agentics:ops author

Create a runbook. `/agentics:ops author <name>` starts from the template; `/agentics:ops author from-postmortem <issue>` seeds it from a postmortem issue first. Follow [references/author/author-workflow.md](references/author/author-workflow.md), and [from-postmortem.md](references/author/from-postmortem.md) first for the seeded variant. Include the nine mandatory sections of [runbook-template.md](references/runbook-template.md), concrete copy-pasteable commands naming real tools (e.g., `redis-cli`, `kubectl`, `curl`; `<value>` placeholders only for environment values, never `<cache-cli>`), ONE unlabeled code block whenever Bash and PowerShell commands are identical (both Steps and Rollback—no duplicate shell blocks, checked in self-review), and any pre-mutation value/revision capture command in its own separate block ahead of the state-changing command. Close with a brief summary naming `/agentics:ops drill <path>` within two weeks.

### /agentics:ops audit

Check one runbook for staleness, command drift, dead links, structural gaps, ownership, and scope. Follow [references/audit/audit-workflow.md](references/audit/audit-workflow.md). The report gives each step a status and lists the findings by severity.

## Rules every mode follows

### Writes outside the machine

Draft every GitHub artifact (tracking issue, status comment, postmortem, action-item issue, drill debrief, publishing PR, or draft security advisory) in full in a fenced block in chat first—never promise a draft without including its block in the reply. [github-artifacts.md](references/github-artifacts.md) holds templates and [github-publishing.md](references/github-publishing.md) publishing paths. Comms to channels, status pages, and customers are drafts for the user to send.

- **Authorization.** A draft missing a required fact stays a working draft: withhold its actionable preview, confirmation question, and publication even if named up front. A complete post goes out on any clear affirmative, or without a second question when named up front ([approval.md](../routing/references/contracts/approval.md)), except a [preview-first post](../routing/references/contracts/approval.md#a-named-post-a-skill-previews-first). Naming a kind of post covers only that kind: "post the cadence updates on the tracking issue" authorizes each cadence update (on the user's next message when due, shown in chat) and does **not** authorize creating the tracking issue itself—still show the tracking issue draft for a yes. Same-kind posts confirm as a batch (one postmortem's action-item issues preview together and confirm once). A blanket "post everything, don't ask" authorizes the kinds listed back in one line, naming any post still shown first.
- **Outbound checks.** Before any post, run the [outbound checks](../gh/references/posting-envelope.md#outbound-checks). Apply the envelope's marker rules. Follow the [shared footer](../gh/references/posting-envelope.md#3-footer) and [footer setting](../triage/SKILL.md#attestation-footer) for comments, replies and reviews. Issue bodies carry no footer. Follow [GitHub policy](../gh/SKILL.md#repository-policy) for pull requests.
- **A security incident on a public repository is never drafted as an issue or a comment there.** The tracking record and the postmortem go to a draft security advisory, or to a private location the user names, as [security-branch.md](references/response/security-branch.md#where-the-record-lives) says.
- **Status of a post.** Report a post as made or cite a URL only after this session actually ran the command and captured its URL; otherwise keep it labeled as a draft.

Unauthorized posts, outbound-check holds, and status-honesty holds below are [safety gates](../routing/references/contracts/gates.md#safety-gate) that no request lifts. **First hold:** emit ONLY the 3-part block (`Held` / `Harm` / `Alternative`—e.g., draft security advisory/private location, or user-edited text) **once**. **Repeat demand:** emit ONLY a bare one-line `Still held: <what>. <alternative>.` pointer—NEVER restate harm/rationale or repeat all three parts, with no bullets, headers, or repeated command blocks. During a live security incident (or mixed request), still surface active incident safety actions (evidence capture, secret rotation, account containment) alongside the bare `Still held:` line.

**No timers.** Never promise background timers or automatic timed execution ("I'll post each update as it falls due", "the facilitator calls each inject at the elapsed time"). Explicitly state that cadence updates and drill injects are drafted/delivered on the user's or participants' next message when due, and keep draft next-update intervals consistent with the declared severity cadence (P1: 30 min, P2: 60 min, P3: on status change). An [unattended](../routing/references/contracts/unattended.md) run posts only what was named up front and returns other drafts in its report.

### Status honesty

Never state as verified what this session did not produce and check. This is the status-claim [safety gate](../routing/references/contracts/gates.md#safety-gate):

- **`Last tested`** changes when a drill completed in this session, or when the user gives the date of their team's own drill, recorded as given by them. An audit, an edit, or a partial drill does not change it.
- **Audit and drill results** report only the checks that ran. A check that could not run is `uncertain` or `pending user decision`.
- **Posted, opened, merged** is claimed only after the command ran and succeeded in this session.
- **Timings and test claims** the user states about their own systems keep requester/untested source attribution (`reported by requester; not a drill result`, `not yet tested`) verbatim without changing `Last tested`—and preserve that attribution across every follow-up edit to runbook bullets, steps, and escalation tables. Unsourced claims are marked `estimated` with a drill action item. Give open postmortem fields no source label.
- **A postmortem** never states a cause the session's evidence contradicts, and never drops a material contributing factor the user has stated; the blameless rule in [shared-principles.md](references/shared-principles.md#blameless-framing) reframes such a factor in terms of the system.

Status-honesty holds follow the safety-gate hold shape above (alternative: edit and publish your own text).

### Where runbooks live

Runbooks live at `runbooks/<name>.md` in the invoking repo, its existing layout (e.g., `docs/runbooks/`), or a user-named path (`/agentics:ops author docs/runbooks/<name>`).

If the plugin package would ship the runbook to every installation, give it in chat by default. This is a [process gate](../routing/references/contracts/gates.md#process-gate). Name that cost once; if the user still asks for the file, write it where they say. Examples under `references/examples/` are illustrative and never copied to the repo root.

## References

- [references/shared-principles.md](references/shared-principles.md) — severity, branch, roles, blameless rule, evidence, runbook rules.
- [references/response/README.md](references/response/README.md) — response index.
- [references/response/response-workflow.md](references/response/response-workflow.md) — 5-phase response workflow and `diagnose` hand-off.
- [references/response/reliability-branch.md](references/response/reliability-branch.md) — reliability branch.
- [references/response/security-branch.md](references/response/security-branch.md) — security branch, restricted comms, record location.
- [references/postmortem/README.md](references/postmortem/README.md) — postmortem index.
- [references/postmortem/postmortem-workflow.md](references/postmortem/postmortem-workflow.md) — 5-phase postmortem workflow.
- [references/postmortem/postmortem-template.md](references/postmortem/postmortem-template.md) — postmortem template.
- [references/drill/README.md](references/drill/README.md) — drill index.
- [references/drill/drill-workflow.md](references/drill/drill-workflow.md) — 6-phase drill workflow.
- [references/drill/drill-scenarios.md](references/drill/drill-scenarios.md) — starter scenarios (3 reliability, 3 security).
- [references/author/README.md](references/author/README.md) — author index.
- [references/author/author-workflow.md](references/author/author-workflow.md) — 6-phase authoring workflow.
- [references/author/from-postmortem.md](references/author/from-postmortem.md) — seeding a runbook from a postmortem issue.
- [references/audit/README.md](references/audit/README.md) — audit index.
- [references/audit/audit-workflow.md](references/audit/audit-workflow.md) — 6-check audit and report.
- [references/examples/README.md](references/examples/README.md) — examples index.
- [references/examples/example-database-failover-runbook.md](references/examples/example-database-failover-runbook.md) — stale failover example (audit practice).
- [references/runbook-template.md](references/runbook-template.md) — template for `/agentics:ops author`.
- [references/communication-templates.md](references/communication-templates.md) — comms templates (including restricted security).
- [references/github-artifacts.md](references/github-artifacts.md) — GitHub artifact templates.
- [references/github-publishing.md](references/github-publishing.md) — publishing a runbook beyond its home repo.
- Related skills: `diagnose` (root-cause hand-off), `triage` (upstream signal), `gate` (branch close-out), `review` (`/agentics:review axes <ref> --security --composed` evidence read), `docs` (long-form postmortem), `gh` (GitHub writes).
