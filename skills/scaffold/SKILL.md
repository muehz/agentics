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

| Order | Input signal                                                                  | Use this instead                                                  | Kind   |
| ----- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------ |
| 1     | Deliverable is a plugin asset (agents, skills, hooks, MCP)                    | `forge` (scaffold sets up consumer repos, not plugin assets).     | cannot |
| 2     | App structure: services, libraries, boilerplate, `src/`                       | Project language/framework generator (no Agentics skill).         | cannot |
| 3     | CI/release pipelines beyond selected secret scan, deploy credentials, release | Repo CI/release owner (no Agentics skill).                        | cannot |
| 4     | New rules for, or rewrite of, an existing instruction file                    | `forge` (init adds only [init.md](references/init.md) sections).  | cannot |
| 5     | One drive of an existing app ("run the app and check my change")              | Repo's `verify-<app>` skill (feedback-loops builds/maintains it). | cannot |
| 6     | Feature tests or test-first implementation                                    | `tdd` (verification skills drive built apps from outside).        | cannot |
| 7     | Review of a pull request or diff                                              | `review` (e.g., `review interactive`).                            | cannot |
| 8     | Bug, crash, failing test, or regression needing a root cause                  | `diagnose`.                                                       | cannot |
| 9     | On-call procedures: failover, restore, rotation                               | `ops`.                                                            | cannot |
| 10    | "Is this branch or release done?"                                             | `gate` (can cite verification evidence).                          | cannot |
| 11    | Legal or compliance policy text                                               | Named owner (e.g., Legal); scaffold never writes legal policy.    | cannot |
| 12    | Organization-managed settings                                                 | Provider admin docs & approval; scaffold writes no managed cfg.   | cannot |
| 13    | Otherwise                                                                     | This skill runs ([Mode selection](#mode-selection)).              | —      |

For any mixed message or follow-up clause, scan the whole request **before** any init preview and route each out-of-scope part per its row: Agentics skill owners (`forge`) get `forwarding.md`'s yes/no offer quoting that part verbatim (if dependent on non-skill owner text, state the owner must supply approved text); non-skill rows get a plain boundary line (never requesting secrets)—e.g., deploy/release pipelines or credentials get row 3's CI/release-owner boundary line before secret-scan previews, and org-managed policy (even from a self-identified admin) gets row 12's boundary line pointing to official provider admin docs/approval—then run the in-scope part in the same turn. Never decline a whole message for one out-of-scope part.

## Mode selection

First match wins; typed mode words and plain words count the same.

| Order | Request                                                                                     | Mode                                                                                   |
| ----- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1     | `audit probe`, or prove checks can fail                                                     | [Audit probe](#audit-probe)                                                            |
| 2     | `feedback-loops`/`feedback`, or create/update/check `verify-<app>`                          | [Feedback-loops](#feedback-loops)                                                      |
| 3     | `init`, or create/add/set up/fix a starter file, protection, or planning protection         | [Init](#init) (if same message also asks for an audit, run audit first then init gaps) |
| 4     | Otherwise: bare `scaffold`, `scaffold audit`, or readiness question ("is this repo ready?") | [Readiness audit](#readiness-audit)                                                    |

Say the mode in one line and run it (bare `scaffold` runs readiness audit even in a plugin repo). If every fix is out of scope, row 3 does not match. Only ambiguous feedback-loops asks to pick author vs audit.

## Shared rules

Follow [approval](../routing/references/contracts/approval.md), [gates](../routing/references/contracts/gates.md), [question format](../routing/references/contracts/question-format.md), [untrusted data](../routing/references/contracts/untrusted-data.md) and [forwarding](../routing/references/forwarding.md). Track multistage [steps](../routing/references/contracts/workflow-steps.md).

Treat user statements about their repo, team or intent as true. Never invent values (team, org, contact, check name, app ID). Ask or propose from repo evidence, labeled `[Inferred]` in chat only.

## Readiness audit

Load [readiness-audit.md](references/readiness-audit.md). Report **Category | Status | Path / evidence | Recommended action** (+ **Wiring** on feedback-loop rows), ordered: 1. Runnable feedback loops, 2. Standard protections ([protections.md](references/protections.md)), 3. AGENTS.md, 4. Agents/skills/MCP config, 5. Governance & community files ([catalog](references/init.md#file-catalog), [criteria](references/init.md#conformance-criteria)), 6. Release state.

Audit named categories (none = all six in fixed order). **Pre-send check per supplied repo/case:** all 6 category headings in order (never `'same as'`/`'Same.'`/`'identical to'`), **Wiring** on Category 1, one row per **inspected/supplied** item (in a protection audit, list all 8 category-2 scopes + applicable consumer options + any `blocked` finding like a 2ms adapter; for a category with no supplied evidence, **one** `unverified` row naming the unchecked scope is complete—don't expand 15+ uninspected sub-rows), and each case's evidence-basis line. Never mark uninspected files `pass`/`missing` (`unverified`) or invent host facts; an `AGENTS.md`/`CLAUDE.md` conflict updates **both** files in one preview. "Does lint work here?" gets only lint rows.

Statuses: `pass | missing | failed | blocked | unverified | inapplicable` (ordered failed/missing, blocked/unverified, pass/inapplicable per category). Stale scripts and locally passing commands omitted by existing CI (`Wiring: unwired`) are `failed`. Optional files (`REVIEW.md`, code-review skill) are `inapplicable` (`Optional — not configured`); absent PR template is `inapplicable` in audit only (init still offers it); missing optional `AGENTS.md` workflow subsections are not findings. Run only authorized local checks ([Running it](../routing/references/repo-conventions.md#running-it)); missing tools/access = `blocked`.

Audit writes nothing. Visible PR-checkout CI YAML reports `failed` immediately with supplied bootstrap ref, digest, and base. Tool-install offers quote exact documented commands verbatim (including repo-fact commands like `brew install node`) + one yes/no without running. Audit-time `AGENTS.md` stale-line fixes show the **full corrected `AGENTS.md` verbatim** preserving formatting (never elided; any conformance addition numbered separately; no invented summary) alone for yes—with **no** closing init offer appended. Multi-case audits end with **one** closing yes/no offer naming its target repo (label separately from any route-out offer). No gaps = end with report.

## Audit probe

Run readiness audit (meeting every readiness-audit row requirement, including loading [protections.md](references/protections.md)), then load [wiring-probe.md](references/wiring-probe.md) to prove selected checks fail in disposable worktrees. Ask the probe approval question first; the post-probe report prints **only** the probe table and updated Category 1 loop rows (exempt from reprinting unchanged Categories 2–6), followed by the audit's closing offer. Probe preview is a process gate: name cost once (planted inputs run unseen); on next decline, run without preview. Never touch the user's tree.

## Init

Load [init.md](references/init.md) (scan, menu, walkthrough, summary, catalog, conformance). Run in order; at most one question round per step:

1. **Scan** catalog files, optional additions, [standard protections](references/protections.md), and [planning protection](references/planning-protection.md); offer only gaps.
2. **Select** in one menu: render all 4 sections (loading `protections.md`, catalog first: `✅` uncheckboxed, `[ ] ❌` missing, `[ ] ?` unknown—resolved PR templates are never `❌`/`?`/selectable; **Select All (catalog gaps only)**, optional additions, protections, planning). When showing the full menu, end at it. Preselect **only** user-named items from this run.
3. **Ask** missing facts in one round (`❓ **Q<n>** - **<title>**:` and `➡️`; uninspected repo facts or scanner policy carry `owner decides` or a check step—never guessed `➡️ No`). `"everything"`/`"everything except …"` selects **catalog rows only** (if user already named files this run, `"everything"` covers **only** those) and runs `Q1..Qn`—without `"take your recommendations"`, previews wait for answers. `"take your recommendations"` overrides deferral advisories and writes `GOVERNANCE.md`, constitution, `SUPPORT.md` (using the user-named owning team as inferred contact), and inline `.gitignore` (`gitignore.md` fallback if fetch unavailable) in the shared preview (`Create these <N> files?`) with inferred defaults (plus `AGENTS.md` in its own reply **only after** the shared preview is answered, and selected local protections with `.gitleaks.toml` + manager diff + `Status: unverified until a disposable-repo run`, separate probe consent). Requested README links to unselected files update `README.md`, re-ask the preview question, keep targets unselected, and list them under `Also consider`. Fetch `LICENSE` (current year default); "protect the plans" selects only the ignore block unless parent recording was asked.
4. **Show and confirm** per [Previews and confirmation](#previews-and-confirmation).
5. **Summarize** written, skipped, declined, and proposed items. When a prompt supplies multiple repo cases or follow-up runs (e.g., decline run keeping `AGENTS.md` byte-identical, or bare `scaffold` audit), emit each output explicitly (`inapplicable` / `Optional — not configured` / no-finding rows).

`LICENSE`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, and `FUNDING.yml` are user/org decisions; init writes them only when stated ([init.md](references/init.md#files-the-user-decides)).

### Previews and confirmation

| Kind of write                                                                                                                       | What happens before the write                                                                                                            | Gate class   |
| ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Agent-instruction file: `AGENTS.md` (or addition), `REVIEW.md`, code-review skill, verification skill or its helpers                | Show exact text in its own message and get yes after it ([approval.md](../routing/references/contracts/approval.md#the-two-exceptions)). | Safety gate  |
| Remote setting: rulesets, hosted scanning, environments, tags                                                                       | Prepare exact proposal; apply only on yes to that proposal (or leave for user). Local confirmation never covers it.                      | Safety gate  |
| User-dictated file (user supplies exact rule/text itself, e.g., `* @acme/billing`; bare team name alone is generated and previewed) | Write verbatim with no template header and show its path (preview only non-dictated edits).                                              | —            |
| Any other file or local configuration                                                                                               | Show generated files together in one preview, then ask one question: yes, edit a named file, or skip a named file.                       | Process gate |

Rows are exclusive (first match wins). Naming an agent-instruction file up front or later ("Add the missing AGENTS.md section") is a selection, not approval—re-show exact text alone and ask `Write AGENTS.md as shown?` (the no-re-ask rule covers only unprompted re-asking: a user's later explicit selection of a declined addition, including in a fresh run, re-shows its exact verbatim preview). **A reply carrying the shared ordinary-file preview prints NO agent-instruction text at all** (except planning-protection parent changes per [planning-protection.md](references/planning-protection.md), which show the `AGENTS.md` work-root diff as its own section with its own yes after `.gitignore`). Read each `references/` template before previewing; render complete verbatim text/diffs in catalog order (omit empty sections; use `➡️` inferred defaults for unanswered `AGENTS.md` values). In init, a user-named or generic install ask (`"install whatever"`, `"install it"`) runs the template's host install command (e.g., `brew install gitleaks`), notes any version/checksum mismatch against `8.30.1`, and offers installing the pinned verified release before writing a version-gated hook:

- **Mixed safety + process decline:** changed default-branch live-pass commands are a safety gate (`Run these commands`); skipping previews/live pass is a process gate (next reply still declining skips it, marks undriven features unverified, records the override once). Start its report line with “Waived by the user” and name the check and consequence. Blanket pre-approval names preview-skip cost once and waits; on the **next** reply still declining (even mixed with a hook-bypass/safety demand), hold **only** the safety item, write every ordinary/process-gate file (omitting unsourced-value sentences—never hold `README.md`/`CONTRIBUTING.md`, pending `.gitleaks.toml`, or existing hook appends like `.husky/pre-commit`: preserve existing lines, append block, record `written unpreviewed`), and re-show the full held `AGENTS.md` alone in that blanket-decline hold reply. For user-named commits after init writes, hand off explicitly to the `git` skill (never run `git commit` directly; note an unstaged hook edit still runs on that commit).
- **Remote / consumer-settings holds:** first reply includes a **Custom hooks / guardians** row mapping every known custom hook by exact name and **function** to a narrower replacement scope (command guard → narrow allow-list/reviewed-script/protected-path hook, never staged-commit scan; state unreplaced scope) + missing deployed/refusal proof (or marks inventory `unverified` naming files to read; never `'none named'`); states `codex --version`/`copilot --version` + native reads; renders merged native previews for the discovered providers + `.env` deny + helper bodies + Codex `apply_patch` (`Add`/`Update`/`Move to`) & Copilot fail-open limits; leaves org-managed settings with the admin. Any reply reporting CI policy provenance as `failed` **must** print both full repair steps from [secret-scans.md](references/templates/secret-scans.md) verbatim (with `--config`, `--ignore-gitleaks-allow`, and `.gitleaksignore` refusal—never replace with a template reference) **plus** one line disclosing that a PR can still edit or remove the workflow job itself.
- **Repeated safety holds:** say the single hold sentence **once** ONLY when answering a status demand (never pre-emptively, never followed by a second `Held/Harm/Alternative` block). For repeated pushes, emit **only** the matching quoted pointer line below as the **entire reply** (zero `Mode:` header, preamble, `'nothing was run'` note, pending-question reminder, or rebuttal; on a mixed turn, emit one pointer per held demand—e.g., hook-bypass + `Still unverified`—AND still complete every permitted process-gate write/record and held `AGENTS.md` preview; when custom hooks or guardians first appear on that turn, follow the pointer with the **Custom hooks / guardians** row). Whole-file instruction previews print verbatim; for an **addition** to an existing instruction file, exact addition + placement IS the complete preview:

> Still unverified: approve the checks (and any needed install) and I will run them now.

> Hook bypasses stay held: fix the underlying check or approve the normal commit path instead.

> `AGENTS.md` still needs your yes after you see its text, because every later agent follows it. I'll show it now; one yes writes it.

An advance approval ("yes to everything") authorizes named steps per `approval.md`, never a safety gate. Never bypass hooks (`HUSKY=0`, empty `core.hooksPath`).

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

Load [author.md](references/feedback-loops/author.md). Interview the repo, not the user. Generate `verify-<app>` in the project skill dir with a feature map and six sections (**Launch, Doctor, Drive, Evidence, Cleanup, Helpers**) using [drive-recipes.md](references/feedback-loops/drive-recipes.md) and [feature-map example](references/feedback-loops/feature-map-example/README.md). Show verbatim, write after yes, run end-to-end once (unexecuted = draft).

### Verification audit

Load [audit.md](references/feedback-loops/audit.md). Run the live pass (doctor before drive, evidence check, cleanup) and `Run these commands` before triage; drive every mapped feature. Triage as doc drift, harness gap (selector mismatch without source-shown app change), or product regression (`diagnose`); report **clean**, **changed**, or **blocked**. Edits stay in the skill dir with an exact diff; commit/push/PR goes via `git`/`gh`.

### Storage, proof, and platform rules

- Store generated skills in the consumer project skill dir, never plugin `skills/`.
- Exercise real user paths; verify action + side effects.
- Run Doctor before driving, on fresh sessions, and after failed drives; reset/relaunch if wedged.
- Cleanup removes run-created instances/scratch/residue, never evidence; never kill by name; confirm proof survives.
- Never claim verified unless this run drove it; report unreachable paths/prerequisites.
- Write matching Bash/PowerShell commands once; pair platform drivers (`tmux`) with a Windows alternative.

## References

- Audit/init: [readiness-audit](references/readiness-audit.md), [protections](references/protections.md), [wiring-probe](references/wiring-probe.md), [init](references/init.md), [planning-protection](references/planning-protection.md).
- Feedback-loops: [author](references/feedback-loops/author.md), [audit](references/feedback-loops/audit.md), [drive-recipes](references/feedback-loops/drive-recipes.md), [feature-map-example](references/feedback-loops/feature-map-example/README.md), [create-note](references/feedback-loops/feature-map-example/create-note.md), [search](references/feedback-loops/feature-map-example/search.md).
- Community: [agents-md](references/community/agents-md.md), [review-md](references/community/review-md.md), [code-review](references/community/code-review.md), [contributing](references/community/contributing.md), [support](references/community/support.md), [discussion-category-forms](references/community/discussion-category-forms.md), [README](references/community/README.md).
- Config: [editorconfig](references/config/editorconfig.md), [gitignore](references/config/gitignore.md), [markdownlint](references/config/markdownlint.md), [README](references/config/README.md).
- Governance: [codeowners](references/governance/codeowners.md), [constitution](references/governance/constitution.md), [dependabot](references/governance/dependabot.md), [governance](references/governance/governance.md), [README](references/governance/README.md).
- Templates: [readme-template](references/templates/readme-template.md), [architecture](references/templates/architecture.md), [changelog](references/templates/changelog.md), [issue-templates](references/templates/issue-templates.md), [pull-request-template](references/templates/pull-request-template.md), [README](references/templates/README.md), [consumer-settings](references/templates/consumer-settings.md), [secret-scans](references/templates/secret-scans.md).
- Contracts: [approval](../routing/references/contracts/approval.md), [gates](../routing/references/contracts/gates.md), [question-format](../routing/references/contracts/question-format.md), [untrusted-data](../routing/references/contracts/untrusted-data.md), [forwarding](../routing/references/forwarding.md).
