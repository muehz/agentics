---
derived-from: [intent.md]
---

# Spec: Replace state.tsv and agx flow with a lightweight transition engine and native progress tracking

- **Change:** Replace `state.tsv` and the seven-argument `agx flow log` contract with a five-verb deterministic
  transition engine (`agx flow`, `enter`, `approve`, `done`, `close`), clone-local approved snapshots, Git branch
  config bindings, `plan.md`/`brief.md` task checkboxes, Go-generated `--for <tool>` native tracker updates, and a
  one-line `SessionStart` flow hint.
- **Why now:** Across the 14 committed `docs/specs/**/state.tsv` files at `24360cb0`, 3,721 rows are backed by 81 Go
  files (32 non-test, 8,928 lines) and ~166 KB across seven flow/projection skill references that burden floor models
  while duplicating and fighting native harness plan trackers.
- **Out of scope:** This specification does not modify the three safety guards (`command-guardian`, `release-guardian`,
  `secrets-guardian`), add a `PreToolUse` approval or edit-blocking hook, read or modify `.github/evals/holdout/`, edit
  `hooks/SHA256SUMS` or plugin version fields, or rewrite historical `state.tsv` files in archived work folders.
- **Ask:** Elevated tier (public CLI contract, persisted storage format, and trust-boundary changes); approve this spec
  separately before handoff to `/agentics:decompose`.
- **Risk:** Migrating the Go runtime, skills, conformance rules, eval workspace staging, and active eval banks together
  has a wide blast radius, and edge cases in locking, snapshot invalidation, task parsing, or SQL scoping could block
  valid work or let unapproved work pass.

## Problem Statement

See [intent.md](intent.md) and [ADR 0028](../../../adr/0028-flow-is-a-transition-engine-without-state-tsv.md) for the
full problem capture, council consensus, and approved direction.

The current `agx flow` subsystem writes an append-only nine-column `state.tsv` file per work item (plus
`<work-root>/unassigned/state.tsv`, `ledger.tsv`, and `closed.tsv`) through a seven-argument `agx flow log` CLI with 27
event kinds, 42 `waive` operand heads, patch-id commit accounting, and `plan-readiness` comparison. Skills must carry
complex invocation rules, hash guards (`--expect-blob`, `--entry`), `FLOW_WORK_ROOT` prefixes, and six-statement
Copilot SQL templates while maintaining internal workflow-step clutter inside user-visible native todo lists.

**Binding constraints from `intent.md`:**

- `hooks/go/go.mod` must remain free of external modules (`area-go-require`) so all six platform binaries build with the
  Go standard library and Git only.
- `command-guardian`, `release-guardian`, and `secrets-guardian` stay independent of `internal/flow`; no `PreToolUse`
  approval or edit-blocking hook is added in this version.
- `hooks/SHA256SUMS`, the five plugin version fields, and `.github/evals/holdout/*.md` must never be edited by this
  change (agents must never read or modify holdout files).
- Switch runtime, skills, conformance rules, documentation, eval fixtures, and active eval banks together with no dual
  `state.tsv` compatibility shim ([Charter §12](../../../CHARTER.md#12-no-backwards-compatibility-shims)), respecting
  `skill-file-size` (`24,000` B `SKILL.md`, `30,000` B references) and `skill-repo-independence`.
- Snapshot locking, atomic replacement, `git config` binding, and checkbox updates must work identically on Linux,
  macOS, and Windows (Bash and PowerShell), including concurrent worktrees.

## Solution

**At a glance**

- **Behavior:** `agx flow` computes workflow phase and readiness dynamically from workspace artifacts, clone-local
  approved snapshots, Git branch bindings, and canonical task checkboxes; it never writes `state.tsv` and emits
  harness-ready native tracker updates via `--for <tool>`.
- **Interfaces:** Five CLI verbs (`agx flow`, `enter`, `approve`, `done`, `close`), `--for <tool>` (`plain`, `sql`,
  `tasks`, `update_plan`, `update_steps`), `git config branch.<name>.agentics-flow`, canonical
  `- [ ] Complete <task-id>` checkboxes, fallback `divergences.md`, declarative `WorkspaceSpec.flow` eval fixture
  seeding, and a one-line `SessionStart` flow hint.
- **Files and modules:** Rewritten `hooks/go/internal/flow/` (retaining pure-Go `repo*.go` discovery), updated
  `hooks/go/cmd/hook/` (`main.go`, `startup.go`, tests) and `hooks/BUILD-SHA256SUMS`; new concise contracts
  `skills/execute/references/flow.md` (<8,000 B) and `skills/routing/references/native-plan-tracking.md` (<8,000 B);
  updated skills, conformance families under `.github/tools/src/conformance/domains/skills/`, eval workspace staging
  and fixtures under `.github/tools/src/evals/`, `.gitattributes`, docs, ADR amendment banners, and active skill,
  workspace, and consistency eval banks.
- **Unchanged:** `command-guardian`, `release-guardian`, `secrets-guardian`, `hooks/SHA256SUMS`, plugin manifest
  versions, `local` vs `committed` storage precedence, historical archived `state.tsv` files, and
  `.github/evals/holdout/`.
- **Risk:** Concurrent worktree writes to shared snapshots, branch bindings, or `local` plans and partial-failure
  crashes between `spec.superseded.md` rename and `intent.md` write must fail closed and recover idempotently.

### 1. Storage layout, locking, normalization, and branch binding

#### 1.1 Clone-local storage layout and logical folder containment

Under `<git-common-dir>/agentics/` (resolved via `hooks/go/internal/flow/repo.go` fast discovery / `git rev-parse
--git-common-dir`, shared across all worktrees of the clone and never committed):

```text
<git-common-dir>/agentics/
├── approved/<work-folder>/
│   ├── intent.md          # exact normalized approved snapshot of intent.md
│   ├── spec.md            # exact normalized approved snapshot of spec.md
│   ├── spec.superseded.md # previous approved spec.md kept for diffing after intent change/undo
│   ├── brief.md           # exact normalized approved snapshot of brief.md (excluding status line & ## Divergences)
│   └── plan.md            # first-approval snapshot of plan.md (presence-only; never content-compared or overwritten)
├── locks/
│   ├── bindings.lock                            # serializes branch-config reads/writes and discard sibling scans
│   └── <sha256-of-lowercase-work-folder>.lock   # serializes per-folder validation, snapshots, and checkbox writes
└── work/<work-folder>/    # used only under local storage mode for planning files
```

- **Lexical validation of `<work-folder>` (matching `skills/routing/references/repo-conventions.md` and ADR 0018):**
    - Must be a non-empty, repository-relative POSIX path containing only ASCII letters, digits, `.`, `_`, `-`, and `/`
      (rejecting `#`, `\`, whitespace, control characters, NUL, and absolute paths with exit `2`). Disallowing `#`
      prevents ambiguity with the `#<slices>` binding delimiter.
    - Must have no leading `/`, no trailing `/`, no empty segment (`//`), no `.` or `..` segment, and must not equal
      `.git` or start with `.git/`.
- **Physical containment (matching `hooks/go/internal/flow/located.go` and `repo_unix.go`/`repo_windows.go`):**
    - **Committed candidate (`<repo-root>/<work-folder>`):** Walk existing path components below `<repo-root>` with
      `os.Lstat` and `physicalDir`. Reject any symbolic link, Windows junction, or reparse point, and reject any path
      whose resolved physical location escapes `<repo-root>` or lands inside `<git-common-dir>` / `.git/`, with exit
      `2`.
    - **Local candidate (`<git-common-dir>/agentics/work/<work-folder>`):** Walk existing path components below
      `<git-common-dir>/agentics/work` with `os.Lstat` and `physicalDir`. Reject any symbolic link, Windows junction,
      or reparse point, and reject any path whose resolved physical location escapes `<git-common-dir>/agentics/work`
      (so it can never traverse into `<git-common-dir>/agentics/approved/`, `locks/`, or other Git internals), with
      exit `2`.
    - **Clone-local directory permissions & symlink checks:** On POSIX (Linux and macOS), create
      `<git-common-dir>/agentics/`, `approved/`, `locks/`, and `work/` with `0700` permissions (tightening existing
      `agentics/` or `work/` directories created by earlier `agx` versions to `0700` via `os.Chmod` on mutating
      writes) and create snapshot/lock files with `0600`. On Windows, pass `0700`/`0600` to Go stdlib calls and rely on
      inherited user ACLs plus `repo_windows.go`'s `pathOwnedByCurrentUser` check (no custom Win32 DACL mutation). On
      all platforms, verify via `os.Lstat` (and Windows reparse-point checks via `physicalDir` relative to
      `<git-common-dir>`) that none of `agentics/`, `approved/`, `locks/`, `work/`, or any existing directory
      component **below** `<git-common-dir>` is a symbolic link or Windows junction before opening or writing (exit `2`
      if redirected; ancestors above `<git-common-dir>`, such as `/tmp` -> `/private/tmp` on macOS, remain permitted).
- **Case-canonical lock and binding identity:**
    - The lockfile key hashes `strings.ToLower(<work-folder>)` on every platform so two paths differing only in ASCII
      case always serialize on the same lockfile.
    - On case-insensitive hosts (`windows` and `darwin`), branch-binding and slice-collision comparisons fold ASCII case
      on `<work-folder>`, and `enter` rejects binding a folder whose case-folded spelling differs from an already
      active sibling binding or existing directory on disk (exit `2`).
- **Storage setting resolution (retained from ADR 0017):** First non-empty value among (1) Git config
  `agentics.flowStorage`, (2) environment variable `FLOW_STORAGE`, (3) default `committed`. Any value other than
  `committed` or `local` exits `2` before performing work.
- **Physical folder resolution:** Given `<work-folder>`, check both `<repo-root>/<work-folder>` (`committed`) and
  `<git-common-dir>/agentics/work/<work-folder>` (`local`) for any canonical artifact (`intent.md`, `spec.md`,
  `plan.md`, `brief.md`, `divergences.md`):
    - Present in exactly one store -> use that store regardless of the current storage setting.
    - Present in both stores -> fail closed with exit `2`, naming both directories.
    - Present in neither store -> resolve to the store named by the active storage setting (creating nothing during
      read-only commands).

#### 1.2 Serialization, OS-native locking, and atomic file replacement

All validation and mutating operations serialize under a strict two-level OS kernel lock hierarchy inside
`<git-common-dir>/agentics/locks/` (always acquiring `bindings.lock` **first** and `<folder>.lock` **second** when an
operation needs both, releasing in reverse order, guaranteeing zero deadlocks):

- **Locked operations (complete set):** Every non-read-only command acquires `bindings.lock` **first**, reads (and
  validates or writes) `branch.<current>.agentics-flow` while holding `bindings.lock`, and then acquires
  `<folder>.lock` while still holding `bindings.lock` (releasing `<folder>.lock` then `bindings.lock` on exit). Holding
  both locks in this strict order guarantees that no waiting command can ever operate on a closed or rebound branch:
    1. `agx flow enter <phase> <folder> [--slice ...]` (binding path): under `bindings.lock` -> `<folder>.lock`,
       inspects existing binding, validates slice IDs and active slice collisions across all `refs/heads/*`, writes
       `branch.<current>.agentics-flow`, evaluates preconditions, auto-inserts legacy status lines, and cleans up
       leftover `plan.md` snapshots at `enter decompose`.
    2. `agx flow enter <phase>` (already-bound path): under `bindings.lock` -> `<folder>.lock`, reads the current
       branch binding (exiting `3` if unbound), runs the same active slice-collision scan across `refs/heads/*`
       (catching duplicate slice bindings copied by `git branch -c` with exit `2`), evaluates preconditions,
       auto-inserts legacy status lines, and cleans up leftover `plan.md` snapshots.
    3. `agx flow approve [--undo]`: under `bindings.lock` -> `<folder>.lock`, reads the current branch binding
       (exiting `3` if unbound), then runs the entire pre-validation + snapshot mutation sequence.
    4. `agx flow done [--undo]`: under `bindings.lock` -> `<folder>.lock`, reads the current branch binding (exiting
       `3` if unbound), then runs the entire read + precondition/dependency check + checkbox write sequence.
    5. `agx flow close` and `agx flow close --discard`: under `bindings.lock` -> `<folder>.lock` (when bound),
       enumerates sibling bindings, removes only this folder's direct snapshot files (on `--discard`), and unsets
       `branch.<current>.agentics-flow`.
- **OS-native lock acquisition (`lock_unix.go` and `lock_windows.go`, Go standard library only):**
    - Ensure `<git-common-dir>/agentics/locks/` exists (`0700`) and open `<lock-key>.lock` with
      `os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)`.
    - Acquire an exclusive non-blocking OS kernel lock in a bounded retry loop (25 ms, doubling to 250 ms, max wait
      5 s):
        - **Linux and macOS (`unix`):** `syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)` (retrying
          immediately on `EINTR`, backing off on `EWOULDBLOCK`/`EAGAIN`).
        - **Windows (`windows`):** `LockFileEx` from `kernel32.dll` via `syscall.NewLazyDLL("kernel32.dll")` (matching
          `repo_windows.go`) with `LOCKFILE_EXCLUSIVE_LOCK|LOCKFILE_FAIL_IMMEDIATELY` on byte range `[0, 1)` (backing
          off on `ERROR_LOCK_VIOLATION` / `ERROR_IO_PENDING`).
    - **No stale-lock heuristics and no unlink race:** The lockfile is **never unlinked** on release, so concurrent
      worktrees always lock the exact same underlying file/inode. If a holder crashes or receives `SIGKILL` /
      `TerminateProcess`, the OS kernel automatically releases the lock on process exit—eliminating age-based live-lock
      stealing, PID-reuse races, `OpenProcess` access-denied false negatives, and competing-reclaimer races.
    - After acquiring the lock, overwrite the file with best-effort diagnostic text `pid=<pid> host=<host> ts=<RFC3339UTC>\n`
      (truncated in place); on release, unlock (`LOCK_UN` / `UnlockFileEx`) and close the handle.
    - If still contended past 5 s, read the diagnostic line best-effort and fail closed with exit `1` on `stderr`:
      `flow: folder lock held (<diagnostic or "timed out after 5s">)`.
- **Atomic writes:** Every snapshot write (`approved/...`) and every `plan.md` / `brief.md` checkbox update writes full
  bytes to a unique temporary file in the same parent directory (`<target>.tmp.<pid>.<rand>`), calls `Sync()` and
  `Close()`, and replaces `<target>` with `os.Rename` (on Windows, retrying `os.Rename` up to 5 times with 20 ms
  backoff on transient sharing violations). On error, remove the temp file and leave `<target>` untouched.

#### 1.3 Normalization and comparison rules

When comparing or snapshotting `intent.md`, `spec.md`, or `brief.md`:

1. Split into lines on `\n`, stripping any trailing `\r` and trailing spaces/tabs per line, while tracking fenced code
   blocks (` ``` ` or `~~~`, matching `hooks/go/internal/flow/artifact.go`).
2. For `brief.md` **only**:
    - Exclude the single canonical task status line in the `## Task` **preamble** (matching §4.2: unfenced lines
      directly under `## Task` before the first `- **Files:**`, `- **Acceptance criterion:**`, `- **Verification:**`,
      `- **Constraints:**`, or `### ` line, matching `^- \[[ x]\] Complete [A-Za-z0-9][A-Za-z0-9._-]*$`). If removing
      that line leaves two adjacent empty lines (or an empty line immediately after `## Task` where the status line had
      its own surrounding blank line), drop **one** of those adjacent empty lines so auto-inserting
      `- [ ] Complete brief` into an already-approved legacy brief produces identical normalized bytes.
    - Exclude the `## Divergences` section (from an unfenced `## Divergences` heading to the next unfenced `## ` heading
      or EOF).
3. For `intent.md` and `spec.md`: keep the entire file (no excluded sections).
4. Drop trailing empty lines; terminate each kept line with one `\n`.
5. Two texts match iff their normalized byte sequences are identical.

Line-delta counts (`+<A> -<D>`) for receipts and blocked messages compare the normalized snapshot lines against the
normalized live file lines using a pure-Go line LCS diff (no external `diff` binary required).

#### 1.4 Branch and slice binding in Git config

```text
git config --local branch.<name>.agentics-flow "<work-folder>[#S1[,S2...]]"
```

- **Value grammar:** `<work-folder>` optionally followed by `#` and a comma-separated list of distinct uppercase slice
  IDs matching `^S[0-9]+$` (normalized to uppercase, deduplicated, preserving plan order; empty slice list after `#` is
  invalid and exits `2`).
- **Default branch / detached `HEAD`:** `enter`, `approve`, `done`, and `close` refuse a detached `HEAD` or the
  repository's default branch with exit `2`. Default-branch resolution matches `hooks/go/internal/flow/repo.go:971-998`
  exactly: `refs/remotes/origin/HEAD` (shortened via `symbolic-ref`), falling back to local `refs/heads/main` then
  `refs/heads/master` whether or not a remote exists. Read-only `agx flow` on the default branch or detached `HEAD`
  reports `branch: <name> (default branch — unbound)` (or `(detached HEAD — unbound)`) and exits `0`.
- **Bind-before-precondition on `enter <phase> [folder] [--slice ...]`:**
    1. Validate branch (non-default, non-detached), storage setting, `--slice` syntax, and (when `<folder>` is
       supplied) `<folder>` lexical + physical containment (exit `2` on failure).
    2. Acquire `bindings.lock` first (see §1.2). Inside `bindings.lock`:
        - Inspect existing `branch.<current>.agentics-flow`:
            - When `<folder>` is omitted and the branch is unbound -> exit `3` on `stderr`
              (`blocked: no flow bound to branch <name>; pass <folder> to bind`).
            - When `<folder>` is supplied and the branch is already bound to a **different** `<other>` -> refuse with
              exit `2` (`branch <name> is already bound to <other>; run "agx flow close" first`). Never silently rebind.
            - When `--slice` is supplied and conflicts with an existing binding's slices -> refuse with exit `2`.
        - Acquire `<work-folder>`'s lock while still holding `bindings.lock`.
        - If `--slice` is explicitly passed on `enter`, `plan.md` must exist and every requested slice ID must exist as
          an active (non-retired) `## S<n>` heading in `plan.md` (else exit `2`). If a slice is carried by an existing
          binding while `plan.md` is absent, skip the carried-slice check during `enter intent`, `enter spec`, and
          `enter decompose` so the owner can restore `plan.md`; `enter execute`, `done`, and `enter gate` always require
          `plan.md` and valid active slice(s) (exit `2` on unknown/retired slice, exit `3` if the bound active slice(s)
          contain 0 tasks; `**Lane:** yes` is only required by `execute` for parallel launch packets, not for
          single-slice branch execution).
        - On **both** the binding path (`enter <phase> <folder>`) and the already-bound path (`enter <phase>`), scan
          all `branch.*.agentics-flow` entries in local Git config across currently existing local branches
          (`refs/heads/*`, ignoring stale config sections for deleted branches): if `--slice` or an existing binding
          (such as one copied by `git branch -c`) assigns any slice ID already bound on another existing local branch
          for the same `<work-folder>`, refuse with exit `2` naming the conflicting branch and slice.
        - When `<folder>` (or `--slice` on an unbound/matching-folder branch) was supplied and not yet written, write
          `branch.<current>.agentics-flow` via `git config --local` **before** evaluating phase preconditions, so a
          fresh-clone blocked `enter` still establishes the binding for subsequent `agx flow approve ...`.
- **`agx flow close`:** Under `bindings.lock` -> `<work-folder>`'s lock (when bound), unsets
  `branch.<current>.agentics-flow` (`git config --local --unset`) and prints `closed: <work-folder> on <branch>` to
  `stdout`. Leaves all sibling branch bindings and `approved/<work-folder>/` untouched. Idempotent when already
  unbound (exits `0` with `no active flow bound to <branch>`).
- **Discard cleanup (`agx flow close --discard`):** Used only on a confirmed `gate` Option 4 discard, invoked **from
  the feature worktree while still checked out on the feature branch, BEFORE switching checkouts or deleting the
  branch**. Under `bindings.lock` -> `<work-folder>`'s lock:
    1. Enumerate all existing local branches (`refs/heads/*`) other than `<current>` carrying
       `branch.*.agentics-flow` pointing to `<work-folder>`.
    2. If **zero** other local branches remain bound to `<work-folder>`, delete **only** the known snapshot files
       directly inside `<git-common-dir>/agentics/approved/<work-folder>/` (`intent.md`, `spec.md`,
       `spec.superseded.md`, `brief.md`, `plan.md`, and any orphaned `*.tmp.*` temp files directly in that directory),
       then prune `approved/<work-folder>/` and empty parent directories up to (not including) `approved/` via
       non-recursive `os.Remove`, **stopping successfully when a directory is non-empty** (an expected no-op that leaves
       nested descendant work folders intact). **Never** call recursive `os.RemoveAll`. Complete this direct-snapshot
       cleanup **first** (while `<current>` is still bound, so if removing a direct snapshot file fails partway,
       retrying `agx flow close --discard` still resolves `<work-folder>` and finishes cleanup).
    3. Only after direct-snapshot deletion succeeds (or is skipped because sibling bindings exist), unset
       `branch.<current>.agentics-flow`.

### 2. Five-verb `agx flow` CLI contract

#### 2.1 Commands, flags, streams, and exit codes

| Command | Arguments & Flags | Purpose |
| --- | --- | --- |
| `agx flow` | `[--for <tool>]` | Read-only status: bound folder, storage mode, artifact approval states, task counts, dirty-tree warning, computed `Next: <phase>`, and optional tracker output. |
| `agx flow enter` | `<phase> [folder] [--slice S1[,S2]] [--for <tool>]` | Validates branch/binding, binds `[folder]` if supplied, enforces `<phase>` preconditions, auto-inserts missing status lines on legacy/standalone `execute`, and prints ready tasks + tracker hydration. `<phase>` is `intent`, `spec`, `decompose`, `execute`, or `gate`. |
| `agx flow approve` | `<artifact>... [--undo]` | Records or withdraws approvals in chain order. `<artifact>` is one or more of `intent`, `spec`, `plan`, `brief` (accepts `.md` suffix too). |
| `agx flow done` | `<task-id> [--undo] [--for <tool>]` | Flips `- [ ] Complete <task-id>` to `- [x]` (or back to `- [ ]` with `--undo`) in the active task artifact (`plan.md` or `brief.md`), recomputes ready tasks, and prints the tracker update. |
| `agx flow close` | `[--discard]` | Unsets current branch binding; with `--discard`, removes `approved/<work-folder>/` first when no sibling branch remains bound. |

**Output stream contract (strict separation):**

- **Exit `0`:** All normal output (status report, `enter` ready list + `--for` tracker payload, `approve` receipts,
  `done` status + `--for` tracker update, `close` confirmation) writes to **`stdout`**; `stderr` is empty.
- **Exit `3` (blocked precondition):** All blocked diagnostics (`blocked:`, `diff:`, `next:`) write to **`stderr`**;
  `stdout` is empty, so callers never mistake a blocked response for an executable `--for` tracker payload.
- **Exit `1` and `2`:** All usage, validation, binding, parser, and I/O errors write to **`stderr`**; `stdout` is
  empty (except if an unexpected I/O error interrupts a multi-target `approve` mid-write, in which case already-committed
  receipts print to `stdout` and the error prints to `stderr`).

**Exit codes (closed set):**

| Code | Meaning |
| --- | --- |
| `0` | Success (`enter`: go; `agx flow`: read-only report printed, whether bound or unbound). |
| `1` | Usage error (unknown subcommand/flag, invalid `--for` value, missing `<task-id>` on `done`, unexpected I/O or lock timeout error). On missing `<task-id>` for `done`, `stderr` lists open in-scope task IDs before exiting `1`. |
| `2` | Invalid input, invalid storage setting, path outside containment / symlink / junction / `.git/` / local store, dual-store folder conflict, refused bind (default branch, detached `HEAD`, conflicting folder/slice binding, unknown or retired slice ID, slice collision), combining `brief` with full-chain targets, `approve brief` on full-chain folder, `approve plan` on brief folder, unknown or out-of-slice `<task-id>` on `done`, missing canonical status line on `done`, or malformed artifact structure (cyclic deps, duplicate task IDs, malformed `Complete` checkbox, partial checkbox state). |
| `3` | Blocked workflow precondition (`enter` without folder on unbound branch, `enter` unmet phase precondition, active plan/slice with 0 in-scope executable tasks or slicing-only plan on `execute`/`gate`, headerless `plan.md` with unproven provenance, `approve`/`approve --undo` or `done` run on an unbound feature branch, `approve` blocked by missing/unapproved/changed/superseded upstream artifact or 0-task plan, `done` blocked by missing/stale approval or unticked dependency). |

#### 2.2 Snapshot invalidation, batch atomicity, `--undo`, and receipts

All operations (`approve` and `approve --undo`) acquire `bindings.lock` first, refuse the default branch or detached
`HEAD` with exit `2`, and refuse an unbound feature branch with exit `3` on `stderr`
(`blocked: no flow bound to branch <name>; run "agx flow enter <phase> <folder>" first`). Once bound, they acquire
`<work-folder>`'s lock while holding `bindings.lock`:

- **Pre-validation and chain-order execution on `agx flow approve <a1> [a2 ...]`:**
    1. Deduplicate and sort targets into canonical chain order (`intent`, `spec`, `plan`, `brief`). Reject combining
       `brief` with `intent`/`spec`/`plan` (exit `2`).
    2. Classify the folder using §3's provenance rules and **pre-validate every target in the batch sequentially by
       simulating the post-target snapshot state before mutating any file on disk** (all-or-nothing on
       validation/precondition failure: if any target fails pre-validation, write zero snapshots and exit `2` or `3` with
       diagnostics on `stderr`). Initialize simulated `intentValid` and `specValid` from current disk vs snapshot state,
       then validate each sorted target in order:
        - `intent`: `intent.md` must exist as a regular file (else exit `3`). If live normalized `intent.md` differs
          from existing `approved/.../intent.md` (or no `intent.md` snapshot exists yet), set simulated
          `intentValid = true` and simulated **`specValid = false`** (because applying `intent` will supersede
          `approved/.../spec.md`!).
        - `spec`: `spec.md` must exist as a regular file (else exit `3`). If `intent.md` is required by §3, require
          simulated `intentValid == true` (else exit `3`: `intent.md must be approved first`). Set simulated
          `specValid = true`.
        - `plan`: Forbidden on the brief path (exit `2`). `plan.md` must exist and parse cleanly with `>=1` valid
          executable task (0 tasks or slicing-only -> exit `3`; malformed -> exit `2`). On the full-chain path
          (including when `plan.md` carries `derived-from:` naming `spec.md` or `intent.md`), require simulated
          `specValid == true` AND (when `intent.md` is required) simulated `intentValid == true` (else exit `3`; thus
          `approve intent plan` with a changed `intent.md` fails pre-validation with exit `3` because `intent`
          invalidates `spec.md`, writing zero snapshots).
        - `brief`: Forbidden on the full-chain path—including when any live or snapshotted `intent.md`/`spec.md` exists
          or `plan.md` declares full-chain `derived-from:` (exit `2`: full chain takes precedence). `brief.md` must
          exist and parse with a valid `## Task` section (else exit `3` or `2`).
    3. After pre-validation passes, apply each target sequentially:
        - `intent`:
            - If `approved/.../intent.md` exists and its normalized bytes equal live `intent.md`: idempotent no-op;
              print `approved: intent.md (<N> lines, unchanged)`.
            - Otherwise: if `approved/.../spec.md` exists, atomically rename it to `approved/.../spec.superseded.md`
              **first**; then atomically write normalized `intent.md` to `approved/.../intent.md`.
        - `spec`:
            - Atomically write normalized `spec.md` to `approved/.../spec.md` (removing `spec.superseded.md` if
              present).
            - If `approved/.../plan.md` already exists, append the receipt line:
              `plan approval retained; run "agx flow approve plan --undo" if tasks must change`.
        - `plan` (first-approval-only):
            - If `approved/.../plan.md` **already exists**: do **not** overwrite the original snapshot; print
              `approved: plan.md (already approved; first snapshot retained)`.
            - Otherwise: atomically write `plan.md` to `approved/.../plan.md` and print `approved: plan.md (<N> lines)`.
        - `brief`:
            - Atomically write normalized `brief.md` (excluding its status line and `## Divergences`) to
              `approved/.../brief.md`.
- **`agx flow approve <artifact>... --undo`:**
    - `intent --undo`: if `approved/.../spec.md` exists, atomically rename it to `approved/.../spec.superseded.md` first;
      then remove `approved/.../intent.md`.
    - `spec --undo` / `plan --undo` / `brief --undo`: remove the corresponding `approved/.../<artifact>.md` snapshot
      (idempotent if already absent). Never unticks checkboxes in `plan.md` or `brief.md`.
- **Visible approval receipt format (`stdout` on exit `0`):**

```text
approved: spec.md (212 lines)
approved: spec.md (212 lines, +4 -1 since last approval)
plan approval retained; run "agx flow approve plan --undo" if tasks must change
next: decompose
```

- **Blocked output format (`stderr` on exit `3`):**

On Linux and macOS (POSIX single-quote escaping `'\''`):

```text
blocked: spec.md changed since approval (+4 -1)
diff: git diff --no-index -- '<abs-approved-spec-path>' '<abs-live-spec-path>'
next: spec
```

On Windows (`runtime.GOOS == "windows"`), matching `hooks/go/cmd/hook/startup.go`'s exact quoting rules (escaping
straight `'` and all four PowerShell curly single-quote delimiters `‘`, `’`, `‚`, `‛` on PowerShell, and `'\''` on
Bash) so users in either shell can paste verbatim without shell detection guesswork:

```text
blocked: spec.md changed since approval (+4 -1)
diff (PowerShell): git diff --no-index -- '<ps-quoted-approved-path>' '<ps-quoted-live-path>'
diff (Bash):       git diff --no-index -- '<posix-quoted-approved-path>' '<posix-quoted-live-path>'
next: spec
```

If either absolute path contains any control character (`unicode.IsControl`, including newlines) or invalid UTF-8, omit
the copy-pasteable `diff:` line(s) and print Go-quoted diagnostic paths (`approved snapshot: %q` and `live file: %q`)
instead so untrusted path characters can never break out of shell quoting or inject forged lines onto `stderr`.

#### 2.3 Complete `agx flow done <task-id> [--undo] [--for <tool>]` contract

All checks acquire `bindings.lock` first, read the current branch binding, and hold `<work-folder>`'s lock alongside
`bindings.lock` for the full command (releasing `<work-folder>`'s lock then `bindings.lock`):

1. Missing `<task-id>` -> print open in-scope task IDs to `stderr` (or `none`) and exit `1`.
2. Default branch or detached `HEAD` -> exit `2` on `stderr`.
3. Unbound branch -> exit `3` on `stderr` (`blocked: no flow bound to branch <name>`).
4. Evaluate `enter execute` preconditions (upstream approvals + plan/brief approval + valid active task artifact; never
   auto-inserting status lines during `done`). If any approval or required artifact is missing or stale -> exit `3` on
   `stderr` without modifying any file.
5. Parse active task artifact (`plan.md` or `brief.md`). Malformed structure or unknown/retired bound slice ->
   exit `2` on `stderr` (active bound slice with 0 tasks -> exit `3` on `stderr`).
6. Resolve `<task-id>`:
    - Not found in the active artifact -> exit `2` on `stderr`, listing valid in-scope task IDs.
    - Found outside the branch's bound `#S<n>` slice(s) -> exit `2` on `stderr`, naming the task's slice and bound
      slice(s).
    - Found but missing a canonical status line -> exit `2` on `stderr`
      (`task <id> has no canonical status line; run "agx flow enter execute" first`).
7. **On `done <task-id>` (marking complete):**
    - Check every declared dependency `<dep>` of `<task-id>` (both in-scope and external-slice tasks in the resolved
      active `plan.md`): if any `<dep>` is still unticked `[ ]`, refuse with exit `3` on `stderr`
      (`blocked: <task-id> waits on unticked dependency <dep>` — naming its slice if external, e.g.,
      `in slice S1; merge S1 into this branch first`).
    - If `<task-id>` is already `[x]`: idempotent no-op on disk; print status (`<task-id> done (already done)`) +
      `--for <tool>` output to `stdout`, exit `0`.
    - Otherwise atomically flip `- [ ] Complete <task-id>` -> `- [x] Complete <task-id>`, recompute ready tasks, and
      print status + `--for <tool>` output to `stdout`, exit `0`.
8. **On `done <task-id> --undo` (reopening):**
    - If `<task-id>` is already `[ ]`: idempotent no-op on disk; print status (`<task-id> pending (already pending)`) +
      `--for <tool>` output to `stdout`, exit `0`.
    - Otherwise atomically flip `- [x] Complete <task-id>` -> `- [ ] Complete <task-id>` (never silently unchecking
      other tasks). If any in-scope dependent task is still `[x]`, include
      `warning: dependent task(s) still marked done: <ids> — run "agx flow done <id> --undo" if invalidated` in `stdout`,
      and emit the `--for <tool>` update returning `<task-id>` to `pending`, exit `0`.

#### 2.4 Read-only `agx flow` output and dirty-tree warning

```text
flow:     docs/specs/2026-12/refactor-flow-progress-tracking (committed)
branch:   refactor/flow-progress-tracking
intent:   approved (202 lines)
spec:     approved (340 lines)
plan:     approved — 3/5 tasks done
  [x] task-1: Rewrite internal/flow storage and locks
  [x] task-2: Implement five-verb CLI and transition table
  [x] task-3: Add --for tracker formatters
  [ ] task-4: Update SessionStart hint (ready)
  [ ] task-5: Migrate skills and conformance (waiting on: task-4)
warning:  working tree has uncommitted changes with unticked tasks
next:     execute (ready: task-4)
```

`(waiting on: ...)` displays **only unticked dependencies** (already-completed `[x]` prerequisites are omitted).

When all in-scope tasks are ticked and upstream approvals match:

```text
next:     gate (or finish the PR if gate already passed)
```

When the branch has no bound flow, `agx flow` exits `0` and prints:

```text
branch:   feat/quick-fix
flow:     none bound
next:     intent (or execute fix if small-fix signals hold)
```

#### 2.5 `SessionStart` one-line orientation hint

`hooks/go/cmd/hook/startup.go` (`writeStartupHint`) reads stdin JSON once (bounded to `1 MiB`, preserving
`freshCopilotSession` gating on Copilot), resolves working directory `wd` from the payload before falling back to the
process directory:

1. `cwd` (non-empty absolute string, matching Claude Code, Codex, Copilot, and Antigravity payloads),
2. else `workspacePaths[0]` (non-empty absolute string, matching Antigravity's payload in
   `hooks/go/internal/provider/antigravity.go`),
3. else `os.Getwd()`.

It then calls read-only `flow.StartupSummary(wd, os.Getenv)`:

- Returns `""` (fail-open, zero error output) when `wd` is empty or not in a Git repo, on the default branch or
  detached `HEAD`, on an unbound branch, on a storage conflict, or on any I/O or parse error.
- **Strict allowlist validation before injection:** Before formatting the `Flow:` line, `StartupSummary` re-validates
  every interpolated token strictly (`^[A-Za-z0-9._-]+$` for `<folder-basename>` and `<task-id>`, `^S[0-9]+$` for each
  slice ID, closed enum `{intent, spec, decompose, execute, gate}` for `<next-phase>`), rejecting any control
  character, newline, or non-ASCII byte (returning `""` fail-open if any token fails validation). Cap the emitted
  `Flow:` line at `<= 160` bytes: if longer, truncate `<folder-basename>` (down to at least 1 character) so the full
  line fits within 160 bytes while keeping trailing phase/count/next tokens intact; if the remaining tokens alone still
  exceed 160 bytes, return `""` (fail-open).
- When an unambiguous bound flow resolves, appends one newline and one summary line to `hint` in the existing provider
  JSON envelope (`ClaudeCode`/`Codex` `hookSpecificOutput.additionalContext`, `Copilot` `additionalContext`,
  `Antigravity` `injectSteps[0].systemMessage.systemMessage`):
    - With tasks (`execute` or `gate` phase):
      `Flow: <folder-basename> · <next-phase> · <done>/<total> · next <first-ready-task-or-gate>` (adding `[<slices>]`
      when slice-bound).
    - Before tasks exist (`intent`, `spec`, `decompose`): `Flow: <folder-basename> · <next-phase>`.
- Existing hook matchers stay unchanged (`startup` on Claude Code and Codex; `freshCopilotSession` on Copilot;
  `SessionStart` on Antigravity), so no new hook registration is required.

### 3. Delivery paths, provenance, `enter` preconditions, and `Next:` derivation

#### 3.1 Provenance and path classification

`agx flow` parses YAML frontmatter (`---` ... `---`) or top-of-file `derived-from:` lines in `spec.md` and `plan.md`
(matching `plan-template.md` and `spec.md`). A `derived-from:` value other than `none` naming `intent.md` or `spec.md`
binds provenance even when that upstream file was deleted on a fresh clone.

Every bound folder classifies into one active path in strict precedence order:

1. **Full chain:** Any of `intent.md`, `spec.md`, `approved/.../intent.md`, or `approved/.../spec.md` exists, **OR**
   `plan.md` exists with `derived-from:` naming `spec.md` or `intent.md`. Any retained `brief.md` (and
   `approved/.../brief.md`) is ignored.
    - Within full chain, **`intent.md` is required** iff `intent.md` exists, OR `approved/.../intent.md` exists, OR
      `spec.md` or `plan.md` has `derived-from:` naming `intent.md`. Otherwise (e.g., `spec.md` authored spec-first with
      `derived-from: none` or without `intent.md`, and no `intent.md` file or snapshot exists), `intent.md` is not
      required (spec-first flow).
2. **Brief middle path:** `brief.md` or `approved/.../brief.md` exists and the folder is not classified as full chain.
3. **Standalone plan:** `plan.md` or `approved/.../plan.md` exists, `plan.md` explicitly carries `derived-from: none`
   (in YAML frontmatter or top-of-file metadata header, matching ADR 0028), and the folder is not classified as full
   chain or brief. A headerless `plan.md` (missing `derived-from:` with no `intent.md`, `spec.md`, `brief.md`, or
   upstream snapshot) has unproven provenance: `enter execute`, `enter gate`, and `approve plan` block with exit `3` on
   `stderr` (`blocked: plan.md has no derived-from header; add "derived-from: none" for a standalone plan or restore the
   upstream spec.md`, `next: decompose`), while `enter intent`, `enter spec`, and `enter decompose` remain allowed
   (`exit 0`) so the owner can add `derived-from: none` or restore the upstream artifact.
4. **Empty folder (new flow):** None of `intent.md`, `spec.md`, `plan.md`, `brief.md`, nor any of their snapshots exist.

**Missing-file-with-snapshot rule:** If `approved/.../<artifact>.md` exists while `<artifact>.md` is absent on disk,
entering any **downstream** phase that requires `<artifact>.md` to be approved (`spec` when `intent.md` is missing;
`decompose`/`execute`/`gate` when `intent.md` or `spec.md` is missing; `execute`/`gate` when `plan.md` or `brief.md`
is missing) blocks with exit `3` (`blocked: <artifact>.md is missing but has an approval snapshot; restore
<artifact>.md or run "agx flow approve <artifact> --undo"`, `next: <owning-phase>`). Re-entering the **owning** phase
(`enter intent` when `intent.md` or `brief.md` is missing; `enter spec` when `spec.md` is missing; `enter decompose`
when `plan.md` is missing) is allowed so the owner can restore or withdraw the missing artifact, with two exact rules
for snapshots:

1. A retained `approved/.../brief.md` under full-chain precedence is ignored everywhere.
2. A leftover `approved/.../plan.md` during `agx flow enter decompose` when `plan.md` is absent is deleted under the
   locks ONLY when zero other existing local branches are bound to `<work-folder>`; if another local branch is bound,
   `enter decompose` blocks with exit `3` so a sibling worktree cannot delete shared plan approval.

#### 3.2 Independent per-phase `enter <phase>` precondition table

`agx flow enter <phase>` checks whether `<phase>` is legal to enter (supporting revisions, recovery of missing owned
artifacts, re-planning, and resume on already-completed plans). It does **not** require `<phase>` to equal computed
`Next:`.

If `[folder]` is omitted on an unbound branch, `enter` exits `3`
(`blocked: no flow bound to branch <name>; pass <folder> to bind`).

| `enter` phase | Preconditions enforced by Go (exit `0` go; exit `3` blocked; exit `2` malformed/invalid) |
| --- | --- |
| `intent` | Valid bound feature branch. Always allowed (initial intent/brief capture, revision, restoring/withdrawing a missing `intent.md`/`brief.md`, or promoting a brief to full chain). |
| `spec` | If `intent.md` is required by §3.1, `intent.md` must exist and match `approved/.../intent.md` (missing `intent.md` with snapshot blocks `3`). If no `intent.md` is required (empty folder, spec-first flow, or promoting a brief directly to spec-first), allowed (`0`). Allowed when `spec.md` is already approved or missing (so `spec` can revise, restore, or undo `spec.md`). |
| `decompose` | **Full chain:** `spec.md` must exist and match `approved/.../spec.md`, AND if `intent.md` is required by §3.1, `intent.md` must exist and match `approved/.../intent.md`. Missing referenced upstream files block (`3`). Applies the leftover `approved/.../plan.md` cleanup rule above. Allowed when `plan.md` is already approved (for re-planning/adding tasks). **Brief path:** blocked (`3`: brief path has no `decompose` phase; promote via `/agentics:intent` if multi-task). **Standalone plan / Headerless `plan.md` / Empty folder:** allowed (`0`) for explicit standalone plan intake (`derived-from: none`) or repairing missing `derived-from:` provenance. |
| `execute` | **Full chain:** `intent.md` (when required) and `spec.md` exist and match their snapshots; `plan.md` exists, parses cleanly, has `>=1` in-scope executable task (non-empty, non-slicing-only; 0 in-scope tasks exits `3`, unknown/retired slice exits `2`), and `approved/.../plan.md` exists. Allowed even when all in-scope tasks are already `[x]` (for resuming/reopening/inspecting). **Brief path:** `brief.md` exists, matches `approved/.../brief.md`, and parses with a valid `## Task` section. **Standalone plan:** `plan.md` exists, parses cleanly, has `>=1` in-scope task, and `approved/.../plan.md` exists. **Empty folder:** blocked (`3`). Auto-inserts missing status lines on legacy/standalone plans or briefs per §4.2. |
| `gate` | All `enter execute` preconditions hold (without auto-inserting status lines—a missing status line exits `2`), **AND** every in-scope task status box (`plan.md` for bound slice(s) or whole plan, or `brief.md`'s single box) is ticked `[x]`. Empty, slicing-only, and zero-task active slices exit `3`; unknown/retired slices exit `2`. |

#### 3.3 Computed `Next:` phase derivation (read-only guidance)

`agx flow` and receipts compute the single recommended `next:` phase as the earliest unfinished stage on the active
path:

| Path & observed state | Computed `next:` |
| --- | --- |
| Empty folder | `intent` (explicit spec-first or standalone-plan callers still enter via `enter spec` or `enter decompose`) |
| Full chain: `intent.md` required and missing, unapproved, or changed | `intent` |
| Full chain: `intent.md` ok (or spec-first), `spec.md` missing, unapproved, or changed | `spec` |
| Full chain: upstream approvals ok; `plan.md` missing, slicing-only/0 in-scope tasks, or lacks first approval | `decompose` |
| Brief path: `brief.md` missing, unapproved, or changed | `intent` |
| Standalone plan: `plan.md` missing, 0 in-scope tasks, or lacks first approval | `decompose` |
| Any path: upstream + plan/brief approval ok; `>=1` unticked in-scope task | `execute` |
| Any path: upstream + plan/brief approval ok; `>=1` in-scope task and all ticked `[x]` | `gate` |

**`flow unavailable` posture (amending ADR 0020):** When `agx` cannot run in a session with a shell (missing launcher,
unsupported platform, denied by hook), read-only orientation (`routing`, `recall`) reports `flow unavailable: <reason>`
and reads artifacts directly; mutating `execute` runs stop before any edit or dispatch; `gate` on a bound/work-folder
branch reports `Flow check: not run (flow unavailable: <reason>)` and holds completion until `agx` runs.

### 4. Canonical `plan.md` / `brief.md` checkbox contract and parser

#### 4.1 Canonical task format

In `plan.md` (updating `skills/decompose/references/plan-template.md`, compatible with Prettier `proseWrap: always`):

```markdown
### Task 3: Add --for tracker formatters

- [ ] Complete task-3

**ID:** task-3 **Dependencies:** task-1, task-2 **Parallel group:** B **Tier:** Standard **Role:** outcome **Packet
review:** no **Covers:** spec.md §5

**Acceptance Criteria:**

- `--for sql` emits plan-scoped SQL touching only rows owned by the active work folder.
- `--for update_steps` folds plans larger than 12 tasks into at most 12 rows.
```

In `brief.md` (updating `skills/intent/references/brief.md`), directly under `## Task`:

```markdown
## Task

- [ ] Complete brief

- **Files:** ...
```

#### 4.2 Parser rules (pure Go, fenced-code-block-aware)

- Scan lines outside fenced code blocks (` ``` ` / `~~~`).
- **Slices (`plan.md`):** Track current `## S<n>` heading (case-insensitive `S<n>` normalized uppercase; any heading
  whose body begins with `Retired:` before the next heading is marked retired and excluded from active slices).
- **Tasks (`plan.md`):** Each `### Task` heading starts a task:
    - **ID resolution:** First `**ID:** <token>` field in the task's metadata block (first whitespace-delimited token
      after `**ID:**` that does not begin with `**`). If absent, fall back to the first whitespace-delimited token
      after `### Task` (trimming any trailing `:`), prefixing `task-` when that token is purely ASCII digits
      (`### Task 3: ...` -> `task-3`; `### Task auth-1: ...` -> `auth-1`). This replaces `planscope.go`'s old
      `headingTaskID` helper (which returned raw `"3"`).
    - **Title:** Heading text after `### Task <token>: ` (or `### Task <token>`), trimmed.
    - **`**Dependencies:**` parsing (single-line and multi-line safe):** Scan task metadata paragraphs (before any
      `#### ` subheading, `**Files:**`, `**Acceptance Criteria:**`, or `**Steps:**`) for `**Dependencies:**`. First
      join the contiguous wrapped lines of that metadata paragraph (up to the next blank line, heading, or list item)
      with single spaces so wrapped bold labels like `**Packet\nreview:**` become `**Packet review:**`. Then capture
      text starting after `**Dependencies:**` through the earliest next bold metadata marker (`**<Label>:**`, regex
      `\*\*[^*]+:\*\*`) or end of paragraph. Trim whitespace; case-insensitive `none` or empty yields zero dependencies;
      otherwise split on `,`, trim each item and strip optional surrounding backticks, and require each ID to match
      `^[A-Za-z0-9][A-Za-z0-9._-]*$`.
- **Canonical status line regex (task preamble only):** `^- \[([ x])\] Complete ([A-Za-z0-9][A-Za-z0-9._-]*)$`.
    - Both the canonical detector and the malformed-status-line detector scan **only the task preamble**: in `plan.md`,
      unfenced lines directly under `### Task ...` **before** the first `**Files:**`, `**Acceptance Criteria:**`,
      `#### Acceptance criteria`, `**Steps:**`, `#### `, or `<details>` line; in `brief.md`, unfenced lines directly
      under `## Task` **before** the first `- **Files:**`, `- **Acceptance criterion:**`, `- **Verification:**`,
      `- **Constraints:**`, or `### ` line. Any legacy `- [ ]` acceptance-criteria checkboxes (even one phrased
      `- [ ] Complete migration` or `- [ ] Complete migration documentation`) sit below the preamble and are **never**
      matched or flagged.
    - **Malformed `Complete` checkbox detection (preamble only):** Any unfenced line inside the task preamble matching
      `^- \[[ xX]\]\s+Complete\b` that does **not** match the exact canonical regex (e.g., `[X]`, trailing words,
      invalid ID) fails with exit `2` rather than being ignored as absent.
    - Multiple canonical status lines in one task preamble, a status-line `<id>` disagreeing with the task's ID (for
      `brief.md`, any valid `<id>` is accepted and becomes the brief's task ID, defaulting to `brief`), duplicate task
      IDs, cyclic dependency edges, or references to unknown task IDs all exit `2` naming the offending task/line.
- **Legacy and standalone auto-insertion on `enter execute`:**
    - If `plan.md` has `>=1` `### Task` heading (or `brief.md` has `## Task`) and **zero** canonical status lines (and
      zero malformed `Complete` lines) in task preambles, `enter execute` inserts `- [ ] Complete <task-id>` directly
      below each task heading (matching surrounding blank-line spacing so `brief.md` normalization in §1.3 stays
      byte-identical to its approved snapshot!), writes atomically under the folder lock, and prints
      `inserted <N> task status lines into <path>`.
    - If **some** tasks have canonical status lines and others lack them, `enter execute` refuses with exit `2` naming
      the missing tasks rather than guessing completion state.
- **Slice scoping and external-slice dependencies:**
    - When the branch binding carries `#S1[,S2]`, every bound slice ID must exist in `plan.md` and be non-retired
      (unknown or `Retired:` slice IDs exit `2`). If the bound active slice(s) contain 0 executable tasks,
      `enter execute`, `done`, and `enter gate` exit `3` (`next: decompose` — never passing `gate` vacuously).
    - Only tasks under the bound slice(s) are in scope for ready-task listing, `done`, `--for <tool>` projection, and
      `enter gate` completion checks. Calling `done` on an out-of-slice task exits `2`.
    - When an in-scope task depends on a task `<dep>` in another slice `S1`, Go inspects `<dep>`'s checkbox in the
      **resolved active `plan.md`** (working-tree `<repo-root>/<work-folder>/plan.md` under `committed` storage, or
      `<git-common-dir>/agentics/work/<work-folder>/plan.md` under `local` storage — identical to §2.3): if `[x]`
      (e.g., after `S1` merged into the base and the base merged into this branch, or completed in shared `local`
      storage), the dependency is satisfied; if `[ ]`, the task renders as `(waiting on external: <dep> in S1)` and
      `agx flow done` blocks it with exit `3` until `<dep>` is ticked (and `parallel-lanes.md` still requires verifying
      lane merges before dispatching dependent slices).
- **Dropped tasks:** When the user drops a task mid-run, the controller removes its `### Task` section and
  `## Task index` row, updates or drops dependent tasks per user direction, and records the drop + reason in
  `## Divergences`. No third checkbox state exists in Go.
- **Completion timing & commit cadence:** The controller runs `agx flow done <task-id> --for <tool>` **only after**
  controller verification AND review-group quality review clear (or an explicitly waived review), never on raw
  implementer `DONE`, and never amending a task commit. If a later review, `gate`, or `triage` rejects a completed task,
  immediately run `agx flow done <task-id> --undo --for <tool>`. Under `committed` storage, commit the updated active
  task artifact (`plan.md` or `brief.md`) in an artifact-only commit at the review-group or wave boundary (and before
  handoff). Under `local` storage, never stage or commit it.

### 5. `--for <tool>` native tracker generation and streamlined sync protocol

`--for <tool>` is accepted on `agx flow`, `agx flow enter execute`, and `agx flow done <task-id> [--undo]`.

Let `<scope>` equal `<work-folder>` for whole-plan/brief runs, or `<work-folder>#<S1[,S2]>` for slice-bound runs (so
two slices sharing a session never prune each other's tracker rows).

**Untrusted Markdown sanitization (all `--for` targets):** Before emitting task `title` or summary text parsed from
`plan.md` / `brief.md` in any `--for` formatter, Go applies these steps in order: (1) replace `\r`, `\n`, `\t`, and
runs of whitespace with single spaces and trim, (2) strip NUL (`\x00`) and all remaining ASCII control characters
(`< 0x20`, `0x7F`), (3) bound `title` to `<= 200` Unicode characters and the untrusted summary body to `<= 500` Unicode
characters (never truncating line 1's `agentics-flow:<scope>` ownership header), and (4) in `--for sql`, apply strict
SQLite string-literal escaping (doubling `'` only, with no backslash escaping).

#### 5.1 Exact generated payloads per `--for <tool>` target

**1. `--for plain` (default; also used when Copilot exposes `update_todo` without `sql`):**

On `enter execute` / `agx flow`:

```text
tasks (1/3 done):
  [x] task-1: Rewrite internal/flow storage and locks
  [ ] task-2: Implement five-verb CLI (ready)
  [ ] task-3: Add --for formatters (waiting on: task-2)
ready: task-2
```

On `done task-2`:

```text
task-2 done (2/3)   ready: task-3
tracker: mark [task-2] done
```

On `done task-2 --undo`:

```text
task-2 pending (1/3)   ready: task-2
tracker: mark [task-2] pending
```

**2. `--for sql` (Copilot CLI; VS Code when live `sql` with `todos` table is detected):**

- **Row ID:** `<flow12>:<task-id>`, where `<flow12>` is the first 12 lowercase hex characters of `SHA-256(<scope>)`.
- **Ownership header line:** Exact first line `agentics-flow:<scope>` followed by `\n` and the concise task summary
  (all SQL strings single-quote escaped by Go).
- **Exact case-sensitive ownership matching (ZERO `LIKE`):** Every `WHERE` clause in the emitted SQL uses binary
  exact comparison (`=` against `'agentics-flow:<scope>'` or `substr(...)` up to `char(10)`), eliminating prefix
  collisions (`fix` vs `fix-more`), `_` wildcards (`a_b` vs `axb`), and ASCII case folding (`Fix` vs `fix`).
  Dependency cleanup deletes **only** `todo_deps` rows whose `todo_id` belongs to `<scope>`, and obsolete-todo cleanup
  skips any row still referenced by another scope's `todo_deps.depends_on` so reconciliation can never remove another
  plan's or sibling slice's dependency edge.
- **On `agx flow enter execute --for sql` (preflight collision guard + full one-way reconciliation):**

```sql
-- Preflight: run first; if conflicts > 0, abort SQL sync and fall back to plain checklist
SELECT count(*) AS conflicts FROM todos
  WHERE id IN ('a1b2c3d4e5f6:task-1', 'a1b2c3d4e5f6:task-2', 'a1b2c3d4e5f6:task-3')
    AND NOT (IFNULL(description, '') = 'agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking'
             OR substr(IFNULL(description, ''), 1, length('agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking') + 1)
                = 'agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking' || char(10));

-- Reconcile scope a1b2c3d4e5f6 (run only when conflicts = 0)
INSERT INTO todos (id, title, description, status)
  VALUES ('a1b2c3d4e5f6:task-1', 'Task 1: Rewrite storage', 'agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking' || char(10) || '...', 'done')
  ON CONFLICT(id) DO UPDATE SET title = excluded.title, description = excluded.description, status = excluded.status
  WHERE (IFNULL(todos.description, '') = 'agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking'
         OR substr(IFNULL(todos.description, ''), 1, length('agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking') + 1)
            = 'agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking' || char(10));
-- ...one UPSERT per in-scope task ('done' for [x], 'pending' for [ ])...
DELETE FROM todo_deps
  WHERE todo_id IN (SELECT id FROM todos WHERE IFNULL(description, '') = 'agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking'
                    OR substr(IFNULL(description, ''), 1, length('agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking') + 1)
                       = 'agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking' || char(10));
DELETE FROM todos
  WHERE (IFNULL(description, '') = 'agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking'
         OR substr(IFNULL(description, ''), 1, length('agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking') + 1)
            = 'agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking' || char(10))
    AND id NOT IN ('a1b2c3d4e5f6:task-1', 'a1b2c3d4e5f6:task-2', 'a1b2c3d4e5f6:task-3')
    AND id NOT IN (SELECT depends_on FROM todo_deps);
-- In-scope dependency edges only (external-slice deps are omitted from todo_deps)
INSERT INTO todo_deps (todo_id, depends_on) VALUES ('a1b2c3d4e5f6:task-3', 'a1b2c3d4e5f6:task-2');
```

- **On `agx flow done <task-id> [--undo] --for sql`:**

```sql
UPDATE todos SET status = 'done'
  WHERE id = 'a1b2c3d4e5f6:task-2'
    AND (IFNULL(description, '') = 'agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking'
         OR substr(IFNULL(description, ''), 1, length('agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking') + 1)
            = 'agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking' || char(10));
```

(setting `status = 'pending'` when `--undo` is passed). On Copilot, `enter execute --for sql` also prints a one-line
reminder to overwrite the `<session_context>` `Plan file:` path with the canonical artifact body when exposed.

**3. `--for tasks` (Claude Code `TaskList`+`TaskCreate`+`TaskUpdate`, or `TodoWrite` fallback):**

Because Claude Code assigns host task IDs dynamically, Go prints a deterministic sync manifest scoped by line 1 of
`description` (`agentics-flow:<scope>`) and keyed by the `[<task-id>]` subject prefix (never touching tasks owned by
another `agentics-flow:` scope or carrying no `agentics-flow:` marker):

On `enter execute --for tasks`:

```text
tracker (tasks): scope="agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking"
  TASK key="[task-1]" subject="[task-1] Rewrite internal/flow storage and locks" status="completed" blockedBy="none" description_header="agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking"
  TASK key="[task-2]" subject="[task-2] Implement five-verb CLI" status="pending" blockedBy="none" description_header="agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking"
  TASK key="[task-3]" subject="[task-3] Add --for formatters" status="pending" blockedBy="task-2" description_header="agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking"
  RECONCILE: call TaskList; match candidates by "[<task-id>] " prefix and verify line 1 of description equals scope (using TaskGet whenever TaskList omits description, before updating any colliding subject or deleting any obsolete/duplicate row). Never modify or delete tasks with another scope or no agentics-flow header. Create missing keys with TaskCreate (line 1 of description = scope); update renamed/status-drifted owned keys with TaskUpdate; resolve blockedBy keys to owned host IDs; delete obsolete or duplicate rows owned by this exact scope only (keeping the lowest host ID).
  FALLBACK (TodoWrite when TaskList/TaskCreate/TaskUpdate absent): replace full list with exact subjects and statuses above.
```

On `done task-2 --for tasks`:

```text
task-2 done (2/3)   ready: task-3
tracker (tasks): TASK_UPDATE scope="agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking" key="[task-2]" status="completed" (resolve owned host ID via session map or TaskList+TaskGet; TodoWrite fallback: mark "[task-2] ..." completed in full list)
```

On `done task-2 --undo --for tasks`:

```text
task-2 pending (1/3)   ready: task-2
tracker (tasks): TASK_UPDATE scope="agentics-flow:docs/specs/2026-12/refactor-flow-progress-tracking" key="[task-2]" status="pending" (resolve owned host ID via session map or TaskList+TaskGet; TodoWrite fallback: mark "[task-2] ..." pending in full list)
```

**4. `--for update_plan` (Codex `update_plan`):**

On `enter execute --for update_plan` and `done <task-id> [--undo] --for update_plan` (whole-list replacement):

```text
tracker (update_plan — replace full plan; set at most one active task in_progress, suffix any other concurrent running task with " (running)"):
  - status: completed | step: "[task-1] Rewrite internal/flow storage and locks"
  - status: pending   | step: "[task-2] Implement five-verb CLI"
  - status: pending   | step: "[task-3] Add --for formatters"
```

**5. `--for update_steps` (Antigravity `update_steps`, hard 12-item cap):**

- **When total in-scope tasks `N <= 12`:** emit 1 row per task in plan order (`done` for `[x]`, `pending` for `[ ]`).
- **When `N > 12` (ADR 0028 folding policy: at most 10 expanded ready-first tasks, guaranteed `<=12` rows total):**
    - Let `D` = count of `[x]` tasks; order unticked tasks `U` with **ready tasks first** (in plan order), then
      remaining waiting tasks (in plan order).
    - Emit `Done (<D>)` (`done`) if `D > 0`.
    - Reserve 1 trailing row for `Later (<L>)` if `len(U)` exceeds the remaining expanded slots.
    - Expanded window size = `min(10, 12 - (D>0 ? 1 : 0) - (needsLater ? 1 : 0))` (strictly `<= 10` expanded tasks,
      always prioritizing ready tasks ahead of blocked/waiting tasks).
    - Emit `Later (<L>)` (`pending`) when `L = len(U) - window > 0`.

Example for `N <= 12` (and `done` output emits the refreshed full checklist):

```text
tracker (update_steps — replace full checklist; mark currently running task(s) in_progress):
  - status: done    | title: "[task-1] Rewrite internal/flow storage and locks"
  - status: pending | title: "[task-2] Implement five-verb CLI"
  - status: pending | title: "[task-3] Add --for formatters"
```

Example for `N = 20` (`D = 5` done, 3 ready + 12 waiting):

```text
tracker (update_steps — folded to 12/12 rows, ready tasks prioritized):
  - status: done    | title: "Done (5)"
  - status: pending | title: "[task-6] ..."
  ... (10 ready/next unticked tasks total, ready tasks first) ...
  - status: pending | title: "Later (5)"
```

#### 5.2 Streamlined native tracker sync contract

Replace `skills/routing/references/native-plan-projection.md` with `skills/routing/references/native-plan-tracking.md`
(<8,000 B) and simplify `skills/routing/references/contracts/workflow-steps.md`:

- **Zero workflow-step clutter:** Remove all instructions telling `routing`, `intent`, `spec`, `decompose`, `execute`,
  `gate`, `diagnose`, `review`, `tdd`, and `recall` to populate native todo lists with internal skill process steps
  (`Step 1 — Check for Agentics-Native Workflows`, checklist rows, etc.). Native trackers show actual plan/brief tasks
  (and user-facing work steps only when no plan exists).
- **Retire the Copilot fleet exception:** Remove the exception in `surface-dispatch-hosts.md` that treated Copilot SQL
  as the board of record; the active task artifact (`plan.md` or `brief.md`) is canonical on every surface.
- **Session-only plans (`skills/decompose/references/session-plan.md`):** Ephemeral plans without a work folder write
  no `agx flow` snapshots or bindings while drafted. `decompose` writes the plan file (Copilot `Plan file:` or host
  scratch directory) and loads tasks directly into the detected native tracker using scope `session`
  (`agentics-flow:session`, IDs `session:<task-id>` on Copilot SQL; `[<task-id>]` with `agentics-flow:session` header
  on Claude `tasks`). When the user explicitly approves a session-only plan and hands it to `execute`, `execute`
  materializes it cleanly: (1) create a feature branch if currently on the default branch or detached `HEAD`, (2) write
  the approved text to `<work-folder>/plan.md` (`derived-from: none` with canonical `- [ ] Complete <task-id>` lines,
  under the active `committed`/`local` store), (3) run `agx flow enter decompose <work-folder>` followed by
  `agx flow approve plan` (recording the user's already-given explicit yes to that exact plan and relaying the receipt;
  commit under `committed` storage), and (4) run `agx flow enter execute --for <tool>` (cleaning up `agentics-flow:session`
  rows once `<work-folder>` rows are hydrated) before dispatching tasks.
- **Four-rule floor-model sync protocol:**
    1. **Detect tool at runtime:** Map available session tool to `--for <tool>`: `sql` when `sql` with `todos` table is
       present; `plain` + `update_todo` when Copilot exposes `update_todo` without `sql`; `tasks` when
       `TaskList`+`TaskCreate`+`TaskUpdate` (or `TodoWrite`) are present; `update_plan` for Codex; `update_steps` for
       Antigravity; `plain` otherwise.
    2. **Hydrate & reconcile on entry/resume:** Run `agx flow enter execute --for <tool>` and apply the printed tracker
       payload (verbatim SQL after `conflicts = 0` check for `sql`; `TaskList` reconciliation steps for `tasks`;
       full-list replacement for `update_plan`/`update_steps`/`TodoWrite`).
    3. **Overlay `in_progress` live:** Mark actively executing task(s) `in_progress` in the native tracker (re-applying
       any still-running `in_progress` overlay on replace-all tools after `done`).
    4. **Paired update on completion/reopen:** Immediately after `agx flow done <task-id> [--undo] --for <tool>`, apply
       the printed tracker update; retry once on transient tool failure, report persistent failure explicitly without
       aborting future updates, and let the next `enter execute` reconcile any drift.

### 6. `gate` workflow, `divergences.md`, red-commit verification, and skill consumers

#### 6.1 `gate branch` flow resolution and small-fix handling (Steps 2 and 3)

1. In Step 2, run `agx flow` from the feature worktree.
2. **If bound:** Run `agx flow enter gate` (and re-run it after any reconciliation before proposing a destination). If
   blocked (exit `3`), report the exact unmet precondition and stop before proposing a merge/PR.
3. **If unbound:**
    - Inspect `<compare>...HEAD` and `git status --porcelain` for any file inside a work folder
      (`<work-root>/YYYY-MM/<name>/` or configured work root). If found (for example, a fresh clone of full-chain or
      brief work), **block** and direct the user to bind and recover the folder via `agx flow enter gate <folder>` and
      `agx flow approve ...` rather than misclassifying it as a small fix.
    - Otherwise, measure all five small-fix signals of ADR 0009/0013 across the whole change (committed, staged, and
      unstaged vs `<compare>`, per `chain-phases.md`). If any signal fails, **block** and direct the user to bind an
      existing work folder or enter the chain via `/agentics:intent`.
    - **Reassessment after Step 3:** If Step 3 commits additional work (such as user-approved out-of-scope edits) or
      any later commit lands before Step 11, **re-measure** all five small-fix signals against `<compare>...HEAD`. If
      any signal now fails, **block** and direct the user to enter the chain rather than retaining the state-free
      exception.

#### 6.2 `gate` work-folder tidy (Step 4)

- Canonical work-folder root entries become `intent.md`, `brief.md`, `plan.md`, `spec.md`, `divergences.md`, and `temp`
  (removing `state.tsv` from the canonical root list while continuing to leave legacy `*.tsv` files untouched in place
  as historical files).
- `divergences.md` is allowlisted in both `skills/decompose/references/chain-artifacts.md` and
  `skills/gate/references/branch/tidy.md` so tidy never moves it into `temp/`.

#### 6.3 `gate` divergence reconciliation, Step 5 / Step 8 ordering, and fallback `divergences.md`

- **Parallel lanes (`#S<n>` bound):** Skip Step 5 spec/brief edits and never write `divergences.md`. Leave open lane
  entries in `plan.md` under `## Divergences` (merge conflicts between sibling lanes appending to `## Divergences` are
  resolved normally when integrating into the home session). The home session runs the single reconciliation pass and
  final integration review after all lanes merge.
- **Two-point ordering for single-branch / home session (faithful to `branch-workflow.md`):**
    - **Step 5 (before Step 7 tests and Step 8 review):** Reconcile all open entries already recorded in
      `## Divergences` in `plan.md` (or `brief.md`) using the procedure below, committing any accepted artifact-only
      change under `committed` storage so Step 7 tests and Step 8 `/agentics:review axes` run on the reconciled tree.
    - **After Step 8 / Step 9 (only if `/agentics:review axes` Spec lane uncovers a newly discovered, verified
      behavioral divergence not listed in `## Divergences`):** Run the same reconciliation procedure below. Because
      only work-folder Markdown (`spec.md`/`brief.md`/`intent.md`/`plan.md`/`divergences.md`) changes (zero code
      edits), this gate-authored artifact-only commit consumes zero non-gate re-run budget: re-verify
      `agx flow enter gate` and re-run Step 9 convergence (`--spec-only` against the new `HEAD`), without re-running
      Step 7 tests or Standards/Security review lanes.
- **Reconciliation procedure:**
    1. **Scope boundary check:** Separate (a) already-implemented, verified behavioral changes that differ from
       `spec.md`/`brief.md` (eligible for reconciliation) from (b) genuinely new, unbuilt requirements or missing
       behavior (NOT eligible — route to `/agentics:decompose` to add unticked tasks or run
       `agx flow done <task-id> --undo` so `Next:` returns to `execute`).
    2. **Preview before edit:** Present the proposed diff to `spec.md` (or `brief.md`, plus `intent.md` if direction or
       constraints changed) before writing—or save original bytes and restore them verbatim if declined—so a declined
       edit never leaves a stale snapshot.
    3. **Independent re-review on scope change:** When the proposed edit changes reviewed behavior, interfaces, or
       success criteria (not mere wording), run one independent spec/brief review (or labeled self-read on hosts without
       subagents) before asking for approval, preserving ADR 0008 and ADR 0014.
    4. **Approve or fallback:**
        - **On yes:** Write the reconciled file(s), run `agx flow approve spec` (or `approve brief`, or
          `approve intent spec` if both changed), mark the corresponding `plan.md`/`brief.md` entries
          `Reconciled: YYYY-MM-DD.`, remove retired entries from `divergences.md` (deleting `divergences.md` if empty),
          commit under `committed` storage, and re-verify `agx flow enter gate` exits `0`.
        - **Fallback `divergences.md`** (when the user declines editing `spec.md`/`brief.md`, the run is unattended, or
          reconciliation cannot run because the target file is read-only or outside edit scope): leave
          `spec.md`/`brief.md` unchanged (still matching its approved snapshot), write/update sibling `divergences.md`
          (committed in an artifact-only commit under `committed` storage; written to `<git-common-dir>/agentics/work/`
          and never staged under `local` storage):

```markdown
# Divergences: <topic>

- **Artifact:** spec.md

- **2026-12-31 — <short title>**
  - **Artifact states:** <what spec.md or brief.md currently specifies>
  - **Shipped behavior:** <what the verified code actually does>
  - **Reason:** <why execution diverged and why the artifact was not edited>
  - **Status:** open
```

(Using `- **Artifact:** brief.md` on the brief middle path.)

- **Downstream readers & Step 9 convergence interaction (full chain AND brief path):** `review` Spec lane, `gate`,
  `decompose`, and `recall` consult `divergences.md` whenever present. Step 9 convergence runs on both the full-chain
  path (against `spec.md`) and the brief middle path (against `brief.md`'s **Behavior** and **Acceptance criteria**
  sections — updating `review-and-audit.md` and `propose-and-execute.md` so Step 9 skips only when neither `spec.md`
  nor `brief.md` exists). `divergences.md` never clears an independently stale `spec.md`, `intent.md`, or `brief.md`
  approval, and **does not automatically subtract a gap from `G` in Step 9 convergence** (preserving
  `review-and-audit.md`: recording text never proves a requirement was met). Open entries are displayed alongside Step
  9's table; lifting a Step 9 convergence hold still requires either reconciling `spec.md`/`brief.md` or explicit
  interactive user waiver under Step 9's process-gate rule (unattended runs hold delivery when `G > 0`).

#### 6.4 Git-based red-commit, hook-rejected `Red-Run:`, and declined-test verification

Retire `Controller audit:` and all `state.tsv` lookup from `skills/gate/references/branch/review-and-audit.md` and
`skills/review/references/check-weakening.md`. Because `gate` Step 8 runs **before** Step 12 creates a pull request (and
Option 1 local merge creates no PR), all three bug-fix evidence forms live directly in the branch's Git commits before
Step 8 runs (zero dependency on a pre-existing PR, and zero Go trailer parser in `agx`; `gate` reads plain commit
messages via `git log <compare>..HEAD`):

- **Red commit discovery and strict edit check:** For a bug fix, `tdd` and `execute` (including `execute fix`) commit
  the failing reproduction test before the fix with a plain commit-body line `Red-Commit: <task-id or fix>` (and may
  also note `Red commit: <sha>` in `plan.md`). In Step 8, `gate` resolves `<red-sha>` from any commit in
  `<compare>..HEAD` carrying `Red-Commit:` in its commit body, or from a `Red commit: <sha>` note in `plan.md` or an
  existing PR body (requiring `<red-sha>` to be an ancestor of `HEAD` and not of `<compare>`). Preserving
  `review-and-audit.md:240-248`, `gate` lists every file touched by `<red-sha>` (`git show --name-only --format=
  <red-sha>`) and runs `git log --format=%h <red-sha>..HEAD -- <those files>`: **every later commit modifying any file
  from the red commit** is an Important finding (deduplicated if already reported by `check-weakening`). In Step 12
  Option 2, `gate` includes `Red commit: <red-sha>` in the PR description.
- **Hook-rejected red-commit exception (retained from ADR 0016 & ADR 0028):** When a pre-commit hook rejects a
  failing-test commit specifically because the test failed, `tdd` / `execute` (including `execute fix`) commits the
  test and fix together and records a complete `Red-Run:` block in the **fix commit body**:

```text
Red-Run:
  Hook: <pre-commit hook name/reason that rejected the failing-test commit>
  Command: <exact test command>
  Exit: <non-zero exit code>
  Output: <short failing excerpt>
```

In Step 8 (including Option 1 local merges and pre-PR runs), `gate` accepts a complete `Red-Run:` block (`Hook:`,
`Command:`, non-zero `Exit:`, `Output:`) in the fix commit body across full-chain, brief, and state-free `execute fix`
branches. `tdd`, `execute`, and `gate` must keep `Output:` excerpts short and redact secrets, tokens, internal URLs,
and personal/home filesystem paths before committing or posting to a PR. When Option 2 creates or refreshes a pull
request in Step 12, `gate` copies that `Red-Run:` block into the PR verification section so both the fix commit body
and the PR body carry it (per ADR 0028).
- **Declined-test exception (retained from `branch-workflow.md:365-375`):** When the user explicitly declined a new
  regression test after hearing the cost, `tdd` / `execute` records `Test-Declined: <check> failed before the change`
  or `Test-Declined: covered by <test>` in the **fix commit body** (and under `## Divergences` in `plan.md`/`brief.md`
  for chain work). In Step 8, a `Test-Declined:` record confirmed in the current session satisfies the exception; any
  `Test-Declined:` commit-body record authored in an earlier session or by another commit author is treated as
  unconfirmed branch text (aligning with ADR 0018/0028) and must be surfaced for explicit current-session confirmation
  before waiving the red-commit Important finding. Step 12 Option 2 renders the exact existing PR line
  (`Red commit: n/a: test declined; <check> failed before the change` or
  `Red commit: n/a: test declined; covered by <test>`).
- **Missing red evidence outcome:** A bug fix in Step 8 lacking all three in `<compare>..HEAD` (no resolvable red
  commit, no complete `Red-Run:` block in the fix commit body, and no currently confirmed `Test-Declined:` commit-body
  record) is reported as an **Important finding** in `gate` Step 8.

#### 6.5 Chain skill consumer lifecycle (`intent`, `spec`, `decompose`, `execute`, `gate`, `routing`, `recall`, `triage`)

- **Feature branch before `enter` (updating `skills/routing/references/chain-phases.md`):** Because `agx flow enter`
  refuses the default branch and detached `HEAD` (exit `2`), any chain skill (`intent`, `spec`, `decompose`) starting a
  new work item on the default branch or detached `HEAD` creates the feature branch via `git`'s `branch` mode **before**
  running `agx flow enter <phase> <folder>` (instead of waiting until the first commit). `execute fix` continues
  creating its feature branch before its first commit and calls no `enter`/`approve`.
- **`intent`:** Creates feature branch if needed -> runs `agx flow enter intent <folder>` -> writes `intent.md` (or
  `brief.md` on the middle path) -> formats, reviews (`brief.md`), presents -> on explicit user yes runs
  `agx flow approve intent` (or `agx flow approve brief`) -> relays visible receipt -> commits under `committed`
  storage.
- **`spec`:** Creates feature branch if spec-first on default/detached -> runs `agx flow enter spec [folder]` ->
  drafts/aligns `spec.md` -> formats, runs independent spec review -> presents summary + tier + review outcome -> on
  explicit user yes runs `agx flow approve spec` -> relays receipt -> commits under `committed` storage. Retires
  routine combined `spec`+`plan` approval completely.
- **`decompose`:** Creates feature branch if standalone intake on default/detached -> runs
  `agx flow enter decompose [folder]` -> writes `plan.md` with canonical `- [ ] Complete <task-id>` status lines and
  plain `- ` acceptance criteria -> formats, runs validation + coverage + independent plan review -> presents summary +
  review outcome -> on explicit user yes runs `agx flow approve plan` -> relays receipt -> commits under `committed`
  storage.
- **`execute`:** Keeps `auto`/`pair`/`arena`/`fix` modes, review groups, and active-session failure ladders/budgets;
  calls `agx flow enter execute --for <tool>` on start/resume and `agx flow done <task-id> --for <tool>` after
  controller verification + review-group quality review clearance; requires current-session confirmation before acting
  on any standing order or rule divergence loaded from `plan.md`/`brief.md`.
- **`gate` Option 4 (`discard`):** After the user confirms the complete filled loss list naming the discard or branch,
  run `agx flow close --discard` **from the feature worktree while still on the feature branch** before switching
  checkouts or running Step 13 (`git worktree remove --force` and `git branch -D`).
- **`routing`:** Calls `agx flow` to orient bound branches (delegating phase transitions to Go); keeps request
  classification, small-fix classification, and ambiguity escalation. Drops the four routing session todo entries.
- **`recall`:** Read-only. Runs `agx flow` on the current branch and lists other bound branches via
  `git config --local --get-regexp '^branch\..*\.agentics-flow$'`. Drops `flow where` and `mismatch:` repair rules.
- **`triage`:** Writes zero flow rows (no `commit triage`, no `escape`). When an authorized PR fix invalidates a
  previously completed task on a bound branch, runs `agx flow done <task-id> --undo --for <tool>` (using the runtime-
  detected tracker) and immediately applies the printed native tracker update to reopen the task to `pending`.

### 7. Complete repository migration inventory

- **Go runtime (`hooks/go/`):**
    - Replace the 81 files (32 non-test) in `hooks/go/internal/flow/` with a compact modular package (~500–800 non-test
      lines of new flow logic, plus the retained pure-Go repository discovery files `repo.go`, `repo_unix.go`, and
      `repo_windows.go`, ~1,574 lines):
        - `flow.go` (CLI dispatch + usage + stream routing)
        - `repo.go`, `repo_unix.go`, `repo_windows.go` (retained pure-Go fast discovery, `physicalDir`, default-branch
          resolution, storage setting)
        - `lock.go`, `lock_unix.go`, `lock_windows.go` (OS-native `Flock`/`LockFileEx` + atomic temp/sync/rename)
        - `binding.go` (`branch.<name>.agentics-flow`, containment, case-canonical identity, slice collision checks,
          `close [--discard]`)
        - `snapshot.go` (normalization, `brief.md` exclusions, pure-Go LCS line diff, `approved/` reads/writes,
          `spec.superseded.md` rename, batch pre-validation)
        - `tasks.go` (`plan.md`/`brief.md` parser, single/multi-line `**Dependencies:**`, `derived-from:` parser,
          cycle/ID/malformed validation, legacy auto-insertion, `done [--undo]`)
        - `transition.go` (provenance path classifier, per-phase `enter` preconditions, `Next:` reducer,
          `StartupSummary`)
        - `format.go` (`--for <tool>` formatters: `plain`, `sql`, `tasks`, `update_plan`, `update_steps`)
    - Update `hooks/go/cmd/hook/main.go` (`commandList` help text), `hooks/go/cmd/hook/startup.go` (stdin `cwd` /
      `workspacePaths[0]` -> `os.Getwd()` + 1-line flow hint), and tests (`flow_call_form_test.go`,
      `flow_dispatch_test.go`, `main_test.go`, `posture_test.go`, `startup_test.go`,
      `hooks/go/internal/hooks/flow_logging_test.go`, `hooks/go/internal/conformance/launcher_test.go`,
      `hooks/go/internal/conformance/fetch_test.go`, `hooks/go/cmd/hook/testdata/guard-regressions.json`).
    - Rebuild binaries and update `hooks/BUILD-SHA256SUMS` via `make -C hooks/go build-all` (never touching
      `hooks/SHA256SUMS`).
- **Skills (`skills/`):**
    - **Retire the seven old flow/projection references (~165,564 B) plus two superseded helpers:**
      `skills/execute/references/flow-state.md` (27,208 B), `flow-commands.md` (25,674 B),
      `flow-approval-and-audit.md` (29,342 B), `flow-evidence.md` (27,386 B), `plan-divergence-and-trail.md` (28,114 B),
      `run-template.md` (16,780 B), `skills/routing/references/native-plan-projection.md` (11,060 B),
      `skills/execute/references/plan-readiness.md` (11,950 B), and `skills/gate/references/emission.md`.
    - **Add two compact replacements:** `skills/execute/references/flow.md` (<8,000 B) and
      `skills/routing/references/native-plan-tracking.md` (<8,000 B).
    - **Update all affected skills and references:** `routing` (including `chain-phases.md`, `repo-conventions.md`,
      `session-storage.md`, `surface-dispatch-hosts.md`, `copilot-tools.md`, `user-authorized-divergence.md`,
      `contracts/workflow-steps.md`, `contracts/gates.md`, `contracts/approval.md`), `intent` (including `brief.md`,
      `capture-procedures.md`), `spec` (including `draft-writing.md`), `decompose` (including `plan-template.md`,
      `chain-artifacts.md`, `chain-provenance.md`, `save-and-stage.md`, `approval.md`, `session-plan.md`,
      `step-procedures.md`), `execute` (including `fix-entry.md`, `wave-execution.md`, `mode-procedures.md`,
      `standing-orders.md`, `parallel-lanes.md`, `aggregate-wave-review.md`, `arena-mode.md`, `execution-rubrics.md`,
      `isolated-packets.md`, `plan-artifact-identity.md`, `stage-1-dispatch-rule.md`, `two-strike-stop.md`,
      `wave-pauses.md`, `when-to-pause.md`), `gate` (including `branch-workflow.md`, `tidy.md`, `review-and-audit.md`,
      `propose-and-execute.md`, `release-workflow.md`, `change-workflow.md`), `recall`, `triage`, `review`
      (`check-weakening.md`, `axes-mode.md`, `verdict-synthesis.md`), `principles` (`never-block-on-the-human.md`),
      `git`, `gh`, `tdd`, `diagnose`, `hillclimb`, `prototype`, and `scaffold` (`planning-protection.md`,
      `skills/scaffold/references/planning-protection.gitignore` replacing `state.tsv` / `unassigned/state.tsv`
      exceptions with `brief.md` and `divergences.md`, `skills/scaffold/scripts/planning-protection.{sh,ps1}`, and
      `.github/tools/src/scripts/scaffold-protection.test.ts`).
- **Conformance & eval workspace engine (`.github/tools/`):**
    - **Delete families & tests:** `state-tsv.ts`, `waive-operands.ts`, `record-keeping.ts`, `flow-refusal.test.ts`,
      `flow-shell.test.ts`, `order-preview.test.ts`, `review-events.test.ts` (and paired `.test.ts` files).
    - **Update conformance families & tests:** `index.ts` and `index.test.ts` (remove `state-tsv` from `ROSTER` and
      `PINNED_RULE_FAMILY`), `flow-emission.ts` (enforce five-verb `agx flow` calls and `execute/references/flow.md`
      link across `intent`, `spec`, `decompose`, `execute`, `gate`), `work-folder.ts` (allowlist `divergences.md`, drop
      `unassigned/state.tsv` pin), `legacy-names.ts` (add retired tokens `state.tsv`, `ledger.tsv`, `closed.tsv`,
      `agx flow log`, `agx flow audit`, `agx flow where`), `lean-cadence.ts` (drop the two `flow-state.md` Events-table
      pins), `shared-contracts.ts` (align `workflow-steps.md` contract and consumer list), `shell-data.ts` +
      `skill-shell-reviewed.json`, `skills-repo.ts`, `skills-seeds.ts`.
    - **Declarative eval fixture flow seeding & fixture migration (`.github/tools/src/evals/`):**
        - Extend `WorkspaceSpec` (`workspace/types.ts`, `workspace/schema.ts`, `workspace/stage.ts`) with an optional
          declarative `flow` block (`{ folder, slices?, approved }`) while keeping `.git/` forbidden inside fixture
          `files/`.
        - When `flow` is declared on a fixture, `schema.ts` and `stage.ts` enforce the exact lexical allowlists of
          §1.1/§1.4 (`flow.folder` matching `[A-Za-z0-9._/-]` with no leading/trailing `/`, no empty/`.`/`..` segments,
          no `#`, and not `.git`/`.git/`; `flow.slices` matching `^S[0-9]+$`; `flow.approved` in closed set
          `intent|spec|plan|brief`), reject symlinks on staged source files and target dirs, require `branch !== base`
          (a non-default feature branch), write `git config --local branch.<branch>.agentics-flow
          <folder>[#<S1[,S2...]>]`, and assert every resolved snapshot write target stays strictly inside
          `<staged-repo>/.git/agentics/approved/` before seeding normalized snapshots (matching Go's exact
          normalization). Fixtures testing unapproved / fresh-clone states omit `flow` or specific entries from
          `approved`.
        - Migrate all six fixtures carrying `state.tsv`: `decompose/approved-spec`, `execute/cache-ttl`,
          `execute/cache-ttl-run`, `execute/single-task-plan`, `gate/tidy-export-report`, and `spec/align-approved`
          (removing `state.tsv`, updating `workspace.json` with `base`/`branch`/`flow` where pre-approved state is
          intended), and update the existing workspace test suites: `bundled-workspace-fixtures.test.ts` (replacing
          `main` expectations, `state.tsv` snapshots, and simulated approval rows with declarative `flow` seeding),
          `stage-capture-checks.test.ts`, `schema.test.ts`, `topology.test.ts`, and `workspace-bank-checks.test.ts`.
- **Repository config & documentation:**
    - `.gitattributes`: remove `docs/specs/**/state.tsv merge=union` and the `state.tsv` comment (keeping
      `*.tsv text eol=lf` for archived `.tsv` files and `hillclimb`'s `decision.tsv`).
    - Docs: `docs/ARCHITECTURE.md`, `docs/AISDLC.md`, `docs/guide/02-routing.md` (and `03-plan.md`, `04-build.md`,
      `05-verify.md`, `06-ship.md` where flow state is described), `hooks/README.md`, `hooks/REFERENCE.md`,
      `CONTEXT.md`, `CONTRIBUTING.md`, `THIRD_PARTY_NOTICES.md`, plus amendment/supersession banners on ADRs `0008`,
      `0009`, `0012`, `0013`, `0014`, `0015`, `0016`, `0017`, `0019`, `0020`, `0021`, `0023`.
- **Active eval banks (`.github/evals/`):**
    - Skill banks (`.github/evals/skills/`): update the 13 active banks (`decompose.md`, `diagnose.md`, `execute.md`,
      `gate.md`, `intent.md`, `recall.md`, `review.md`, `routing.md`, `scaffold.md`, `spec.md`, `tdd.md`, `triage.md`,
      `zealot.md`), `routing.trigger.json`, and 10 paired subject files under `.github/evals/skills/subjects/`.
    - Workspace & consistency banks: update `.github/evals/workspace/` (`README.md`, `diagnose.md`, `execute.md`,
      `gate.md`, `intent.md`, `spec.md`, `tdd.md`) and `.github/evals/consistency/t21/prompt.md`.
    - Do **not** read or modify `.github/evals/holdout/`.

#### 7.1 Declarative `WorkspaceSpec.flow` schema

```json
{
  "base": "main",
  "branch": "feat/clamp-limit",
  "flow": {
    "folder": "docs/specs/2026-10/clamp-limit",
    "slices": ["S1"],
    "approved": ["intent", "spec", "plan"]
  }
}
```

## Success Criteria

1. **Zero new `state.tsv` files:** Running a full-chain flow (`intent -> spec -> decompose -> execute -> gate`), a
   brief flow, and a small fix creates zero `state.tsv`, `unassigned/state.tsv`, `ledger.tsv`, or `closed.tsv` files
   anywhere in the worktree or `<git-common-dir>`.
2. **Strict stage enforcement & no approval bypasses:**
    - `agx flow enter decompose` exits `3` when `intent.md` is approved and `spec.md` is missing or unapproved, or when
      `plan.md` has `derived-from: [spec.md]` with a missing `spec.md`.
    - `agx flow enter execute` and `enter gate` exit `3` when any required upstream file is modified or deleted after
      approval, when `plan.md` lacks first approval, or when `plan.md` has 0 in-scope tasks / is slicing-only.
    - `agx flow enter gate` exits `3` while any in-scope task checkbox is unticked `[ ]`, and exits `0` once all
      in-scope tasks are `[x]` and upstream snapshots match.
    - Committing `intent.md` or `spec.md` in Git without running `agx flow approve` never satisfies `enter`.
3. **First-approval-only plans & intent-to-spec invalidation:**
    - Editing `plan.md` or flipping checkboxes after `agx flow approve plan` leaves `enter execute` returning `0`, and
      re-running `agx flow approve plan` retains the original first snapshot without overwriting it.
    - Editing `intent.md` and running `agx flow approve intent` (or `approve intent --undo`) atomically renames
      `approved/.../spec.md` to `spec.superseded.md` and causes `enter decompose`/`execute`/`gate` to exit `3` until
      `spec.md` is re-approved.
    - A batch `agx flow approve intent spec plan` that fails pre-validation on `plan`—or `approve intent plan` with a
      changed `intent.md` that would supersede `spec.md`—leaves zero snapshots mutated.
    - Simulating a crash immediately after renaming `spec.md` -> `spec.superseded.md` leaves the flow fail-closed
      (exit `3`) and converges cleanly on rerun.
4. **Concurrency, sibling lanes, and `local` storage:**
    - Concurrent `agx flow enter` / `approve` / `done` / `close` calls from two worktrees (or concurrent `enter` calls
      for different folders on the same branch) serialize cleanly under the two-level OS-native lock hierarchy
      (`bindings.lock` -> `<folder>.lock`) with zero corrupted snapshots, zero lost checkbox updates, zero silent
      rebinds, and zero duplicate slice claims on Linux, macOS, and Windows.
    - Discarding lane `#S1` (`agx flow close --discard` from the feature worktree) leaves lane `#S2`'s binding and
      `approved/<work-folder>/` snapshots intact; discarding the last bound branch removes `<work-folder>`'s direct
      snapshot files (pruning directories only when empty so nested descendant folders survive) before unsetting the
      branch binding.
    - Under `agentics.flowStorage=local` or `FLOW_STORAGE=local`, zero files are written inside the tracked checkout
      and `git status --porcelain` remains clean.
    - Copying a slice-bound branch via `git branch -c` causes `enter` on the duplicate branch to exit `2` naming the
      conflicting branch and slice.
5. **Native tracker generation & cross-harness resume:**
    - `agx flow enter execute --for sql` emits exact `=` / `substr(...)` scoped SQL (`<flow12>:<task-id>`,
      `agentics-flow:<scope>`, preflight collision guard) that reconciles both `done` and reopened `pending` statuses
      without modifying or deleting rows or `todo_deps` edges owned by another plan or sibling slice (including
      prefix-similar names like `feature-export` vs `feature-export-csv`, `_` names, case variants, or cross-scope
      `depends_on` edges) in the same SQLite session.
    - `agx flow enter execute --for update_steps` emits `<=12` steps (with `<=10` ready-first expanded tasks) for a
      20-task plan.
    - `agx flow done <task-id> [--undo] --for <tool>` updates only the canonical `- [ ] Complete <task-id>` line,
      leaves legacy acceptance-criteria checkboxes untouched, blocks on unticked dependencies, and prints the exact
      tracker update.
    - **Same clone, new session or second harness:** `agx flow enter execute --for <tool>` finds existing clone-local
      binding and approvals, exits `0`, and immediately hydrates all `[x]` / `[ ]` progress into the new harness's
      tracker without re-asking for approval.
    - **Fresh clone:** `agx flow enter execute <folder> --for <tool>` binds the branch first, exits `3` (diagnostics on
      `stderr`, nothing on `stdout`), and once the user confirms existing artifacts once via `agx flow approve ...`,
      `enter execute --for <tool>` exits `0` and hydrates all committed `[x]` / `[ ]` progress.
6. **`brief.md`, small fixes, and `gate` reconciliation:**
    - Auto-inserting `- [ ] Complete brief`, ticking it, and appending to `## Divergences` in `brief.md` keeps
      `brief.md` approval valid.
    - Reconciling `spec.md` at `gate` and running `agx flow approve spec` retains `approved/.../plan.md` and ticked
      boxes and returns `next: gate`.
    - Unbound branch at `gate` touching an existing work folder blocks for recovery instead of misclassifying as a
      small fix; an unbound branch that exceeds small-fix limits after Step 3 commits blocks; a qualifying small fix
      passes without calling `enter gate`.
    - `divergences.md` survives `gate` Step 4 tidy untouched.
7. **`SessionStart` startup hint & security hardening:**
    - With a bound flow (resolved from stdin `cwd` / `workspacePaths[0]` or `os.Getwd()`),
      `agx --startup-hint <provider> <root>` appends the one-line `Flow:` summary (`<= 160` bytes, strict ASCII
      allowlists) across all four provider payload envelopes; on an unbound branch, default branch, non-repo dir, or
      invalid/control-character token, it omits the `Flow:` line and exits `0`.
    - `--for` formatters collapse whitespace/newlines, strip remaining NUL/control characters, bound title/summary
      length, and escape SQLite literals with `'` doubling only; `diff:` applies `startup.go`-equivalent PowerShell
      curly-quote escaping and omits copy-paste commands when paths contain control characters or invalid UTF-8;
      `.git/agentics/` directories enforce `0700` permissions on POSIX (tightening upgraded dirs), owner verification
      on Windows, and symlink/junction rejection on all platforms; `schema.ts`/`stage.ts` reject traversal or invalid
      `WorkspaceSpec.flow` fields.
8. **Size, conformance, and repository validation:**
    - `skills/execute/references/flow.md` and `skills/routing/references/native-plan-tracking.md` are each `<8,000` B.
    - `hooks/go/go.mod` contains zero `require` or `replace` directives (`area-go-require`).
    - `npm run plugin:validate`, `npm run test:hooks`, `npm run test:evals`, `npm run format:check`, and
      `make -C hooks/go verify` all exit `0`.
    - `legacy-names` conformance rejects re-introduction of `state.tsv`, `ledger.tsv`, `closed.tsv`, `agx flow log`,
      `agx flow audit`, or `agx flow where` in `skills/`.
    - Behavioral eval runs on updated active banks confirm floor-model handoffs, premature-execution refusal,
      interruption/resume recovery, and paired native tracker updates.

## Verification

**End-to-end verification command:**

```bash
make -C hooks/go build-all && make -C hooks/go verify && npm run test:hooks && npm run plugin:validate && npm run test:evals && npm run format:check
```

**Observable result:** All six cross-compiled Go runtimes rebuild deterministically against `hooks/BUILD-SHA256SUMS`
(`hooks/SHA256SUMS` unchanged), all Go hook and flow suites pass with zero test failures and zero unexpected skips
(existing platform-gated tests such as `startup_test.go`, `platform_test.go`, `fetch_test.go`, and `env_test.go` and
opt-in benchmark/latency tests such as `event_bench_test.go` and `latency_test.go` skip only under their existing OS or
opt-in guards, while every new `internal/flow` test executes and passes on the current host), `npm run plugin:validate`
(conformance, typecheck, boundaries, tool tests) exits `0`, `npm run test:evals` exits `0`, and `npm run format:check`
exits `0`. In addition, behavioral skill evaluations run against the updated active banks (reported in PR
`## Verification`).

**Test seams:**

- **Go unit & property tests (`hooks/go/internal/flow/`):** isolated temp Git repositories testing all four paths,
  `derived-from:` provenance enforcement, all five verbs, exit codes `0`/`1`/`2`/`3` and strict `stdout`/`stderr`
  separation, `spec.superseded.md` crash-injection boundaries, multi-target `approve` pre-validation atomicity,
  OS-native `Flock`/`LockFileEx` cross-process & multi-worktree contention (verifying crash release and zero duplicate
  slice claims), Windows atomic rename semantics, symlink/junction containment rejection, `git branch -m`/`-c`/`-D`
  behavior, `committed` vs `local` + dual-store conflict refusal, `--for sql` executed against real SQLite verifying
  prefix/underscore/case/slice isolation and collision abort, `--for update_steps` folding at 1, 12, 13, and 25 tasks
  with ready-first ordering, single-line and multi-line `**Dependencies:**` parsing, legacy/standalone auto-insertion
  (including `brief.md` approval preservation), and malformed/cyclic plan refusal.
- **Go hook & startup integration tests (`hooks/go/cmd/hook/`, `hooks/go/internal/hooks/`):** `startup_test.go`
  verifying all four surface JSON envelopes with stdin `cwd` / `workspacePaths[0]` / fallback `os.Getwd()`, bound,
  unbound, default-branch, and error states; updated `flow_call_form_test.go`, `flow_dispatch_test.go`, and
  `flow_logging_test.go` verifying command-guardian accepts valid five-verb calls and rejects variable/subshell
  injection forms.
- **TypeScript conformance & eval engine tests (`.github/tools/src/conformance/domains/skills/`, `.github/tools/src/evals/`):**
  negative tests (per `CONTRIBUTING.md`) proving each kept/updated conformance rule (`flow-emission`, `work-folder`,
  `legacy-names`, `lean-cadence`, `shared-contracts`) fails when its checked invariant is violated, plus
  `bundled-workspace-fixtures.test.ts`, `stage-capture-checks.test.ts`, `schema.test.ts`, `topology.test.ts`,
  `workspace-bank-checks.test.ts`, and `scaffold-protection.test.ts` covering declarative `WorkspaceSpec.flow`
  seeding, updated fixtures, and `planning-protection.gitignore`.

**What makes a good test here:** Test external CLI contracts (real temp Git repos, real `git config`, real exit codes,
stdout/stderr contracts, real OS kernel file locks across subprocesses, real SQLite execution, and real crash/partial-
failure injection) rather than private helper internals; every negative test must fail when its guard is removed.

**Prior art:** `hooks/go/internal/flow/ledger_worktrees_test.go`, `hooks/go/cmd/hook/startup_test.go`,
`hooks/go/cmd/hook/flow_call_form_test.go`, `.github/tools/src/evals/workspace/bundled-workspace-fixtures.test.ts`,
`.github/tools/src/evals/workspace/stage-capture-checks.test.ts`, and `.github/tools/src/conformance/domains/skills/*.test.ts`.

## Scope Decisions

- **Written by:** `spec` v3.19.0
- **Spec review:** 2026-12-31, 0 findings, 0 resolved, 0 presented, run 2 (rev 2 unanimous READY council consensus from Claude Opus 5.6 and GPT 6.3 Astra after threat-model mitigations; rev 1 unanimous READY across Rounds 1–4)
- **Threat-model mitigation (accepted 2026-12-31):** TM-02 (NUL/control-char stripping, newline collapsing, 200/500-char length caps, SQLite single-quote-only escaping across `--for` formatters), TM-03 (strict ASCII allowlists and 160-byte cap in `StartupSummary`), TM-04 (`startup.go` PowerShell curly-quote escaping and control-char fallback in `diff:`), TM-05 (current-session confirmation for prior-session/other-author `Test-Declined:` commit records in `gate` Step 8), TM-06 (Go-equivalent lexical/symlink/containment validation for `WorkspaceSpec.flow` in `schema.ts`/`stage.ts`), TM-07 (`0700`/`0600` permissions and symlink/junction checks on `<git-common-dir>/agentics/` directories), and TM-09 (redaction of secrets, tokens, internal URLs, and personal paths from `Red-Run:` `Output:` excerpts).
- **Threat-model residual risk (accepted 2026-12-31, user, stated by the user, 2026-12-31):** TM-01 (High — v1 consent remains instruction-backed with no `PreToolUse` approval hook, matching ADR 0028; revisit on live cross-host hook testing or `command-guardian` `.git/agentics/approved/` protection) and TM-08 (Medium — no `offer` verb or `state.tsv`/`ledger.tsv` event log in v1, mitigated by visible line-delta receipts and local snapshots, matching ADR 0028).
- **Principles applied (pre-scan shortlist: `make-operations-idempotent`, `separate-before-serializing-shared-state`):**
    - `make-operations-idempotent` -> shaped `approve` idempotency (including first-snapshot retention for `plan.md`),
      multi-target batch pre-validation, `spec.superseded.md` crash-safe rename ordering, `close --discard`
      delete-snapshots-before-unset ordering, `enter execute` one-way SQL reconciliation, and OS-native kernel lock
      release on process crash. Self-test: (1) running `enter`, `approve`, `done`, or `close` twice yields identical
      state; (2) partial-failure boundaries explicitly covered: crash while holding OS kernel lock (kernel releases
      immediately, zero stale locks), crash after `spec.md` -> `spec.superseded.md` rename before `intent.md` write
      (fail-closed, converges on rerun), crash after temp-file write before atomic rename (original untouched, orphan
      temp harmless), crash during `close --discard` before unsetting binding (retry finishes cleanup), crash after
      `plan.md` checkbox write before native tracker call (next `enter execute` reconciles). Open code verification
      closed by the Wave 1 Go crash-injection and idempotency test diff.
    - `separate-before-serializing-shared-state` -> shaped branch bindings (per-branch
      `git config branch.<name>.agentics-flow`), task checkboxes (per-task sections instead of central table), SQLite
      session rows (scoped by `agentics-flow:<scope>` with `<flow12>:<task-id>`), and lane spec isolation (home
      session only). Where sharing is a real invariant (branch-config bindings, `approved/<work-folder>/`, sibling
      slice bindings, and `local` `plan.md` across worktrees), structural serialization via a strict two-level OS-native
      kernel lock hierarchy (`bindings.lock` -> `<sha256(lowercase(work-folder))>.lock`) is enforced rather than
      instructions.
      Open concurrency verification closed by the Wave 1 multi-worktree subprocess contention test diff.
- **No genuine architectural fork (Step 4b skipped):** Core architecture (five verbs, zero JSON, clone-local approved
  snapshots, `git config` branch bindings, `plan.md`/`brief.md` checkboxes, `--for <tool>`, sequential approvals,
  `gate` reconciliation + `divergences.md`) was already settled by the user and
  [ADR 0028](../../../adr/0028-flow-is-a-transition-engine-without-state-tsv.md).
- **OS-native kernel file locks (`Flock`/`LockFileEx`) over PID lockfiles:** Eliminates live-lock age-stealing,
  `OpenProcess` access-denied false negatives, PID reuse, and competing stale-reclaimer races across Linux, macOS, and
  Windows using Go's standard library only.
- **Exact `=` / `substr(...)` SQLite scope predicate and `<flow12>:<task-id>` namespace:** Replaces `LIKE` matching to
  guarantee zero prefix, wildcard, case-folding, or cross-slice collisions in shared Copilot sessions, backed by a
  preflight conflict query before any write.
- **`agx flow close --discard` flag:** Reuses the `close` verb for confirmed `gate` discards (run from the feature
  worktree before checkout switch/deletion), deleting `approved/<work-folder>/` before unsetting the branch binding
  only when zero sibling local branches remain bound.
- **Declarative `WorkspaceSpec.flow` eval fixture seeding:** Preserves `stage.ts`'s prohibition on `.git/` entries
  inside fixture trees while enabling eval fixtures to start on bound feature branches with seeded clone-local
  approvals.
- **Retiring old flow tokens in `legacy-names.ts`:** Adding `state.tsv`, `ledger.tsv`, `closed.tsv`, `agx flow log`,
  `agx flow audit`, and `agx flow where` to `skill-legacy-names` structurally prevents retired bookkeeping instructions
  from re-entering `skills/`.
- **Plain commit-body bug-fix markers (`Red-Commit:`, `Red-Run:`, `Test-Declined:`):** Replaces `verify red-*` and
  `waive test-first` `state.tsv` rows directly in the branch's Git commit messages (available to `gate` Step 8 before
  PR creation and on Option 1 local merges, copied into PR bodies in Step 12 Option 2) without requiring any state file
  or Go trailer parser in `agx`.
- **Challenge record:** None needed — solution ambiguity scan passed `Clear` (every behavioral, interface, locking,
  projection, reconciliation, and migration choice resolves directly from approved `intent.md`, ADR 0028, and inspected
  repository contracts).

## Policy Conflicts

n/a: no policy skills declared

## Out of Scope

- Modifying `command-guardian`, `release-guardian`, or `secrets-guardian` rules or threat categories (traced to user /
  `intent.md`).
- Adding a `PreToolUse` approval (`ask`/`force_ask`) or `Edit`/`Write` blocking hook in v1 (traced to user / ADR 0028;
  may be evaluated separately after live cross-host testing).
- Reading or modifying `.github/evals/holdout/*.md` (traced to `AGENTS.md` and `intent.md`; maintainer-owned).
- Editing `hooks/SHA256SUMS` or the five plugin version fields (traced to `docs/ARCHITECTURE.md` and `intent.md`;
  release-workflow-owned).
- Rewriting or deleting historical `state.tsv` files in archived work folders under `docs/specs/` (traced to `intent.md`
  and ADR 0028).
- Adding a sixth top-level `agx flow` verb (`offer`, `decline`, `diff`) or `--json` output in v1 (traced to user / ADR
  0028).
