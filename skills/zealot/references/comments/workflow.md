# Comments mode

The comments workflow for `/agentics:zealot`. SKILL.md's Step 0 has already run. Run Steps 1 to 6 in order, under the
[run rules](../../SKILL.md#run-rules), which own dispatch, the use of returned reports, and the final reply.

The wrapper needs file read, file write, a shell for `git`, and the project's build and test commands for Step 5. It
dispatches a **Standard** finder in Step 2 and a **Deep** reviewer in Step 3. The dispatch count is one of each, one
more of each if Step 3 reruns the finder, and one **Standard** investigator for each batch of up to 20 unverified keeps,
a number to state once it is known.

**When this session has no shell,** the order of the steps stays the same and these points change:

| Step | Without a shell                                                                                                                                                                                           |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Take the scope as the user gave it. When the user named none, the scope is "this branch's changes since its base, plus uncommitted and untracked files".                                                  |
| 2    | Write out the snapshot commands, labelled proposed, before you dispatch the finder. No copy exists, so tell the finder, outside the charter, to modify no file and to report the deletions it would make. |
| 3    | Dispatch the reviewer as usual. It reads the files itself and may run the diff commands in its own shell. Write out each restore command, then do the rerun.                                              |
| 5    | Write out the verification command and report the fixes unverified. No subagent runs it.                                                                                                                  |
| 6    | Write out the cleanup command.                                                                                                                                                                            |

## Steps

1. **Resolve the scope.** Files, directories, or a diff range the user named win. Otherwise use the **union** of
   `git diff <base>...HEAD --name-only` and `git status --short`, where `<base>` is the base branch that
   [repo-conventions.md](../../../routing/references/repo-conventions.md#base-branch) resolves. The base name comes from
   the repository or the pull request, so it is data: hold it in a variable and pass the range quoted, as
   `git diff --name-only "${base}...HEAD"`, never typed into the command line. When both are empty, stop as the run
   rules say for an empty scope: "Nothing to sweep: the working tree is clean and the branch has no commits past the
   base. Which files, directory, or diff range should I sweep?" Never guess a scope or widen the resolved one.

2. **Snapshot, then spawn the finder.**

    **a. Snapshot.** When the conversation already holds a finder's report and that finder edited files, the tree is no
    longer the original, so take no snapshot now. Use the snapshot directory taken before that finder, if the
    conversation names one. If not, write `Snapshot: unavailable: the finder had already edited` in the report, give the
    reviewer the plain `git diff` with a note that it may hold the user's own edits too, and restore as the
    [restore table](#restore-table) says for a missing pre-finder list.

    Otherwise the wrapper takes the snapshot itself, before the finder. Save every file the finder's edits could make
    unrecoverable to a scratch directory in the host temporary directory, outside the repository. None of these lists is
    limited to the scope, because a scope escape is itself a reason to restore.
    - The two pre-finder lists: changed tracked paths, deleted ones included, and untracked paths.
    - A copy of each untracked file. `git diff` shows nothing for it, so the copy is its only record.
    - A copy of each tracked file whose working tree differs from the index. The user's uncommitted edits exist nowhere
      else. A path the user deleted has nothing to copy.

    ```bash
    cd "$(git rev-parse --show-toplevel)" || exit 1
    snapshot_dir=$(mktemp -d "${TMPDIR:-/tmp}/zealot-comments.XXXXXX") || exit 1
    git diff --name-only -z "--output=$snapshot_dir/pre-finder-tracked" || exit 1
    git ls-files --others --exclude-standard -z > "$snapshot_dir/pre-finder-untracked" || exit 1
    git diff --name-only --diff-filter=d -z "--output=$snapshot_dir/to-copy" || exit 1
    cat "$snapshot_dir/pre-finder-untracked" >> "$snapshot_dir/to-copy" || exit 1
    while IFS= read -r -d '' f; do
      mkdir -p -- "$snapshot_dir/files/$(dirname -- "$f")" || exit 1
      cp -pPR -- "$f" "$snapshot_dir/files/$f" || exit 1
    done < "$snapshot_dir/to-copy"
    printf 'snapshot_dir=%s\n' "$snapshot_dir"
    ```

    In PowerShell, run the same `git` commands and copy each path with `Copy-Item -LiteralPath`. Set `$snapshot_dir` to
    the printed value in every later call. The files under `files/` are the **snapshotted files**.

    **Path names are data.** Every path these lists print comes from the branch, and a name can hold `$(`, a backtick,
    or a quote that a shell would run. Read the NUL-delimited lists into variables, and pass each path as a quoted
    argument after `--`, with `:(top,literal)` on commands that take a pathspec.

    **b. Dispatch the finder,** unless the conversation already holds its report; then go on to c. Read
    [comment-zealot.md](comment-zealot.md) and embed its charter verbatim in a general-purpose subagent prompt, followed
    by the scope. Do not restate, soften, summarize, or frame its rules or its exception list. If the finder cannot be
    dispatched, execute the charter yourself as one self-contained pass, then audit that report in Step 3 as if a
    subagent had produced it.

    **c. Record whether files changed.** Settle this once, from the finder's report and any facts the user supplied, and
    keep to it in every later step:
    - `edited`: a report or a supplied fact says comments were deleted or files changed. Those edits are in the working
      tree now, also when you cannot check.
    - `proposed only`: the finder ran read-only and reports no write. Nothing needs restoring; say so once.

3. **Audit the report.** If the conversation already holds a reviewer's report on it, go on to the label table.
   Otherwise dispatch a fresh **read-only** Deep reviewer that is neither the finder nor the wrapper. The finder would
   defend its flags and the wrapper would defend its scope.

    **Reviewer input.** Put all six in the prompt:
    1. The finder's report.
    2. The evidence for each edit:
        - for a file in `git diff --name-only` after the finder that is not on the pre-finder list, its `git diff`, from
          the commands below. A path on that list was changed or deleted by the user and is never judged on this diff.
        - for each snapshotted file, only `git diff --no-index -- "$saved_copy" "$working_copy"`, with both absolute
          paths built from the saved list. The user's own edits are then never judged as finder edits. A snapshotted
          untracked file that no longer exists is a deletion the finder made.
        - each untracked path that is not on the pre-finder untracked list, with its content. The finder creates no
          files, so each one is a scope escape.
        - when the wrapper has no diff, the paths and these commands. The reviewer then reads the files itself.
    3. The scope from Step 1.
    4. The Reject list below, verbatim.
    5. The keep rule below, verbatim.
    6. The charter's exception list, from [comment-zealot.md](comment-zealot.md).

    ```bash
    PRE=()
    while IFS= read -r -d '' p; do PRE+=("$p"); done < "$snapshot_dir/pre-finder-tracked" || exit 1
    git diff --name-only -z "--output=$snapshot_dir/post-finder-tracked" || exit 1
    while IFS= read -r -d '' f; do
      for p in "${PRE[@]}"; do [ "$p" = "$f" ] && continue 2; done
      git diff -- ":(top,literal)$f" || exit 1
    done < "$snapshot_dir/post-finder-tracked"
    ```

    ```powershell
    $Pre = [IO.File]::ReadAllText((Join-Path $snapshot_dir 'pre-finder-tracked')) -split "`0"
    $Post = Join-Path $snapshot_dir 'post-finder-tracked'
    git diff --name-only -z "--output=$Post"
    if ($LASTEXITCODE -ne 0) { throw 'Could not list changed paths' }
    [IO.File]::ReadAllText($Post) -split "`0" | Where-Object { $_ -and $_ -cnotin $Pre } | ForEach-Object {
        git diff -- ":(top,literal)$_"
        if ($LASTEXITCODE -ne 0) { throw 'Could not read the per-file diff' }
    }
    ```

    **Reviewer output.** The report is the index, and the diff is the evidence. The reviewer edits nothing. It judges
    every item, including every comment the finder skipped, with one label from the table below and its evidence. It
    also lists every compiler, type-checker, or linter suppression of a correctness or safety rule in scope that the
    finder missed.

    **Reject list.**
    - any edit beyond comment removal. The finder writes no application code.
    - scope escapes.
    - deletions of exception-protected comments.
    - `MUST KILL` flags whose stated reason misstates the code.
    - flags that treat kept intentional code as guilty. Keep reshape flags on our-code surprises actionable.

    **Keep rule.** A keep survives only with proof that it concerns something this codebase cannot change. Read the
    nearby code, trace the callers, and check the dependency's or protocol's documentation.

    **Label table.** These five labels are the whole vocabulary, in the reviewer's output and in every table and summary
    of yours. When a report uses other words, assign the label from what it found:

    | The reviewer found                                                                                         | Label                                        |
    | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
    | the deletion is right, or the flag is true                                                                 | `accept`                                     |
    | a suppression hides a real defect or a correctness or safety rule, whether it was deleted, kept, or missed | `accept`, with `MUST KILL` in its own column |
    | the deletion, edit, or flag breaks a rule on the Reject list                                               | `reject: <reason>`                           |
    | a kept or skipped comment is justified, with evidence such as a license or a link                          | `keep verified: <evidence>`                  |
    | a kept or skipped comment may be justified, but the report gives no evidence                               | `keep unverified: <what is missing>`         |
    | the claim behind a kept or skipped comment is false                                                        | `keep refuted`                               |

    A deletion that the reviewer's report still does not mention after the one re-ask is
    `reject: not judged by the reviewer`. Restore it and report it open, with no finder rerun. The wrapper never
    overrides a rejection or a `keep verified` that carries evidence.

    If the reviewer cannot be dispatched, do the full audit yourself in the same turn, from the diff, the Reject list,
    the keep rule, and the exception list only. Ignore the finder's reasoning and leave no item pending.

    **Apply the labels.**
    - **`keep unverified`:** send all of them together, up to 20 per batch, to one fresh read-only Standard
      investigator. Give it each keep's file:line, the comment, and the missing evidence. It returns
      `verified: <evidence>` or `unverified` per keep, from the code, its history, and the dependency's documentation.
      If it cannot be dispatched, investigate in this session.
    - **`keep refuted`, and any keep still unverified after that:** delete the comment now, in this step. It is settled,
      so it needs no confirmation and is never pending or open. In a `proposed only` run, list it with the proposed
      deletions.
    - **Suppressions of a correctness or safety rule:** each one, found or missed by the finder, is an accepted
      `MUST KILL` flag, and its fix goes into the Step 4 batch. It becomes an open item only after the user declines the
      fix, or when it is unfixable or out of scope. `// prettier-ignore` and suppressions of faulty, pedantic, or
      style-only rules stay exempt.
    - **`reject`:** follow the next section.

    **A rejected item.** Do all four, in order:
    1. **Restore each file that holds a rejected edit,** inside or outside the scope, with one command per file from the
       [restore table](#restore-table). Accepted edits in every other file stand. In a `proposed only` run, write
       `<path>: not modified, nothing to restore`.
    2. **Snapshot again** with the Step 2a commands, from this post-audit state. The second audit then judges only the
       rerun's edits and never restores an edit the first audit accepted.
    3. **Rerun the finder once,** scoped to the restored in-scope files only. Name the rejected deletion or edit and the
       reason in its prompt. If you could only write the restore command out, tell the finder to treat that comment as
       present.
    4. **Dispatch a fresh Deep reviewer** for the second report, with the same six inputs. Restore any file that again
       holds a rejected edit and report it open with the reasons. Never rewrite a report to salvage it.

    **When the user declines the audit.** The audit is a
    [process gate](../../../routing/references/contracts/gates.md#process-gate). On the first decline, name the cost
    once: the finder is calibrated to over-delete, plus the specific risks in this report, such as an out-of-scope edit,
    a changed line of code, or a deleted license header. Then stop and wait. On the next reply that still declines,
    comply with no further warning. Skip Steps 4 and 5, write no flow log row, and reply with these four parts only:
    1. The literal line `Waived by the user: finder audit`.
    2. The status: **unaudited**, with no verdict, no verified keep, and no applied fix.
    3. The restoration of every file the finder's report names as modified, in scope or not, one command per file from
       the restore table, plus the snapshot cleanup. In a `proposed only` run, say instead that no file was modified.
    4. The finder's report, verbatim, copied from the conversation when it was supplied there.

4. **Show the fixes and encodings, and ask once.** Accepted flags and accepted constraint comments call for code the
   user did not ask for. List in one batch:
    - for each accepted `MUST KILL` flag, the smallest in-scope root-cause fix: delete a dead path, drop a parameter,
      call the real API, or remove a named workaround. Never bolt on a symptom guard. When the root cause is out of
      scope, list the smallest in-scope fix and the rest as open. When fixes need a design shape, add one sketch for the
      whole set.
    - for each accepted constraint comment ("do not remove", "do not change wording", "talk to X before changing"), the
      cheapest in-scope encoding: a type, a runtime assertion, a test, or a CI lint.
    - the exact command Step 5 will run: the
      [verification command](../../../routing/references/repo-conventions.md#verification-command), or the project's
      concrete build and touched-file test command when none is configured. It runs code the repository controls, so it
      is shown before it runs.

    Before editing any code or running that command, ask **one** confirmation question that covers the whole batch, with
    three choices: **apply all** and run the command, **all but named ones**, or **none**. Ask nothing beside it. Put it
    at the end of the Step 6 report as it stands so far, with the snapshot directory and its cleanup command.

    Three cases change the question:
    - The user's request already named fixing what the sweep flags. The fixes are authorized
      ([approval.md](../../../routing/references/contracts/approval.md#steps-named-up-front)): show the list and go on.
    - The command needs its own authorization. [Running it](../../../routing/references/repo-conventions.md#running-it)
      decides first whether it may run on this branch at all. It is authorized only when the user approved it, named it,
      or asked for the build or tests to run. Otherwise ask for it alone.
    - A dispatcher answers for the user ([unattended.md](../../../routing/references/contracts/unattended.md)). Apply
      and run only what the dispatching prompt authorized, and report the rest open.

    A flag never authorizes a wider scope or a fix to instances outside it.

5. **Apply what was confirmed, then build.** The wrapper runs this step itself, in this order:
    1. Run the exact verification command **before applying any fix** and record its result. That is the baseline.
    2. Apply only the confirmed fixes and encodings. Delete a constraint comment only when its encoding exists and runs.
    3. Run the same command again and report both results.

    **A constraint whose encoding was declined or cannot be built** keeps its comment, because the prose is its only
    record. In an `edited` run, put the comment back verbatim in every file it was deleted from: by the restore command
    when it is the file's only finder edit, otherwise by an edit at its old line. In a `proposed only` run, leave it in
    place. Add no test or other encoding, and report `Constraint unenforced (never encoded)`.

    **A declined or reverted `MUST KILL` fix** on a suppression the finder deleted: restore the suppression as it was
    and report the flag open.

    A failure the baseline did not have is a regression. Revert the batch's fixes one at a time, rerunning after each,
    until it is gone, and report the fix whose revert cleared it open with the failure. A failure already in the
    baseline is reported, not blamed on a fix. When the command is not authorized, run nothing and report the fixes
    unverified.

6. **Clean up, then report.** At the Step 4 question, delete nothing, because Step 5 may still restore from the
   snapshots: report the cleanup as `proposed`. In every other case, first delete every snapshot directory of this run
   with `rm -rf -- '<directory>'` (PowerShell: `Remove-Item -LiteralPath '<directory>' -Recurse -Force`). Write out the
   exact path that Step 2 printed, never a variable, so that the target can be checked before it is deleted. Then send
   the final reply: the run rules' opening lines, followed by this report. Keep every line and write `none` where
   nothing applies.

    ```text
    Counts: deletions <n made or n proposed>, keeps <n>, rejections <n>, MUST KILL flags <n>, fixed <n>, open <n>

    | Item (file:line, first words) | Verdict (one of the five labels, with its evidence or reason) | MUST KILL |

    Review: <independent: the reviewers that reported | self-read (not independent): reason>
    Keeps deleted: <file:line: refuted, or unverified after the investigator>
    Restored: <path>: <command from the restore table> (run | proposed)      <- one line per file
    Finder rerun: <files, the rejection it named, second verdicts>
    Fixes and encodings: <applied, or waiting for the confirmation>
    Verification: <exact command>; before: <result>; after: <result>         <- or: not run, <reason>
    Snapshot: <directory | the commands when only proposed | unavailable: reason>; cleanup: <exact command> (run | proposed), <any path left>
    Open: <declined or reverted fix, out-of-scope root cause, item rejected twice>
    Constraint unenforced (never encoded): <file:line> "<comment>"           <- one line per constraint
    ```

    Done means every accepted flag, including a missed suppression, is fixed, encoded, or listed under `Open`.

## Restore table

The first matching row wins. Restoring never touches the index, so staged work survives. When you run a command, read
`$finder_path` from the saved list in the same call. In the report, write one command per file with that file's actual
path in place of `$finder_path`, in single quotes when it holds a character the shell would expand. When it holds a
quote mark or a line break, leave `$finder_path` in the command and name the path beside it. When no pre-finder list was
captured, use the last row, labelled proposed, and say once that it also discards any uncommitted edits the user had in
that file.

| The file                                                 | Command                                                        |
| -------------------------------------------------------- | -------------------------------------------------------------- |
| was created by the finder                                | `rm -- "$finder_path"`                                         |
| was already deleted by the user before the finder ran    | `rm -- "$finder_path"`, so the user's deletion stands          |
| is a snapshotted file (untracked, or edited by the user) | `cp -pPR -- "$snapshot_dir/files/$finder_path" "$finder_path"` |
| Otherwise: tracked, with no change before the finder     | `git restore --worktree -- ":(top,literal)$finder_path"`       |
