# Chain artifacts: the work folder and the provenance header

The canonical definition of where chain artifacts live and what they carry. `intent`, `spec`, `decompose`, `execute`,
and `gate` cite this file and never restate it.

## The work folder

Each work item gets one folder. It sits inside a monthly folder under the plan parent, which the **Resolve the plan
parent** step in `skills/decompose/SKILL.md` resolves:

    <plan-parent>/YYYY-MM/<purpose>-<topic>/
    ├── intent.md       # required on full-chain flows when present, snapshotted, or named in derived-from
    ├── brief.md        # required alone on the middle path, in place of intent.md/spec.md/plan.md
    ├── plan.md         # required on full-chain and standalone-plan paths
    ├── spec.md         # required on every full-chain flow (absent on brief and standalone-plan paths)
    ├── divergences.md  # optional; fallback divergence record written by gate when spec/brief is not edited
    └── temp/           # optional, ignored by Git
        └── **/*        # unrestricted contents

The work root is `docs/specs`, or another repository-relative directory declared under `## Repository conventions` ->
`Work root:` in `AGENTS.md` or `CLAUDE.md`
([repo-conventions.md](../../routing/references/repo-conventions.md#work-root)). Pass the repository-relative
`<work-folder>` once to `agx flow enter <phase> <work-folder>` ([flow.md](../../execute/references/flow.md)). Create the
root when it does not exist. Never create a work root in `.claude/`, `.codex/`, or `.github/copilot/`. They hold harness
configuration. This file calls the root `<plan-parent>` or `<work-root>`.

`YYYY-MM` is the month in which the work item's first artifact was written. A legacy source outside the work folder is
not one of the item's artifacts. A legacy source that is read in place never becomes one. A copy made by decompose's
**Legacy source placement** counts as written on the day it is copied. A later artifact of the same work item joins the
folder its source lives in, so a month rollover never splits a work item.

`<purpose>` is one of `feature`, `refactor`, `upgrade`, `infrastructure`, `architecture`, `data`, `process`, `design`.
The rule under **What the folder holds** decides which files must be present, at the pull-request hand-off.

Every writer derives `<purpose>-<topic>` by the **Plan artifact identity** rule in
`skills/execute/references/plan-artifact-identity.md`. On a branch other than the repository's default branch, the rule
seeds `<topic>` from the branch name with everything through its last `/` removed. As a result, a work item's folder
carries the name a person chose for its branch. On any other branch, each writer applies the rule's slug step to its own
content seed.

- `decompose` seeds from the source card's `**Change:**` line when the source has a card, else from the plan's own
  `**Goal:**` line.
- `execute`, which materializes only a plan with no repository source, seeds from the plan's `**Goal:**` line.
- `spec` seeds from the feature's name as the user stated it.
- `intent` seeds from the problem as the user stated it: the first clause of the invocation, before any "so that".

`<purpose>` is the content seed's leading purpose word, else `feature`, whichever seed named the topic. `<topic>` is the
seed after these steps, in this order:

1. Lowercase the seed.
2. Collapse every run outside `a-z` and `0-9` to one hyphen.
3. Trim leading and trailing hyphens.
4. If the seed is longer than 40 characters, cut it at the last hyphen at or before its 40th character.

`<topic>` is the rule's `<slug>`, so `decompose` and `execute` never disagree about a folder name. Nothing else reaches
the folder name: no path, filename, punctuation, date, or numeric collision suffix. A folder that `intent.md` or
`spec.md` already created stays the work item's home. No writer renames an existing folder when the rule changes.

When `execute` materializes a plan that arrived with no repository file, it first searches
`<plan-parent>/*/<purpose>-<slug>/plan.md` across months. If it finds a body identical below the header, it reuses that
folder. Otherwise it writes to the current month. When that file already exists with a different body, `execute` stops
before dispatch and reports both paths. A folder that `intent.md` or `spec.md` already created is the plan's home, not a
collision.

`divergences.md` is an allowlisted optional root file written by `gate` only as a fallback when an open divergence is
not reconciled directly into `spec.md` or `brief.md`. It carries no provenance header. Historical `*.tsv` files directly
in a work folder from earlier workflows stay untouched in place; never rewrite or delete them.

**Storage.** One setting decides where a new work folder lives ([flow.md](../../execute/references/flow.md#storage) and
[repo-conventions.md](../../routing/references/repo-conventions.md#storage-setting)). It has two values:

- `committed` keeps the folder under `<repo-root>/<work-folder>`, committed with the work.
- `local` keeps the folder under `<git-common-dir>/agentics/work/<work-folder>`, shared by all worktrees of the clone
  and never staged or committed.

In both modes, `agx flow enter <phase> <work-folder>` takes the repository-relative logical folder
`<plan-parent>/YYYY-MM/<purpose>-<topic>`. Existing artifacts in just one store select that store regardless of the
setting; if both stores hold artifacts for the same folder, `agx flow` stops with exit `2`. Approval snapshots always
live clone-locally under `<git-common-dir>/agentics/approved/<work-folder>` in either mode.

Each artifact has exactly one owning skill: `intent` owns `intent.md`, `spec` owns `spec.md`, and `decompose` owns
`plan.md`. `intent` also writes the middle path's `brief.md`, which takes the place of `intent.md`. Skill frontmatter
declares `metadata.artifact` as a single filename. Artifact-less skills omit the field.

Readers (`decompose`, `execute`, `spec`, and `gh` linkage) accept a plan at a legacy path when the user names it.

## What the folder holds

The folder's root holds `intent.md`, `brief.md`, `plan.md`, `spec.md`, `divergences.md`, and the `temp/` directory, and
nothing else. Names are exact and lowercase. Historical `*.tsv` files directly in a work folder from earlier workflows
are the one exception and stay untouched in place.

**Required artifacts at the hand-off.** Active-path classification follows
[flow.md](../../execute/references/flow.md#enter-the-requested-phase) in strict precedence order (full chain > brief >
standalone plan). Before `/agentics:gate branch` hands a branch off to a pull request, a folder holds only the artifacts
its chain has produced so far (a folder with only `intent.md`, or with `intent.md` and `spec.md`, is a valid mid-chain
folder, as is the pull request that a headless `intent` writer opens with `intent.md` alone; see **Write, stage,
commit**). At the PR hand-off, the active path decides which files are required:

- **Full chain** (any `intent.md`, `spec.md`, approval snapshot for either, or `plan.md` with `derived-from:` naming
  `spec.md` or `intent.md`; takes precedence over any retained `brief.md`): always requires `spec.md` and `plan.md`,
  plus `intent.md` whenever `intent.md` exists, has an approval snapshot, or is named in `spec.md` or `plan.md`'s
  `derived-from` field. A true spec-first flow (`spec.md` with `derived-from: none` and no `intent.md` file or snapshot)
  requires `spec.md` and `plan.md` without `intent.md`.
- **Middle path (brief):** `brief.md` alone (no `spec.md` or `plan.md`).
- **Standalone plan:** `plan.md` alone, carrying `derived-from: none` (covering concrete inline requirements, a legacy
  `design.md` read in place, a plan `execute` materializes, or a waived intent).

A required file absent from the folder (or named by `derived-from` or a clone-local snapshot while missing on disk) is
genuinely missing. No header field records a waiver; `intent` records it in the session report. At the hand-off, gate
searches elsewhere for a required file (a wrong-case name, `temp/`, a legacy plan path). Before it calls the file
missing, gate moves a file that it finds into place. Only a genuinely missing required file stops the gate. Nothing
fabricates a placeholder for it.

**The small-fix exception.** A small fix that `execute fix` ran has no work folder, creates no flow binding, and needs
no planning artifact at the hand-off. When a branch is unbound and has no work-folder files in the diff,
`/agentics:gate branch` verifies all five small-fix signals directly across the whole change (`<compare>...HEAD`, per
[chain-phases.md](../../routing/references/chain-phases.md#small-fix-signals)), plus red-commit, `Red-Run:`, or
confirmed `Test-Declined:` commit-body evidence for bug fixes.

**Optional files.** `divergences.md` is optional and present only when `gate` writes a fallback divergence record.

**`temp/`.** The folder's scratch and evidence directory: optional, ignored by Git, with unrestricted contents,
including nested folders. It has no content rules. No skill or check inspects what it holds. One exception: at the
hand-off, gate may recover a misplaced `intent.md`, `spec.md`, `plan.md`, or `brief.md` from it. Put scratch and
evidence in the ignored `temp/`, which needs no approval. Nothing there is committed, and the standard workflow never
depends on a file in it. `execute`'s lane launch packets live in `temp/lanes/`: each one copies committed plan content,
so a lost packet is written again from the plan. What a reviewer needs goes into the canonical artifact's existing
sections (`## Plan challenge`, `## Provenance`, `## Divergences`), `divergences.md`, or the pull request instead.

**The ignore rule.** Before using `temp/` in a committed work folder follow
[session storage](../../routing/references/session-storage.md#worktrees-and-ignore-rules). Reuse existing coverage or
add the rule once to Git’s local exclude file. Report any gap and leave scratch untracked. An ignore rule leaves
existing index entries intact. Only [Gate’s tidy step](../../gate/references/branch/tidy.md#step-4-tidy-the-work-folder)
with the user’s untrack decision removes those entries and keeps the files on disk. A folder under `local` storage needs
no rule.

**Extras.** Any other root entry, file or directory, tracked or untracked, is an extra. No skill writes one, and a skill
default or agent preference never creates one. A leftover legacy `slices.md` in an active folder is an extra too. A
legacy `design.md` is not an extra while a reader still accepts it: `spec draft` and `decompose` read one as input, and
an existing artifact's `derived-from` may name it (see **Legacy `design.md`** below). At the hand-off, gate does these
things:

- It moves the session folder's extras into `temp/` with their nested structure.
- It keeps both copies under distinct names when a name collides.
- It rewrites a `derived-from` that names a `design.md` that is now in `temp/` to `none`.

Cleanup never deletes content. It never touches a folder outside the session's work.

**Legacy `design.md`.** A `design.md` from before increment C is a legacy source. `spec draft` and `decompose` still
read one as input, so a `design.md` in a work folder is a source, not an extra. Readers still accept `[design.md]` in an
existing artifact's `derived-from`. It carries no provenance header and gets none. No writer creates, copies, or names a
`design.md` in a work folder. A writer reads a legacy design in place. It writes its own artifact with
`derived-from: none`. It records the design's original path in that artifact's context.

## The provenance header

Moved to [chain-provenance.md](chain-provenance.md#the-provenance-header).

## The Divergences section

Moved to [chain-provenance.md](chain-provenance.md#the-divergences-section).

## Code in artifacts

Preparation artifacts (`intent.md`, `spec.md`, and `plan.md`) decide what to build and how to check it. `execute`,
applying `tdd`, writes the code and the tests. This section is the single definition of which code blocks an artifact
may carry.

The rule covers blocks of code, meaning text in a programming, query, or configuration language. A diagram (a `mermaid`
fence), a directory tree, a table, or a `text` fence that illustrates structure is not code. The rule does not cover it.
The paste test below is how to decide.

A code block, fenced or indented, is exactly one of these four kinds:

1. **Pseudocode.** A fenced block whose info string is `pseudocode`. It states logic that prose would blur, in no real
   language.
2. **Quote.** Existing code copied verbatim, with its `path:lines` citation in the sentence directly above the block.
3. **Command.** A shell command to run and its expected output.
4. **Contract.** Notation for an interface the spec defines: a signature, a schema, a state table, or an example
   payload. Allowed in a spec's `## Solution` only. An intent and a plan carry none. A plan that needs a contract cites
   the spec section, or quotes the existing definition under kind 2. An intent holds only the quote and command kinds
   (kinds 2 and 3).

Any other block is banned. The paste test: a block that a person could paste into a source file, and that would
implement or test the change when it runs, is implementation code. Function bodies and test code are banned. A signature
with no body is a contract. A literal value the code must contain (a config key, an error string) goes in a sentence and
not in a block.

The version gate applies to specs and plans, which normally carry a `**Written by:**` line. An intent carries none and
has no reviewer, so its rule is the skill sentence alone. A spec or plan whose line names an earlier version, or that
has no such line, is exempt from the new checks. `spec align` on an older spec keeps the code already in it. An update
to such a plan keeps the code already in its existing tasks. The update's new or changed tasks follow the rule, and the
update writes no `**Written by:**` line into the plan and does not change an existing one to claim the new version.

`intent`, `spec`, and `decompose` cite this section rather than restate it, except that a reviewer prompt run verbatim
by a subagent carries the allowed kinds by their markers, because that subagent cannot read this file.

## intent.md

`intent.md` is the capture artifact that `intent` owns. It records a problem as the user stated it, not a solution. That
lets `spec draft` define the solution and not ask again what was already said. It has six sections, in this order. Each
of the six is present even when it reads "none stated" (`intent.md` compares whole-file with zero excluded sections and
never carries `## Divergences`):

1. `## Problem`: what is wrong or wanted, from the user's perspective, in the user's words where possible.
2. `## Outcome`: what success looks like, as a number, a comparison, or a test. "Faster" is not an outcome until it
   names one.
3. `## Affected users and systems`: who uses or depends on what this work changes, and the systems, interfaces, and data
   it touches.
    - `spec` reads this section to set the initial tier. See the shared definition of
      [data handling](../../routing/references/contracts/vocabulary.md#data-handling). `decompose` takes that tier as
      given and checks only the plan-level signals.
4. `## Constraints`: deadlines, systems that must not change, budgets, compatibility.
5. `## Decisions`: choices the user stated during capture.
    - `spec draft` treats each as a sourced requirement. `decompose` treats each as settled. Neither re-asks them.
6. `## Open questions`: everything capture could not settle, including every claim the user asserted as already handled
   but could not point to.
    - A non-interactive run lists here what an interactive one would have asked.

**The title and the card.** A new intent opens with a `# Intent: <topic>` title line. Directly under it, before
`## Problem`, an unheaded bullet list of five lines carries the labels `Change`, `Why now`, `Out of scope`, `Risk`, and
`Source`, with `Source` last. A new intent has no `Ask` line: it asks for approval in chat, not in the file. The card
adds no section, so the six sections and their order are unchanged. An intent written before the card rule, or whose
card has no `Source` line, stays valid, and a skill that rewrites it adds no card and no `Source` line. A card that
already holds an `Ask` line keeps it, because removing it would change an approved intent's text.

Open questions distinguish direction blockers, explicitly deferred questions with a resolver, and downstream solution or
implementation questions with their owner. Decisions also records the assistant-selected next owner and reason, clearly
distinguished from user decisions.

Once the direction is resolved, `agx flow approve intent` records approval with `next: spec`, matching the Decisions
line. No intent routes directly to `decompose`; every intent hands to `spec`. A blocked direction runs no
`agx flow approve intent`. A headless writer fills the six sections from its input alone. It takes the pull-request
route below.

**Older intents.** An older intent written before the six-section rule (for example, five sections without
`## Affected users and systems`) is not exempt from approval or specification. Readers may read its text and carry
existing decisions forward without forced rewriting or re-interview, but `agx flow` still requires current intent
approval (`agx flow approve intent`; missing intent approval routes to `intent`) and a separately approved `spec.md`
before `decompose` (missing or unapproved spec routes to `spec`, per
[flow.md](../../execute/references/flow.md#enter-the-requested-phase)).

## Slices inside plan.md

A sliced work item still has one `plan.md`. There is never a per-slice plan or folder. Unsliced work keeps the ordinary
`## Tasks` section. Sliced work replaces `## Tasks` with one `## S1`, `## S2`, ... section per slice. ID-only headings
keep issue anchors (`#s1`, `#s2`) stable when titles change. Each active section opens with:

- **Title:** a short descriptive name.
- **Outcome:** the independently verifiable result.
- **Scope:** what belongs in this increment and its boundary with siblings.
    - Cite the source artifact's numbered sections or the inline `## Requirements` section instead of a copy of its
      acceptance criteria.
- **Dependencies:** sibling slice IDs, named external decisions, or `none`.
- **Lane:** optional; `yes` only on a slice that qualifies as a lane (below). Absent otherwise.
- **Issue:** optional GitHub issue link (created or verified). Because `plan.md` retains its first-approval snapshot
  across subsequent edits, a verified link can be recorded directly in `**Issue:**` at any time without invalidating
  plan approval.

The section then holds its `### Task N` entries. Task IDs stay globally unique across the plan, and cross-slice
dependencies are task edges.

**Lanes.** A lane is a slice that a separate session can build on its own branch while its siblings are built elsewhere.
A slice qualifies when all three hold:

- Its **Dependencies** are `none` or name only slices already merged into the branch the plan targets (the pull request
  base).
- No task under it depends on a task in an unmerged slice.
- No file in its tasks' **Files** lists appears in another open lane. An open lane is a lane not yet merged.

When two qualifying slices share a file, the lower-numbered slice keeps the lane. `decompose` applies that tie-break
first. Then it writes `**Lane:** yes` on the remaining slices only when two or more remain. One lane gives no parallel
work. Every plan update re-marks the lanes and removes the field from a slice that no longer qualifies. A limited
one-slice update may re-mark the `**Lane:**` field on sibling slices. That is the only sibling change it makes. A lane
adds no approval and changes no dependency. `execute` writes one launch packet per lane in the work folder's
`temp/lanes/`.

A retired slice keeps its `## S<n>` heading with `Retired: <reason>` and no tasks, so its reservation and old links
survive. Never reuse an ID. Active dependencies never target a missing, retired, or cyclic ID. Issue state does not
change the repository's scope or dependencies.

Record concrete inline requirements once, in a `## Requirements` section placed directly after `## Provenance`. Slices
cite that section rather than repeat it.

An explicit request for only one slice limits the plan update to that slice. Scope lists the selected slice IDs. The
update preserves sibling sections (apart from their `**Lane:**` field), ticked `- [x] Complete <task-id>` checkboxes on
completed tasks, and the `## Divergences` history. Do not create a second plan or overwrite sibling work.

A slicing-only request writes the slice sections with no tasks. It runs no `agx flow approve plan`. `**Skeleton path:**`
reads `none — slicing only`. Provenance records `**Result:** not run — slicing only, no tasks`. `## Task index` reads
`none: slicing only`. `agx flow enter execute` refuses such a plan (exit `3`) and routes to `decompose`.

GitHub issue projection stays explicit and optional. An issue links `plan.md#s<n>`. A slice authorizes no
implementation, publication, or merge.

## Reconciling a legacy `slices.md`

When `decompose` reads a folder that holds a legacy `slices.md` beside `plan.md`, it does these steps:

- It folds each slice section into `plan.md` as defined above.
- It preserves IDs, retired entries with reasons, issue links, and task dependencies.
- It sets the plan's `derived-from` to the source alone.
- It removes the legacy file with `git rm`.

External `#s<n>` links to the legacy file resolve through history. Update issue bodies only on explicit request. A
leftover `slices.md` that no `decompose` run folded is an extra, and gate moves it to `temp/` at the hand-off.

`decompose` reports other extras in a legacy folder. It never silently deletes them and never treats them as
user-authorized. The user decides each one: relocate it or retire it, or leave it, and gate moves it to `temp/`.

## Migrating a dated layout

For a repository that still holds dated `YYYY-MM-DD-*` work folders or flat dated files:

1. For each legacy work item, derive the month from the date prefix. Strip the date from the name to get the work-item
   folder.
2. `git mv` each `plan.md` that carries a valid provenance header to `<parent>/YYYY-MM/<purpose>-<topic>/plan.md`.
3. `git rm` legacy files without a header and every extra file.
    - Their content stays reachable at `https://github.com/<owner>/<repo>/blob/<sha>/<old-path>`, where `<sha>` is a
      commit that still holds them.
    - This deletion is an explicit history operation that the user requested. Gate's cleanup never deletes. It moves
      extras to `temp/` instead.
4. Relocate an extra file that a live document depends on to a real home. Update the reference.
5. Record the old-path to new-path map in the migration commit or pull request description.
    - Where the repository keeps a rename record, record the map there too.
6. Leave migrated plan bodies unchanged. Old paths inside their step commands are a historical record.

Migration invents no provenance. A legacy file without a header gets none.

## Write, stage, commit

Under `committed` storage, write and stage the planning artifact, and commit it on the feature branch only after
`agx flow approve <artifact>` succeeds and its receipt is relayed, under the
[commit contract](../../git/references/commit.md#the-commit-contract). Under `local` storage, write to
`<git-common-dir>/agentics/work/<work-folder>` and never stage or commit planning files. An artifact with no approval
stays staged and uncommitted under `committed` storage. No terminal probe decides whether a session commits, because a
host's shell tool reports redirected stdio whether or not a person is answering. A headless writer with no session at
all (a scheduled drafting run) does these steps:

- It commits on a working branch of its own.
- It pushes that branch.
- It opens a pull request for a person to approve.

That writer never commits to or pushes the default branch.

The shapes of a new intent, spec, and plan are in [skim-rules.md](skim-rules.md).

## Harness surfaces are projections

The active `plan.md` or `brief.md` checkbox is canonical on every host. Skills hydrate native trackers **from** the file
via `agx flow --for <tool>` (and `agx flow enter execute --for <tool>` /
`agx flow done <task-id> [--undo] --for <tool>`):

- Copilot CLI's session plan file and `sql` `todos` table (or `update_todo`).
- Claude Code's `TaskList`/`TaskCreate`/`TaskUpdate` (or `TodoWrite`).
- Codex's `update_plan`.
- Antigravity's `update_steps`.

[native-plan-tracking.md](../../routing/references/native-plan-tracking.md) defines tool detection, scope isolation,
live updates, and the approval mechanism.

Skills never treat a native tracker as the source of truth instead of the file. A tracker view can be regenerated;
committed task progress cannot be reconstructed from ephemeral session state.
