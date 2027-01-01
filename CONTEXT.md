# Agentics

This glossary records domain terms as Agentics designs settle. The terms below describe what the guards report, what the
shell parser refuses, and what the flow commands read: a work folder's artifacts, their approved snapshots and the
branch's binding.

## Language

**Threat**: A command-guardian detection with a category, severity, match, and suggestion.

**Fixed safety rule**: A guard rule with no governing workflow-policy setting.

**Workflow policy**: A guard rule governed by an Agentics hook settings key.

**Threat report**: The retained threats and resulting outcome, diagnostics, and log evidence for one proposed tool call.

**Refusal**: The reason the parser will not vouch for an invocation, from a closed set.

**Tool call**: One request from a host to run a tool, with its argument layers and environment overrides.

**Inspection**: What a guard may judge about a shell tool call: its invocations, script evidence, and authority.

**Approval snapshot**: The normalized copy of an artifact saved in the clone when the user approves it.

**Flow binding**: The Git config entry that ties a branch to one work folder and optionally to slices of its plan.

**Task status line**: The `- [ ] Complete <task-id>` checkbox that records one task's progress.

## Relationships

- A **Threat report** contains zero or more retained **Threats**, in rule-reporting order.
- A **Workflow policy** contributes no retained **Threat** when its governing setting is disabled.
- A **Fixed safety rule** remains effective regardless of workflow-policy settings.
- An **Inspection** is read from one tool call per check, and a **Refusal** is what it gives for an invocation a guard
  must not judge as read.

## Example dialogue

> **Developer:** If a fixed safety rule and a workflow policy both block a call, which names the denial? **Maintainer:**
> The fixed blocking threats determine the denial reason, while the count includes every retained blocking threat. Warn
> mode selects from all retained threats.

## Flagged ambiguities

None currently recorded.
