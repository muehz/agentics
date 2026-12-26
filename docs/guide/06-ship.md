# 06. Ship

Run the final check, open the pull request, update the docs, and hand off.

## Run the completion gate

```text
I'm done with this feature branch. Run the gate.
```

The gate updates docs, runs tests, reviews the change, and reports what passed, failed, or was skipped. For open
findings you choose:

- **Fix**: correct it and check again.
- **Accept**: record a waiver.
- **Defer**: record it with a linked issue. Without a link, it counts as Accept.

Missing approvals, missing verification, and blocking plan or spec review findings must be resolved separately. You then
decide whether to merge, open a draft PR, keep the branch, or discard it. `--no-docs` and `--no-review` skip those
steps.

For a quick readiness answer, ask `Is this PR ready to merge?`. That may rely on recorded results without running
anything. For a fresh check, ask `/agentics:gate Is this ready to merge?`.

## Open and tend the PR

```text
Open a draft PR for this branch: proper description, linked issue.
```

```text
Triage the PR in one pass: failing checks, review comments, bot findings.
```

Name what may be pushed or posted. Replies to human reviewers stay drafts for your approval.

## Update the docs

```text
Update every doc this change touched, and flag any claim you couldn't verify against the code.
```

## Leave a handoff

Run this yourself before you end a session; Agentics only suggests it.

```text
/agentics:handoff
```

If your tool warns that the conversation is about to be summarized, save a short note first:

```text
/agentics:handoff resume
```

On Codex, type `$agentics:` instead of `/agentics:`. On Antigravity, type `/handoff`.

After release, see [Operate](side-operate.md).
