package conformance

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hookbuild"
)

// TestAuditFailureJSON pins the keys of the audit result the TypeScript
// conformance reads: a failure marshals to exactly rule, path, and message, and
// an area with no findings still marshals an empty failures array, not null.
func TestAuditFailureJSON(t *testing.T) {
	area := AuditArea{Name: "schema", Failures: []Failure{{Rule: "r", Path: "p", Message: "m"}}}
	encoded, err := json.Marshal(area)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var decoded struct {
		Failures []map[string]any `json:"failures"`
	}
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatalf("unmarshal %s: %v", encoded, err)
	}
	if len(decoded.Failures) != 1 {
		t.Fatalf("failures = %v, want one entry in %s", decoded.Failures, encoded)
	}
	want := map[string]any{"rule": "r", "path": "p", "message": "m"}
	if !reflect.DeepEqual(decoded.Failures[0], want) {
		t.Fatalf("failure keys = %v, want exactly %v", decoded.Failures[0], want)
	}

	empty, err := json.Marshal(AuditArea{Name: "ascii", Failures: []Failure{}})
	if err != nil {
		t.Fatalf("marshal empty area: %v", err)
	}
	if !strings.Contains(string(empty), `"failures":[]`) {
		t.Fatalf("empty area = %s, want \"failures\":[]", empty)
	}
}

// auditFailures runs Audit with default options and flattens the areas'
// failures in area order, the shape the composition tests read.
func auditFailures(t *testing.T, root string) []Failure {
	t.Helper()
	result, err := Audit(root, AuditOptions{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	var failures []Failure
	for _, area := range result.Areas {
		failures = append(failures, area.Failures...)
	}
	return failures
}

func TestAuditComposesEveryHookAreaAndPropagatesFailures(t *testing.T) {
	want := []string{"ascii", "schema", "module", "freshness"}
	var got []string
	for _, area := range hookAreas {
		got = append(got, area.name)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("hook area roster = %v, want %v", got, want)
	}

	original := hookAreas
	t.Cleanup(func() { hookAreas = original })
	hookAreas = nil
	received := map[string]AuditOptions{}
	for _, name := range want {
		name := name
		hookAreas = append(hookAreas, hookArea{name: name, run: func(_ string, options AuditOptions) ([]Failure, error) {
			received[name] = options
			return []Failure{{Rule: "injected-" + name}}, nil
		}})
	}

	result, err := Audit(t.TempDir(), AuditOptions{SkipTests: true})
	if err != nil {
		t.Fatalf("Audit returned an error: %v", err)
	}
	var failures []Failure
	for _, area := range result.Areas {
		failures = append(failures, area.Failures...)
	}
	for _, name := range want {
		if !received[name].SkipTests {
			t.Errorf("injected %q area did not receive the audit options: %+v", name, received[name])
		}
	}
	if len(failures) != len(want) {
		t.Fatalf("Audit returned %d injected failures, want %d: %v", len(failures), len(want), failures)
	}
	for i, name := range want {
		if failures[i].Rule != "injected-"+name {
			t.Errorf("failure %d = %q, want %q", i, failures[i].Rule, "injected-"+name)
		}
	}
}

// TestAuditDedupesRebuildFindingsBehindStaleDigest is the #572 scenario: a
// stale embedded source digest makes RunFreshness report
// freshness-stale-digest AND makes RunModuleGates's rebuild comparison fail
// for the identical reason, once per contract binary (module-rebuild-mismatch
// and module-rebuild-manifest). That is up to 12 findings for one cause a
// maintainer can only fix one way (make -C hooks/go build-all). Audit must
// report the root cause once and drop the redundant rebuild findings it
// causes.
func TestAuditDedupesRebuildFindingsBehindStaleDigest(t *testing.T) {
	skipIfShort(t)
	root := cloneTinyRepo(t)
	// Touch the source without rebuilding: the checkout digest moves, but
	// every committed binary — and the manifest recorded for it — still
	// answers for the OLD digest. The mutation is a comment, so this is not
	// a real behavior change, only the drift only provenance can see.
	mutateTinyFile(t, root, "hooks/go/internal/provider/provider.go", "package provider", "package provider\n\n// a comment the binaries were not built from")

	result, err := Audit(root, AuditOptions{})
	if err != nil {
		t.Fatal(err)
	}
	failures := collectAreaFailures(result.Areas)
	assertRuleFired(t, failures, "freshness-stale-digest")
	for _, f := range failures {
		if f.Rule == "module-rebuild-mismatch" || f.Rule == "module-rebuild-manifest" {
			t.Fatalf("a stale source digest already explains every rebuild finding; Audit must not also report %v", f)
		}
	}
	name := hookbuild.ContractBinaries[0]
	want, _ := tinyBuildManifest(t, root).Hash("bin/" + name)
	if m := result.Mismatch; m == nil || m.Asset != name || m.Expected != want || !isLowerHex64([]byte(m.Observed)) || m.Observed == want {
		t.Fatalf("lost first pinned mismatch after deduplication: %+v", m)
	}
}

func TestAuditPreservesPinnedComparisonOnGofmtError(t *testing.T) {
	skipIfShort(t)
	root := cloneTinyRepo(t)
	writeRel(t, root, "hooks/go/internal/provider/invalid_fixture_test.go", "package provider\nfunc broken(\n")
	audit := func() AuditResult {
		t.Helper()
		result, err := Audit(root, AuditOptions{SkipTests: true})
		if err == nil || !strings.Contains(err.Error(), "gofmt -l failed") || !strings.Contains(err.Error(), "invalid_fixture_test.go") ||
			result.Areas[2].Error == nil || *result.Areas[2].Error != err.Error() ||
			result.Areas[3].Error == nil || *result.Areas[3].Error != notRunPriorError {
			t.Fatalf("expected gofmt error with freshness skipped, got %+v, %v", result, err)
		}
		return result
	}
	if result := audit(); result.Mismatch != nil || len(result.Areas[2].Failures) != 0 {
		t.Fatalf("gofmt error alone yielded findings: %+v", result)
	}
	name := hookbuild.ContractBinaries[1]
	// A local byte mismatch belongs to the later gates that the original
	// gofmt error short-circuits. Only the pinned comparison survives.
	writeRel(t, root, "hooks/bin/"+name, "unrelated local bytes")
	corruptManifestEntry(t, root, buildManifestRel, name)
	result := audit()
	assertFindingAt(t, result.Areas[2].Failures, "module-rebuild-manifest", buildManifestRel)
	if len(result.Areas[2].Failures) != 1 {
		t.Fatalf("unexpected later diagnostics after gofmt error: %+v", result.Areas[2].Failures)
	}
	if result.Mismatch == nil || result.Mismatch.Asset != name {
		t.Fatalf("lost comparison on gofmt error: %+v", result)
	}
	mutateTinyFile(t, root, buildManifestRel, "  bin/", " bin/")
	if result := audit(); result.Mismatch != nil {
		t.Fatalf("malformed record qualified after gofmt error: %+v", result.Mismatch)
	}
}

func TestAuditMalformedBuildRecordCannotProveMismatch(t *testing.T) {
	skipIfShort(t)
	root := cloneTinyRepo(t)
	corruptManifestEntry(t, root, buildManifestRel, hookbuild.ContractBinaries[0])
	mutateTinyFile(t, root, buildManifestRel, "  bin/", " bin/")
	result, err := Audit(root, AuditOptions{SkipTests: true})
	if err != nil {
		t.Fatal(err)
	}
	assertRuleFired(t, result.Areas[2].Failures, "module-rebuild-manifest")
	assertFindingAt(t, result.Areas[3].Failures, "freshness-manifest", buildManifestRel)
	if result.Mismatch != nil {
		t.Fatalf("malformed build record supplied a comparison: %+v", result.Mismatch)
	}
}

// TestAuditKeepsRebuildMismatchWithFreshDigest is the negative case for the
// dedup filter: a genuine byte mismatch with no stale digest involved (the
// checkout is untouched; only the committed binary was tampered with, not
// rebuilt from it) must still be reported. The filter only fires alongside
// freshness-stale-digest, never unconditionally.
func TestAuditKeepsRebuildMismatchWithFreshDigest(t *testing.T) {
	skipIfShort(t)
	root := cloneTinyRepo(t)
	// Tamper the committed bytes directly: nothing rebuilt this binary, so
	// the source digest stays fresh and RunFreshness's digest verdict must
	// not fire. Appending a byte (rather than flipping one in place) leaves
	// every header, section table, and embedded stamp exactly where the
	// machine-format, toolchain, and digest checks expect to find them.
	victim := filepath.Join(root, "hooks", "bin", "agx-linux-amd64")
	data, err := os.ReadFile(victim)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(victim, append(data, 0x00), 0o755); err != nil {
		t.Fatal(err)
	}

	failures := auditFailures(t, root)
	for _, f := range failures {
		if f.Rule == "freshness-stale-digest" {
			t.Fatalf("tampering committed bytes directly must not move the source digest: %v", f)
		}
	}
	assertRuleFired(t, failures, "module-rebuild-mismatch")
}

// TestAuditKeepsOtherBinariesRebuildFindingsWhenOnlyOneIsStale is the mixed
// scenario the per-Path filter exists for: one committed binary's embedded
// digest is stale, and a DIFFERENT committed binary was genuinely tampered
// while its own digest stays fresh. A rule-only filter (drop every
// module-rebuild-mismatch/-manifest as soon as ANY freshness-stale-digest
// fires) would hide the second binary's tamper — and `make build-all` would
// then silently overwrite the only evidence of it. The stale digest is
// forged directly in the committed binary's embedded stamp bytes (same
// length in place, so the file otherwise decodes exactly as it did): moving
// the real source digest would stale EVERY binary identically, since one
// digest covers the whole module, and could never exercise "only one is
// stale".
func TestAuditKeepsOtherBinariesRebuildFindingsWhenOnlyOneIsStale(t *testing.T) {
	skipIfShort(t)
	root := cloneTinyRepo(t)
	const staleBinary = "agx-darwin-arm64"
	const tamperedBinary = "agx-linux-amd64"

	fakeStaleStamp(t, filepath.Join(root, "hooks", "bin", staleBinary))

	// tamperedBinary: genuinely different bytes with a FRESH digest (its
	// stamp, and the source, are untouched), plus its own manifest entry
	// corrupted independently — this binary's findings have nothing to do
	// with the OTHER binary's stale digest and must survive the filter.
	victim := filepath.Join(root, "hooks", "bin", tamperedBinary)
	data, err := os.ReadFile(victim)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(victim, append(data, 0x00), 0o755); err != nil {
		t.Fatal(err)
	}
	corruptManifestEntry(t, root, "hooks/BUILD-SHA256SUMS", tamperedBinary)

	failures := auditFailures(t, root)

	assertRuleFired(t, failures, "freshness-stale-digest")
	assertRuleFired(t, failures, "module-rebuild-manifest")
	var sawTamperedMismatch bool
	for _, f := range failures {
		if f.Rule != "module-rebuild-mismatch" {
			continue
		}
		switch f.Path {
		case "hooks/bin/" + staleBinary:
			t.Fatalf("%s's own rebuild mismatch is explained by its own stale digest and must be dropped: %v", staleBinary, f)
		case "hooks/bin/" + tamperedBinary:
			sawTamperedMismatch = true
		}
	}
	if !sawTamperedMismatch {
		t.Fatalf("%s's rebuild mismatch is not explained by %s's stale digest and must survive: %v", tamperedBinary, staleBinary, failures)
	}
}

// fakeStaleStamp overwrites a committed binary's embedded agentics-src-<digest>
// stamp with a same-length bogus value, in place. This forges "this one
// binary's digest is stale" without moving the real source digest, which
// would stale every committed binary identically.
func fakeStaleStamp(t *testing.T, path string) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	start, end, ok := findDigestStamp(data)
	if !ok {
		t.Fatalf("no source-digest stamp found in %s", path)
	}
	fake := []byte("agentics-src-" + strings.Repeat("f", 64))
	if len(fake) != end-start {
		t.Fatalf("forged stamp length %d != matched stamp length %d", len(fake), end-start)
	}
	copy(data[start:end], fake)
	if err := os.WriteFile(path, data, 0o755); err != nil {
		t.Fatal(err)
	}
}

// corruptManifestEntry rewrites name's recorded hash in the cloned repo's
// chosen record to a value that matches neither the local binary nor
// a fresh rebuild, independent of any byte tamper on the committed binary
// itself.
func corruptManifestEntry(t *testing.T, root, rel, name string) {
	t.Helper()
	path := filepath.Join(root, filepath.FromSlash(rel))
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimRight(string(data), "\n"), "\n")
	found := false
	for i, line := range lines {
		if strings.HasSuffix(line, "bin/"+name) {
			lines[i] = strings.Repeat("e", 64) + "  bin/" + name
			found = true
		}
	}
	if !found {
		t.Fatalf("%s has no entry for bin/%s", rel, name)
	}
	if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
}

// TestDedupeStaleRebuildFiltersOnlyExplainedFindings unit-tests the filter
// directly against synthetic findings, pinning the per-Path semantics the
// end-to-end scenarios above exercise through the real checks.
func TestDedupeStaleRebuildFiltersOnlyExplainedFindings(t *testing.T) {
	binaries := []string{"a", "b"}
	cases := []struct {
		name string
		in   []Failure
		want []Failure
	}{
		{
			name: "no stale digest keeps every rebuild finding",
			in: []Failure{
				{Rule: "module-rebuild-mismatch", Path: "hooks/bin/a"},
				{Rule: "module-rebuild-manifest", Path: "hooks/BUILD-SHA256SUMS"},
			},
			want: []Failure{
				{Rule: "module-rebuild-mismatch", Path: "hooks/bin/a"},
				{Rule: "module-rebuild-manifest", Path: "hooks/BUILD-SHA256SUMS"},
			},
		},
		{
			name: "one binary stale drops only that binary's mismatch, keeps the other's and the manifest finding",
			in: []Failure{
				{Rule: "freshness-stale-digest", Path: "hooks/bin/a"},
				{Rule: "module-rebuild-mismatch", Path: "hooks/bin/a"},
				{Rule: "module-rebuild-mismatch", Path: "hooks/bin/b"},
				{Rule: "module-rebuild-manifest", Path: "hooks/BUILD-SHA256SUMS"},
			},
			want: []Failure{
				{Rule: "freshness-stale-digest", Path: "hooks/bin/a"},
				{Rule: "module-rebuild-mismatch", Path: "hooks/bin/b"},
				{Rule: "module-rebuild-manifest", Path: "hooks/BUILD-SHA256SUMS"},
			},
		},
		{
			name: "every binary stale drops both rebuild rules",
			in: []Failure{
				{Rule: "freshness-stale-digest", Path: "hooks/bin/a"},
				{Rule: "freshness-stale-digest", Path: "hooks/bin/b"},
				{Rule: "module-rebuild-mismatch", Path: "hooks/bin/a"},
				{Rule: "module-rebuild-mismatch", Path: "hooks/bin/b"},
				{Rule: "module-rebuild-manifest", Path: "hooks/BUILD-SHA256SUMS"},
			},
			want: []Failure{
				{Rule: "freshness-stale-digest", Path: "hooks/bin/a"},
				{Rule: "freshness-stale-digest", Path: "hooks/bin/b"},
			},
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := dedupeStaleRebuild(c.in, binaries)
			if !reflect.DeepEqual(got, c.want) {
				t.Fatalf("dedupeStaleRebuild = %v, want %v", got, c.want)
			}
		})
	}
}

// TestAuditDefaultOperationalErrorShortCircuit verifies that concurrent
// auditDefault preserves exact prior-operational-error short-circuiting for
// ascii, schema, module, and SourceOnly tracked-native pre-gate failures.
func TestAuditDefaultOperationalErrorShortCircuit(t *testing.T) {
	t.Run("ascii error short-circuits remaining areas", func(t *testing.T) {
		res, err := Audit(t.TempDir(), AuditOptions{SkipTests: true})
		if err == nil {
			t.Fatal("expected error for missing dispatcher")
		}
		if len(res.Areas) != 4 || res.Areas[0].Error == nil {
			t.Fatalf("unexpected result: %+v", res)
		}
		for i := 1; i < 4; i++ {
			if res.Areas[i].Error == nil || *res.Areas[i].Error != notRunPriorError || len(res.Areas[i].Failures) != 0 {
				t.Fatalf("area %d = %+v, want %q with empty failures", i, res.Areas[i], notRunPriorError)
			}
		}
	})

	t.Run("schema operational error short-circuits module and freshness", func(t *testing.T) {
		root := t.TempDir()
		writeRel(t, root, "hooks/run-hook.cmd", "@echo off\nexit /b 0\n")
		// A directory where RunSchema expects a file forces an operational I/O error.
		if err := os.MkdirAll(filepath.Join(root, "hooks", "hooks.claude.json"), 0o755); err != nil {
			t.Fatal(err)
		}
		res, err := Audit(root, AuditOptions{SkipTests: true})
		if err == nil {
			t.Fatal("expected schema operational error")
		}
		if res.Areas[0].Error != nil || res.Areas[1].Error == nil {
			t.Fatalf("unexpected ascii/schema errors: %+v", res.Areas)
		}
		for i := 2; i < 4; i++ {
			if res.Areas[i].Error == nil || *res.Areas[i].Error != notRunPriorError {
				t.Fatalf("area %d = %+v, want %q", i, res.Areas[i], notRunPriorError)
			}
		}
	})

	t.Run("source-only tracked-native pre-gate blocks module tools", func(t *testing.T) {
		root := t.TempDir()
		writeRel(t, root, "hooks/run-hook.cmd", "@echo off\nexit /b 0\n")
		writeRel(t, root, "bin/agx", string(committedLauncherScript(t)))
		writeRel(t, root, "hooks/SHA256SUMS", "")
		// Stage an ELF executable in the Git index; hooks/go is intentionally absent.
		elf := make([]byte, 64)
		copy(elf, "\x7fELF")
		elf[4], elf[5], elf[6] = 2, 1, 1
		elf[16] = 2
		elf[18] = 0x3e
		elf[20] = 1
		elf[52] = 64
		if err := os.WriteFile(filepath.Join(root, "native.bin"), elf, 0o644); err != nil {
			t.Fatal(err)
		}
		fixtureGit(t, root, "", "init", "-q")
		fixtureGit(t, root, "", "-c", "core.autocrlf=false", "add", ".")

		res, err := Audit(root, AuditOptions{SkipTests: true, SourceOnly: true})
		if err != nil {
			t.Fatalf("tracked-native finding must stop module gates without erroring on missing hooks/go: %v", err)
		}
		assertFindingAt(t, res.Areas[2].Failures, "tracked-native-executable", "native.bin")
		// Freshness still ran cleanly after the tracked-native finding.
		if res.Areas[3].Error != nil {
			t.Fatalf("freshness area errored: %+v", res.Areas[3])
		}
	})
}
