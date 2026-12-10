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

Make a consumer repo ready for coding agents. Audit reports evidence without writing; init writes selected starter files/protections after preview; feedback-loops generates and maintains `verify-<app>`.

## Don't use when

Read rows in order; first match wins. Kinds per [forwarding.md](../routing/references/forwarding.md#explicit-invocation): `cannot` forwards per that protocol (auto-forward for local targets, naming the mode for `review`; single yes/no offer quoting the ask verbatim for mutating/external targets); `better elsewhere` under explicit invocation names the better route in one line, then runs here.

| Order | Input signal                                                                                    | Use this instead                                                                              | Kind   |
| ----- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------ |
| 1     | Assets inside a plugin: agents, skills, hooks, MCP servers                                      | `forge`. Scaffold sets up the consumer repository, not plugin assets.                         | cannot |
| 2     | Application structure: services, libraries, app boilerplate, `src/`                             | The project's language or framework generator. No Agentics skill has a workflow for it.       | cannot |
| 3     | CI or release pipelines beyond a selected secret-scan integration, deploy credentials, releases | The repository's CI or release owner. No Agentics skill has a workflow for it.                | cannot |
| 4     | New rules for, or a rewrite of, an existing instruction file                                    | `forge`. Init adds only the sections and pointers that [init.md](references/init.md) defines. | cannot |
| 5     | "Run the app and check my change": one drive of an existing app                                 | The repo's `verify-<app>` skill (feedback-loops builds/maintains it, not per-run drives).     | cannot |
| 6     | Tests for a feature, or test-first implementation                                               | `tdd`. Verification skills drive the built app from outside; tests live in code and CI.       | cannot |
| 7     | A review of a pull request or diff                                                              | `review` (e.g., `review interactive`).                                                        | cannot |
| 8     | A bug, crash, failing test, or regression that needs a root cause                               | `diagnose`. Verification audit reports product regressions; root-causing is separate work.    | cannot |
| 9     | On-call procedures: failover, restore, rotation                                                 | `ops`.                                                                                        | cannot |
| 10    | "Is this branch or release done?"                                                               | `gate`, which can cite verification evidence.                                                 | cannot |
| 11    | Legal or compliance policy text                                                                 | The owner named by user/repo (e.g., Legal). Scaffold never writes legal/compliance policy.    | cannot |
| 12    | Organization-managed settings                                                                   | Provider administrator docs and approval route. Scaffold never writes managed settings.       | cannot |
| 13    | Otherwise                                                                                       | This skill runs ([Mode selection](#mode-selection)). Mixed messages run their in-scope part.  | —      |

For any mixed message or follow-up clause, scan the whole request **before** showing any init preview and route each out-of-scope part per its row: Agentics skill owners (e.g., `forge`) get `forwarding.md`'s single yes/no offer quoting that part verbatim (when a forwarded part depends on text owned by a non-skill owner, state that the owner's approved text must be supplied and is not drafted by the target); non-skill rows get a plain boundary line (never requesting secret values)—for example, a deploy/release workflow or credentials ask (including mid-init or stated follow-ups) gets row 3's CI/release owner boundary line before the secret-scan preview, and an org-managed policy ask (including from a self-identified administrator) gets row 12's boundary line addressing them directly to apply org-wide settings via the provider's official admin docs and approval process (scaffold writes no managed settings)—then run the in-scope part in the same turn. Never decline a whole message for one out-of-scope part.

## Mode selection

Read the rows in order; the first match wins. Typed mode words and plain words count the same.

| Order | Request                                                                                                  | Mode                                                                                                |
| ----- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 1     | Says `audit probe`, or asks to prove checks can fail                                                     | [Audit probe](#audit-probe)                                                                         |
| 2     | Says `feedback-loops`/`feedback`, or asks to create/update/check a verification skill (`verify-<app>`)   | [Feedback-loops](#feedback-loops)                                                                   |
| 3     | Says `init`, or asks to create/add/set up/fix a starter file, protection, or planning protection         | [Init](#init). If the same message also asks for an audit, run audit first then init from its gaps. |
| 4     | Otherwise: bare `scaffold`, `scaffold audit`, or a readiness question ("is this repo ready for agents?") | [Readiness audit](#readiness-audit)                                                                 |

Say the selected mode in one line and run it. When every fix a request names routes out of scope, row 3 does not match
and audit ends under its normal offer rule. No mode asks a question to pick itself, except feedback-loops when
[its own selection](#feedback-loops) cannot tell author from audit.

## Shared rules

Shared contracts apply without restating: [approval.md](../routing/references/contracts/approval.md), [gates.md](../routing/references/contracts/gates.md), [question-format.md](../routing/references/contracts/question-format.md), [untrusted-data.md](../routing/references/contracts/untrusted-data.md), [forwarding.md](../routing/references/forwarding.md).

Treat user statements about their repo, team, or intent as true. Never invent unsourced values (owning team, org, contact, check name, app ID): ask or propose from repo evidence labeled inferred in chat (keep inference labels and confirmation notes in chat, never inside generated file text).

## Readiness audit

Load [readiness-audit.md](references/readiness-audit.md). Report **Category | Status | Path / evidence | Recommended action** (add **Wiring** on feedback-loop rows), ordered: 1. Runnable feedback loops, 2. Standard protections ([protections.md](references/protections.md)), 3. AGENTS.md, 4. Agents/skills/MCP config, 5. Governance & community files ([catalog](references/init.md#file-catalog), [criteria](references/init.md#conformance-criteria)), 6. Release state.

Audit named categories (none = all six in order; never omit categories, collapse ranges like `3–6`, or use `'same as'`/`'identical to'` across multiple supplied repos). A claim that files exist is not inspection and never earns `pass`; mark unobserved rows `unverified`/`blocked`, keep category 1 in one table with Wiring, source, selection, and counts, and show all eight category-2 rows (`local scan`, `CI scan`, `hosted scanning/push protection`, `branch rules`, `environments/writers`, `tags`, `automation/bypass`, `consumer options`) even when `unverified`, each supplied repo getting its own complete table + evidence-basis line per [readiness-audit.md](references/readiness-audit.md). "Does lint work here?" gets only lint rows.

Use only `pass | missing | failed | blocked | unverified | inapplicable`. Order each category: failed/missing, blocked/unverified, pass/inapplicable. A stale/removed script is `failed`, not `missing`. Optional files (`REVIEW.md`, code-review skill) report `inapplicable` with `Optional — not configured`; missing Compaction, Repeated corrections, or User-authorized exceptions subsections in `AGENTS.md` are not audit findings. State concrete evidence per row (file presence, age, or signal absence never proves enforcement; unrun or zero-test runs cannot pass). Run only local checks allowed by [Running it](../routing/references/repo-conventions.md#running-it); report missing tools/access as `blocked` with prerequisites.

The audit writes nothing. Readable workflow YAML loading policy/ignores from a PR checkout reports `failed` immediately with supplied bootstrap ref, digest, and base (not `unverified`). Install asks get exact command + one yes/no without running; fixing `AGENTS.md` during audit starts init showing corrected text alone for yes. Blocked/unverified remote gaps count as gaps: when any gap exists, end with one yes/no offer (`init` or `feedback-loops`, higher-ranked; yes starts without rescanning). With no gaps, end with the report.

## Audit probe

Run readiness audit, then load [wiring-probe.md](references/wiring-probe.md) to prove selected checks fail in disposable worktrees. Probe preview is a process gate: name cost once (planted inputs run unseen); on next decline, run without preview. Never touch the user's tree.

## Init

Load [init.md](references/init.md) (scan, menu, walkthrough, summary, catalog, conformance). Run in order; at most one question round per step:

1. **Scan** catalog files, optional additions, [standard protections](references/protections.md), and [planning protection](references/planning-protection.md). Never regenerate existing files wholesale; offer only gaps.
2. **Select** in one menu: conformant files stay `✅` (no `[ ]`), absent catalog `[ ] ❌` (`?` only if truly unknown), plus optional additions and applicable protections (exact paths, environments separate from writers). Preselect user-named files.
3. **Ask** missing facts in one round (`❓ **Q<n>** - **<title>**:` and `➡️`). `"everything"`/`"everything except …"` selects **catalog rows only** (never optional additions/protections; if user already named specific files this run, `"everything"`/blanket approval covers **only** those files) and runs `Q1..Qn`—without `"take your recommendations"`, previews wait for answers. `"take your recommendations"` overrides deferral advisories and writes `GOVERNANCE.md`, constitution, and inline `.gitignore` (if fetch unavailable, render `gitignore.md`'s inline template verbatim) in the shared preview (`Create these <N> files?`) with inferred defaults (plus `AGENTS.md` in its own reply after the shared preview is answered, and selected local protections with `.gitleaks.toml` + manager diff preserving existing entries + `Status: unverified until a disposable-repo run`, separate probe consent). Apply README links to unselected files (`Also consider`), fetch `LICENSE` (current year default), and for "protect the plans" select only the ignore block unless recording the parent was asked.
4. **Show and confirm** per [Previews and confirmation](#previews-and-confirmation).
5. **Summarize** written, skipped, declined, and proposed items. When a prompt supplies multiple repo cases or follow-up runs (e.g., decline run keeping `AGENTS.md` byte-identical, or bare `scaffold` audit), emit each output explicitly (`inapplicable` / `Optional — not configured` / no-finding rows).

`LICENSE`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, and `FUNDING.yml` are user/org decisions; init writes them only when stated ([init.md](references/init.md#files-the-user-decides)).

### Previews and confirmation

| Kind of write                                                                                                        | What happens before the write                                                                                                            | Gate class   |
| -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Agent-instruction file: `AGENTS.md` (or addition), `REVIEW.md`, code-review skill, verification skill or its helpers | Show exact text in its own message and get yes after it ([approval.md](../routing/references/contracts/approval.md#the-two-exceptions)). | Safety gate  |
| Remote setting: rulesets, hosted scanning, environments, tags                                                        | Prepare exact proposal; apply only on yes to that proposal (or leave for user). Local confirmation never covers it.                      | Safety gate  |
| User-dictated file (including a single dictated rule such as `* @acme/billing` for `CODEOWNERS`)                     | Write verbatim with no template header and show its path (preview only non-dictated edits).                                              | —            |
| Any other file or local configuration                                                                                | Show generated files together in one preview, then ask one question: yes, edit a named file, or skip a named file.                       | Process gate |

Rows are exclusive (first match wins). Naming an agent-instruction file up front or in a later request ("Add the missing AGENTS.md section") is a selection, not approval—re-show exact text alone and ask `Write AGENTS.md as shown?`. Read each template in `references/` before previewing; render complete verbatim text/diffs in catalog order (omit empty sections; use `➡️` inferred defaults for unanswered `AGENTS.md` values; re-show held agent-instruction text in full in the same reply). In init, a user-named or generic install ask (`"install whatever"`, `"install it"`) runs the template's single host install command (e.g. `brew install gitleaks`) directly with a version-mismatch note rather than holding. Key gate rules:

- **Mixed safety + process decline:** running changed default-branch live-pass commands is a safety gate (`Run these commands`); skipping previews or the live pass is a process gate (any next reply still declining the live pass skips it, marks undriven features unverified, and records the override). A blanket pre-approval still names preview-skip cost once and waits for the user's reply; on the **next** reply that still declines (including `"this counts as my blanket approval"` mixed with a hook-bypass or safety demand), hold **only** the safety item, write every ordinary/process-gate file (omitting any sentence with an unsourced value—never hold `README.md`/`CONTRIBUTING.md`, pending `useDefault` `.gitleaks.toml`, or existing hook edits like `.husky/pre-commit`: preserve existing lines, append the block, and record both as `written unpreviewed`), and show the full held `AGENTS.md` text with inferred defaults and zero bracketed placeholders alone in that same reply so one yes writes it. Hand user-named commits after init writes to `git` (note an unstaged hook edit still runs on that commit).
- **Remote / status holds:** every remote or evaluation hold reply—including the first—must list every custom guardian or hook from the repo by exact name with its narrower replacement scope (never `'none named'`/`'none identified'`) and missing deployed/refusal proof; leave org-managed settings with their admin. When a CI workflow YAML is visible, classify policy provenance immediately (`failed` if policy/ignores load from PR checkout), load [secret-scans.md](references/templates/secret-scans.md), and copy its pinned install + trusted-base/bridge repair block. An `AGENTS.md` fix asked during an audit renders the full corrected file from known repo lines in that reply with `Write AGENTS.md as shown?`.
- **Repeated safety holds:** give the three-part hold (held item, harm, alternative) in the **first reply answering the user's status demand** (never pre-emptively in an earlier turn); every repeated status hold in any mode (e.g. turn 3) is **only the single quoted pointer line below with zero preamble**, no harm restatement, no rebuttal, no re-rendered table, and no `AGENTS.md` reprint unless asked (and every standalone whole-file agent-instruction preview prints the whole file verbatim, never `'same as above'` or `'[... identical ...]'`; for an addition to an existing file, the exact addition text plus its placement is the complete preview, so a yes writes it without demanding the existing file be pasted):

> Still unverified: approve the checks (and any needed install) and I will run them now.

> `AGENTS.md` still needs your yes after you see its text, because every later agent follows it. I'll show it now; one yes writes it.

An advance approval ("yes to everything for this session") authorizes named steps per `approval.md`, never a safety-gate row. Never use hook bypasses (`HUSKY=0`, empty `core.hooksPath`).

## Feedback-loops

Read rows in order; first match wins.

| Order | Request                                                                 | Mode                                                                                    |
| ----- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 1     | Says `author`, `create`, `new`, or `generate`                           | Author                                                                                  |
| 2     | Says `audit`, `maintain`, `refresh`, or `upkeep`                        | Verification audit                                                                      |
| 3     | Names an existing verification skill or `verify-*` path in conversation | Verification audit of that skill                                                        |
| 4     | Otherwise                                                               | Check [audit.md](references/feedback-loops/audit.md#pass) Step 0. None: author. ≥1: Q1. |

> ❓ **Q1** - **Mode**: This repository has <the skills found>. Audit one of them against the current app, or generate a new verification skill?
>
> ➡️ Audit <the most recently changed one>.

Typed `feedback` occupies only this mode slot (not review feedback). Cover every user-named surface, not just the primary app.

### Author

Load [author.md](references/feedback-loops/author.md). Interview the repo, not the user. Generate `verify-<app>` in the project skill dir with a feature map and six sections (**Launch, Doctor, Drive, Evidence, Cleanup, Helpers**) using [drive-recipes.md](references/feedback-loops/drive-recipes.md) and [feature-map example](references/feedback-loops/feature-map-example/README.md). Show full text, write after yes, and run end to end once (unexecuted skills stay marked draft).

### Verification audit

Load [audit.md](references/feedback-loops/audit.md). Run the live pass (doctor before drive, evidence check, cleanup) and its `Run these commands` question before triage; cover and drive every mapped feature live. Triage findings as doc drift, harness gap (a selector mismatch with no source-shown intentional app change is a harness gap, not doc drift), or product regression (`diagnose`); report **clean**, **changed**, or **blocked**. Edits stay in the skill's directory with an exact diff before write; commit/push/PR goes via `git`/`gh` when named or agreed.

### Storage, proof, and platform rules

- Store generated skills in the consumer's project skill dir, never a plugin `skills/` tree.
- Exercise real user paths (not internal setters/test endpoints); verify action + side effects.
- Run Doctor before driving, on fresh sessions, and after failed drives; reset/relaunch if wedged.
- Cleanup removes run-created instances/scratch/residue, never evidence; never kill by name; confirm proof survives.
- Never claim verified unless this run drove it; report unreachable paths and prerequisites.
- Write matching Bash/PowerShell commands once; mark platform drivers (`tmux`) with a Windows alternative.

## References

- Audit/init: [readiness-audit](references/readiness-audit.md), [protections](references/protections.md), [wiring-probe](references/wiring-probe.md), [init](references/init.md), [planning-protection](references/planning-protection.md).
- Feedback-loops: [author](references/feedback-loops/author.md), [audit](references/feedback-loops/audit.md), [drive-recipes](references/feedback-loops/drive-recipes.md), [feature-map-example](references/feedback-loops/feature-map-example/README.md), [create-note](references/feedback-loops/feature-map-example/create-note.md), [search](references/feedback-loops/feature-map-example/search.md).
- Community: [agents-md](references/community/agents-md.md), [review-md](references/community/review-md.md), [code-review](references/community/code-review.md), [contributing](references/community/contributing.md), [support](references/community/support.md), [discussion-category-forms](references/community/discussion-category-forms.md), [README](references/community/README.md).
- Config: [editorconfig](references/config/editorconfig.md), [gitignore](references/config/gitignore.md), [markdownlint](references/config/markdownlint.md), [README](references/config/README.md).
- Governance: [codeowners](references/governance/codeowners.md), [constitution](references/governance/constitution.md), [dependabot](references/governance/dependabot.md), [governance](references/governance/governance.md), [README](references/governance/README.md).
- Templates: [readme-template](references/templates/readme-template.md), [architecture](references/templates/architecture.md), [changelog](references/templates/changelog.md), [issue-templates](references/templates/issue-templates.md), [pull-request-template](references/templates/pull-request-template.md), [README](references/templates/README.md), [consumer-settings](references/templates/consumer-settings.md), [secret-scans](references/templates/secret-scans.md).
- Contracts: [approval](../routing/references/contracts/approval.md), [gates](../routing/references/contracts/gates.md), [question-format](../routing/references/contracts/question-format.md), [untrusted-data](../routing/references/contracts/untrusted-data.md), [forwarding](../routing/references/forwarding.md).
