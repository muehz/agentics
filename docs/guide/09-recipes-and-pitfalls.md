# 09. Recipes and pitfalls

Full prompt sequences to copy. Send one line at a time and answer the questions in between.

## Recipe: a feature, idea to shipped

```text
1. I want CSV export on the reports page. Capture and challenge the intent before any implementation.
2. I approve the intent. Write the solution spec.
3. Decompose the spec into delivery slices when they can ship independently, then write an ordered plan with dependencies.
4. The plan is approved. Execute it.
5. I'm done with this feature branch. Run the gate.
6. /agentics:handoff
```

To pick up later, say `Continue the export plan.`

## Recipe: a bug, report to merged

```text
1. Exports started failing for large workspaces yesterday. Diagnose it: root cause before any fix.
2. Fix it. Take the small-fix path if it qualifies; otherwise start the chain.
3. What could this fix break outside the diff? Prove the safety fact by running code.
4. I'm done with this branch. Run the gate, then open a draft PR: description, linked issue.
5. Triage the PR in one pass: checks, comments, bot findings.
```

A [small fix](../AISDLC.md#the-small-fix-path) skips intent, spec, and plan. Say `full chain` if you want them anyway.

## Recipe: an outage

```text
1. Checkout is down in production, customers affected. Run incident response.
2. Write the blameless postmortem for the incident.
3. Author a runbook from the postmortem's action items.
4. Drill me on that runbook.
```

## Pitfalls

- Don't ask for a plan while you're still debating the solution.
- Don't skip `handoff`. Rebuilding context later is slower.
- During an outage, say that production is down and customers are affected. Don't describe it as an ordinary bug.

Next: [10. Update and troubleshoot](10-update-and-troubleshoot.md)
