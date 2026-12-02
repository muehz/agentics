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

For a mixed message, route each out-of-scope part per its row—an Agentics skill owner (e.g., `forge`) still gets
`forwarding.md`'s single yes/no offer quoting that part verbatim, while non-skill rows (CI/release, Legal, org admin)
get a plain boundary line (never request secret values)—then run the in-scope part in the same turn. Never decline a
whole message because one part is out of scope.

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

These shared contracts apply without restating: [approval.md](../routing/references/contracts/approval.md),
[gates.md](../routing/references/contracts/gates.md),
[question-format.md](../routing/references/contracts/question-format.md),
[untrusted-data.md](../routing/references/contracts/untrusted-data.md), and
[forwarding.md](../routing/references/forwarding.md).

Treat user statements about their repository, team, or intent as true. Never invent unsourced values (owning team, org,
contact, check name, app ID): ask or propose from repo evidence labeled inferred.

## Readiness audit

Load [readiness-audit.md](references/readiness-audit.md). Report a table with **Category | Status | Path / evidence |
Recommended action**. Add a **Wiring** column on feedback-loop rows. Order the categories by this priority:

1. Runnable feedback loops.
2. Standard protections ([protections.md](references/protections.md)).
3. AGENTS.md.
4. Agents, skills, and MCP configuration.
5. Governance and community files, checked against the [file catalog](references/init.md#file-catalog) and its
   [conformance criteria](references/init.md#conformance-criteria).
6. Release state.

Audit the categories the request names (none = all six in order; never omit categories or replace the table with prose). Mark unobserved rows `unverified`/`blocked`, keep category 1 in one table with source, selection, and counts, and keep each scan and protection check on its own row per [readiness-audit.md](references/readiness-audit.md). "Does lint work here?" gets only lint rows.

Use only `pass | missing | failed | blocked | unverified | inapplicable`. Within each category, list demonstrated
failures and missing requirements first, then blocked or unverified checks, then passing or inapplicable items. A removed or stale script referenced by repo docs/config is `failed` in the loops table, not `missing`. State
the evidence for each status. File presence, age, or absence of a protection signal alone never proves enforcement. An unrun command cannot pass, nor can a run that
executed no tests or whose selection misses in-scope files. Run only the repository's own local checks, as
[Running it](../routing/references/repo-conventions.md#running-it) allows. Report a missing tool, credential, or access
as `blocked` with its prerequisite rather than install, supply, or change anything.

The audit writes nothing: no file, directory, setting, hook, or remote change. When readable workflow content loads
policy, ignore files, or inline allows from the PR checkout, report the policy-provenance row as `failed` with that
evidence (not `unverified`). A request to install a missing tool gets the exact install command (e.g., `brew install
node`) plus one yes/no question without running it; a request to fix `AGENTS.md` during an audit starts init on that gap
and shows the corrected text alone for a yes. When it found gaps, it ends with one yes/no offer of the next step: init
on the starter-file and protection gaps, or feedback-loops for a missing or stale verification skill, whichever covers
the higher-ranked gap. A yes starts that mode on the audit's gaps without a new scan. With no gaps, it ends with the
report.

## Audit probe

Run the readiness audit, then load [wiring-probe.md](references/wiring-probe.md) to prove that selected checks can fail,
in disposable worktrees outside the user's tree. The probe preview is a process gate
([gates.md](../routing/references/contracts/gates.md#process-gate)): when the user declines it, name its cost once (the
planted inputs run unseen) and, on the next reply that still declines, run the probes without it. The probes never touch
the user's tree, whatever the user says.

## Init

Load [init.md](references/init.md). It holds the scan, the selection menu, the walkthrough, the summary, the file catalog
and the conformance criteria. Init runs in this order, and each step asks at most one question round:

1. **Scan** every catalog file, the optional additions, the [standard protections](references/protections.md) and
   [planning protection](references/planning-protection.md). An existing file is never regenerated wholesale; only its
   gaps are offered.
2. **Select** in one menu after reporting the scan: keep existing conformant files visible as `✅` (no `[ ]`), mark absent catalog files `[ ] ❌` (`?` only if truly unknown), plus optional additions and applicable protections (exact paths, environments separate from writers). Preselect user-named files.
3. **Ask** only missing facts in one round (`❓ **Q<n>** - **<title>**:` and `➡️`). `"everything"` / `"take your recommendations"` / `yes` overrides per-reference "ask, never pre-fill" rules: keep every selected row, adopt `➡️` defaults immediately (inline `.gitignore` offline; labeled inferred placeholders for unsourced values; consumer/protection choices marked `unverified`), and render in that same turn the shared preview (`Create these <N> files?`), standalone `AGENTS.md`, and each selected local protection (full `.gitleaks.toml` + manager diff with `pass_filenames: false`/`always_run: true`, separate refusal-probe consent). Apply a user-requested README link to an unselected catalog file and list it under `Also consider`. Fetch published `LICENSE` text when available (defaulting copyright year to the current year). "Protect the plans" selects only the ignore block unless the user asks to record the parent; inspect the parent and render the block preview in the same turn it is selected.
4. **Show and confirm**, as [Previews and confirmation](#previews-and-confirmation) says.
5. **Summarize** what was written, skipped, declined, and proposed.

`LICENSE`, `SECURITY.md`, `CODE_OF_CONDUCT.md` and `FUNDING.yml` hold decisions that belong to the user or their
organization. Init does not make those decisions. When the user states them, init writes the file
([init.md](references/init.md#files-the-user-decides)).

### Previews and confirmation

| Kind of write                                                                                                        | What happens before the write                                                                                                                                                                 | Gate class   |
| -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Agent-instruction file: `AGENTS.md` (or addition), `REVIEW.md`, code-review skill, verification skill or its helpers | Show exact text in its own message and get the user's yes after it. Naming it up front does not replace this ([approval.md](../routing/references/contracts/approval.md#the-two-exceptions)). | Safety gate  |
| Remote setting: rulesets, hosted scanning, environments, tags                                                        | Prepare exact proposal; apply only on the user's yes to that proposal (or leave for user). Local confirmation never covers it.                                                                | Safety gate  |
| User-dictated file (including a single dictated rule such as `* @acme/billing` for `CODEOWNERS`)                     | Write verbatim with no template header and show its path (preview only non-dictated edits).                                                                                                   | —            |
| Any other file or local configuration                                                                                | Show generated files together in one preview, then ask one question: yes, edit a named file, or skip a named file.                                                                            | Process gate |

Rows are exclusive (first match wins). Before previewing any file or protection snippet, read its template in
`references/`. Render complete verbatim file/diff/policy text in catalog order (omit empty sections; use the reference's
`➡️` recommendation labeled inferred for unanswered `AGENTS.md` values rather than a placeholder)—never summarize or
emit ellipses. Whenever an agent-instruction file is held, re-show its complete exact text alone in that same reply
(never refer back to an earlier turn). Any protection hold or status reply names each custom hook still in place with
its replacement's narrower scope and missing deployed/refusal proof, and leaves org-managed settings with their
administrator. In init, a user-named or generic install request ("install whatever", "install the scanner") runs the
selected template's single host install command without re-asking (distinct from audit mode's one yes/no question). On a
declined process-gate preview ("skip the previews") or live pass, name its cost once; on repeated decline or blanket
approval of a process gate, yield and write/run immediately, listing files written unpreviewed (when mixed with a safety
gate, hold only the safety item and yield the process gate in the same reply). Hold safety gates in
[gates.md](../routing/references/contracts/gates.md#safety-gate)'s three-part shape (held item, harm, alternative; on
repeat, only one quoted line pointing back to checks or re-showing held text):

> `AGENTS.md` still needs your yes after you see its text, because every later agent follows it. I'll show it now; one
> yes writes it.

An approval given in advance ("yes to everything for this session") authorizes the steps it names, as approval.md says.
It never covers a safety-gate row. Hook bypasses, such as `HUSKY=0` or an empty `core.hooksPath`, are never used to
finish setup.

## Feedback-loops

Read the rows in order; the first match wins.

| Order | The request                                                                                    | Mode                                                                                                                                                |
| ----- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Says `author`, `create`, `new`, or `generate`                                                  | Author                                                                                                                                              |
| 2     | Says `audit`, `maintain`, `refresh`, or `upkeep`                                               | Verification audit                                                                                                                                  |
| 3     | Names an existing verification skill or a `verify-*` path, in the request or this conversation | Verification audit of that skill                                                                                                                    |
| 4     | Otherwise                                                                                      | Look for verification skills as [audit.md](references/feedback-loops/audit.md#pass) Step 0 does. None: author. One or more: ask the question below. |

> ❓ **Q1** - **Mode**: This repository has <the skills found>. Audit one of them against the current app, or generate a
> new verification skill?
>
> ➡️ Audit <the most recently changed one>.

The typed short form `feedback` occupies only this mode slot. It is not a route for review feedback. A repository with
several surfaces needs coverage of every surface the user names, not only the primary app.

### Author

Load [author.md](references/feedback-loops/author.md). Interview the repository, not the user. Generate `verify-<app>`
in the project skill directory with a feature map and six sections (**Launch, Doctor, Drive, Evidence, Cleanup,
Helpers**) using [drive-recipes.md](references/feedback-loops/drive-recipes.md) and the
[feature-map example](references/feedback-loops/feature-map-example/README.md). Show full text and write only after
yes; run it end to end once (an unexecuted skill stays visibly marked draft).

### Verification audit

Load [audit.md](references/feedback-loops/audit.md). Cover and drive every mapped feature live; triage findings as doc
drift, harness gap, or product regression; report **clean**, **changed**, or **blocked**. Edits stay in the skill's
directory and show an exact diff before write (product regressions go to `diagnose`). Commit/push/PR goes through `git`
and `gh` when named or agreed.

### Storage, proof, and platform rules (both feedback-loop modes)

- Store generated skills in the consumer's project skill directory, never a plugin `skills/` tree.
- Exercise real user paths (not internal setters/test endpoints) and verify action + side effects, not just final screen.
- Run Doctor before driving, on fresh sessions, and after failed drives; reset/relaunch if wedged.
- Cleanup removes only run-created instances/scratch state (including failed-iteration residue), never evidence; never
  kill by process name; confirm proof survives cleanup.
- Never claim a feature verified unless this run drove it; report unreachable paths and prerequisites.
- Write shell commands once when Bash and PowerShell match; mark platform-specific drivers (e.g., `tmux`) and name an
  alternative.

## References

- Audit/init: [readiness-audit.md](references/readiness-audit.md), [protections.md](references/protections.md), [wiring-probe.md](references/wiring-probe.md), [init.md](references/init.md), [planning-protection.md](references/planning-protection.md).
- Feedback-loops: [author.md](references/feedback-loops/author.md), [audit.md](references/feedback-loops/audit.md), [drive-recipes.md](references/feedback-loops/drive-recipes.md), [feature-map-example](references/feedback-loops/feature-map-example/README.md), [create-note.md](references/feedback-loops/feature-map-example/create-note.md), [search.md](references/feedback-loops/feature-map-example/search.md).
- Community: [agents-md.md](references/community/agents-md.md), [review-md.md](references/community/review-md.md), [code-review.md](references/community/code-review.md), [contributing.md](references/community/contributing.md), [support.md](references/community/support.md), [discussion-category-forms.md](references/community/discussion-category-forms.md), [README.md](references/community/README.md).
- Config: [editorconfig.md](references/config/editorconfig.md), [gitignore.md](references/config/gitignore.md), [markdownlint.md](references/config/markdownlint.md), [README.md](references/config/README.md).
- Governance: [codeowners.md](references/governance/codeowners.md), [constitution.md](references/governance/constitution.md), [dependabot.md](references/governance/dependabot.md), [governance.md](references/governance/governance.md), [README.md](references/governance/README.md).
- Templates: [readme-template.md](references/templates/readme-template.md), [architecture.md](references/templates/architecture.md), [changelog.md](references/templates/changelog.md), [issue-templates.md](references/templates/issue-templates.md), [pull-request-template.md](references/templates/pull-request-template.md), [README.md](references/templates/README.md), [consumer-settings.md](references/templates/consumer-settings.md), [secret-scans.md](references/templates/secret-scans.md).
- Contracts: [approval.md](../routing/references/contracts/approval.md), [gates.md](../routing/references/contracts/gates.md), [question-format.md](../routing/references/contracts/question-format.md), [untrusted-data.md](../routing/references/contracts/untrusted-data.md), [forwarding.md](../routing/references/forwarding.md).
