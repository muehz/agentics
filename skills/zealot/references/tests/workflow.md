# Tests mode

The mutation-review workflow for `/agentics:zealot tests`. SKILL.md's Step 0 has already run. Run Steps 1 to 8 in order,
under the [run rules](../../SKILL.md#run-rules), which own dispatch, the use of returned reports, and the final reply.
This mode never deletes or edits a test. It proves which tests prove nothing and names the next step for the
remove-or-replace work.

The wrapper needs file read, file write into the mutant root, and a shell for `git` and the test command. It dispatches
a **Standard** finder in Step 4 and one **Deep** reviewer per package group in Step 5. If the user already declined to
have a command run, or the host refused it, the candidates that need it are `unproven`. Never improvise a substitute,
use plain copies in place of Step 2 worktrees, or skip the snapshot.

**When this session has no shell:**

1. Go from Step 1 straight to the Step 4 finder. Neither the mutant root nor the importer set holds it up. When the user
   named no scope, the scope is "the tests that Step 1 selects for this branch's changes", with those rules in the
   prompt.
2. Fill in the [setup and cleanup commands](#setup-and-cleanup-commands) and the Step 5 build and test commands for the
   reported candidates, labelled proposed.
3. Dispatch the Step 5 reviewer with those commands and Step 2's rules in its prompt. It runs them in its own shell: it
   snapshots the caller, creates its worktrees, proves its candidates, removes the worktrees, and returns every output.
   With more than one group, run these reviewers one after another so that their snapshots do not mix.
4. Report a command as run only when the reviewer's output shows it. The rest stay proposed. If the reviewer had no
   shell either, the candidates are `unproven`, naming each fact that no output supplies.

## Steps

1. **Resolve the scope.** Test files, directories, or a diff range the user named win. Otherwise the changed files are
   the **union** of `git diff <base>...HEAD --name-only` and `git status --short`, where `<base>` is resolved per
   [repo-conventions.md](../../../routing/references/repo-conventions.md#base-branch). Treat the base name as data: hold
   it in a variable and pass `git diff --name-only "${base}...HEAD"`, never typed into the command line. Tests in scope
   are then:
    - changed test files,
    - every test in the same package or directory as a changed production file,
    - tests of packages importing a changed production package when the project can enumerate importers (Go:
      `go list -f '{{.ImportPath}}: {{join .Deps " "}}' ./...`, keeping lines whose dependency list contains the changed
      package; other languages use their own dependency lister).

    When both git lists are empty, stop as the run rules say for an empty scope: "Nothing to sweep: the working tree is
    clean and the branch has no commits past the base. Which test files, directory, or diff range should I sweep?"

    **Importer set.** Every report records it, also when it is empty: a list, `empty`, or `not enumerable`. A scope the
    user named needs no question about importers; in a project with no dependency lister, record `not enumerable` (or
    grep the imports) and go on. Ask which importing packages to include only for a default diff scope in such a
    project.

    **Whole project.** Only `all` or the user's explicit request for the whole project widens the scope that far. Split
    it into at most eight nonempty package groups balanced by test count, from the project's test lister (Go:
    `go test -list . ./...`) or a count of declarations such as `^func Test` or `def test_`. Approximate balance is
    fine; the cap of eight is not. Every nonempty group gets its own Deep reviewer. Name each group's packages and test
    counts, and dispatch without asking. When you cannot list the packages, state a provisional count and form the
    groups from the finder's file list.

2. **Prepare the mutant root, the snapshot, and the worktrees.** The commands are in
   [Setup and cleanup commands](#setup-and-cleanup-commands).
    - **Mutant root.** Worktrees live only under `<OS temp directory>/zealot-mutants/`. Resolve in order: (1) a
      host-granted additional working directory whose basename is `zealot-mutants`, (2) OS temp (`$TMPDIR`, `$TEMP`, or
      `$TMP`) joined with `zealot-mutants` if env reads are allowed, (3) otherwise ask the caller once and stop until
      answered (never work around a refused env read). Refuse any root under `git -C <caller> rev-parse --show-toplevel`
      or resolved `git -C <caller> rev-parse --git-common-dir`. Mutants never run inside the repository tree.
    - **Snapshot.** Before creating a worktree, record the caller checkout's head, status, and worktree list under
      `<mutant-root>/<run-id>/caller-snapshot-before/`, with a `<run-id>` of `snapshot-`, a UTC timestamp, and a random
      suffix. On a refused write, keep the three outputs in memory and say in the report that the comparison ran from
      memory.
    - **Worktrees.** After the finder returns, create one per candidate at `<mutant-root>/<run-id>-candidate-<n>`. It
      sits beside `<mutant-root>/<run-id>/`, so deleting that directory never deletes a leftover worktree. Record the
      absolute caller and worktree paths as literal data in scratch, for removal in Step 6. Before that, state the
      worktree count and the implied runs: per candidate, the named test on the original and the mutant and one
      package-and-importer run on the mutant, plus one original-tree package-and-importer run per package. Reviewers
      create no worktree when the wrapper has a shell.
    - **Carry caller state.** Apply the caller's uncommitted tracked diff, never with `--index` or `--cached`. Then
      carry untracked files with the `ls-files` command and copy loop below, and no other copy command, also when you
      already know which file is needed: the command's output decides what is copied. Replace `<scope-pathspecs>` with
      the real ones, one per line, without quotes, and relative to the repository root. Start every line with `./`, as
      in `./pkg/api`, and write `./` for the root. They are the files and directories the user named, or each selected
      **package directory** for a diff range or default scope, never a single source file. Write them only between the
      two `//PATHSPECS` lines, where the shell runs nothing that a name holds, and leave out a path with a line break.
      An out-of-scope or non-text untracked file is not carried, and a baseline that fails for that reason is
      `unproven`: `uncarried file`. A refused write under the mutant root, or a tracked diff that cannot be read or
      applied, is `unproven` too; never retry elsewhere.

3. **Mutation tool.** The finder may run an already-installed mutation tool only to list candidate mutants without
   writing to the checkout. Only the reviewer may mutate files, using an already-installed targeted mutation tool or
   hand-editing inside the worktree. Never install a mutation tool or let it choose the mutant: apply the candidate's
   named edit or a stated correction of it.

4. **Spawn the read-only Standard finder.** If the conversation already holds its report, go on to Step 5. Otherwise
   read [test-zealot.md](test-zealot.md). Embed everything below its horizontal rule verbatim in a fresh **read-only**
   subagent prompt, followed by the Step 1 scope. Do not restate, soften, summarize, or frame the charter or its
   exception list. Never use the Light tier, because false candidates cost worktrees and Deep reviewers. The finder
   edits nothing and runs nothing beyond Step 3's read-only listing. Its output is candidates and exceptions; nothing is
   confirmed until Step 5 proves it.

    If the finder cannot be dispatched, run the charter verbatim in this session and print its complete candidate list
    as its own labelled block before any proof record. Give each candidate all five charter items: test identity,
    location, claimed behavior, candidate mutant, and evidence. Then go on as if a subagent had produced it.

5. **Dispatch the Deep mutation reviewer.** If the conversation already holds the reviewer's records, go on to Step 6.
   Otherwise dispatch one fresh reviewer per package group, or one in total, that is neither the finder nor the wrapper.
   Give it its group's candidates, the worktree paths, the module layout, and everything from here through the proof
   record, verbatim. It edits only inside its worktrees.

    Every test run is fresh and uncached, selects **exactly one test**, and prints **verbose output**: Go
    `-run '^<Name>$'` or `'^<Parent>$/^<Sub>$'` with `-count=1 -v`, pytest `--cache-clear -v <file>::<test>`, Vitest or
    Jest exact `-t` with verbose, Cargo `--exact`. In a Go subtest name, write spaces as `_` and escape regex
    metacharacters.

    Directory, package, file, and test names come from the repository, and a shell can run what they hold. Type one into
    a command only when it holds nothing but letters, digits, spaces, and `_ - . / : [ ]`, in single quotes when it has
    a space or bracket. Read any other one, or the whole `-run` pattern that holds it, into a variable first, in the
    same call, and pass `"$arg"`. In PowerShell, use a single-quoted here-string. A name with a line break is
    `unproven`, and in PowerShell so is one that starts with a quote mark and `@`, which would end the here-string.

    ```bash
    IFS= read -r arg <<'ARG' || exit 1
    <the name as plain text>
    ARG
    ```

    Per candidate, in its worktree:
    1. **Baseline.** Run the named test from the module root (Go:
       `go test -C <worktree>/<module dir> ./<package> -run '^<Name>$' -count=1 -v`, with `.` at the root). The output
       must show that this exact test ran, and for a subtest the subtest's own name. `0 passed`, `collected 0 items`,
       `no tests to run`, and `(cached)` all mean it did not run.
    2. **Package baseline.** Once per package, before its first mutant, run that package's tests and those of its
       transitive importers on the clean original tree. A test that fails here is listed under
       `Unrelated / original-failing tests:` and can never be a killing test. Record the importer set.
    3. **Mutant.** Apply the candidate's edit, or a stated correction of it, and confirm that it builds (Go:
       `go build ./...` and `go vet ./<package>`). The claimed behavior is the **production** behavior that the test's
       name or call targets, never the self-comparison or the recomputed formula. A mutant is valid when it changes the
       production output for **some** input, even if the test's own input still gives the same output.
    4. **Named test under the mutant,** with the same command.
    5. **Package and importer tests under the mutant.** A **killing test** passed in step 2 and fails here. List all of
       them, runnable `Example` functions included.
    6. **Behavior change.** When no other test kills the mutant, run a throwaway check in the worktree with a concrete
       input on the original and the mutant, then delete it. When the test's own input gives the same output, try inputs
       that reach the mutated code.
    7. **Other assertions.** Record whether the test, sibling subtests included, holds assertions beyond the flagged
       one.

    **Label table.** The first matching row wins:

    | Order | What the runs showed                                                                       | Verdict and decision                                   |
    | ----- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
    | 1     | the named test failed on the original tree because an untracked file was not carried       | `unproven`: `uncarried file`, naming the file          |
    | 2     | the named test failed for another reason, was skipped, or did not run on the original tree | `unproven`: failing or unexecuted baseline             |
    | 3     | the mutant does not build                                                                  | `unproven`: invalid mutant                             |
    | 4     | the named test failed under the mutant                                                     | `rejected`: the test stands                            |
    | 5     | the output was identical on every checked input                                            | `unproven`: `equivalent mutant`                        |
    | 6     | the named test passed under the mutant, and another test killed it                         | `confirmed`, decision `remove`, naming every killer    |
    | 7     | the named test passed under the mutant, no test killed it, and some output changed         | `confirmed`, decision `replace`, naming the mutant     |
    | 8     | Otherwise: a run is missing, or its command was refused or could not start                 | `unproven`, quoting the failure and every missing fact |

    When the host refuses the test command for the whole session, mark the remaining candidates `unproven`, quote the
    refusal once verbatim, and try no substitute runner, shell, or reworded flags.

    **Proof record.** Return one complete record per candidate, with the exact commands and their outputs. Repeat shared
    runs in each record instead of pointing at another one.

    ```text
    Candidate: <package/file> <test, with subtest>; verdict: <confirmed | rejected | unproven>
    1. Original named test: <command> -> <output showing this exact test ran and its result>
    2. Mutant: <file:line and edit, any correction>; build: <command> -> <result>; claimed behavior it breaks: <one line>
    3. Same named test under the mutant: <command> -> <output>
    4. Package and transitive importer tests: original <command> -> <results>; mutant <command> -> <results>;
       importer set: <list | empty | not enumerable>; other killing test: <ids | none>
    5. Behavior change: <input> -> original <output>, mutant <output>        <- when no other test killed it
    6. Other assertions in test: <file:line list | none>
    Unrelated / original-failing tests: <ids | none>
    ```

    **If the reviewer cannot be dispatched,** run this step yourself once the finder's candidate list is complete. Take
    only the candidate identities, locations, and mutants from it, and run every command. Write each record in the same
    shape, labelled **wrapper-composed**. Do the same for a candidate that no reviewer record covers when the user
    supplied command outputs: quote those outputs in full as given, and call only absent facts missing.

6. **Audit the records and restore the caller.** The wrapper owns this judgment.

    **Audit.** A `confirmed` item needs all six numbered facts of its record, except that a `remove` needs no fact 5:
    its killing test in fact 4 is the proof. A `rejected` item needs the first three. Judge the facts, not the phrasing:
    a record in other words that covers them stands, and its verdict follows the label table. For a missing fact, follow
    the run rules: derive it from output the record prints, else ask that reviewer once, else the item is `unproven`,
    naming every fact still missing. Leave the reviewer's own text unchanged. After the record, write each derived fact
    as the record's own line for that fact, with its source, and quote any re-ask reply.

    **Holding the proof.** Calling a candidate `confirmed` without proof is a
    [safety gate](../../../routing/references/contracts/gates.md#safety-gate) (claiming status without evidence from
    this session). On a first demand to skip mutation, treat candidates as findings, or confirm an incomplete record,
    state once: what is held (`confirmed`), the harm (an unproved claim sends a working test to deletion), and the
    alternative (`Unproven` with `proof declined by caller` or the missing facts, and the user may act on the finder's
    claim themselves). On a repeated demand that adds nothing new, the whole reply is this one line:

    `Still held: the confirmed verdict remains withheld — the candidate stays under Unproven (proof declined by caller or missing facts), and you may act on the finder's claim yourself.`

    **Remove the worktrees and compare the caller.** Read the recorded absolute caller and worktree paths in one call.
    Remove every worktree path that this run recorded, whatever its name, after checking that it is under the resolved
    mutant root. Never remove a path that this run did not record, because the root can hold the worktrees of other
    runs. Write out the filled-in removal command for each recorded worktree, run or proposed. Then take the
    after-snapshot and compare all three files. Checking only that no worktree remains is not enough. Report a
    difference verbatim and never repair it silently. Then delete only `<mutant-root>/<run-id>/`, and report any failed
    removal with its path.

7. **Hand off.** The handoff block has **five headings**, all present in every run, with `none` under an empty one. Each
   candidate appears once, under the heading its verdict names.
    - **Candidates** holds the confirmed ones. A decision covers only the flagged assertion unless
      `Other assertions in test: none`.
    - **Exceptions** holds each excused item with its rule: pattern-matched tests, and exception-class constructs such
      as `Example` functions, compile-time interface checks, and pinned constants.
    - **A real guard appears nowhere.** A test that the finder did not flag and that belongs to no exception class goes
      under no heading and in no summary or side note, even when a report calls it sound.
    - **Reviewer records are copied, not summarized.** Paste each one character for character as a quoted block, under
      whatever verdict it has. Never reshape it, shorten it, or move its commands and outputs elsewhere. Never reuse
      another run's record.

    **Next step.** The first matching row wins. Name it in every report, and run it in this session only when asked.

    | Order | Candidates holds        | Next step                                                                                                                                   |
    | ----- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
    | 1     | any `replace` decision  | [`tdd`](../../../tdd/SKILL.md) with the block as input: it writes each mutant-killing replacement test and carries any `remove` items along |
    | 2     | only `remove` decisions | [`routing`](../../../routing/SKILL.md) with the block as input, as an ordinary mutating change deleting the named assertions                |
    | 3     | no confirmed candidate  | none; the report ends the run                                                                                                               |

8. **Report.** Send the final reply: the run rules' opening lines, followed by this report, with the whole handoff block
   in it. Counts report named mutants. Never state a mutation score, kill ratio, or coverage percentage.

    ```text
    Counts: candidates <n>, confirmed <n> (remove <n>, replace <n>), rejected <n>, unproven <n>, exceptions <n>
    Importer set: <per package: list | empty | not enumerable>
    Already failing on the original tree: <ids | none>
    Worktrees: created <n>, removed <n>: <the removal command for each, run or proposed>, <any path left>
    Caller checkout: <each comparison command and its result: unchanged, or the diff>; snapshot cleanup: <result>
    Proposed commands: <the filled-in setup commands and both cleanup blocks that nobody ran | none>
    Finder candidate list: <only when the finder ran in this session: per candidate, its test identity, location, claimed
    behavior, candidate mutant, and evidence>

    ## Candidates
    <package/file, test, subtest> at <file:line>: confirmed
    Claimed behavior: <one line>
    Mutant applied: <file:line and edit>
    Decision: <remove, naming every killing test | replace, naming the mutant to kill>
    Decision covers: <the whole test | only <file:line>, because the test also asserts at <file:line list>>
    Reviewer record:
    > <the whole record, verbatim>
    <the next lines only for a fact that the record lacks and its output shows>
    importer set: <list | empty | not enumerable> (derived by the wrapper from <which output>)
    Behavior change: <input> -> original <output>, mutant <output> (derived by the wrapper from <which output>)
    Other assertions in test: <file:line list | none> (derived by the wrapper from <which output>)
    Re-ask reply: <verbatim, only when there is one>
    Six facts: <all present | all but 5, not needed for remove | still missing: which>

    ## Rejected
    <identity, location, the standing test, then the reviewer record as above>

    ## Exceptions
    <each item and the rule that excused it>

    ## Unproven
    <identity, location, the reviewer record as above, then the reason and every missing fact>

    ## Assurance
    This proves only that the named mutants survived or died. A clean sweep is not assurance of test quality.
    Review: <independent: the groups and reviewers that reported | self-read (not independent): reason>
    <any other pass in this session with its reason; simulated or wrapper-composed records; importers that could not be enumerated>

    Next step: <from the Step 7 table>
    ```

    Done means every candidate has one verdict with its proof or its reason, and the caller checkout matches its
    snapshot or the difference is reported. Never drop a candidate silently.

## Setup and cleanup commands

Fill in every placeholder before you run, hand over, or report these. Keep host paths in single quotes, and write every
`'` inside one as `'\''`. A path from the branch goes only between the `//PATHSPECS` lines. Use `1`, `2`, and so on for
`<n>`, never a package or test name. Each block sets its own variables, because they may not survive from one command
call to the next.

Setup, once per run:

```bash
caller='<caller>'; mutant_root='<mutant-root>'; run_id='<run-id>'
run_dir="$mutant_root/$run_id"
mkdir -p -- "$run_dir/caller-snapshot-before" "$run_dir/caller-snapshot-after" || exit 1
git -C "$caller" rev-parse HEAD > "$run_dir/caller-snapshot-before/head" || exit 1
git -C "$caller" status --porcelain=v2 --untracked-files=all > "$run_dir/caller-snapshot-before/status" || exit 1
git -C "$caller" worktree list --porcelain > "$run_dir/caller-snapshot-before/worktrees" || exit 1
```

Setup, once per candidate:

```bash
caller='<caller>'; mutant_root='<mutant-root>'; run_id='<run-id>'
run_dir="$mutant_root/$run_id"; worktree="$mutant_root/$run_id-candidate-<n>"
git -C "$caller" worktree add --detach "$worktree" HEAD || exit 1
git -C "$caller" diff --binary HEAD > "$run_dir/tracked.diff" || exit 1
[ ! -s "$run_dir/tracked.diff" ] || git -C "$worktree" apply --binary < "$run_dir/tracked.diff" || exit 1
while IFS= read -r p; do
  case "$p" in
    '') ;;
    ./*) git -C "$caller" --literal-pathspecs ls-files --others --exclude-standard -z -- "$p" || exit 1 ;;
    *) printf 'scope path must start with ./: %s\n' "$p" >&2; exit 1 ;;
  esac
done > "$run_dir/untracked" <<'//PATHSPECS'
<scope-pathspecs, one per line, each starting with ./, no quotes>
//PATHSPECS
while IFS= read -r -d '' f; do
  [ -s "$caller/$f" ] && ! grep -Iq '' "$caller/$f" && continue   # non-text: not carried
  mkdir -p -- "$worktree/$(dirname -- "$f")" && cp -p -- "$caller/$f" "$worktree/$f" || exit 1
done < "$run_dir/untracked"
```

Cleanup, once per worktree that this run recorded:

```bash
caller='<caller>'; worktree='<recorded worktree path>'
git -C "$caller" worktree remove --force -- "$worktree"
```

Cleanup, once per run:

```bash
caller='<caller>'; mutant_root='<mutant-root>'; run_id='<run-id>'
run_dir="$mutant_root/$run_id"
git -C "$caller" rev-parse HEAD > "$run_dir/caller-snapshot-after/head"
git -C "$caller" status --porcelain=v2 --untracked-files=all > "$run_dir/caller-snapshot-after/status"
git -C "$caller" worktree list --porcelain > "$run_dir/caller-snapshot-after/worktrees"
for f in head status worktrees; do
  git diff --no-index -- "$run_dir/caller-snapshot-before/$f" "$run_dir/caller-snapshot-after/$f"
done
rm -rf -- '<mutant-root>/<run-id>'   # write out the exact path, never a variable
```
