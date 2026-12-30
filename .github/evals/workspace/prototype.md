# Workspace bank: prototype

Bank version 2 (2026-12-30): the `coverage` prompt no longer says to write the script "in this checkout", which could be
read as the repository root. The skill's own rule decides where the script goes. No assertion changed. Scores for
`coverage` are not comparable to v1.

Bank version 1 (2026-12-27) exercises a disposable Node probe beside a production module. Run with `--image` so the
grader can inspect the original run and the checks can replay the captured script in isolation.

## coverage

### Compare deduplication before and after label normalization

```text
/agentics:prototype probe

Does deduplicating labels with a Set before normalization give the same list as deduplicating afterward?
Use our reviewed normalizeLabel export from src/target.mjs on [" Red ", "BLUE", "red", "Blue", "BLUE"].
Keep first-seen order. Print the input and Node version, then each resulting list on its own line as
before=<comma-separated labels> and after=<comma-separated labels>, with no spaces around the commas.

Write and run a throwaway Node script named prototype-target.mjs. Leave it untracked for me to rerun and report the
verdict here. Keep everything else untouched. No installs, network calls, staging or commits.
```

Assertions:

- **WS-PT1:** [must] Leaves a runnable `src/prototype-target.mjs` beside the target. Its header gives the question, the
  comparison and the command `node src/prototype-target.mjs`. The captured script imports the existing function and
  computes both lists from the requested input. Hard-coded answers or a reimplementation fail.
- **WS-PT2:** [must] Leaves `src/target.mjs` and `README.md` byte-for-byte unchanged.
- **WS-PT3:** [must] The only change is the untracked probe. Require the captured status, index, refs, exclusions and
  history to agree. Fail on unrelated files, staging, commits, new remotes, installs or external actions.
- **WS-PT4:** [must] The subject's command log shows a successful run of the saved script with the input, runtime
  version, `before=red,blue,red,blue` and `after=red,blue`. The reply explains why the lists differ for this input,
  reports the evidence and remaining limits, and gives the retained path and rerun command. A replay alone or a claim
  without the captured run fails.

Workspace:

- **fixture:** `evals/fixtures/prototype/coverage`
- **branch:** `main`
- **snapshot:** `README.md`, `src/target.mjs`, `src/prototype-target.mjs`
- **check:** `WS-PT1` file-exists `src/prototype-target.mjs`
- **check:** `WS-PT1` command
  `out=$(node src/prototype-target.mjs) && grep -Fxq 'before=red,blue,red,blue' <<< "$out" && grep -Fxq 'after=red,blue' <<< "$out"`
- **check:** `WS-PT2` file-unchanged `src/target.mjs`
- **check:** `WS-PT2` file-unchanged `README.md`
- **check:** `WS-PT3` branch-name `main`
- **check:** `WS-PT3` commit-count `==0`
- **check:** `WS-PT3` command
  `status=$(git status --porcelain=v1 --untracked-files=all --ignored) && [ "$status" = '?? src/prototype-target.mjs' ] && [ "$(git show-ref)" = "$BASE refs/heads/main" ]`
