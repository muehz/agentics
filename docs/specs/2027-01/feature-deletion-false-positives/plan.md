---
derived-from: [spec.md]
---

# Stop refusing unrelated text as file deletion: implementation plan

> **For execution:** Use the `execute` skill. It implements tasks one at a time and parallelizes verified-independent
> groups.

**Goal:** The command guard allows a command when `.env` or `.git` appears only in an understood part of a plain chain,
and keeps refusing every case the spec keeps refused.

**Why now:** Ordinary search, read and edit commands are refused, which interrupts agent sessions (#431).

**Biggest risk:** A gap in the new check lets through a deletion that is refused today; each condition has a refused case
that must fail when the condition is removed, and every looser-behaviour task gets a separate review.

**Size:** 9 tasks (7 outcome, 2 support) in 9 parallel groups, with the skeleton path task-1 to task-7.

**Outcome proof:**
`go test -C hooks/go ./internal/commandguard ./cmd/hook -run 'TestProtectedName|TestPlainProtectedChain' -count=1 -v` on
Linux or macOS ends `ok` for both packages, with the six reproductions allowed and their protected variants refused on
all four provider adapters.

**Skeleton path:** task-1, task-2, task-3, task-4, task-5, task-6, task-7.

**Dispatch surface:** Claude Code.

**Scope:**

- **In scope:** the two `.env` and `.git` text rules in `hooks/go/internal/commandguard`, their tests, adapter tests and
  `hooks/REFERENCE.md`.
- **Out of scope:** new refusals, other rules, `del` and `erase` switches, PowerShell and `cmd`, #432 to #436.
- **Non-negotiables:** the existing whole-command proof and parsed deletion checks stay unchanged, and the new check only
  ever removes a finding of those two rules.

## Task index

| ID     | Task                                           | Role    | Tier     | Target model | Effort | Dependencies   | Parallel group |
| ------ | ---------------------------------------------- | ------- | -------- | ------------ | ------ | -------------- | -------------- |
| task-1 | Plain-chain check                              | outcome | Deep     | opus         | medium | none           | A              |
| task-2 | Disregard names in already-understood parts    | outcome | Deep     | opus         | medium | task-1         | B              |
| task-3 | Here-document bodies                           | outcome | Standard | sonnet       | medium | task-2         | C              |
| task-4 | Read commands and `rg` without `--no-config`   | outcome | Standard | sonnet       | medium | task-3         | D              |
| task-5 | `git log` and `git status`                     | outcome | Standard | sonnet       | medium | task-4         | E              |
| task-6 | `docker run` with a read-only mount            | outcome | Standard | sonnet       | medium | task-5         | F              |
| task-7 | Adapter regression tests                       | outcome | Standard | sonnet       | medium | task-6         | G              |
| task-8 | Rewrite the reference paragraph                | support | Standard | sonnet       | medium | task-7         | H              |
| task-9 | Rebuild the manifest and run the full checks   | support | Light    | haiku        | high   | task-8         | I              |

---

## Provenance

- **Challenged:** yes 2027-01-01
- **Result:** pass
- **Coverage:** 8 items, 0 uncovered, 0 partial, 1 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.2
- **Validated:** 2027-01-01, rows 1-10 all run
- **Plan review:** REVISE — 2 critical, 1 important, 5 minor, 3 informational, rev 1, run 1
- **Review scope:** every task, the delivery order and the Outcome proof
- **Review correction:** Critical, task-2 step 1: a row in the refused list could not fail first as written. Replaced;
  the new row is refused by the hook built from `main` (exit 2).
- **Review correction:** Critical, task-2 step 1: the comment row had the same defect. Replaced; the new row is refused
  by the same hook (exit 2).
- **Review correction:** Important, task-8: a support task could run before the skeleton path completed. It now depends
  on task-7 in its own group; the index, graph, groups table, task-9 and Size match.
- **Proportionality:** pass — skeleton `task-1`→`task-7`, 6 tasks ahead of it (0 support); 7 outcome / 2 support
  tasks; signals fired: none

</details>

## Plan challenge

**Challenge record:**

1. `plan.md`: delivery boundaries, dependency graph, Outcome proof, verification gaps and proportionality.
2. 2027-01-01, 0 rounds asked.
3. Adapter tests and the latency check run on Linux, because native Windows skips or quarantines `cmd/hook` tests
   (`CONTRIBUTING.md`). Text ahead of a part that is not understood is accepted, so wrapped commands elsewhere in a
   chain do not bring the refusal back (`spec.md` Scope Decisions, first entry).
4. none
5. Splitting task-2 further was set aside: the looser behaviour and the conditions that bound it must land together.

## Approaches considered

**Architecture:** A second, narrower check runs only when the existing whole-command proof fails and the command text
holds `.env` or `.git`. It parses the typed command, decides which parts are understood, alters the letter after the dot of each
disregarded name in a copy of the command, and skips a rule only when that copy no longer matches it. A rule that still
matches is evaluated on the original text, so findings and messages do not change.

**Tech Stack:** Go, the `shellwords` parser and heredoc scanner, the `argv` option grammars.

**Existing tools checked:** one new validator, the plain-chain check, explained below. The parser (`shellwords.Parse`, `shellwords.ScanHeredocs`), the option scanner
(`decodeDataScan`) and the per-command proof (`inertDataInvocationWithCache`) are reused.

Rejected: widening the existing whole-command proof, because it also grants other rules' exemptions. Rejected: replacing
the two text rules with parsed-operand checks, because they also catch deletion text embedded in other programs'
arguments. The plain-chain check is new logic: `fullInertInvocationProof` was checked and refuses far more than a chain
needs (any `$(` or `#` anywhere). The parsed invocations also drop some loop and conditional keywords from their words,
so the check reads each part's raw text and the command's own characters as well.

## Dependency Graph

```text
task-1 -> task-2 -> task-3 -> task-4 -> task-5 -> task-6 -> task-7 -> task-8 -> task-9
```

## Parallel Groups

| Group | Tasks          | Can run concurrently because...                    |
| ----- | -------------- | -------------------------------------------------- |
| A     | task-1         | Single task                                        |
| B     | task-2         | Uses the task-1 check                              |
| C     | task-3         | Shares files with task-2                           |
| D     | task-4         | Shares files with task-3                           |
| E     | task-5         | Shares files with task-4                           |
| F     | task-6         | Shares files with task-5                           |
| G | task-7 | Single task |
| H | task-8 | Documents the finished and tested behaviour |
| I | task-9 | Needs the final source for the manifest and checks |

A failed task blocks every task after it.

## Risk Notes

| Risk                                                                        | Impact | Mitigation                                                                                                  |
| --------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------- |
| A shell construct the chain check misses lets a real deletion through       | H      | Unaccounted text keeps today's checks (task-2). Revert the change |
| A masked span lands on the wrong bytes                                      | H      | Same rule, plus a rule is skipped only when the masked copy stops matching                           |
| An option on an added list runs a program or writes a file                  | H      | Closed lists copied from the spec; an unknown option means not understood; separate review per task         |
| `cmd/hook` tests are skipped on native Windows, so a failure stays unseen   | M      | task-7 and task-9 run them on Linux (WSL on this machine, or CI)                                            |
| Open pull request #430 also edits `hooks/REFERENCE.md` and the build record | L      | Whichever lands second merges `main` and reruns `make -C hooks/go build-all`                                |

## Divergences

- task-4, 2027-01-01, from packet review: `rg` without `--no-config` is not treated as understood when any part of the
  command writes a file. `spec.md` `Understood commands` lists it without that condition. The change only keeps today's
  checks in more cases: an inherited `rg` configuration can name a preprocessor, which would run on a file the same
  command wrote. Reconciled: 2027-01-01.
- task-9, 2027-01-01, from the full Linux test run: `hooks/go/domain-inventory.md` also changes. The contract test
  requires a row for every new struct field. `npm run plugin:validate` ran with the pinned Go first on `PATH`, because the
  machine-wide Go is newer than the pin and one staging test forbids switching toolchains. Reconciled: 2027-01-01.
- task-2, 2027-01-01, from gate review: a part holding a name also passes it onward when it enters a protected path with
  `cd` or `pushd`, because the working directory carries the path as a variable does. Reconciled: 2027-01-01.
- task-2, 2027-01-01, from gate review: a part that is not understood keeps today's checks for the whole command when it
  is a shell builtin that can list or re-evaluate shell state, and so does a `BASH` variable or an assignment to `PS4`. A
  later program could otherwise obtain a disregarded name without being given it. `spec.md` lists only `$_`. The harmless
  forms of `set`, `export`, `unset`, `test`, `[` and `printf` are exempt. Reconciled: 2027-01-01.
- task-2, 2027-01-01, from gate review: `shopt` joins those builtins, a variable assignment on its own keeps today's
  checks, and joined short flags are accepted. Reconciled: 2027-01-01.

## Documentation impact

| Doc                | Affected by | Change needed                                                   |
| ------------------ | ----------- | --------------------------------------------------------------- |
| hooks/REFERENCE.md | task-8      | Say when a protected name is disregarded and what stays refused |

---

## Tasks

### Task 1: Plain-chain check

- [x] Complete task-1

**ID:** task-1 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes —
decides which commands may use a looser safety check **Covers:** `spec.md Success Criteria 4`,
`spec.md Success Criteria 7`

**Target model:** opus

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/commandguard/protected_chain.go`
- Test: `hooks/go/internal/commandguard/protected_chain_test.go`

**Acceptance Criteria:**

- `plainProtectedChain(command)` returns true only when every command-level condition in `spec.md`
  `Command-level conditions` holds, apart from the onward condition, which task-2 judges per part.
- It parses the typed command itself with `shellwords.Parse(command, shellwords.POSIX)`, never `ParseScripts`, which
  replaces a readable `source` with the script's commands.
- It returns false unless there is at least one invocation and every invocation has the POSIX dialect.
- It returns true for each of the six reproductions in `intent.md`, for a chain using `;`, `&&`, `||`, a new line and
  `|`, and when `$(`, parentheses, braces or keywords appear only inside single quotes or a quoted here-document.
- It returns false for each refused form listed in step 1.
- `go test -C hooks/go ./internal/commandguard -run TestPlainProtectedChain -count=1` prints `ok`.

**Steps:**

<details>
<summary>Steps 1-4: table test, red run, chain check, green run</summary>

**Step 1: Write the failing test**

`TestPlainProtectedChain`, one row per command, expected false for:

- `for`, `while`, `until`, `if`, `case`, `select`, `coproc`, `!`, `[[`, `time`, `|&`
- `( )` groups, `f() { :; }`, `function f`, and `{` or `}` starting an unquoted word, as in `{ x=1; ls .env; } | remover`,
  `{ x=1; echo .env; } > out` and `{ >a; ls .env; } | remover`
- `&`
- `$( )`, backticks, `<( )`, `>( )`, also inside double quotes and inside an unquoted here-document body
- every `${` other than `${name}`, where the name is an identifier other than `_`, outside single quotes and in an unquoted
  here-document body: `${ cmd; }`, `${| cmd; }`, `${x:-a; ls}`, `${x@P}`, `${!v}`, `${_##*/}`
- `declare`, `typeset` or `local` with an `n` option, such as `declare -n r=_`
- an operand with a non-literal or actively expanded word on `export`, `declare`, `typeset`, `local`, `readonly`, `read`,
  `printf -v`, `mapfile`, `readarray`, `getopts`, `unset` or `let`, such as `export "$n"=x` and `export P{ATH,X}=x`
- a `<<<` here-string
- escapes that must not open or close a quote: `echo \'$(ls)\'`, `echo \"$(ls)\"`, `echo $'\'' $(ls) ''`
- `exec`, `eval`, `source`, `.`, `alias`, `trap`, `hash`, `enable`, `builtin alias x=y`, `command eval ls`, and a head
  word that is not literal or is actively expanded, such as `$tool .env` and `e{val,cho} x`
- `PATH=x cmd`, `PATH=x`, `PATH+=x`, `PATH[0]=x`, `export PATH=x`, `read PATH`, `read -aPATH`, `read -raPATH`,
  `printf -vPATH x`, `BASH_ALIASES[grep]=remover`, `BASH_CMDS[ls]=remover`
- `$_` and `${_}` outside single quotes, also in an unquoted here-document body
- `del /q x`, `erase -f x`, `DEL /q x`, `del "$x"`, `del *.tmp`, `del {a,b}`, bare `del`
- `pwsh -Command 'ls'`, an empty command
- a backslash-newline, with and without a carriage return; an unterminated quote or here-document

Expected true also for a backslash-newline inside a quoted here-document body.

**Step 2: Run test to verify it fails**

Run: `go test -C hooks/go ./internal/commandguard -run TestPlainProtectedChain -count=1` Expected: FAIL,
`undefined: plainProtectedChain`

**Step 3: Write minimal implementation**

Read here-documents with `shellwords.ScanHeredocs` (`hooks/go/internal/shellwords/heredoc_view.go:37-75`). Then check
characters, then parts.

```pseudocode
if the here-document scan is not Complete or not Reliable: false
for each body: if unquoted and holds "$(", a backtick, "$_", or a "${" that is not a plain "${name}": false
blank each body
if the blanked command has a backslash-newline, with or without a carriage return: false
walk the blanked text, tracking single, double and $'...' quotes, and skipping comments that start a word:
    an escaped character, outside quotes, in double quotes or in $'...', is never a quote or part of an operator
    unquoted or double-quoted "$(", backtick, "$_" before a non-identifier character, or a "${" that is not
        "${name}" with an identifier name other than "_": false
    unquoted "(" or ")": false
    unquoted "{" or "}" that starts a word: false
    unquoted "&" not in "&&", ">&", "<&" or "&>": false
parsed = shellwords.Parse(command, POSIX); if it fails, is empty, or an invocation is not POSIX: false
for each invocation:
    not Inspectable or not Complete, FuncDef, or Before is Group, Substitution or Background: false
    first word of Raw is a reserved word (for while until if then else elif fi do done case esac
        select function coproc time ! [[ { }): false
    head word is not literal or has active expansion, or the head or a wrapper is builtin exec eval source .
        alias trap hash enable time: false
    head is declare, typeset or local and an option holds "n": false
    head assigns variables (export declare typeset local readonly read mapfile readarray getopts unset let, or printf
        with -v) and a word is non-literal or has active expansion: false
    head, lowercased, is del or erase, and it has no operand, or an operand is empty, non-literal, has active
        expansion (hasActiveDataExpansion), or starts with "/" or "-": false
any word, invocation assignment or bare assignment that names PATH (PATH, PATH=, PATH+=, PATH[, =PATH, or a short
    option cluster ending in PATH) or starts with BASH_ALIASES or BASH_CMDS: false
true
```

**Step 4: Run test to verify it passes**

Run: `go test -C hooks/go ./internal/commandguard -run TestPlainProtectedChain -count=1` Expected: `ok`

</details>

### Task 2: Disregard names in already-understood parts

- [x] Complete task-2

**ID:** task-2 **Dependencies:** task-1 **Parallel group:** B **Tier:** Deep **Role:** outcome **Packet review:** yes —
first change to what the guard allows **Covers:** `spec.md Success Criteria 1`, `spec.md Success Criteria 2`,
`spec.md Success Criteria 3`, `spec.md Success Criteria 4`, `spec.md Success Criteria 5`,
`spec.md Success Criteria 6`, `spec.md Success Criteria 7`, `spec.md Success Criteria 8` **Reproduction:**
`rm alpha.tmp; grep -n version --exclude-dir=.git catalog/alpha.go` is refused with `destructive_file_ops`

**Target model:** opus

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/commandguard/protected_parts.go`
- Modify: `hooks/go/internal/commandguard/commandguard.go` (lines 293-301)
- Modify: `hooks/go/internal/commandguard/fallback_patterns.go` (lines 119-203)
- Test: `hooks/go/internal/commandguard/protected_names_test.go`
- Modify: `hooks/go/internal/commandguard/fallback_patterns_test.go` (lines 114 and 122, the new argument)

**Acceptance Criteria:**

- The reproduction, and the same command followed by `; npm test`, pass.
- The new check runs only when the existing proof failed, `hasFoldedEnvOrGit(fields.command)` holds, the tool call has
  the Bash data dialect (`bashDataDialect`), and `plainProtectedChain` returns true.
- Parts are understood as `spec.md` `Understood commands` lists for the existing proof, plus `grep` with `--include`,
  `--exclude` and `--exclude-dir`, without changing `inertGrepGrammar` or any other rule's exemption. A `docker run`
  child is limited here to `ls`, `cat`, `grep` and `rg --no-config`; task-6 extends the list.
- In an understood part every word and every redirect target is literal and has no active expansion
  (`hasActiveDataExpansion`), and the first source word of the part is `Words[0]`.
- Apart from white space, `;`, `&&`, `||`, `|`, new lines, comments and here-document bodies, every character of the
  command sits in a located part, or directly before a part that is not understood (such as `timeout 60` ahead of its
  command); otherwise nothing is disregarded.
- A part that writes over a protected path, and a `cd` operand naming one, are never disregarded.
- When a part holding a protected name pipes out or writes a file, and any part is not understood, nothing is
  disregarded.
- Masking changes no word boundary and removes no byte: the dot stays and the letter after it is replaced.
- Script texts are still matched against both rules, proven by a direct `scanThreatPatternBankTexts` test with a
  non-zero mask.
- Each refused case in step 1 fails when the condition it covers is disabled, and the task report records that failure.
  Controls are exempt: the `rm catalog/.env` rows and the `for ...; do echo .env` row. The assignment row is recorded
  with the assignment and first-source-word conditions both disabled, and the wrapper row with the wrapper and
  unaccounted-text conditions both disabled. The `Then` and `-x` rows need the plain-chain condition disabled as well.
- `go test -C hooks/go ./internal/commandguard -count=1` prints `ok` with no existing expectation changed.

**Steps:**

<details>
<summary>Steps 1-4: allowed and refused table, red run, part check, green run</summary>

**Step 1: Write the failing test**

`TestProtectedNameDisregard` in the shape of `TestProtectedDeletionPrecision`
(`hooks/go/internal/commandguard/destructive_test.go:321-394`). Allowed: the reproduction; the same with `; npm test`;
`rm alpha.tmp; grep -rn x --include='*.env' catalog 2>/dev/null`;
`rm alpha.tmp; timeout 60 npm test; grep -n x --exclude-dir=.git catalog/alpha.go`. Refused with `destructive_file_ops`:

- `rm catalog/.env; grep -n version --exclude-dir=.git catalog/alpha.go`, and `rm catalog/.env` alone and after `ls`
- `rm alpha.tmp; for i in 1; do echo .env; done | remover`, and the row that proves the plain-chain condition,
  `rm alpha.tmp; for i in 1; do true; echo .env; done | remover`
- `rm alpha.tmp; alias grep=remover; grep -n x --exclude-dir=.git catalog/alpha.go`
- `rm alpha.tmp; ls .env; remover "$_"`
- `rm alpha.tmp; ls .env | remover`
- `rm alpha.tmp; cd .git && remover config`
- `rm alpha.tmp; echo x > .env` and `rm alpha.tmp; echo x | tee .git/config 2>/dev/null`
- `rm alpha.tmp; remover .env`
- `rm alpha.tmp; ls .env > list.txt; remover list.txt`
- `rm alpha.tmp; npm test; grep -n x catalog # keep .env`
- `rm alpha.tmp; echo x | tee ./{.env,y}`, `rm alpha.tmp; echo x | tee "${D}.env"` and
  `rm alpha.tmp; echo x > "${D}.env"`, the last covering redirect targets
- `rm alpha.tmp; npm test; Then cat .env`
- `ls rm.git; remover .env`
- `rm alpha.tmp; npm test; docker run --rm --mount type=bind,source=/srv/.git,target=/x alpine mkdir out`
- an unknown option (`rm alpha.tmp; ls --bogus .env`), an assignment (`rm alpha.tmp; X=1 ls .env`), a wrapper
  (`rm alpha.tmp; nice ls .env`), unaccounted text (`rm alpha.tmp; npm test; ls .env | -x`), and `rm alpha.tmp; ls .env` sent as a
  PowerShell tool call

**Step 2: Run test to verify it fails**

Run: `go test -C hooks/go ./internal/commandguard -run TestProtectedNameDisregard -count=1` Expected: FAIL, the allowed
cases are denied and every refused case already passes

**Step 3: Write minimal implementation**

Add `disregardedProtectedRows(fields)` returning a bit mask of the two rows (`bankEnvDeletion`, `bankGitDirDeletion`).
Call it in `commandguard.go` only when `needProtectedComplete` is true and `protectedDeletionComplete` is false. Pass the
mask to `scanThreatPatternBankTexts`, which then skips those rows for `texts` but not for `scripts`.

Understood parts reuse `inertDataInvocationWithCache` (`safe_data.go:569-652`), `isInertLsArgs` and the `docker run`
`--rm`/`--mount` shape (`destructive.go:203-277`) and the `rm` operand proof (`destructive.go:95-122`), with the
protected test taken from `reportProtectedDeletion` (`destructive.go:125-139`). A part is not understood with a wrapper,
an assignment, a parent, an unreadable or non-literal redirect target, or an unknown option. A part writes a file when
`tee` is its command or it has an entry in `OutputRedirects` other than `/dev/null`. A top-level pipe shows as
`PipelineOutputEdge` or the next part's `Before == Pipe`, not `PipelineOutput`. Pass `inertDataInvocationWithCache` no
cache built from another parse.

```pseudocode
if not plainProtectedChain(command): return 0
parsed = shellwords.Parse(command, POSIX)
locate each top-level invocation in order; if one is missing, or text is unaccounted for: return 0
classify each part: understood, holds a name, writes a file, pipes out, writes over a protected path
if a part that holds a name writes or pipes out, and any part is not understood: return 0
spans = word spans (wordSpans) of understood parts that do not write over a protected path, and each of their
        redirect targets that can be located in the part's raw text, minus a cd operand naming a protected path
masked = command with the letter after the "." of each ".env" or ".git" inside a span replaced by "_"
texts = tool name + " " + encodeCompactCommand(masked), plus its joinScanContinuations form
return the rows whose pattern matches none of texts
```

**Step 4: Run test to verify it passes**

Run: `go test -C hooks/go ./internal/commandguard -count=1` Expected: `ok`

</details>

### Task 3: Here-document bodies

- [x] Complete task-3

**ID:** task-3 **Dependencies:** task-2 **Parallel group:** C **Tier:** Standard **Role:** outcome **Packet review:** yes
— decides when body text is data **Covers:** `spec.md Success Criteria 1`, `spec.md Success Criteria 3`,
`spec.md Success Criteria 7` **Reproduction:** `rm alpha.tmp && cat >> catalog/alpha.go <<'END'`, a body line holding
`process.env.NAME`, then `END`, is refused

**Target model:** sonnet

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/commandguard/protected_parts.go`
- Test: `hooks/go/internal/commandguard/protected_names_test.go`

**Acceptance Criteria:**

- The reproduction passes.
- A body is disregarded only when it is terminated, every part on its introducing line is understood and writes over no
  protected path, and one of them has a `<<` or `<<-` redirect.
- A body counts as held by those parts for the onward condition.
- The same command writing to `catalog/.env` is refused, as is a body piped or fed to an unknown program.
- A body written to a file or piped, followed by a part that is not understood, is refused, and those two cases fail
  when the onward condition is disabled for bodies.
- `<<-` bodies and unquoted bodies without expansion are allowed.
- `go test -C hooks/go ./internal/commandguard -count=1` prints `ok`.

**Steps:**

<details>
<summary>Steps 1-4: heredoc cases, red run, body spans, green run</summary>

**Step 1: Write the failing test**

Add to `TestProtectedNameDisregard`: the reproduction allowed, and the same with `<<-` and with an unquoted delimiter.
Refused: the same with target `catalog/.env`; `rm alpha.tmp; remover <<'END'` with a body naming `.env`;
`rm alpha.tmp; cat <<'END' | remover` with that body; `rm alpha.tmp; cat > run.sh <<'END'` with that body and
`remover run.sh` on the line after `END`; and `rm alpha.tmp; cat <<'END' |` with that body, `END`, then `remover`.

**Step 2: Run test to verify it fails**

Run: `go test -C hooks/go ./internal/commandguard -run TestProtectedNameDisregard -count=1` Expected: FAIL, the allowed
cases are denied

**Step 3: Write minimal implementation**

Take `BodyStart`, `BodyEnd`, `IntroLine`, `Terminated` from `shellwords.ScanHeredocs`. Locate parts in the command with
the bodies blanked at equal length. Match a body to the parts whose located span overlaps its introducing line, and add
the body to their holds-a-name test and to the spans. A part pipes out when it has an output edge or the next part's
`Before` is `Pipe`.

**Step 4: Run test to verify it passes**

Run: `go test -C hooks/go ./internal/commandguard -count=1` Expected: `ok`

</details>

### Task 4: Read commands and `rg` without `--no-config`

- [x] Complete task-4

**ID:** task-4 **Dependencies:** task-3 **Parallel group:** D **Tier:** Standard **Role:** outcome **Packet review:** yes
— new option lists that the guard trusts **Covers:** `spec.md Success Criteria 1`, `spec.md Success Criteria 3`,
`spec.md Success Criteria 4`, `spec.md Success Criteria 7` **Reproduction:**
`rg -n 'unlink|mkdir|process\.env' catalog -g '*.go'` and `rm alpha.tmp; head -n 1 .git/HEAD` are refused

**Target model:** sonnet

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/commandguard/protected_parts.go`
- Test: `hooks/go/internal/commandguard/protected_names_test.go`

**Acceptance Criteria:**

- `head`, `tail`, `wc` and `stat` are understood with exactly the options in `spec.md` `Understood commands`; any other
  option or attached value makes the part not understood. The first word is exactly `head`, `tail`, `wc`, `stat` or
  `rg`, and a lone `-` is an operand.
- `rg` without `--no-config` is understood with the existing `rg` option grammar, and only its pattern and `-g` or
  `--glob` values are disregarded, never a searched path, a `-f` file or a redirect target.
- `rg` without `--no-config` is not understood when any part of the command writes a file, decided before the onward
  condition runs. A here-document body on its introducing line is never disregarded.
- Both reproductions pass.
- Each refused case in step 1 fails when the condition it covers is disabled, and the task report records that failure.
  The `rg --pre` row is a control: two conditions refuse it.
- `go test -C hooks/go ./internal/commandguard -count=1` prints `ok`.

**Steps:**

<details>
<summary>Steps 1-4: command cases, red run, option tables, green run</summary>

**Step 1: Write the failing test**

Add both reproductions as allowed, plus `rm alpha.tmp; tail -5 .git/HEAD`, `rm alpha.tmp; wc -lc .git/HEAD`,
`rm alpha.tmp; stat -c %s .env` and `rm alpha.tmp; rg 'process\.env' catalog | head -5`. Refused:

- `rm alpha.tmp; head -n 1 .git/HEAD | remover` and `del /q alpha.tmp; head -n 1 .git/HEAD`
- `rg --pre="rm .git/config" pattern source.txt` and `rm alpha.tmp; rg pattern .env`
- `rm alpha.tmp; head --bytes-unknown .git/HEAD`, `rm alpha.tmp; tail -f .git/HEAD`,
  `rm alpha.tmp; wc --files0-from=.env`, `rm alpha.tmp; ./head .git/HEAD`
- `rm alpha.tmp; rg - .env`, `rm alpha.tmp; rg -e x .env`, `rm alpha.tmp; rg .env -e x`,
  `rm alpha.tmp; rg -f .env catalog`, `rm alpha.tmp; rg x < .env`
- `rm alpha.tmp; cat > run.sh <<'END'` with a body naming `.env`, then `rg label catalog` on the line after `END`

**Step 2: Run test to verify it fails**

Run: `go test -C hooks/go ./internal/commandguard -run TestProtectedNameDisregard -count=1` Expected: FAIL, the allowed
cases are denied

**Step 3: Write minimal implementation**

Write one small closed option reader for these commands: flags (clusterable), value options (next word, `--name=value`,
or `-n` followed by digits), and `-<count>` where listed. Every word must be literal with no active expansion
(`hasActiveDataExpansion`). For `rg`, validate with `decodeDataScan` and `inertRGGrammar`, then read argument roles from
the same grammar to pick the spans: with `-e`, `--regexp`, `-f` or `--file` anywhere before `--`, every operand is a
path; otherwise the first operand is the pattern.

**Step 4: Run test to verify it passes**

Run: `go test -C hooks/go ./internal/commandguard -count=1` Expected: `ok`

</details>

### Task 5: `git log` and `git status`

- [x] Complete task-5

**ID:** task-5 **Dependencies:** task-4 **Parallel group:** E **Tier:** Standard **Role:** outcome **Packet review:** yes
— git can hand output to a pager **Covers:** `spec.md Success Criteria 1`, `spec.md Success Criteria 3`,
`spec.md Success Criteria 4`, `spec.md Success Criteria 7` **Reproduction:** `rm alpha.tmp; git log -1 -- .env` is
refused

**Target model:** sonnet

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/commandguard/protected_parts.go`
- Test: `hooks/go/internal/commandguard/protected_names_test.go`

**Acceptance Criteria:**

- The first word is exactly `git`.
- `git log` and `git status` are understood with only `--no-pager` or `-P` before the verb and the options in `spec.md`
  `Understood commands`. `--pretty` is accepted bare, taking no next word, or as `--pretty=<value>`; `--format` only as
  `--format=<value>`; only `-n` takes the next word, which is digits; `--stat` and `--porcelain` are plain flags.
- Outside a container they count only when every part is understood, no part writes a file, and the tool call's
  environment override sets no non-empty or unreadable `GIT_PAGER` or `PAGER`.
- The reproduction passes, and so do two such parts together.
- Each refused case in step 1 fails when the condition it covers is disabled, and the task report records that failure;
  the two bare-assignment rows are controls, already refused because their text is unaccounted for.
- `go test -C hooks/go ./internal/commandguard -count=1` prints `ok`.

**Steps:**

<details>
<summary>Steps 1-4: git cases, red run, git rule, green run</summary>

**Step 1: Write the failing test**

Allowed: the reproduction, `rm alpha.tmp; git -P log -1 -- .env; git --no-pager status .env`, and the reproduction with
`GIT_PAGER` set to the empty string on the tool call. Refused: `rm alpha.tmp; git log -1 -- .env; remover`;
`rm alpha.tmp; echo x > notes.txt; git log -1 -- .env`; `rm alpha.tmp; git log --output=.git/config -1 -- .env`;
`rm alpha.tmp; ./git log -1 -- .env`;
`rm alpha.tmp; git log --pretty --output=.git/config -1 -- .env`;
`rm alpha.tmp; git -c core.pager=remover log -1 -- .env`; `rm alpha.tmp; PAGER=remover; git log -1 -- .env`;
`rm alpha.tmp; GIT_PAGER=remover; git log -1 -- .env`; and the reproduction with `GIT_PAGER` or `PAGER` set to a
non-empty or non-string value on the tool call. Send the pager cases as a raw tool input with an `env` object, using the
`input` field of `tableCase`.

**Step 2: Run test to verify it fails**

Run: `go test -C hooks/go ./internal/commandguard -run TestProtectedNameDisregard -count=1` Expected: FAIL, the allowed
cases are denied

**Step 3: Write minimal implementation**

Validate the two verbs with the task-4 option reader, extended for a flag that also takes `=<value>`. Classify all parts first, then withdraw the `git` parts when the
outside-container condition fails, then apply the onward condition. Read the pager from `fields.call.Environment()`:
`Canonical()` must hold and `Values` must return no uncertainty and no non-empty value, following `emptyGitPager`
(`safe_data.go:133-153`).

**Step 4: Run test to verify it passes**

Run: `go test -C hooks/go ./internal/commandguard -count=1` Expected: `ok`

</details>

### Task 6: `docker run` with a read-only mount

- [x] Complete task-6

**ID:** task-6 **Dependencies:** task-5 **Parallel group:** F **Tier:** Standard **Role:** outcome **Packet review:** yes
— judges a child command inside a container **Covers:** `spec.md Success Criteria 1`, `spec.md Success Criteria 3`,
`spec.md Success Criteria 4`, `spec.md Success Criteria 7`, `spec.md Success Criteria 8` **Reproduction:**
`docker run --rm -v /workspace/.git:/meta:ro image git status` is refused

**Target model:** sonnet

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/commandguard/protected_parts.go`
- Test: `hooks/go/internal/commandguard/protected_names_test.go`

**Acceptance Criteria:**

- `docker run` is understood with `--rm`, `--mount`, and `-v` or `--volume` whose literal value ends `:ro`, and a child
  after the image from `ls`, `git status`, `git log`, `head`, `tail`, `wc`, `stat`, `cat`, `grep` or `rg`, checked by the
  same rules as outside, except the pager condition.
- The reproduction passes.
- Refused: the reproduction without `:ro`, the reproduction with child `sh -c "git status"`, and
  `rm alpha.tmp; docker run --rm -v /workspace/.env:/meta:ro image tee /meta/copy; head -n 1 .git/HEAD`.
- `go test -C hooks/go ./internal/commandguard -count=1` prints `ok`.
- On Linux, `make -C hooks/go bench` prints `ok`; it fails past twice the recorded time. Its probes hold no protected
  name, so it covers only the path this change leaves alone.

**Steps:**

<details>
<summary>Steps 1-4: container cases, red run, docker rule, green run and latency</summary>

**Step 1: Write the failing test**

Add the reproduction and the three refused commands to `TestProtectedNameDisregard`.

**Step 2: Run test to verify it fails**

Run: `go test -C hooks/go ./internal/commandguard -run TestProtectedNameDisregard -count=1` Expected: FAIL, the
reproduction is denied

**Step 3: Write minimal implementation**

Extend the `docker run` option walk from `destructive.go:225-241` in `protected_parts.go` only, then classify the words
after the image with the per-command rules.

**Step 4: Run test to verify it passes**

Run: `go test -C hooks/go ./internal/commandguard -count=1` Expected: `ok`. Run on Linux: `make -C hooks/go bench` Expected: `ok`

</details>

### Task 7: Adapter regression tests

- [x] Complete task-7

**ID:** task-7 **Dependencies:** task-6 **Parallel group:** G **Tier:** Standard **Role:** outcome **Packet review:** yes
— proof across four provider payload shapes **Covers:** `spec.md Success Criteria 1`, `spec.md Success Criteria 2`,
`spec.md Success Criteria 3`, `spec.md Success Criteria 4`, `spec.md Success Criteria 5`

**Target model:** sonnet

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `hooks/go/cmd/hook/protected_names_test.go`

**Acceptance Criteria:**

- `TestProtectedNameProviderRegression` runs every command in `spec.md` Success Criteria 1 to 5 against each surface in
  `surface.All()` and asserts the decision and, for a refusal, the `destructive_file_ops` finding.
- On Linux the Outcome proof command prints `ok` for both packages.
- With `disregardedProtectedRows` returning 0, the allowed rows fail, and the task report records that run.

**Steps:**

<details>
<summary>Steps 1-3: write the table, prove it can fail, run on Linux</summary>

**Step 1: Write the test**

Follow `TestSearchPatternProviderRegression` (`hooks/go/cmd/hook/hardening_test.go:2304-2338`), invoking
`command-guardian` as the calls near line 54 of that file do.

**Step 2: Prove it can fail**

Run on Linux with `disregardedProtectedRows` temporarily returning 0:
`go test -C hooks/go ./cmd/hook -run TestProtectedNameProviderRegression -count=1` Expected: FAIL on the allowed rows.
Restore the source.

**Step 3: Run test to verify it passes**

Run on Linux (WSL on this machine, or CI):
`go test -C hooks/go ./internal/commandguard ./cmd/hook -run 'TestProtectedName|TestPlainProtectedChain' -count=1 -v`
Expected: `ok` for both packages

</details>

### Task 8: Rewrite the reference paragraph

- [x] Complete task-8

**ID:** task-8 **Dependencies:** task-7 **Parallel group:** H **Tier:** Standard **Role:** support **Packet review:** no
**Covers:** `spec.md Documentation`

**Target model:** sonnet

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `hooks/REFERENCE.md` (lines 1254-1261)

**Acceptance Criteria:**

- The paragraph states the chain conditions, the understood commands and the cases that stay refused, as `spec.md`
  `Documentation` asks, including that a commit message naming a protected path is judged by the text rules.
- It no longer says the guard never infers deletion from commit-message filenames or later search patterns.
- `npm run format:check` passes.

**Steps:**

<details>
<summary>Steps 1-2: rewrite the paragraph, check formatting</summary>

**Step 1: Rewrite the paragraph**

Replace the sentence beginning "The check does not traverse the filesystem" with the rule as implemented, checked against
`protected_chain.go` and `protected_parts.go`.

**Step 2: Check formatting**

Run: `npm run format:check` Expected: exit 0

</details>

### Task 9: Rebuild the manifest and run the full checks

- [x] Complete task-9

**ID:** task-9 **Dependencies:** task-8 **Parallel group:** I **Tier:** Light **Role:** support **Packet review:**
no **Covers:** `spec.md Success Criteria 6`

**Target model:** haiku

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/BUILD-SHA256SUMS`

**Acceptance Criteria:**

- `make -C hooks/go build-all` updates `hooks/BUILD-SHA256SUMS`, and `make -C hooks/go verify` exits 0.
- `npm run plugin:validate` passes on this machine, and `go test -C hooks/go ./...` passes on Linux.
- The built `claude-code pre-tool` hook allows a payload carrying the task-2 reproduction (exit 0) and refuses one
  carrying `rm catalog/.env` (exit 2), as `spec.md` `Verification` describes.

**Steps:**

<details>
<summary>Steps 1-2: rebuild, run the full checks end to end</summary>

**Step 1: Rebuild**

Run: `make -C hooks/go build-all` Expected: exit 0. Then `make -C hooks/go verify` Expected: exit 0

**Step 2: Run the full checks**

Run: `npm run plugin:validate` Expected: exit 0. Run on Linux: `go test -C hooks/go ./...` Expected: `ok` for every
package. Then run `go build -C hooks/go -o ../../temp/hook.exe ./cmd/hook`, write each payload to a file with the file tool,
and run `temp/hook.exe claude-code pre-tool < <payload file>` Expected: exit 0, then exit 2. Each payload is
`{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"..."}}`. The payloads are only text, so
nothing is deleted.

</details>

---

## Acceptance Criteria

- Every Success Criteria item in `spec.md` holds.
- All existing tests pass with unchanged expectations.
- Each new refused case fails when the condition it covers is removed.

## Constraints

- **Implementation targets:** planning driver `sonnet` at `medium` on Claude Code; Deep resolves to `opus`, Light to
  `haiku`. No pins.
- **Performance:** the new work runs only when the command text holds `.env` or `.git`; no bench regression.
- **Compatibility:** decisions change only toward allowing; findings and messages stay the same.
- **Dependencies:** no new module.
- **Non-goals:** new detection, other rules, PowerShell, `cmd`, `del` and `erase` switches.
- **Verification stop:** task-7 and task-9 pass. Both block release.
- **Optional confidence work:** none.
- **Writing the cases:** write test cases and payloads with the file-editing tool. The installed guard refuses shell
  commands that quote them.
- **User-environment effects:** none. Builds stay in the worktree and nothing is installed.
