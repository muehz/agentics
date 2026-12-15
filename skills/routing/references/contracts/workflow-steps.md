# Workflow steps

Track multistage workflows in the session's todo list. The selected mode or entry path names the steps and checklists
and when tracking starts. Leave direct answers and designated no-list paths, such as routing’s start-or-continue path,
off the list. Add each named step and checklist item verbatim, before that workflow's task-specific items. Add each
entry once per run. On re-entry or resume, update the same run's existing entries. Each later phase appends only its own
entries when it starts, preserving the preceding list and statuses. When the host tool replaces the whole list, send
every current entry with its text unchanged, including any `skip:` or `blocked:` note, along with the new ones.

Keep a step the workflow decides not to perform visible as `skip: <one-line reason>`. Keep an item waiting for an answer
as `blocked: <gap> — <the question>`. A blocked item still needs a decision. The mode owns conditional skips, checklist
outcomes, no-tool fallbacks, and any path that does not use a todo list.

Use [native plan projection](../native-plan-projection.md) when loading plan tasks into a host's task tool.
