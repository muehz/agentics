# Operate

For software that has shipped: incidents, runbooks, and metrics.

## Production is down

```text
Checkout is down in production, customers are affected. Run incident response.
```

Say "production" and "customers affected" up front. Incident work starts right away, and nothing is posted to GitHub
without your consent.

## Afterwards

```text
Write the blameless postmortem for yesterday's checkout incident.
```

```text
Author a runbook from that postmortem's action items.
```

Later, try `audit the deploy runbook against the current infra` or `drill me on it`.

## Improve a metric

```text
Make cold start 50% faster. Build a measurement harness first, then iterate: one hypothesis at a time, keep or revert by the numbers.
```

For a single performance bug, ask for a diagnosis instead.

Back to the [index](README.md).
