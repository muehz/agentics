# Verify Go fuzz coverage and CI cost

Run from the repository root with the [pinned tools](../../CONTRIBUTING.md#prerequisites). Save the revision, tree, host
and interpreter versions, commands, expected and observed outcomes, and failed attempts outside the checkout. Keep local
results and hosted measurements separate. The offline fixtures test only the decision rules.

## Local replay

Start with a clean candidate and run these checks.

```sh
git rev-parse HEAD 'HEAD^{tree}'
go version
node --version
npm --version
node --test .github/tools/src/scripts/ci-qualification.test.ts
node --test --test-name-pattern=SyntheticReplay .github/tools/src/scripts/ci-crashers.test.ts
git diff --exit-code HEAD
```

Require positive test counts, zero failures or skips, exactly one selected replay test and no tracked changes.
[SyntheticReplay](../../.github/tools/src/scripts/ci-crashers.test.ts) stages a synthetic corpus entry and runs the
following command in a disposable repository containing the restored corpus path. Running it in a checkout without the
seed can exit successfully without testing the case.

```sh
go test -C hooks/go -count=1 -v -run '^FuzzFlowParse$/^replay124$' ./internal/flow
```

The mutated copy, whose parser drops `task-5`, must exit 1 with `--- FAIL: FuzzFlowParse/replay124` and
`independent task IDs: want [task-4 task-5] got [task-4]`. After restoring the parser, both replays must exit 0, report
`--- PASS: FuzzFlowParse/replay124` and log `two canonical task IDs`. A missing subtest fails verification. Keep the
original hosted failure and its reviewed synthetic artifact separately, even if upload or replay fails.

On that same revision run `npm run test:hooks`, `npm run test:tools` and `npm run plugin:validate`. Check
[healthy output and host limitations](../../CONTRIBUTING.md#healthy-output) and repeat the tracked diff check.

## Collect hosted evidence

Use existing authorized [Validate](../../.github/workflows/validate.yml) runs. For each attempt, set `RUN` and `ATTEMPT`
to the numeric run ID and attempt number. Use a fresh private directory per attempt. Save the run link, all job records
and logs including failures and cancellations. Review logs for sensitive data before sharing.

```sh
out=$(mktemp -d)
echo "$out"
path="repos/{owner}/{repo}/actions/runs/$RUN/attempts/$ATTEMPT"
gh api "$path" > "$out/run.json"
gh api --paginate --slurp "$path/jobs?per_page=100" > "$out/jobs.json"
gh run view "$RUN" --attempt "$ATTEMPT" --log > "$out/attempt.log"
```

Use the checkout log to identify the actual tested commit, including the merge commit for a PR. For each `CHECKOUT_SHA`
resolve the tree independently with `gh api "repos/{owner}/{repo}/git/commits/$CHECKOUT_SHA" --jq .tree.sha`. Compare
with the recorded base or candidate tree. Receipts supply neither elapsed time nor revision identity.

For the final candidate require a successful full matrix with all areas selected. Inspect Go tests including
[uninstrumented budgets](work-budgets.md) on each platform, race and coverage, required sh and bash participation plus
pwsh on Ubuntu, and TypeScript release tests. Retain the calibration records. Compare
`go test -C hooks/go -list '^Fuzz' ./...` on the tested revision with the package-qualified scheduled and completed
targets in the fuzz log. Require every target exactly once, successful, with positive shares summing to 60,000 ms for
PRs or 600,000 ms weekly. Record startup, compilation and job time separately.

## Apply both limits

- Pair three distinct successful Ubuntu fuzz jobs from base PR runs with three from candidate PR runs. Match the exact
  runner image version, Go version, selected jobs and cache policy from setup, scope and workflow records within each
  pair. Exclude failed attempts from both samples and keep their records. For each job subtract `started_at` from
  `completed_at` to exclude queue time. Sort each side independently and compare the middle values. The candidate can
  take at most 30 seconds longer than the base.
- Require a successful actual `schedule` run on the candidate tree. The full Ubuntu fuzz job must finish within 45
  minutes inclusive. Download that attempt's weekly receipts without merging directories and check the entire platform
  roster, including the fuzz result.

```sh
gh run download "$RUN" --pattern "ci-platform-$RUN-$ATTEMPT-*" --dir "$out/platforms" &&
node --input-type=module - "$RUN" "$ATTEMPT" "$out/platforms" <<'JS'
import { checkPlatformDownload } from "./.github/tools/src/scripts/ci-platforms.ts";
const [, , run, attempt, directory] = process.argv;
const result = checkPlatformDownload({ run, attempt }, directory, "success");
console.log(result);
if (result.errors.length || !result.verified.length) process.exitCode = 1;
JS
```

An excess or timeout fails its budget. Revisit scheduling without dropping targets. Missing evidence, unmatched pairs,
unavailable platforms or an unverified tree leave qualification inconclusive. Requalify on a changed tree.
