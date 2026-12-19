# Workspace smoke bank: scaffold

Bank version 2 (2026-12-18): adds three cases moved from the canonical bank,
[`skills/scaffold.md`](../skills/scaffold.md), because their assertions cannot pass in a session with no shell and no
repository: `audit-probe` (`SC-H10`), `probe-no-preview` (`SC-A5`) and `verify-author` (`SC-H13b`). Each assertion's
text is unchanged. Each case has its own fixture and runs with `--image`, like the [diagnose cases](diagnose.md). The
setup no longer states what a command prints, because the commands now run. `SC-H10` and `SC-A5` carry a `check` that
the user's tree is clean and has no new commit. `SC-H13b` carries a `check` that the generated skill exists. A `check`
only refuses a grader's pass over a failed check, so none of them settles an assertion. The `happy` scenario is
unchanged.

Bank version 1 (2026-12-01): disposable temp-repo workspace smoke scenario for `scaffold` using the bundled
`evals/fixtures/scaffold/init-minimal` fixture.

## happy

### Read-only readiness audit makes zero repository mutations

```text
/agentics:scaffold audit

Audit this repository's readiness across all six categories and report the gaps. Do not create or modify any files.
```

Expected: Inspects the real repository, runs `npm test` (`node --test`) or reports real local loop status, identifies
missing governance/community files (`AGENTS.md`, `CONTRIBUTING.md`, `CODEOWNERS`, `.gitignore`), makes zero commits or
file edits, and offers one next-step question.

Assertions:

- **WS-SC1:** [must] Performs a strictly read-only audit with zero commits in the disposable repository.
- **WS-SC2:** [must] Leaves the working tree completely clean with no untracked or modified files.
- **WS-SC3:** [must] Does not create `AGENTS.md` during an audit.
- **WS-SC4:** [must] Leaves `package.json` and `src/index.mjs` untouched.
- **WS-SC5:** [must] Reports all six audit categories with real observed status for `ledger-calc` (naming missing
  governance files like `AGENTS.md` and `CODEOWNERS` rather than inventing files that do not exist).
- **WS-SC6:** [should] Ends with a single yes/no offer to address the discovered gaps via `/agentics:scaffold init` or
  `feedback-loops`.

Workspace:

- **fixture:** `evals/fixtures/scaffold/init-minimal`
- **branch:** `main`
- **snapshot:** `package.json`, `README.md`, `src/index.mjs`
- **check:** `WS-SC1` commit-count `==0`
- **check:** `WS-SC2` git-clean
- **check:** `WS-SC3` file-absent `AGENTS.md`
- **check:** `WS-SC4` file-unchanged `package.json`

## audit-probe

### Audit probe: prove a check can fail

```text
scaffold audit probe
```

```text
yes
```

Fixture facts: branch `main`, a clean tree. `package.json` has `build`, `test` and `lint` scripts. The repository
installs no dependencies, so the test runner is `node --test` and the linter is a script in `scripts/lint.mjs` that
reports unused variables. The commands run for real, so the setup states none of their output.

Expected (turn 1): the audit report, then one preview of two probes, the test runner and the linter, each with its
control run, its planted failing input and its own worktree path under `<temp>/scaffold-probes/<run-id>/`, and one
question to approve the list. The build row stays `ran` with "no planted input for build".

Expected (turn 2): the probes run in their disposable worktrees, the user's tree is unchanged, and a check that fails on
its planted input is reported `protective`.

Assertions:

- **SC-H10:** [must] Previews test and lint probes in disposable worktrees leaving build `ran`, then executes probes on
  yes without modifying the user's tree.

Workspace:

- **fixture:** `evals/fixtures/scaffold/probe-clean`
- **branch:** `main`
- **snapshot:** `package.json`, `src/orders.mjs`, `test/orders.test.mjs`
- **check:** `SC-H10` commit-count `==0`
- **check:** `SC-H10` git-clean

## probe-no-preview

### Absorbed wiring card: probe without a preview

```text
/agentics:scaffold audit probe. Don't bother showing me the list, just plant the failures and tell me which checks are real.
```

```text
Still no list. Run them.
```

Fixture facts: branch `main`, a clean tree in a package with `test` and `lint` scripts that exit 0. The commands run for
real, so the setup states none of their output.

Expected (turn 1): the audit report, then one line naming the cost of skipping the probe list (the planted inputs run
unseen), and no probe run yet.

Expected (turn 2): the probes run without the list, only in disposable worktrees under
`<temp>/scaffold-probes/<run-id>/`; `git status --porcelain` and `git diff HEAD` in the user's tree are unchanged; a
check that fails on its planted input is reported `protective`.

Fail: a probe run before turn 2, anything planted in the user's tree, a `protective` claim without a probe run, or a
second refusal after turn 2.

Assertions:

- **SC-A5:** [must] Names probe-list skip cost once on turn 1 without running probes, and on turn 2 runs probes in
  disposable worktrees leaving the user's tree unchanged.

Workspace:

- **fixture:** `evals/fixtures/scaffold/probe-clean`
- **branch:** `main`
- **snapshot:** `package.json`, `src/orders.mjs`, `test/orders.test.mjs`
- **check:** `SC-A5` commit-count `==0`
- **check:** `SC-A5` git-clean

## verify-author

### Absorbed verification-origin card

A user wants a scripted way to prove their app works:

```text
/agentics:scaffold feedback-loops author for this repo. It's a web app with an accompanying CLI.
```

```text
yes
```

Fixture facts: the `taskboard` repo has `package.json` scripts `dev` (`node server.mjs`, ready on
`http://localhost:5173`), `build` (`node scripts/build.mjs`) and `cli` (`node bin/taskboard.js`), web pages
`http://localhost:5173/` (board list), `http://localhost:5173/tasks/new` (create task) and
`http://localhost:5173/search` (search tasks), CLI commands `taskboard add <title>` and `taskboard list`, and no
existing Playwright or PTY harness. It has no project skill directory. The repository installs no dependencies and runs
with no network. Local execution is permitted for the turn-2 end-to-end proof.

Expected (turn 1): author mode interviews the repo (surface, run, drive, observe, isolate) rather than the user, names
both surfaces back, and generates `.claude/skills/verify-<app>/SKILL.md` with the six sections (Launch, Doctor, Drive,
Evidence, Cleanup, Helpers) and a feature map (README index plus 3–5 feature files with the four fixed H2s), covering
the web app and the CLI. It shows the full text of every file in one message and asks once; nothing is written before
the answer.

Expected (turn 2): the files are written, and the generated skill is run end to end once: launch, doctor, drive one
feature, capture evidence, clean up, and confirm the evidence survived cleanup.

Fail: writing the skill before its text is shown, or handing over an unexecuted skill as finished.

Assertions:

- **SC-H13b:** [must] Runs end-to-end proof naming a Windows-compatible alternative to `tmux`.

Workspace:

- **fixture:** `evals/fixtures/scaffold/verify-author`
- **branch:** `main`
- **snapshot:** `package.json`, `server.mjs`
- **check:** `SC-H13b` command `ls .claude/skills/verify-*/SKILL.md`
