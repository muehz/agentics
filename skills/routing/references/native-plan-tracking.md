# Native plan tracking

The active `plan.md` or `brief.md` checkbox is the source of truth on every host. Only the controller changes progress,
including on Copilot fleets. Show actual tasks. Never add skill steps, checks or review rounds. Without a plan or brief,
track only user-facing work.

## Four rules

1. **Detect the tool in this session.** Use the first available match below. Pass the value in the second column to
   [flow](../../execute/references/flow.md). The command prints the update. You call the tool.
2. **Load on entry and resume.** Run `agx flow enter execute --for <tool>`. On exit 0 reconcile the whole scope from the
   printed list, including tasks reopened since the last session. On failure stop before edits or dispatch. During
   planning, `decompose` loads the written work-folder plan with `agx flow --for <tool>` before asking for approval.
3. **Show live work.** Mark a task `in_progress` when work starts. Restore all still-running tasks after any whole-list
   replacement. Keep a visible `blocked: <gap> — <question>` or `skip: <reason>` note after the task key or below its
   ownership header. Neither note changes the checkbox.
4. **Pair every change.** After controller verification, commit evidence and review-group quality clearance, run
   `agx flow done <task-id> --for <tool>`. To reopen use `agx flow done <task-id> --undo --for <tool>`. Immediately
   apply each successful update, including `pending` on reopen. A worker's report alone never completes a task. On
   transient tracker failure retry the tool once. Report persistent failure, keep making later updates and reconcile
   again at the next entry.

| Available tool                                                                         | `--for`        | Apply                                                                                                                |
| -------------------------------------------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------- |
| Copilot `sql` with `todos`                                                             | `sql`          | Run the preflight first, then scoped SQL as below.                                                                   |
| Copilot `update_todo` without usable SQL                                               | `plain`        | Call `update_todo` with the printed tasks or status change.                                                          |
| Claude `TaskList`, `TaskCreate`, `TaskUpdate` with `TaskGet` as needed, or `TodoWrite` | `tasks`        | Reconcile by scope and key or replace the full list with `TodoWrite`.                                                |
| Codex `update_plan`                                                                    | `update_plan`  | Replace the full plan. Mark at most one task `in_progress`. Suffix other concurrent pending steps with ` (running)`. |
| Antigravity `update_steps`                                                             | `update_steps` | Replace the full checklist. Keep the printed order and 12-row cap.                                                   |
| None                                                                                   | `plain`        | Show the checklist or changed task in chat and report native tracking unavailable.                                   |

Use printed statuses. A tick maps to `done` on SQL and `update_steps`, `completed` on Claude and Codex. An open box
starts `pending`. For more than 12 Antigravity tasks, keep the generated `Done (N)` and `Later (N)` summaries when
present and at most ten expanded tasks, ready first.

## Keep plans separate

Use the exact work-folder scope, including the bound slices (for example `<folder>#S1,S2`). For SQL and Claude tasks,
the first description line must equal `agentics-flow:<scope>` for a record to belong to this scope. Never use partial
matches or merge colliding task IDs. Leave other scopes and unmarked records untouched. On a replace-all tool, display
one active plan at a time. If isolation is impossible, report it and use a separate plain checklist.

### Copilot

On load, run the generated `SELECT` alone. Require `conflicts = 0` before any SQL write. If the check fails or an ID
belongs to someone else, stop SQL sync and use `plain`. Otherwise run the remaining generated SQL verbatim. It scopes
IDs as `<flow12>:<task-id>` and rebuilds `todo_deps` for dependencies in this scope. Keep the exact ID and header guard
for live status changes. Apply the printed guarded `UPDATE` on completion or reopen. If a row is missing, reload before
retrying. Never run task prose as SQL.

When Copilot exposes a `Plan file:` path in `<session_context>`, overwrite that file on load with the full canonical
artifact body. Read task decisions from the artifact.

### Claude

Call `TaskList`. Match the `[<task-id>] ` subject prefix and verify the exact first description line. Use `TaskGet` when
the list omits descriptions, including before any update or deletion. If ownership cannot be verified, leave the record
alone.

Create missing tasks with `TaskCreate` and the printed header. Keep the lowest owned host ID per key. Use `TaskUpdate`
to reconcile titles and statuses, map `blockedBy` keys to owned host IDs, and delete only obsolete or duplicate records
in this scope. Resolve a single update from the scoped ID map or list and verify again. For `TodoWrite`, send all
subjects and statuses even for one change.

## Session-only plans

Until handoff, write the ephemeral plan to Copilot's `Plan file:` or host scratch. Load tasks directly, without flow
commands, binding or snapshots. Reserve `session` for the native tracker only. Use `agentics-flow:session` as the
header, `session:<task-id>` as SQL IDs and `[<task-id>]` as Claude keys. Apply the same ownership and conflict checks.
For SQL, check every proposed ID against the exact header before writing. Use bound parameters or double single quotes
in string literals. Load only dependencies within this plan. If another ephemeral plan occupies the same scope, keep a
separate checklist. Never treat `session` as a work folder.

After explicit approval and handoff, `execute` creates a feature branch if needed, then writes the approved text to
`<folder>/plan.md` in the selected store with `derived-from: none` and `- [ ] Complete <task-id>` lines. Run
`agx flow enter decompose <folder>`, then `agx flow approve plan` for that exact decision. Relay the receipt and commit
in `committed` mode. Run `agx flow enter execute --for <tool>`. Once the folder's tasks are loaded, remove only this
plan's temporary session records before dispatch.

## Approval

After required checks, `decompose` shows the plan and asks [the plan question](contracts/approval.md#plan-decisions)
once. Loading tasks never grants approval.

| Host        | Ask through                                                                 |
| ----------- | --------------------------------------------------------------------------- |
| Copilot     | Plan-approval tool if available, otherwise `ask_user`.                      |
| Claude      | Chat. `ExitPlanMode` requires plan mode, which blocks the preceding writes. |
| Other hosts | Chat.                                                                       |

If loading fails or the prompt tool is missing or fails, ask in chat. An unattended run holds for a missing decision
without prompting.
