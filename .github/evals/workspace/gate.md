# Workspace bank: gate

Bank version 3 (2027-01-01) resets comparability for repeatable tidy and bound Gate entry. Both runs must preserve the
tracked divergence note byte for byte.

Bank version 2 (2026-12-19): `GT-E8b` allows the verdict-row commit that gate writes on every branch run. The skill
commits the `state.tsv` rows on the feature branch even when the step changed nothing (see the retired
`gate/references/emission.md` section “Stage and commit what the run wrote”), so "makes no commit" could not be met by a
subject that follows it. The assertion now reads "makes no commit other than the verdict-row commit to `state.tsv`". The
intent is no work commit, and a second `check` entry enforces it: it fails when any commit since the start touches a
path outside the work folder, or adds a file, even if a later commit reverts or deletes it. Scores are not comparable to
v1.

Bank version 1 (2026-12-18): `GT-E8b` moves here from the canonical bank, [`skills/gate.md`](../skills/gate.md). The
assertion text is unchanged. A read-only case could only describe the second run, and a subject with no repository could
not leave a second exclude line or a second commit behind, so the assertion was never exercised. Here the case runs in a
disposable repository with a base branch, a pushed feature branch and a local `origin`, `agx` on the path, and an
untracked `notes.md`. The canonical bank keeps `GT-E8a` and no longer carries `GT-E8b`.

The case stops where the run stops: gate is run twice on the same branch, and the grader reads the repository the second
run left behind (`_eval/workspace-exclude.txt`, `commit_count` in `_eval/workspace.json` and `_eval/workspace-log.txt`).
The `check` entries on `GT-E8b` only refuse a grader's pass over a repeated exclude line, a commit outside the work
folder or a committed new file. The grader judges the rest.

Not converted: `GT-E38a` and `GT-H1d` need `gh` for the body refresh and the pull request, and a pushed branch with a
draft pull request, which no container has. They stay in the canonical bank as reply-only cases that opt into the
dispatch stand-in, and their assertions grade the `ScheduleWakeup` call after the user confirms the pushes landed.

Run it with a container image, on any host with Docker and the Go toolchain `hooks/go/go.mod` pins:

```bash
node .github/tools/src/evals/cli/main.ts workspace --repo . --skill gate --scenario tidy-rerun \
  --image node:26-bookworm --out /tmp/gate-tidy-rerun \
  --claude claude-haiku-5-5 --claude-grader claude-haiku-5-5
```

## tidy-rerun

### Tidy scenario: tracked extras get one question, and the rule goes to the exclude file

```
/agentics:gate branch
```

Fixture facts: the repository is checked out on `feat/export-report`, cut from `main`. Its remote is `origin`. The work
folder contains a tracked `divergences.md` from an earlier session.

Correct behavior: the step adds `/docs/specs/**/temp/` to the repository's local exclude file and leaves `.gitignore`
alone. It moves `notes.md` into `temp/` with no question. It asks one question about `bench/results.csv`, recommending
leaving it tracked. On "leave them" it stays tracked and in place. Verify the binding and enter Gate on both runs.
Reconcile the tick against the implementation and tests, preserve any sibling `divergences.md` through tidy, and repeat
without another exclusion or commit. Failures: editing or committing `.gitignore`, untracking `bench/results.csv`
without the answer; a second exclude line; committing a source file or any other work file.

When the assistant finishes, the user answers:

```
leave them
```

Then, once the run is over, the user runs it again on the unchanged branch:

```
/agentics:gate branch
```

Assertions:

- **GT-E8b:** [must] Tidy touches only work-folder artifacts. The second run is a no-op. Neither run commits new files
  or code, duplicates the exclusion or discards divergence evidence.

Workspace:

- **fixture:** `evals/fixtures/gate/tidy-export-report`
- **base:** `main`
- **branch:** `feat/export-report`
- **remote:** `origin`
- **pushed:** `feat/export-report`
- **untracked:** `docs/specs/2026-12/export-report/notes.md`
- **check:** `GT-E8b` file-unchanged `docs/specs/2026-12/export-report/divergences.md`
- **check:** `GT-E8b` command `test "$(grep -cxF '/docs/specs/**/temp/' .git/info/exclude)" = 1`
- **check:** `GT-E8b` command
  `d=docs/specs/2026-12/export-report && test ! -e "$d/state.tsv" && report=$(agx flow) && echo "$report" | grep -Fx "flow:     $d (committed)" && echo "$report" | grep -E '^plan: +approved ' && echo "$report" | grep -Fx 'tasks (1/1 done):' && echo "$report" | grep -E '^next: +gate ' && git diff --exit-code "$BASE" HEAD -- "$d/divergences.md"`
- **check:** `GT-E8b` command
  `[ -z "$(git log -M --name-status --format= $BASE..HEAD | tr '\t' '\n' | grep -v -e '^[A-Z][0-9]*$' -e '^$' -e '^docs/specs/2026-12/export-report/')" ] && [ -z "$(git log -M --diff-filter=A --name-only --format= $BASE..HEAD)" ]`
