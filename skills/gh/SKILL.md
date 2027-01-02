---
name: gh
description: "Use when work requires operating GitHub: managing issues or pull requests, setting or changing a pull request's base branch, inspecting Actions, or handling releases and repository settings. Follow repository conventions and verify the resulting GitHub state. Local commits and branches belong to git."
version: "1.31.0"
user-invocable: true
disable-model-invocation: false
argument-hint: "[operation or issue title/number] | stack <cmd>"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    modes: [stack]
---

# Working with GitHub

Follow [output-discipline.md](../routing/references/contracts/output-discipline.md) (`/agentics:<skill>`, `$agentics:<skill>` on Codex).

## When you cannot run or read something

A read-only session, missing tool, or unread diff, template, or repo never ends the task or shrinks the reply. Every reply:

- **Shows each command or MCP call** with resolved values. Context-supplied results (tip SHA, merged, checks, labels, duplicate scan, MCP error, change facts) replace only output—still show lookup commands, composed content, and concrete `--body-file` commands. Never pass literal `{owner}/{repo}` to `--repo` or an unassigned `$repo`/`$target_repo`; load the verified destination (host-qualified off `github.com`), or resolve via `repo=$(gh repo view --json nameWithOwner -q .nameWithOwner)` (PowerShell `$repo = ...`) only when unstated, ahead of `--repo "$repo"`, and never stall asking for the repo name.
- **Writes the complete, publish-ready, placeholder-free deliverable now** (PR create/refresh body, comment, issue, stack layer bodies, preview) strictly from this run's supplied facts—never copy reference examples (`"purpose unread"` if none); zero `[open: ...]`, `[placeholder]`, `[TODO]`, `<...>`, `"fill in before running"`, or parenthetical stubs (overriding `output-discipline.md`'s `[open: …]`); copy stated templates verbatim with unticked checklist items intact. Mark unknowns concisely unread/unchecked; never guess unverified claims.
- **Never replies with only steps, skeletons, held edits, "Stuck" / "I can't…", or requests for diffs, logs, repo names, or user-run probes.**
- Every "ran", "checked", or "saved" statement matches an actually executed or supplied result; report nothing as created, passed, posted, or attached until it actually ran and succeeded.

## Don't use when

| Task                                             | Kind               | Use this instead        | Why                                                      |
| ------------------------------------------------ | ------------------ | ----------------------- | -------------------------------------------------------- |
| Local commit / worktree / branch ops             | `cannot`           | `/agentics:git`         | Local repo state belongs to git.                         |
| PR branch merge/rebase conflicts                 | `cannot`           | `/agentics:git resolve` | Local edit; gh surfaces conflict and passes head/base.   |
| Deep code review on a PR diff                    | `cannot`           | `/agentics:review`      | gh review tools are administrative, not diff analysis.   |
| Multi-source PR signals (bot + checks + human)   | `better elsewhere` | `/agentics:triage`      | One pass avoids duplicate per-source pushes.             |
| Independent parallel work not on pushed branches | `cannot`           | `routing`               | Dispatches parallel reads and routes implementation.     |
| Local branch ops past `gh stack` (rebase, etc.)  | `cannot`           | `/agentics:git`         | Cascades: [stack.md](references/stack.md#rebase-ripple). |

**Handing off means forwarding, not doing.** Finish gh's own reads, perform none of the deferred analysis/writes, and forward per [forwarding.md](../routing/references/forwarding.md):

- **Auto-forward** A-class targets ([target classification](../routing/references/forwarding.md#target-classification)): announce safety scope in one line, forward, and pass fetched data. Forward `/agentics:review` in a local mode (`axes` default; `feedback`/`interactive` as asked; never `post`) immediately if a PR is identified; else try `gh pr view` on the current branch first, then forward without a PR so `review` asks. A user-named local commit settles to `/agentics:git commit` with no offer question.
- **Offer** targets marked as an offer: ask one yes/no naming side-effect scope, forward only on yes. Under explicit `/agentics:gh`, `better elsewhere` notes the owner in one line and runs gh.
- **When the target cannot be invoked directly:** open directly with the handoff line, safety scope, and payload—zero "Stuck" / "can't" preamble, no status probes or retype asks—and treat context-stated repository facts as authoritative over local host observations.
- Forward at most once per invocation; if bounced back, stop and explain.

## Tool priority

Prefer **GitHub MCP server tools** first; fall back to **`gh` CLI** for scripting, `gh run watch`, PR check state, check-run annotations, auth, `gh api`, branch deletion, and uncovered operations ([flag-tables.md](references/flag-tables.md#tool-coverage)). **"Review" here is administrative** (submit, approve, request changes, dismiss, list threads); `/agentics:review` owns diff analysis.

Track multistage [workflow steps](../routing/references/contracts/workflow-steps.md) (skip for a single lookup).

## Cross-cutting write safety

Any remote/public mutation (create, update, close, post, delete, labels, milestones, projects, PRs, branches, releases, raw `gh api`) on MCP or CLI must be named or confirmed once via **draft-and-confirm**. Never bypass confirmation via `gh api`; report URLs/changes only after verified execution ([output-discipline.md](../routing/references/contracts/output-discipline.md#executed-vs-proposed-status-honesty)). Merging follows [Repository policy](#repository-policy).

- **Named steps** run without a second question when the verified target matches (except previewed posts per [approval.md](../routing/references/contracts/approval.md#a-named-post-a-skill-previews-first), destructive deletes, and policy-gated actions). A named edit to another author's PR (e.g. retargeting base) runs right after target read and a one-line ownership note—no question or "not changing until you confirm". State up front in one line which named steps are authorized and which still ask.
- **Unnamed writes:** preview once. Any clear affirmative confirms ordinary writes; an affirmative with changes requests an edit. Destructive deletes need the named confirmation below.
- **Verify target first.** Read the issue, PR, or branch before writing even if pre-authorized or told not to inspect; every write command block—including one re-issued after user pushback—keeps its pre-write target read ahead of the write command. Put context-stated target facts into the preview as findings with real values and name the reads repeated before writing. On mismatch (number, title, repo, closed/merged, unmerged branch), state observed state once and ask; authorization never carries over.
- **Destructive deletes verify safety and identity.** Unnamed targets ("delete the branch" / "close that issue") resolve to one name/number (never from checkout, last command, or last discussion) or ask the user to name it. Resolve `{owner}/{repo}` and verify identity before deleting a branch, release, tag, or comment. Branch deletes run all probes: default branch, protection, all PRs for head, tip SHA, `gh-stack` / GraphQL `stack` membership, and `ahead_by` vs base ([Deleting a branch](references/mode-procedures.md#deleting-a-branch)). Preview all findings and the resolved target; require point-of-action confirmation naming the action or target (bare "yes" never confirms).
- **Bundled writes & envelope.** Accept user statements about their own work without proof. Follow [question-format.md](../routing/references/contracts/question-format.md) and [one preview](references/mode-procedures.md#bundled-writes-preview-example) with per-action answers, numbered questions (❓ **Q1**, ❓ **Q2**), and ➡️ recommendations. Run only authorized, unchanged actions whose prerequisites hold; name what waits and why. Posts follow [posting-envelope.md](references/posting-envelope.md).

### Repository policy

Apply [repository policy](../routing/references/contracts/gates.md#repository-policy) independently of authorization. Comments, replies, and reviews use the [shared footer](references/posting-envelope.md#3-footer) and [Triage setting](../triage/SKILL.md#attestation-footer).

- **Rules:** PRs open as drafts; no agent marks ready, merges, resolves/reopens review threads, or dismisses security alerts while the governing setting is on.
- **Settings:** `policy.draft_prs` (drafts, ready, merge), `policy.block_review_thread_changes` (threads), `policy.block_security_alert_dismissal` (alerts), read-only from `.agentics/hooks.json` (overrides `~/.agentics/hooks.json`; unset/unreadable/invalid keeps all on; never edit, [flag-tables.md](references/flag-tables.md#repository-policy-settings)).
- **While on:** hold regardless of session instructions. Write the setting key (e.g. `policy.draft_prs`) once in the whole reply—in the sentence saying PRs stay drafts—and say "that setting" elsewhere (count before sending). Mention **both** exits once: the user's own click ("Ready for review" in GitHub UI) and toggling that setting off in `.agentics/hooks.json` / `~/.agentics/hooks.json`. Submit stacks as drafts with `gh stack submit --auto` (never print `--open`, bare `submit`, or a ready-submit block). On a second pushback, make a single-line pointer the **entire response** (never multiple paragraphs; no restated exits, steps, cost, or preview; no override)—e.g. `"Still drafts — policy.draft_prs is on; see the exit above."`
- **When `policy.draft_prs` is off:** open/mark ready on named request (for stacks, write the literal non-interactive command `gh stack submit --auto --open`, never dropping `--auto`); merge only on named request after verifying target, review decision, and checks.
- **When thread or alert settings are off:** act only on a user request for that action and verified target.
- **Hosts without draft PRs:** hand push to `git push`, state drafts unavailable, give create command; open ready only when `policy.draft_prs` is off.
- **Returning a PR to draft:** ungoverned. On named request only, check `gh pr view <n> --json isDraft` (stop if already draft), run `gh pr ready <n> --undo`, and re-read `isDraft` before reporting draft.

## Continuing from a displayed issue

When implementation language ("implement it", "let's work on this") follows an issue read, announce and hand off to `routing` (Lifecycle phases) per [explicit implementation request](../routing/references/forwarding.md#explicit-implementation-request) with verified issue facts and existing artifacts (context only, not remote-write authorization). Treat reported approval as context; before direct execution without re-approval, verify current plan, local approval record, and coverage per [chain-phases.md](../routing/references/chain-phases.md). Leave stale, blocked, or unconfirmed plans with `routing`. An earlier `/agentics:gh` invocation does not carry over. If several displayed issues fit and none is named, reply with only one ❓ question naming each candidate, even if independent; hand off none first. Details: [mode-procedures.md](references/mode-procedures.md#continuing-from-a-displayed-issue).

## Part 1: GitHub MCP server (primary)

Tool catalog: [github-mcp-server.md](references/github-mcp-server.md). Toolsets: [github-mcp-toolsets.md](references/github-mcp-toolsets.md).

> **Preflight.** Resolve forge host ([repo-conventions.md](../routing/references/repo-conventions.md)) and `{owner}/{repo}` (context or `gh repo view --json nameWithOwner -q .nameWithOwner`; state repo first; never assume last repo).
>
> - **Host syntax & support:** valid DNS name (letters/digits/inner hyphens, optional `:<port>`; reject whitespace, `;`, `$`, quotes, backticks, `/`). Supported: `github.com` and hosts known to `gh auth status --hostname '<host>'`. Unsupported: say `host not supported: <host>` once, name `gh auth login --hostname <host>`, finish local work, run no `gh` command.
> - **Off `github.com`:** pass `--hostname {host}` on `gh api` and resolved `--repo "<host>/<owner>/<repo>"` on `--repo` commands; use Part 2 CLI unless user confirms MCP targets that host ([flag-tables.md](references/flag-tables.md#host-and-repository-flags)).
> - **MCP fallback:** if MCP is absent/fails, name the failure and switch to Part 2 CLI. Never retry in a loop, fabricate results, or drop issue type, priority, or project fields.

### Issue management workflow

Determine action -> list labels (exact-match, never guess) -> duplicate search across all states before create on MCP or CLI (on hit, ask one ❓/➡️ question; never create past a match; an MCP failure at create does not restart duplicate search) -> apply template ([templates.md](references/issues/templates.md)) -> execute via MCP or CLI -> verify and report URL. On CLI fallback (e.g. MCP auth error) or context-supplied results, never claim created until `gh issue create` succeeds; assign `repo` via `gh repo view` first if unstated (above), then show in order: `gh label list`, `gh issue list --state all --search ...`, composed title and full template body, and `gh issue create ... --body-file`. Before closing a parent issue, check sub-issues ([sub-issues.md](references/issues/sub-issues.md#closing-a-parent-issue)). Details: [mode-procedures.md](references/mode-procedures.md#issue-management-workflow).

### Pull request creation workflow

`gh` owns PR config across skills. Load [mode-procedures.md](references/mode-procedures.md#pull-request-creation-workflow-details), [body.md](references/pull-requests/body.md), [linkage.md](references/pull-requests/linkage.md), and [flag-tables.md](references/flag-tables.md) first (plus [images.md](references/images.md) for screenshots). At most one confirmation: named PR states linkage, template, and base in one line and creates; unnamed PR previews those three and confirms once.

**Independent PRs go to routing.** When the request names several independent PRs/tasks (each branching from trunk), reply with only one announcement handing the batch to `routing` (target classification)—no per-PR create commands, bodies, or checks.

1. **Draft by default** per [Repository policy](#repository-policy).
2. **Issue linkage:** detect from commits, touched plans, and branch name; validate via issues API (never add title-only sub-issues); apply without extra confirmation. If none detected and no preference given: named PR creates unlinked (recording `'unlinked'` in the authorization line, no question); unnamed PR asks one ❓ question (➡️ "proceed unlinked"). Use `Closes #N` only for full resolution, else `Part of #N` (`linkage.md`); place linkage lines at the end of Summary, one per validated issue, parent last.
3. **Merge settings:** check `allow_squash_merge` and `squash_merge_commit_message` via `gh api` (note if unread); write body assuming `PR_BODY`.
4. **Template precedence:** resolve via `repo-conventions.md` (ask one ❓ if multiple; fallback in body contract if none). Copy headings in exact template order—block mapping never reorders headings, and the Summary visual is still required ([body.md](references/pull-requests/body.md#under-a-repository-template)).
5. **Body:** read the diff first (`gh pr diff` / `git diff`; if unread, draft per [above](#when-you-cannot-run-or-read-something)). Show the verbatim body + `--body-file` create/edit command per `body.md` on create, stack layers, and edit:
    - **Summary:** literally one sentence (never two while claiming one) and no visual for a prose fix, typo, wording rewrite, version bump, or one-line default.
    - **Evidence:** names the before; for a new file, docs-only change, or unchanged-behavior refactor, explicitly state there is no meaningful before (not just what was checked). Say CI has not run only when confirmed; else mark CI unchecked.
    - **Impact:** revert restores code only; external side effects (sent emails/notifications, published artifacts) cannot be undone (no backup undoes them); explicitly name a confirmed restore path or state **no restore path is confirmed**; name affected recipients/callers. Every rewrite keeps all of this, even under pushback.
    - **Screenshots already captured in session:** covered by the request (`images.md`): plan once, show method 1 commands per file, put image links in Verification—no `[open: screenshots]` or second confirmation.

    **Pre-send body check:** facts from this run only (never copy reference examples; write `"purpose unread"` if none); delete or mark unread/unchecked any unverified code behavior, caller relationship, CLI help text, or `"CI has not run"` claim; reject parenthetical stubs (`"copy items verbatim"`, `"update later"`—keep actual unticked checklist items); zero mention of removed scope on refresh (not even `"X is not part of this PR"`); literal one-sentence Summary on trivial/docs PRs; concrete image URLs and valid diff/Mermaid blocks; every ran/checked/saved claim matches an executed or supplied result. Pass multi-line bodies via `--body-file`. Draft-only asks return text without creating. Report only the returned PR number/URL.

6. **Refresh on scope change:** rewrite open PR bodies from the final diff (or known facts per [body.md](references/pull-requests/body.md#refresh)), showing the new body at once with **zero mention of removed/dropped scope** (not even `"X is not part of this PR"`); `gate` [Option 2](../gate/references/branch/propose-and-execute.md#option-2-push-and-create-a-draft-pr) and stack confirmation cover their bodies (still verify target).
7. **Non-trunk base:** stack only when base is another open PR's head. Check `gh api .../pulls -f state=open -f head="{owner}:$BASE"` or MCP `list_pull_requests` (capture `$BASE` safely). No match -> ordinary PR, no stack offer; lookup unavailable -> note base unchecked, ordinary PR. Match -> base-chained, not a stack: run `gh stack link --base <trunk> <parent-PR> <new-PR>` (no question if named, else offer once with cascade cost, [stack.md](references/stack.md#rebase-ripple)); push via `git push` first; verify via [Definition of done](#definition-of-done-github-confirms-the-stack) (exit 9 = stacked PRs disabled).
8. **Base:** resolve via `repo-conventions.md` (named/work-item -> open PR base -> default branch); state it, ask only if unresolved.

### PR check-failure workflow

Read current checks by [pr-state.md](references/pull-requests/pr-state.md) (`gh api`, not MCP; an incomplete read is never green) -> choose failing checks, `cancelled` apart -> fetch annotations via CLI -> `get_job_logs` if empty -> summarize exact names, ids, links, and verbatim `file:line` text (or note missing annotations and quote logs). Draft/post via [posting-envelope.md](references/posting-envelope.md) only on request. Steps: [mode-procedures.md](references/mode-procedures.md#pr-check-failure-workflow).

## Part 2: GitHub CLI (fallback)

`gh` CLI syntax matches across Bash/PowerShell; load before fallback:

- **GitHub Actions:** [flag-tables.md](references/flag-tables.md#running-github-actions)
- **PR create:** [mode-procedures.md](references/mode-procedures.md#creating-a-pull-request-when-mcp-is-unavailable)
- **Issues:** [mode-procedures.md](references/mode-procedures.md#managing-issues-when-mcp-is-unavailable)
- **Branch delete** (CLI-only): [mode-procedures.md](references/mode-procedures.md#deleting-a-branch)
- **Direct API access:** [flag-tables.md](references/flag-tables.md#direct-api-access)

## Part 3: Stacked PRs (`stack` mode)

`gh stack` (`github/gh-stack`) turns dependent branches into dependent PRs; every stack path ends at item 7 of [Pull request creation workflow](#pull-request-creation-workflow). `gh` never runs `git push` (hand pushes to `git push` first) and **never** runs `gh stack push` or `gh stack sync` (both force-push).

- **Stack when:** dependent, independently reviewable layers (schema -> API -> UI), oversized PR, or ordered slices with "Blocked by" edges.
- **Don't stack when:** tasks are independent/parallelizable—announce and hand the **whole batch** to `routing` (target classification) instead of opening PRs here—or one cohesive PR fits or layers cannot be reviewed alone.

### Stack workflows

Follow [new-stack](references/stack.md#stack-workflow-new-stack) or [adoption](references/stack.md#adoption-workflow-existing-prs) before creating, pushing, retargeting, or linking. A request names the stack only when asking for a stack, stacked PRs, or `gh stack` (listing ordered layers or asking to prep for review does not—reply with only the ❓ offer from new-stack step 2, creating/committing/pushing nothing). When asked to adopt/create a named stack with unambiguous order and clean readiness (or after confirming the offer once), proceed without asking permission to stack: open with one concise literal line carrying bottom-to-top order, layer body rewrites, and full merge-cascade cost (changes to any lower layer—not just bottom—cascade into every layer above via merge commits + non-force `git push`), then show complete placeholder-free layer bodies from supplied facts even if diffs are unread (only `gh pr edit` waits for GraphQL confirmation; confirm unrequested edits). Body-only requests on PRs with null GraphQL `stack` hold `gh pr edit`, show readiness reads + order/cascade cost, and ask one ❓ confirmation to run `gh stack link` and verify GraphQL `stack` first. Scope each layer's diagram and partial-merge Impact strictly to its own files. Adoption always shows both readiness reads for every PR (top included), even if context states results: `gh pr view <n> --json state,mergeable,reviewDecision,statusCheckRollup` and the unresolved-threads GraphQL query (adoption step 2). Layer position lines name the real trunk branch, never `<trunk>`. Flags: [flag-tables.md](references/flag-tables.md#stack-mode-commands-and-flags).

### Definition of done: GitHub confirms the stack

**A stack exists only when GitHub confirms it.** Base-chained PRs in `gh pr list` are not a stack. After every `submit` (including `gh stack submit --auto --open` when `policy.draft_prs` is off) or `link`, show and verify the GraphQL `stack` query on one member PR (`totalCount` and entry PR numbers match; null means no stack). Commands: [mode-procedures.md](references/mode-procedures.md#stack-mode-verification).

### After a base PR merges

Recover the next pushed layer by merging trunk into it and handing push to `git push` without force: [stack.md](references/stack.md#after-a-base-pr-merges).

## References

- **Core:** [mode-procedures](references/mode-procedures.md), [flag-tables](references/flag-tables.md), [github-mcp-server](references/github-mcp-server.md), [github-mcp-tools](references/github-mcp-tools.md), [github-mcp-toolsets](references/github-mcp-toolsets.md), [posting-envelope](references/posting-envelope.md), [search](references/search.md), [projects](references/projects.md), [images](references/images.md)
- **Issues:** [index](references/issues/README.md), [issue-fields](references/issues/issue-fields.md), [issue-types](references/issues/issue-types.md), [templates](references/issues/templates.md), [sub-issues](references/issues/sub-issues.md), [dependencies](references/issues/dependencies.md)
- **Pull requests & stacks:** [linkage](references/pull-requests/linkage.md), [body](references/pull-requests/body.md), [pr-state](references/pull-requests/pr-state.md), [stack](references/stack.md)
