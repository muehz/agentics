# Save and stage the plan

Step 6 of `skills/decompose/SKILL.md` applies this procedure.

## Commands at a glance

These are the due commands in order for any run that saves a plan in a work folder. A [session plan](session-plan.md)
runs none of them. When you cannot run commands, show these filled in and labelled proposed, not run. Leave out each
`git` line under `local` storage.

    agx flow enter decompose <work-folder>    # omit <work-folder> if branch is already bound
    git add -- <work-folder>/plan.md <each adopted source>
    git diff --cached --name-only
    agx flow --for <tool>                     # hydrate native tracker from written plan

Before running `agx flow enter decompose <work-folder>` for a standalone plan on the default branch or detached `HEAD`,
create a feature branch first
([Feature branch before the first commit](../../routing/references/chain-phases.md#feature-branch-before-the-first-commit)).
Stop on any non-zero exit code ([flow.md](../../execute/references/flow.md#exit-codes)).

When the latest review returned `REVISE`, record and verify every
[review correction](coverage-check.md#review-corrections) in `plan.md` `## Provenance` before offering the plan.

On a host with a native tracker, load the written plan with `agx flow --for <tool>` per
[native-plan-tracking.md](../../routing/references/native-plan-tracking.md), even when the approval question is held.
Show its calls as proposed when you cannot run them.

After the user's explicit yes to the displayed plan:

    agx flow approve plan

Relay the printed receipt verbatim. Under `committed` storage, commit `plan.md` (and any staged adopted sources) on the
feature branch per [commit.md](../../git/references/commit.md#the-commit-contract).

## Procedure

Build `PLAN_ARTIFACTS` as an explicit list of repository paths that this invocation wrote: `<work-folder>/plan.md` and
each adopted provenance sibling. Do not stage unrelated files, and never stage files under `local` storage.

This procedure saves, enters, stages (under `committed` storage), and loads the native tracker. It never commits. A plan
is committed only after `agx flow approve plan` succeeds following the user's explicit yes, so an unapproved plan stays
staged and uncommitted under `committed` storage. No terminal probe decides whether to commit: the user's approval does.

**Where the folder lives.** The [storage setting](../../execute/references/flow.md#storage) decides where `plan.md` is
written and whether anything is staged:

- Under `committed`, write `<repo-root>/<work-folder>/plan.md`, check that Git does not ignore it, and stage it.
- Under `local`, write `<git-common-dir>/agentics/work/<work-folder>/plan.md` and skip every `git add` and commit.

**The check before the first save.** Under `committed`, run `git check-ignore -q <work-folder>/plan.md` before the first
save into the folder. When it exits 0, say that the work root is ignored by Git and that planning files cannot be
committed there, then stop and report. The same holds when `AGENTS.md` or `CLAUDE.md` says planning files are not
committed: say so, and quote that sentence as the reason.

Both snippets call bare `agx flow …`, as [flow.md](../../execute/references/flow.md#commands) shows. When bare `agx` is
not found (exit 127 in Bash, the `catch` in PowerShell), rerun with the
[launcher fallback](../../execute/references/flow.md#launcher-fallback) in place of `agx`. In PowerShell, check
`$LASTEXITCODE` after each call.

```bash
# Enter the decompose phase (pass <work-folder> on first bind; omit if branch is already bound).
# Create a feature branch first if currently on the default branch or detached HEAD.
agx flow enter decompose "<work-folder>" \
  || { rc=$?; if [ "$rc" -eq 127 ]; then echo 'agx not found: rerun with the launcher fallback in flow.md' >&2; else echo 'agx flow enter decompose failed; stop and report' >&2; fi; exit 1; }

FLOW_OUT=$(agx flow) \
  || { echo 'agx flow failed; stop and report' >&2; exit 1; }
if printf '%s\n' "$FLOW_OUT" | grep -qE '^flow:.*\(local\)$'; then
  STORAGE=local
else
  STORAGE=committed
fi

if [ "$STORAGE" = "committed" ]; then
  if git check-ignore -q "<work-folder>/plan.md"; then
    echo 'the work root is ignored by Git, so planning files cannot be committed there; stop and report' >&2; exit 1
  fi
  # PLAN_ARTIFACTS is the explicit nonempty array of planning files written (e.g. "<work-folder>/plan.md").
  git add -- "${PLAN_ARTIFACTS[@]}" || { echo 'staging failed; stop and report' >&2; exit 1; }
  git diff --cached --name-only
  git diff --cached --name-only | grep -qFx "<work-folder>/plan.md" || { echo 'plan not staged; stop and report' >&2; exit 1; }
fi

# Hydrate the detected native tracker (sql | tasks | update_plan | update_steps | plain).
agx flow --for "<tool>" || { echo 'tracker hydration output failed; report and continue with plain checklist' >&2; exit 1; }
```

```powershell
# PowerShell
# Enter the decompose phase (pass <work-folder> on first bind; omit if branch is already bound).
# Create a feature branch first if currently on the default branch or detached HEAD.
try {
    agx flow enter decompose '<work-folder>'
} catch { Write-Error 'agx not found: rerun with the launcher fallback in flow.md'; exit 1 }
if ($LASTEXITCODE -ne 0) { Write-Error 'agx flow enter decompose failed; stop and report'; exit 1 }

try {
    $FlowOut = agx flow
} catch { Write-Error 'agx not found: rerun with the launcher fallback in flow.md'; exit 1 }
if ($LASTEXITCODE -ne 0) { Write-Error 'agx flow failed; stop and report'; exit 1 }

$Storage = if (@($FlowOut) -match '^flow:.*\(local\)$') { 'local' } else { 'committed' }

if ($Storage -eq 'committed') {
    git check-ignore -q '<work-folder>/plan.md'
    if ($LASTEXITCODE -eq 0) {
        Write-Error 'the work root is ignored by Git, so planning files cannot be committed there; stop and report'; exit 1
    }
    # $PlanArtifacts is the explicit nonempty array of planning files written (e.g. '<work-folder>/plan.md').
    git add -- $PlanArtifacts
    if ($LASTEXITCODE -ne 0) { Write-Error 'staging failed; stop and report'; exit 1 }
    git diff --cached --name-only
    if (-not (git diff --cached --name-only | Select-String -SimpleMatch -Quiet '<work-folder>/plan.md')) {
        Write-Error 'plan not staged; stop and report'; exit 1
    }
}

# Hydrate the detected native tracker (sql | tasks | update_plan | update_steps | plain).
agx flow --for '<tool>'
if ($LASTEXITCODE -ne 0) { Write-Error 'tracker hydration output failed; report and continue with plain checklist'; exit 1 }
```

**Standing orders and approval.** Preview every entry in `## Standing orders` with the plan offer and require explicit
user confirmation in the current session before `execute` acts on any loaded order
([standing-orders.md](../../execute/references/standing-orders.md)). On explicit user yes to the shown plan, confirm
`plan.md` has not changed since display, run `agx flow approve plan`, relay the printed receipt verbatim, and (under
`committed` storage) commit the staged planning artifacts under the
[commit contract](../../git/references/commit.md#the-commit-contract). That commit is the only one this skill makes for
the plan.
