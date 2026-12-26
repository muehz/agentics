# 05. Verify

Check the work before you call it done. Ask for proof that runs, not "does this look right?".

## Review the diff

```text
Review this branch against main for bugs, security issues, and logic errors. Interactive: I want the checklist and a review verdict.
```

## Check what else could break

```text
What could this change break outside the diff? Name the one fact that makes it safe, and prove it by running code.
```

## Debug a failure

```text
The integration test started failing on this branch. Diagnose it: root cause before any fix.
```

## Check security

```text
Quick security scan of this change: secrets, injection, authz.
```

Ask for the deep security review for more coverage, or a [threat model](../../skills/threat-model/SKILL.md) before code
exists.

**This is not a scanner.** The result is one reading of the code, and a clean result does not mean the code is secure.
Keep your own SAST, dependency, secret, and IaC scanners in CI.

## Check mid-work

```text
Before the next step, run a mid-work gate check on the migration output.
```

To clean up noisy comments, run `/agentics:zealot comments`; it includes uncommitted changes. To find tests that prove
nothing, run `/agentics:zealot tests`.

Next: [06. Ship](06-ship.md)
