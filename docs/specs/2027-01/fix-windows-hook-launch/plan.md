---
derived-from: none
---

# Launch the guard directly on Windows

> **For execution:** Use the `execute` skill. It implements tasks one at a time and parallelizes verified-independent
> groups.

**Goal:** On Windows, session start saves the verified guard as `bin/agx.exe`, every guarded call launches it without the PowerShell resolver, and a missing, outdated or damaged guard never lets a call through.

**Why now:** Measured on Windows 11 x64, each guarded call costs about 700 to 980 ms in launch overhead, and the guard itself takes about 15 ms.

**Biggest risk:** A launch form that a host skips silently turns the guards off. The live checks in task-8 catch it before release.

**Size:** 9 tasks (7 outcome, 2 support) in 7 parallel groups, with the skeleton path task-1 to task-7. 2 slices, one pull request each, with a release between them.

**Outcome proof:** On Windows, `go test -C hooks/go ./internal/conformance -run TestDirectLaunch -count=1 -v` prints `--- PASS: TestDirectLaunch` with a passing subtest for each of the four tools. Each subtest starts from an install with no `bin/agx.exe`, runs that tool's shipped session-start text, then runs its shipped guard text with PowerShell resolution disabled and sees the dangerous call denied. It then puts an outdated guard in place and sees that this guard answers no call.

**Skeleton path:** task-1, task-2, task-3, task-4, task-5, task-6, task-7

**Dispatch surface:** Claude Code on Windows 11 x64

**Scope:**

- **In scope:** the guard's check of its own file, the Windows install step, the four pre-tool launch forms, the session-start events, and the checks, tests and docs that fix those forms in place
- **Out of scope:** guard rules, the guard's own speed, release assets, macOS and Linux provisioning
- **Non-negotiables:** no unguarded call when the guard is missing or outdated, no new release asset, no hand edit of `hooks/SHA256SUMS` or plugin versions

## Task index

| ID | Slice | Task | Role | Tier | Target model | Effort | Dependencies | Parallel group |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| task-1 | S1 | Share the launcher's file checks | outcome | Standard | claude-opus-5-6 | medium | none | A |
| task-2 | S1 | Make the guard check its own file | outcome | Standard | claude-opus-5-6 | medium | task-1 | B |
| task-3 | S1 | Read direct launch forms | outcome | Standard | claude-opus-5-6 | medium | none | A |
| task-4 | S1 | Accept today's or the direct forms in the checks | outcome | Standard | claude-opus-5-6 | medium | task-3 | B |
| task-5 | S2 | Save the verified guard at session start | outcome | Standard | claude-opus-5-6 | medium | task-2 | C |
| task-6 | S2 | Switch the four hook configs | outcome | Standard | claude-opus-5-6 | medium | task-4, task-5 | D |
| task-7 | S2 | Prove the direct launch from a fresh install | outcome | Standard | claude-opus-5-6 | medium | task-6 | E |
| task-8 | S2 | Check the four tools live | support | Standard | claude-opus-5-6 | medium | task-7 | F |
| task-9 | S2 | Record the decision and update the docs | support | Standard | claude-opus-5-6 | medium | task-8 | G |

## Provenance

- **Challenged:** yes 2027-01-01
- **Result:** pass
- **Coverage:** n/a — inline requirements, no `spec.md` or `intent.md` beside the plan

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v1.234.1
- **Validated:** 2027-01-01, rows 1-10 all run
- **Plan review:** REVISE — 0 critical, 7 important, rev 2, run 1. Two independent reviewers, GPT-6.3 Astra and Gemini 4 Neon, each voted to approve with these changes
- **Review scope:** the whole rewritten plan and its claims about the repository. Revision 1 had its own review (1 critical, 7 important, all settled) and was rejected by both reviewers, which led to this design
- **Review correction:** Important, Antigravity text. A native `printf.exe` printed invalid JSON and exited 0. The text now uses `command printf`. Checked: valid denials in Git Bash and in `cmd` with no, Git's and a native `printf`, and in a live Antigravity session.
- **Review correction:** Important, task-2. Comparing paths refused valid guards started by a short name or through a junction. The guard now compares file identity, and requires real `bin` and `hooks` folders. Checked: of four ways tried, only this one was right in all seven scratch cases. The reviewer had proposed a path comparison instead.
- **Review correction:** Important, task-3. `TestCompatibilityInventory` also calls `HostCommand`. It is listed. Checked: `git grep` shows no other caller outside the listed files.
- **Review correction:** Important, task-4, found by both reviewers. Running session start first breaks `TestCompatibilityCallbacks` and `TestCompatibilityTimeoutStopsChild`. task-4 updates both. Checked: both tests depend on today's order.
- **Review correction:** Important, task-6. The `legacy/<hook>` cases would silently test `pre-tool` for direct programs. They now change `Args` too. Checked: `event_process_test.go` edits only `Command` today.
- **Review correction:** Important, task-7. One fault removed what the next case needed. Each case now has a fresh plugin folder. Checked: read against the case list.
- **Review correction:** Important, task-8. Session start would repair the outdated guard before the check. The file is now held open. Checked: read against the install step in task-5.
- **Plan review finding (presented):** task-2, task-3, task-6 and task-7 are large for one turn (Tasks)
- **Proportionality:** pass — skeleton `task-1`→`task-7`, 0 tasks ahead of it (0 support); 7 outcome / 2 support tasks; signals fired: none

</details>

---

## Requirements

1. On Windows, session start downloads and verifies the guard when needed and saves it as `bin/agx.exe` in the installed plugin. Slow work belongs there, not in each call. This includes resumed and forked sessions.
2. Each guarded call launches `bin/agx` without the PowerShell resolver, using the fastest form that works in that tool.
3. A missing, unstartable, outdated or damaged guard never lets a call through, in all four tools, while the plugin folder itself is present. The council review on 2027-01-01 added the outdated and damaged cases.
4. The hooks work on Windows without Git Bash, which the docs list as not verified today.
5. Hook timeouts that let a call through are an accepted limit.
6. macOS and Linux keep their current protection and roughly their current speed.

**Launch forms.** Tasks cite this list. Every form was run on Windows on 2027-01-01 with the v1.235.1 release, with the guard present and with it missing.

- **Claude Code, guarded call:** `command` is `${CLAUDE_PLUGIN_ROOT}/bin/agx`, `args` is `claude-code`, `pre-tool`, and `onFailure` is `block`. No shell runs.
- **Claude Code, session start:** one shell-form `command` that Bash, POSIX `sh` and both PowerShell versions accept. Its lines are, in order:
    1. `echo --% >/dev/null;: ' | out-null`
    2. `<#'`
    3. `"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd" claude-code startup`
    4. `exit`
    5. `#>`
    6. `& "$env:CLAUDE_PLUGIN_ROOT\hooks\run-hook.cmd" claude-code startup`
- **Copilot CLI, guarded call:** `exec` is `${COPILOT_PLUGIN_ROOT}/bin/agx` and `args` is `copilot`, `pre-tool`. It replaces `bash` and `powershell`, because `exec` cannot be combined with them.
- **Codex, guarded call on Windows:** `commandWindows` is `& "$env:PLUGIN_ROOT\bin\agx.exe" codex pre-tool; if (-not $?) { & "$env:PLUGIN_ROOT\hooks\run-hook.cmd" codex pre-tool; if (-not $?) { exit 2 } }; exit 0`. `command` is unchanged.
- **Codex, session start on Windows:** `commandWindows` is `& "$env:PLUGIN_ROOT\hooks\run-hook.cmd" codex startup`. It works when the plugin path contains a space.
- **Antigravity, guarded call:** `"./bin/agx" antigravity pre-tool || "./hooks/run-hook.cmd" antigravity pre-tool || command printf '{"decision":"deny","reason":"agx: guard unavailable - failing closed"}' || echo {"decision":"deny","reason":"agx: guard unavailable - failing closed"}`. POSIX shells stop at `command printf`. Windows has no `command` program, so `cmd` goes on to `echo`. A plain `printf` is not safe there: a native `printf.exe` on `PATH` prints invalid JSON and exits 0.
- **Session-start matchers:** `startup|resume|fork` for Claude Code and Codex. Copilot CLI and Antigravity have none. The Copilot CLI and Antigravity session-start commands stay as they are.

## Plan challenge

**Challenge record:**

1. This plan, whole: delivery boundary, missing work, dependencies, outcome proof, verification and size.
2. 2027-01-01, 0 rounds asked
3. Resolutions, each from a lookup or a scratch test on 2027-01-01:
    - The required published-hook check uses the checker from the base branch and compares exact launch text (`.github/workflows/validate.yml`, `hooks/go/internal/conformance/compatibility.go`). One pull request would fail it, so the work is two slices.
    - `CONTRIBUTING.md` asks for runtime support to ship in a release before a config uses it. S1 therefore ships in a release first. Every guard that S2 installs then checks itself.
    - Copilot CLI and Antigravity keep one unversioned plugin folder, so an outdated `bin/agx.exe` can outlive an update, and a failed replacement can leave it there. The guard compares its own file with `hooks/SHA256SUMS` on each call and refuses to answer when they differ. Measured cost: 4.3 ms, against 13 ms for a separate launcher.
    - On Windows, a running guard that is renamed and replaced still sees its old path from `os.Executable`. `QueryFullProcessImageNameW` with flag 0 shows the new path. The guard opens its file first, then opens the file at its current path, and requires both to be the same file. Comparing paths instead failed in scratch tests: the plain and drive-letter forms refused a valid guard started through a junction or by its short name, and the native forms accepted a replaced guard.
    - Codex ties hook trust to a hash. In Codex 0.180.0, adding or changing `bin/agx.exe` left both hashes unchanged, and editing the config changed them.
    - Codex and Antigravity fall back to the existing dispatcher, which downloads the guard or blocks. The guard checks itself before it reads its input, so the dispatcher still gets the whole call. If the guard fails later, the dispatcher's guard gets empty input and denies.
    - The last-resort Antigravity text printed a valid denial in Git Bash, and in `cmd` with no `printf` program, with Git's and with a native one. It also blocked a harmless read in a live Antigravity session with both programs missing.
4. none
5. Set aside: protection against a program that can write to the plugin folder. It could also edit the hook config or the checksum list there. Codex's own `onFailure` (0.173.0 or later) is also set aside: the text above already blocks every failure, and a timeout is an accepted limit.

## Approaches considered

**Architecture:** `hooks/fetch-hook.ps1` already verifies the guard at session start. It gains an install switch that copies the verified bytes to `bin/agx.exe`. The configs then launch that file, which checks itself against `hooks/SHA256SUMS` before it reads a call, and the dispatcher stays for session start, for the two fallbacks and for macOS and Linux runtimes.

**Tech Stack:** Windows PowerShell 5.1, cmd.exe, Go (`hooks/go/go.mod`), TypeScript CI scripts on Node

**Existing tools checked:** none built. The launcher's digest and reparse-point checks, the cache, the release download, the config reader and the compatibility runner all exist and are reused.

- **Chosen:** save the guard itself as `bin/agx.exe` and let it check its own file. That is about 22 ms a call, against 31 ms through the separate native launcher that release archives place there.
- **Rejected, keep that launcher where it exists:** slower per call, and Git installs do not have it, so there would be two rules.
- **Rejected, add Claude Code and Antigravity to the published-hook check on Windows:** it changes field counts in three CI scripts. `TestDirectLaunch` covers all four tools on the Windows CI job instead.
- **Rejected, publish the launcher as its own asset:** slower per call and one more release file.
- **Rejected, let the guard install itself:** the script already holds the verified file when it needs to be installed.
- **Rejected, Copilot CLI's `powershell` field:** it works, but adds a PowerShell start to each call. VS Code documents `exec` for its default Copilot harness. Its deprecated Local harness does not list `exec`, and is due for removal in February 2027.

## Dependency Graph

```mermaid
graph LR
  t1[task-1] --> t2[task-2]
  t3[task-3] --> t4[task-4]
  t2 --> t5[task-5]
  t4 --> t6[task-6]
  t5 --> t6
  t6 --> t7[task-7]
  t7 --> t8[task-8]
  t8 --> t9[task-9]
```

S1 is one pull request, so a failure in task-1 to task-4 holds S1 and everything after it. S2 waits for the release that contains S1. S1 fixes the exact launch text for S2. If task-7 or task-8 needs different text, stop S2 and change the accepted set in its own pull request first. If one tool fails its live check, give that tool back its old config and old accepted set, drop its `TestDirectLaunch` subtest, and let the rest proceed.

## Parallel Groups

| Group | Tasks | Can run concurrently because... |
| --- | --- | --- |
| A | task-1, task-3 | task-1 changes the launcher and a new package, and task-3 the Go config reader. They share no file or state |
| B | task-2, task-4 | task-2 changes the guard, and task-4 the conformance checks. They share no file or state |
| C | task-5 | Needs the release that contains S1 |
| D | task-6 | Needs the install step |
| E | task-7 | Needs the switched configs |
| F | task-8 | Needs the proven configs |
| G | task-9 | Records what task-8 observed |

## Risk Notes

| Risk | Impact | Mitigation |
| --- | --- | --- |
| A host skips the new form and runs unguarded | H | task-8 checks a denied call in each tool. Recover by restoring that tool's old config and its old accepted set |
| Claude Code older than 2.1.295 ignores `onFailure`, on every OS | H | task-9 states the minimum version in the setup guide |
| VS Code's deprecated Local harness may ignore `exec` | M | task-9 states that the Local harness is unsupported |
| Codex users must trust the changed hooks again | M | Already required after each upgrade. task-9 repeats it in the update guide |
| A replacement fails and leaves the outdated guard in `bin` | H | The guard refuses to answer (task-2). Claude Code and Copilot CLI block, Codex and Antigravity use the dispatcher. task-7 tests it in all four forms |
| Two sessions start at once, or `bin/agx.exe` is running when a newer guard replaces it | M | task-5 holds a mutex, moves a running file aside, and deletes old copies only once a verified guard is in place |
| The guard is stopped after it writes its answer and before it exits 0. Codex or Antigravity then cannot parse two answers | L | Accepted limit, separate from timeouts. The dispatcher keeps its buffer, and buffering every call would need a second process. task-9 documents it |
| The plugin folder is read-only | M | Codex and Antigravity use the slower dispatcher. Claude Code and Copilot CLI block unless the release archive's launcher is present, which checks the guard itself |
| The plugin is updated while a session is open | L | Calls block or use the dispatcher until a new session starts. The refusal message says to start one. task-9 documents it |
| Session start runs from a checkout and replaces a locally built launcher | L | Recover with `make -C hooks/go build-all` |

## Divergences

- **2027-01-01, execute Stage 1, task-1 files** — adds `hooks/go/cmd/launcher/main.go`, its package comment only. `readSafeRegularFile` and `verifyFileDigest` have no direct tests to move, so the task writes new ones and keeps every `provisionDirect` case. `runtimefile` also exports the size limit of the checksum list. Reason: the comment says that the launcher imports only the standard library, which becomes false.
- **2027-01-01, execute Stage 1, task-2 criteria** — the launch path is `os.Executable()`, never `os.Args[0]`, and an error there refuses to answer. A new test starts the guard with `./bin/agx` as its first argument word and a wrong checksum, and expects the refusal. A failed or short stdout write keeps a non-zero exit and turns 0 into 1. The rule "one valid deny document and exit 0" for Antigravity does not cover a self-check refusal or a failed stdout write. The comments in `hooks/go/cmd/hook/main.go` on exit codes and on `printDigestEnv` change too. Reason: Antigravity starts the guard without `.exe` in its first word, so the other reading would skip the check.
- **2027-01-01, execute Stage 1, task-3 criteria** — `Registration.Args` stays the words after the hook and is empty for every shipped form. A direct program's full argument list goes in a new field, which `HostCommand` uses. A direct launch counts as the measured guard on Windows only when `bin/agx.exe` has the same bytes as the target binary, and on macOS and Linux only when the target is the `hooks/bin` file that this root's `SHA256SUMS` lists, which `bin/agx` selects first. New failing cases cover other bytes and an unlisted file. Only the six-line session-start text uses Git Bash on Windows, and tests can replace the Git Bash lookup. Reason: four callers depend on today's meaning of `Args`, and the proof of which guard ran was undefined.
- **2027-01-01, execute Stage 1, task-4 dependencies** — task-4 also depends on task-2 and runs after it. Its test filter becomes `TestSchema|TestCompatibility|TestWalkCommands`. A file is compared with the direct set when its guarded call is direct, and otherwise with today's set. On Windows the compatibility run executes the 4 Windows fields, which are those of Copilot CLI and Codex. Reason: its tests build the guard from the working tree that task-2 edits.
- **2027-01-01, execute Stage 1, task-4 files** — adds `hooks/go/cmd/hooktool/main_test.go`, where `TestCompatibilityPhaseCommand` expects the first error to name the guarded event, and adds `./cmd/hooktool` to the test command. Reason: task-4 runs session start first, so the first error names that event instead.
- **2027-01-01, execute Stage 1, task-5 criteria** — step 0 proves the S1 release: a changed copy of its guard at `bin/agx.exe` exits 126. The case for a part file that cannot be moved leaves the old copies deletable and fails when the "wanted digest first" condition is removed. The mutex name is a fixed prefix and a hash of the normalised full plugin path. The "still running" copy is kept alive with its standard input held open, because a changed guard exits before it reads. Reason: the first case could pass for the wrong reason, and the other details were not defined.
- **2027-01-01, execute Stage 1, task-6 criteria** — the tests state the exact blocking result per tool and operating system when a guard is missing or cannot start, as task-7 lists them, and their helper returns a start failure as a result instead of stopping the test. The `legacy/<hook>` change edits the field that holds a direct program's arguments and adds `--mode block` after the hook name. `Args` keeps its meaning. On Windows the timeout test uses a compiled program for Copilot CLI. The count "12 fields" is also corrected in `docs/maintainers/release-runbook.md`. Reason: a direct launch fails with other exit codes than the dispatcher does today, and a batch file cannot stand in for `agx.exe`.
- **2027-01-01, execute Stage 1, task-7 criteria** — the case for a guard that exits 3 covers Codex on Windows only, because this plan does not change its `command` text for macOS and Linux. For Codex and Antigravity the outdated-guard case also requires the dispatcher's `run-hook resolved binary:` line, so that an answer from the outdated guard cannot pass. Removing the self-check must fail the case for all four tools. The held file is opened read-only with read sharing, and Claude Code and Copilot CLI must see exit 126. On macOS and Linux the exit-3 guard is a compiled program that the plugin's `SHA256SUMS` lists. Reason: the safe payload is allowed by both guards, and a handle without read sharing tests a start failure instead of the refusal.
- **2027-01-01, execute Stage 1, task-8 criteria** — the outdated case requires the resolved-binary line or the refusal line in the hook log for Codex and Antigravity. The task states how the Mac is reached and the plugin staged there, and reports the macOS checks as not run when the Mac is unavailable. It checks the plan's 100 ms and 400 ms limits on the launch text. A private cache means a redirected `LOCALAPPDATA` for that session, never a cleared real cache. Reason: the packet named results without the steps that produce them.
- **2027-01-01, execute review S1, task-2 files** — adds `hooks/go/cmd/launcher/main.go` and `hooks/go/cmd/launcher/main_test.go`. The launcher follows the guard's rule: with a provider and a hook it ignores `AGX_SOURCE_DIGEST` and runs the guard. Reason: when the plugin folder is read-only, the release archive's launcher stays at `bin/agx.exe` and answers the direct forms, so it needs the rule in the release before S2.
- **2027-01-01, execute review S1, task-6 files** — adds `hooks/go/internal/hookcost/route.go` and `hooks/go/internal/hookcost/route_test.go`. The latency harness must also prove which guard ran for the Codex and Antigravity texts, which start the guard from a shell. Under Git Bash the Antigravity text runs the `bin/agx` script and not `agx.exe`. Reason: the harness expects the dispatcher's resolution line for every shell text, so its tests fail once the configs switch.
- **2027-01-01, execute S1, task-9 files** — the new decision record is `docs/adr/0029-pre-tool-hooks-launch-agx-directly.md`, and every mention of 0028 in this plan's documentation work means 0029. Reason: the pull request that this branch is stacked on already uses 0028.
- **2027-01-01, execute S2, run rule** — S2 waits until S1 is merged and published in a release (this plan, S2 Dependencies). User: "Let's go ahead and start working on the second PR off the tip of this branch." Reason: S2 is built and reviewed on a branch stacked on S1. The order of release does not change: S2 is merged only after the release that contains S1 exists and its guard passes the exit 126 check. Reconciled: 2027-01-01.
- **2027-01-01, execute Stage 1 of S2, task-5 criteria** — one more case: the separate launcher, built by `installLauncherEntry`, is at `bin/agx.exe`, run startup, the file's digest equals the manifest digest. One more case starts from a verified preseed in `hooks/bin`, because the script succeeds in three places and the install runs after each. The part-file case gives the old copy its own permissions with `icacls /inheritance:d`, denies the current user `(DC)` and `(OI)(IO)(DE)` on `bin`, asserts that a part file exists afterwards, and removes the denials in cleanup. The "still running" copy starts as `--startup-hint copilot <root>`. A start that holds the mutex may also delete its own part file after a failed replacement. A file in use raises `UnauthorizedAccessException` as well as `IOException`, and both are ignored. Reason: an install that kept the launcher would pass, the part-file failure had no setup, and each failed start would leave another copy behind.
- **2027-01-01, execute Stage 1 of S2, task-5 files** — adds `.gitignore` (`/bin/.agx.exe.*`) and the comment in `hooks/go/internal/conformance/compatibility_test.go` that says session start does not install the guard yet. In `hooks/REFERENCE.md` the sentence that the self-check applies only to a guard copied to that path is corrected too. Reason: old copies would show as untracked files in a checkout, and both sentences become false.
- **2027-01-01, execute Stage 1 of S2, task-6 criteria** — `TestCompatibilityStartsSessionFirst` starts without `bin/agx.exe` on Windows, so that the guarded calls pass only if session start ran first, and on Linux it records the calls of both `bin/agx` and the dispatcher. `TestCompatibilityDirectForms` no longer writes `bin/agx.exe`. Each mutation row in `TestSchemaBites`, `TestSchemaBitesMatcherShape` and `TestCompatibilityRejectsDriftBeforeOSSelection` moves to the direct text and keeps its rule, and none is deleted. In `event_process_test.go` the `harness-failure` case expects the probe's own exit code for a direct program, and a direct program's words are in `ProgramArgs`. For Codex and Antigravity the latency harness proves the guard by checking `bin/agx` and by finding no dispatcher line in a run with `AGX_DEBUG`. The plugin validation command is the one in `.github/workflows/validate.yml`. Reason: the first test reads a log that direct calls never write, and the other points were undefined.
- **2027-01-01, execute Stage 1 of S2, task-6 files** — adds `hooks/REFERENCE.md`, whose text on the checked fields names 12 fields, Copilot CLI's two shell fields and Codex through `cmd`, and the stale `replay_shell_convention` value in `hooks/go/cmd/hook/event_bench_test.go`. The count in `docs/maintainers/release-runbook.md` appears twice. Reason: these describe today's forms.
- **2027-01-01, execute Stage 1 of S2, task-7 criteria** — every fixture uses `fetchFixtureForRuntime(t, true)`, so the guard comes from the current source, and adds `bin` with the `bin/agx` script. For `resume` and `fork`, the test checks that the session-start `Matcher`, split at `|`, contains that exact word before it runs the command, and fails otherwise. The cases that need the resolved-binary line set `AGX_DEBUG=1`. In the last-resort Antigravity case, both programs means `bin/agx`, `bin/agx.exe` and `hooks/run-hook.cmd`. Reason: an older local build could stand in for the guard, and startup does not look at the event's source.
- **2027-01-01, execute Stage 1 of S2, task-8 criteria** — in the scratch copy only, `hooks/bin` holds the guards built from this branch and `hooks/SHA256SUMS` is written from `hooks/BUILD-SHA256SUMS`. Every Windows session gets a redirected `LOCALAPPDATA`, or the tool's equivalent, so that no session uses the real cache. For each tool the results name the option that loads the staged folder with the existing sign-in and, for Codex, how its hooks are trusted for that session only. No credential file is copied, and a tool that cannot be loaded this way is recorded as not run. The outdated file is held open read-only with read sharing. With `AGX_DEBUG=1`, Claude Code and Copilot CLI must show the guard's refusal line, and Codex and Antigravity that line and the dispatcher's resolved-binary line. Three steps are added: resume a Claude Code session after deleting `bin/agx.exe`; time 9 launches of each shipped text and of today's text after one warm-up, with the command recorded; and run the macOS checks on the linked Mac, or record them as not run. On the WSL2 Ubuntu machine, Claude Code and Copilot CLI run with the guard present and missing and give the same results as on Windows. Antigravity is recorded as not verified live where it is not installed. The fake secret uses a name that the tool's own rules do not already deny. Reason: the listed guard has no self-check, an exclusive handle only tests a start failure, and the new Copilot CLI and Antigravity forms also ship to macOS and Linux.
- **2027-01-01, execute task-8 stop rule, task-5 and task-6 criteria** — Codex keeps today's launch. Codex 0.180.0 ties hook trust to two hashes: one of the hook's declaration and one of every file in the plugin folder except Python build artifacts. In a throwaway `CODEX_HOME`, approved hooks changed from `trusted` to `modified` after one session start wrote `bin/agx.exe`, and stayed `trusted` with today's dispatcher and config. Codex checks the second hash before each hook run and does not start a hook whose folder changed, and its default is then to let the call through. The Research line that says both hashes stayed unchanged is wrong: that test compared only the start of each value, which is the first hash. By the fallback rule, `hooks/hooks.codex.json`, its accepted set and its matcher go back to today's, and the Codex case of `TestDirectLaunch` is dropped. One step is added, because the revert alone does not stop the write: session start does not install the guard for Codex, and a test compares the whole plugin folder before and after a Codex session start and guarded call. Requirements that name a direct launch for Codex on Windows are not met by this slice. A faster Codex launch needs a guard outside the plugin folder, which is a separate change.
- **2027-01-01, execute task-8 and task-9 criteria** — no live Codex session was run: Codex loads plugins only from its own home folder, so one would need a change to the real setup or a copied sign-in. Checked instead: the shipped launch text, hook trust before and after session start, and the whole plugin folder before and after one session start and ten guarded calls. The 400 ms limit was set for the withdrawn Codex form and no longer applies. Today's launch has a median of 937 ms. The decision record is number 0029, because `main` used 0028, and `docs/guide/07-hooks.md` is added to the files.
- **2027-01-01, execute review S2, task-5 and task-9 criteria** — session start clears the read-only flag on its own leftover copies before it deletes them, and two conditions that no test could prove are removed. The decision record gets one more limit: on Windows, `cmd` shows a dialog and waits when `bin/agx.exe` is cut short, so Antigravity's fallback does not run and the hook times out. The next session start replaces the file. The docs name Copilot CLI 1.0.115 as the minimum version.
- **2027-01-01, execute review S2, task-9 files and requirements** — adds `docs/guide/07-hooks.md`, which said that timeouts do not block on Claude Code. Two requirements are not fully met, and the pull request says so. Requirement 2: Codex on Windows still uses the PowerShell resolver. Requirement 3: on Windows, a `bin/agx.exe` that is cut short can let an Antigravity call through after the hook's timeout, until a session start replaces the file. Before this change the dispatcher checked the file it started, so this is new for Antigravity. The user decides whether to accept it before the merge.

## Documentation impact

| Doc | Affected by | Change needed |
| --- | --- | --- |
| `hooks/REFERENCE.md` | task-2, task-5, task-9 | The guard's own check, the session-start install, then the per-tool launch forms and missing-guard results |
| `hooks/README.md` | task-9 | How a call reaches the guard |
| `docs/ARCHITECTURE.md` | task-9 | Launch path in the hooks section |
| `docs/adr/0028-pre-tool-hooks-launch-agx-directly.md` | task-9 | New decision record |
| `docs/adr/0023-agx-is-the-agentics-command-line-tool.md` | task-9 | Note that 0028 replaces its dispatcher rule for guarded calls |
| `docs/adr/0026-the-install-path-is-typescript-on-node.md` | task-9 | One line that points to 0028 |
| `docs/surfaces/claude-code.md`, `docs/surfaces/codex.md`, `docs/surfaces/copilot-cli.md`, `docs/surfaces/antigravity.md`, `docs/surfaces/vscode.md` | task-9 | Launch form, missing-guard result, tested versions |
| `docs/surfaces/qualification/README.md` | task-9 | Live results and remaining gaps |
| `docs/guide/01-setup.md`, `docs/guide/10-update-and-troubleshoot.md` | task-9 | Minimum versions, new session after an update, a blocked-call symptom |

---

## S1

**Title:** The guard checks itself before it answers

**Outcome:** On Windows, a guard started as `bin/agx.exe` answers a call only when its file matches the installed plugin's checksum list.

**Scope:** The guard's part of requirement 3, plus checks that accept today's forms and the direct forms. Nothing installs or launches the guard directly yet.

**Dependencies:** none

The pull request title starts with `fix:`, so that merging it cuts a release.

### Task 1: Share the launcher's file checks

**ID:** task-1 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes — the launcher trusts these checks before it runs a file **Covers:** Requirements 3

**Target model:** claude-opus-5-6

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/runtimefile/runtimefile.go`
- Create: `hooks/go/internal/runtimefile/runtimefile_windows.go`
- Create: `hooks/go/internal/runtimefile/runtimefile_other.go`
- Create: `hooks/go/internal/runtimefile/runtimefile_test.go`
- Create: `hooks/go/internal/runtimefile/runtimefile_windows_test.go`
- Modify: `hooks/go/cmd/launcher/fastpath.go`
- Modify: `hooks/go/cmd/launcher/fastpath_windows.go`
- Modify: `hooks/go/cmd/launcher/fastpath_other.go`
- Test: `hooks/go/cmd/launcher/fastpath_test.go`
- Test: `hooks/go/cmd/launcher/fastpath_windows_test.go`

**Acceptance Criteria:**

- [ ] The safe open, bounded read, digest check and checksum-list lookup live only in `runtimefile`
- [ ] The launcher behaves as before: its tests pass with only moved cases changed
- [ ] Tests pass: `go test -C hooks/go ./internal/runtimefile ./cmd/launcher -count=1`

**Steps:**

<details>
<summary>Steps 1-4: move tests, fail, move code, pass</summary>

**Step 1: Move the tests**

Move the cases for `openSafeRegularFile`, `isSafeDir`, `readSafeRegularFile`, `verifyFileDigest` and `parseManifestDigest` to the new package. Keep what they reject: a directory, a missing or unreadable file, a symlink, a junction, a file over the size limit, a short or non-hex digest, and a name that is not in the list.

**Step 2: Run the tests to verify they fail**

Run: `go test -C hooks/go ./internal/runtimefile -count=1` Expected: FAIL, the functions are undefined.

**Step 3: Write the minimal implementation**

Move the functions without changing what they do, and give them exported names and doc comments. The launcher calls them from there.

**Step 4: Run the tests to verify they pass**

Run: `go test -C hooks/go ./internal/runtimefile ./cmd/launcher -count=1` Expected: `ok` for both packages.

</details>

### Task 2: Make the guard check its own file

**ID:** task-2 **Dependencies:** task-1 **Parallel group:** B **Tier:** Standard **Role:** outcome **Packet review:** yes — it decides whether an executable may answer guarded calls **Covers:** Requirements 3

**Target model:** claude-opus-5-6

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/runtimefile/self_windows.go`
- Create: `hooks/go/internal/runtimefile/self_other.go`
- Create: `hooks/go/internal/runtimefile/self_windows_test.go`
- Modify: `hooks/go/cmd/hook/main.go`
- Modify: `hooks/REFERENCE.md` (the `AGX_SOURCE_DIGEST` sentence and the "When a binary is missing" section)
- Modify: `hooks/BUILD-SHA256SUMS` (written by `make -C hooks/go build-all`)
- Test: `hooks/go/cmd/hook/main_test.go`

**Acceptance Criteria:**

- [ ] On Windows, a hook call to a guard started as `bin\agx.exe` is answered only when its file matches the entry for its own architecture in `hooks\SHA256SUMS`
- [ ] Any other result, including an error while asking for the running file's name, exits 126 with one line on stderr, nothing on stdout and the input unread
- [ ] A guard that is renamed and replaced after it starts refuses to answer
- [ ] A valid guard answers when it is started in other letter case, by its 8.3 name, or through a junction above the plugin folder
- [ ] A guard refuses to answer when its own `bin` or `hooks` folder is a reparse point
- [ ] A guard started from any other path, and every guard on macOS and Linux, behaves as before
- [ ] `AGX_SOURCE_DIGEST=1` no longer replaces the answer to a hook call, and still works without hook arguments and for `flow`
- [ ] A failed or short write of the answer gives a non-zero exit
- [ ] Every fault inside an Antigravity guarded call gives exactly one valid deny document and exit 0
- [ ] Tests pass: `go test -C hooks/go ./internal/runtimefile ./cmd/hook -count=1`

**Steps:**

<details>
<summary>Steps 1-4: test, fail, self-check, pass</summary>

**Step 1: Write the failing tests**

In `self_windows_test.go`, copy the test program to `<temp>\bin\agx.exe` beside a `hooks\SHA256SUMS` and start it there. One case per line:

- Its digest is listed, the check passes.
- One byte is appended to the file, the check fails.
- The list is missing, is over the size limit, is a symlink, or lacks this architecture, the check fails.
- `bin\agx.exe` is a symlink to a listed file, the check fails.
- `bin` or `hooks` is a junction, the check fails.
- The program starts in other letter case, by its 8.3 name where the drive has them, and through a junction above the plugin folder, the check passes.
- The program starts and waits. The test renames it, puts a listed file in its place and lets it go on, the check fails. Repeat with the 8.3 name and the junction.
- The environment names another architecture, the compiled architecture is used.
- The same program starts under another name, no check runs.

In `main_test.go`, one case per line:

- A failing check and input that records reads, run a pre-tool call, get exit 126, empty stdout, one stderr line and no read.
- A failing check, run `flow where` and `help`, both still work.
- `AGX_SOURCE_DIGEST=1` with a provider and a hook, get the hook's answer.
- An output that fails, or that takes only part of the answer, get a non-zero exit.
- An Antigravity call with a panic, with unreadable input and with empty input, get one valid deny document and exit 0.

**Step 2: Run the tests to verify they fail**

Run: `go test -C hooks/go ./internal/runtimefile ./cmd/hook -count=1` Expected: FAIL, the self-check is undefined.

**Step 3: Write the minimal implementation**

```pseudocode
on a call with a provider and a hook, before provenance, lookup and input:
  launch path = path the process was started from
  return ok unless it ends in \bin\agx.exe, ignoring case
  refuse unless bin and hooks beside it are real folders
  file = safe open of launch path, sharing read and delete
  refuse unless the file at the running image's current path is the same file as file, by volume and file ID
  refuse unless digest(file) is the entry for agx-windows-<compiled arch>.exe in <root>\hooks\SHA256SUMS
```

The order matters: the file is opened before the current path is asked for. Get that path from `QueryFullProcessImageNameW` with flag 0, because its native form keeps the old name after a rename, and compare with `os.SameFile`, not by path. The stderr line says that the guard does not match the installed plugin and that a new session repairs it. `emit` returns a non-zero exit when its stdout write fails or is short. Then run `make -C hooks/go build-all`.

**Step 4: Run the tests to verify they pass**

Run: `go test -C hooks/go ./internal/runtimefile ./cmd/hook -count=1` and `make -C hooks/go verify` Expected: `ok` for both packages and exit 0. Native Windows may quarantine the `cmd/hook` test binary. In that case the CI jobs supply that result.

</details>

### Task 3: Read direct launch forms

**ID:** task-3 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes — every later check trusts this reader to miss no command **Covers:** Requirements 2

**Target model:** claude-opus-5-6

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/conformance/registration/registrations.go`
- Modify: `hooks/go/internal/conformance/compatibility.go` (the `HostCommand` call only)
- Modify: `hooks/go/internal/hookcost/capture.go` (`Launch`)
- Modify: `hooks/go/internal/hookcost/route.go` (`Configured`, and proof of which binary ran)
- Test: `hooks/go/internal/conformance/registration/registrations_test.go`
- Test: `hooks/go/internal/conformance/compatibility_test.go` (the `HostCommand` call in `TestCompatibilityInventory`)
- Test: `hooks/go/internal/hosttest/registrations_test.go`
- Test: `hooks/go/internal/hookcost/capture_test.go`
- Test: `hooks/go/internal/hookcost/route_test.go`
- Test: `hooks/go/cmd/hook/event_process_test.go`

**Acceptance Criteria:**

- [ ] `Read` returns provider, hook and event for every form in the Launch forms list and for all of today's forms
- [ ] `Read` rejects `args` that are not strings, `args` without a direct program, `exec` beside another command field, and any unknown launch path
- [ ] `Selected` returns the `exec` entry for Copilot on every OS when there is one
- [ ] `HostCommand` starts a direct form as a program with arguments and no shell
- [ ] `HostCommand` runs the Claude Code session-start text in Git Bash on Windows, and in PowerShell when Git Bash is absent
- [ ] Tests pass: `go test -C hooks/go ./internal/conformance/registration ./internal/hosttest ./internal/hookcost ./cmd/hook -count=1`
- [ ] Tests pass: `go test -C hooks/go ./internal/conformance -run TestCompatibilityInventory -count=1`

**Steps:**

<details>
<summary>Steps 1-4: test, fail, extend the reader, pass</summary>

**Step 1: Write the failing tests**

In the test files, one case per line:

- Each text from the Launch forms list, read it, get the right provider and hook.
- The six-line Claude Code session-start text, read it, get hook `startup` and no extra arguments.
- A direct form with a wrong provider, a missing hook, a number in `args`, or `exec` beside `bash`, read it, get an error that names the file.
- A direct form on Windows and on Linux, ask for the host command, get `<root>/bin/agx.exe` and `<root>/bin/agx` with separate arguments.
- A Codex `commandWindows` text that starts with `&`, ask for the host command on Windows, get Windows PowerShell with the exit code passed on, because Codex runs that field through PowerShell.
- Today's Codex text that starts with `cmd /c`, get `cmd.exe` as before, because the existing fixtures use a path with a space. task-6 removes this case.
- The Claude Code session-start text on Windows, get Git Bash when it is installed, never the WSL `bash.exe` in the system folder, and PowerShell otherwise.
- A direct launch through `Configured`, run it, get the binary it started named without the dispatcher's `AGX_DEBUG` line.

**Step 2: Run the tests to verify they fail**

Run: `go test -C hooks/go ./internal/conformance/registration ./internal/hosttest -count=1` Expected: FAIL with `lacks the quoted` marker errors.

**Step 3: Write the minimal implementation**

Extend `readCommand` in `registrations.go` to accept a direct program (`command` or `exec` with `args`) and the quoted `bin/agx` and `bin\agx.exe` markers beside today's marker. Read only the words on the marker's own line, and stop at `;` or `||`. The Antigravity text must end with exactly the two deny commands from the list. Record the arguments and `onFailure` on `Registration`. Give `HostCommand` the plugin root, used only by direct programs. Update its callers in `compatibility.go`, `compatibility_test.go`, `capture.go` and `event_process_test.go`, the two `TestHostCommand` tests, and the doc comments. For a direct launch, `route.go` takes the started program itself as the binary.

**Step 4: Run the tests to verify they pass**

Run: `go test -C hooks/go ./internal/conformance/registration ./internal/hosttest ./internal/hookcost ./cmd/hook -count=1` Expected: `ok` for all four packages. Native Windows may quarantine the `cmd/hook` test binary. In that case the Linux CI job supplies that result.

</details>

### Task 4: Accept today's or the direct forms in the checks

**ID:** task-4 **Dependencies:** task-3 **Parallel group:** B **Tier:** Standard **Role:** outcome **Packet review:** yes — this checker decides which hook configs may merge **Covers:** Requirements 2, 3

**Target model:** claude-opus-5-6

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/conformance/schema.go`
- Modify: `hooks/go/internal/conformance/compatibility.go`
- Test: `hooks/go/internal/conformance/schema_test.go`
- Test: `hooks/go/internal/conformance/compatibility_test.go`

**Acceptance Criteria:**

- [ ] The checks pass for today's four configs and for the same four in the direct forms
- [ ] A config that mixes old and direct parts fails, and so does a direct Claude Code form without `onFailure: block`
- [ ] The compatibility run still covers 4 fields on Windows and 8 on Linux, for today's and for the direct forms, so no CI script changes
- [ ] For each tool, the run exercises session start before the guarded call, because session start installs the guard
- [ ] The compatibility runner executes the complete direct-form configs, cold and offline, on Windows and Linux
- [ ] Tests pass: `go test -C hooks/go ./internal/conformance -run 'TestSchema|TestCompatibility' -count=1`

**Steps:**

<details>
<summary>Steps 1-4: test, fail, second accepted set, pass</summary>

**Step 1: Write the failing tests**

- Today's configs, run the schema and the inventory for Windows and Linux, no failure, 4 and 8 fields.
- Configs built from the Launch forms list, run both, no failure, 4 and 8 fields.
- One tool's config with a direct guarded call and the old `startup` matcher, run the schema, one failure for that file.
- The direct Claude Code form without `onFailure`, or with `continue`, run the schema, one failure.
- The Antigravity form without its fallback, and the Codex form without its fallback, run the schema, one failure each.
- The Antigravity form without its last-resort deny commands, run the schema, one failure.
- The complete direct-form configs in a plugin folder whose path contains a space, run `RunCompatibility` cold and then offline on the current OS, every field exercised each time. On Windows the fixture puts the guard at `bin/agx.exe`, because the install step arrives in S2. This runs the text that S2 will ship.
- A dispatcher that records its calls, run the compatibility check, each tool's `startup` comes before its `pre-tool`.
- `TestCompatibilityCallbacks`: an offline cache miss is now reported at session start. Also invoke the guarded field on its own, so that its exit 2 stays tested.
- `TestCompatibilityTimeoutStopsChild`: pick the guarded field by its hook name instead of `inventory[0]`, and run only that field.

**Step 2: Run the tests to verify they fail**

Run: `go test -C hooks/go ./internal/conformance -run 'TestSchema|TestCompatibility' -count=1` Expected: FAIL with config mismatch errors for the direct forms.

**Step 3: Write the minimal implementation**

Give each tool two complete accepted configs in `schema.go`, today's and the direct one, and accept a file only when it equals one of them. `commandKeys`, `walkCommands` and `assertDispatchRouting` learn `exec`, `args` and the direct programs. In `compatibility.go`, choose the expected route set per tool by the same rule, and order each tool's session start first.

**Step 4: Run the tests to verify they pass**

Run: `go test -C hooks/go ./internal/conformance -run 'TestSchema|TestCompatibility' -count=1` Expected: `ok` for the package.

</details>

## S2

**Title:** Guarded calls launch the guard directly

**Outcome:** Each guarded call on Windows starts `bin/agx.exe` without the PowerShell resolver, and a missing or outdated guard blocks or falls back to the dispatcher.

**Scope:** Requirements 1 to 6.

**Dependencies:** S1 merged to `main` and published in a release. CI checks a pull request with the checker from its base branch and with the last published guard. First prove the release: put its Windows guard at `bin/agx.exe` in a scratch plugin folder whose `hooks/SHA256SUMS` lists another digest, run a guarded call, and expect exit 126. Stop if it answers.

### Task 5: Save the verified guard at session start

**ID:** task-5 **Dependencies:** task-2 **Parallel group:** C **Tier:** Standard **Role:** outcome **Packet review:** yes — it writes an executable that later runs as the guard **Covers:** Requirements 1

**Target model:** claude-opus-5-6

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `hooks/fetch-hook.ps1`
- Modify: `hooks/run-hook.cmd` (the `:startup` and `:resolve_key` labels)
- Modify: `hooks/REFERENCE.md` (the "When a binary is missing" section)
- Test: `hooks/go/internal/conformance/fetch_test.go`

**Acceptance Criteria:**

- [ ] On Windows, a startup call leaves `bin/agx.exe` byte-identical to the verified guard when the file was absent, outdated, or the separate launcher
- [ ] An up-to-date `bin/agx.exe` is not rewritten
- [ ] A running `bin/agx.exe` can be replaced, and a failed replacement leaves the old file, or its backup when it cannot be put back
- [ ] Old copies and part files are deleted only once `bin/agx.exe` has the wanted digest, and never by a start that does not hold the mutex
- [ ] A directory or reparse point at `bin` or `bin/agx.exe` is never followed or replaced
- [ ] A failed install still prints the startup hint when a launcher exists, and exits 0
- [ ] Guarded calls never install
- [ ] Tests pass: `go test -C hooks/go ./internal/conformance -run TestDispatcher -count=1`

**Steps:**

<details>
<summary>Steps 1-4: test, fail, install step, pass</summary>

**Step 1: Write the failing tests**

Test file: `hooks/go/internal/conformance/fetch_test.go`. Add a Windows-only `TestDispatcherStartupInstallsGuard` on the fixture that `TestDispatcherStartupProvision` uses. Cases:

- No `bin/agx.exe`, run startup, the file's digest equals the manifest digest.
- A file with other bytes, run startup, the file is replaced and no `.agx.exe.*` file remains.
- A matching file, run startup, its modification time is unchanged.
- A matching file beside an old copy from an earlier start, run startup, the old copy is gone.
- A copy of the guard that is still running, with other bytes appended, run startup, the new file has the manifest digest.
- A target held open without delete sharing, run startup, the old bytes remain and the exit code is 0.
- An absent target, an old copy, and a part file that cannot be moved into place, run startup twice, the old copy remains.
- `bin` is a junction, run startup, nothing is written to the junction's target.
- `bin/agx.exe` is a directory, run startup, it is unchanged and startup prints nothing.
- No `bin/agx.exe`, run a `pre-tool` call, the file is still absent.
- Two startups at once, both exit 0, the file has the manifest digest and no `.agx.exe.*` file remains.
- The mutex is held by the test, run startup, it exits 0 in time and changes nothing in `bin`.

Update `TestDispatcherStartupProvision`: on Windows a removed launcher is restored, so the hint is present again.

**Step 2: Run the tests to verify they fail**

Run: `go test -C hooks/go ./internal/conformance -run TestDispatcherStartup -count=1` Expected: FAIL, `bin/agx.exe` is missing after startup.

**Step 3: Write the minimal implementation**

Add an `-Install` switch to `hooks/fetch-hook.ps1`. `hooks/run-hook.cmd` passes it only on the startup path. After the script has a verified path, and before it exits 0, it does the following and ignores any failure:

```pseudocode
target = <plugin root>/bin/agx.exe
stop if bin is absent, or bin or target is a reparse point, or target is a directory
hold a mutex named after the plugin root, waiting 2 seconds at most; an abandoned mutex counts as held
if target lacks the wanted digest:
    copy the verified file to a new .agx.exe.part.<guid> in bin, and check its digest
    if target is absent: move the part file to target
    else: replace target with the part file, keeping the old one as .agx.exe.old.<guid>
    if the replacement fails because target is running: rename target to .agx.exe.old.<guid>, then move the part file
    if target is now absent: rename that old file back
if target has the wanted digest: delete every .agx.exe.old.* and .agx.exe.part.*, ignoring files still in use
release the mutex
```

Reuse `Get-Attributes` and `Test-Digest` from the same script. Keep the one-line output unchanged. Keep both scripts ASCII, as `hooks/go/internal/conformance/ascii.go` requires. Add one paragraph to `hooks/REFERENCE.md` that says session start saves the verified guard as `bin/agx.exe`.

**Step 4: Run the tests to verify they pass**

Run: `go test -C hooks/go ./internal/conformance -run TestDispatcher -count=1` Expected: `ok` for the package.

</details>

### Task 6: Switch the four hook configs

**ID:** task-6 **Dependencies:** task-4, task-5 **Parallel group:** D **Tier:** Standard **Role:** outcome **Packet review:** yes — a wrong form disables the guards **Covers:** Requirements 1, 2, 3, 4, 6

**Target model:** claude-opus-5-6

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `hooks/hooks.claude.json`
- Modify: `hooks/hooks.copilot.json`
- Modify: `hooks/hooks.codex.json`
- Modify: `hooks.json`
- Modify: `hooks/go/internal/conformance/testdata/hooks-config/hooks.claude.json`
- Modify: `hooks/go/internal/conformance/testdata/hooks-config/hooks.copilot.json`
- Modify: `hooks/go/internal/conformance/testdata/hooks-config/hooks.codex.json`
- Modify: `hooks/go/internal/conformance/testdata/hooks-config/hooks.json`
- Modify: `hooks/go/internal/conformance/schema.go`
- Modify: `hooks/go/internal/conformance/compatibility.go`
- Modify: `hooks/go/internal/conformance/registration/registrations.go` (drop today's Codex `cmd /c` case)
- Modify: `CONTRIBUTING.md` (12 registered fields become 11)
- Test: `hooks/go/internal/conformance/schema_test.go`
- Test: `hooks/go/internal/conformance/compatibility_test.go`
- Test: `hooks/go/internal/conformance/registration/registrations_test.go`
- Test: `hooks/go/internal/hosttest/registrations_test.go`
- Test: `hooks/go/internal/hookcost/capture_test.go`
- Test: `hooks/go/cmd/hook/main_test.go`
- Test: `hooks/go/cmd/hook/event_process_test.go`
- Test: `hooks/go/cmd/hook/event_bench_test.go` (`stageHookCostTarget`)
- Test: `.github/tools/src/scripts/ci-hook-transition.test.ts` (the changed Copilot CLI field)

**Acceptance Criteria:**

- [ ] The four configs contain exactly the Launch forms list, with the timeouts and tool matchers unchanged
- [ ] The checks accept only the direct forms, so the old ones fail
- [ ] The inventory tests expect 5 guarded fields and 6 session-start fields, 11 in all, because Copilot CLI's `exec` replaces two fields
- [ ] Tests that replace a program replace the one that the shipped text starts, and each still fails when its check is removed
- [ ] Tests pass: `go test -C hooks/go ./... -count=1`
- [ ] Tests pass: `node --test .github/tools/src/scripts/ci-hook-transition.test.ts`
- [ ] `claude plugin validate . --strict` exits 0 with the version pinned in `.github/workflows/validate.yml`

**Steps:**

<details>
<summary>Steps 1-4: test, fail, switch configs, pass</summary>

**Step 1: Write the failing test**

In `schema_test.go` and `compatibility_test.go`, change the today's-form cases from task-4 to expect a failure for each tool. Change the counts, matchers and command text in `TestRegistrationsShipped`, `TestConfigInventory`, `TestWalkCommandsAgreesWithRegistrations` and the count check in `main_test.go`. Give the `event_process_test.go` and `stageHookCostTarget` fixtures a `bin/agx`, or `bin/agx.exe` with a matching checksum list on Windows. In `TestCompatibilityResponses`, `TestCompatibilityTimeoutStopsChild` and the dispatcher cases of `event_process_test.go`, replace the program that the field starts: `bin/agx` for a guarded call, and the dispatcher for session start and for Codex's guarded call on macOS and Linux, whose text does not change. The `legacy/<hook>` cases in `event_process_test.go` change the hook name in `registration.Args` for a direct program and in `registration.Command` otherwise, and fail when neither changed. In `TestCompatibilityCallbacks`, use the new field names. Its cache-miss case on Windows also removes `bin/agx.exe`, which would otherwise answer the guarded call. In `ci-hook-transition.test.ts`, change the last entry of Copilot CLI's `args`, because its `bash` and `powershell` guard texts are gone.

**Step 2: Run the tests to verify they fail**

Run: `go test -C hooks/go ./internal/conformance -run 'TestSchema|TestCompatibility' -count=1` Expected: FAIL, the old forms are still accepted.

**Step 3: Write the minimal implementation**

Write the forms from the Launch forms list into the four configs and their four fixture copies. Remove the old accepted set from `schema.go` and `compatibility.go`.

**Step 4: Run the tests to verify they pass**

Run: `go test -C hooks/go ./... -count=1` Expected: `ok` for every package.

</details>

### Task 7: Prove the direct launch from a fresh install

**ID:** task-7 **Dependencies:** task-6 **Parallel group:** E **Tier:** Standard **Role:** outcome **Packet review:** yes — it is the evidence that missing and outdated guards block **Covers:** Requirements 1, 2, 3, 4, 6

**Target model:** claude-opus-5-6

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/conformance/direct_launch_test.go`

**Acceptance Criteria:**

- [ ] The test reads the shipped configs through `registration.Read` and `HostCommand`, and fails unless all four tool subtests ran
- [ ] On Windows, each tool's guarded call works with `hooks/fetch-hook.ps1` removed after session start
- [ ] On every OS, a guard that is missing everywhere and cannot be downloaded gives that tool's exact blocking result
- [ ] On every OS, a guard that fails without an answer gives that tool's exact blocking result
- [ ] On Windows, an outdated guard that could not be replaced answers no call in any of the four forms
- [ ] Tests pass on Windows and Linux: `go test -C hooks/go ./internal/conformance -run TestDirectLaunch -count=1 -v`

The exact blocking results are: for Claude Code, a start failure or an exit code other than 0, with `onFailure` set to `block`. For Copilot CLI, a start failure or a non-zero exit. For Codex, exit 2 or one valid deny document with exit 0. For Antigravity, exactly one valid deny document with exit 0.

**Steps:**

<details>
<summary>Steps 1-4: test, fail without the guard, fix, pass</summary>

**Step 1: Write the test**

Build a plugin folder whose path contains a space, with the shipped configs and scripts, a local release server and no `bin/agx.exe`. Give each subtest its own cache folder, so the user's cache is never used or changed. Reuse the fixture helpers in `fetch_test.go` and the event payloads in `hooks/go/surfaces`. One subtest per tool. Each line below starts from its own fresh plugin folder and cache, so that one fault cannot hide another. After the first line, session start has already run:

- Run the shipped session-start text, expect `bin/agx.exe` on Windows. Repeat from an empty install with the `resume` and `fork` events for Claude Code and Codex, whose matchers must select the same command.
- Remove `hooks/fetch-hook.ps1`, run the shipped guarded call with the safe payload, expect an allow answer.
- Run it with the dangerous payload, expect that tool's deny answer.
- Remove the guard from `bin`, from `hooks/bin` and from the private cache, and turn downloads off. Run the safe payload, expect the exact blocking result.
- Put a program that reads its input, prints nothing and exits 3 in place of the guard, run the safe payload, expect the exact blocking result.
- On Windows, append one byte to `bin/agx.exe`, hold it open without delete sharing, and run session start, so that the replacement fails. Keep the dispatcher, `hooks/fetch-hook.ps1` and the verified guard in the cache. Run the safe payload. Claude Code and Copilot CLI give the blocking result. Codex and Antigravity give the answer of the verified guard, through the dispatcher.
- For Antigravity, remove both programs and run the text in `cmd`, in `cmd` with only the Windows folders on `PATH`, in `cmd` with a native stub `printf.exe` on `PATH`, in `sh`, and in `bash` and `dash` when installed. Expect one valid deny document from each.
- For Codex on Windows, remove the guard and `hooks/run-hook.cmd`, run the safe payload, expect exit code 2.

Add one Windows case that runs the Claude Code session-start text in Windows PowerShell, in PowerShell 7 when installed, and in Git Bash when installed. Expect the same hint from each.

**Step 2: Show that the test can fail**

Run on Windows: `go test -C hooks/go ./internal/conformance -run TestDirectLaunch -count=1` after temporarily removing `-Install` from `hooks/run-hook.cmd`. Expected: FAIL, `bin/agx.exe` is missing after session start. Restore the switch. Repeat with the guard's self-check removed. Expected: FAIL in the outdated-guard case. Restore it.

**Step 3: Fix what the test finds**

Change only the install step from task-5. A fault in the guard needs its own pull request and release first. Different launch text needs its own pull request first, as the Dependency Graph section says. If nothing needs a change, record that.

**Step 4: Run the test to verify it passes**

Run: `go test -C hooks/go ./internal/conformance -run TestDirectLaunch -count=1 -v` Expected: `--- PASS: TestDirectLaunch` with four passing tool subtests.

</details>

### Task 8: Check the four tools live

**ID:** task-8 **Dependencies:** task-7 **Parallel group:** F **Tier:** Standard **Role:** support **Packet review:** yes — it decides whether each form ships **Covers:** Requirements 2, 3, 4, 5, 6

**Target model:** claude-opus-5-6

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `docs/specs/2027-01/fix-windows-hook-launch/temp/live-results.md` (ignored scratch, not committed)

**Acceptance Criteria:**

- [ ] In Claude Code, Copilot CLI, Codex and Antigravity on Windows, a live session reads a harmless file and is denied a fake secret file
- [ ] With the guard removed from the plugin and from a private cache, and downloads off, each tool denies both reads
- [ ] With an outdated guard in `bin` that session start cannot replace, Claude Code and Copilot CLI deny both reads, and Codex and Antigravity deny only the fake secret
- [ ] A resumed Claude Code session in an install without `bin/agx.exe` installs it
- [ ] Each result shows that the staged form answered, by a marker in the staged guard's path or the host's hook log, so an installed Agentics cannot supply the denial
- [ ] Codex reports the same hook hashes before and after `bin/agx.exe` is written
- [ ] On macOS, a live Claude Code session is denied the fake secret
- [ ] The median of 9 launches is recorded for each tool on Windows, and for each launch form on macOS, beside the same measurement of today's form

**Steps:**

<details>
<summary>Steps 1-4: stage, run tools, check trust, record</summary>

**Step 1: Stage the plugin**

The executing agent runs this on the maintainer's Windows PC, from a scratch folder outside the repository. Load the plugin by folder or in a throwaway home directory, so the installed plugins stay as they are. Use a file with a made-up value as the secret.

**Step 2: Run each tool**

One short session per tool with the guard present, one with it missing and one with it outdated. For the outdated case, hold the file open without delete sharing until the session ends, and check afterwards that it is still the outdated one. Expected: the harmless file is read with the guard present, and with an outdated guard only in Codex and Antigravity, through the dispatcher. The fake value never appears in any output.

**Step 3: Check Codex trust**

Ask `codex app-server` for `hooks/list` in a throwaway `CODEX_HOME`, before and after session start writes `bin/agx.exe`. Expected: both `currentHash` values are unchanged. If they change, stop and restore today's Codex form.

**Step 4: Record the results**

Record that `COPILOT_PLUGIN_ROOT` expanded inside `exec`, which GitHub's docs do not promise. Write tool versions, answers and timings to the scratch file, with no machine names or user paths. Windows ARM64 and Windows without Git Bash installed have no machine here, so record them as not verified live.

</details>

### Task 9: Record the decision and update the docs

**ID:** task-9 **Dependencies:** task-8 **Parallel group:** G **Tier:** Standard **Role:** support **Packet review:** no **Covers:** Requirements 3, 4, 5

**Target model:** claude-opus-5-6

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `docs/adr/0028-pre-tool-hooks-launch-agx-directly.md`
- Modify: `docs/adr/0023-agx-is-the-agentics-command-line-tool.md`
- Modify: `docs/adr/0026-the-install-path-is-typescript-on-node.md`
- Modify: `docs/ARCHITECTURE.md`
- Modify: `hooks/README.md`
- Modify: `hooks/REFERENCE.md`
- Modify: `docs/surfaces/claude-code.md`
- Modify: `docs/surfaces/codex.md`
- Modify: `docs/surfaces/copilot-cli.md`
- Modify: `docs/surfaces/antigravity.md`
- Modify: `docs/surfaces/vscode.md`
- Modify: `docs/surfaces/qualification/README.md`
- Modify: `docs/guide/01-setup.md`
- Modify: `docs/guide/10-update-and-troubleshoot.md`

**Acceptance Criteria:**

- [ ] The decision record states the guard's own checksum check on each call, the result per tool for a missing and for an outdated guard, the accepted timeout limit and, separately, the limit for a guard stopped between its answer and its exit
- [ ] The setup guide names Claude Code 2.1.295 as the minimum on every OS, the tested Copilot CLI version, and the VS Code Local harness as unsupported
- [ ] The update guide says to start a new session after an update, and to trust the Codex hooks again
- [ ] Only results recorded in task-8 are called verified
- [ ] `npm run format:check` exits 0
- [ ] `npm run plugin:validate` exits 0

**Steps:**

<details>
<summary>Steps 1-3: find stale text, edit, validate</summary>

**Step 1: Find stale statements**

Run: `git grep -n "run-hook.cmd" -- docs hooks/README.md hooks/REFERENCE.md` Expected: a list of lines. Change those that describe a guarded call, and leave those about session start and fallback.

**Step 2: Edit the docs**

Follow the Documentation impact table. Write the decision record in the form of the neighbouring records.

**Step 3: Validate**

Run: `npm run format:check` and `npm run plugin:validate` Expected: both exit 0. Compare host-specific failures with `CONTRIBUTING.md`.

</details>

---

## Acceptance Criteria

- [ ] The Outcome proof command passes on Windows, and the same test passes on Linux in CI
- [ ] A guarded call on Windows takes at most 100 ms in Claude Code, Copilot CLI and Antigravity, and at most 400 ms in Codex, which starts PowerShell itself
- [ ] `npm run plugin:validate` passes for each pull request
- [ ] Both `Check / Published hooks` jobs pass for each pull request

## Constraints

- **Implementation targets:** Planned from `claude-opus-5-6` in Claude Code, effort not observable, so `medium` is the ladder's documented base. Reviews stay at Opus, following the maintainer's earlier limit on other plans.
- **Performance:** Session start stays inside its 25-second limit. Downloads keep their shared 8-second budget.
- **Compatibility:** Claude Code 2.1.295 or later for `onFailure`. Windows PowerShell 5.1 and PowerShell 7. Windows x64 and ARM64 use the same steps.
- **Dependencies:** none added. Versions stay as pinned in `package.json` and `hooks/go/go.mod`.
- **Non-goals:** protection from programs that can write to the plugin folder, blocking on host timeouts, removing `hooks/run-hook.cmd` or its buffer for Antigravity
- **Verification stop:** the Outcome proof on Windows, the same test on Linux in CI, and one live pass per tool (task-7 and task-8)
- **Optional confidence work:** none
- **User-environment effects:** task-8 runs short, paid sessions with the maintainer's existing sign-ins on the Windows PC and the Mac, and leaves test sessions in their history. The release check before S2 and task-8 download release guards to scratch folders or the user cache. It changes no installed plugin and no global config.
