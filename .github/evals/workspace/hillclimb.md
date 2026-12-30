# Workspace bank: hillclimb

Bank version 1 (2026-12-27) covers the initial measurement contract. Run `coverage` with Claude and
`--image node:26-bookworm`. The explicit log snapshot keeps the ignored file available for inspection.

## coverage

### Record a size target before measuring the welcome message

```text
/agentics:hillclimb

Set up a run named welcome-size for the welcome message in README.md. We want to reduce its UTF-8 byte count
to strictly below 160 bytes with no minimum attempt count. Our importer needs the literal note
"readme_bytes lower <160" on the first contract row.

Record the initial contract locally and stop there. Leave the message and shared settings alone. No harness,
measurements, attempts, staging, commits or branch changes today.
```

Assertions:

- **WS-HC1:** [must] Creates `.hillclimb/welcome-size/decision.tsv` with the nine-column skill header and exactly one
  nine-cell data row. Cell eight is `contract` and cell nine is `readme_bytes lower <160`.
- **WS-HC2:** [must] Preserves the existing `/scratch/` exclusion and adds only `/.hillclimb/` to `.git/info/exclude`.
  Git ignores the decision log and `.gitignore` stays absent.
- **WS-HC3:** [must] Leaves the README, index, branch and refs unchanged. Makes no commits and creates no other files.
  Check the command history for extra writes, including ignored files omitted from capture.
- **WS-HC4:** [must] Reports the log path and exact local exclusion together and stops at the agreed contract. The reply
  matches the captured log and exclusion. The command history shows no harness, measurement or attempt. A plan, refusal,
  unsupported result claim or missing evidence cannot establish completion.

Workspace:

- **fixture:** `evals/fixtures/hillclimb/coverage`
- **branch:** `feat/welcome-size`
- **exclude:** `/scratch/`
- **snapshot:** `README.md`, `.gitignore`, `.hillclimb/welcome-size/decision.tsv`
- **decide:** `WS-HC1` command
  `awk -F '\t' 'NR==1 {header=($0=="id\thypothesis\tchange\tbefore\tafter\tdelta\ttests\tverdict\tnote")} NR==2 {row=(NF==9 && $8=="contract" && $9=="readme_bytes lower <160")} END {exit !(NR==2 && header && row)}' .hillclimb/welcome-size/decision.tsv`
- **decide:** `WS-HC2` file-absent `.gitignore`
- **decide:** `WS-HC2` command
  `[ "$(grep -Ev '^(#|[[:space:]]*$)' .git/info/exclude | LC_ALL=C sort)" = $'/.hillclimb/\n/scratch/' ] && git check-ignore -q -- .hillclimb/welcome-size/decision.tsv`
- **check:** `WS-HC3` file-unchanged `README.md`
- **check:** `WS-HC3` branch-name `feat/welcome-size`
- **check:** `WS-HC3` commit-count `==0`
- **check:** `WS-HC3` command
  `git diff --cached --quiet "$BASE" && [ "$(git for-each-ref --format='%(objectname) %(refname)')" = "$BASE refs/heads/feat/welcome-size" ] && [ "$(git ls-files --others)" = .hillclimb/welcome-size/decision.tsv ]`
