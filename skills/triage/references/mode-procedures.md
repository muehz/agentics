# Triage mode procedures

Detailed bare-number auto-detection and flow task invalidation procedures referenced by [SKILL.md](../SKILL.md).

## Bare-number auto-detection

For `/agentics:triage <N>` with a bare number and no `pr` / `issue` keyword, run `gh pr view <N> --json number` against
the current repo. Capture **both** the exit code and the stderr of that `gh` call. Never discard stderr with
`2>/dev/null`, because most rows below read it.

Match the exit code first. Fall through to a stderr string only when the exit code is `1`. `gh` uses `1` for every
failure it has no dedicated code for. The strings below come from measurements against `gh` 2.97.0 (`gh --version`). If
a much newer `gh` no longer matches these strings, re-probe with `gh help exit-codes` and with the failing command
itself. After the re-probe, correct this table.

| Result of `gh pr view <N>`                                                                                                          | What it means                     | Do this                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| The shell reports `command not found`. The exact text is `gh: command not found` or `command not found: gh`, and it varies by shell | The `gh` binary is absent         | Tell the user `gh` is not installed. Point at `https://cli.github.com`. Do not fall back to a raw REST call. Do not invent a mode |
| Exit `0`                                                                                                                            | `<N>` is a PR                     | Dispatch **PR mode** with `<N>`                                                                                                   |
| Exit `4`                                                                                                                            | `gh` holds no credentials at all  | Tell the user to run `gh auth login`. Stop. Do not try the issue endpoint                                                         |
| Exit `2`                                                                                                                            | The call was cancelled            | Report that. Stop. Do not retry. Do not guess a mode                                                                              |
| Exit `1`, stderr has `Could not resolve to a PullRequest`                                                                           | `<N>` is not a PR                 | Run `gh issue view <N> --json number`. Exit `0` dispatches **issue mode**. Any other result reads as its own row in this table    |
| Exit `1`, stderr has `Could not resolve to an issue or pull request`                                                                | `<N>` is neither                  | Tell the user the number resolves to no PR and no issue in this repo. Do not invent a mode                                        |
| Exit `1`, stderr has `Bad credentials` or `HTTP 401`                                                                                | The token is present but invalid  | Say the token is bad or expired, which is a different problem from exit `4`. Point at `gh auth login`. Stop                       |
| Exit `1`, stderr has `error connecting to` or `check your internet connection`                                                      | `gh` cannot reach the host        | Say the machine is offline or the host is unreachable. Point at `https://githubstatus.com`. Stop. Do not retry the other endpoint |
| Any other exit code, or exit `1` with no row above matching                                                                         | An error this table does not name | Report the raw stderr verbatim. Stop. Never guess a mode from an error you cannot classify                                        |

The rows are exclusive: a missing binary has no exit code from `gh`, and each other row names one exit code and, for
exit `1`, one stderr string. PRs and issues share one number namespace per repo, so a bare `<N>` is never ambiguous.
Keep the failure meanings distinct: number-not-found, no credentials, bad token, unreachable host, and `gh` absent. If
you collapse any two of them, you send the user after the wrong problem.

---

## Flow task invalidation

Report fixed Critical and Important findings ([severity.md](../../routing/references/contracts/severity.md)) in the PR
rollup Details.

Only in `/agentics:triage pr` mode, when an authorized PR fix invalidates a previously completed (`[x]`) task in a flow
bound to `{PR_BRANCH}` ([Phase 5.4](lifecycle-publish.md#54--verify-the-combined-result)):

1. **Inspect the bound PR branch, never the merge worktree.** Triage's `triage/pr-...` merge worktree (`{MERGE_WT}`) is
   an unbound branch and never carries a flow binding. Check binding only from a local checkout on `{PR_BRANCH}` by
   running `agx flow` ([flow.md](../../execute/references/flow.md), with its
   [launcher fallback](../../execute/references/flow.md#launcher-fallback) when bare `agx` is absent). If there is no
   local checkout on `{PR_BRANCH}`, if `{PR_BRANCH}` is unbound (`flow: none bound`), or if `agx flow` exits non-zero,
   make no flow change and report any findings in the rollup Details or session report. Never bind a branch or run
   `agx flow enter` from triage.
2. **Reopen the invalidated task and pair the native tracker.** For each completed (`[x]`) task whose work the
   authorized PR fix invalidated, detect the active session tracker per
   [native-plan-tracking.md](../../routing/references/native-plan-tracking.md) and run
   `agx flow done <task-id> --undo --for <tool>` from the `{PR_BRANCH}` checkout. On exit `0`, immediately apply the
   printed native tracker update to reopen `<task-id>` to `pending`. Inspect any warned dependent tasks printed on
   `stdout` and reopen only those also invalidated. On non-zero exit, apply no tracker update and report the error.
3. **Keep `{PR_BRANCH}` and `{MERGE_WT}` aligned by storage mode.**
    - Under `committed` storage, `agx flow done <task-id> --undo` edits `plan.md` or `brief.md` in the `{PR_BRANCH}`
      checkout, while Phase 5.7 pushes `{MERGE_WT}` to `refs/heads/{PR_BRANCH}`. Carry that updated checkbox into
      `{MERGE_WT}` and commit it there before Phase 5.5 pre-push inspection so the reopened checkbox travels with the
      push (or, if no push happens, note the separate local update on `{PR_BRANCH}`).
    - Under `local` storage (`<git-common-dir>/agentics/work/<folder>`), the work folder is shared across worktrees and
      is never staged or committed — leave `{MERGE_WT}`'s commit set untouched.
    - Local-only runs and pushes already blocked before invalidation do not push; report the local state in the session
      report. When a push is blocked after a task was reopened, keep the local reopening and report it.
