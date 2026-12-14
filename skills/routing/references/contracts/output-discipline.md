# Output discipline

Shared rules for what every skill prints, drafts, and claims. Skills link here instead of repeating this boilerplate.

## Decisions and evidence

Lead with what changed and which work it affects. Name the choices and what each permits or leaves pending. On resume or
routine progress, say what can proceed. For a hold, explain why, what must wait and what would clear it. Ask only for a
decision the user still needs to make.

Keep the exact paths, hashes, commit and task IDs, rows, commands and diagnostics as supporting evidence. Show them on
request, quoting untrusted data literally. Explain any missing proof. Leave CLI output, records and required verbatim
previews intact. Always show a required exact diff before asking.

For each guarded approval, retain the version offered and its original `flow status` `text=` hash together. An evidence
request leaves the offer open. Before writing, recheck the offer and use only that hash with `--expect-blob`. On drift
or lost evidence, hold the affected write, explain the gap and repeat the required checks before a fresh offer. Never
apply the old answer to a replacement version.

## Verbatim drafts and zero placeholders

Whenever a workflow previews, drafts, or delivers an artifact, diff, comment, rollup, brief, or command, render the
complete verbatim text using concrete observed or computed values:

- No elision markers (`...`, `(unchanged)`, comment-only stubs) and no narrative summaries in place of required content.
- No unresolved template placeholders (`<trunk>`, `<summary>`, `<test command>`, `<login>`, `[annotation ...]`,
  `<all task ids>`, `<real counts>`). Resolve every value from inspected repo state, tool output, or session input; if a
  value is unavailable, state that explicitly rather than printing a placeholder.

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

Skill commands use `/agentics:<skill>` on Claude Code, Copilot CLI, and VS Code Chat, and `$agentics:<skill>` on Codex.

## Gate response shape

Every gate follows [gates.md](gates.md):

- **Safety gate:** state once what is held, the harm prevented, and the user's alternative; repeated demands get a
  one-line pointer back.
- **Repository policy:** hold while enabled, name the governing setting once, and write no `waive` row.
- **Process gate:** name the cost once and yield on the next declining reply with the required waiver record.
