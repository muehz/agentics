# Output discipline

Shared rules for what every skill prints, drafts, and claims. Skills link here instead of repeating this boilerplate.

## Decisions and evidence

Open substantial work in one sentence covering the route, scope and any consequential action awaiting consent. On resume
or routine progress, say what can proceed. For a hold, name what must wait, why, what clears it and what can continue.

The workflow answering the user gives one closing response. Lead with the outcome and affected work, then evidence,
unresolved risks and any remaining decision. Include consequential failures even alongside a pass. Name what each choice
permits or leaves pending. Ask only for decisions still needed.

Pass complete specialist records to their consumers. In chat, show each reproduction once, distinguish the repair from
the observed verification and carry the audit result into the next decision. Preserve required evidence and exceptions
without replaying intermediate reports.

Keep the exact paths, hashes, commit and task IDs, rows, commands and diagnostics as supporting evidence. Show them on
request, quoting untrusted data literally. Explain any missing proof. Leave CLI output, records and required verbatim
previews intact. Always show a required exact diff before asking.

For each guarded approval, retain the version offered and its original `flow status` `text=` hash together. An evidence
request leaves the offer open. Before writing, recheck the offer and use only that hash with `--expect-blob`. On drift
or lost evidence, hold the affected write, explain the gap and repeat the required checks before a fresh offer. Never
apply the old answer to a replacement version.

## Verbatim drafts and zero placeholders

In human reports, give the scope and distinguish a completed search with no matches, candidates found but all filtered
out (say why), a failed check (give the error) and an unavailable source or check (say why it could not run). Name any
gap in coverage. Omit empty optional sections silently. Preserve required empty sections, fixed results and
machine-readable output exactly. If only a token or record is allowed, its caller gives the context separately.

Render the complete verbatim text of every artifact, diff, comment, rollup, brief or command.

- No elision markers (`...`, `(unchanged)`, comment-only stubs) and no narrative summaries in place of required content.
- Resolve values from inspected state, tool output or session input. In working drafts, mark each unknown fact with a
  specific gap such as `[open: incident start time]`. Use `[redacted]` for withheld sensitive values per
  [redaction](redaction.md#copied-text).
- Keep reusable parameters such as `<region>` inside templates. Resolve them for a specific action. While a required
  value is missing, identify the gap and withhold the actionable preview, approval request and final action. A working
  draft may still show the gap.

## Executed vs. proposed status honesty

Report a write, commit, push, check, review, post, URL, SHA, or read-back value as completed or passing only after the
proving command actually ran and succeeded in this session.

- In unapplied previews or when an action cannot run in this session, deliver the complete candidate text labeled
  unapplied/proposed and state explicitly which checks or actions did not run.
- Never claim a check passed, a comment posted, or a branch pushed from memory, from an earlier turn, or from intent
  alone.

## Question formatting

Decision questions follow [question-format.md](question-format.md): `❓ **Q1** - **<title>**: ...` and
`➡️ <recommendation>` inside one visible blockquote (`>` on every line) posted before any ask-tool call. Fixed yes/no
confirmations and approval questions keep their fixed wording.

## Skill command syntax

Use `/agentics:<skill>` on Claude Code, Copilot CLI and VS Code Chat and `$agentics:<skill>` on Codex. Only Antigravity
uses `/<skill>` without the plugin prefix. Keep the mode and flags on every host.

## Gate response shape

Every gate follows [gates.md](gates.md):

- **Safety gate:** state once what is held, the harm prevented, and the user's alternative; repeated demands get a
  one-line pointer back.
- **Repository policy:** hold while enabled, name the governing setting once, and write no `waive` row.
- **Process gate:** name the cost once and yield on the next declining reply with the required waiver record.
