# Shell parser and scanner work budgets

[The baseline](internal/shellwords/testdata/work-budgets.json) covers a benign script made of complete command blocks, a
quoted command substitution, and a quoted heredoc. Each input has a POSIX parse and a direct text scan at nominal sizes
of 16, 32, and 64 KiB (18 operations total). The fixture key gives the family, nominal bytes, and operation.
`actualBytes` must match the generated input exactly.

## Run the gate

From the repository root, run with Go 1.27.4, `CGO_ENABLED=0`, and empty `GOFLAGS`.

```sh
go test -C hooks/go -count=1 -json -run '^TestWorkBudgets$' ./internal/shellwords
```

In each go-suite **tests** job, run this separate uninstrumented invocation once, including on Ubuntu. Exclude the same
test from the ordinary `./...` invocation with `-skip '^TestWorkBudgets$'`. Keep the correctness tests, Ubuntu coverage
and coverage floor, and the race job. Race and coverage builds skip `TestWorkBudgets` and cannot supply a passing
result.

Require exit zero and one `start` followed by one `run` and one `pass` for `TestWorkBudgets` in
`github.com/muehz/agentics/hooks/go/internal/shellwords`, followed by a package `pass`. Check the test's output for
`Checked 18 work budgets` logged once by `budget_limits_test.go`. Fail on a skip, failure, duplicate, missing result, or
malformed output. A successful Go command with no matching test provides no evidence.

## Frozen limits

The five entries for each platform (`windows/amd64`, `linux/amd64`, and `darwin/arm64`) identify independent calibration
processes in run order. All 15 processes produced identical readings across all 18 rows, so they reference one shared
sample set named `common`. The test reads only this reviewed file to derive ceilings. It never writes the baseline or
learns limits during CI.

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

### Headroom rationale

- **Allocation ceilings (18 total):** `ceil(max_observed * 1.10)` computed in exact integer arithmetic
  (`max + (max + 9) / 10`). This allows small compiler or runtime allocation fluctuations while keeping every zero at
  zero and avoiding floating-point over-rounding on multiples of ten.
- **Work ceilings (459 total):** the exact measured maximum across all runs and platforms with zero slack, because
  parser and scanner traversal counts are deterministic functions of input bytes.
- **Boundary rule:** equality (`observed <= limit`) passes; any excess (`observed > limit`) fails and reports the
  fixture, dimension, observed value, and limit. `actualBytes` requires exact equality.

### Enforced dimensions and controls

- **39 parser work counters (351 ceilings across 9 parse fixtures):** 11 passes (`splits`, `lexes`, `rescans`,
  `searches`, `prescans`, `extents`, `bodies`, `blanks`, `comments`, `parameters`, and `locations`), each tracked by
  `calls`, `bytes`, and `visits`, plus `commands`, `commandBytes`, `tokens`, `nested`, `scannerCalls`, and
  `scannerBytes`. Each dimension is enforced independently so a cheap downstream command parse cannot mask pre-strip or
  scanner-submission regressions (for example, the 64 KiB heredoc prescan visits at most 65,553 bytes and submits 65,553
  bytes once to the scanner even though stripping the body leaves a short command).
- **12 scanner work counters (108 ceilings across 9 scan fixtures):** `physicalLines`, `physicalBytes`,
  `continuationLines`, `continuationBytes`, `joinedScans`, `joinedBytes`, `searches`, `submittedBytes`, `lineScans`,
  `lineBytes`, `innerVisits`, and `visitedBytes`.

[The test](internal/shellwords/budget_limits_test.go) validates expected words, script contents, and scan decisions on
warmup and every warmed repetition (11 invocations per operation), confirms observation preserves decisions without
adding allocations, and enforces every work ceiling and repetition stability across every recorded invocation rather
than only the final repetition.

Live negative controls run on every gate execution:

- On `benign/16384/scan`, an escaping allocation is retained on every invocation of the real warmed measurement with
  unchanged scan decisions, verifying a positive delta (`0` to `1`), rejection by the frozen zero ceiling, and recovery
  to `0` when the ordinary scan is restored.
- On `benign/16384/scan`, a doubled scan per invocation verifies that doubled work (`physicalBytes` 33,666 vs limit
  16,833) is rejected even with unchanged zero allocations.
- On `heredoc/16384/parse`, an extra scanner submission injected only on the first warmed repetition (sample 1, while
  the final repetition stays normal) verifies unchanged parse decisions and allocations alongside rejection of the early
  `scannerCalls` and `scannerBytes` excess.

## Calibration evidence and scope

Local calibration used Go `1.27.4` with `CGO_ENABLED=0` and empty `GOFLAGS` across three platforms:

- Windows amd64
- Offline Ubuntu 24.04 amd64 Docker image (`sha256:224a1869083a311ef3f13648a154ba79832fbef6364d31493642ca03082da254`)
- macOS 27.3 arm64 (verified bundle SHA-256 `9e4340317fdb209b2246aca23ff4a144a9f330ca05fb98f00708698195242251`)

Each platform ran five independent processes with ten warmed repetitions (after one warmup) per operation on both
revisions:

- Pre-change allocation baseline: commit `10d8dc1c4324ccbe4217fba7f5c2c3c6b69cce6a` (270 allocation records across the
  three platforms).
- Corrected combined revision: commit `879fe2ee0378f85ecd05740256a21caee1b8e0ec` with `hooks/go` tree
  `22711eab3e0b5d6621ab5ee0aa823e399438e052` (270 allocation records and 270 work records across the three platforms; a
  secondary offline Debian amd64 Linux check matched identically).

All 270 combined allocation rows matched their pre-change counterparts without regression, and all 270 combined work
rows agreed across all five processes on all three platforms with zero variance.

**Local versus hosted verification:** These measurements and local gate runs establish **local cross-platform baselines
and local verification only**. Hosted GitHub Actions qualification across `ubuntu-latest`, `xcode-27`, and
`windows-latest` remains separate and still pending.

## Intentional update procedure

Updating any limit requires reviewed evidence of an intentional behavior or cost change. Never regenerate or self-update
`testdata/work-budgets.json` during CI.

1. Pin the Go toolchain (`1.27.4`), inputs, and environment (`CGO_ENABLED=0`, empty `GOFLAGS`) on Windows amd64, Ubuntu
   24.04 amd64, and macOS arm64. Record the full commit IDs and `hooks/go` tree hashes. Use a fresh evidence directory
   per platform and revision, with race and coverage disabled throughout sampling.
2. Set `AGX_CALIBRATION_REVISION` to the full commit ID and launch five independent processes with `AGX_CALIBRATION_RUN`
   set to `1` through `5`, saving verbose output as `run-1.log` through `run-5.log`. Each measurement uses one warmup
   and ten warmed repetitions. For a pre-change allocation baseline, run only `^TestBudgetCalibration$`; on combined
   code with work counters, run all three tests together:

    ```sh
    go test -C hooks/go -count=1 -v -run '^(TestBudgetCalibration|TestParserWorkFixtures|TestScannerWorkStable)$' ./internal/shellwords
    ```

3. Unset `AGX_CALIBRATION_RUN`, set `AGX_CALIBRATION_DIR` to the evidence directory, and run
   `go test -C hooks/go -count=1 -v -run '^TestBudgetEvidence$' ./internal/shellwords`. Require a pass and
   `Validated five calibration processes`. Separately verify positive participation and every work field in both verbose
   work tests across all five logs. Retain raw logs outside version control.
4. Compare every combined allocation reading against its pre-change counterpart, and investigate any regression or
   within-platform unstable work before changing a limit. Review every dimension, including zeros. Assign distinct
   sample names in `testdata/work-budgets.json` whenever runs or platforms differ, update the `runs` references and
   summary table by hand, and rerun the uninstrumented gate on all three platforms before review.
