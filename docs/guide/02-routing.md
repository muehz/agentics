# 02. Routing

You don't need commands. Say what you want produced, and Agentics picks the skill.

## Prompts to copy

| You want          | Type                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------- |
| A new feature     | `Implement the issue displayed above. No intent or approved plan covers it yet.`            |
| A bug fixed       | `Page 2 of the export list repeats the last row of page 1. Fix it.`                         |
| A root cause      | `Checkout requests started timing out after yesterday's deploy. Find the root cause first.` |
| To resume         | `Continue implementing the approved plan in this work folder.`                              |
| An answer only    | `Explain the issue above: what problem is it, and what would change for users?`             |
| A review          | `Review the diff on PR #42 for correctness.`                                                |
| PR feedback fixed | `Address the bot findings on PR #42. Prepare the fixes locally.`                            |

## Tips

- State the outcome. "The deploy runbook is wrong, find the root cause" starts debugging. "Write a deploy runbook"
  writes one.
- To force a skill, name it: `/agentics:intent`, `/agentics:spec`, or "Use TDD to add rate limiting to login".
- Say when work depends on other work: "Add the export endpoint, and once it exists, wire the button to it."
- Push, pull request creation, and merge each need your authorization.
- `/agentics:triage pr 42` authorizes the whole PR workflow, including pushing fixes and posting bot replies and a
  summary. To prepare fixes only, ask in plain words.

## Show where the work stands

Name the issue or work folder and say what you want next. The session runs `agx flow` to find the branch's work folder
and check approvals and task checkboxes. Look for `ready:` to see which tasks can start and `next:` to see which skill
to use. If a step is blocked, the command tells you what's missing.

The agent may ask you to approve again if the intent, spec or brief requirements changed, or if you're in another clone
of the repository.

Next: [03. Plan](03-plan.md)
