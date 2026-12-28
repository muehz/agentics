# Shell parser and scanner work budgets

[The baseline](internal/shellwords/testdata/work-budgets.json) covers a benign script made of complete command blocks, a
quoted command substitution and a quoted heredoc. Each input has a POSIX parse and a direct text scan. The fixture key
gives the family, nominal bytes and operation. `actualBytes` must match the generated input exactly.

## Run the gate

From the repository root, run with Go 1.27.4, `CGO_ENABLED=0` and empty `GOFLAGS`.

```sh
go test -C hooks/go -count=1 -json -run '^TestWorkBudgets$' ./internal/shellwords
```

In each go-suite **tests** job, use this separate invocation once, including on Ubuntu. Exclude the same test from the
ordinary `./...` invocation with `-skip '^TestWorkBudgets$'`. Keep the correctness tests, Ubuntu coverage and coverage
floor, and the race job. Race and coverage builds skip this measurement and cannot supply a passing result.

Require exit zero and exactly one `run` followed by one `pass` for `TestWorkBudgets` in
`github.com/muehz/agentics/hooks/go/internal/shellwords`, followed by a package pass. Check the test's output for
`Checked 18 work budgets` exactly once. Fail on a skip, failure, duplicate, missing result or malformed output. A
successful Go command with no matching test provides no evidence.

## Frozen limits

The five entries for each platform identify independent processes in run order. All 15 processes produced the same 18
rows, so they reference one set named `common`. The test reads only this reviewed file to derive limits. It never writes
it or learns from the current run.

| Family  | Nominal KiB | Actual bytes | Parse allocations | Parse ceiling | Scan ceiling |
| ------- | ----------: | -----------: | ----------------: | ------------: | -----------: |
| benign  |          16 |       16,833 |               182 |           201 |            0 |
| benign  |          32 |       33,123 |               275 |           303 |            0 |
| benign  |          64 |       65,703 |               458 |           504 |            0 |
| quotes  |          16 |       16,409 |                56 |            62 |            0 |
| quotes  |          32 |       32,793 |                56 |            62 |            0 |
| quotes  |          64 |       65,561 |                56 |            62 |            0 |
| heredoc |          16 |       16,401 |                63 |            70 |            0 |
| heredoc |          32 |       32,785 |                63 |            70 |            0 |
| heredoc |          64 |       65,553 |                63 |            70 |            0 |

Each allocation ceiling is the maximum allocations per operation across all runs plus 10% rounded up. This allows small
variations in allocation cost while preserving every zero. Each work counter has its own maximum with no headroom.
Equality passes. A larger value reports the fixture, dimension, observation and limit.

- The 37 parser counters include calls, bytes submitted and visits for each pass, plus commands, command bytes, tokens
  and nested visits. For example, the 64 KiB heredoc prescan must visit at most 65,553 bytes even though stripping the
  body leaves a short command.
- The 12 scanner counters cover physical, continued and joined lines, searches, submitted bytes, line scans, inner
  visits and visited bytes. A repeated scan can exceed a work limit while keeping the same allocation count.

[The test](internal/shellwords/budget_limits_test.go) validates expected words, script contents and scan decisions, then
checks that observation preserves the results. For the 16 KiB benign scan it also retains one escaping object per
invocation and checks for rejection and recovery to zero. A second control repeats the scan without allocations.

## Evidence and review

Local measurements used Go 1.27.4 on Windows amd64, offline Ubuntu 24.04 amd64 and macOS arm64. The pre-change revision
was `10d8dc1c4324ccbe4217fba7f5c2c3c6b69cce6a`. The combined revision was `fe7d0bbe55e11626d2e3d0a68f46948a3cf3b85a`
with `hooks/go` tree `c324bc7d20123d45806e73064e8571436b6dce3a`. All 270 combined allocation rows matched the
corresponding pre-change rows. All 270 combined work rows agreed for each fixture and operation. These measurements
establish local baselines only. Hosted qualification is separate.

To propose a change, explain the behavior or cost change and retain the following evidence for review.

1. Pin the toolchain, inputs and environment above on every platform. Record the revisions and Go tree identities. Use a
   fresh evidence directory per platform and revision. Disable race and coverage throughout sampling.
2. For each revision set `AGX_CALIBRATION_REVISION` to its full commit ID. Launch five independent processes with
   `AGX_CALIBRATION_RUN` set to 1 through 5. Save verbose output as `run-1.log` through `run-5.log`. Each allocation
   measurement uses one warmup and ten repetitions. Before adding counters, select only `^TestBudgetCalibration$`. With
   counters, run all three tests together.

    ```sh
    go test -C hooks/go -count=1 -v -run '^(TestBudgetCalibration|TestParserWorkFixtures|TestScannerWorkStable)$' ./internal/shellwords
    ```

3. Unset `AGX_CALIBRATION_RUN`, set `AGX_CALIBRATION_DIR` to that directory and run
   `go test -C hooks/go -count=1 -v -run '^TestBudgetEvidence$' ./internal/shellwords`. Require a pass and
   `Validated five calibration processes`. Separately check positive participation and every work field in both verbose
   work tests. Retain raw logs outside version control.
4. Compare each allocation reading with its pre-change counterpart. Investigate regressions and any unstable work on
   identical inputs within a platform before changing limits. Review all dimensions, including zeros. Assign distinct
   sample names to differing sets of readings, update the run references and table by hand, and rerun the gate on every
   platform. Never regenerate the baseline during CI.
