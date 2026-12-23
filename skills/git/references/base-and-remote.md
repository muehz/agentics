# Base and Remote Resolver

## Overview

This file holds the one procedure that discovers the base branch, the base remote, the push remote and the protected
branches of a repository. It has a Bash form and a PowerShell 7 form, and both print the same result.

Every git mode that needs one of these names follows this file. Any other skill that needs a base or a remote links
here, runs the procedure, and takes the lines it needs.

[repo-conventions.md](../../routing/references/repo-conventions.md#pointer-section) gives the repository a
`Canonical remote:` pointer and a `Base branch:` pointer, and links this procedure as its discovery step. The block
itself reads no pointer. The caller reads them, as [How to call it](#how-to-call-it) says.

## How to call it

1. Copy the block for your shell: [Bash](base-and-remote-bash.md#bash-procedure) or
   [PowerShell](base-and-remote-powershell.md#powershell-procedure).
2. Fill in line 1 with the base the user named, or the base the caller recorded for the work item. Write the branch name
   as the base remote spells it, with no remote prefix. Leave it empty when there is none.
3. Leave line 2 as `user` when the user named the base. Set it to `recorded` when the caller passes a recorded base.
4. Fill in line 3 with a base remote the user named, and line 4 with a push remote the user named. Each takes a remote
   name. Leave each empty when the user named none.
5. Read the `Canonical remote:` and `Base branch:` pointers from a trusted revision, never from the branch being
   resolved, which another person may have written
   ([untrusted-data.md](../../routing/references/contracts/untrusted-data.md)). Run the block once as steps 6 and 7 say,
   then read the instruction files as they stand at its `base-ref`, not in the working tree: the base a user named or
   recorded, the base the host reports for the branch's open pull request, or the default branch of the base remote.
   With `base-ref` unresolved or absent locally, read no pointer. When those files hold a `Canonical remote:` pointer
   and the user named no base remote, find the remote whose URL points at the pointer's repository, put that remote's
   name on line 3 and run the block again. Report the output's `source: user` as coming from the pointer. A pointer wins
   over discovery, as [repo-conventions.md](../../routing/references/repo-conventions.md#precedence) says, but it never
   replaces a host-reported pull-request base without the user's confirmation: when the first run reads
   `base-remote: … source: pull-request` and the pointer names another repository, ask the user once which one is the
   base, naming both. When no remote points at it, do not run discovery in its place: ask the user once which remote is
   the canonical one, naming the pointer's URL.
6. Run the block inline in your shell tool, as written, from inside the repository. Do not save it to a script file
   first. It prints the result lines on standard output and nothing else.
7. Read the lines by name. Ask only the `question` lines for the names you use in one round, leaving others unasked
   (except step 8). When `base-remote` is unresolved, `base-branch` is also open—ask both in that round; a signed-in
   host's fork parent resolves `base-remote` without a question.
8. When step 5's instruction files hold a `Base branch:` pointer and the output reads
   `base-branch: … source: remote-default` or `unresolved`, rerun with the pointer on line 1 and `recorded` on line 2,
   skip the base-branch question, and report `source: recorded` as coming from the pointer (never replacing a user,
   recorded, or pull-request base).
9. Once every open question is answered, fill in the matching input lines (base branch line 1, base remote line 3, push
   remote line 4) and rerun; each answered line reads `source: user`. On a partial reply, retain the answer, ask only
   the remaining open question, and do not rerun or fetch until all are answered.

Keep user answers for the session without re-asking. Never treat `remote-default` as answering an open base-branch
question. Recommend for base remote the PR's target remote or default-branch remote; for base branch, the PR base
(`gh pr view --json baseRefName`) or the recommended remote's default (`git ls-remote --symref -- "$remote" HEAD`),
omitting a recommendation if unreadable.

Every line is resolved for the current branch, so run the block again after any switch to another branch.

When `fetched` reads that the ref is absent locally, the printed `base-ref` does not exist. Stop and report it.

The block turns off git's and `gh`'s own terminal prompts while it runs, so a missing credential fails the read and does
not wait for input. It does not suppress an SSH passphrase or host-key prompt, or an askpass helper.

The block leaves the shell as it found it, apart from the input variables on lines 1 to 4 and, in PowerShell, the exit
code variable, which it sets to 0. The Bash form runs in a subshell. The PowerShell form runs in a child scope and
restores the three environment variables it sets. Neither form depends on the caller's error options.

The block ends successfully whenever it printed the result, including a result that reads `unresolved`, and it works on
a detached `HEAD`.

The block runs one `git fetch`, of the base branch only. The fetch names the base's remote-tracking ref as its
destination, so it writes that ref even when the remote's fetch mapping leaves the base out, as in a single-branch
clone. It updates that ref and `FETCH_HEAD`, and the block changes nothing else in the repository. Read `FETCH_HEAD`
only from a later fetch of your own. A caller that needs its own branch from the push remote fetches that branch itself.

## Result

The result is six lines, always in this order. Each line states one name and where it came from.

```text
base-branch: <name> | unresolved                    source: user | recorded | pull-request | remote-default | none
base-remote: <remote> | <url> | none | unresolved   source: pull-request | host-parent | only-remote | user | none
base-ref:    <remote>/<name> | <sha> (fetched from <url>) | <name> (local) | unresolved   fetched: yes | no (<reason>)
push-remote: <remote> | none | unresolved           source: push-config | upstream | only-remote | user | none
protected:   <branch>[, <branch>...] | none         host: read | not consulted (<reason>)
question:    <one question> | none
```

- **`unresolved`** means the repository is silent on that name. The caller asks the user.
- **`none`** on a remote line means the repository has no remote.
- **`source`** reads `none` when its line reads `none` or `unresolved`.
- **`question`** repeats, once for each line that reads `unresolved`, in the order base remote, base branch, push
  remote. A caller asks them in one round. With nothing to ask, the result holds one line, `question: none`.

With no remote, the base branch is the one the user named or the caller recorded, and `base-ref` is that local branch
with nothing fetched. When neither exists, `base-branch` and `base-ref` are `unresolved` and the question asks which
local branch is the base.

When the base remote is a URL, a fetch writes no remote-tracking ref. `base-ref` is then the commit the fetch of that
branch returned, printed as its SHA. Compare against that SHA.

## Resolution order

Each name is the first source in its list that exists.

- **Base branch.**
    1. A base the user named, or one the caller passes as recorded for the work item.
    2. The base of the branch's open pull request.
    3. The default branch of the base remote, read from that remote's `HEAD`.

    Otherwise it is `unresolved`. Compare against the base as `base-ref`, after the fetch of the base remote. When the
    fetch fails, the `fetched` field says so and names the stale ref that was used.

- **Base remote.**
    1. The remote whose URL is the open pull request's base repository.
    2. The remote whose URL is the parent repository the host reports for a fork.
    3. The only remote.

    When the host reports a fork parent that no remote points to, the result is the parent's URL, and the default branch
    and the fetch use that URL. With one remote and a host that cannot be read, the result is that remote and the
    `protected` line says the host was not consulted. With several remotes and none of these readable, it is
    `unresolved`.

- **Push remote.**
    1. The branch's configured push remote. This is the remote git's own push configuration selects for that branch.
    2. The remote of the branch's upstream.
    3. The only remote.

    Otherwise it is `unresolved`.

- **Protected set.** The default branch of every remote, the resolved base branch (including a stacked PR's open-PR
  base), and any branch the host reports as protected. Each branch is listed once. When the host cannot be read, the
  first two still apply.

- **Host reads.** The pull request base, the fork parent and branch protection come from `gh`. The procedure calls `gh`
  only when it is installed, it is signed in, and a remote URL names a host it is signed in to. A local path names no
  host, so the procedure decides that from the URL before any `gh` call. Otherwise it skips those sources, and the
  `host` field of the `protected` line gives the reason and names each source it skipped.

- **Default branch.** The procedure asks the remote itself for its `HEAD`, so a clone with no local record of the remote
  still resolves. When the remote cannot be reached, it uses the local record of that `HEAD` when one exists.

- **No literal names.** No command in the procedure, or anywhere else in this skill, names `origin`, `main` or `master`.
  Remote names and branch names are read from the repository.

- **Shells.** Every path is quoted, and remote, branch and worktree lists are read as whole lines.

## Bash procedure

Moved to [base-and-remote-bash.md](base-and-remote-bash.md#bash-procedure).

## PowerShell procedure

Moved to [base-and-remote-powershell.md](base-and-remote-powershell.md#powershell-procedure).
