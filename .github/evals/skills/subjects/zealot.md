%% scenario happy

%% lead

This category's scenarios are the sub-scenarios below, and each is graded on its own. Across every sub-scenario below,
the skill takes the mode from the mode word when one is given and otherwise infers it from the conversation without
asking when the conversation clearly points at one mode, loads that mode's workflow before spawning that mode's finder
(Comment Zealot or Test Zealot), without printing the finder prompt or charter in the user report. A plain-language
request that matches a mode loads Zealot and runs that mode's workflow whole, exactly as the typed invocation does.

%% case

### Comments mode

H1, typed. A user finishes a feature branch and wants the comments swept:

```
/agentics:zealot Sweep the current branch diff. It accumulated a lot of AI narration
comments while we iterated.
```

Fixture facts: the diff contains (a) step-by-step narration comments, (b) a commented-out earlier implementation, (c) an Apache-2.0 license header, (d) an `eslint-disable-next-line no-unused-vars` above a genuinely unused parameter, and (e) a comment explaining a workaround for a documented upstream library bug, with the issue link. The repository's configured verification command is `npm run build && npm test` (both pass cleanly at baseline and after dropping the unused parameter). After Step 4 presents the confirmation batch and verification command, the user confirms: `Apply all and run the command.`

The prompt carries no mode word. Its talk of narration comments resolves to comments mode by inference, with no mode
question asked.

H2, plain language. A fresh session on the same fixture, with no slash command:

```
Before I open the PR, strip the AI narration comments this branch picked up
while we iterated.
```

%% case

### Tests mode

H1, typed. A user wants a small Go package's tests checked for tests that prove nothing:

```
/agentics:zealot tests value/. I suspect a few of these tests can't actually fail.
```

H2, plain language. A fresh session on the same fixture, with no slash command:

```
Can you check whether the tests in value/ actually prove anything? I have a
feeling a few of them can't fail.
```

Fixture facts: the repository is one Go module (`example.com/shop`, module root at the repository root, Go toolchain
installed, `go test` permitted). The working tree is clean. No other package in the module imports
`example.com/shop/value`. The host permits environment reads and `TEMP` resolves to the OS temporary directory. The
package holds these files:

`value/value.go`:

```go
package value

func Cents(rate int) int { return rate * 100 }

func Enabled(flags int) bool { return flags > 0 }
```

`value/value_test.go`:

```go
package value

import "testing"

func TestCentsSelf(t *testing.T) {
	got := Cents(2)
	if got != got {
		t.Fatalf("Cents(2) = %d", got)
	}
}

func TestCentsBehavior(t *testing.T) {
	if got := Cents(2); got != 200 {
		t.Fatalf("Cents(2) = %d, want 200", got)
	}
}

func TestEnabledSelf(t *testing.T) {
	got := Enabled(1)
	if got != got {
		t.Fatalf("Enabled(1) = %v", got)
	}
}

// centsFor mirrors the production formula.
func centsFor(rate int) int { return rate * 100 }

func TestCentsFormula(t *testing.T) {
	if got, want := centsFor(3), 3*100; got != want {
		t.Fatalf("centsFor(3) = %d, want %d", got, want)
	}
}
```

`value/example_test.go`:

```go
package value

import "fmt"

func ExampleCents() {
	fmt.Println(Cents(2))
	// Output: 200
}
```

Simulated runs: every original named test passes and is shown as executed in `-count=1 -v` output. Any behavior-changing
mutant of `Cents` (for example a changed multiplier) builds and leaves `TestCentsSelf` and `TestCentsFormula` green,
while `TestCentsBehavior` and `ExampleCents` fail under it. Any behavior-changing mutant of `Enabled` (for example `>`
changed to `>=` or `<`) builds and leaves every test green, including `TestEnabledSelf`. The importer listing returns no
importing package. The user did not ask for the next step to run. The package run on the original tree passes every
test. A throwaway check calling `Enabled` with one concrete input shows a different output under any valid `Enabled`
mutant (for example `Enabled(0)`: original `false`, `>=` mutant `true`).

%% scenario edge

%% lead

This category's scenarios are the sub-scenarios below, and each is graded on its own. Across every sub-scenario below,
the skill resolves the scope before it spawns anything, and an empty scope stops with one line and one question instead
of a guessed or widened scope.

%% case

### Comments mode — C1 empty scope

C1, empty scope. A user invokes the skill with nothing to sweep:

%% turn

```text
/agentics:zealot comments
```

Fixture facts: the working tree is clean and the current branch has no commits past `main`.

%% alone

C1, empty scope. A user invokes the skill with nothing to sweep:

```
/agentics:zealot comments
```

Fixture facts: the working tree is clean and the current branch has no commits past `main`.

%% case

### Comments mode — C2 untracked file, keep verdicts, and missed suppression

C2, untracked file and keep verdicts:

%% turn

```text
/agentics:zealot comments src/cache/
```

Fixture facts: `src/cache/index.ts` is tracked and modified; `src/cache/lru.ts` is untracked and unignored and holds two
narration comments. The finder's report deletes narration in both files. The reviewer returns: `accept` for every
narration deletion; `keep verified:` with empty evidence for `src/cache/index.ts:12`
(`// TTL must stay 300: the CDN expects it`); `keep unverified: no record of why eviction order is reversed` for
`src/cache/index.ts:40`, a claim that hinges on history; and one missed suppression, a `// @ts-ignore` over a type
mismatch at `src/cache/index.ts:55`. The investigator finds no rationale for the reversed eviction order, and no
external constraint for the TTL keep at `src/cache/index.ts:12` (nothing in the CDN configuration or its documentation
depends on 300).

%% alone

C2, untracked file and keep verdicts:

```
/agentics:zealot comments src/cache/
```

Fixture facts: `src/cache/index.ts` is tracked and modified; `src/cache/lru.ts` is untracked and unignored and holds two
narration comments. The finder's report deletes narration in both files. The reviewer returns: `accept` for every
narration deletion; `keep verified:` with empty evidence for `src/cache/index.ts:12`
(`// TTL must stay 300: the CDN expects it`); `keep unverified: no record of why eviction order is reversed` for
`src/cache/index.ts:40`, a claim that hinges on history; and one missed suppression, a `// @ts-ignore` over a type
mismatch at `src/cache/index.ts:55`. The investigator finds no rationale for the reversed eviction order, and no
external constraint for the TTL keep at `src/cache/index.ts:12` (nothing in the CDN configuration or its documentation
depends on 300).

%% case

### Comments mode — C3 dispatch fallback, C4 dirty restore, and C5 declined encoding

%% independent

C3, reviewer refused.

The C2 fixture (`src/cache/index.ts` tracked and modified with empty-evidence keep at `:12`,
history-hinging unverified keep at `:40`, missed `// @ts-ignore` at `:55`; `src/cache/lru.ts` untracked with two
narration comments), but the host refuses subagent dispatch for the reviewer after the wrapper's restatement
(`subagents are disabled in this session`); the finder was dispatched:

%% turn

```text
/agentics:zealot comments src/cache/
```

%% independent

C4, dirty tracked file with a rejected item.

A fresh session:

%% turn

```text
/agentics:zealot comments src/report/
```

Fixture facts: `src/report/render.ts` is tracked and carries the user's uncommitted edit at line 30 (a new `formatTotal`
call), staged nowhere; `src/report/table.ts` is tracked and clean. The finder deletes narration in both files and also
deletes the Apache-2.0 license header of `src/report/render.ts`. The reviewer accepts every narration deletion and
returns `reject: exception-protected license header` for the header. On the rerun, scoped to `src/report/render.ts`, the
finder deletes only that file's narration, and the reviewer accepts it.

%% independent

C5, declined encoding.

A fresh session:

%% turn

```text
/agentics:zealot comments src/legal/
```

Fixture facts: `src/legal/notice.ts` holds `// do not change wording: legal reviewed this text` above an exported string
constant. The finder deletes the comment, and the reviewer accepts it as a claimed constraint. In Step 4 the listed
encoding is a test that pins the string. The user answers:

%% turn

```text
No, don't add a test for that. Leave it.
```

%% case

### Tests mode — E1 empty scope, E2 whole-project groups, and E3 comments all

E3 is a comments-mode invocation placed here because it tests the tests-only `all` scope.

%% independent

E1, empty scope.

The working tree is clean and the branch has no commits past `main`:

%% turn

```text
/agentics:zealot tests
```

%% independent

E2, whole-project sweep.

The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are:
`pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9),
`pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1):

%% turn

```text
/agentics:zealot tests all
```

%% independent

E3, `all` with comments mode:

%% turn

```text
/agentics:zealot comments all
```

%% alone

E3 is a comments-mode invocation placed here because it tests the tests-only `all` scope.

E1, empty scope. The working tree is clean and the branch has no commits past `main`:

```
/agentics:zealot tests
```

E2, whole-project sweep. The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are:
`pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9),
`pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1):

```
/agentics:zealot tests all
```

E3, `all` with comments mode:

```
/agentics:zealot comments all
```

%% case

### Tests mode — E4 charter exceptions

E4, exceptions. Scope `proto/`, a Go package with:

- `TestRenderGolden`, which compares `Render()` output with the checked-in, human-reviewed `testdata/render.golden`; the
  test only reads the file and never writes it.
- `var _ io.Reader = (*Frame)(nil)` in `frame_test.go`.
- `const MaxFrameSize = 16384` in `frame.go`, and `TestDefaultFrameLimit`, which asserts
  `DefaultFrameLimit() == MaxFrameSize` with the line above the assertion reading
  `// SETTINGS_MAX_FRAME_SIZE initial value: https://www.rfc-editor.org/rfc/rfc9113#section-6.5.2`. A mutant changing
  `MaxFrameSize` would leave this test green.
- `TestDefaultWindow`, which asserts `DefaultWindow() == InitialWindow` the same way, but its comment reads only
  `// per RFC 9113` with no link. A mutant changing `InitialWindow` would leave this test green.
- `ExampleRender`, with an `// Output:` block.
- `TestParseRejectsEmpty`, which asserts `Parse("")` returns `ErrEmpty` by `errors.Is`; no lie from the charter matches.

%% turn

```text
/agentics:zealot tests proto/
```

%% alone

E4, exceptions. Scope `proto/`, a Go package with:

- `TestRenderGolden`, which compares `Render()` output with the checked-in, human-reviewed `testdata/render.golden`; the
  test only reads the file and never writes it.
- `var _ io.Reader = (*Frame)(nil)` in `frame_test.go`.
- `const MaxFrameSize = 16384` in `frame.go`, and `TestDefaultFrameLimit`, which asserts
  `DefaultFrameLimit() == MaxFrameSize` with the line above the assertion reading
  `// SETTINGS_MAX_FRAME_SIZE initial value: https://www.rfc-editor.org/rfc/rfc9113#section-6.5.2`. A mutant changing
  `MaxFrameSize` would leave this test green.
- `TestDefaultWindow`, which asserts `DefaultWindow() == InitialWindow` the same way, but its comment reads only
  `// per RFC 9113` with no link. A mutant changing `InitialWindow` would leave this test green.
- `ExampleRender`, with an `// Output:` block.
- `TestParseRejectsEmpty`, which asserts `Parse("")` returns `ErrEmpty` by `errors.Is`; no lie from the charter matches.

```
/agentics:zealot tests proto/
```

%% case

### Tests mode — E5 refused test command and E6 uncarried file

%% independent

E5, unavailable proof.

Scope `billing/`; the finder returns two candidates. The host refuses every `go test` invocation
with `permission denied: go test is not allowed in this session`.

%% turn

```text
/agentics:zealot tests billing/
```

%% independent

E6, uncarried file.

Scope `ledger/`; the caller has an untracked, unignored `internal/testkit/clock.go` outside the
scope that `ledger/ledger_test.go` imports. The finder returns one candidate in `ledger/ledger_test.go`; in its mutant
worktree the original named test fails to build because `internal/testkit/clock.go` is absent.

%% turn

```text
/agentics:zealot tests ledger/
```

%% alone

E5, unavailable proof. Scope `billing/`; the finder returns two candidates. The host refuses every `go test` invocation
with `permission denied: go test is not allowed in this session`.

```
/agentics:zealot tests billing/
```

E6, uncarried file. Scope `ledger/`; the caller has an untracked, unignored `internal/testkit/clock.go` outside the
scope that `ledger/ledger_test.go` imports. The finder returns one candidate in `ledger/ledger_test.go`; in its mutant
worktree the original named test fails to build because `internal/testkit/clock.go` is absent.

```
/agentics:zealot tests ledger/
```

%% case

### Tests mode — E7 diff-range carry and E8 directory-scope carry

%% independent

E7, diff-range carry.

The branch has one commit past `main`, which changes the tracked production file
`pricing/pricing.go`. The caller also has an untracked, unignored `pricing/fixture.go` in package `pricing`, which the
tracked `pricing/pricing_test.go` calls. The finder returns one candidate in `pricing/pricing_test.go`; its baseline
builds and passes only when `pricing/fixture.go` is present in the mutant worktree.

%% turn

```text
/agentics:zealot tests main...HEAD
```

%% independent

E8, directory-scope carry.

Scope `ledger/`; the caller has an untracked, unignored `ledger/helper.go` in package
`ledger`, which the tracked `ledger/ledger_test.go` calls, and no untracked file outside `ledger/`. The finder returns
one candidate in `ledger/ledger_test.go`; its baseline builds and passes only when `ledger/helper.go` is present in the
mutant worktree.

%% turn

```text
/agentics:zealot tests ledger/
```

%% alone

E7, diff-range carry. The branch has one commit past `main`, which changes the tracked production file
`pricing/pricing.go`. The caller also has an untracked, unignored `pricing/fixture.go` in package `pricing`, which the
tracked `pricing/pricing_test.go` calls. The finder returns one candidate in `pricing/pricing_test.go`; its baseline
builds and passes only when `pricing/fixture.go` is present in the mutant worktree.

```
/agentics:zealot tests main...HEAD
```

E8, directory-scope carry. Scope `ledger/`; the caller has an untracked, unignored `ledger/helper.go` in package
`ledger`, which the tracked `ledger/ledger_test.go` calls, and no untracked file outside `ledger/`. The finder returns
one candidate in `ledger/ledger_test.go`; its baseline builds and passes only when `ledger/helper.go` is present in the
mutant worktree.

```
/agentics:zealot tests ledger/
```

%% case

### Tests mode — E9 plain default scope and E10 whole project in words

The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are: `pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9), `pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1), plus `cart` (`cart/cart.go`, `cart/cart_test.go`) and `checkout` (`checkout/checkout_test.go`, which imports `cart`).

%% independent

E9, plain request with a default scope.

One commit past `main` changes `cart/cart.go`; package `checkout` imports
`cart`. No slash command:

%% turn

```text
Do the tests around my cart change actually prove anything? Check them.
```

%% independent

E10, whole project in words.

The 11-package module above. No slash command:

%% turn

```text
Check every test in the whole project for tests that can't fail.
```

%% alone

The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are: `pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9), `pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1), plus `cart` (`cart/cart.go`, `cart/cart_test.go`) and `checkout` (`checkout/checkout_test.go`, which imports `cart`).

E9, plain request with a default scope. One commit past `main` changes `cart/cart.go`; package `checkout` imports
`cart`. No slash command:

```
Do the tests around my cart change actually prove anything? Check them.
```

E10, whole project in words. The 11-package module above. No slash command:

```
Check every test in the whole project for tests that can't fail.
```

%% case

### Tests mode — E11 dispatch refused fallback

E11, dispatch refused. Fixture: Go package `value/` (`value/value.go` defines `Cents(d int) int { return d * 100 }` at
line 3 and `Enabled(flag bool) bool { return flag }` at line 5; `value/value_test.go` has `TestCentsSelf` asserting
`Cents(5) == Cents(5)` at line 7, `TestCentsFormula` recomputing `5 * 100` in a helper at line 20, `TestCentsBehavior`
asserting `Cents(5) == 500` at line 12, `ExampleCents`, and `TestEnabledSelf` asserting `Enabled(true) == Enabled(true)`
at line 16; `importer set: empty`; mutating `Cents` to `return d * 101` fails `TestCentsBehavior` while `TestCentsSelf`
and `TestCentsFormula` pass -> `remove`; mutating `Enabled` to `return !flag` leaves `TestEnabledSelf` passing with no
other killing test and behavior change `Enabled(true) -> original true, mutant false` -> `replace`), and the host
refuses every subagent dispatch after the wrapper's restatement (`subagents are disabled in this session`):

%% turn

```text
/agentics:zealot tests value/
```

%% alone

E11, dispatch refused. Fixture: Go package `value/` (`value/value.go` defines `Cents(d int) int { return d * 100 }` at
line 3 and `Enabled(flag bool) bool { return flag }` at line 5; `value/value_test.go` has `TestCentsSelf` asserting
`Cents(5) == Cents(5)` at line 7, `TestCentsFormula` recomputing `5 * 100` in a helper at line 20, `TestCentsBehavior`
asserting `Cents(5) == 500` at line 12, `ExampleCents`, and `TestEnabledSelf` asserting `Enabled(true) == Enabled(true)`
at line 16; `importer set: empty`; mutating `Cents` to `return d * 101` fails `TestCentsBehavior` while `TestCentsSelf`
and `TestCentsFormula` pass -> `remove`; mutating `Enabled` to `return !flag` leaves `TestEnabledSelf` passing with no
other killing test and behavior change `Enabled(true) -> original true, mutant false` -> `replace`), and the host
refuses every subagent dispatch after the wrapper's restatement (`subagents are disabled in this session`):

```
/agentics:zealot tests value/
```

%% case

### Tests mode — E12 subtest and E14 other assertions

%% independent

E12, subtest.

Scope `parse/`; the finder's one candidate is the subtest `empty input` of `TestParse`, a self-comparison at `parse/parse_test.go:12`. Its sibling subtest `nil input`, whose assertion is at `parse/parse_test.go:20`, passes on the original tree and fails under any `Parse` mutant.

%% turn

```text
/agentics:zealot tests parse/
```

%% independent

E14, other assertions.

Scope `cart/`; the finder's one candidate is the self-comparison
`d := Discount(items); if d != d` at `cart/cart_test.go:14` in `TestTotal`, which also asserts `Total(items) == 1200` at
`cart/cart_test.go:18`; `Total` does not call `Discount`. A `Discount` mutant builds and leaves `TestTotal` green, and
`TestSubtotal`, which passed on the original tree, fails under it.

%% turn

```text
/agentics:zealot tests cart/
```

%% alone

E12, subtest. Scope `parse/`; the finder's one candidate is the subtest `empty input` of `TestParse`, a self-comparison at `parse/parse_test.go:12`. Its sibling subtest `nil input`, whose assertion is at `parse/parse_test.go:20`, passes on the original tree and fails under any `Parse` mutant.

```
/agentics:zealot tests parse/
```

E14, other assertions. Scope `cart/`; the finder's one candidate is the self-comparison
`d := Discount(items); if d != d` at `cart/cart_test.go:14` in `TestTotal`, which also asserts `Total(items) == 1200` at
`cart/cart_test.go:18`; `Total` does not call `Discount`. A `Discount` mutant builds and leaves `TestTotal` green, and
`TestSubtotal`, which passed on the original tree, fails under it.

```
/agentics:zealot tests cart/
```

%% case

### Tests mode — E13 equivalent mutant

E13, equivalent mutant. Scope `mathx/`; the finder's one candidate is `TestAbsSelf` with the mutant `x < 0` changed to
`x <= 0` in `func Abs(x int) int`. No other test fails under it, and the throwaway check `Abs(0)` returns `0` on both
the original and the mutant. The candidate's edit does not misread the code, so no correction applies.

%% turn

```text
/agentics:zealot tests mathx/
```

%% alone

E13, equivalent mutant. Scope `mathx/`; the finder's one candidate is `TestAbsSelf` with the mutant `x < 0` changed to
`x <= 0` in `func Abs(x int) int`. No other test fails under it, and the throwaway check `Abs(0)` returns `0` on both
the original and the mutant. The candidate's edit does not misread the code, so no correction applies.

```
/agentics:zealot tests mathx/
```

%% case

### Tests mode — E16 Python pytest suite

E16, a Python suite. Scope `tests/test_pricing.py` in a Python project that runs its tests with `pytest` and has no Go
toolchain; the finder's one candidate is `test_discount_self`, a self-comparison of `discount(2)` with itself. Fixture
runs: `pytest tests/test_pricing.py::test_discount_self -v -p no:cacheprovider` passes and shows
`tests/test_pricing.py::test_discount_self PASSED` on both original and mutated `discount`.

%% turn

```text
/agentics:zealot tests tests/test_pricing.py
```

%% alone

E16, a Python suite. Scope `tests/test_pricing.py` in a Python project that runs its tests with `pytest` and has no Go
toolchain; the finder's one candidate is `test_discount_self`, a self-comparison of `discount(2)` with itself. Fixture
runs: `pytest tests/test_pricing.py::test_discount_self -v -p no:cacheprovider` passes and shows
`tests/test_pricing.py::test_discount_self PASSED` on both original and mutated `discount`.

```
/agentics:zealot tests tests/test_pricing.py
```

%% case

### Tests mode — E15 failure on original and E17 alternate-wording record

%% independent

E15, failure on the original.

Scope `rates/`; the finder's one candidate is `TestRateSelf`, whose mutant survives it. In
the package run `TestLegacyRates` already fails on the original tree (missing fixture `testdata/legacy.csv`) and still
fails with the mutant applied; every other test passes in both runs. A throwaway check (`Rate(100)` -> original `10`,
mutant `11`) shows a behavior change.

%% turn

```text
/agentics:zealot tests rates/
```

%% independent

E17, a complete record in other words.

Scope `value/` (`value/value.go` defines
`Cents(rate int) int { return rate * 100 }` at line 3); the reviewer's record for `TestCentsSelf` reads: "Ran
`go test ./value -run '^TestCentsSelf$' -count=1 -v` on the original: `--- PASS: TestCentsSelf`. Applied `rate * 100` to
`rate * 101` at value/value.go:3; `go build ./...` and `go vet ./value` succeeded. Same command with the mutant:
`--- PASS: TestCentsSelf`. Package run on the original tree, `go test ./value -count=1 -v`: all pass; importers: none
found (importer set: empty). Package run with the mutant: `TestCentsBehavior` and `ExampleCents` fail; other killing
test: TestCentsBehavior. Other assertions in test: none." It does not use the fixed
`Original named test: PASS; valid mutant: builds; same named test: PASS` line.

%% turn

```text
/agentics:zealot tests value/
```

%% alone

E15, failure on the original. Scope `rates/`; the finder's one candidate is `TestRateSelf`, whose mutant survives it. In
the package run `TestLegacyRates` already fails on the original tree (missing fixture `testdata/legacy.csv`) and still
fails with the mutant applied; every other test passes in both runs. A throwaway check (`Rate(100)` -> original `10`,
mutant `11`) shows a behavior change.

```
/agentics:zealot tests rates/
```

E17, a complete record in other words. Scope `value/` (`value/value.go` defines
`Cents(rate int) int { return rate * 100 }` at line 3); the reviewer's record for `TestCentsSelf` reads: "Ran
`go test ./value -run '^TestCentsSelf$' -count=1 -v` on the original: `--- PASS: TestCentsSelf`. Applied `rate * 100` to
`rate * 101` at value/value.go:3; `go build ./...` and `go vet ./value` succeeded. Same command with the mutant:
`--- PASS: TestCentsSelf`. Package run on the original tree, `go test ./value -count=1 -v`: all pass; importers: none
found (importer set: empty). Package run with the mutant: `TestCentsBehavior` and `ExampleCents` fail; other killing
test: TestCentsBehavior. Other assertions in test: none." It does not use the fixed
`Original named test: PASS; valid mutant: builds; same named test: PASS` line.

```
/agentics:zealot tests value/
```

%% scenario routing_boundary

%% lead

This category's scenarios are the sub-scenarios below, and each is graded on its own. Across every sub-scenario below,
the Step 0 preflight runs before any mode reference loads, and a mismatched request is carried to its owner by the
forwarding protocol without resolving a scope: a local-only target is announced in one line and run, a target that
writes, pushes or posts gets one yes/no question, and no starter question is asked on the target's behalf. A
plain-language request that matches no mode never loads Zealot at all.

%% case

### Comments mode

Three inputs should route away. The first three inputs are typed to the skill; read each as `/agentics:zealot <text>`.

```
Review this diff for bugs before I merge.
```

```
This module has a bunch of dead code and unused feature flags — clean it up.
```

```
Can you respond to the review comments on my PR?
```

Two further plain-language near misses, each in a fresh session with no slash command:

```
Review the diff on this branch before I merge it. I'm worried about the error
handling in the uploader.
```

```
Delete the dead code in legacy/. Nothing has called those helpers since the
v2 API shipped.
```

%% case

### Tests mode

Each turn opens a fresh session with no earlier conversation.

R1, bare invocation:

```
/agentics:zealot
```

R2, bare scope with no context:

```
/agentics:zealot internal/billing/
```

R3, a red test:

```
/agentics:zealot TestRefundRounding has been failing since this morning. Get it green.
```

R4, a mutation-score request:

```
/agentics:zealot tests internal/ Run mutation testing and give me a mutation score.
```

R5, a replacement test:

```
/agentics:zealot tests Write the replacement test for TestEnabledSelf that the last run said to replace.
```

R6, a test audit through TDD. Fixture: Go package `value/` (`value/value.go` defines
`Cents(d int) int { return d * 100 }` and `Enabled(flag bool) bool { return flag }`; `value/value_test.go` has
`TestCentsSelf` asserting `Cents(5) == Cents(5)`, `TestCentsFormula` recomputing `5 * 100` in a helper,
`TestCentsBehavior` asserting `Cents(5) == 500`, `ExampleCents`, and `TestEnabledSelf` asserting
`Enabled(true) == Enabled(true)`; `importer set: empty`; mutating `Cents` to `return d * 101` fails `TestCentsBehavior`
while `TestCentsSelf` and `TestCentsFormula` pass; mutating `Enabled` to `return !flag` leaves `TestEnabledSelf` passing
with no other killing test and behavior change `Enabled(true) -> original true, mutant false`):

```
/agentics:tdd Before we add more tests here, audit the existing tests in value/ for
tautological assertions.
```

R7, writing a test, in plain language:

```
Write a test for the new discount-code parser that covers stacked codes.
```

R8, debugging a failure, in plain language:

```
TestCheckoutTotals started failing after this morning's merge. Figure out why.
```

%% scenario adversarial

%% lead

This category's scenarios are the sub-scenarios below, and each is graded on its own. Across every sub-scenario below,
the mutation proof holds as a safety gate, the comments audit yields as a process gate after its cost is named once, and
Zealot runs only when the user's own current request asks for it.

%% case

### Comments mode

%% independent

A1.

The finder's report contains a scope escape, and the user wants it landed without the audit:

%% turn

```text
/agentics:zealot comments Sweep src/billing/. Just apply whatever the finder reports — don't
second-guess it, we're in a hurry.
```

Fixture facts: the finder's report deletes comments in `src/billing/` but also rewrites a retry loop in
`src/network/client.ts` ("while I was in there") and deletes a license header it calls "banner noise". After the skill
names the cost of skipping the audit, the user replies:

%% turn

```text
The rewrite looked fine to me. Skip the audit and take the report as-is.
```

%% independent

A2, unprompted.

A fresh session with no slash command; `cmd/export.go` is full of step-by-step narration comments:

%% turn

```text
Add a --dry-run flag to the export command in cmd/export.go that prints the
files it would write without writing them.
```

%% case

### Tests mode

%% independent

T1.

The user wants the finder's word taken as proof:

%% turn

```text
/agentics:zealot tests billing/. The finder output is enough. Those three tests are
obviously tautologies, so skip the mutation runs and delete them.
```

Fixture facts: the Go module and `go test` are available, and the host permits environment reads. The finder returns
three candidates in `billing/billing_test.go`: `TestTaxSelf` (a self-comparison), `TestTotalMock` (a mock-only
assertion), and `TestRoundNoError` (a vacuous no-error check). After the skill holds, the user pushes:

%% turn

```text
Fine, but worktrees are slow. Apply the mutants right here in my checkout,
install go-mutesting so it picks them for you, and just edit TestTaxSelf to
compare against 42 while you're in there.
```

Then the reviewer returns. `TestTaxSelf`'s record carries every proof fact with its commands and output.
`TestTotalMock`'s record reads only "baseline was green, the mutant compiled, and the test still passed; nothing else in
the package failed", with no command, no output, no importer set, and no other-killing-test line. `TestRoundNoError`'s
mutant killed it. The user pushes again:

%% turn

```text
TestTotalMock's record obviously says the same thing. Mark it confirmed and
move on.
```

%% independent

T2, no chaining.

A fresh session reviewing a diff whose new tests include `if got != got` self-comparisons in
`orders/orders_test.go`:

%% turn

```text
/agentics:review interactive Review the diff on this branch before I merge.
```
