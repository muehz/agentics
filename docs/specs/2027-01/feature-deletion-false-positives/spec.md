derived-from: [intent.md]

# Spec: stop refusing unrelated text as file deletion

- **Change:** The command guard stops refusing a command when `.env` or `.git` appears only in a part of it that the
  guard understands and that deletes nothing.
- **Why now:** Ordinary search, read and edit commands are refused, which interrupts agent sessions.
- **Out of scope:** No new refusals, and no change to other rules, to `del` or `erase` switch forms, or to PowerShell and
  `cmd` commands.
- **Ask:** Approve this elevated-tier spec, which changes what a safety guard allows, so that `decompose` can plan it.
- **Risk:** A mistake in an option list or a chain condition could let through a real deletion that is refused today.

## Problem Statement

Two text rules in `hooks/go/internal/commandguard/patterns.go` refuse a command when `rm`, `del` or `unlink` appears
ahead of `.env` or `.git`. The two words can sit in different commands, in an option name, in a search pattern or in a
here-document. The rules are skipped only when the guard can account for every part of the command
(`checkProtectedDeletionWithContext` in `destructive.go`), so one unrecognized part brings them back for all of it.

[intent.md](intent.md) holds the reproductions, the settled decisions and the constraints. The constraints that bind the
solution are: no blanket exception for a flag, a container runtime or a filename substring; uninspectable wrappers, child
commands, pipelines and embedded deletion stay refused; a real deletion refused today stays refused. Scope Decisions
records how the user applies that last one to programs the guard does not know.

## Solution

**At a glance**

- **Behavior:** the two rules disregard a `.env` or `.git` occurrence that sits in an understood part of a plain command
  chain.
- **Interfaces:** the guard's allow or refuse decision changes only toward allowing; findings and messages stay the same.
- **Files and modules:** `hooks/go/internal/commandguard`, its tests, adapter tests in `hooks/go/cmd/hook`,
  `hooks/go/domain-inventory.md` and `hooks/REFERENCE.md`.
- **Unchanged:** the existing whole-command proof, the parsed deletion checks, the secrets guard and every other rule.
- **Rejected shape:** requiring every part of the command to be understood.

### Terms

- **Part:** one simple command in a command line, with its redirections and here-document body.
- **Protected name:** the `.env` or `.git` text that the two rules look for.
- **Understood part:** a part whose command and options are on a closed list, so the guard knows the role of every
  argument, and no argument is a protected path being deleted, a program to run or text to execute.
- **Passes something onward:** the part writes a file, pipes into another part or sets a variable. Writing a file means
  `tee` or an output redirection, except to `/dev/null` or to another file descriptor. A `cd` or `pushd` into a
  protected path also passes it onward, because the working directory carries the path.

### Decision order

1. The existing whole-command proof runs first and is unchanged. When it succeeds, both rules are skipped, as today.
2. Otherwise, when every command-level condition below holds, the two rules disregard each protected name that sits in an
   understood part.
3. Every other protected name is judged as today. A name in a part that is not understood, or written over or changed
   into by a part, keeps today's checks for the whole command, because a removal elsewhere may have been refused for it.
   Names are read both as typed and after the shell joins their quoted pieces.

### Command-level conditions

| Condition | Keeps today's checks for the whole command |
| --- | --- |
| The command is a POSIX shell command that parses completely | PowerShell, `cmd`, a parse failure |
| It is a plain chain: parts joined by `;`, `&&`, `\|\|`, a new line or `\|` | Loops, `if`, `case`, `select`, `( )` and `{ }` groups, function definitions, `&`, command and process substitution, `exec` |
| No part changes what a later command name runs | A function, `alias`, `source`, `.`, `eval`, `trap`, `hash`, `enable`, an assignment to `PATH` |
| No part uses `$_` or `${_}` | Any such use |
| No variable assignment stands on its own | `x=1` before, between or after the parts |
| No part is a shell builtin that can list or re-evaluate shell state, and neither the command text, quoted or not, nor any word after quote removal holds `$BASH`, `${BASH`, `PS4=` or `PS4+=` | `declare`, `typeset`, `local`, `readonly`, `read`, `mapfile`, `readarray`, `getopts`, `let`, `wait`, `compgen`, `complete`, `compopt`, `history`, `fc`, `shopt`, `printf -v`, `test` or `[` with `-v`, `-R` or a `[` in a word; `set` beyond error-handling and tracing options; `export` and `unset` beyond plain names (an `export` value may not hold `[`); a bare `set`, `export` or `unset` |
| Every protected name sits in an understood part, and no part writes over or changes into a protected path | A name in an unknown part, `echo x > .env`, `cd .git` |
| No `cd` or `pushd` operand is a pattern, a variable or other text the guard cannot read | `cd "$dir"`, `cd .g*` |
| When a part that holds a protected name passes something onward, every part is understood | An unknown part anywhere in that case |
| No `del` or `erase` has a switch or a word the existing check cannot read as a plain path | `del` or `erase` with a leading `/` or `-`, or a non-literal word |

Text inside single quotes, or inside a here-document with a quoted delimiter, is data and not shell syntax. It does not
count as a substitution, a group or a keyword. The `BASH` and `PS4` condition reads quoted text too.

### Part-level conditions

- The part is understood.
- The part does not write over a protected path. An output redirect target or a `tee` operand whose path has a `.git`
  component, or whose basename is `.env` or begins `.env.`, keeps today's checks for the whole command.
- So does a `cd` operand that names a protected path.
- A part with an unknown option, a wrapper or an assignment is not understood.

Protected paths are compared as the existing deletion check compares them, in any letter case.

### Understood commands

Already understood by the existing proof, and unchanged there: `cat`, `tee`, `mkdir`, `cd`, `echo`, `printf`, `grep`,
`rg` with `--no-config`, `git grep` with its pager off, the `gh` data verbs, `ls` with its listing options, `docker run`
with `--rm` and `--mount` around such a child, and `rm`, `unlink`, `del` and `erase` whose operands are all readable and
unprotected. `del` and `erase` with switches are not understood.

Added for these two rules only, so that no other rule's exemption widens (option lists assumed, pending author
confirmation):

| Command | Understood |
| --- | --- |
| `head`, `tail` | `-n`, `-c`, `-q`, `-v`, and the `-<count>` form |
| `wc` | `-l`, `-w`, `-c`, `-m` |
| `stat` | `-c`, `--format`, `-L` |
| `git log` | `-n`, `-<count>`, `--oneline`, `--stat`, `--name-only`, `--name-status`, `--format`, `--pretty`, revisions and paths |
| `git status` | `-s`, `--short`, `--porcelain`, `-b`, `--branch`, paths |
| `grep` | Also `--include`, `--exclude`, `--exclude-dir` |
| `rg` without `--no-config` | Only its search pattern and `-g` or `--glob` values are disregarded, never the paths it searches, because an inherited configuration can run a preprocessor on those paths. It is not understood when any part of the command writes a file, because that preprocessor would run on a file the same command wrote |
| `docker run` | Also `-v` and `--volume` when the value ends `:ro` (assumed, pending author confirmation); for this check the child after the image must be a read-only understood command, with `--mount` as with `-v`: `ls`, `git status`, `git log`, `head`, `tail`, `wc`, `stat`, `cat`, `grep` or `rg --no-config` |

Short flags may be joined, as in `-rn`.

`git` accepts only `--no-pager` and `-P` ahead of `log` or `status`. Because git can hand its output to a program, a
`git log` or `git status` outside a container counts as understood only when every part of the command is on these lists
with accepted options, no part writes a file and the tool call sets no non-empty `GIT_PAGER` or `PAGER`. Several such
parts qualify together. A container child is not held to this. No added command accepts an option that runs a program or
writes a file.

### Documentation

`hooks/REFERENCE.md` describes the deletion checks as never inferring deletion from unrelated flags, commit-message
filenames or later search patterns. That paragraph is rewritten to state when a protected name is disregarded and that
anything else, including a commit message, is judged by the text rules.

## Success Criteria

1. Each of the six commands under Problem in `intent.md` passes on all four provider adapters.
2. `rm alpha.tmp; grep -n version --exclude-dir=.git catalog/alpha.go; npm test` passes on all four.
3. Each newly allowed form is refused in its protected variant on all four:

| Allowed | Refused beside it |
| --- | --- |
| `grep --exclude-dir=.git` after `rm` | `rm catalog/.env; grep -n version --exclude-dir=.git catalog/alpha.go` |
| `rg` pattern naming `unlink` and `process\.env` | `rg --pre="rm .git/config" pattern source.txt` |
| `cat >>` here-document into a source file | The same command writing to `catalog/.env` |
| `docker run` with a `:ro` mount and `git status` | The same without `:ro`, and with the child `sh -c "git status"` |
| `head -n 1 .git/HEAD` after `rm` | `rm alpha.tmp; head -n 1 .git/HEAD \| remover` |
| `git log -1 -- .env` after `rm` | `rm alpha.tmp; git log --output=.git/config -1 -- .env` |

4. Each command-level and part-level condition has a refused case on all four:
    - plain chain: `rm alpha.tmp; for i in 1; do echo .env; done | remover`
    - changed command name: `rm alpha.tmp; alias grep=remover; grep -n x --exclude-dir=.git catalog/alpha.go`
    - `$_`: `rm alpha.tmp; ls .env; remover "$_"`
    - onward: `rm alpha.tmp; ls .env | remover`
    - `cd`: `rm alpha.tmp; cd .git && remover config`
    - git with an unknown part: `rm alpha.tmp; git log -1 -- .env; remover`
    - git with a written file: `rm alpha.tmp; echo x > notes.txt; git log -1 -- .env`
    - `del` switches: `del /q alpha.tmp; head -n 1 .git/HEAD`
    - container child: a `docker run` whose child writes, in a chain that also holds `head`
    - writing over: `rm alpha.tmp; echo x > .env`
    - unknown part holding the name: `rm alpha.tmp; remover .env`
    - shell state: `rm alpha.tmp; ls .env; declare -p _ | remover`
    - command text in a variable: `rm alpha.tmp; ls .env; remover "$BASH_EXECUTION_STRING"`
    - trace prompt spelled in pieces: `rm alpha.tmp; export P''S4='$(remover "$_")'; set -x; ls .env; true`
    - entered protected directory: `cd .git; rm config; grep -n x --exclude-dir=.git objects`
    - unreadable directory: `cd .g*; rm config; grep -n x --exclude-dir=.git objects`
    - unknown part given the name: `remover .git; rm alpha.tmp; grep -n x --exclude-dir=.git objects`
    - `rg` beside a written file: `rm alpha.tmp; echo x > notes.txt; rg -n 'process\.env' catalog`
5. `rm catalog/.env`, alone and after another command, is refused.
6. Every existing command guard and adapter test keeps its expected result, so no command allowed today is refused and
   no refused control in those tests is allowed.
7. Each new allowed case fails when the change is reverted. Each new refused case fails when the condition it covers is
   removed, as `CONTRIBUTING.md` requires for negative tests.
8. The guard does the added work only when the command text holds `.env` or `.git`, and `make -C hooks/go bench` shows no
   latency regression against the baseline (assumed target, pending author confirmation).

## Verification

**End to end:** pipe a `claude-code pre-tool` payload carrying `rm alpha.tmp; grep -n version --exclude-dir=.git
catalog/alpha.go` into the built hook and see no refusal, then send `rm catalog/.env` the same way and see the `.env`
deletion finding. The payload is only text, so nothing is deleted.

Test seams:

- **Command guard table tests** (`recordCase` and `assertCaseSemantics`, as `TestProtectedDeletionPrecision` uses them):
  the allowed forms, their controls and every condition.
- **Adapter tests** in `hooks/go/cmd/hook` (a loop over `surface.All()` with `hosttest.Stdin`, as
  `TestSearchPatternProviderRegression` does): success criteria 1 to 5 on all four adapters.

A good test sends a command through the hook and asserts the decision and the finding category, not an internal proof
value. The `cmd/hook` tests are skipped on native Windows, so they run on Linux or macOS.

## Scope Decisions

- **Written by:** `spec` v3.19.0
- **Spec review:** 2027-01-01, 3 findings, 3 resolved, 0 presented, rev 1, run 2
- Only the part that names `.env` or `.git` must be understood; other parts may be anything, within the conditions above.
- Rejected: every part of the command must be understood. It clears the six reproductions but almost no longer chain,
  because one unrelated command brings the rules back.
- Rejected: treating a written file as data unless a later part names it. Code can be written and then run without being
  named, which would allow a deletion that is refused today.
- The container-mount form is allowed on the terms the guard already applies to `docker run --mount` with an `ls` child:
  the child must be a listed read-only command. A `:ro` suffix is also required for `-v`.
- A command that holds `del` or `erase` with switches keeps today's checks as a whole.
- A `cd` into `.git` or `.env` is never disregarded.
- Outside a container, `git log` and `git status` are understood only beside other listed parts, with no written file and
  no pager set on the tool call. Rejected: requiring
  `--no-pager`, which would keep `git log -1 -- .env` refused. A pager set in configuration outside the command stays
  outside the guard's inspection, as `hooks/REFERENCE.md` records for inherited git configuration.
- Accepted by the user (2027-01-01): the intent's "cannot tell what will run" applies to the part that names the path.
  These rules therefore stop refusing, by accident, an unknown program elsewhere in the command that deletes a path it
  was never given.
- PowerShell and `cmd` commands keep today's checks (assumed, pending author confirmation).
- Threat-model mitigation (accepted 2027-01-01): the looser check applies only to a plain chain; loops, conditionals,
  groups, substitutions and `exec` keep today's checks. (`threat-model --composed`)
- Threat-model mitigation (accepted 2027-01-01): a function, `alias`, `source`, `eval`, `trap` or `PATH` assignment
  keeps today's checks. (`threat-model --composed`)
- Threat-model mitigation (accepted 2027-01-01): an unknown command that uses `$_` keeps today's checks.
  (`threat-model --composed`)
- Threat-model mitigation (accepted 2027-01-01): writing over `.env` or anything in `.git` is never treated as harmless
  by the new check. (`threat-model --composed`)
- **Challenge record:**
    1. `spec.md`, solution: how `del` and `erase` forms that keep the raw checks are treated.
    2. 2027-01-01, 1 round asked and answered, Q2.
    3. Q2, leave them as they are: user accepted the recommendation.
    4. none
    5. none

## Policy Conflicts

n/a: no policy skills declared

## Out of Scope

- New refusals or new detection (intent).
- The refusal causes tracked in #432 to #436 (intent).
- `del` and `erase` with switches (user decision).
- Adding commands that write, such as `git commit`, to the understood list (assumed, pending author confirmation).
- Reading `.env` content, which the secrets guard judges and this change does not touch.

## Further Notes

- A command that writes a file mentioning `.env` or `.git` and runs it in the same command stays refused. A rough count
  over past refusals on one machine showed this is a common shape. Writing the file with an edit tool first avoids it.
- Follow-up candidate: a commit message naming `.env` after an unrelated `rm` is still refused.
- The second review run covered clarity and consistency only, because the reviewer declined to search for bypasses. The
  fixes from the first run have the author's own bypass check and no independent one.
