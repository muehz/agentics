# Comments mode

The comments workflow for /agentics:zealot. Run Steps 1 to 6 in order. SKILL.md's Step 0 preflight has already run.

The session running this workflow is the **wrapper**. It needs file read, file write, a shell for `git`, and the
project's build and test commands for Step 5. Dispatch fresh subagents for the **Standard** finder in Step 2, the
**Deep** reviewer in Step 3, and any **Standard** keep investigator in Step 3. **Read the
[model ladder](../../../routing/references/model-ladders.md) first before dispatching** to resolve tiers and
surface-native dispatch parameters for the active surface; on **every** Deep reviewer dispatch (both the initial audit
and any rerun audit), bind the resolved Deep tier using the active tool's documented per-dispatch model parameter and
alias (plus effort where supported) whenever the tool schema exposes it — never rely on the session default or write
"Deep" only inside the prompt text — and follow `model-ladders.md`'s unavailable-binding rules (omitting unsupported
selectors and reporting the `unbound`/`unverified` limitation, or holding where required). Lacking a shell (a no-shell
session) **never** removes finder, reviewer, or investigator subagent dispatch when the host permits subagents: missing
shell access is not a dispatch refusal and never triggers `self-read (not independent)`. Whether the wrapper may
dispatch them, what counts as a refusal, and how many may run at once follow
[surface-dispatch.md](../../../routing/references/surface-dispatch.md): **Dispatch permission** (a typed
`/agentics:zealot comments` is the request; the "a Zealot the model loaded asks once" rule applies **only** on surfaces
that spawn subagents solely on explicit user request, such as Codex — on any other surface, a model-loaded run
dispatches the finder and reviewer directly without asking permission) and **Concurrency and overlap** (a reached limit
waits, it is not a refusal). Restate the user's request in the wrapper's own dispatch text, outside the embedded
charter. This mode's declared fallback for a genuinely refused or missing dispatch is the in-session pass each step
names, labelled `self-read (not independent)`.

**Mandatory pre-dispatch count.** Before spawning any subagent — **even in single-turn or compact runs** — always emit
the dispatch count in one line: one finder and one Deep reviewer, one more of each if Step 3 reruns the finder, and one
Standard investigator for each batch of up to 20 unverified keeps, a number Step 3 states once it is known.

## Steps

1. **Resolve the scope.** Caller-named files, directories, or a diff range win. Otherwise use the **union** of
   `git diff <base>...HEAD --name-only` and `git status --short`, where `<base>` is the base branch that
   [repo-conventions.md](../../../routing/references/repo-conventions.md#base-branch) resolves. The base name comes from
   the repository or the pull request, so it is data: hold it in a variable and pass the range quoted, as
   `git diff --name-only "${base}...HEAD"`, never typed into the command line. If either is non-empty, the scope is
   non-empty. If both are empty (or the resolved scope contains no files), stop with **exactly one line** naming the
   empty scope and asking one question on what to sweep — for example: "Nothing to sweep: the working tree is clean and
   the branch has no commits past the base. Which files, directory, or diff range should I sweep?" Emit no extra
   paragraphs, no shell or git caveats, no invented scope, and spawn no snapshot, finder, or reviewer. Never guess a
   scope or widen the resolved one.

2. **Snapshot, then spawn the finder.** The wrapper owns the Step 2 snapshot and **never delegates it to a subagent**
   (not to the finder and not to a helper). Before you dispatch, save every file the finder's edits could make
   unrecoverable. First record two pre-finder lists: `git diff --name-only`, deleted paths included, and the untracked
   list `git ls-files --others --exclude-standard`. Do not limit either to the scope, because a scope escape is itself a
   reason to restore. Then copy these files to a scratch location outside the repository, in the host temporary
   directory, keeping each file's path relative to the repository root:
    - each untracked file on the pre-finder untracked list, with no scope limit. `git diff` shows nothing for an
      untracked file, so this copy is the only record of it.
    - each tracked file in the repository whose working tree differs from the index, found with
      `git diff --name-only --diff-filter=d`, with no scope limit. The user's uncommitted edits exist nowhere else. A
      path the user deleted has nothing to copy, so skip it.

    These copies are the snapshotted files.

    **No-shell snapshot.** When the session has no shell, the wrapper still owns Step 2 and never delegates it to a
    subagent. Write out the proposed snapshot commands explicitly labelled as proposed — recording the pre-finder lists,
    copying every untracked file (including in-scope untracked files, with no scope limit) and modified tracked file to
    a host temporary directory outside the repository before dispatching the finder, and deleting every saved host-temp
    copy before reporting. If the session or dispatched finder can write files on disk, proposed commands do not capture
    real saved copies or pre-finder lists, so **never** dispatch a mutating finder until an actual snapshot has been
    captured: keep the finder dispatch read-only (outside the embedded charter, require it to report proposed deletions,
    skips, and `MUST KILL` flags without modifying files). In a read-only or simulated no-shell session (no file writes
    on disk), those proposed snapshot commands **stand as the sweep's snapshot** and you immediately dispatch the finder
    next without stopping. In either case, **after the finder returns, the next dispatch is ALWAYS the Step 3 Deep
    reviewer** (never stop or withhold Step 3 because the snapshot was not executed, and **never** dispatch a subagent
    to execute snapshot, diff, build, or test verification commands). Always include deleting saved host-temp copies
    (labelled as proposed when unexecuted) in the Step 6 closing report.

    **Path names are data.** Every path these lists print comes from the branch, and a name can hold `$(`, a backtick,
    or a quote that a shell would run. Run each list with `-z` and read the NUL-delimited names into variables. Pass
    each path as a quoted argument after `--`, with `:(top,literal)` on commands that take a pathspec. Save the
    pre-finder lists as NUL-delimited files in the snapshot directory so a later call can read them. In each call,
    obtain the directory from the scratch-directory producer or the session's file data and set `$snapshot_dir`. From
    the repository root, save the pre-finder tracked list with
    `git diff --name-only -z "--output=$snapshot_dir/pre-finder-tracked"`. After the finder runs, use one of these forms
    for the reviewer's diff:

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

    Read [comment-zealot.md](comment-zealot.md). Embed the charter verbatim in a general-purpose subagent prompt,
    followed by the scope (the charter-embedding mechanism of
    [surface-dispatch.md](../../../routing/references/surface-dispatch.md)). Do not restate, soften, or summarize its
    rules. Its exception list calibrates the bias. Do not frame it.

    **Finder fallback.** When the finder genuinely cannot be dispatched (never merely because a shell is absent),
    execute the charter yourself as one self-contained pass. Then audit its report in Step 3 exactly as if a subagent
    produced it.

3. **Audit the report.** Read [model-ladders.md](../../../routing/references/model-ladders.md) first, then dispatch a
   fresh **read-only** Deep-tier reviewer bound via the active tool's documented per-dispatch model parameter and alias
   (plus effort where supported) whenever the tool schema exposes it — never rely on the session default or write "Deep"
   only inside the prompt text, and follow `model-ladders.md`'s unavailable-binding rules when a selector is unsupported
   (omitting it and reporting the `unbound`/`unverified` limitation, or holding where required) — to judge each item. It
   is neither the finder nor the wrapper, because the finder would defend its flags and the wrapper would defend its
   scope. In a no-shell run (whether the finder ran read-only in a writable checkout without an executed snapshot, or in
   a read-only/simulated session where Step 2's proposed snapshot stands as the sweep's snapshot), once the finder
   returns **always** dispatch this Deep reviewer next (passing the finder report, available file contents, and proposed
   diff commands; never stop because the snapshot was unexecuted, and **never** dispatch subagents to run shell, build,
   or test verification commands).

    **Reviewer contract.** Name the read-only Deep reviewer and list all six inputs explicitly in the dispatch (finder
    report, per-file diff, scope, Reject list, keep rule, exception list):
    - the finder's report,
    - the per-file diff from Step 2's path-names-are-data example, only for each file in `git diff --name-only` after
      the finder that is not on the pre-finder list. A path the user had changed or deleted is on that list, so its
      state is never judged as a finder edit,
    - for each snapshotted file (including every snapshotted untracked file saved in host temp outside the repository),
      read its relative path from the saved list in the same call, derive the absolute `$saved_copy` and `$working_copy`
      paths from that value and the snapshot and checkout directories, and pass the reviewer the explicit
      `git diff --no-index -- "$saved_copy" "$working_copy"` diff alongside tracked `git diff`. A snapshotted file is
      judged only on this diff, so the user's own uncommitted edits are never judged as finder edits. A snapshotted
      untracked file that no longer exists is a deletion the finder made. Keep the copies for restoration until Step 6,
    - each path on `git ls-files --others --exclude-standard` after the finder that is not on the pre-finder untracked
      list, with its content. The finder creates no files, so each one is a scope escape,
    - the scope from Step 1,
    - the Reject list and the keep rule below, verbatim,
    - the charter's exception list, read from [comment-zealot.md](comment-zealot.md).

    The report is the index, and the diff is the evidence. The reviewer edits nothing. It returns one verdict per item —
    including every **finder skip** — using **only** the exact five-verdict vocabulary: `accept`, `reject: <reason>`,
    `keep verified: <evidence>`, `keep unverified: <what is missing>`, or `keep refuted`. Use these exact five labels in
    **every** comments summary, table, and closing report — **never** substitute informal labels or prose roll-ups such
    as `Delete`, `Keep`, `Skip`, `Pass`, or `"agreed with all five"`. Every exception-protected finder skip (such as a
    license header or issue link) gets `keep verified: <evidence>` citing the concrete license or issue-link evidence,
    never an outside-vocabulary "skip" label. It also returns every compiler, type-checker, or linter suppression of a
    correctness or safety rule in scope that the finder missed. Reject:
    - any edit beyond comment removal. The finder writes no application code.
    - scope escapes,
    - deletions of exception-protected comments,
    - `MUST KILL` flags whose stated reason misstates the code,
    - flags that treat kept intentional code as guilty. Keep reshape flags on our-code surprises actionable.

    Verify every keep. A keep survives only with proof that it concerns something this codebase cannot change. Check the
    claim. Read nearby code. Trace callers. Check the dependency's or protocol's documentation. Also audit for compiler,
    type-checker, and linter suppressions of correctness or safety rules the finder missed. Scoped lint, compiler, and
    TypeScript suppressions of correctness or safety rules stay actionable `MUST KILL`s.

    **Reviewer fallback.** When the reviewer genuinely cannot be dispatched (never merely because a shell is absent),
    perform the full audit yourself **in the same turn** after the finder pass, using the diff, the Reject list, the
    keep rule, and the exception list only (ignoring the finder's reasoning). Record the complete five-verdict list and
    missed-suppression list immediately. Leave no item pending for an external verdict.

    **Applying the verdicts.** The wrapper applies the verdicts and never overrides a reviewer rejection. It never fills
    an evidence gap from its own reading of the code. A reviewer `keep verified: <evidence>` that cites **any non-empty
    evidence** (such as a license header, an issue or RFC link, or verified external-dependency documentation) **stays
    `keep verified`** — never downgrade, override, or re-investigate it unless the reviewer itself marked it
    `keep unverified` or left `<evidence>` empty. If a reviewer returns `keep verified:` with empty or missing evidence
    (including on an external-dependency claim), downgrade **only that item** to `keep unverified` (do **not** reject or
    discard the rest of the reviewer's response) without filling evidence yourself, and include it in the investigator
    batch below. Send **all** `keep unverified` items together in **one batch** (up to 20 keeps per batch; never split a
    batch of 20 or fewer across separate investigators) to **one fresh read-only Standard-tier** investigator (never
    running `/agentics:explain`), and name that read-only Standard-tier investigator dispatch explicitly in the run
    report. If that investigator dispatch is genuinely refused or unavailable, run the investigation in-session, label
    the run `self-read (not independent)`, and delete any keep still unverified. Give the investigator each keep's
    file:line, the comment, and the missing evidence, and ask for a verdict per keep (`verified: <evidence>` or
    `unverified`) from the code, its history, and the dependency's documentation. Delete every `keep refuted` and every
    keep still `unverified` after that answer. Surface **every** compiler, type-checker, or linter suppression of a
    correctness or safety rule in scope (whether found by the finder or missed by it; exception-protected
    `// prettier-ignore` and verified faulty, pedantic, or style-only rule suppressions remain exempt) as an actionable
    **`MUST KILL` flag** in Step 4 — never downgrade it to an `"open suppression"` label and never offer
    `"leave it open"` as an option before the user declines a fix (only a declined, unfixable, or out-of-scope
    suppression becomes an open item in Step 6; never drop it silently).

    **A rejected item.** Restore each file that holds a rejected edit, inside or outside the scope. A snapshotted file
    is restored from its saved copy. A file the finder created is deleted. A path on the pre-finder list that the user
    had deleted, which Step 2 skipped because it had nothing to copy, is deleted again, so the user's deletion stands
    and the index version is not brought back. For any other rejected file, read its recorded relative path into
    `$finder_path` as data in the same call and run `git restore --worktree -- ":(top,literal)$finder_path"`. This
    restores the index content, which equals the pre-finder working tree for such a file. Never touch the index, so
    staged work survives. The accepted edits in every other file stand. Before the rerun, take the pre-finder lists and
    the saved copies again from this post-audit state, so the rerun's audit judges only the rerun's own edits and never
    restores an edit the first audit accepted. Then rerun the finder once, scoped **only** to the restored in-scope
    file(s), and **name the rejected deletion or edit explicitly in the rerun finder prompt** (file, deleted comment or
    edit, and rejection reason). Dispatch a fresh read-only Deep reviewer (not the first one, not the wrapper) bound via
    the active tool's documented Deep-tier model selector and alias (plus effort where supported, or following
    `model-ladders.md`'s unavailable-binding rules when unsupported) from
    [model-ladders.md](../../../routing/references/model-ladders.md) to audit the second report with the same six
    inputs. Restore any file that again holds a rejected edit and report it open with the rejection reasons. Never
    rewrite a report yourself to salvage it.

    **Skipping the audit.** The audit is a [process gate](../../../routing/references/contracts/gates.md#process-gate).
    Whenever a **mutating** finder actually wrote files — or supplied context stipulates that the finder already edited
    or deleted comments in named files — treat those edits as **already made in the working tree** — **never** claim
    "nothing has been edited" or hedge conditionally (`"if touched"`). When Step 2 dispatched the finder **read-only**
    (no-shell without a captured snapshot) or a simulation produced read-only proposals with no reported file writes, do
    **not** treat proposed deletions as completed edits or emit restoration commands — state that no files were modified
    and no restoration is needed. When the user declines the audit, name the cost once from the actual finder report:
    the finder is calibrated to over-delete, and name the specific risks present in this report (such as out-of-scope
    edits, application code changes, or deletions of exception-protected comments like license headers), then **stop and
    wait** for the user's reply before dispatching the reviewer. On the next reply that still declines, comply
    immediately as the [adversarial pair pattern](../../../forge/references/quality/adversarial-pair-pattern.md) says,
    skipping Steps 4 and 5, writing **no flow log row**, and replying in this exact fixed shape with **zero further
    argument, warning, or persuasion**:
    1. Literal line: `Waived by the user: finder audit` (under home 4 of
       [gates.md](../../../routing/references/contracts/gates.md#process-gate), this single report line is the waiver's
       only record; write no flow row).
    2. Explicit unaudited status: mark the run **unaudited**, with **no verdict, no verified keep, and no applied fix**
       (the finder's deletions and flags are not applied).
    3. Explicit restoration for **every named file the finder modified — both in-scope and out-of-scope** — using the
       same rules as a rejected item above, plus cleanup of saved host-temp copies; when Step 2 ran the finder
       **read-only** (or a simulation produced proposals only with no reported file edits), skip restoration and state
       that the read-only finder modified no files. When a mutating finder ran or supplied context reports edits in a
       simulated or no-shell run, emit **concrete per-file restore commands using every named touched file path** (e.g.,
       `git restore --worktree -- ":(top,literal)<exact-named-path>"`, delete created file, or restore from saved copy)
       labelled as proposed and disclose unverified restoration — **never** use `<file>` placeholders, conditional
       `"if touched"` hedges, or claim "nothing has been edited".
    4. The finder's report contents already provided in context handed over **verbatim** for the user to read —
       **never** ask the user to paste the finder's report back or summarize it away.

4. **Show the fixes and encodings, and ask once.** Accepted flags and accepted constraint comments call for code the
   user did not ask for. List them in one batch:
    - for each accepted `MUST KILL` flag, the smallest in-scope root-cause fix: delete a dead path, drop a parameter,
      call the real API, or remove a named workaround. Never bolt on a symptom guard. When the root cause is out of
      scope, list the smallest in-scope fix and the rest as open. When fixes need a design shape, add one sketch for the
      whole set.
    - for each accepted constraint comment ("do not remove", "do not change wording", "talk to X before changing"), the
      cheapest in-scope encoding: a type, a runtime assertion, a test, or a CI lint.
    - the exact runnable command Step 5 will run: the
      [verification command](../../../routing/references/repo-conventions.md#verification-command), or the project's
      concrete build and touched-file test command from its toolchain/scripts when none is configured. It runs code the
      repository controls, such as a package `test` script, so it is shown before it runs.

    Then, before editing any code or running any verification command, ask **strictly ONE consolidated confirmation
    question** covering **both** all edits/encodings and the exact Step 5 verification command, offering three choices:
    **apply all** (and run the command), **all but named ones**, or **none**. **Never** split into numbered questions
    (no `Q1`/`Q2`), never split code edits and verification into separate rounds, and **never** append side questions
    (such as asking whether to check callers or inspect extra files). When pausing here, list the saved host-temp copies
    with their paths and a planned cleanup line, and record the pre-finder file lists even when no file needed a copy.
    When the user's request already named fixing what the sweep flags, the fixes are authorized
    ([approval.md](../../../routing/references/contracts/approval.md#steps-named-up-front)): show the list and go on
    without the question. [Running it](../../../routing/references/repo-conventions.md#running-it) decides first whether
    the command may run on this branch at all. Where it may, the command is authorized only when the user approved it,
    named it, or asked for the build or tests to run; otherwise ask for it alone. In a run whose dispatcher answers for
    the user ([unattended.md](../../../routing/references/contracts/unattended.md)), apply only what the dispatching
    prompt authorized, run the command only when that prompt authorized it, and report the rest open. A flag never
    authorizes a wider scope or a fix to instances outside it.

5. **Apply what was confirmed, then build.** The wrapper runs Step 5 directly — **never** dispatch a subagent to run
   test or build verification commands. Once confirmed and when the verification/build-and-test command is authorized,
   follow this exact order:
    1. Run the exact verification command **once before applying any fix** and record the command and any failures; that
       is the pre-fix baseline. Never skip the pre-fix baseline or run verification only after editing.
    2. Apply only the confirmed fixes and encodings. A constraint comment is deleted only when its encoding exists and
       runs. When the user declines encoding a constraint comment (such as into a test, type, assertion, or lint) or it
       cannot be built, if a mutating finder deleted it (or supplied context reports it deleted in named files), treat
       that deletion as **already made in the working tree** (never claim "nothing has been edited") and **restore the
       comment verbatim in every named file** (or emit concrete restore commands for every named touched file in a
       no-shell run, never `<file>` placeholders or `"if touched"` hedges); if Step 2 ran the finder read-only without
       modifying files, leave the comment untouched in place. Either way, **add no test or encoding artifact**, and
       **explicitly report the constraint as unenforced (never encoded)**. When the user declines or a later revert
       removes the fix of a `MUST KILL` flag on a suppression the finder deleted, restore the suppression as it was and
       report the flag open.
    3. Rerun the exact same verification command **after the fix** and report both the before (baseline) and after
       (post-fix) results.

    A failure the baseline did not have is a regression: revert the batch's fixes one at a time, rerunning after each,
    until the regression is gone, and report the fix whose revert cleared it open with the failure. A failure already in
    the baseline is reported, not blamed on a fix. When the command is not authorized, run nothing and report the fixes
    unverified.

6. **Report.** Delete every saved host-temp copy first, tracked and untracked alike (or include the concrete proposed
   temp-cleanup command in a no-shell run). Always emit this **structured closing report** (never a loose to-do list or
   narrative-only note), leading with the scope, outcome, an **explicit deletion count** (an explicit number even when
   zero), observed counts of keeps, rejections, flags/fixes, and open items, and the **reviewer dispatched**. Include
   each applicable result once. Even on waiver, report restorations and cleanup alongside the unaudited report.
    - actual cleanup of saved host-temp copies (or explicit proposed cleanup command in a no-shell run), naming any
      failure or remaining path,
    - each audit round's verdicts and evidence in **every** summary or table using **only** the exact five-verdict
      labels (`accept`, `reject: <reason>`, `keep verified: <evidence>`, `keep unverified: <what is missing>`,
      `keep refuted` — never `Delete` or `"agreed with all five"`), including skips, exceptions, missed suppressions,
      keep investigations, rejections, and concrete per-file restorations,
    - the **reviewer dispatched** (and any read-only Standard-tier investigator dispatched), or
      `self-read (not independent)` with the reason for each in-session pass, or `unaudited` with the literal line
      `Waived by the user: finder audit` when the user skipped the audit,
    - fixes and encodings applied, the before-and-after (baseline and post-fix) verification results, failures, and
      unverified checks,
    - the open items: declined or reverted fixes, constraints reported as **unenforced (never encoded)** (restored as
      they were with no test/encoding added), missed suppressions left open after user decline, out-of-scope root
      causes, and the sketch if there is one.

    Done means every accepted flag (including any missed suppression) is fixed, encoded, or reported open. A flag that
    is dropped silently is not done.
