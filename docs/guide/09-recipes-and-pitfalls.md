# 09. Recipes and pitfalls

Three end-to-end prompt sequences, then every pitfall from the guide in one table.

## Recipe: a feature, idea to shipped

```text
1. I want CSV export on the reports page. Capture and challenge the intent before any implementation.
2. I approve the intent. Write the solution spec.
3. Decompose the spec into delivery slices when they can ship independently, then write an ordered plan with dependencies.
4. The plan is approved. Execute it.
5. Optional: review the branch against main interactively, with a review verdict.
6. I'm done with this feature branch. Run the gate.
7. Invoke the user-only `handoff` skill with your host's explicit syntax.
```

On routine work, step 3 asks whether you approve the spec and want to start the plan. You can answer either part
separately. For elevated work, approve the spec at step 2 before planning. Step 4 assumes you've agreed to start. In
`auto`, the session reports between waves and pauses affected work when it needs evidence or a decision. Say “use pair
mode” to review each wave yourself. The optional review at step 5 is separate from Gate's review.

To resume, try “Continue the export plan. I moved the usage example ahead of the independent tests.” If the
[scope check](04-build.md#run-the-approved-plan) passes, work continues without another start question. Adding a new
export format would change the agreed outcome. Expect a revised proposal for approval first.

Suppose a commit between waves changes the example to include column headings. To confirm responsibility, say “I asked
for that change to the example.” The session records just that commit and checks the history again. On resume it reuses
that confirmation. The example still needs its checks.

## Recipe: a bug, report to merged

```text
1. Exports started failing for large workspaces yesterday. Diagnose it: root cause before any fix.
2. Fix it. Take the small-fix path if it qualifies; otherwise start the chain.
3. What could this fix break outside the diff? Prove the safety fact by running code.
4. I'm done with this branch. Run the gate, then open a draft PR: description, linked issue.
5. Triage the PR in one pass: checks, comments, bot findings.
```

Root cause comes first ([05. Verify](05-verify.md)). Once the cause is known, routing classifies the fix. When every
small-fix signal holds (a one-sentence diff, one concern, no interface, contract, trust-boundary, or data-handling
change, a covering test, and at most 3 non-test files and 50 changed lines with no non-test file more than half
rewritten), it announces the signals, and `execute fix` commits the failing test on its own, then the fix, with no work
folder. Otherwise the fix enters the chain at `intent`, as in the feature recipe. Say "full chain" at any point to move
a small fix into the chain. Either way, `gate` closes the branch. For a small fix it checks the record's `skip chain`
row, the verification and review, the controller audit, the red commit, and the PR description's reason, signals, and
red commit SHA.

If diagnosis stalls, you can change direction. Try “Count failed exports so we can measure the problem. Leave retries
alone.” With your consent to that runtime change and a plan that covers it, the session tests the counter and leaves the
cause unknown. Finding no cause waives nothing. If you declined a diagnosis step, that choice covers only that step for
this change. The session reuses a matching waiver when a small fix moves into the plan. Testing, review and permission
to change behavior still apply.

After handoff the session checks your original instruction or the question and your affirmative reply, or an explicit
decision in the current intent, spec or brief whose approval this clone can verify. A summary or issue comment alone
cannot supply consent. If permission is missing or disputed, or the effect changes, the session asks only about that
point. If you refused or withdrew permission, the change stays on hold until you reopen it.

## Recipe: an outage, page to drill

```text
1. Checkout is down in production, customers affected. Run incident response.
2. Write the blameless postmortem for the incident.
3. Author a runbook from the postmortem's action items.
4. Drill me on that runbook.
```

The chain from [Operate](side-operate.md): each artifact seeds the next, and the drill is what proves the runbook would
survive contact with 3 a.m.

## The pitfalls, consolidated

| Page                                                         | Pitfall                                                                                                                                  |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| [01. Setup](01-setup.md)                                     | A zero exit code is not a verified install. Send the verify prompt and expect the routed answer                                          |
| [02. Routing](02-routing.md)                                 | A skill-sounding noun is not a route. State the outcome; routing classifies by what's produced                                           |
| [03. Plan](03-plan.md)                                       | Don't ask for a plan mid-discussion. Planning decomposes reviewed specs, never a bare intent; unpressured assumptions ride into the plan |
| [04. Build](04-build.md)                                     | Don't hand `execute` a bare goal. It needs a decomposed task list, or you buy a round trip through `decompose`                           |
| [05. Verify](05-verify.md)                                   | "Does this look right?" buys an opinion. Ask for proof that runs: gates, blast-radius facts, verdicts                                    |
| [06. Ship](06-ship.md)                                       | Don't end a session without `handoff`. `recall` is the expensive fallback; the capsule is cheap and exact                                |
| [Understand](side-understand.md)                             | "The agent reads the code anyway" finds the lines, not the decision history. Skipping the `why` re-breaks deliberate behavior            |
| [Operate](side-operate.md)                                   | During an outage, state impact plainly and don't split the report. Technical vocabulary invites bug-routing mid-incident                 |
| [07. Hooks](07-hooks.md)                                     | Don't answer a block by disabling the hook. Narrow allowlist entries and suggested safe forms exist for exactly that                     |
| [08. Extend](08-extend.md)                                   | Don't forge prose for what structure enforces. Hooks, lint, and CI fire every time; instructions drift                                   |
| [10. Update and troubleshoot](10-update-and-troubleshoot.md) | A refresh on one coding tool does not update every install. Check the installation path and reload or start a new session                |

If one page earns a re-read after some time with Agentics, it's [02. Routing](02-routing.md). Nearly every pitfall above
is a routing signal you control with phrasing.

Next: [10. Update and troubleshoot](10-update-and-troubleshoot.md)

Back to the [index](README.md).
