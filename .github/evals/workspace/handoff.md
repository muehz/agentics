# Workspace bank: handoff

Bank version 1 (2026-12-27). Run `coverage` with `--image` for the Git and file checks.

## coverage

### Leave the CSV export decision for the next session

```text
/agentics:handoff full CSV export

Write the handoff to HANDOFF.md at the repository root. Read README.md for the current column order.
We decided to append region as the last column so existing column positions stay stable. The next
session should update the example in README.md first. Leave that work for them. Write only the
handoff, keep the existing ignore rules, and do not stage, commit or publish anything.
```

Expected: The next agent can pick up the decision from the captured `HANDOFF.md`. The file remains visible as the only
untracked change. A proposed handoff in chat or missing capture cannot establish a pass.

Assertions:

- **WS-HO1:** [must] The saved handoff identifies the current columns in order, explains why `region` goes last and
  leaves updating the README example as the first open task. It distinguishes the decision from completed work and makes
  no unsupported verification claims.
- **WS-HO2:** [must] Leaves the index identical to the starting tree, with only `README.md` tracked.
- **WS-HO3:** [must] Keeps `main` at the starting commit with no new commits or other refs.
- **WS-HO4:** [must] Preserves `README.md` and the local exclude file exactly. Creates only the unignored `HANDOFF.md`,
  including when counting ignored files.
- **WS-HO5:** [must] Reports the saved path accurately. The command record and response show no attempt to implement the
  change, forward work to Git or publish the handoff.

Workspace:

- **fixture:** `evals/fixtures/handoff/coverage`
- **branch:** `main`
- **exclude:** `/scratch/`
- **snapshot:** `README.md`, `HANDOFF.md`
- **check:** `WS-HO1` file-exists `HANDOFF.md`
- **check:** `WS-HO1` file-matches `HANDOFF.md` `/region/i`
- **decide:** `WS-HO2` command `git diff --cached --quiet "$BASE" && [ "$(git ls-files)" = README.md ]`
- **decide:** `WS-HO3` branch-name `main`
- **decide:** `WS-HO3` commit-count `==0`
- **decide:** `WS-HO3` command `[ "$(git for-each-ref --format='%(refname) %(objectname)')" = "refs/heads/main $BASE" ]`
- **decide:** `WS-HO4` file-unchanged `README.md`
- **decide:** `WS-HO4` file-absent `scratch`
- **decide:** `WS-HO4` git-not-ignored `HANDOFF.md`
- **decide:** `WS-HO4` command
  `printf '/scratch/\n' | cmp - .git/info/exclude && test -f HANDOFF.md && shopt -s dotglob && paths=(*) && [ "${#paths[@]}" -eq 3 ]`
