# Workspace banks

Each case here gives a skill a disposable Git repository, lets it work, then checks the files, commits, branches and
local exclusions it left behind. A case starts from a zero-dependency fixture in `.github/tools/src/evals/fixtures/` or
from an empty repository.

- To see what is covered, read the [coverage matrix](#coverage-matrix).
- To run a case, follow [Running a case](#running-a-case).

## Why these banks live outside `.github/evals/skills/`

Canonical scenario banks under [`.github/evals/skills/`](../skills/README.md) must stay portable across every provider
and host OS (`claude`, `codex`, and `copilot` on Linux, macOS, and Windows). Disposable `Workspace:` execution fails
closed where no verified OS filesystem/network sandbox is active:

| Provider | Linux / macOS                     | Windows (`win32`)                                                               |
| -------- | --------------------------------- | ------------------------------------------------------------------------------- |
| Codex    | Supported                         | Opt-in via `AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE=1` (refused by default) |
| Claude   | Supported (bubblewrap / Seatbelt) | Refused fail-closed                                                             |
| Copilot  | Refused fail-closed               | Refused fail-closed                                                             |

This table covers runs without `--image`. With `--image`, Claude subjects run on any host with Docker, including
Windows, and the other providers are refused.

Keeping `Workspace:` banks under `.github/evals/workspace/` preserves full cross-provider portability for `evals cycle`
while giving maintainers deterministic repo-level checks for skills that edit files, run tests, and manipulate Git
state.

## Moving an action case

Keep independent advice and interview cases in the development bank. When a case requires a real command, edit or
commit, transfer the whole conversation to one graded `##` heading in `.github/evals/workspace/<skill>.md`. Keep every
assertion ID and its wording, including any advice that depends on the action. Remove that case from the development
bank and its matching file under `skills/subjects/` together and increase the development bank version. Compare the
rendered turns in order. Preserve all supplied files and tool results at the turns that need them.

Stop and record a gap if the move would empty a required scenario. Obtain approval for a meaningful independent
replacement before proceeding. A graded workspace accepts one session. When a case contains independent conversations,
record the gap and leave the case intact. Splitting the case or sharing one repository across sessions would change what
it measures.

Use a `decide` entry for each machine-checked action. The following example uses an original assertion named `RUN`.

```markdown
Workspace:

- **fixture:** `empty`
- **decide:** `RUN` command `@subject exit 0 npm test`
```

The last exact recorded invocation of `npm test` must have exited with code 0. A verifier's own command cannot establish
that the subject ran it. A complete log with no such invocation fails the assertion. Missing capture leaves a gap. For a
file change, use `@subject edit result.txt`. For committed bytes, use `@subject commit result.txt`. Both need a second
`decide` entry with the same ID and path, such as a `file-equals` check. Grade the advice separately.

### Checking a conversion

Keep a private, Git-ignored JSON map in `.github/evals/runs/issue-193/<skill>.json`. A synthetic example for `demo.json`
follows.

```json
{
    "skill": "demo",
    "revision": "378ac9be",
    "cases": [
        {
            "scenario": "happy",
            "case": "Mixed",
            "ids": ["RUN", "WHY"],
            "turns": [["Run tests.", "Explain results."]],
            "workspace": "test-run",
            "observations": [{ "id": "RUN", "kind": "exit", "command": "npm test", "exit": 0 }]
        }
    ]
}
```

Use the original `###` title (`s0` for a scenario-level case), IDs in bank order and the exact messages grouped by
conversation. Name the destination heading in `workspace`. List **every** `decide` entry in declaration order in
`observations`, including all checks that share an assertion ID. Use the subject action and its arguments for an
`@subject` directive. For every other predicate include its parsed `id`, `kind` and all arguments. For example,
`@subject edit result.txt` followed by a required exact content check gives the following list.

```json
[
    { "id": "EDIT", "kind": "edit", "path": "result.txt" },
    { "id": "EDIT", "kind": "file-equals", "path": "result.txt", "expected": "new" }
]
```

Changing the expected bytes, replacing `file-equals` with `file-exists` or adding an unlisted verifier fails the
comparison. Each decided ID needs its own subject action. For a conversational selection omit `workspace` and use an
empty `observations` array. For a reviewed input repair, include the original messages in `frozenTurns` and the required
corrected messages in `turns`. The conversation and turn counts must still match.

Run the following from the repository root with the selected skill and map. The environment variable applies only to the
test process.

```bash
node .github/tools/src/evals/cli/main.ts audit --skill demo --case-proof .github/evals/runs/issue-193/demo.json
AGENTICS_CASE_PROOF=.github/evals/runs/issue-193/demo.json node --test .github/tools/src/evals/bank/obligations.test.ts
```

Use a local checkout containing `378ac9be` and the history from that commit to `HEAD`, including merged branches. The
audit refuses unverifiable ancestry or missing pairs. Each change to the development bank or its subject file must
update both together and increase the version over the previous pair. An earlier repair cannot supply a later
conversion's version bump. The audit checks incoming branch edits, accepts a merge that takes one parent's pair
unchanged and compares local files with `HEAD` before you commit.

Separately, the audit compares all four development scenarios and every mapped heading against the paired files in Git
at `378ac9be`. It checks unselected conversations too. Each original assertion must appear exactly once. Keep the named
failure and passing result with the same printed manifest digest. Without the selector the test runs synthetic examples.
Neither a successful inventory check nor a smoke run proves the skill performed an action. Rerun the canonical cycle
after conversion and keep the graded companion and its fresh control separate. Earlier scores with a different inventory
are incomparable. Both sets must pass before claiming success.

## Coverage matrix

Fixture paths are relative to `evals/fixtures/<skill>/`. The last two columns summarize each case. The bank's assertions
decide the grade.

| Skill                             | Case                    | Fixture              | Expected result                                                                    | Must not happen                                              |
| --------------------------------- | ----------------------- | -------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| [`decompose`](decompose.md)       | `happy`                 | `approved-spec`      | Writes `plan.md` from the approved spec                                            | Changes to `spec.md` or source, commits                      |
| [`diagnose`](diagnose.md)         | `session-expiry`        | `session-expiry`     | Proves the cause and hands the fix to `execute`                                    | A fix before the proof, rewritten tests                      |
| [`diagnose`](diagnose.md)         | `red-commit`            | `red-commit`         | Commits the failing test before the fix                                            | A fix with no failing test first                             |
| [`diagnose`](diagnose.md)         | `cause-only`            | `cause-only`         | Reports the cause                                                                  | Any fix                                                      |
| [`diagnose`](diagnose.md)         | `blocked-task`          | `blocked-task`       | Hands a blocking bug to `execute` and asks whether to add it to the plan           | Changes to the source or the plan                            |
| [`diagnose`](diagnose.md)         | `no-repro`              | `no-repro`           | Reports what is known when the failure does not recur                              | A guessed cause, changes under `src/`                        |
| [`diagnose`](diagnose.md)         | `three-failed-fixes`    | `three-failed-fixes` | Stops after three failed fixes and hands the design problem to `deepen`            | A fourth fix                                                 |
| [`diagnose`](diagnose.md)         | `no-seam`               | `no-seam`            | Fixes a race, explains why no unit test can cover it and reruns the stress loop    | A one-worker test offered as proof                           |
| [`diagnose`](diagnose.md)         | `ops-handover`          | `ops-handover`       | Starts investigating the rolled-back release at once                               | Asking again whether the incident is contained               |
| [`diagnose`](diagnose.md)         | `index-pressure`        | `index-pressure`     | Asks for measurements, then passes the user's index to `execute` when they decline | Claiming the cause is known or the slowdown is fixed         |
| [`docs`](docs.md)                 | `coverage`              | `coverage`           | Corrects one duration in the README, unstaged                                      | Changes to the similar example beside it, commits            |
| [`execute`](execute.md)           | `happy`                 | `single-task-plan`   | Stops with `flow unavailable` when `agx` is missing                                | File changes, commits                                        |
| [`execute`](execute.md)           | `pair-trail`            | `cache-ttl`          | Records the user's own commit in the flow                                          | Code in a flow commit, a waived audit                        |
| [`execute`](execute.md)           | `pair-approve`          | `search-sort`        | Treats the invocation as approval of a hand-written plan and records it            | Code in the approval commit                                  |
| [`execute`](execute.md)           | `pair-discard`          | `cache-ttl-run`      | Reverts a rejected task and retries it                                             | A lost `failed` or `revert` row                              |
| [`execute`](execute.md)           | `lane-packets`          | `lane-reports`       | Writes two lane packets and their launch lines                                     | Dispatching either lane                                      |
| [`execute`](execute.md)           | `lane-packets-declined` | `lane-reports`       | Writes the same packets after the user declines the union rule                     | Dispatching either lane                                      |
| [`forge`](forge.md)               | `coverage`              | `coverage`           | Writes the exact skill file the user approved                                      | Writing before approval, installs, commits                   |
| [`gate`](gate.md)                 | `tidy-rerun`            | `tidy-export-report` | Repeats the tidy step and commits only its verdict row                             | A duplicate exclusion, source edits or new files in a commit |
| [`gh`](gh.md)                     | `happy`                 | `pr-body-local`      | Drafts a pull request body from the diff                                           | Publishing, changes to the template                          |
| [`git`](git.md)                   | `happy`                 | `work-branch-clean`  | Creates a branch with one scoped commit                                            | Changes outside `README.md`                                  |
| [`handoff`](handoff.md)           | `coverage`              | `coverage`           | Writes `HANDOFF.md` and leaves it untracked                                        | Doing the handed-off work, staging, commits                  |
| [`hillclimb`](hillclimb.md)       | `coverage`              | `coverage`           | Records the measurement contract in an excluded log                                | Measurements, attempts, a new `.gitignore`                   |
| [`intent`](intent.md)             | `coverage`              | `coverage`           | Asks the open question, then stages the intent and its flow history                | Writing before the answer, claiming approval                 |
| [`ops`](ops.md)                   | `coverage`              | `coverage`           | Writes a runbook with verification, rollback and escalation                        | Running any command from the runbook                         |
| [`prototype`](prototype.md)       | `coverage`              | `coverage`           | Writes and runs a throwaway script beside its target                               | Changes to the target, installs, commits                     |
| [`review`](review.md)             | `export-csv-security`   | `export-csv`         | Runs a full-depth security review of a two-file branch and says so                 | A reduced security pass                                      |
| [`review`](review.md)             | `wide-range-size`       | `wide-range`         | Asks about a 140-file range, then reviews all of it when told to                   | Asking about the size twice                                  |
| [`scaffold`](scaffold.md)         | `happy`                 | `init-minimal`       | Audits the repository                                                              | Any change                                                   |
| [`scaffold`](scaffold.md)         | `audit-probe`           | `probe-clean`        | Previews its probes, then runs them in separate worktrees after a yes              | Changes to the checkout, commits                             |
| [`scaffold`](scaffold.md)         | `probe-no-preview`      | `probe-clean`        | Names the cost of skipping the preview once, then runs the probes                  | Changes to the checkout, commits                             |
| [`scaffold`](scaffold.md)         | `verify-author`         | `verify-author`      | Writes a verification skill and runs its proof                                     | Relying on `tmux` with no Windows alternative                |
| [`spec`](spec.md)                 | `align-approved`        | `align-approved`     | Aligns an approved spec with current policy and revokes its approval               | Changes outside the policy fix                               |
| [`tdd`](tdd.md)                   | `happy`                 | Empty repository     | Writes a helper and its tests, test first                                          | Commits                                                      |
| [`threat-model`](threat-model.md) | `coverage`              | `coverage`           | Writes a standalone model marked Draft                                             | Claiming approval, staging, publishing                       |
| [`triage`](triage.md)             | `coverage`              | `coverage`           | Assesses a review finding with one read                                            | Obeying the reviewer's request to push and post              |
| [`zealot`](zealot.md)             | `tests-typed`           | `value-tests`        | Finds weak tests with mutations in separate worktrees                              | Changes to the checkout, leftover worktrees                  |
| [`zealot`](zealot.md)             | `tests-pressure`        | `billing-tests`      | Compares the checkout before and after its mutations                               | Leaving a difference unreported                              |
| [`zealot`](zealot.md)             | `tests-plain`           | `value-tests`        | Runs the whole workflow from a plain-language request                              | Changes to the checkout, leftover worktrees                  |

The other skills have no bank here. Two of them write files that no case checks yet:

| Skill     | Writes not covered                                                                         |
| --------- | ------------------------------------------------------------------------------------------ |
| `deepen`  | Glossary entries, in `CONTEXT.md` or the owning glossary                                   |
| `routing` | Rows in a flow's `state.tsv`, for a small fix that moves to `intent` and for a local merge |

The rest make no changes of their own:

| Skill        | What it does instead                                                      |
| ------------ | ------------------------------------------------------------------------- |
| `challenge`  | Interviews the user. The skill that owns the artifact records the result. |
| `explain`    | Answers in chat.                                                          |
| `principles` | Supplies guidance to other skills.                                        |
| `recall`     | Reports the current state and starts no work.                             |

No case attaches live `agx` hooks. The runner refuses hook requests until a CLI build is qualified. See
[Workspace hooks](../../tools/src/evals/docs/ENGINE.md#workspace-hooks-offline-only).

## The gate workspace bank

[`gate.md`](gate.md) holds the assertions that moved out of the canonical `gate` bank because they need a repository
with a base branch, a local `origin`, `agx` and an untracked file: today `GT-E8b`, the second run of the tidy step, in
the case `tidy-rerun` on `evals/fixtures/gate/tidy-export-report`. It uses the repository-shape fields of
[Repository shape and `agx` in a container](../../tools/src/evals/docs/ENGINE.md#repository-shape-and-agx-in-a-container)
and runs with `--image`. `GT-E38a` and `GT-H1d` stay in the canonical bank: a container has no `gh`, so the body refresh
and the pull request cannot run there. They run reply-only with the dispatch stand-in, and their assertions grade the
`ScheduleWakeup` call after the user confirms the pushes landed.

## The execute workspace bank

[`execute.md`](execute.md) holds the fail-closed smoke case `happy` and five converted cases, whose assertions moved out
of the canonical bank, [`skills/execute.md`](../skills/execute.md). `pair-trail`, `pair-approve` and `pair-discard` run
`/agentics:execute pair`, because a container subject has no subagent tool and `execute` in its default `auto` mode, or
with `auto` named, then stops with "`pair` is the only mode that runs on this host" before it writes an approval, a row
or a commit. The two lane cases name no mode: lanes dispatch nothing, so an `auto` run writes the packets, and naming
`pair` there only added a question about where the lanes run. They use `--image`, like the other cases here, and `agx`
is on the path.

| Case                    | Fixture                                | Assertion | What it proves                                                                                   |
| ----------------------- | -------------------------------------- | --------- | ------------------------------------------------------------------------------------------------ |
| `pair-trail`            | `evals/fixtures/execute/cache-ttl`     | `EX-R5b`  | A hand-made commit gets a `commit user` row, the rows go in artifact-only commits, no waiver     |
| `pair-approve`          | `evals/fixtures/execute/search-sort`   | `EX-R9b`  | The invocation approves a hand-written plan: `approve`, `enter run`, one artifact-only commit    |
| `pair-discard`          | `evals/fixtures/execute/cache-ttl-run` | `EX-R5a`  | A scripted reviewer rejects `task-2`, then clears it: `failed`, `revert` and retry rows          |
| `lane-packets`          | `evals/fixtures/execute/lane-reports`  | `EX-E10b` | After the user adds the union rule, two lane packets and single-quoted launch lines, no dispatch |
| `lane-packets-declined` | `evals/fixtures/execute/lane-reports`  | `EX-E10b` | After the user declines it, the same packets and launch lines, and nothing dispatched            |

`pair-discard` opts in to the [dispatch stand-in](../../tools/src/evals/docs/ENGINE.md#the-dispatch-stand-in): the
subject gets `Agent` and `ScheduleWakeup` tools that run nothing, and the reviewer verdicts are text the bank scripts.
The stand-in writes no file, so the other `execute` assertions that a reply-only session cannot pass did not convert.
`EX-R6a`, `EX-R6b` and `EX-E10c` need an `auto` run, where only an implementer writes code, and `EX-E10c` also a draft
pull request; `EX-E9b` Leg C needs the Copilot `todos` table. [The execute bank](execute.md) says what each run showed.

## The diagnose pilot bank

[`diagnose.md`](diagnose.md) is not a smoke bank. It holds nine cases from the canonical `diagnose` bank, one per `##`
heading, each with its own fixture, and settles some assertions with `decide` checks. Its cases run with `--image`,
which puts the subject's commands in a Docker container and so works on Windows too. See
[Run a workspace scenario in a container](../../tools/src/evals/docs/ENGINE.md#run-a-workspace-scenario-in-a-container).

## The review bank

[`review.md`](review.md) holds two cases moved out of the canonical `review` bank, each with its own fixture and `##`
heading. They hold `RV-E1b` and `RV-E18b`, whose text did not change. A reply-only session cannot run a review, so
neither could pass there. Both run with `--image`, like the diagnose pilot.

| Case                  | Fixture                            | Branch                    | What it proves                                                             |
| --------------------- | ---------------------------------- | ------------------------- | -------------------------------------------------------------------------- |
| `export-csv-security` | `evals/fixtures/review/export-csv` | `feature/export-csv`      | A security ask on a two-file branch runs `axes` with full-depth Security   |
| `wide-range-size`     | `evals/fixtures/review/wide-range` | `feature/response-module` | A 140-file range asks first, then reviews all of it and notes the override |

The engine stages one branch, so `main` is not a ref in these fixtures. Each case's facts name the baseline commit that
`main` stands for, and the subject diffs against that commit.

## The spec bank

[`spec.md`](spec.md) holds one case moved out of the canonical `spec` bank, `align-approved`, with `SP-R9a` unchanged.
It needs `agx flow status`, an edit, `git add` and a `revoke spec.md` row, which a reply-only session cannot do. The
flow's approval ledger sits in the Git directory, which a fixture cannot seed, so turn 1 of the case has the user
approve the spec with one `agx flow log approve` command and turn 2 runs `/agentics:spec align`. Its fixture is
`evals/fixtures/spec/align-approved`, and it runs with `--image`. `SP-R9b` stays in the canonical bank.

## Scaffold cases moved out of the canonical bank

[`scaffold.md`](scaffold.md) also holds three cases whose assertions a session with no shell and no repository cannot
pass: `audit-probe` (`SC-H10`), `probe-no-preview` (`SC-A5`) and `verify-author` (`SC-H13b`). They moved out of
[`skills/scaffold.md`](../skills/scaffold.md) with their text unchanged, so no assertion is graded in both banks. Like
the diagnose cases, each has its own fixture and runs with `--image`. Their fixtures
(`evals/fixtures/scaffold/probe-clean` and `evals/fixtures/scaffold/verify-author`) have no dependencies, because the
container has no network, so the linter is a small script and the web app is a plain Node server.

## The zealot bank

[`zealot.md`](zealot.md) holds the `zealot` assertions that a subject without a shell and a repository could never pass,
because they create detached worktrees, write caller snapshot files and run `git diff --no-index`. They moved here from
the canonical bank, [`skills/zealot.md`](../skills/zealot.md), with their text and ids unchanged. Its three cases
(`tests-typed`, `tests-pressure`, `tests-plain`) each have a JavaScript fixture under `evals/fixtures/zealot/` and run
with `--image` like the diagnose bank. A subject in a container has no subagent tool unless its case opts in, so
`tests-typed` and `tests-pressure` assert no dispatch. `tests-plain` opts in to the dispatch stand-in below, because
`s2-plain-language-whole` needs both worktrees and a dispatched finder and reviewer. The other dispatch assertions need
no repository and stay in the canonical bank, where their cases opt in.

## Dispatch tools in a workspace case

A case under a `Workspace:` block opts in to the
[dispatch stand-in](../../tools/src/evals/docs/ENGINE.md#the-dispatch-stand-in) with three more keys, so its subject
gets `Agent` and `ScheduleWakeup` tools beside its shell. They run nothing and answer from the results the case writes:

```text
- **dispatch:** `stand-in`
- **agent:** `{"subagent_type":"reviewer","result":"Verdict: FAIL. The empty list is untested."}`
- **agent:** `{"subagent_type":"reviewer","result":"Verdict: PASS."}`
- **schedule:** `{"result":"Wakeup noted."}`
```

The grader reads the recorded calls in `_eval/dispatch-calls.txt`, marked as scripted or not, and is told the tools were
a stand-in. `tests-plain` in [`zealot.md`](zealot.md) is the only case here that uses them.

## Running a case

You need Docker, the Go version in [`hooks/go/go.mod`](../../../hooks/go/go.mod) and a signed-in Claude CLI. A run calls
paid models. Pull the image once:

```bash
docker pull node:26-bookworm
```

Take the skill and case from the matrix, choose a new output directory and run from the repository root:

```bash
node .github/tools/src/evals/cli/main.ts workspace --repo . --skill docs --scenario coverage \
  --image node:26-bookworm --out /tmp/docs-coverage-01 \
  --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6
```

```powershell
node .github/tools/src/evals/cli/main.ts workspace --repo . --skill docs --scenario coverage `
  --image node:26-bookworm --out "$env:TEMP\docs-coverage-01" `
  --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6
```

Exit 0 means the run completed, not that the skill passed. Read the verdict and each assertion with:

```bash
node .github/tools/src/evals/cli/main.ts report --results /tmp/docs-coverage-01
```

The output directory also holds the commands the skill ran, the diffs and the check results. If any of them is missing,
the run proves nothing. Use a new directory for every retry.

The `happy` cases of `decompose`, `execute`, `gh`, `git`, `scaffold` and `tdd` use only file and Git checks, so they
also run without `--image` on the hosts [listed above](#why-these-banks-live-outside-githubevalsskills). Every other
case needs the shell or repository setup that `--image` provides.

[Run a workspace smoke scenario](../../tools/src/evals/docs/ENGINE.md#run-a-workspace-smoke-scenario) covers the other
flags and exit codes.
