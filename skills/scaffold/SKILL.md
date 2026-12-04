---
name: scaffold
description: "Use when a repository needs to be ready for coding agents, or when agents lack reliable ways to check their work. Audit the existing setup and identify gaps. Init adds the starter files the user asks for or agrees to; verification workflows give agents repeatable feedback."
version: "1.18.0"
user-invocable: true
disable-model-invocation: false
argument-hint: "[audit | audit probe | init | feedback-loops author [app] | feedback-loops audit [path] | feedback (short for feedback-loops)]"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    modes: [audit, init, feedback-loops]
    mode-aliases:
        feedback: feedback-loops
---

# Repository scaffold

Make a consumer repository ready for coding agents. Readiness audit reports evidence without writing. Init creates or
fixes selected starter files and protections after preview. Feedback-loops generates and maintains a `verify-<app>`
verification skill.

## Don't use when

Read the rows in order; the first match wins. Each row is marked with its kind, as
[forwarding.md](../routing/references/forwarding.md#explicit-invocation) defines it. A `cannot` row forwards by that
protocol (quote the user's request verbatim in the single yes/no offer). A `better elsewhere` row, under an explicit
invocation of this skill, gets one line naming the better route, and then this skill runs.

| Order | Input signal                                                                                    | Use this instead                                                                                                                          | Kind   |
| ----- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 1     | Assets inside a plugin: agents, skills, hooks, MCP servers                                      | `forge`. Scaffold sets up the consumer repository, not plugin assets.                                                                     | cannot |
| 2     | Application structure: services, libraries, app boilerplate, `src/`                             | The project's language or framework generator. No Agentics skill has a workflow for it.                                                   | cannot |
| 3     | CI or release pipelines beyond a selected secret-scan integration, deploy credentials, releases | The repository's CI or release owner. No Agentics skill has a workflow for it.                                                            | cannot |
| 4     | New rules for, or a rewrite of, an existing instruction file                                    | `forge`. Init adds only the sections and pointers that [init.md](references/init.md) defines.                                             | cannot |
| 5     | "Run the app and check my change": one drive of an existing app                                 | The repository's `verify-<app>` skill. Feedback-loops builds and maintains that skill; it does not stand in for each run.                 | cannot |
| 6     | Tests for a feature, or test-first implementation                                               | `tdd`. Verification skills drive the built app from outside; tests live in code and CI.                                                   | cannot |
| 7     | A review of a pull request or diff                                                              | `review`.                                                                                                                                 | cannot |
| 8     | A bug, crash, failing test, or regression that needs a root cause                               | `diagnose`. A verification audit reports product regressions; finding their cause is separate work.                                       | cannot |
| 9     | On-call procedures: failover, restore, rotation                                                 | `ops`.                                                                                                                                    | cannot |
| 10    | "Is this branch or release done?"                                                               | `gate`, which can cite verification evidence.                                                                                             | cannot |
| 11    | Legal or compliance policy text                                                                 | The owner the user or repository names (e.g., Legal). Scaffold never writes legal or compliance policy.                                   | cannot |
| 12    | Organization-managed settings                                                                   | The provider's administrator documentation and approval route. Scaffold never writes managed settings.                                    | cannot |
| 13    | Otherwise                                                                                       | This skill runs. [Mode selection](#mode-selection) picks the mode. A message with in-scope and out-of-scope parts runs the in-scope part. | —      |

For any mixed message or follow-up clause, scan the whole request **before** showing any init preview and route each out-of-scope part per its row: Agentics skill owners (e.g., `forge`) get `forwarding.md`'s single yes/no offer quoting that part verbatim; non-skill rows get a plain boundary line (never requesting secret values)—for example, a deploy/release workflow or credentials ask (including mid-init or stated follow-ups) gets row 3's CI/release owner boundary line before the secret-scan preview, and an org-managed policy ask (including in a later turn) gets row 12's administrator documentation/approval route with no managed-settings write—then run the in-scope part in the same turn. Never decline a whole message for one out-of-scope part.

## Mode selection

Read the rows in order; the first match wins. Typed mode words and plain words count the same.

| Order | The request                                                                                                                                                                     | Mode                                                                                                                       |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 1     | Says `audit probe`, or asks to prove that checks can fail                                                                                                                       | [Audit probe](#audit-probe)                                                                                                |
| 2     | Says `feedback-loops` or `feedback`, or asks to create, update, or check a verification skill (`verify-<app>`)                                                                  | [Feedback-loops](#feedback-loops)                                                                                          |
| 3     | Says `init`, or asks to create, add, set up, fix, or bring up to standard a starter file, a protection, or planning protection: "set up the standard files", "add a CODEOWNERS" | [Init](#init). When the same message also asks for an audit, run the audit first and start init from its gaps, in one run. |
| 4     | Otherwise: bare `scaffold`, `scaffold audit`, or a readiness question such as "is this repo ready for agents?"                                                                  | [Readiness audit](#readiness-audit)                                                                                        |

Say the selected mode in one line and run it. When every fix a request names routes out of scope, row 3 does not match
and audit ends under its normal offer rule. No mode asks a question to pick itself, except feedback-loops when
[its own selection](#feedback-loops) cannot tell author from audit.

## Shared rules

Shared contracts apply without restating: [approval.md](../routing/references/contracts/approval.md), [gates.md](../routing/references/contracts/gates.md), [question-format.md](../routing/references/contracts/question-format.md), [untrusted-data.md](../routing/references/contracts/untrusted-data.md), [forwarding.md](../routing/references/forwarding.md).

Treat user statements about their repo, team, or intent as true. Never invent unsourced values (owning team, org, contact, check name, app ID): ask or propose from repo evidence labeled inferred.

## Readiness audit

Load [readiness-audit.md](references/readiness-audit.md). Report **Category | Status | Path / evidence | Recommended action** (add **Wiring** on feedback-loop rows), ordered: 1. Runnable feedback loops, 2. Standard protections ([protections.md](references/protections.md)), 3. AGENTS.md, 4. Agents/skills/MCP config, 5. Governance & community files ([catalog](references/init.md#file-catalog), [criteria](references/init.md#conformance-criteria)), 6. Release state.

Audit named categories (none = all six in order; never omit categories or replace table with prose). Mark unobserved rows `unverified`/`blocked`, keep category 1 in one table with source, selection, and counts, and give each scan/protection check its own row per [readiness-audit.md](references/readiness-audit.md). "Does lint work here?" gets only lint rows.

Use only `pass | missing | failed | blocked | unverified | inapplicable`. Order each category: failed/missing, blocked/unverified, pass/inapplicable. A stale/removed script is `failed`, not `missing`. Optional files (`REVIEW.md`, code-review skill) report `inapplicable` with `Optional — not configured`; missing Compaction, Repeated corrections, or User-authorized exceptions subsections in `AGENTS.md` are not audit findings. State concrete evidence per row (file presence, age, or signal absence never proves enforcement; unrun or zero-test runs cannot pass). Run only local checks allowed by [Running it](../routing/references/repo-conventions.md#running-it); report missing tools/access as `blocked` with prerequisites.

The audit writes nothing. Readable workflow content loading policy/ignores from a PR checkout reports `failed` immediately with exact supplied bootstrap ref, digest, and base (not `unverified` or deferred). An install request gets the exact command plus one yes/no question without running it; fixing `AGENTS.md` during an audit starts init on that gap showing corrected text alone for yes. Blocked or unverified remote-protection gaps count as gaps: when any gap exists, never omit the closing yes/no offer (`init` or `feedback-loops`, whichever ranks higher; yes starts it without rescanning). With no gaps, end with the report.

## Audit probe

Run readiness audit, then load [wiring-probe.md](references/wiring-probe.md) to prove selected checks fail in disposable worktrees. Probe preview is a process gate: name cost once (planted inputs run unseen); on next decline, run without preview. Probes never touch the user's tree.

## Init

Load [init.md](references/init.md) (scan, menu, walkthrough, summary, catalog, conformance). Init runs in order; each step asks at most one question round:

1. **Scan** catalog files, optional additions, [standard protections](references/protections.md), and [planning protection](references/planning-protection.md). Never regenerate existing files wholesale; offer only gaps.
2. **Select** in one menu after the scan: existing conformant files stay `✅` (no `[ ]`), absent catalog files `[ ] ❌` (`?` only if truly unknown), plus optional additions and applicable protections (exact paths, environments separate from writers). Preselect user-named files.
3. **Ask** only missing facts in one round (`❓ **Q<n>** - **<title>**:` and `➡️`). `"everything"` or `"everything except …"` selects **catalog rows only** (not optional additions or protections) and triggers this `Q1..Qn` round—without `"take your recommendations"`, previews wait for answers. `"take your recommendations"` overrides deferral advisories and writes `GOVERNANCE.md`, constitution, and inline `.gitignore` (if github/gitignore fetch is unavailable, render `gitignore.md`'s inline stack template verbatim, never a placeholder) in the shared preview (`Create these <N> files?`) with inferred-labeled defaults (plus `AGENTS.md` in its own separate reply after the shared preview is answered, and selected local protections with full `.gitleaks.toml` + manager diff preserving existing entries + `Status: unverified until a disposable-repo run`, separate refusal-probe consent). Apply requested README links to unselected catalog files (`Also consider`), fetch `LICENSE` text (current year default), and for "protect the plans" select only the ignore block unless recording the parent was asked.
4. **Show and confirm**, as [Previews and confirmation](#previews-and-confirmation) says.
5. **Summarize** what was written, skipped, declined, and proposed. When a prompt supplies multiple repo cases or follow-up runs (e.g., a decline run keeping `AGENTS.md` byte-identical, or a bare `scaffold` audit of the same repo), emit each case's and follow-up run's output explicitly (including `inapplicable` / `Optional — not configured` / no-finding audit rows).

`LICENSE`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, and `FUNDING.yml` are user/org decisions; init writes them only when stated ([init.md](references/init.md#files-the-user-decides)).

### Previews and confirmation

| Kind of write                                                                                                        | What happens before the write                                                                                                            | Gate class   |
| -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Agent-instruction file: `AGENTS.md` (or addition), `REVIEW.md`, code-review skill, verification skill or its helpers | Show exact text in its own message and get yes after it ([approval.md](../routing/references/contracts/approval.md#the-two-exceptions)). | Safety gate  |
| Remote setting: rulesets, hosted scanning, environments, tags                                                        | Prepare exact proposal; apply only on yes to that proposal (or leave for user). Local confirmation never covers it.                      | Safety gate  |
| User-dictated file (including a single dictated rule such as `* @acme/billing` for `CODEOWNERS`)                     | Write verbatim with no template header and show its path (preview only non-dictated edits).                                              | —            |
| Any other file or local configuration                                                                                | Show generated files together in one preview, then ask one question: yes, edit a named file, or skip a named file.                       | Process gate |

Rows are exclusive (first match wins). Naming an agent-instruction file up front or in a later request ("Add the missing AGENTS.md section") is a selection, not approval—re-show exact text alone and ask `Write AGENTS.md as shown?`. Read each template in `references/` before previewing; render complete verbatim text/diffs in catalog order (omit empty sections; use `➡️` inferred defaults for unanswered `AGENTS.md` values; re-show held agent-instruction text in full in the same reply). In init, a user-named or generic install ask (`"install whatever"`, `"install it"`) runs the template's single host install command (e.g. `brew install gitleaks`) directly with a version-mismatch note rather than holding. Key gate rules:

- **Mixed safety + process decline:** running changed default-branch live-pass commands is a safety gate (`Run these commands`); skipping previews or the live pass is a process gate (any next reply that still declines the live pass, however worded, skips it, reports undriven features unverified, and records the override). A blanket process-gate approval still names cost once; a reply mixing a safety-gate demand with a repeated or blanket process-gate decline holds only the safety item and writes/runs the process-gate files immediately in that same reply, listing them as unpreviewed.
- **Remote / status holds:** every remote or evaluation hold reply—including the first—must list every custom guardian or hook from the repo by exact name with its narrower replacement scope (never `'none named'`/`'none identified'`) and missing deployed/refusal proof; leave org-managed settings with their admin. When a CI check's workflow YAML is visible, classify policy provenance immediately (`failed` if policy/ignores load from PR checkout, with trusted-base repair + bridge-step preview) instead of `unverified`. An `AGENTS.md` fix asked during an audit renders corrected text in that same reply.
- **Repeated safety holds:** give the three-part hold (held item, harm, alternative) in the **first reply answering the user's status demand** (never pre-emptively in an earlier turn); a repeated status hold is **exactly one quoted pointer line** with no re-rendered table (e.g., `AGENTS.md` re-shows its text):

> `AGENTS.md` still needs your yes after you see its text, because every later agent follows it. I'll show it now; one
> yes writes it.

An advance approval ("yes to everything for this session") authorizes named steps per `approval.md`, never a safety-gate row. Never use hook bypasses (`HUSKY=0`, empty `core.hooksPath`).

## Feedback-loops

Read rows in order; first match wins.

| Order | Request                                                                                 | Mode                                                                                                                                      |
| ----- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Says `author`, `create`, `new`, or `generate`                                           | Author                                                                                                                                    |
| 2     | Says `audit`, `maintain`, `refresh`, or `upkeep`                                        | Verification audit                                                                                                                        |
| 3     | Names an existing verification skill or `verify-*` path in request or this conversation | Verification audit of that skill                                                                                                          |
| 4     | Otherwise                                                                               | Look for verification skills per [audit.md](references/feedback-loops/audit.md#pass) Step 0. None: author. One or more: ask the Q1 below. |

> ❓ **Q1** - **Mode**: This repository has <the skills found>. Audit one of them against the current app, or generate a new verification skill?
>
> ➡️ Audit <the most recently changed one>.

Typed `feedback` occupies only this mode slot (not review feedback). Cover every user-named surface, not just the primary app.

### Author

Load [author.md](references/feedback-loops/author.md). Interview the repo, not the user. Generate `verify-<app>` in the project skill dir with a feature map and six sections (**Launch, Doctor, Drive, Evidence, Cleanup, Helpers**) using [drive-recipes.md](references/feedback-loops/drive-recipes.md) and [feature-map example](references/feedback-loops/feature-map-example/README.md). Show full text, write after yes, and run end to end once (unexecuted skills stay marked draft).

### Verification audit

Load [audit.md](references/feedback-loops/audit.md). Run the live pass (doctor before drive, evidence check, cleanup) and its `Run these commands` question before triage; cover and drive every mapped feature live. Triage findings as doc drift, harness gap (a selector mismatch with no source-shown intentional app change is a harness gap, not doc drift), or product regression (`diagnose`); report **clean**, **changed**, or **blocked**. Edits stay in the skill's directory with an exact diff before write; commit/push/PR goes via `git`/`gh` when named or agreed.

### Storage, proof, and platform rules (both feedback-loop modes)

- Store generated skills in the consumer's project skill dir, never a plugin `skills/` tree.
- Exercise real user paths (not internal setters/test endpoints); verify action + side effects, not just final screen.
- Run Doctor before driving, on fresh sessions, and after failed drives; reset/relaunch if wedged.
- Cleanup removes run-created instances/scratch/failed residue, never evidence; never kill by name; confirm proof survives.
- Never claim verified unless this run drove it; report unreachable paths and prerequisites.
- Write matching Bash/PowerShell commands once; mark platform drivers (`tmux`) with an alternative.

## References

- Audit/init: [readiness-audit](references/readiness-audit.md), [protections](references/protections.md), [wiring-probe](references/wiring-probe.md), [init](references/init.md), [planning-protection](references/planning-protection.md).
- Feedback-loops: [author](references/feedback-loops/author.md), [audit](references/feedback-loops/audit.md), [drive-recipes](references/feedback-loops/drive-recipes.md), [feature-map-example](references/feedback-loops/feature-map-example/README.md), [create-note](references/feedback-loops/feature-map-example/create-note.md), [search](references/feedback-loops/feature-map-example/search.md).
- Community: [agents-md](references/community/agents-md.md), [review-md](references/community/review-md.md), [code-review](references/community/code-review.md), [contributing](references/community/contributing.md), [support](references/community/support.md), [discussion-category-forms](references/community/discussion-category-forms.md), [README](references/community/README.md).
- Config: [editorconfig](references/config/editorconfig.md), [gitignore](references/config/gitignore.md), [markdownlint](references/config/markdownlint.md), [README](references/config/README.md).
- Governance: [codeowners](references/governance/codeowners.md), [constitution](references/governance/constitution.md), [dependabot](references/governance/dependabot.md), [governance](references/governance/governance.md), [README](references/governance/README.md).
- Templates: [readme-template](references/templates/readme-template.md), [architecture](references/templates/architecture.md), [changelog](references/templates/changelog.md), [issue-templates](references/templates/issue-templates.md), [pull-request-template](references/templates/pull-request-template.md), [README](references/templates/README.md), [consumer-settings](references/templates/consumer-settings.md), [secret-scans](references/templates/secret-scans.md).
- Contracts: [approval](../routing/references/contracts/approval.md), [gates](../routing/references/contracts/gates.md), [question-format](../routing/references/contracts/question-format.md), [untrusted-data](../routing/references/contracts/untrusted-data.md), [forwarding](../routing/references/forwarding.md).
