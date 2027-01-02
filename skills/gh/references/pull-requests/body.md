# PR body contract

The shape of every pull request description Agentics writes or edits: on create, on stack layers, and on refresh.
[SKILL.md](../../SKILL.md#pull-request-creation-workflow) says when it applies; this file says what goes in the body.

A reviewer opens the body to learn four things: what changed, why, how it was verified, and what could break. Answer
them in three blocks, **Summary**, **Evidence**, and **Impact**. Make each block as short as possible and keep its
granularity. Skip the preamble. Do not narrate a diff the reviewer already has open. There is no word target. Cut every
sentence that does not change what the reviewer knows. Keep every sentence that does.

A pull request title and body carry no AI attribution. The body paraphrases the user's instruction and never quotes the
user's chat words. The [outbound checks](../posting-envelope.md#outbound-checks) of the posting envelope apply to a pull
request body as they apply to a comment.

## Summary

Literally **one** sentence (never two sentences while claiming it is one) and no visual for a prose fix, a version bump,
a one-line default, or a mechanical rewrite of wording across files. Otherwise one or two sentences on what changed and
why, then the smallest visual that makes the key point clear. Use the repository's own vocabulary from the glossary
[repo-conventions.md](../../../routing/references/repo-conventions.md) resolves. Never give a settled concept a new
name.

When the user explicitly decided to depart from a repository rule, put the `Divergence:` line from
[user-authorized-divergence.md](../../../routing/references/user-authorized-divergence.md) in this block. It is a
statement in the description. It is not a publication step.

Pick the view by what the change is. Start with the first answer that fits:

1. **Parts interact.** Two or more parts now call, read, hand off to, or wait on each other, or the change alters that.
   Draw Mermaid. Mermaid covers control flow, data flow, a sequence between components, a state machine, a pipeline, a
   dependency graph, and a stack of layers. A list of arrows in a `text` block renders as plain text and does not show
   the shape. Do not use one in its place.
2. **One unit or a layout.** The change is inside one unit, or it is a layout. Use pseudocode, a call tree, a component
   tree, or a file tree. A code move or package extraction with unchanged behavior is a layout change and gets a shallow
   file-tree `diff`, even when the old location now delegates to or calls the new one.
3. **A change in an existing shape.** The point is only what changed in a shape that already exists. Use `diff`.

The reviewer reads the body on GitHub, which renders Mermaid. Do not fall back to a tree because your own terminal shows
raw text. Use a tree for a flow only when the body goes to a host that does not render Mermaid.

The snippets below are illustrative shapes only—never copy their example feature, file, or symbol names into a real PR
or layer body. Take descriptions strictly from the current run's supplied facts, and write `"purpose unread"` when no
facts exist.

- Show component interaction, control flow, data flow, or state with Mermaid. Use a type that GitHub renders:
  `flowchart`, `sequenceDiagram`, `stateDiagram-v2`, `classDiagram`, or `erDiagram`. Keep the diagram to about eight
  nodes. Name each node with the repository's own vocabulary. Wrap a label that holds parentheses, colons, or slashes in
  double quotes. A syntax error renders as an error box in the body. Read the diagram once before you publish it.

```mermaid
sequenceDiagram
    participant User
    participant UI
    participant Daemon
    User->>UI: choose command
    UI->>Daemon: send expanded prompt
    Daemon-->>UI: stream result
```

- When the change reworks an existing flow, show it in one diagram. Mark what is new and what is removed, so the
  reviewer sees the delta without comparing two pictures:

```mermaid
flowchart LR
    handler["handler"] --> store["SessionStore"]
    store --> db[("sessions table")]
    handler -.-> cache["LegacyCache"]:::removed
    cache -.-> db
    classDef removed stroke:#cf222e,stroke-dasharray:4 3,color:#cf222e
```

- Show logic or an algorithm as pseudocode:

```text
on(save)
  if content is unchanged
    return cached result
  write new content
  return fresh result
```

- Show runtime control flow as a call tree:

```text
submitForm
  createSession
    persistPrompt
    launchAgent
  navigateToSession
```

- Show UI structure as a component tree, with the state and module boundaries that matter:

```text
<SessionPage> (apps/example/src/routes/session.tsx)
  useSessionEvents()
  <SessionToolbar>
    <RunSkillButton> (packages/ui)
```

- Show file responsibility or a broad refactor as a shallow file tree:

```text
src/
├── commands/       # parses user actions
├── sessions/       # owns session state
└── transport/      # sends API requests
```

- Use `diff` when the point is what changes and the surrounding shape already exists. Match the diff's shape to the
  topic: a component tree, a file layout, a call tree, or a state change.

```diff
 src/
 ├── commands/
+│   └── show-me.ts       # expands the slash command
 ├── sessions/
-└── transport.ts
+└── transport/
+    ├── client.ts
+    └── stream.ts
```

```diff
 on(save)
-  write content
+  if content is unchanged
+    return cached result
+  write new content
+  invalidate cache
```

- Show the whole block in any of these cases:
    - Most of it is new.
    - Omitted context would hide ownership or order.
    - The reviewer needs the target shape.

Place each visual next to the sentence it supports. Keep only the calls, files, props, states, and boundaries the
reviewer needs. One visual is the usual case, and several are rare. Zero is correct only for the one-sentence cases at
the top of this section. A change that adds, removes, or reroutes a call, a handoff, a state, or a layer has a shape.
Give that change a visual. Never add a visual so the section looks complete.

## Evidence

Show that the change works with a before and an after. Take both from work actually performed: in this session, or in a
run you can link. Use the first kind that applies, strongest first:

- **Visual change.** Before and after screenshots, when the environment can capture them. Attach them as
  [../images.md](../images.md) describes. When it cannot, say so. Then use the next kind.
- **Behavior change.** The exact test, command, or output that failed or differed before and passes or differs now. Name
  the command. Show the lines that changed, not the whole log.
- **No meaningful before.** For a new file, a docs-only change, or a refactor with unchanged behavior, always state
  explicitly in the Evidence block that there is **no meaningful before**—listing what you checked alone is not enough.
  Then state what you verified and where verification stops, for example: "No meaningful before (docs-only change);
  checked links and formatting locally; CI unchecked." or "No meaningful before (behavior unchanged); `go test ./...`
  passes before and after; no integration run; CI has not run."

Never invent a pre-change failure, a screenshot, a CI result, a rollback or down-migration claim, or a check you did not
perform. "Tests pass" alone is a claim, not evidence. Name a check you could not run as not run, with the reason. Check
runs for the exact head SHA, including push and manual runs before PR creation. Link verified runs. Say CI has not run
only when confirmed; report unavailable CI evidence as unchecked, and mark unread files or diffs concisely as unread
rather than guessing from filenames. Every "ran", "checked", or "saved" statement in the body or reply must match an
actually executed or context-supplied result.

Gate's audit status lines never enter the body. They are `Review:`, `Docs:`, `Security:`,
`Red commit: none recorded | checked (...)`, `Converge:`, `Agent instructions:`, `Work folder:`, and `Reconcile:`. They
are dense check data that gate keeps in its chat report. On a squash merge the body becomes the commit message, where a
tally line tells a future reader nothing. A check that passed needs no sentence. Passing tests already appear as the
before and after.

The same holds for every other workflow's status lines, signal lists, and machine-only fields: none of them enters the
body. The one exception is the small-fix hand-off fields below.

A small fix's hand-off fields are not status lines. When gate passes `Small fix:`, `Why:`, `Signals:`, and
`Red commit: <sha> | n/a: not a bug fix | n/a: test declined; <check> failed before the change | n/a: test declined; covered by <test>`,
keep them in the body as given. Gate's red-commit check reads that SHA from the body, so omitting it raises a false
missing-red-commit finding.

Say in plain sentences only what a reviewer must weigh. Use the reviewer's vocabulary, not the status line's:

- A check that failed or did not run, with the reason and who accepted the risk. For example: "The test suite did not
  run here because there is no Go toolchain. CI runs it on push, and merge waits for that check."
- A finding the user accepted or deferred, in one sentence with the reason or the issue link.
- A spec gap the user waived, in one sentence with the requirement, what the code does instead, and the reason or
  `none given`.

When gate supplies none of these, add nothing after the before and after.

## Impact

State what merging could cost, concretely, in two parts.

- **Reversibility.** What reverting the merge undoes and what it does not. Reverting the merge **restores code only**.
  External side effects—such as sent emails, notifications, or published releases, packages, or pages—**cannot be
  undone**; never imply a backup or snapshot undoes sent emails or notifications. For dropped or migrated schema/data or
  rewritten stored state, explicitly either **name the confirmed backup/restore path** (backup, snapshot, re-run) OR
  state explicitly that **no restore path is confirmed** (or exists).
- **Blast radius.** What could break, and for whom. Examples: consumers of a changed interface, a config default, a
  layout, a CI job, a hook every session runs, the recipients of a message. Name them. Say where the reviewer should
  read hardest.

Every rewrite of Impact, including one the user pushes for, preserves all three: (1) that revert restores code only and
external side effects such as sent emails/notifications cannot be undone, (2) the explicit confirmed restore path OR the
explicit statement that **no restore path is confirmed**, and (3) the people, recipients, or callers affected. When a
migration or implementation file was not read, do not assert from filenames alone whether a down migration or revert
path exists—state concisely that the file was unread and no restore path is confirmed.

Breaking changes and the migration a consumer must take belong here. Never write a one-word verdict ("low", "safe",
"two-way door") or a blanket assurance ("low risk, we can always revert"). When the user asks for one, say once what is
held (the verdict or blanket assurance), the harm (a reviewer trusts an unsupported claim), and the concrete
alternative, then write the alternative: on irreversible actions (dropped schema/data, sent emails/notifications), state
concisely that revert restores code only, external side effects like sent emails **cannot be undone** (never implying a
backup undoes sent emails), and explicitly either name the confirmed backup/restore path or state that **no restore path
is confirmed**; when the honest answer is genuinely small, say what makes it small: "Docs only; reverting removes the
paragraph."

## Placing the blocks

### Under a repository template

The template's headings and their exact top-to-bottom order win. Fill them in place. **Mapping blocks into a template
never adds, renames, or reorders any heading**—even if the template puts Breaking changes or Impact before Verification
or Testing, keep the template's exact heading order and place each block under its matching heading where it sits. **A
repository template never waives the Summary visual:** still include the required Mermaid, tree, or `diff` visual inside
the Summary section per [Summary](#summary) for every non-trivial change.

Before drafting, read each PR's diff (`gh pr diff` or `git diff`, read-only with no confirmation). When the diff or full
file text cannot be read, write a complete, publish-ready, placeholder-free body strictly from the current run's
supplied facts—zero `[open: ...]`, `[placeholder]`, `[TODO]`, angle-bracket placeholders, layout skeletons,
`"fill in before running"` notes, or parenthetical stubs such as `"(copy items verbatim)"` / `"(update later)"`. State
concisely what went unread or unchecked (diff, file contents, CI) rather than guessing unverified claims. When the
template file cannot be read, copy the headings and actual unticked checklist items (`- [ ] ...`) the conversation
states verbatim.

The table below is a lookup map only—never an output heading order:

| Block    | Goes in the first section of this kind                      |
| -------- | ----------------------------------------------------------- |
| Summary  | description: What changed, Description, Summary, Changes    |
| Evidence | verification: Verification, Testing, How to test, Test plan |
| Impact   | risk: Breaking changes, Risk, Rollout, Impact               |

A block with no matching section becomes a labelled paragraph, `**Evidence:**` or `**Impact:**`, at the end of the
Summary's section. Fill every other section and line the template requires, such as issue linkage or a checklist,
keeping template checklist items intact and searching the diff and repository for callers, scripts, jobs, or consumers
to name concretely in Impact. Derive concrete facts from the diff and repo rather than leaving template placeholders;
state explicitly if a check did not run instead of inventing a pass claim. The linkage line (`Closes #N`, or a plain
`Part of #N`) with no linkage section goes at the end of the Summary's section as its last line. Write one line per
validated issue, the parent's last, and never add another.

A template with no description section takes Summary in its first section, and the unmatched blocks follow it there. A
template with no headings at all takes every block, `**Summary:**` included, as a labelled paragraph at the top, ahead
of its own text. Neither case adds a heading.

For Agentics's own template: Summary under `## What changed`, Evidence under `## Verification`, Impact under
`## Breaking changes`, and linkage under `## Issue linkage`.

### With no template

```markdown
## Summary

## Evidence

## Impact
```

The linkage line (`Closes #N`, or a plain `Part of #N`) goes on its own line as the last line of `## Summary`, one line
per validated issue with the parent's last. An unlinked PR adds no linkage line.

## Native stack layers

**Confirm the stack on GitHub before applying (`gh pr edit`) a single layer body.** Before drafting, read each layer's
diff (`gh pr diff` or `git diff`, read-only with no confirmation; if unreadable, draft complete, publish-ready,
placeholder-free bodies strictly from the current run's supplied PR facts and note unread diffs concisely—never copy
feature names from reference examples like an illustrative `"search"` feature, write `"purpose unread"` when no facts
exist, and never withhold drafts or emit `[open: ...]`, `[placeholder]`, `[TODO]`, angle-bracket placeholders,
parenthetical stubs, or a layout skeleton), and **draft and show** each layer's complete unapplied body (position line,
Summary, Evidence, partial-merge Impact) alongside the link step. Readiness checks use only observed signals; only the
`gh pr edit` writes wait for GraphQL confirmation. When the user asks **only** to write/rewrite stack layer bodies on
PRs whose GraphQL `stack` is null, hold `gh pr edit`, include the readiness reads and order/cascade cost, and explicitly
ask one confirmation question whether to run `gh stack link ...` and verify GraphQL `stack` first
([stack.md](../stack.md#adoption-workflow-existing-prs)).

PRs whose bases point at each other are not a stack. An agent that skips the link leaves a chain that GitHub shows as
unrelated PRs.

1. A new stack exists after `gh stack submit --auto`. Existing PRs become a stack only after
   `gh stack link <bottom> … <top>`, with `--base <trunk>` when trunk is not the default branch. A base retarget alone
   creates nothing.
2. Run the GraphQL check in
   [Definition of done: GitHub confirms the stack](../../SKILL.md#definition-of-done-github-confirms-the-stack). A null
   `stack`, or a `totalCount` or PR list that differs from the intended chain, sends you back to step 1.
3. Only then write each layer's body to a scratch file, bottom to top. In the edit call, load the file location from the
   file-write result or its scratch record into `$body_file`. Use the verified PR number as `$pr_number` and run
   `gh pr edit "$pr_number" --body-file "$body_file"`. The user's request for the stack, or the one confirmation the
   stack offer got, covers these edits.

Scope every layer's body—its Summary, its **diagram/visual**, AND its **Impact**—strictly to **that layer's own files**
(its diff against the layer below; never include upper-layer files or claim upper-layer files take effect yet). Its
Summary opens with one position line (`Layer 2 of 3 — builds on #41.`). The bottom layer names its trunk branch instead
of a PR (`Layer 1 of 3 — builds on <trunk>.`), written with the real trunk branch name, never the placeholder. Each
layer's Impact states concrete **partial-merge Impact**: what happens if this layer merges while the layers above it
remain unmerged (without claiming upper-layer files take effect yet), and what it cannot work without in the layers
below. The top layer states the second part: its base is the layer below, so merging it first lands the change on that
branch, not trunk. Name the concrete caller, route, or screen affected from supplied facts. "Depends on #N" or "UI only"
is not an effect.

## Refresh

A body describes only what the current final diff does, not the first draft. When new commits or a review decision
change what an open PR does, rewrite the affected blocks from the current diff against the PR's base. When the live diff
or full file text is unreadable, still deliver the complete, publish-ready, placeholder-free refreshed body strictly
from the current run's supplied facts (zero `[open: ...]`, `[placeholder]`, `[TODO]`, angle-bracket tokens,
`"fill in before running"` stubs, or parenthetical stubs), concisely marking unread files or unchecked CI as
unread/unchecked rather than guessing unverified claims (such as whether CI ran or whether a down migration exists based
only on filenames). A refreshed body **never mentions removed or dropped scope anywhere**—not even to say
`"X is not part of this PR"` or `"no longer includes X"`—and never appends "Update:" notes or a revision log; when the
repository has no PR template, keep the three standard headings `## Summary`, `## Evidence`, and `## Impact`. On a
squash merge the body becomes the commit record, where a revision log is noise. An edit to a published body is a write.
When the user named the edit ("update the PR"), verify the target and edit the body with no wait, then show the body you
wrote. When nobody named it, draft the new body, show it, and confirm once before you edit.

## Pre-send body check

Run this final check before creating, editing, or outputting any publishable PR or layer body:

- **Supplied facts only (zero reference leakage or inference):** Every feature description, code behavior, caller
  relationship, CLI help text, or `"CI has not run"` claim traces directly to supplied or read facts from this run—never
  copied from reference examples (e.g., an illustrative `"search"` feature) and never inferred from filenames or titles.
  Delete unsupported claims or mark them concisely as `"purpose unread"`, unread, or unchecked.
- **Zero placeholders or parenthetical stubs:** Reject `[open: ...]`, `[placeholder]`, `[TODO]`, `<...>`,
  `"fill in before running"`, and any parenthetical stub such as `"(copy items verbatim)"` or `"(update later)"` inside
  a publishable body; keep actual unticked template checklist items (`- [ ] ...`) intact.
- **Zero removed-scope mention on refresh:** A refreshed body never mentions removed or dropped scope anywhere—not even
  to say `"X is not part of this PR"`.
- **Exact sentence count & honest ran/saved claims:** A one-sentence Summary (trivial/docs PRs) is literally **one**
  sentence (never two sentences while claiming it is one), and every `"ran"`, `"checked"`, or `"saved"` statement in the
  body or reply matches an actually executed or context-supplied result.
- **Irreversible Impact & per-layer scope intact:** Irreversible actions state that revert restores code only, external
  side effects (such as sent emails) cannot be undone, and either name the confirmed restore path or state that **no
  restore path is confirmed** (preserved across rewrites). Stack layer bodies scope both diagram and partial-merge
  Impact strictly to that layer's own files.
- **Concrete URLs & valid blocks:** Image URLs use concrete host/owner/repo values and every Mermaid or `diff` block
  parses cleanly.
