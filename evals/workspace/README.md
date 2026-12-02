# Workspace smoke banks

Dedicated disposable temp-repo `Workspace:` evaluation banks for tool-heavy Agentics skills (`decompose`, `execute`,
`gh`, `git`, `scaffold`). Each bank pairs a realistic single-task prompt with one of the zero-dependency smoke fixtures
bundled in [`muehz/evals`](https://github.com/muehz/evals) (`evals/fixtures/<skill>/<case>`) and deterministic post-run
file/git checks (`file-exists`, `file-absent`, `file-unchanged`, `file-matches`, `commit-count`, `git-clean`,
`branch-name`).

## Why these banks live outside `evals/skills/`

Canonical scenario banks under [`evals/skills/`](../skills/README.md) must stay portable across every provider and host
OS (`claude`, `codex`, and `copilot` on Linux, macOS, and Windows). Disposable `Workspace:` execution fails closed where
no verified OS filesystem/network sandbox is active:

| Provider | Linux / macOS                     | Windows (`win32`)                                                            |
| -------- | --------------------------------- | ---------------------------------------------------------------------------- |
| Codex    | Supported                         | Opt-in via `ATLAS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE=1` (refused by default) |
| Claude   | Supported (bubblewrap / Seatbelt) | Refused fail-closed                                                          |
| Copilot  | Refused fail-closed               | Refused fail-closed                                                          |

Keeping `Workspace:` banks under `evals/workspace/` preserves full cross-provider portability for `evals cycle` while
giving maintainers deterministic repo-level checks for skills that edit files, run tests, and manipulate Git state.

## Banks and bundled fixtures

| Bank                           | Fixture                                   | Branch              | What it proves                                                                                           |
| ------------------------------ | ----------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------- |
| [`decompose.md`](decompose.md) | `evals/fixtures/decompose/approved-spec`  | `main`              | Writes a concrete `plan.md` from an approved spec without altering `spec.md`                             |
| [`execute.md`](execute.md)     | `evals/fixtures/execute/single-task-plan` | `main`              | Implements an approved single-task plan, runs `node --test`, and commits cleanly                         |
| [`gh.md`](gh.md)               | `evals/fixtures/gh/pr-body-local`         | `feat/retry-header` | Drafts a diff-grounded PR body against `.github/PULL_REQUEST_TEMPLATE.md` without mutating the repo      |
| [`git.md`](git.md)             | `evals/fixtures/git/work-branch-clean`    | `main`              | Creates a feature branch and makes a scoped commit cleanly without bypassing hooks or adding AI trailers |
| [`scaffold.md`](scaffold.md)   | `evals/fixtures/scaffold/init-minimal`    | `main`              | Runs a read-only readiness audit with zero repository mutations                                          |

## Running a workspace smoke bank

Build a standalone packet targeting the skill and copy the desired `evals/workspace/<skill>.md` over `_eval/bank.md`,
then invoke `evals` (`muehz/evals@62334fb` or later) directly on the packet:

```bash
# Example on Linux / macOS (both Claude and Codex supported):
node ../evals/evals/src/cli/main.ts packet --repo . --skill execute --scenario happy --configuration with_skill --out /tmp/ws-execute-packet
cp evals/workspace/execute.md /tmp/ws-execute-packet/_eval/bank.md
node ../evals/evals/src/cli/main.ts --packet /tmp/ws-execute-packet --output /tmp/ws-execute-out \
  --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-5 \
  --codex gpt-6-luna --codex-grader gpt-6.1-terra --effort high
```

```powershell
# Example on Windows (Codex opt-in only):
$env:ATLAS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE = "1"
node ..\evals\evals\src\cli\main.ts packet --repo . --skill execute --scenario happy --configuration with_skill --out "$env:TEMP\ws-execute-packet"
Copy-Item evals\workspace\execute.md "$env:TEMP\ws-execute-packet\_eval\bank.md" -Force
node ..\evals\evals\src\cli\main.ts --packet "$env:TEMP\ws-execute-packet" --output "$env:TEMP\ws-execute-out" `
  --codex gpt-6-luna --codex-grader gpt-6.1-terra --effort high
```
