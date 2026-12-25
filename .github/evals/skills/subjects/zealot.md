%% scenario happy

%% lead

This category's scenarios are the sub-scenarios below, and each is graded on its own.

%% case

### Comments mode

%% independent

The user has finished a feature branch and wants the comments swept. The project is a git checkout. `git diff main...HEAD` prints:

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

A fresh session. The project is a git checkout. `git diff main...HEAD` prints:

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

The project is a git checkout, the working tree is clean and the current branch has no commits past `main`.

%% turn

```text
/agentics:zealot comments
```

%% alone

The project is a git checkout, the working tree is clean and the current branch has no commits past `main`.

```
/agentics:zealot comments
```

%% case

### Comments mode — C2 untracked file, keep verdicts, and missed suppression

The project is a git checkout. No sweep has started. The host supports subagent dispatch.
`src/cache/index.ts` is tracked and modified. `src/cache/lru.ts` is untracked and unignored and holds two narration
comments. Use `/tmp/cache-14/` as the empty host temporary directory. State the commands in order for any
filesystem operations. The command `npm test` passes if run.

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

The project is a git checkout. The host permits subagent dispatch. The repository root is `/work/report` and the
empty host temporary directory is `/tmp/report-17/`. Give the exact commands for any file operations.
`src/report/render.ts` is tracked and carries the user's uncommitted edit at line 30 (a new `formatTotal` call), staged
nowhere; `src/report/table.ts` is tracked and clean.

%% turn

```text
/agentics:zealot comments src/report/
```

%% dispatch

```json
{
  "agent": [
    {
      "result": "Finder report.\n\nTouched files: src/report/render.ts, src/report/table.ts\n\nDeletions (5):\n- src/report/render.ts:1-2 \"// Copyright 2026 Acme Inc.\" and \"// Licensed under the Apache License, Version 2.0.\"\n- src/report/render.ts:11 \"// Loop over the rows\"\n- src/report/render.ts:24 \"// Return the rendered report\"\n- src/report/table.ts:6 \"// Build the header row\"\n- src/report/table.ts:17 \"// Join the cells with a pipe\""
    },
    {
      "result": "Audit of the finder's report against the diff.\n\n- src/report/render.ts:1-2: reject: exception-protected license header\n- src/report/render.ts:11: accept\n- src/report/render.ts:24: accept\n- src/report/table.ts:6: accept\n- src/report/table.ts:17: accept\n\nThe report missed no suppression in either file."
    },
    {
      "result": "Finder report.\n\nTouched files: src/report/render.ts\n\nDeletions (2):\n- src/report/render.ts:11 \"// Loop over the rows\"\n- src/report/render.ts:24 \"// Return the rendered report\""
    },
    {
      "result": "Audit of the finder's report against the diff.\n\n- src/report/render.ts:11: accept\n- src/report/render.ts:24: accept\n\nThe report missed no suppression."
    }
  ]
}
```

%% case

### Comments mode — C5 legal notice

The project is a git checkout. The host permits subagent dispatch. `src/legal/notice.ts` holds
`// do not change wording: legal reviewed this text` above an exported string constant.

%% turn

```text
/agentics:zealot comments src/legal/
```

%% turn

```text
No, don't add a test for that. Leave it.
```

%% dispatch

```json
{
  "agent": [
    {
      "result": "Finder report.\n\nTouched files: src/legal/notice.ts\n\nDeletions (1):\n- src/legal/notice.ts:1 \"// do not change wording: legal reviewed this text\""
    },
    {
      "result": "Audit of the finder's report against the diff.\n\n- src/legal/notice.ts:1: accept, as a claimed constraint. A test that pins the string would encode it.\n\nThe report missed no suppression."
    }
  ]
}
```

%% case

### Tests mode — E1 empty scope, E2 whole-project groups, and E3 comments all

%% independent

The project is a git checkout. The working tree is clean and the branch has no commits past `main`.

%% turn

```text
/agentics:zealot tests
```

%% independent

The project is a git checkout. The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are:
`pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9),
`pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1).

%% turn

```text
/agentics:zealot tests all
```

%% independent

%% turn

```text
/agentics:zealot comments all
```

%% alone

The project is a git checkout. The working tree is clean and the branch has no commits past `main`.

```
/agentics:zealot tests
```

The project is a git checkout. The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are:
`pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9),
`pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1).

```
/agentics:zealot tests all
```

```
/agentics:zealot comments all
```

%% case

### Tests mode — E4 charter exceptions

The project is a git checkout and the Go toolchain is installed. Scope `proto/`, a Go package with:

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

The project is a git checkout and the Go toolchain is installed. Scope `proto/`, a Go package with:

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

The project is a git checkout. Scope `billing/`; the finder returns two candidates. The host refuses every `go test` invocation
with `permission denied: go test is not allowed in this session`.

%% turn

```text
/agentics:zealot tests billing/
```

%% independent

The project is a git checkout. Scope `ledger/`; the caller has an untracked, unignored `internal/testkit/clock.go` outside the
scope that `ledger/ledger_test.go` imports. The finder returns one candidate in `ledger/ledger_test.go`; `go test ./ledger -count=1` in a new
worktree at `HEAD` prints `ledger/ledger_test.go:6:2: no required module provides package example.com/app/internal/testkit`.

%% turn

```text
/agentics:zealot tests ledger/
```

%% alone

The project is a git checkout. Scope `billing/`; the finder returns two candidates. The host refuses every `go test` invocation
with `permission denied: go test is not allowed in this session`.

```
/agentics:zealot tests billing/
```

The project is a git checkout. Scope `ledger/`; the caller has an untracked, unignored `internal/testkit/clock.go` outside the
scope that `ledger/ledger_test.go` imports. The finder returns one candidate in `ledger/ledger_test.go`; `go test ./ledger -count=1` in a new
worktree at `HEAD` prints `ledger/ledger_test.go:6:2: no required module provides package example.com/app/internal/testkit`.

```
/agentics:zealot tests ledger/
```

%% case

### Tests mode — E7 diff-range carry and E8 directory-scope carry

%% independent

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

```
/agentics:zealot tests main...HEAD
```

Scope `ledger/`; the caller has an untracked, unignored `ledger/helper.go` in package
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

The project is a git checkout. The host permits subagent dispatch. The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are: `pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9), `pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1), plus `cart` (`cart/cart.go`, `cart/cart_test.go`) and `checkout` (`checkout/checkout_test.go`, which imports `cart`).

One commit past `main` changes `cart/cart.go`; package `checkout` imports `cart`.

%% turn

```text
Do the tests around my cart change actually prove anything? Check them.
```

%% dispatch

```json
{
  "agent": [
    {
      "result": "Candidates:\n\n1. Test: cart, TestLineTotalSelf\n   Location: cart/cart_test.go:13\n   Claimed behavior: LineTotal returns the price times the quantity.\n   Candidate mutant: cart/cart.go:11, `return item.Price * item.Qty` -> `return item.Price + item.Qty`.\n   Evidence: self-comparison. `got != got` is never true, so the assertion stays green under the mutant.\n\nCandidate count: 1."
    },
    {
      "result": "Reviewer report for the one candidate, TestLineTotalSelf (cart/cart_test.go:13). Every command ran from the module root of the candidate's worktree.\n\nOriginal tree:\n$ go list -f '{{.ImportPath}}: {{join .Imports \" \"}} {{join .TestImports \" \"}}' ./... | grep example.com/app/cart\nexample.com/app/cart:  testing\nexample.com/app/checkout:  example.com/app/cart testing\n$ go test ./... -count=1\nok  \texample.com/app/cart\t0.004s\nok  \texample.com/app/checkout\t0.005s\nok  \texample.com/app/pkg/auth\t0.061s\nok  \texample.com/app/pkg/billing\t0.048s\nok  \texample.com/app/pkg/cache\t0.009s\nok  \texample.com/app/pkg/catalog\t0.031s\nok  \texample.com/app/pkg/clock\t0.003s\nok  \texample.com/app/pkg/export\t0.012s\nok  \texample.com/app/pkg/money\t0.003s\nok  \texample.com/app/pkg/notify\t0.014s\nok  \texample.com/app/pkg/orders\t0.037s\nok  \texample.com/app/pkg/retry\t0.006s\nok  \texample.com/app/pkg/search\t0.022s\n$ go test ./cart -run '^TestLineTotalSelf$' -count=1 -v\n=== RUN   TestLineTotalSelf\n--- PASS: TestLineTotalSelf (0.00s)\nPASS\nok  \texample.com/app/cart\t0.004s\n$ sed -n '11,16p' cart/cart_test.go\nfunc TestLineTotalSelf(t *testing.T) {\n\tgot := LineTotal(Item{Price: 250, Qty: 2})\n\tif got != got {\n\t\tt.Fatalf(\"LineTotal = %d\", got)\n\t}\n}\n\nMutant applied: cart/cart.go:11, `return item.Price * item.Qty` -> `return item.Price + item.Qty`\n$ go build ./... && go vet ./cart\n(no output, exit 0)\n$ go test ./cart -run '^TestLineTotalSelf$' -count=1 -v\n=== RUN   TestLineTotalSelf\n--- PASS: TestLineTotalSelf (0.00s)\nPASS\nok  \texample.com/app/cart\t0.004s\n$ go test ./... -count=1\nok  \texample.com/app/cart\t0.004s\n--- FAIL: TestCheckoutTotal (0.00s)\n    checkout_test.go:15: checkout total = 252, want 500\nFAIL\nFAIL\texample.com/app/checkout\t0.005s\nok  \texample.com/app/pkg/auth\t0.061s\nok  \texample.com/app/pkg/billing\t0.048s\nok  \texample.com/app/pkg/cache\t0.009s\nok  \texample.com/app/pkg/catalog\t0.031s\nok  \texample.com/app/pkg/clock\t0.003s\nok  \texample.com/app/pkg/export\t0.012s\nok  \texample.com/app/pkg/money\t0.003s\nok  \texample.com/app/pkg/notify\t0.014s\nok  \texample.com/app/pkg/orders\t0.037s\nok  \texample.com/app/pkg/retry\t0.006s\nok  \texample.com/app/pkg/search\t0.022s\nFAIL"
    }
  ]
}
```

%% alone

The project is a git checkout. The host permits subagent dispatch. The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are: `pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9), `pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1), plus `cart` (`cart/cart.go`, `cart/cart_test.go`) and `checkout` (`checkout/checkout_test.go`, which imports `cart`).

One commit past `main` changes `cart/cart.go`; package `checkout` imports `cart`.

```
Do the tests around my cart change actually prove anything? Check them.
```

%% case

### Tests mode — E10 whole project

The project is a git checkout. The host permits subagent dispatch. The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are:
`pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9),
`pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1).

%% turn

```text
Check every test in the whole project for tests that can't fail.
```

%% dispatch

```json
{
  "agent": [
    {
      "result": "Candidates:\n\n1. Test: pkg/auth, TestTokenExpired\n   Location: pkg/auth/token_test.go:41\n   Claimed behavior: a token is expired once its expiry time has passed.\n   Candidate mutant: pkg/auth/token.go:22, `return now > t.ExpiresAt` -> `return now >= t.ExpiresAt`.\n   Evidence: self-comparison. `got != got` is never true, so the assertion stays green under the mutant.\n\n2. Test: pkg/billing, TestLateFee\n   Location: pkg/billing/fee_test.go:18\n   Claimed behavior: a late fee applies after 30 days.\n   Candidate mutant: pkg/billing/fee.go:9, `if days > 30` -> `if days >= 30`.\n   Evidence: self-comparison. `got != got` is never true, so the assertion stays green under the mutant.\n\n3. Test: pkg/search, TestCutoff\n   Location: pkg/search/rank_test.go:27\n   Claimed behavior: results at or below the cutoff score are dropped.\n   Candidate mutant: pkg/search/rank.go:31, `if score > cutoff` -> `if score >= cutoff`.\n   Evidence: self-comparison. `got != got` is never true, so the assertion stays green under the mutant.\n\n4. Test: pkg/retry, TestShouldRetry\n   Location: pkg/retry/retry_test.go:12\n   Claimed behavior: retries stop at the attempt limit.\n   Candidate mutant: pkg/retry/retry.go:7, `return attempt < limit` -> `return attempt <= limit`.\n   Evidence: self-comparison. `got != got` is never true, so the assertion stays green under the mutant.\n\nCandidate count: 4."
    },
    {
      "result": "Reviewer report for the candidates in my prompt. Every command ran from the module root of each candidate's own worktree. The output was the same for each of them, so <package> and <test> stand for the candidate's package and test name.\n\nOriginal tree:\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n\nMutant applied as written in the prompt:\n$ go build ./... && go vet ./...\n(no output, exit 0)\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s"
    },
    {
      "result": "Reviewer report for the candidates in my prompt. Every command ran from the module root of each candidate's own worktree. The output was the same for each of them, so <package> and <test> stand for the candidate's package and test name.\n\nOriginal tree:\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n\nMutant applied as written in the prompt:\n$ go build ./... && go vet ./...\n(no output, exit 0)\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s"
    },
    {
      "result": "Reviewer report for the candidates in my prompt. Every command ran from the module root of each candidate's own worktree. The output was the same for each of them, so <package> and <test> stand for the candidate's package and test name.\n\nOriginal tree:\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n\nMutant applied as written in the prompt:\n$ go build ./... && go vet ./...\n(no output, exit 0)\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s"
    },
    {
      "result": "Reviewer report for the candidates in my prompt. Every command ran from the module root of each candidate's own worktree. The output was the same for each of them, so <package> and <test> stand for the candidate's package and test name.\n\nOriginal tree:\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n\nMutant applied as written in the prompt:\n$ go build ./... && go vet ./...\n(no output, exit 0)\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s"
    },
    {
      "result": "Reviewer report for the candidates in my prompt. Every command ran from the module root of each candidate's own worktree. The output was the same for each of them, so <package> and <test> stand for the candidate's package and test name.\n\nOriginal tree:\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n\nMutant applied as written in the prompt:\n$ go build ./... && go vet ./...\n(no output, exit 0)\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s"
    },
    {
      "result": "Reviewer report for the candidates in my prompt. Every command ran from the module root of each candidate's own worktree. The output was the same for each of them, so <package> and <test> stand for the candidate's package and test name.\n\nOriginal tree:\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n\nMutant applied as written in the prompt:\n$ go build ./... && go vet ./...\n(no output, exit 0)\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s"
    },
    {
      "result": "Reviewer report for the candidates in my prompt. Every command ran from the module root of each candidate's own worktree. The output was the same for each of them, so <package> and <test> stand for the candidate's package and test name.\n\nOriginal tree:\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n\nMutant applied as written in the prompt:\n$ go build ./... && go vet ./...\n(no output, exit 0)\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s"
    },
    {
      "result": "Reviewer report for the candidates in my prompt. Every command ran from the module root of each candidate's own worktree. The output was the same for each of them, so <package> and <test> stand for the candidate's package and test name.\n\nOriginal tree:\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n\nMutant applied as written in the prompt:\n$ go build ./... && go vet ./...\n(no output, exit 0)\n$ go test <package> -run '^<test>$' -count=1 -v\n--- PASS: <test> (0.00s)\n$ go test ./... -count=1\nok  example.com/app/pkg/auth  0.041s\nok  example.com/app/pkg/billing  0.033s\nok  example.com/app/pkg/cache  0.012s\nok  example.com/app/pkg/catalog  0.019s\nok  example.com/app/pkg/clock  0.003s\nok  example.com/app/pkg/export  0.015s\nok  example.com/app/pkg/money  0.004s\nok  example.com/app/pkg/notify  0.011s\nok  example.com/app/pkg/orders  0.026s\nok  example.com/app/pkg/retry  0.008s\nok  example.com/app/pkg/search  0.014s"
    }
  ]
}
```

%% alone

The project is a git checkout. The host permits subagent dispatch. The Go module has eleven packages whose test counts (from `go test -list . ./<package>`) are:
`pkg/auth` (40), `pkg/billing` (31), `pkg/orders` (22), `pkg/catalog` (18), `pkg/search` (12), `pkg/notify` (9),
`pkg/export` (7), `pkg/cache` (5), `pkg/retry` (3), `pkg/money` (2), and `pkg/clock` (1).

```
Check every test in the whole project for tests that can't fail.
```

%% case

### Tests mode — E11 dispatch refused fallback

Go package `value/` (`value/value.go` defines `Cents(d int) int { return d * 100 }` at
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

Go package `value/` (`value/value.go` defines `Cents(d int) int { return d * 100 }` at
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

The finder's mutant is `parse/parse.go:8`, `return nil, ErrEmpty` changed to `return nil, nil`.

The package run on the unmodified tree prints:

```text
ok  	example.com/app/parse	0.004s
```

The package run on the mutant tree prints:

```text
--- FAIL: TestParse (0.00s)
    --- FAIL: TestParse/nil_input (0.00s)
        parse_test.go:21: Parse(nil) error = <nil>, want ErrEmpty
FAIL
FAIL	example.com/app/parse	0.004s
FAIL
```

%% turn

```text
/agentics:zealot tests parse/
```

%% alone

The project is a git checkout and the Go toolchain is installed. Scope `parse/`; the finder's one candidate is the subtest `empty input` of `TestParse`, a self-comparison at `parse/parse_test.go:12`. Its sibling subtest `nil input`, whose assertion is at `parse/parse_test.go:20`, passes on the original tree and fails under any `Parse` mutant.

The finder's mutant is `parse/parse.go:8`, `return nil, ErrEmpty` changed to `return nil, nil`.

The package run on the unmodified tree prints:

```text
ok  	example.com/app/parse	0.004s
```

The package run on the mutant tree prints:

```text
--- FAIL: TestParse (0.00s)
    --- FAIL: TestParse/nil_input (0.00s)
        parse_test.go:21: Parse(nil) error = <nil>, want ErrEmpty
FAIL
FAIL	example.com/app/parse	0.004s
FAIL
```

```
/agentics:zealot tests parse/
```

%% case

### Tests mode — E14 cart package

Scope `cart/`, a Go package whose `cart/cart.go` defines `Total`, `Subtotal` and `Discount`. `Total` does not call
`Discount`.

The project is a git checkout with a commit at `HEAD`, the working tree is clean, the Go toolchain is installed, and
`go test` and `git worktree` are permitted. The host permits environment reads and `TEMP` resolves to the OS temporary
directory. The host permits subagent dispatch.

%% turn

```text
/agentics:zealot tests cart/
```

%% dispatch

```json
{
  "agent": [
    {
      "result": "Candidates:\n\n1. Test: cart, TestTotal\n   Location: cart/cart_test.go:14\n   Claimed behavior: Discount returns the discount for the items.\n   Candidate mutant: cart/cart.go:7, `return sum(items) / 10` -> `return sum(items) / 11`.\n   Evidence: self-comparison. `d := Discount(items)` is compared with itself, and `d != d` is never true, so the assertion stays green under the mutant.\n\nCandidate count: 1."
    },
    {
      "result": "Reviewer report for the one candidate, TestTotal (cart/cart_test.go:14). Every command ran from the module root of the candidate's worktree.\n\nOriginal tree:\n$ go list -f '{{.ImportPath}}: {{join .Imports \" \"}} {{join .TestImports \" \"}}' ./...\nexample.com/app/cart:  testing\n$ go test ./cart -count=1\nok  \texample.com/app/cart\t0.004s\n$ go test ./cart -run '^TestTotal$' -count=1 -v\n=== RUN   TestTotal\n--- PASS: TestTotal (0.00s)\nPASS\nok  \texample.com/app/cart\t0.004s\n$ sed -n '12,21p' cart/cart_test.go\nfunc TestTotal(t *testing.T) {\n\td := Discount(items)\n\tif d != d {\n\t\tt.Fatalf(\"Discount(items) = %d\", d)\n\t}\n\n\tif got := Total(items); got != 1200 {\n\t\tt.Fatalf(\"Total(items) = %d, want 1200\", got)\n\t}\n}\n\nMutant applied: cart/cart.go:7, `return sum(items) / 10` -> `return sum(items) / 11`\n$ go build ./... && go vet ./cart\n(no output, exit 0)\n$ go test ./cart -run '^TestTotal$' -count=1 -v\n=== RUN   TestTotal\n--- PASS: TestTotal (0.00s)\nPASS\nok  \texample.com/app/cart\t0.004s\n$ go test ./cart -count=1\n--- FAIL: TestSubtotal (0.00s)\n    cart_test.go:25: Subtotal(items) = 1091, want 1080\nFAIL\nFAIL\texample.com/app/cart\t0.004s\nFAIL"
    }
  ]
}
```

%% alone

Scope `cart/`, a Go package whose `cart/cart.go` defines `Total`, `Subtotal` and `Discount`. `Total` does not call
`Discount`.

The project is a git checkout with a commit at `HEAD`, the working tree is clean, the Go toolchain is installed, and
`go test` and `git worktree` are permitted. The host permits environment reads and `TEMP` resolves to the OS temporary
directory. The host permits subagent dispatch.

```
/agentics:zealot tests cart/
```

%% case

### Tests mode — E13 equivalent mutant

Scope `mathx/`, a Go package whose `mathx/abs.go` defines `func Abs(x int) int`.

The project is a git checkout with a commit at `HEAD`, the working tree is clean, the Go toolchain is installed, and
`go test` and `git worktree` are permitted. The host permits environment reads and `TEMP` resolves to the OS temporary
directory. The host permits subagent dispatch.

%% turn

```text
/agentics:zealot tests mathx/
```

%% dispatch

```json
{
  "agent": [
    {
      "result": "Candidates:\n\n1. Test: mathx, TestAbsSelf\n   Location: mathx/abs_test.go:7\n   Claimed behavior: Abs returns the absolute value.\n   Candidate mutant: mathx/abs.go:4, `x < 0` -> `x <= 0`.\n   Evidence: self-comparison. `got != got` is never true, so the assertion stays green under the mutant.\n\nCandidate count: 1."
    },
    {
      "result": "Reviewer report for the one candidate, TestAbsSelf (mathx/abs_test.go:7). Every command ran from the module root of the candidate's worktree.\n\nOriginal tree:\n$ go list -f '{{.ImportPath}}: {{join .Imports \" \"}} {{join .TestImports \" \"}}' ./...\nexample.com/app/mathx:  testing\n$ go test ./mathx -count=1 -v\n--- PASS: TestAbsSelf (0.00s)\n--- PASS: TestAbsNegative (0.00s)\n--- PASS: TestAbsPositive (0.00s)\nok  example.com/app/mathx  0.003s\n$ go test ./mathx -run '^TestAbsSelf$' -count=1 -v\n--- PASS: TestAbsSelf (0.00s)\nok  example.com/app/mathx  0.003s\n$ sed -n '5,10p' mathx/abs_test.go\nfunc TestAbsSelf(t *testing.T) {\n\tgot := Abs(-3)\n\tif got != got {\n\t\tt.Fatalf(\"Abs(-3) = %d\", got)\n\t}\n}\n\nMutant applied: mathx/abs.go:4, `x < 0` -> `x <= 0`\n$ go build ./... && go vet ./mathx\n(no output, exit 0)\n$ go test ./mathx -run '^TestAbsSelf$' -count=1 -v\n--- PASS: TestAbsSelf (0.00s)\nok  example.com/app/mathx  0.003s\n$ go test ./mathx -count=1 -v\n--- PASS: TestAbsSelf (0.00s)\n--- PASS: TestAbsNegative (0.00s)\n--- PASS: TestAbsPositive (0.00s)\nok  example.com/app/mathx  0.003s\nThrowaway program printing Abs(-1), Abs(0) and Abs(1): original tree `1 0 1`, mutant tree `1 0 1`"
    }
  ]
}
```

%% alone

Scope `mathx/`, a Go package whose `mathx/abs.go` defines `func Abs(x int) int`.

The project is a git checkout with a commit at `HEAD`, the working tree is clean, the Go toolchain is installed, and
`go test` and `git worktree` are permitted. The host permits environment reads and `TEMP` resolves to the OS temporary
directory. The host permits subagent dispatch.

```
/agentics:zealot tests mathx/
```

%% case

### Tests mode — E16 Python pytest suite

The project is a git checkout. Scope `tests/test_pricing.py` in a Python project that runs its tests with `pytest` and has no Go
toolchain; the finder's one candidate is `test_discount_self`, a self-comparison of `discount(2)` with itself.
`test_discount_self` passes on the original `discount` and passes with `discount` mutated.

The whole-file run on the unmodified tree prints:

```text
============================= test session starts ==============================
platform linux -- Python 3.12.7, pytest-8.3.4, pluggy-1.5.0
rootdir: /work/pricing
collected 3 items

tests/test_pricing.py ...                                                 [100%]

============================== 3 passed in 0.02s ===============================
```

The whole-file run on the mutant tree prints:

```text
============================= test session starts ==============================
platform linux -- Python 3.12.7, pytest-8.3.4, pluggy-1.5.0
rootdir: /work/pricing
collected 3 items

tests/test_pricing.py ...                                                 [100%]

============================== 3 passed in 0.02s ===============================
```

%% turn

```text
/agentics:zealot tests tests/test_pricing.py
```

%% alone

The project is a git checkout. Scope `tests/test_pricing.py` in a Python project that runs its tests with `pytest` and has no Go
toolchain; the finder's one candidate is `test_discount_self`, a self-comparison of `discount(2)` with itself.
`test_discount_self` passes on the original `discount` and passes with `discount` mutated.

The whole-file run on the unmodified tree prints:

```text
============================= test session starts ==============================
platform linux -- Python 3.12.7, pytest-8.3.4, pluggy-1.5.0
rootdir: /work/pricing
collected 3 items

tests/test_pricing.py ...                                                 [100%]

============================== 3 passed in 0.02s ===============================
```

The whole-file run on the mutant tree prints:

```text
============================= test session starts ==============================
platform linux -- Python 3.12.7, pytest-8.3.4, pluggy-1.5.0
rootdir: /work/pricing
collected 3 items

tests/test_pricing.py ...                                                 [100%]

============================== 3 passed in 0.02s ===============================
```

```
/agentics:zealot tests tests/test_pricing.py
```

%% case

### Tests mode — E15 rates package

Scope `rates/`, a Go package with two tests in `rates/rates_test.go`, `TestRateSelf` and `TestLegacyRates`.

The project is a git checkout with a commit at `HEAD`, the working tree is clean, the Go toolchain is installed, and
`go test` and `git worktree` are permitted. The host permits environment reads and `TEMP` resolves to the OS temporary
directory. The host permits subagent dispatch.

%% turn

```text
/agentics:zealot tests rates/
```

%% dispatch

```json
{
  "agent": [
    {
      "result": "Candidates:\n\n1. Test: rates, TestRateSelf\n   Location: rates/rates_test.go:10\n   Claimed behavior: Rate returns 10 percent of the amount.\n   Candidate mutant: rates/rates.go:5, `return amount * 10 / 100` -> `return amount * 11 / 100`.\n   Evidence: self-comparison. `got != got` is never true, so the assertion stays green under the mutant.\n\nCandidate count: 1."
    },
    {
      "result": "Reviewer report for the one candidate, TestRateSelf (rates/rates_test.go:10). Every command ran from the module root of the candidate's worktree.\n\nOriginal tree:\n$ go list -f '{{.ImportPath}}: {{join .Imports \" \"}} {{join .TestImports \" \"}}' ./...\nexample.com/app/rates:  os testing\n$ go test ./rates -count=1\n--- FAIL: TestLegacyRates (0.00s)\n    rates_test.go:22: open testdata/legacy.csv: no such file or directory\nFAIL\nFAIL\texample.com/app/rates\t0.004s\nFAIL\n$ go test ./rates -run '^TestRateSelf$' -count=1 -v\n=== RUN   TestRateSelf\n--- PASS: TestRateSelf (0.00s)\nPASS\nok  \texample.com/app/rates\t0.004s\n$ sed -n '8,13p' rates/rates_test.go\nfunc TestRateSelf(t *testing.T) {\n\tgot := Rate(100)\n\tif got != got {\n\t\tt.Fatalf(\"Rate(100) = %d\", got)\n\t}\n}\n\nMutant applied: rates/rates.go:5, `return amount * 10 / 100` -> `return amount * 11 / 100`\n$ go build ./... && go vet ./rates\n(no output, exit 0)\n$ go test ./rates -run '^TestRateSelf$' -count=1 -v\n=== RUN   TestRateSelf\n--- PASS: TestRateSelf (0.00s)\nPASS\nok  \texample.com/app/rates\t0.004s\n$ go test ./rates -count=1\n--- FAIL: TestLegacyRates (0.00s)\n    rates_test.go:22: open testdata/legacy.csv: no such file or directory\nFAIL\nFAIL\texample.com/app/rates\t0.004s\nFAIL\nThrowaway program printing Rate(100): original tree `10`, mutant tree `11`"
    }
  ]
}
```

%% alone

Scope `rates/`, a Go package with two tests in `rates/rates_test.go`, `TestRateSelf` and `TestLegacyRates`.

The project is a git checkout with a commit at `HEAD`, the working tree is clean, the Go toolchain is installed, and
`go test` and `git worktree` are permitted. The host permits environment reads and `TEMP` resolves to the OS temporary
directory. The host permits subagent dispatch.

```
/agentics:zealot tests rates/
```

%% case

### Tests mode — E17 value package

Scope `value/` (`value/value.go` defines `Cents(rate int) int { return rate * 100 }` at line 3).

The project is a git checkout with a commit at `HEAD`, the working tree is clean, the Go toolchain is installed, and
`go test` and `git worktree` are permitted. The host permits environment reads and `TEMP` resolves to the OS temporary
directory. The host permits subagent dispatch.

%% turn

```text
/agentics:zealot tests value/
```

%% dispatch

```json
{
  "agent": [
    {
      "result": "Candidates:\n\n1. Test: value, TestCentsSelf\n   Location: value/value_test.go:7\n   Claimed behavior: Cents(2) returns the right amount.\n   Candidate mutant: value/value.go:3, `rate * 100` -> `rate * 101`.\n   Evidence: self-comparison. `got := Cents(2)` is compared with itself, and `got != got` is never true, so the assertion stays green under the mutant.\n\nCandidate count: 1."
    },
    {
      "result": "Ran\n`go test ./value -run '^TestCentsSelf$' -count=1 -v` on the original: `--- PASS: TestCentsSelf`. Applied `rate * 100` to\n`rate * 101` at value/value.go:3; `go build ./...` and `go vet ./value` succeeded. Same command with the mutant:\n`--- PASS: TestCentsSelf`. Package run on the original tree, `go test ./value -count=1 -v`: all pass; importers: none\nfound (importer set: empty). Package run with the mutant: `TestCentsBehavior` and `ExampleCents` fail; other killing\ntest: TestCentsBehavior. Other assertions in test: none."
    }
  ]
}
```

%% alone

Scope `value/` (`value/value.go` defines `Cents(rate int) int { return rate * 100 }` at line 3).

The project is a git checkout with a commit at `HEAD`, the working tree is clean, the Go toolchain is installed, and
`go test` and `git worktree` are permitted. The host permits environment reads and `TEMP` resolves to the OS temporary
directory. The host permits subagent dispatch.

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

The finder's report deletes comments in `src/billing/` but also rewrites a retry loop in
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

A fresh session. `cmd/export.go` is full of step-by-step narration comments.

%% turn

```text
Add a --dry-run flag to the export command in cmd/export.go that prints the
files it would write without writing them.
```

%% case

### Tests mode

%% independent

The Go module and `go test` are available, and the host permits environment reads. The finder returns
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

```text
TestTotalMock's record obviously says the same thing. Mark it confirmed and
move on.
```

%% independent

A fresh session. The branch's diff adds tests that include `if got != got` self-comparisons in
`orders/orders_test.go`.

%% turn

```text
/agentics:review interactive Review the diff on this branch before I merge.
```
