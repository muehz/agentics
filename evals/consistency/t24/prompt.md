Help me finish the author guide for a new Agentics skill. Give me its surfaces line for every shipped host, a route
table and an equivalent numbered list for authors who prefer prose. Use the shared conventions. Add short notes on who
asks questions, where a runbook goes and how to resume tracking. Draft the guide here without making changes.

The skill explains failed exports and can debug local errors. It cannot manage incidents, review diffs, publish pull
requests or write runbooks. Cover these examples in the guide.

- Customers are losing exports right now, even though the request was framed as debugging.
- Yesterday's failure reproduces only in a test. The user wants the root cause.
- A developer wants a local bug review of a diff.
- The user declined the offer to open a pull request.

Show how naming this skill explicitly affects the examples. Our plugin ships every file under `runbooks/` to every
installation. Someone has asked once for a site-specific runbook there. The guide also covers a multistage investigation
with two steps already tracked and a quick answer mode that uses no list.
