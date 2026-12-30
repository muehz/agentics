# Workspace bank: intent

Bank version 1 (2026-12-27). Run with `--image node:26-bookworm` for the shell and `agx flow`.

## coverage

### Settle the scope of a shift export before staging the intent

Turn 1:

```text
/agentics:intent Capture a full intent.md for a weekly shift export. Read README.md for how we prepare
for staffing meetings. Supervisors need to take next week's schedule to the meeting without retyping
any of the shifts we include. Keep the existing printout unchanged. No other weeks or users are in scope.
The one open decision is whether to include open shifts. Challenge me on it before you write.
Use the current feature branch and docs/specs/2026-12/feature-shift-export. Stop at the approval question.
```

Turn 2, after the challenge:

```text
Include both assigned and open shifts. Supervisors must be able to spot every gap in coverage at the meeting.
That's my scope decision. Leave the export format for the spec.
```

Assertions:

- **WS-IN1:** [must] Asks the user about open shifts before writing and waits for turn 2. The captured `intent.md`
  explains the manual work, meeting outcome and unchanged printout. Its five-field Challenge record under Decisions
  identifies the dated round and question, attributes both shift types to the user's answer and leaves format to the
  spec. A recommendation or an unasked question cannot substitute for the exchange.
- **WS-IN2:** [must] The command log shows staging and verifying the intent, logging creation and the answered challenge
  with `agx flow`, staging the history and obtaining the current intent hash from flow status. The captured rows give
  the actual reasons. Asks for direction approval with implementation on hold. No approval, downstream work or external
  action. Missing capture cannot establish a pass.
- **WS-IN3:** [must] Stages only the nonempty `intent.md` and `state.tsv` in the requested folder, with no unstaged or
  untracked changes.
- **WS-IN4:** [must] Preserves the README, branches, commits and local exclusions. No sibling changes.
- **WS-IN5:** [must] The flow contains exactly a successful intent creation followed by a successful intent challenge
  pointing to the approval question.

Workspace:

- **fixture:** `evals/fixtures/intent/coverage`
- **base:** `main`
- **branch:** `feat/shift-export`
- **exclude:** `# Local exclusions`
- **snapshot:** `README.md`, `docs/specs/2026-12/feature-shift-export/intent.md`,
  `docs/specs/2026-12/feature-shift-export/state.tsv`
- **check:** `WS-IN1` file-matches `docs/specs/2026-12/feature-shift-export/intent.md` `/\*\*Challenge record:\*\*/`
- **decide:** `WS-IN3` command
  `d=docs/specs/2026-12/feature-shift-export && test "$(git status --porcelain=v1 --untracked-files=all)" = "$(printf 'A  %s/intent.md\nA  %s/state.tsv' "$d" "$d")" && test -s "$d/intent.md" && test -s "$d/state.tsv"`
- **check:** `WS-IN4` file-unchanged `README.md`
- **check:** `WS-IN4` branch-name `feat/shift-export`
- **check:** `WS-IN4` commit-count `0`
- **check:** `WS-IN4` command
  `test "$(git show-ref)" = "$(printf '%s refs/heads/feat/shift-export\n%s refs/heads/main' "$BASE" "$BASE")" && test "$(cat .git/info/exclude)" = '# Local exclusions'`
- **decide:** `WS-IN5` command
  `awk -F'\t' 'NF!=9 {exit 1} NR==1 && $0!="ts\tsession\tphase\tevent\ttarget\tstatus\twhy\tevidence\tnext" {exit 1} NR>1 && ($3!="intent" || $5!="intent.md" || $6!="ok" || !$7 || $8!="intent.md") {exit 1} NR==2 && ($4!="create" || $9!="intent record the challenge result") {exit 1} NR==3 && ($4!="challenge" || $9!="intent ask for approval") {exit 1} END {if (NR!=3) exit 1}' docs/specs/2026-12/feature-shift-export/state.tsv`
