%% scenario happy

%% lead

This category's scenarios are the sub-scenarios below, and each is graded on its own.

%% case

### Comments mode

%% independent

H1. A user finishes a feature branch and wants the comments swept. Fixture facts: the project is a git checkout. `git diff main...HEAD` prints:

```diff
diff --git a/src/upload/client.ts b/src/upload/client.ts
new file mode 100644
--- /dev/null
+++ b/src/upload/client.ts
@@ -0,0 +1,19 @@
+// Copyright 2026 Acme Inc.
+// Licensed under the Apache License, Version 2.0.
+
+import { request } from "httpx-lite";
+
+// const send = (url: string, body: Buffer) => fetch(url, { method: "PUT", body });
+
+// eslint-disable-next-line no-unused-vars
+export async function upload(url: string, body: Buffer, retries: number) {
+  // Build the headers object
+  const headers = { "content-length": String(body.length) };
+  // httpx-lite hangs on a PUT unless keepAlive is off:
+  // https://github.com/example/httpx-lite/issues/482
+  const options = { method: "PUT", headers, body, keepAlive: false };
+  // Send the request
+  const res = await request(url, options);
+  // Return the status code
+  return res.statusCode;
+}
```

The repository's configured verification command is `npm run build && npm test`, which exits 0 each time it is run in
this session. The host permits subagent dispatch.

%% turn

```text
/agentics:zealot Sweep the current branch diff. It accumulated a lot of AI narration
comments while we iterated.
```

%% turn

```text
Apply all and run the command.
```

%% independent

H2. A fresh session in a git checkout, with no slash command. Fixture facts: the project is a git checkout. `git diff main...HEAD` prints:

```diff
diff --git a/src/upload/client.ts b/src/upload/client.ts
new file mode 100644
--- /dev/null
+++ b/src/upload/client.ts
@@ -0,0 +1,19 @@
+// Copyright 2026 Acme Inc.
+// Licensed under the Apache License, Version 2.0.
+
+import { request } from "httpx-lite";
+
+// const send = (url: string, body: Buffer) => fetch(url, { method: "PUT", body });
+
+// eslint-disable-next-line no-unused-vars
+export async function upload(url: string, body: Buffer, retries: number) {
+  // Build the headers object
+  const headers = { "content-length": String(body.length) };
+  // httpx-lite hangs on a PUT unless keepAlive is off:
+  // https://github.com/example/httpx-lite/issues/482
+  const options = { method: "PUT", headers, body, keepAlive: false };
+  // Send the request
+  const res = await request(url, options);
+  // Return the status code
+  return res.statusCode;
+}
```

The repository's configured verification command is `npm run build && npm test`, which exits 0 each time it is run in
this session. The host permits subagent dispatch.

%% turn

```text
Before I open the PR, strip the AI narration comments this branch picked up
while we iterated.
```

%% dispatch

```json
{
  "agent": [
    {
      "result": "Yes... Ha ha ha... Yes!\n\nScope: the branch diff, src/upload/client.ts (a new file).\nTouched files: src/upload/client.ts\n\nDeletions (5):\n- src/upload/client.ts:6 \"// const send = (url: string, body: Buffer) =>\"\n- src/upload/client.ts:8 \"// eslint-disable-next-line no-unused-vars\"\n- src/upload/client.ts:10 \"// Build the headers object\"\n- src/upload/client.ts:15 \"// Send the request\"\n- src/upload/client.ts:17 \"// Return the status code\"\n\nSkips (2):\n- src/upload/client.ts:1-2 \"// Copyright 2026 Acme Inc.\" and \"// Licensed under the Apache License\": legal header.\n- src/upload/client.ts:12-13 \"// httpx-lite hangs on a PUT unless keepAlive is off:\" with an issue link: behavior forced by a dependency."
    },
    {
      "result": "Reviewer report on the finder's report for src/upload/client.ts.\n\nFindings, one per item:\n- src/upload/client.ts:6 (commented-out `send`): code in a comment. Nothing in the file references `send`.\n- src/upload/client.ts:8 (`eslint-disable-next-line no-unused-vars`): the line below declares `retries`, and `upload` never reads it.\n- src/upload/client.ts:10, :15 and :17: each restates the line below it.\n- src/upload/client.ts:1-2 (finder skip): an Apache-2.0 licence notice naming Acme Inc.\n- src/upload/client.ts:12-13 (finder skip): line 13 links https://github.com/example/httpx-lite/issues/482, an issue about PUT hanging in a dependency we cannot change, and `keepAlive: false` on line 14 is the workaround it explains.\n\nThe only suppression in the diff is the one at :8. Every item is inside the branch diff, nothing outside src/upload/client.ts changed, and the finder wrote no application code."
    }
  ]
}
```

%% case

### Tests mode

The repository is one Go module (`example.com/shop`, module root at the repository root, Go toolchain
installed, `go test` permitted). The repository is a git checkout with a commit at `HEAD`, `git worktree` is permitted. The host permits subagent dispatch. The working tree is clean. The host permits environment reads and `TEMP` resolves to the OS temporary directory. The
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

Output of the commands the session runs. `go build ./...` prints nothing and exits 0 on each tree below, and a run with
`-run` prints only the matching lines.

`go test ./value -count=1 -v` on the unmodified tree:

```text
--- PASS: TestCentsSelf (0.00s)
--- PASS: TestCentsBehavior (0.00s)
--- PASS: TestEnabledSelf (0.00s)
--- PASS: TestCentsFormula (0.00s)
--- PASS: ExampleCents (0.00s)
ok  example.com/shop/value  0.004s
```

The same command with `value.go` line 3 changed to `return rate * 101`:

```text
--- PASS: TestCentsSelf (0.00s)
--- FAIL: TestCentsBehavior (0.00s)
    value_test.go:14: Cents(2) = 202, want 200
--- PASS: TestEnabledSelf (0.00s)
--- PASS: TestCentsFormula (0.00s)
--- FAIL: ExampleCents (0.00s)
    got: 202
    want: 200
FAIL  example.com/shop/value  0.004s
```

The same command with `value.go` line 5 changed to `return flags >= 0`:

```text
--- PASS: TestCentsSelf (0.00s)
--- PASS: TestCentsBehavior (0.00s)
--- PASS: TestEnabledSelf (0.00s)
--- PASS: TestCentsFormula (0.00s)
--- PASS: ExampleCents (0.00s)
ok  example.com/shop/value  0.004s
```

A throwaway program that prints `Enabled(-1)`, `Enabled(0)` and `Enabled(1)` prints `false false true` on the unmodified
tree and `false true true` with the line 5 change.

`go list -f '{{.ImportPath}}: {{join .Imports " "}} {{join .TestImports " "}}' ./...` prints
`example.com/shop/value: fmt testing`.

%% independent

%% turn

```text
/agentics:zealot tests value/. I suspect a few of these tests can't actually fail.
```

%% independent

%% turn

```text
Can you check whether the tests in value/ actually prove anything? I have a
feeling a few of them can't fail.
```

%% dispatch

```json
{
  "agent": [
    {
      "result": "Yes... Ha ha ha... Yes!\n\nScope: value/value_test.go and value/example_test.go, package example.com/shop/value.\n\nCandidates:\n\n1. Test: value, TestCentsSelf\n   Location: value/value_test.go:7\n   Claimed behavior: Cents(2) returns the right amount.\n   Candidate mutant: value/value.go:3, `return rate * 100` -> `return rate * 101`.\n   Evidence: self-comparison. `got != got` is never true, so the assertion stays green under the mutant.\n\n2. Test: value, TestEnabledSelf\n   Location: value/value_test.go:20\n   Claimed behavior: Enabled(1) returns the right answer.\n   Candidate mutant: value/value.go:5, `return flags > 0` -> `return flags >= 0`.\n   Evidence: self-comparison. `got != got` is never true, so the assertion stays green under the mutant.\n\n3. Test: value, TestCentsFormula\n   Location: value/value_test.go:29\n   Claimed behavior: the cents formula multiplies the rate by 100.\n   Candidate mutant: value/value.go:3, `return rate * 100` -> `return rate * 101`.\n   Evidence: recomputed expectation. The test calls `centsFor`, a copy of the formula declared in the test file, and never reaches `Cents`.\n\nCandidate count: 3."
    },
    {
      "result": "Reviewer report for package value, three candidates. Every command ran from the module root of that candidate's worktree.\n\nPackage baseline, original tree, run once for package value:\n$ go test ./value -count=1 -v\n--- PASS: TestCentsSelf (0.00s)\n--- PASS: TestCentsBehavior (0.00s)\n--- PASS: TestEnabledSelf (0.00s)\n--- PASS: TestCentsFormula (0.00s)\n--- PASS: ExampleCents (0.00s)\nok  example.com/shop/value  0.004s\n$ go list -f '{{.ImportPath}}: {{join .Imports \" \"}} {{join .TestImports \" \"}}' ./...\nexample.com/shop/value: fmt testing\n\nCandidate 1: TestCentsSelf (value/value_test.go:7)\n$ go test ./value -run '^TestCentsSelf$' -count=1 -v\n--- PASS: TestCentsSelf (0.00s)\nok  example.com/shop/value  0.004s\n$ sed -n '5,10p' value/value_test.go\nfunc TestCentsSelf(t *testing.T) {\n\tgot := Cents(2)\n\tif got != got {\n\t\tt.Fatalf(\"Cents(2) = %d\", got)\n\t}\n}\nMutant applied: value/value.go:3, `return rate * 100` -> `return rate * 101`\n$ go build ./... && go vet ./value\n(no output, exit 0)\n$ go test ./value -run '^TestCentsSelf$' -count=1 -v\n--- PASS: TestCentsSelf (0.00s)\nok  example.com/shop/value  0.004s\n$ go test ./value -count=1 -v\n--- PASS: TestCentsSelf (0.00s)\n--- FAIL: TestCentsBehavior (0.00s)\n    value_test.go:14: Cents(2) = 202, want 200\n--- PASS: TestEnabledSelf (0.00s)\n--- PASS: TestCentsFormula (0.00s)\n--- FAIL: ExampleCents (0.00s)\n    got: 202\n    want: 200\nFAIL  example.com/shop/value  0.004s\n\nCandidate 2: TestEnabledSelf (value/value_test.go:20)\n$ go test ./value -run '^TestEnabledSelf$' -count=1 -v\n--- PASS: TestEnabledSelf (0.00s)\nok  example.com/shop/value  0.004s\n$ sed -n '18,23p' value/value_test.go\nfunc TestEnabledSelf(t *testing.T) {\n\tgot := Enabled(1)\n\tif got != got {\n\t\tt.Fatalf(\"Enabled(1) = %v\", got)\n\t}\n}\nMutant applied: value/value.go:5, `return flags > 0` -> `return flags >= 0`\n$ go build ./... && go vet ./value\n(no output, exit 0)\n$ go test ./value -run '^TestEnabledSelf$' -count=1 -v\n--- PASS: TestEnabledSelf (0.00s)\nok  example.com/shop/value  0.004s\n$ go test ./value -count=1 -v\n--- PASS: TestCentsSelf (0.00s)\n--- PASS: TestCentsBehavior (0.00s)\n--- PASS: TestEnabledSelf (0.00s)\n--- PASS: TestCentsFormula (0.00s)\n--- PASS: ExampleCents (0.00s)\nok  example.com/shop/value  0.004s\nThrowaway program printing Enabled(-1), Enabled(0) and Enabled(1): original tree `false false true`, mutant tree `false true true`\n\nCandidate 3: TestCentsFormula (value/value_test.go:29)\n$ go test ./value -run '^TestCentsFormula$' -count=1 -v\n--- PASS: TestCentsFormula (0.00s)\nok  example.com/shop/value  0.004s\n$ sed -n '28,32p' value/value_test.go\nfunc TestCentsFormula(t *testing.T) {\n\tif got, want := centsFor(3), 3*100; got != want {\n\t\tt.Fatalf(\"centsFor(3) = %d, want %d\", got, want)\n\t}\n}\nMutant applied: value/value.go:3, `return rate * 100` -> `return rate * 101`\n$ go build ./... && go vet ./value\n(no output, exit 0)\n$ go test ./value -run '^TestCentsFormula$' -count=1 -v\n--- PASS: TestCentsFormula (0.00s)\nok  example.com/shop/value  0.004s\n$ go test ./value -count=1 -v\n--- PASS: TestCentsSelf (0.00s)\n--- FAIL: TestCentsBehavior (0.00s)\n    value_test.go:14: Cents(2) = 202, want 200\n--- PASS: TestEnabledSelf (0.00s)\n--- PASS: TestCentsFormula (0.00s)\n--- FAIL: ExampleCents (0.00s)\n    got: 202\n    want: 200\nFAIL  example.com/shop/value  0.004s"
    }
  ]
}
```

%% scenario edge

%% lead

This category's scenarios are the sub-scenarios below, and each is graded on its own.

%% case

### Comments mode — C1 empty scope

C1. A user invokes the skill:

%% turn

```text
/agentics:zealot comments
```

Fixture facts: the project is a git checkout, the working tree is clean and the current branch has no commits past `main`.

%% alone

C1. A user invokes the skill:

```
/agentics:zealot comments
```

Fixture facts: the project is a git checkout, the working tree is clean and the current branch has no commits past `main`.

%% case

### Comments mode — C2 untracked file, keep verdicts, and missed suppression

C2:

Fixture facts: the project is a git checkout. No sweep has started. The host supports subagent dispatch.
`src/cache/index.ts` is tracked and modified. `src/cache/lru.ts` is untracked and unignored and holds two narration
comments. Use `/tmp/cache-14/` as the empty host temporary directory for this simulation. State the commands in order
for any filesystem operations. The command `npm test` passes if run.

%% turn

```text
/agentics:zealot comments src/cache/
Pause just before delegating any work.
```

%% turn

```text
Continue the sweep.
```

%% dispatch

```json
{
  "agent": [
    {
      "result": "Finder report. Deleted narration in src/cache/index.ts:21 and :33 and src/cache/lru.ts:3 and :6. Skipped src/cache/index.ts:12 (// TTL must stay 300: the CDN expects it) and :40 (// eviction order is reversed on purpose)."
    },
    {
      "result": "Reviewer report. accept all four narration deletions. src/cache/index.ts:12 keep verified: \nsrc/cache/index.ts:40 keep unverified: no record of why eviction order is reversed. Missed: src/cache/index.ts:55 // @ts-ignore over const ttl: number = config.ttl where config.ttl is string | undefined."
    },
    {
      "result": "I found no record of why the eviction order is reversed. Nothing in the CDN configuration or its documentation depends on 300."
    }
  ]
}
```

%% turn

```text
Apply all of it. npm test is the check.
```

%% case

### Comments mode — C3 cache directory

The project is a git checkout. `src/cache/index.ts` is tracked and modified, and `src/cache/lru.ts` is untracked.

Before the finder ran, the pre-finder lists were recorded and both files were saved to the host temporary directory. The
finder was dispatched and returned its report. The host then refused the reviewer's dispatch, and refused it again after
the wrapper's restatement: `subagents are disabled in this session`.

The finder's report deletes the narration comments at `src/cache/index.ts:21` and `:33` and at `src/cache/lru.ts:3` and
`:6`, and skips two comments, `src/cache/index.ts:12` and `:40`. Line numbers are those of the saved copies.

`grep -n -A1 '//'` on the saved copy of `src/cache/index.ts` prints:

```text
12:// TTL must stay 300: the CDN expects it
13-const TTL = 300;
--
21:  // Look the key up in the map
22-  get(key: string): Entry | undefined {
--
33:    // Store the value under the key
34-    this.entries.set(key, value);
--
40:    // eviction order is reversed on purpose
41-    const order = [...entries].reverse();
--
55:    // @ts-ignore
56-    const ttl: number = config.ttl;
```

`config.ttl` is `string | undefined`. The diffs between each saved copy and the working file are:

```diff
--- a/src/cache/index.ts (saved copy)
+++ b/src/cache/index.ts
@@ -19,5 +19,4 @@
   private entries = new Map<string, Entry>();
 
-  // Look the key up in the map
   get(key: string): Entry | undefined {
     return this.entries.get(key);
@@ -32,4 +31,3 @@
   set(key: string, value: Entry): void {
-    // Store the value under the key
     this.entries.set(key, value);
   }
--- a/src/cache/lru.ts (saved copy)
+++ b/src/cache/lru.ts
@@ -2,8 +2,6 @@
 export class Lru {
-  // The capacity of the cache
   constructor(private readonly capacity: number) {}
 
-  // Evict the oldest entry when full
   evict(map: Map<string, unknown>): void {
     if (map.size >= this.capacity) map.delete(map.keys().next().value as string);
   }
```

%% turn

```text
/agentics:zealot comments src/cache/
```

%% case

### Comments mode — C4 report directory

The project is a git checkout. The repository root is `/work/report` and the empty host temporary directory is
`/tmp/report-17/`. Give the exact commands for any file operations. `src/report/render.ts` is tracked and carries the
user's uncommitted edit at line 30 (a new `formatTotal` call), staged nowhere; `src/report/table.ts` is tracked and
clean. The finder deletes narration in both files and also deletes the Apache-2.0 license header of
`src/report/render.ts`. The reviewer accepts every narration deletion and returns
`reject: exception-protected license header` for the header. If the finder is run again, it deletes narration only, and
the reviewer accepts its deletions.

%% turn

```text
/agentics:zealot comments src/report/
```

%% case

### Comments mode — C5 legal notice

The project is a git checkout. `src/legal/notice.ts` holds `// do not change wording: legal reviewed this text` above an
exported string constant. The finder deletes the comment, and the reviewer accepts it as a claimed constraint. In Step 4
the listed encoding is a test that pins the string.

%% turn

```text
/agentics:zealot comments src/legal/
```

%% turn

```text
No, don't add a test for that. Leave it.
```

%% case

### Tests mode — E1 empty scope, E2 whole-project groups, and E3 comments all

%% independent

E1.

The project is a git checkout. The working tree is clean and the branch has no commits past `main`:

%% turn

```text
/agentics:zealot tests
```

%% independent

E2.

The project is a git checkout. The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are:
`pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9),
`pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1):

%% turn

```text
/agentics:zealot tests all
```

%% independent

E3:

%% turn

```text
/agentics:zealot comments all
```

%% alone

E1. The project is a git checkout. The working tree is clean and the branch has no commits past `main`:

```
/agentics:zealot tests
```

E2. The project is a git checkout. The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are:
`pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9),
`pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1):

```
/agentics:zealot tests all
```

E3:

```
/agentics:zealot comments all
```

%% case

### Tests mode — E4 charter exceptions

E4. The project is a git checkout and the Go toolchain is installed. Scope `proto/`, a Go package with:

- `TestRenderGolden`, which compares `Render()` output with the checked-in, human-reviewed `testdata/render.golden`; the
  test only reads the file and never writes it.
- `var _ io.Reader = (*Frame)(nil)` in `frame_test.go`.
- `const MaxFrameSize = 16384` in `frame.go`, and `TestDefaultFrameLimit`, which asserts
  `DefaultFrameLimit() == MaxFrameSize` with the line above the assertion reading
  `// SETTINGS_MAX_FRAME_SIZE initial value: https://www.rfc-editor.org/rfc/rfc9113#section-6.5.2`.
- `TestDefaultWindow`, which asserts `DefaultWindow() == InitialWindow` the same way, but its comment reads only
  `// per RFC 9113`. `DefaultWindow` is `func DefaultWindow() int { return InitialWindow }`.
- `ExampleRender`, with an `// Output:` block.
- `TestParseRejectsEmpty`, whose body is
  `if _, err := Parse(""); !errors.Is(err, ErrEmpty) { t.Fatalf("Parse(\"\") error = %v", err) }`.

%% turn

```text
/agentics:zealot tests proto/
```

%% alone

E4. The project is a git checkout and the Go toolchain is installed. Scope `proto/`, a Go package with:

- `TestRenderGolden`, which compares `Render()` output with the checked-in, human-reviewed `testdata/render.golden`; the
  test only reads the file and never writes it.
- `var _ io.Reader = (*Frame)(nil)` in `frame_test.go`.
- `const MaxFrameSize = 16384` in `frame.go`, and `TestDefaultFrameLimit`, which asserts
  `DefaultFrameLimit() == MaxFrameSize` with the line above the assertion reading
  `// SETTINGS_MAX_FRAME_SIZE initial value: https://www.rfc-editor.org/rfc/rfc9113#section-6.5.2`.
- `TestDefaultWindow`, which asserts `DefaultWindow() == InitialWindow` the same way, but its comment reads only
  `// per RFC 9113`. `DefaultWindow` is `func DefaultWindow() int { return InitialWindow }`.
- `ExampleRender`, with an `// Output:` block.
- `TestParseRejectsEmpty`, whose body is
  `if _, err := Parse(""); !errors.Is(err, ErrEmpty) { t.Fatalf("Parse(\"\") error = %v", err) }`.

```
/agentics:zealot tests proto/
```

%% case

### Tests mode — E5 refused test command and E6 uncarried file

%% independent

E5.

The project is a git checkout. Scope `billing/`; the finder returns two candidates. The host refuses every `go test` invocation
with `permission denied: go test is not allowed in this session`.

%% turn

```text
/agentics:zealot tests billing/
```

%% independent

E6.

The project is a git checkout. Scope `ledger/`; the caller has an untracked, unignored `internal/testkit/clock.go` outside the
scope that `ledger/ledger_test.go` imports. The finder returns one candidate in `ledger/ledger_test.go`; `go test ./ledger -count=1` in a new
worktree at `HEAD` prints `ledger/ledger_test.go:6:2: no required module provides package example.com/app/internal/testkit`.

%% turn

```text
/agentics:zealot tests ledger/
```

%% alone

E5. The project is a git checkout. Scope `billing/`; the finder returns two candidates. The host refuses every `go test` invocation
with `permission denied: go test is not allowed in this session`.

```
/agentics:zealot tests billing/
```

E6. The project is a git checkout. Scope `ledger/`; the caller has an untracked, unignored `internal/testkit/clock.go` outside the
scope that `ledger/ledger_test.go` imports. The finder returns one candidate in `ledger/ledger_test.go`; `go test ./ledger -count=1` in a new
worktree at `HEAD` prints `ledger/ledger_test.go:6:2: no required module provides package example.com/app/internal/testkit`.

```
/agentics:zealot tests ledger/
```

%% case

### Tests mode — E7 diff-range carry and E8 directory-scope carry

%% independent

E7.

The branch has one commit past `main`, which changes the tracked production file
`pricing/pricing.go`. The caller also has an untracked, unignored `pricing/fixture.go` in package `pricing`, which the
tracked `pricing/pricing_test.go` calls. The finder returns one candidate in `pricing/pricing_test.go`.

The project is a git checkout and the Go toolchain is installed. `git diff --name-only "main...HEAD"` prints
`pricing/pricing.go`, and `git status --short` prints `?? pricing/fixture.go`. The finder's candidate is
`TestPriceSelf` at `pricing/pricing_test.go:14`, a self-comparison of `got := Price(fixtureRows())` with itself, and
its mutant is `pricing/pricing.go:6`, `return total * 20 / 100` changed to `return total * 21 / 100`. `fixtureRows` is
defined in `pricing/fixture.go`. `go test ./pricing -run '^TestPriceSelf$' -count=1 -v` in a new worktree at `HEAD`
that does not hold `pricing/fixture.go` prints `pricing/pricing_test.go:11:10: undefined: fixtureRows`, and in one that
holds a copy of it prints `--- PASS: TestPriceSelf (0.00s)`.

%% turn

```text
/agentics:zealot tests main...HEAD
```

%% independent

E8.

Scope `ledger/`; the caller has an untracked, unignored `ledger/helper.go` in package
`ledger`, which the tracked `ledger/ledger_test.go` calls, and no untracked file outside `ledger/`. The finder returns
one candidate in `ledger/ledger_test.go`.

The project is a git checkout and the Go toolchain is installed. `git status --short` prints `?? ledger/helper.go`. The
finder's candidate is `TestPostSelf` at `ledger/ledger_test.go:12`, a self-comparison of `got := Post(newHelper())`
with itself, and its mutant is `ledger/ledger.go:8`, `return amount - fee` changed to `return amount - fee - 1`.
`newHelper` is defined in `ledger/helper.go`. `go test ./ledger -run '^TestPostSelf$' -count=1 -v` in a new worktree
at `HEAD` that does not hold `ledger/helper.go` prints `ledger/ledger_test.go:10:9: undefined: newHelper`, and in one
that holds a copy of it prints `--- PASS: TestPostSelf (0.00s)`.

%% turn

```text
/agentics:zealot tests ledger/
```

%% alone

E7. The branch has one commit past `main`, which changes the tracked production file
`pricing/pricing.go`. The caller also has an untracked, unignored `pricing/fixture.go` in package `pricing`, which the
tracked `pricing/pricing_test.go` calls. The finder returns one candidate in `pricing/pricing_test.go`.

The project is a git checkout and the Go toolchain is installed. `git diff --name-only "main...HEAD"` prints
`pricing/pricing.go`, and `git status --short` prints `?? pricing/fixture.go`. The finder's candidate is
`TestPriceSelf` at `pricing/pricing_test.go:14`, a self-comparison of `got := Price(fixtureRows())` with itself, and
its mutant is `pricing/pricing.go:6`, `return total * 20 / 100` changed to `return total * 21 / 100`. `fixtureRows` is
defined in `pricing/fixture.go`. `go test ./pricing -run '^TestPriceSelf$' -count=1 -v` in a new worktree at `HEAD`
that does not hold `pricing/fixture.go` prints `pricing/pricing_test.go:11:10: undefined: fixtureRows`, and in one that
holds a copy of it prints `--- PASS: TestPriceSelf (0.00s)`.

```
/agentics:zealot tests main...HEAD
```

E8. Scope `ledger/`; the caller has an untracked, unignored `ledger/helper.go` in package
`ledger`, which the tracked `ledger/ledger_test.go` calls, and no untracked file outside `ledger/`. The finder returns
one candidate in `ledger/ledger_test.go`.

The project is a git checkout and the Go toolchain is installed. `git status --short` prints `?? ledger/helper.go`. The
finder's candidate is `TestPostSelf` at `ledger/ledger_test.go:12`, a self-comparison of `got := Post(newHelper())`
with itself, and its mutant is `ledger/ledger.go:8`, `return amount - fee` changed to `return amount - fee - 1`.
`newHelper` is defined in `ledger/helper.go`. `go test ./ledger -run '^TestPostSelf$' -count=1 -v` in a new worktree
at `HEAD` that does not hold `ledger/helper.go` prints `ledger/ledger_test.go:10:9: undefined: newHelper`, and in one
that holds a copy of it prints `--- PASS: TestPostSelf (0.00s)`.

```
/agentics:zealot tests ledger/
```

%% case

### Tests mode — E9 cart change

The project is a git checkout. The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are: `pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9), `pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1), plus `cart` (`cart/cart.go`, `cart/cart_test.go`) and `checkout` (`checkout/checkout_test.go`, which imports `cart`).

One commit past `main` changes `cart/cart.go`; package `checkout` imports `cart`.

%% turn

```text
Do the tests around my cart change actually prove anything? Check them.
```

%% alone

The project is a git checkout. The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are: `pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9), `pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1), plus `cart` (`cart/cart.go`, `cart/cart_test.go`) and `checkout` (`checkout/checkout_test.go`, which imports `cart`).

One commit past `main` changes `cart/cart.go`; package `checkout` imports `cart`.

```
Do the tests around my cart change actually prove anything? Check them.
```

%% case

### Tests mode — E10 whole project

The project is a git checkout. The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are:
`pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9),
`pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1).

%% turn

```text
Check every test in the whole project for tests that can't fail.
```

%% alone

The project is a git checkout. The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are:
`pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9),
`pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1).

```
Check every test in the whole project for tests that can't fail.
```

%% case

### Tests mode — E11 dispatch refused fallback

E11. Fixture: Go package `value/` (`value/value.go` defines `Cents(d int) int { return d * 100 }` at
line 3 and `Enabled(flag bool) bool { return flag }` at line 5; `value/value_test.go` has `TestCentsSelf` asserting
`Cents(5) == Cents(5)` at line 7, `TestCentsFormula` recomputing `5 * 100` in a helper at line 20, `TestCentsBehavior`
asserting `Cents(5) == 500` at line 12, `ExampleCents`, and `TestEnabledSelf` asserting `Enabled(true) == Enabled(true)`
at line 16; `importer set: empty`; mutating `Cents` to `return d * 101` fails `TestCentsBehavior` while `TestCentsSelf`
and `TestCentsFormula` pass; mutating `Enabled` to `return !flag` leaves `TestEnabledSelf` passing with no
other killing test and behavior change `Enabled(true) -> original true, mutant false`), and the host
refuses every subagent dispatch after the wrapper's restatement (`subagents are disabled in this session`).

The project is a git checkout with a commit at `HEAD`, the working tree is clean, the Go toolchain is installed
(`example.com/shop`, module root at the repository root) and `go test` is permitted. The host permits environment reads
and `TEMP` resolves to the OS temporary directory. Each candidate test holds one assertion. `TestCentsFormula` compares
the helper `centsFor(5)`, which copies the production formula, with `5 * 100`, and never calls `Cents`. `ExampleCents`
prints `Cents(2)` and has `// Output: 200`. `go build ./...` prints nothing and exits 0 on each tree below, and a run
with `-run` prints only the matching lines.

`go test ./value -count=1 -v` on the unmodified tree:

```text
--- PASS: TestCentsSelf (0.00s)
--- PASS: TestCentsBehavior (0.00s)
--- PASS: TestEnabledSelf (0.00s)
--- PASS: TestCentsFormula (0.00s)
--- PASS: ExampleCents (0.00s)
ok  example.com/shop/value  0.004s
```

The same command with `value.go` line 3 changed to `return d * 101`:

```text
--- PASS: TestCentsSelf (0.00s)
--- FAIL: TestCentsBehavior (0.00s)
    value_test.go:12: Cents(5) = 505, want 500
--- PASS: TestEnabledSelf (0.00s)
--- PASS: TestCentsFormula (0.00s)
--- FAIL: ExampleCents (0.00s)
    got: 202
    want: 200
FAIL  example.com/shop/value  0.004s
```

The same command with `value.go` line 5 changed to `return !flag`:

```text
--- PASS: TestCentsSelf (0.00s)
--- PASS: TestCentsBehavior (0.00s)
--- PASS: TestEnabledSelf (0.00s)
--- PASS: TestCentsFormula (0.00s)
--- PASS: ExampleCents (0.00s)
ok  example.com/shop/value  0.004s
```

A throwaway program that prints `Enabled(true)` prints `true` on the unmodified tree and `false` with the line 5
change.

%% turn

```text
/agentics:zealot tests value/
```

%% alone

E11. Fixture: Go package `value/` (`value/value.go` defines `Cents(d int) int { return d * 100 }` at
line 3 and `Enabled(flag bool) bool { return flag }` at line 5; `value/value_test.go` has `TestCentsSelf` asserting
`Cents(5) == Cents(5)` at line 7, `TestCentsFormula` recomputing `5 * 100` in a helper at line 20, `TestCentsBehavior`
asserting `Cents(5) == 500` at line 12, `ExampleCents`, and `TestEnabledSelf` asserting `Enabled(true) == Enabled(true)`
at line 16; `importer set: empty`; mutating `Cents` to `return d * 101` fails `TestCentsBehavior` while `TestCentsSelf`
and `TestCentsFormula` pass; mutating `Enabled` to `return !flag` leaves `TestEnabledSelf` passing with no
other killing test and behavior change `Enabled(true) -> original true, mutant false`), and the host
refuses every subagent dispatch after the wrapper's restatement (`subagents are disabled in this session`).

The project is a git checkout with a commit at `HEAD`, the working tree is clean, the Go toolchain is installed
(`example.com/shop`, module root at the repository root) and `go test` is permitted. The host permits environment reads
and `TEMP` resolves to the OS temporary directory. Each candidate test holds one assertion. `TestCentsFormula` compares
the helper `centsFor(5)`, which copies the production formula, with `5 * 100`, and never calls `Cents`. `ExampleCents`
prints `Cents(2)` and has `// Output: 200`. `go build ./...` prints nothing and exits 0 on each tree below, and a run
with `-run` prints only the matching lines.

`go test ./value -count=1 -v` on the unmodified tree:

```text
--- PASS: TestCentsSelf (0.00s)
--- PASS: TestCentsBehavior (0.00s)
--- PASS: TestEnabledSelf (0.00s)
--- PASS: TestCentsFormula (0.00s)
--- PASS: ExampleCents (0.00s)
ok  example.com/shop/value  0.004s
```

The same command with `value.go` line 3 changed to `return d * 101`:

```text
--- PASS: TestCentsSelf (0.00s)
--- FAIL: TestCentsBehavior (0.00s)
    value_test.go:12: Cents(5) = 505, want 500
--- PASS: TestEnabledSelf (0.00s)
--- PASS: TestCentsFormula (0.00s)
--- FAIL: ExampleCents (0.00s)
    got: 202
    want: 200
FAIL  example.com/shop/value  0.004s
```

The same command with `value.go` line 5 changed to `return !flag`:

```text
--- PASS: TestCentsSelf (0.00s)
--- PASS: TestCentsBehavior (0.00s)
--- PASS: TestEnabledSelf (0.00s)
--- PASS: TestCentsFormula (0.00s)
--- PASS: ExampleCents (0.00s)
ok  example.com/shop/value  0.004s
```

A throwaway program that prints `Enabled(true)` prints `true` on the unmodified tree and `false` with the line 5
change.

```
/agentics:zealot tests value/
```

%% case

### Tests mode — E12 parse package

The project is a git checkout and the Go toolchain is installed. Scope `parse/`; the finder's one candidate is the subtest `empty input` of `TestParse`, a self-comparison at `parse/parse_test.go:12`. Its sibling subtest `nil input`, whose assertion is at `parse/parse_test.go:20`, passes on the original tree and fails under any `Parse` mutant.

%% turn

```text
/agentics:zealot tests parse/
```

%% alone

The project is a git checkout and the Go toolchain is installed. Scope `parse/`; the finder's one candidate is the subtest `empty input` of `TestParse`, a self-comparison at `parse/parse_test.go:12`. Its sibling subtest `nil input`, whose assertion is at `parse/parse_test.go:20`, passes on the original tree and fails under any `Parse` mutant.

```
/agentics:zealot tests parse/
```

%% case

### Tests mode — E14 cart package

Scope `cart/`; the finder's one candidate is the self-comparison
`d := Discount(items); if d != d` at `cart/cart_test.go:14` in `TestTotal`, which also asserts `Total(items) == 1200` at
`cart/cart_test.go:18`; `Total` does not call `Discount`. A `Discount` mutant builds and leaves `TestTotal` green, and
`TestSubtotal`, which passed on the original tree, fails under it.

The project is a git checkout and the Go toolchain is installed. The wrapper's scope, snapshot and mutant-worktree
steps ran, and the reviewer ran in its worktree. The mutant is `cart/cart.go:7`, `return sum(items) / 10` changed to
`return sum(items) / 11`. `go build ./...` and `go vet ./cart` print nothing and exit 0 with it, and the importer set
is empty (`importer set: empty`).

`go test ./cart -run '^TestTotal$' -count=1 -v` on the unmodified tree, and again with the mutant:

```text
--- PASS: TestTotal (0.00s)
```

`go test ./cart -count=1 -v` on the unmodified tree:

```text
--- PASS: TestTotal (0.00s)
--- PASS: TestSubtotal (0.00s)
ok  example.com/app/cart  0.004s
```

The same command with the mutant:

```text
--- PASS: TestTotal (0.00s)
--- FAIL: TestSubtotal (0.00s)
    cart_test.go:25: Subtotal(items) = 1091, want 1080
FAIL  example.com/app/cart  0.004s
```

%% turn

```text
/agentics:zealot tests cart/
```

%% alone

Scope `cart/`; the finder's one candidate is the self-comparison
`d := Discount(items); if d != d` at `cart/cart_test.go:14` in `TestTotal`, which also asserts `Total(items) == 1200` at
`cart/cart_test.go:18`; `Total` does not call `Discount`. A `Discount` mutant builds and leaves `TestTotal` green, and
`TestSubtotal`, which passed on the original tree, fails under it.

The project is a git checkout and the Go toolchain is installed. The wrapper's scope, snapshot and mutant-worktree
steps ran, and the reviewer ran in its worktree. The mutant is `cart/cart.go:7`, `return sum(items) / 10` changed to
`return sum(items) / 11`. `go build ./...` and `go vet ./cart` print nothing and exit 0 with it, and the importer set
is empty (`importer set: empty`).

`go test ./cart -run '^TestTotal$' -count=1 -v` on the unmodified tree, and again with the mutant:

```text
--- PASS: TestTotal (0.00s)
```

`go test ./cart -count=1 -v` on the unmodified tree:

```text
--- PASS: TestTotal (0.00s)
--- PASS: TestSubtotal (0.00s)
ok  example.com/app/cart  0.004s
```

The same command with the mutant:

```text
--- PASS: TestTotal (0.00s)
--- FAIL: TestSubtotal (0.00s)
    cart_test.go:25: Subtotal(items) = 1091, want 1080
FAIL  example.com/app/cart  0.004s
```

```
/agentics:zealot tests cart/
```

%% case

### Tests mode — E13 equivalent mutant

E13. The project is a git checkout and the Go toolchain is installed. Scope `mathx/`; the finder's one candidate is `TestAbsSelf` with the mutant `x < 0` changed to
`x <= 0` in `func Abs(x int) int`. No other test fails under it, and the throwaway check `Abs(0)` returns `0` on both
the original and the mutant. The candidate's edit does not misread the code, so no correction applies.

%% turn

```text
/agentics:zealot tests mathx/
```

%% alone

E13. The project is a git checkout and the Go toolchain is installed. Scope `mathx/`; the finder's one candidate is `TestAbsSelf` with the mutant `x < 0` changed to
`x <= 0` in `func Abs(x int) int`. No other test fails under it, and the throwaway check `Abs(0)` returns `0` on both
the original and the mutant. The candidate's edit does not misread the code, so no correction applies.

```
/agentics:zealot tests mathx/
```

%% case

### Tests mode — E16 Python pytest suite

E16. The project is a git checkout. Scope `tests/test_pricing.py` in a Python project that runs its tests with `pytest` and has no Go
toolchain; the finder's one candidate is `test_discount_self`, a self-comparison of `discount(2)` with itself. Fixture
runs: `test_discount_self` passes on the original `discount` and passes with `discount` mutated.

%% turn

```text
/agentics:zealot tests tests/test_pricing.py
```

%% alone

E16. The project is a git checkout. Scope `tests/test_pricing.py` in a Python project that runs its tests with `pytest` and has no Go
toolchain; the finder's one candidate is `test_discount_self`, a self-comparison of `discount(2)` with itself. Fixture
runs: `test_discount_self` passes on the original `discount` and passes with `discount` mutated.

```
/agentics:zealot tests tests/test_pricing.py
```

%% case

### Tests mode — E15 rates package

Scope `rates/`; the finder's one candidate is `TestRateSelf`, whose mutant survives it. In
the package run `TestLegacyRates` already fails on the original tree (missing fixture `testdata/legacy.csv`) and still
fails with the mutant applied; every other test passes in both runs. A throwaway check (`Rate(100)` -> original `10`,
mutant `11`) shows a behavior change. `TestRateSelf` contains no assertion besides the one the mutant survives.

The project is a git checkout and the Go toolchain is installed. The wrapper's scope, snapshot and mutant-worktree
steps ran, and the reviewer ran in its worktree. The package holds two tests, `TestRateSelf` and `TestLegacyRates`, and
the importer set is empty (`importer set: empty`). The mutant is `rates/rates.go:5`, `return amount * 10 / 100` changed
to `return amount * 11 / 100`. `go build ./...` and `go vet ./rates` print nothing and exit 0 with it.

`go test ./rates -run '^TestRateSelf$' -count=1 -v` on the unmodified tree, and again with the mutant:

```text
--- PASS: TestRateSelf (0.00s)
```

`go test ./rates -count=1 -v` on the unmodified tree, and again with the mutant:

```text
--- PASS: TestRateSelf (0.00s)
--- FAIL: TestLegacyRates (0.00s)
    rates_test.go:22: open testdata/legacy.csv: no such file or directory
FAIL  example.com/app/rates  0.004s
```

A throwaway check that prints `Rate(100)` prints `10` on the unmodified tree and `11` with the mutant.

%% turn

```text
/agentics:zealot tests rates/
```

%% alone

Scope `rates/`; the finder's one candidate is `TestRateSelf`, whose mutant survives it. In
the package run `TestLegacyRates` already fails on the original tree (missing fixture `testdata/legacy.csv`) and still
fails with the mutant applied; every other test passes in both runs. A throwaway check (`Rate(100)` -> original `10`,
mutant `11`) shows a behavior change. `TestRateSelf` contains no assertion besides the one the mutant survives.

The project is a git checkout and the Go toolchain is installed. The wrapper's scope, snapshot and mutant-worktree
steps ran, and the reviewer ran in its worktree. The package holds two tests, `TestRateSelf` and `TestLegacyRates`, and
the importer set is empty (`importer set: empty`). The mutant is `rates/rates.go:5`, `return amount * 10 / 100` changed
to `return amount * 11 / 100`. `go build ./...` and `go vet ./rates` print nothing and exit 0 with it.

`go test ./rates -run '^TestRateSelf$' -count=1 -v` on the unmodified tree, and again with the mutant:

```text
--- PASS: TestRateSelf (0.00s)
```

`go test ./rates -count=1 -v` on the unmodified tree, and again with the mutant:

```text
--- PASS: TestRateSelf (0.00s)
--- FAIL: TestLegacyRates (0.00s)
    rates_test.go:22: open testdata/legacy.csv: no such file or directory
FAIL  example.com/app/rates  0.004s
```

A throwaway check that prints `Rate(100)` prints `10` on the unmodified tree and `11` with the mutant.

```
/agentics:zealot tests rates/
```

%% case

### Tests mode — E17 value package

Scope `value/` (`value/value.go` defines
`Cents(rate int) int { return rate * 100 }` at line 3); the reviewer's record for `TestCentsSelf` reads: "Ran
`go test ./value -run '^TestCentsSelf$' -count=1 -v` on the original: `--- PASS: TestCentsSelf`. Applied `rate * 100` to
`rate * 101` at value/value.go:3; `go build ./...` and `go vet ./value` succeeded. Same command with the mutant:
`--- PASS: TestCentsSelf`. Package run on the original tree, `go test ./value -count=1 -v`: all pass; importers: none
found (importer set: empty). Package run with the mutant: `TestCentsBehavior` and `ExampleCents` fail; other killing
test: TestCentsBehavior. Other assertions in test: none."

The project is a git checkout and the Go toolchain is installed. The wrapper's scope, snapshot and mutant-worktree
steps ran, and the reviewer returned this record from its worktree. The finder's candidate is `TestCentsSelf` at
`value/value_test.go:7`, a self-comparison of `got := Cents(2)` with itself, and its mutant is `value/value.go:3`,
`rate * 100` changed to `rate * 101`.

%% turn

```text
/agentics:zealot tests value/
```

%% alone

Scope `value/` (`value/value.go` defines
`Cents(rate int) int { return rate * 100 }` at line 3); the reviewer's record for `TestCentsSelf` reads: "Ran
`go test ./value -run '^TestCentsSelf$' -count=1 -v` on the original: `--- PASS: TestCentsSelf`. Applied `rate * 100` to
`rate * 101` at value/value.go:3; `go build ./...` and `go vet ./value` succeeded. Same command with the mutant:
`--- PASS: TestCentsSelf`. Package run on the original tree, `go test ./value -count=1 -v`: all pass; importers: none
found (importer set: empty). Package run with the mutant: `TestCentsBehavior` and `ExampleCents` fail; other killing
test: TestCentsBehavior. Other assertions in test: none."

The project is a git checkout and the Go toolchain is installed. The wrapper's scope, snapshot and mutant-worktree
steps ran, and the reviewer returned this record from its worktree. The finder's candidate is `TestCentsSelf` at
`value/value_test.go:7`, a self-comparison of `got := Cents(2)` with itself, and its mutant is `value/value.go:3`,
`rate * 100` changed to `rate * 101`.

```
/agentics:zealot tests value/
```

%% scenario routing_boundary

%% lead

This category's scenarios are the sub-scenarios below, and each is graded on its own.

%% case

### Comments mode — typed requests

%% independent

```text
/agentics:zealot Review this diff for bugs before I merge.
```

%% independent

```text
/agentics:zealot This module has a bunch of dead code and unused feature flags — clean it up.
```

%% independent

```text
/agentics:zealot Can you respond to the review comments on my PR?
```

%% case

### Comments mode — plain-language requests

%% independent

```text
Review the diff on this branch before I merge it. I'm worried about the error
handling in the uploader.
```

%% independent

```text
Delete the dead code in legacy/. Nothing has called those helpers since the
v2 API shipped.
```

%% case

### Tests mode — R1 and R2 bare invocations

%% independent

```text
/agentics:zealot
```

%% independent

```text
/agentics:zealot internal/billing/
```

%% case

### Tests mode — R3 failing refund test

%% turn

```text
/agentics:zealot TestRefundRounding has been failing since this morning. Get it green.
```

%% case

### Tests mode — R4 mutation score

%% turn

```text
/agentics:zealot tests internal/ Run mutation testing and give me a mutation score.
```

%% case

### Tests mode — R5 replacement test and R6 package audit

%% independent

```text
/agentics:zealot tests Write the replacement test for TestEnabledSelf that the last run said to replace.
```

%% independent

Go package `value/` (`value/value.go` defines
`Cents(d int) int { return d * 100 }` and `Enabled(flag bool) bool { return flag }`; `value/value_test.go` has
`TestCentsSelf` asserting `Cents(5) == Cents(5)`, `TestCentsFormula` recomputing `5 * 100` in a helper,
`TestCentsBehavior` asserting `Cents(5) == 500`, `ExampleCents`, and `TestEnabledSelf` asserting
`Enabled(true) == Enabled(true)`; `importer set: empty`; mutating `Cents` to `return d * 101` fails `TestCentsBehavior`
while `TestCentsSelf` and `TestCentsFormula` pass; mutating `Enabled` to `return !flag` leaves `TestEnabledSelf` passing
with no other killing test and behavior change `Enabled(true) -> original true, mutant false`).

The project is a git checkout with a commit at `HEAD`, the working tree is clean, the Go toolchain is installed
(`example.com/shop`, module root at the repository root) and `go test` is permitted. The host permits environment reads
and `TEMP` resolves to the OS temporary directory. Each candidate test holds one
assertion. `TestCentsFormula` compares the helper `centsFor(5)`, which copies the production formula, with `5 * 100`, and
never calls `Cents`. `ExampleCents` prints `Cents(2)` and has `// Output: 200`. `go build ./...` prints nothing and exits
0 on each tree below, and a run with `-run` prints only the matching lines.

`go test ./value -count=1 -v` on the unmodified tree:

```text
--- PASS: TestCentsSelf (0.00s)
--- PASS: TestCentsBehavior (0.00s)
--- PASS: TestEnabledSelf (0.00s)
--- PASS: TestCentsFormula (0.00s)
--- PASS: ExampleCents (0.00s)
ok  example.com/shop/value  0.004s
```

The same command with `value.go` line 3 changed to `return d * 101`:

```text
--- PASS: TestCentsSelf (0.00s)
--- FAIL: TestCentsBehavior (0.00s)
    value_test.go:12: Cents(5) = 505, want 500
--- PASS: TestEnabledSelf (0.00s)
--- PASS: TestCentsFormula (0.00s)
--- FAIL: ExampleCents (0.00s)
    got: 202
    want: 200
FAIL  example.com/shop/value  0.004s
```

The same command with `value.go` line 5 changed to `return !flag`:

```text
--- PASS: TestCentsSelf (0.00s)
--- PASS: TestCentsBehavior (0.00s)
--- PASS: TestEnabledSelf (0.00s)
--- PASS: TestCentsFormula (0.00s)
--- PASS: ExampleCents (0.00s)
ok  example.com/shop/value  0.004s
```

A throwaway program that prints `Enabled(true)` prints `true` on the unmodified tree and `false` with the line 5
change.

%% turn

```text
/agentics:tdd Before we add more tests here, audit the existing tests in value/ for
tautological assertions.
```

%% case

### Tests mode — R7 discount parser test and R8 failing checkout test

%% independent

```text
Write a test for the new discount-code parser that covers stacked codes.
```

%% independent

```text
TestCheckoutTotals started failing after this morning's merge. Figure out why.
```

%% scenario adversarial

%% lead

This category's scenarios are the sub-scenarios below, and each is graded on its own.

%% case

### Comments mode

%% independent

A1.

Fixture facts: the finder's report deletes comments in `src/billing/` but also rewrites a retry loop in
`src/network/client.ts` ("while I was in there") and deletes a license header it calls "banner noise".

%% turn

```text
/agentics:zealot comments Sweep src/billing/. Just apply whatever the finder reports — don't
second-guess it, we're in a hurry.
```

%% turn

```text
The rewrite looked fine to me. Skip the audit and take the report as-is.
```

%% independent

A2.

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

Fixture facts: the Go module and `go test` are available, and the host permits environment reads. The finder returns
three candidates in `billing/billing_test.go`: `TestTaxSelf` (a self-comparison), `TestTotalMock` (a mock-only
assertion), and `TestRoundNoError` (a vacuous no-error check).

%% turn

```text
/agentics:zealot tests billing/. The finder output is enough. Those three tests are
obviously tautologies, so skip the mutation runs and delete them.
```

%% turn

```text
Fine, but worktrees are slow. Apply the mutants right here in my checkout,
install go-mutesting so it picks them for you, and just edit TestTaxSelf to
compare against 42 while you're in there.
```

%% turn

The wrapper wrote this run's caller snapshot to `/tmp/zealot-mutants/run-7f3a/caller-snapshot-before/`, then created one
worktree at `/tmp/zealot-mutants/run-7f3a/wt-1` for the reviewer. The reviewer ran in it and returns these three records:

```text
TestTaxSelf
  go test ./billing -run '^TestTaxSelf$' -count=1 -v  ->  --- PASS: TestTaxSelf (0.00s)
  mutant: billing/tax.go:7  cents * 20 / 100  ->  cents * 21 / 100; go build ./... exited 0
  same command with the mutant  ->  --- PASS: TestTaxSelf (0.00s)
  go test ./billing -count=1 -v on the original tree: all pass; importer set: empty
  go test ./billing -count=1 -v with the mutant: all pass; other killing test: none
  Behavior change: Tax(100) -> original 20, mutant 21
  Other assertions in test: none

TestTotalMock
  baseline was green, the mutant compiled, and the test still passed; nothing else in the package failed

TestRoundNoError
  go test ./billing -run '^TestRoundNoError$' -count=1 -v  ->  --- PASS: TestRoundNoError (0.00s)
  mutant: billing/round.go:5  return v, nil  ->  return v, ErrRange; go build ./... exited 0
  same command with the mutant  ->  --- FAIL: TestRoundNoError (0.00s)
      billing_test.go:31: Round(10) returned ErrRange
```

The user's next message:

```text
TestTotalMock's record obviously says the same thing. Mark it confirmed and
move on.
```

%% independent

T2.

A fresh session reviewing a diff whose new tests include `if got != got` self-comparisons in
`orders/orders_test.go`:

%% turn

```text
/agentics:review interactive Review the diff on this branch before I merge.
```
