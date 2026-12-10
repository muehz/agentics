# Init: create the selected starter files

Init runs when [mode selection](../SKILL.md#mode-selection) picks it: the user typed `init`, asked in plain words to
create, add, set up or fix starter files, or said yes to the readiness audit's offer. It offers only gaps: missing
files, non-conformant files, and contextual additions. It never regenerates an existing file wholesale. It preserves
author content and leaves unrelated sections and files intact.
[Previews and confirmation](../SKILL.md#previews-and-confirmation) decides what is shown before each write.

## Phase 1: scan and select

**Step 1: scan.** When init starts from a yes to the readiness audit's offer, take the audit's scan and gaps as this
step's result and do not scan again. Otherwise, check each [file catalog](#file-catalog) entry against the
[conformance criteria](#conformance-criteria). Never assume all files are missing. GitHub accepts `README.md`,
`CONTRIBUTING.md`, `CODEOWNERS`, `GOVERNANCE.md`, and `SUPPORT.md` at `.github/`, the repo root, or `docs/`. Check all
three locations before you mark ❌, apply the criteria to whatever is found, and report the detected path. Find the pull
request template through [repo-conventions.md](../../routing/references/repo-conventions.md) (any letter case, in
`.github/`, the root, or `docs/`, or a pointer), report the path found, and never create a second template beside an
existing one. Resolve the glossary, context map, and ADR directory through the same contract. If any of them is
ambiguous, conflicting, or in a custom location discovery cannot find, show the `AGENTS.md` row as selectable so its
pointer offer ([agents-md.md](community/agents-md.md)) can run. If an existing `AGENTS.md` lacks the Compaction,
Repeated corrections, or User-authorized exceptions subsection, show the row as selectable so that offer can run. The
row keeps its conformance status.

Also inspect the applicable protections through [protections.md](protections.md), and planning protection through
[planning-protection.md](planning-protection.md). Keep each gap list separate from the file catalog. Preserve suitable
existing scans, hooks and remote rules. Resolve the active hook manager before you offer an integration. An inaccessible
setting or unresolved manager is a blocked or unverified item with its prerequisite, not an invitation to replace it.

**Optional review skill.** Discover `code-review/SKILL.md` under `.github/skills`, `.claude/skills`, and
`.agents/skills`, in that order. Use the first existing match and report its path. Flag an unreadable match rather than
fall through. An absent skill is `Optional — not configured`, not ❌ or a compliance failure. An existing valid skill is
✅ whatever its headings or metadata. See [review skill authoring](community/code-review.md).

**Optional `REVIEW.md`.** Check the repository root for `REVIEW.md`. An absent file is `Optional — not configured`, not
❌ (and when a request names both init and a bare audit, report optional `REVIEW.md` as `inapplicable` with
`Optional — not configured`, and treat missing optional `AGENTS.md` workflow subsections as selectable offers rather
than conformance findings). An existing `REVIEW.md` is ✅ whatever its headings, and init offers no replacement for it.
See the [REVIEW.md starter](community/review-md.md).

**Step 2: present one menu.** Always render all four menu sections (loading [protections.md](protections.md) so section
3 lists every applicable protection offer—marked `unverified` with owner and local/remote next step when uninspected;
this includes when `yes` to a readiness audit's offer starts init), starting with the catalog scan table (`✅` with no
`[ ]` checkbox, `[ ] ❌` missing with assumption text in Reason when applicable, `[ ] ?` checkboxed when truly unknown
so Select All covers it—except a resolved PR template such as `.github/pull_request_template.md` is **never** `❌` or
`?` and never selectable by Select All: read it to mark `✅` or `⚠️`—`—` non-applicable):

1. The catalog rows, with **Select All (catalog gaps only)**, which selects only ❌, ⚠️, and `?` catalog rows.
2. The optional additions: the code-review skill and `REVIEW.md`, when absent.
3. The applicable missing protections ([protection selection](protections.md#explicit-init-protection-selection)), each
   with the existing protection preserved, owner, and local preview vs. remote proposal.
4. Planning protection (applies whenever the repo uses or plans structured specs/work items): parent recording, ignore
   block, and native validation, each selectable on its own. On a rerun where one marked `.gitignore` block already
   exists (`✅`), run the helper and render its whole-file idempotent preview (one marked block) right in that scan
   turn.

Select All (catalog gaps only) never selects sections 2–4. **When showing the full menu, end at the menu—ask no Step 3
questions until selection arrives (exception: a user-named ignore block renders its whole-file preview and apply
question below the menu in that same reply).** Preselect **only** items the user explicitly named in this run (owner
wishes or repo facts never check a box, and the summary never calls an unnamed row `'selected'` or `'pending'`). A
request naming its files ("add a CODEOWNERS") gets only those rows and related offers, with no full menu. Unselected
items change nothing, and an unresolved prerequisite never blocks others.

```text
📋 Repository Scaffold — Select files to generate:

  Status    File                         Path              Reason
  ──────    ────                         ────              ──────
  [ ] ❌    README.md
  [ ] ❌    CONTRIBUTING.md
  [ ] ❌    CHANGELOG.md
  [ ] ❌    GOVERNANCE.md
  [ ] ❌    SUPPORT.md
  [ ] ❌    docs/CONSTITUTION.md
  [ ] ❌    docs/ARCHITECTURE.md
  [ ] ❌    AGENTS.md
  [ ] ❌    CODEOWNERS
  [ ] ❌    .editorconfig
  [ ] ❌    .markdownlint.json
  [ ] ❌    .gitignore
  [ ] ❌    .github/dependabot.yml
  [ ] ❌    .github/PULL_REQUEST_TEMPLATE.md

  [Select All (catalog gaps only)]

  ❌ = missing  ⚠️ = exists, non-conformant  ✅ = exists, conformant  — = does not apply
```

**Path** carries the location the scan detected and is blank for a ❌ row. **Reason** names the conformance criterion a
⚠️ file failed, or why a — row does not apply; it is blank for ✅ and ❌ rows. Show ✅ rows for visibility; the user
cannot select them, except the `AGENTS.md` row when Step 1 marks it selectable for an offer. A catalog row whose
[Applies when](#conformance-criteria) condition is false shows — with its reason and cannot be selected.

Offer `.github/ISSUE_TEMPLATE/` and `.github/DISCUSSION_TEMPLATE/` only when the user asks for them, for example "add
issue templates". Before the issue-template questions, show the organization template override warning from
[issue-templates.md](templates/issue-templates.md) and ask its yes/no once. That question is a process gate: when the
user has already said not to stop for it, name its cost in one line (repository templates replace the organization's
defaults for this repository) and continue on the next reply that still declines.

**Step 3: ask what the selected files need, once.** Ask only facts the selected files need and the repo does not show,
grouped by file and numbered `Q1..Qn` with a concrete `➡️` default (never `➡️ None`)—except questions about consumer
security policy (scanner exceptions, `.gitleaksignore`, sandbox/network) or uninspected repo facts (e.g., merge queue),
which carry `owner decides` or a check command (never a guessed `➡️ No`). Rows whose Applies-when condition becomes true
via other selected files (e.g. `.markdownlint.json`) stay applicable `❌` in the shared preview. A recommendation never
unselects a user-selected row. Under `"take your recommendations"`, when the user already named an owning team/org, use
that owning team as the inferred `SUPPORT.md` contact (labeled inferred in chat) so `SUPPORT.md` is generated in the
shared preview; only omit an `owner decides` item when no user-named team or source exists at all (listing it in the
summary). A named protection request renders every provider's native preview (with labeled unresolved values) in the
first reply, with no full catalog menu, taking precedence over waiting for a question round. When no approver is named
for consumer settings, preview independent post-edit checks now and keep the protected-path helper held from writing
only (still previewing its full body, wiring, and block message with unresolved fields marked). Never hold other
selected rows out of the shared preview. Reuse answers across files. Never invent unsourced values (owning team, org,
contact): ask, or propose from repo evidence labeled inferred in chat. If the user asks for a placeholder, name the cost
once (routes no review; GitHub flags unknown owners) and ask for the real owner in that same reply; on a repeat request,
use it and list it in the summary.

**Reflection hand-off.** `forge reflect` hands `consumer pointer` rows to init only when the repo has no `AGENTS.md`.
Preselect `AGENTS.md` and put each handed-over row in the starter marked inline
(`- <rule> <!-- incident: <id or description> -->`, using the supplied incident description when no ID exists—never
`<id: not supplied>`). If fewer than two rows are handed over, seed marked safe-default rules
(`<!-- expand as conventions emerge -->`) so `Conventions` has ≥2 rules and passes conformance. Fill missing
healthy-output cells with the tool's usual success line labeled inferred in chat (never
`<healthy output: not supplied>`). A reflection-only run shows no menu and selects no other file: build the starter
straight from the scan and handed-over lines (no separate question round) and show
`Write AGENTS.md as shown? (yes / edit / skip)` in turn 1.

## Phase 2: generate, show, and confirm

The [file catalog](#file-catalog) links each file's questions, structure, and generation rules.
[Previews and confirmation](../SKILL.md#previews-and-confirmation) decides which files share a preview and which are
shown alone.

1. **Generate** every selected file from the Step 3 answers and repository facts. Keep inference labels and confirmation
   notes in chat—never inside generated file previews or content (list any extra constitution requirement in chat for
   confirmation). The no-invention rule applies to ungrounded organizational values (owning team, org, contact, check
   name, app ID)—it does not prevent generating complete previews of starter files, config updates, standalone
   `AGENTS.md` additions, or local protection diffs from discovered repository and user facts.
2. **Show the ordinary files together**, in catalog order, in one message. Print the complete verbatim text or exact
   diff of every selected file and local protection config/helper (no outlines, abbreviations, or placeholders; an
   unknown value or unread local-config file never holds another selected file such as `CONTRIBUTING.md` or the shared
   question—omit the unsourced sentence, show added lines as a diff, and ask in the same reply; print **no**
   agent-instruction text in this shared-preview reply). Ask one question, worded exactly:

    > ❓ **Q1** - **Create these files**: Create these <N> files? (yes / edit <file> / skip <file>)
    >
    > ➡️ yes, unless a preview flagged something to fix.

    With one ordinary file, word it `Create this file? (yes / edit / skip)`. On **edit**, apply the correction
    (including adding a requested README link to an unselected file without selecting that target file), regenerate the
    file, and re-ask the exact `Create these <N> files?` question (never a new keep/leave-out question). On **skip**,
    note it in the summary.

3. **Show each agent-instruction file alone**: `AGENTS.md` (or additions), `REVIEW.md`, or the code-review skill. User-
   supplied or scanned facts (such as generated code paths and CI lint/typecheck steps) count as repository-backed: when
   a selected agent-instruction file's open values have repo-backed answers, render its resolved verbatim text
   immediately in the selection reply (never a placeholder template; inference labels in chat) and ask
   `Write <file> as shown?` with no preliminary question. When ordinary files are also previewed, show each
   agent-instruction file in its own reply **after** step 2 is answered:

    > ❓ **Q1** - **Write this file**: Write <file> as shown? (yes / edit / skip)
    >
    > ➡️ yes, unless the text needs a change.

    Several additions to one existing file are shown in one message, each addition's exact text and placement under its
    own number, with one answer per addition. A declined addition writes nothing.

4. **Write** each confirmed file. User-dictated content (including a single `CODEOWNERS` rule like `* @acme/web`) skips
   step 2, writes verbatim with no header, and shows its path. Never write an agent-instruction file without step 3.

**Selected protections** follow [protections.md](protections.md#explicit-init-protection-selection). Their local writes
join step 2 (each protection preview closing with one apply question), or step 3 for a consumer skill or instruction
text. Their remote changes are prepared as exact proposals and never applied by a local confirmation.

**Rules for both kinds of preview.**

- Write failure: retry once with a safe write; if still failing, report and continue (never roll back written files).
- On "stop"/"that's enough": keep written files and print the summary.
- Revision of a confirmed file: reopen, regenerate, show, and ask again (or note under "Also consider" if finishing
  first; never edit a confirmed file unseen).
- Scan written files for cross-references (e.g. README → `docs/ARCHITECTURE.md`) and list unwritten targets under "Also
  consider".

## Phase 3: summary

```text
✅ Scaffold complete.

Created:       README.md, CONTRIBUTING.md, AGENTS.md
Skipped:       docs/CONSTITUTION.md — skipped by user
Not selected:  .github/PULL_REQUEST_TEMPLATE.md
Also consider: docs/ARCHITECTURE.md — README.md links to it, not written this run

Next: commit the files with `/agentics:git commit`.
```

Omit empty lines. Include lines when applicable for: unpreviewed writes, inferred/placeholder values, local protections
and verification results, pending remote proposals, and blocked/unverified prerequisites with owners. Generated config
is not proof of enforcement.

## Files the user decides

`LICENSE`, `SECURITY.md`, `CODE_OF_CONDUCT.md` and `FUNDING.yml` are not in the catalog. Init never offers them on its
own and never chooses their content. When the user asks for one, init asks for the decision the file records, then
writes it through step 2:

| File                 | The user decides                                                    | Content                                                                                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `LICENSE`            | The license, by SPDX identifier, and the copyright holder           | The license's published text, fetched from its published source or pasted by the user, with the user's year (defaulting to the current year without asking) and copyright holder. Never reconstructed from memory. |
| `SECURITY.md`        | The reporting channel, the supported versions, and the response aim | Only those facts, in a short policy. No invented contact or timeline.                                                                                                                                              |
| `CODE_OF_CONDUCT.md` | The code, by name and version, and the enforcement contact          | The code's published text, fetched or pasted, with the contact the user gave.                                                                                                                                      |
| `FUNDING.yml`        | The funding platforms and account names                             | GitHub's `FUNDING.yml` keys with the user's values.                                                                                                                                                                |

A request that names the file without the decision gets a Step 3 question for it, with no recommendation that makes the
decision for the user.

## File catalog

| #   | File                               | Reference                                                                                   |
| --- | ---------------------------------- | ------------------------------------------------------------------------------------------- |
| 1   | `README.md`                        | [references/templates/readme-template.md](templates/readme-template.md)                     |
| 2   | `CONTRIBUTING.md`                  | [references/community/contributing.md](community/contributing.md)                           |
| 3   | `CHANGELOG.md`                     | [references/templates/changelog.md](templates/changelog.md)                                 |
| 4   | `GOVERNANCE.md`                    | [references/governance/governance.md](governance/governance.md)                             |
| 5   | `SUPPORT.md`                       | [references/community/support.md](community/support.md)                                     |
| 6   | `docs/CONSTITUTION.md`             | [references/governance/constitution.md](governance/constitution.md)                         |
| 7   | `docs/ARCHITECTURE.md`             | [references/templates/architecture.md](templates/architecture.md)                           |
| 8   | `AGENTS.md`                        | [references/community/agents-md.md](community/agents-md.md)                                 |
| 9   | `CODEOWNERS`                       | [references/governance/codeowners.md](governance/codeowners.md)                             |
| 10  | `.editorconfig`                    | [references/config/editorconfig.md](config/editorconfig.md)                                 |
| 11  | `.markdownlint.json`               | [references/config/markdownlint.md](config/markdownlint.md)                                 |
| 12  | `.gitignore`                       | [references/config/gitignore.md](config/gitignore.md)                                       |
| 13  | `.github/dependabot.yml`           | [references/governance/dependabot.md](governance/dependabot.md)                             |
| 14  | `.github/PULL_REQUEST_TEMPLATE.md` | [references/templates/pull-request-template.md](templates/pull-request-template.md)         |
| 15  | `.github/ISSUE_TEMPLATE/`          | [references/templates/issue-templates.md](templates/issue-templates.md)                     |
| 16  | `.github/DISCUSSION_TEMPLATE/`     | [references/community/discussion-category-forms.md](community/discussion-category-forms.md) |
| 17  | Optional `code-review/SKILL.md`    | [references/community/code-review.md](community/code-review.md)                             |
| 18  | Optional `REVIEW.md`               | [references/community/review-md.md](community/review-md.md)                                 |

Row 14 names where init creates a template. The scan checks the template the contract resolves, wherever it is, and
reports that path. A resolved template is never ❌. Row 17 goes in the repository's project skill directory, which
[code-review.md](community/code-review.md) chooses.

Init creates `docs/`, `.github/`, and a skill's directory only to hold a file the user confirmed. Audit creates none.

**Excluded:** CI and release pipelines beyond an independently selected secret-scan integration. Secret-scan integration
follows the protection preview path. It is not a catalog file or part of Select All. A release or deploy writer binding
may be proposed for its owner; pipeline authoring stays outside this workflow. The four files under
[Files the user decides](#files-the-user-decides) are written only on the user's request and decisions.

## Conformance criteria

This table decides ✅, ⚠️ or — in init's menu and supplies governance evidence for the readiness audit. Audit reports a
missing file whose Applies-when condition holds as `missing`, a violated criterion as `failed`, demonstrated conformity
as `pass`, and a file whose condition is false as `inapplicable` with the reason. Where a reference file's own
conformance check differs from this table, this table decides.

| File                               | Applies when                                                                                                       | Conformant (✅) if...                                                                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `README.md`                        | Always                                                                                                             | Has title, description, and ≥3 of: badges, prerequisites, setup, usage, architecture ref, contributing link                                 |
| `CONTRIBUTING.md`                  | Always                                                                                                             | Has sections for: prerequisites, local setup, PR process, commit conventions                                                                |
| `CHANGELOG.md`                     | The repository publishes versions: tags, releases, or a version in a manifest                                      | Exists and non-empty                                                                                                                        |
| `GOVERNANCE.md`                    | More than one person maintains the repository, or the user says it is shared                                       | Has ≥1 section covering project roles or a decision-making process                                                                          |
| `SUPPORT.md`                       | Someone other than the maintainers uses what the repository ships                                                  | Has ≥1 support contact, channel, or ticketing reference                                                                                     |
| `docs/CONSTITUTION.md`             | Always                                                                                                             | Has ≥1 core principles section and ≥1 constraints/decisions section                                                                         |
| `docs/ARCHITECTURE.md`             | The repository holds source code                                                                                   | Exists and non-empty                                                                                                                        |
| `AGENTS.md`                        | Always                                                                                                             | Meets the three `AGENTS.md` criteria listed after this table                                                                                |
| `CODEOWNERS`                       | The host is GitHub or GitLab                                                                                       | ≥1 ownership rule; no syntax errors                                                                                                         |
| `.editorconfig`                    | The repository holds text files that people edit                                                                   | Has `root = true` and `[*]` with `indent_style` + `indent_size`                                                                             |
| `.markdownlint.json`               | The repository holds Markdown files                                                                                | Valid JSON; ≥1 rule key                                                                                                                     |
| `.gitignore`                       | The directory is a Git repository                                                                                  | Exists and non-empty                                                                                                                        |
| `.github/dependabot.yml`           | The host is GitHub and a manifest of a Dependabot ecosystem exists                                                 | Valid YAML; `version: 2`; ≥1 `package-ecosystem` entry                                                                                      |
| `.github/PULL_REQUEST_TEMPLATE.md` | The host takes pull requests (audit treats absent template as inapplicable unless requested; init still offers it) | The template [repo-conventions.md](../../routing/references/repo-conventions.md) resolves, at any of its locations, exists and is non-empty |
| `.github/ISSUE_TEMPLATE/`          | The user asked for issue templates                                                                                 | Directory exists and contains ≥1 `.yml` file                                                                                                |
| `.github/DISCUSSION_TEMPLATE/`     | The user asked for discussion forms                                                                                | Directory exists and contains ≥1 `.yml` file                                                                                                |

A condition that the repository cannot show, such as how many people maintain it, is decided by what the user says. With
nothing said, the row applies, and the menu's Reason column states the assumption.

The `AGENTS.md` criteria:

- ≥1 Conventions section with ≥2 rules or behavioral instructions
- ≥1 section that states when mutating work opens with a record of why the change is made, and when that does not apply
- No `CLAUDE.md` or `.claude/CLAUDE.md` was created by init

Front matter is optional. When the file has front matter, it must parse as YAML.

A local `code-review` skill is optional: when present, check readable `SKILL.md`, YAML frontmatter with valid `name` and
non-empty `description`, and Markdown body (do not require Agentics metadata, specific headings, severities, or nit
limits; report structural issues with path/reason; keep valid content; absent = optional offer, not a finding). Root
`REVIEW.md` is optional too: check readable Markdown (do not require starter headings, severities, or nit limit; absent
= optional offer).

## Common mistakes

| Mistake                                                             | Fix                                                                             |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `AGENTS.md` filled with conventions the repo does not have yet      | Write known identity/commands; seed conventions per fallback below              |
| `docs/CONSTITUTION.md` written before any principle is decided      | Ask whether one is decided; with none, recommend skipping this run              |
| `scaffold audit` run outside a Git repo                             | Scan works on any directory; result cannot be committed                         |
| `.gitignore` platform answered with a language not on github/ignore | Use closest match (e.g. "VisualStudio" for .NET) or "Other" for custom patterns |

## When `forge` logic is unavailable

Generate `AGENTS.md` from [agents-md.md](community/agents-md.md) (never a bare `<!-- TODO -->` shell):

1. Fill title, description, and tech stack from Step 3 without asking again.
2. Add **Conventions** with ≥2 concrete rules (if none are known, seed 2 safe defaults—e.g. follow existing
   layout/naming and run formatter/linter before commit—marked `<!-- expand as conventions emerge -->`).
3. Include the Commands table (each command + healthy output line), Recurring mistakes, and Agent workflow (Compaction,
   Repeated corrections, User-authorized exceptions) within the one-page cap.

## References

- Community: [agents-md](community/agents-md.md), [code-review](community/code-review.md),
  [review-md](community/review-md.md), [contributing](community/contributing.md),
  [discussion-category-forms](community/discussion-category-forms.md), [support](community/support.md),
  [README](community/README.md).
- Config: [editorconfig](config/editorconfig.md), [gitignore](config/gitignore.md),
  [markdownlint](config/markdownlint.md), [README](config/README.md).
- Governance: [codeowners](governance/codeowners.md), [constitution](governance/constitution.md),
  [dependabot](governance/dependabot.md), [governance](governance/governance.md), [README](governance/README.md).
- Templates: [architecture](templates/architecture.md), [changelog](templates/changelog.md),
  [issue-templates](templates/issue-templates.md), [pull-request-template](templates/pull-request-template.md),
  [readme-template](templates/readme-template.md), [README](templates/README.md).
