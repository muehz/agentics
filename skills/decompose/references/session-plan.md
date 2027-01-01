# Session plan

This runs only when the user explicitly asks for an ephemeral or session-only plan, under **Plan Storage** in
`skills/decompose/SKILL.md`. While drafted, nothing here is staged or committed, and no `agx flow` binding or approval
snapshot is created, because no work folder exists yet.

**Write the ephemeral plan file:**

- **Copilot CLI.** Write the plan with the `edit` or `create` tools to the `Plan file:` path in the `<session_context>`
  block. Do not create a file under `<plan-parent>/`.
- **Every other host.** Resolve the host's designated scratch location or permitted temporary-file facility with
  [session-storage.md](../../routing/references/session-storage.md). Then create a unique plan folder there. Do not
  invent a common scratch environment variable or hardcode a temporary path. If temporary storage is unavailable, create
  a unique `agentics-plan-<unique-id>/` directory directly under the writable workspace root, and keep it unstaged.

**Load into the native tracker using scope `session`:**

Load tasks directly into the detected native tracker without calling `agx flow`, following
[Session-only plans](../../routing/references/native-plan-tracking.md#session-only-plans). Reserve `session` for the
native tracker only (never treat `session` as a work folder):

- Use `agentics-flow:session` as the exact first description line.
- On Copilot `sql`, use `session:<task-id>` as row IDs, check every proposed ID against the exact
  `agentics-flow:session` header before writing, use bound parameters or double single quotes, and load only
  dependencies within this plan.
- On Claude `tasks`, use `[<task-id>]` subject prefixes with `agentics-flow:session` on line 1 of `description`,
  applying the same ownership checks.
- On replace-all tools (`update_plan`, `update_steps`, `TodoWrite`) or `update_todo`, load the full task list; if
  another ephemeral plan already occupies the scope, keep a separate plain checklist.

Retain the absolute file path as evidence and summarize the plan for Step 6. A yes writes no `agx flow` snapshot here.

**Materialization on `execute` handoff:**

When the user explicitly approves the session-only plan and hands it to `execute`, `execute` materializes it cleanly
before dispatching tasks:

1. Create a feature branch if currently on the default branch or detached `HEAD`
   ([Feature branch before the first commit](../../routing/references/chain-phases.md#feature-branch-before-the-first-commit)).
2. Write the approved text to `<work-folder>/plan.md` with `derived-from: none`, canonical `- [ ] Complete <task-id>`
   preamble lines, and plain `- ` acceptance criteria, under the active `committed` or `local` store.
3. Run `agx flow enter decompose <work-folder>` followed by `agx flow approve plan` (recording the user's already-given
   explicit yes to that exact plan and relaying the receipt verbatim; commit `plan.md` under `committed` storage).
4. Run `agx flow enter execute --for <tool>`, hydrate the `<work-folder>` rows, and remove only this plan's temporary
   `agentics-flow:session` tracker records before dispatching tasks.

Remove the temporary scratch folder only after the plan is executed or materialized and no longer needed. If the session
ends first, report that the file remains. Do not promise automatic cleanup.
