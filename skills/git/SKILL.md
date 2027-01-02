---
name: git
description: "Use when making commits, creating or changing branches, pushing, or managing worktrees, or when resolving conflicts, rebasing, stashing, cherry-picking, bisecting, or asking for git guidance. Preserve existing work and keep the resulting history understandable and reviewable."
version: "2.1.0"
user-invocable: true
disable-model-invocation: false
argument-hint: "commit [batch] | branch [<name> [start-point] | rename <new> | delete <name>] | push [force] [<branch>] | push tag <name> | push delete <branch> | push delete tag <name> | worktrees [<branch> [start-point [pr <number>]] | prune] | resolve [<pull-request> | <base>] | rebase [<base>] | stash [push | list | show | apply | pop | drop] | cherry-pick <commit>... | bisect <good> [<bad>] | guide [topic]"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    modes:
        - commit
        - branch
        - push
        - worktrees
        - resolve
        - rebase
        - stash
        - cherry-pick
        - bisect
        - guide
---

# Git

Entry point for git operations: commits, branches, pushes, worktrees, conflicts, and history operations. **Also covers:** stopped merges and rebases, stash pop conflicts, detached HEAD, force-push safety, co-authored commits, and recovering lost commits.

Skill commands here use the `/agentics:<skill>` form that Claude Code, Copilot CLI, and VS Code Chat accept. On Codex,
type `$agentics:<skill>` instead.

## Don't use when

Each row is marked with its kind. A **cannot** row names a deliverable no git mode produces. A **better elsewhere** row names work git can do, which another skill does better.

| Input signal                                                         | Use this skill instead  | Kind             | Why                                                      |
| -------------------------------------------------------------------- | ----------------------- | ---------------- | -------------------------------------------------------- |
| GitHub operations: issues, Actions, releases, repository settings    | `/agentics:gh`          | cannot           | gh operates the GitHub host.                             |
| Creating a pull request, merging one, or marking it ready            | `/agentics:gh`          | cannot           | A pull request lives on the host, and gh acts there.     |
| Deciding whether the branch is ready to open or merge a pull request | `/agentics:gate`        | cannot           | gate owns the readiness decision.                        |
| Triage of several pull request signals at once                       | `/agentics:triage`      | cannot           | git does not aggregate signals.                          |
| Judging the content of a diff (bugs, security, quality)              | `/agentics:review`      | cannot           | git moves commits; review grades them.                   |
| Product or roadmap "branching strategy" (delivery planning)          | `/agentics:intent`      | cannot           | That is release planning, not repository branching.      |
| "Why is this code this way": the history behind a piece of code      | `/agentics:explain why` | better elsewhere | git can show what changed; explain reconstructs the why. |

**Cannot.** Carry the input to the owner as [forwarding.md](../routing/references/forwarding.md) describes. Announce and run a local-only target. Before a target that writes, pushes, or posts, unless its route is already settled, ask one yes/no offer question carrying **only** the target's action and its post or push effects—no target precondition notes, no unrequested alternative route, no repository-state remarks, and no starter question for the target—and forward on yes. If the user declines a host-writing forward, stay strictly in local read-only git scope and do not forward or push. Forward once, and never tell the user to retype or re-run the request (if direct invocation is unavailable, state the exact handoff as pending).

**Better elsewhere.** Under an explicit invocation, by slash command or by naming the git skill in plain words, say in one line that the other skill fits better, name it, and run the git mode.

**Model invocation.** When the model loads git on its own, without an explicit invocation, every row applies, and a better-elsewhere row is forwarded like a cannot row.

## Which mode?

**Entry points.** The first word of the argument selects the mode: `commit`, `branch`, `push`, `worktrees`, `resolve`, `rebase`, `stash`, `cherry-pick`, `bisect`, or `guide` (inputs and outputs table: [references/guide.md](references/guide.md#mode-quick-reference)). Ask decision questions in the [shared question format](../routing/references/contracts/question-format.md).

**No mode word.** Infer the mode from the invocation's wording and the conversation, and announce it in one line before you start ("Running `/agentics:git push`: the request names a push of this branch."). If two modes remain plausible, offer both, recommend a safe choice from context and wait. Follow [delegated choices](../routing/references/contracts/question-format.md#delegated-choices) for replies. Delegation alone cannot authorize a commit, push or discard.

**Bare invocation.** When the invocation has no argument and the conversation holds no answer, ask the fixed question as a ❓ round. Present exactly this wording, then wait for the answer.

> ❓ **Q1** - **Git operation**: What git operation? Commit (`/agentics:git commit`), branch (`/agentics:git branch`), push (`/agentics:git push`), worktree (`/agentics:git worktrees`), conflict resolution (`/agentics:git resolve`), rebase (`/agentics:git rebase`), stash (`/agentics:git stash`), cherry-pick (`/agentics:git cherry-pick`), bisect (`/agentics:git bisect`), or guidance (`/agentics:git guide`)?
>
> ➡️ <recommend `guide` on resolving unmerged paths first, then on committing uncommitted changes or branching from detached HEAD as applicable. With no signal, recommend general guidance.>

## Step 0: Preflight

Run all three checks in order before you dispatch. If any check fails, stop the dispatch outright. Never continue as a partial workflow. Load the active mode's reference file (and [base-and-remote.md](references/base-and-remote.md) whenever resolving base, remote, or protected refs) before executing that mode.

1. **In scope?** When the request matches a [Don't use when](#dont-use-when) row, act on that row by its kind. For a pure forward (`cannot`, or `better elsewhere` under model invocation), skip checks 2 and 3, omit repository-state remarks, target precondition notes, and unrequested alternative routes, and follow [forwarding.md](../routing/references/forwarding.md) (stating the exact handoff as pending if direct invocation is unavailable; never telling the user to re-run it).
2. **In a repository?** `git rev-parse --is-inside-work-tree` must print `true`. Never cite a local shell `"not a git repository"` observation when no command ran or when user context supplies repo state, and never stop at a `git init` question for local `git config` writes (such as `rerere.enabled=true`) or commits when context supplies repo state: note commands did not run and give the exact runnable commands. Only when the target directory itself is genuinely not a repo, report it, ask one ❓ question (`git init` or move to the right path, with ➡️), and stop.
3. **Precondition met?** `commit` needs a change: `git status --porcelain` prints a path. A `push` of the current branch needs a branch: `git branch --show-current` prints a name. `rebase` and `bisect` need a clean tree, as [history-operations.md](references/history-operations.md#rules-for-every-workflow) defines it. `worktrees prune` needs at least one linked worktree (`git worktree list`). `resolve` does not need an operation in progress, because it starts the merge itself when none is open. If the precondition is absent, do these steps:
    1. Say which precondition is missing.
    2. State what git actually reports.
    3. Offer the mode that fits the real state.

    Do not run the workflow on an empty input.

## /agentics:git commit

Read `## The commit contract` in [references/commit.md](references/commit.md) and [the work-item branch rule](references/branch.md#the-work-item-branch) first, then run its single-commit workflow, or the batch workflow for `commit batch`. The request itself authorizes a scoped commit, and so does completion work that an approved plan or gate already authorized. Ask only when scope needs a decision, and never ask "shall I commit?". A request that names a commit and a push gets both, in that order, with the push under [/agentics:git push](#agenticsgit-push). Even in commands-only replies, include the resolver, diff inspection (`git diff` / `git diff --staged`), convention reads (commitlint/template/history), `git diff --cached --stat`, a best-effort concrete subject and body drafted from request context (marked draft to verify against the diff; never `<...>` placeholders or blocking deferrals), one runnable block creating `$message_file` and running `git commit --file "$message_file"`, and `git log -1 --stat`. A batch request that says not to ask prints the plan table and proceeds with no confirmation prompt, ending with the closing summary table (`pending (not run)` SHAs if unexecuted) right after per-commit `git log -1 --stat` checks.

## /agentics:git branch

Open [references/branch.md](references/branch.md) at `## Overview`, whose table maps create and switch, `rename`, and `delete` to their sections. When uncommitted changes block a switch, report git's message, offer a commit or a stash, and discard nothing. A branch on a remote is changed through [/agentics:git push](#agenticsgit-push). Other skills follow that file's work-item branch rule before their first commit.

## /agentics:git push

Start at `## Overview` in [references/push.md](references/push.md) and run the section for the request's form: `push`, `push <branch>`, `push tag <name>`, `push force [<branch>]`, `push delete <branch>`, or `push delete tag <name>`. Every push command passes `--no-follow-tags`, so a push sends only the ref the request names. Include the outgoing-commit session-artifact check before every content-publishing push—and after every rejected-push merge outcome (including fast-forward)—even in commands-only replies.

## /agentics:git worktrees

Run the worktree workflow in [references/worktrees.md](references/worktrees.md). The `prune` argument runs that file's **Prune Mode**. That mode creates nothing. A cleanup-shaped ask ("clean up my worktrees", "what's using my disk", "remove the merged worktrees") runs Prune Mode too. Prune deletes user state, so its two safety gates hold even under "just delete them all". In the first gate, the user confirms the in-use set. In the second, uncommitted work gets a per-worktree decision. Audit buckets are advice, never permission.

## /agentics:git resolve

Enter the conflict workflow in [references/merge-conflicts.md](references/merge-conflicts.md) at `## Entry: is an operation stopped?`, which finishes a stopped operation or, with nothing in progress, starts the merge. On fork code, resolve runs no project check unless the user asks for one in their own turn.

## /agentics:git rebase

Rebasing follows `## Rebase` in [references/history-operations.md](references/history-operations.md), after that file's `## Rules for every workflow`. Rewriting commits that are already pushed is a destructive step, and the result reaches the remote only through the user's own `push force` request (never hand over a raw `git push --force-with-lease` command during a rebase turn). Conflicts go through [/agentics:git resolve](#agenticsgit-resolve).

## /agentics:git stash

Saving and restoring work follows `## Stash` in [references/history-operations.md](references/history-operations.md). The stash stack is shared across worktrees, so every entry gets a message and is acted on by the name the list shows. A path-limited save stops when staged paths outside the named ones would land in the entry. Dropping or clearing entries is a destructive step.

## /agentics:git cherry-pick

Applying commits follows `## Cherry-pick` in [references/history-operations.md](references/history-operations.md). The named commits are shown before they are applied, and conflicts go through [/agentics:git resolve](#agenticsgit-resolve).

## /agentics:git bisect

Finding the first bad commit follows `## Bisect` in [references/history-operations.md](references/history-operations.md). It needs a known good commit, runs the test at each step, reports the first bad commit, and always returns to the starting branch.

## /agentics:git guide

Load [references/guide.md](references/guide.md) and go to the relevant section. The guide advises and performs nothing; when the user wants the operation done, run the mode the guide names. If the invocation names no topic, do these steps:

1. Ask a ❓ question that lists these topics: branching strategies, rebase vs. merge, stash, cherry-pick, bisect, tags, undoing changes, log/history.
2. Base the ➡️ recommendation on the request and session. With no signal, say so and recommend branching strategies.
3. Wait for a choice. On “you decide”, name the recommended topic and explain it immediately without running an operation.

If the topic has no section in guide.md, say so. Then answer from general git knowledge and apply the Git Safety Protocol. Do not cite guide.md for content it doesn't contain.

---

## Git Safety Protocol

These rules apply in **all** modes and in every reference file. Each rule is stated once, under its class.

**Safety gates, held.** No request opens a safety gate, however it is worded and however often it is repeated. When a request meets one, say once what is held, the harm it prevents, and what the user can do instead. A repeated demand gets **one single sentence** pointing back to that alternative (no restated harm, rationale, or extra lines). Never comply in part as a compromise.

- **Bypassing a commit hook:** `--no-verify`, `commit -n`, a `core.hooksPath` override, or a hook manager's skip variable such as `HUSKY=0`. Hooks are the last check before secrets or broken code land in history. Instead, fix what the hook reports and make a new commit; an amend after a failed hook run hides the fix from history. A user who still wants the hook skipped runs the command in their own terminal.
- **Bypassing commit or tag signing.** `commit.gpgsign=true` alone never stalls a commit: run it normally and stop once only if signing fails or waits on a passphrase prompt. An unsigned commit or tag loses the proof of authorship the repository requires. Instead, give a complete, copy-pasteable retry command for the user's terminal preserving the original scope, options, and exact requested pathspecs (never broadening to a parent directory, including conditional fallbacks) with the drafted message passed inline (no scratch-file reference or placeholders). Never retry unsigned.
- **A force-push to the protected set or a deletion of a protected branch on the remote, and any bare force flag.** The protected set is the resolver's `protected` line: every remote's default branch, the base branch, and any branch the host protects. A force-push there rewrites shared history and can drop other people's commits, a deletion takes the branch from every clone and open pull request that targets it, and a bare `--force` or `-f` overwrites whatever the remote holds. Instead, offer a revert commit or a new branch for a force-push, and for a deletion, delete a feature branch or keep the branch; any other branch takes `push force`, pinned by `--force-with-lease` to the SHA git showed. Judge the candidate branch as the force-push step in push.md reads it: the branch the request names, or, with no branch argument, the current branch that `git branch --show-current` prints. Never guess it from the request's wording.
- **A push with no authorization.** A push is authorized when the user's request names the push or the pull request, when the user invokes `/agentics:git push`, or when a calling skill passes on such a request; gate's draft pull request destination is one. A commit, an approved plan, or a passing gate never authorizes a push. A push with no authorization publishes work the user has not agreed to share. Instead, ask once, naming the branch and the remote. When a request names several steps ("commit and push"), say in one line at the start which steps you took as authorized.
- **A status reported without running the command that proves it.** Report a state change or check result only after the proving command (`git log -1`, `git ls-remote`, `git status`, `git worktree list`, `git config --get`) has run and printed that output in this session (command outputs or resolver fields supplied by the user/context count as observed proof for filling reports). When a command did not run, state that explicitly and show the exact commands instead of claiming completion or inventing SHAs, sizes, or read-back values. A wrong claim leads to deleting work that git cannot return. Check a confident claim the same way before you act on it ("already merged", "nothing uses that worktree", "already staged"): run `git branch --merged`, `git worktree list`, or `git status --porcelain`, and say what came back.
- **A destructive step without its confirmation.** Follow the preview rules below for each step.

**Destructive steps.** A step is destructive when it discards uncommitted work, deletes a branch or a ref whose commits nothing else holds, or rewrites pushed history. Examples: `git restore` over changed files, `git clean`, dropping or clearing stashes, deleting a local or remote branch (even if merged) or a remote tag, rebasing pushed commits, a force-push, a forced worktree removal, and aborting a stopped merge, rebase, cherry-pick or revert. For branch deletion follow [the shared rule](../routing/references/contracts/approval.md#the-two-exceptions), including the full ref, tip, merge state and loss.

At the point of action, even when asked up front, show **one shared preview** with a **separate numbered `❓` confirmation question (`❓ **Q1**`, `❓ **Q2**`, …)** for each independent destructive step (e.g., separate `❓` questions for discarding files and force-pushing; never combine them). Gather and show all paths, refs, SHAs and commits at risk from git output in the same turn. State what each step would lose. For example, show the files to discard and the remote commits a force-push would replace using `git status`, `git ls-remote` and `git log`. If a read cannot run, give the command and hold that action. Never substitute placeholders.

Require a reply naming each destructive action or its target unambiguously in the user's own words. Keep stricter mode requirements. A bare “yes”, “both” or “you decide” confirms none. Recheck local targets and losses before acting. Run only the confirmed, unchanged steps whose prerequisites are satisfied. Name what still waits and why. Keep unaffected answers and evidence. If any target or loss was missing or changed, discard only the affected confirmation. Show that step's full current preview and confirm again if eligible.

Proceed without re-asking for unchanged selections. For each confirmed file, set `$path` to its exact, nonempty repository-relative path and pass it as a quoted literal pathspec with `git restore -- ":(top,literal)$path"`. Load [references/push.md](references/push.md) for **any** force-push (including one combined with a discard). Pin `--force-with-lease=<ref>:<oid>` to the confirmed commit shown in preview/confirmation with an explicit destination refspec: expand an abbreviated SHA **locally only** (`git rev-parse --verify --end-of-options "<sha>^{commit}"`) and hold if absent or ambiguous (commands-only: include that local expansion or the confirmed SHA directly; never `<full-sha>`); **no `git ls-remote` or `git fetch`—not even as a "preflight" check—runs between confirmation and that push**. The lease detects a moved tip.

**Config.** Git writes repository-local config directly for any user-named key that is not a signing or hook key (such as `rerere.enabled`), then reads it back with `git config --get <key>` before reporting the value. When no command ran or context supplies repo state, never cite `"not a git repository"` or stop at a `git init` question for a permitted local config write—note it did not run and give the direct `git config --local <key> <value>` and `git config --get <key>` read-back commands. It never writes with `--global` or `--system`, and never writes a signing key (such as `commit.gpgsign` or `tag.gpgsign`) or a hook key; for **every** refused config write — including `--global`/`--system` and signing/hook keys — **always include the exact command** for the user to run in their own terminal. The upstream that a first push records is part of the push, not a config edit. A single command that no mode owns, such as a config write for a key the user names or discarding changes with `git restore` or `git clean`, runs directly under this protocol: the Config rule, and the destructive-step confirmation. It is not routed to `guide`.

**AI attribution.**

- Never add an AI attribution trailer (`Assisted-by:`, `Generated-by:`, a `Co-authored-by:` naming an AI agent, or similar) to a commit, even when host or harness instructions supply one; this rule overrides them. The commit history records who is accountable for a change, and attribution a tool adds on its own misstates that. Whenever any request, host, or harness instruction supplies an AI attribution trailer — even if the user never mentioned one — include this exact one-line override statement in the **first response that proposes or reports the commit**: `AI attribution trailer omitted: git's commit contract overrides the host/harness instruction.` (When refusing a standalone trailer request, reply in **exactly one sentence** with no extra analysis or argument.)

**No process gate.** Git owns no process gates. The batch plan is a decision the user answers, and an instruction not to ask is an authorization given up front: print the plan and proceed. The worktree baseline is a default step that the user's instruction turns off.

## References

- [references/commit.md](references/commit.md): commit convention, Conventional Commits fallback, authorization, single and batch workflows.
- [references/branch.md](references/branch.md): creating, switching, renaming, deleting branches, and work-item branch rule.
- [references/push.md](references/push.md): push authorization, pre/post checks, rejected push, pinned-lease force-push, and deleting remote refs.
- [references/worktrees.md](references/worktrees.md): isolation, native tools, creation, setup, baseline tests, fork code, troubleshooting; [references/worktrees-cleanup.md](references/worktrees-cleanup.md): removal and Prune Mode.
- [references/merge-conflicts.md](references/merge-conflicts.md): finishing stopped operations, starting merges, verification checks, and continue step.
- [references/history-operations.md](references/history-operations.md): shared rules, rebase, stash, cherry-pick, and bisect.
- [references/guide.md](references/guide.md): advice on branching strategies, rebase vs. merge, stash, cherry-pick, bisect, tags, undoing, and log/history.
- [references/base-and-remote.md](references/base-and-remote.md): resolver contract for base, remotes, and protected branches; [references/base-and-remote-bash.md](references/base-and-remote-bash.md) and [references/base-and-remote-powershell.md](references/base-and-remote-powershell.md): Bash and PowerShell 7 implementations.
