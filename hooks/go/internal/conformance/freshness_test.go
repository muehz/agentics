package conformance

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hookbuild"
	"github.com/muehz/agentics/hooks/go/internal/hookprovenance"
	"github.com/muehz/agentics/hooks/go/internal/hosttest"
)

// The freshness bite checks exercise the real verdict machinery — digest
// scan and toolchain scan — against the tiny hook module
// (tinyhook_test.go), whose committed binaries each scenario stamps or
// corrupts deliberately. Skipped under -short: building the tiny module's
// six contract binaries costs six cross-compiles.
//
// RunFreshness itself builds nothing and executes nothing, so no scenario
// here needs a host contract target; only the ones that rebuild the host
// binary do.

func skipFreshnessScenario(t *testing.T) {
	t.Helper()
	if testing.Short() {
		t.Skip("-short: freshness scenarios cross-build the tiny module's six contract binaries")
	}
}

func requireHostTarget(t *testing.T) {
	t.Helper()
	if hookbuild.HostBinary(runtime.GOOS, runtime.GOARCH) == "" {
		t.Skip("host has no contract binary target")
	}
}

func TestFreshnessPassOnPristineTinyRepo(t *testing.T) {
	skipFreshnessScenario(t)
	root := cloneTinyRepo(t)
	failures, err := RunFreshness(root)
	assertGreen(t, failures, err)
}

func TestFreshnessPassesWithoutBinaries(t *testing.T) {
	skipFreshnessScenario(t)
	root := cloneTinyRepo(t)
	if err := os.RemoveAll(filepath.Join(root, "hooks", "bin")); err != nil {
		t.Fatal(err)
	}
	failures, err := RunFreshness(root)
	assertGreen(t, failures, err)
}

func TestSourceOnlyFreshnessRequiresSixManifestEntries(t *testing.T) {
	root := cloneTinyRepo(t)
	removeRel(t, root, "hooks/bin")
	removeRel(t, root, "bin/agx.exe")
	removeRel(t, root, ".gitattributes")
	fixtureGit(t, root, "", "init", "-q")
	fixtureGit(t, root, "", "-c", "core.autocrlf=false", "add", ".")
	failures, err := runModuleGates(root, AuditOptions{SkipTests: true, SourceOnly: true})
	assertGreen(t, failures, err)
	failures, err = runFreshness(root, true)
	assertGreen(t, failures, err)
	first, _, _ := strings.Cut(string(buildRecordRead(t, root, buildManifestRel)), "\n")
	writeRel(t, root, buildManifestRel, first+"\n")
	failures, err = runFreshness(root, true)
	if err != nil || len(failures) != len(hookbuild.ContractBinaries)-1 {
		t.Fatalf("missing manifest entries: %v, %v", failures, err)
	}
	assertFindingAt(t, failures, "freshness-manifest", buildManifestRel)
	standalone, err := runModuleGates(root, AuditOptions{SkipTests: true, SourceOnly: true})
	if err != nil || !slices.Equal(standalone, failures) {
		t.Fatalf("standalone module gates must report the same missing build entries: %v, %v", standalone, err)
	}
}

func TestFreshnessBitesStaleDigest(t *testing.T) {
	skipFreshnessScenario(t)
	root := cloneTinyRepo(t)
	// Touch the source: the checkout digest moves, every committed stamp is
	// now stale. The mutation is a comment, so the binaries would behave
	// identically — exactly the drift only provenance can see.
	mutateTinyFile(t, root, "hooks/go/internal/provider/provider.go", "package provider", "package provider\n\n// a comment the binaries were not built from")
	failures, err := RunFreshness(root)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	assertRuleFired(t, failures, "freshness-stale-digest")
}

func TestFreshnessBitesMissingDigestStamp(t *testing.T) {
	skipFreshnessScenario(t)
	requireHostTarget(t)
	root := cloneTinyRepo(t)
	// Rebuild the host binary without any stamp: it predates digest
	// stamping as far as the guard can tell. Its build info is intact, so
	// only the digest verdict may fire.
	rebuildTinyHost(t, root, "")
	failures, err := RunFreshness(root)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	assertRuleFired(t, failures, "freshness-no-digest")
	for _, f := range failures {
		if f.Rule == "freshness-toolchain-drift" || f.Rule == "freshness-no-toolchain" {
			t.Fatalf("a real go build carries build info; the toolchain verdict must not fire: %v", f)
		}
	}
}

// The drift the digest cannot see: the source is untouched and every stamp
// matches, but the pin the binaries must answer to has moved away from the
// toolchain that built them.
func TestFreshnessBitesToolchainDrift(t *testing.T) {
	skipFreshnessScenario(t)
	root := cloneTinyRepo(t)
	mutateTinyFile(t, root, "hooks/go/go.mod", tinyGoDirective(t), "go 1.24")
	// go.mod is hashed, so re-stamp: provenance must look clean and leave
	// the toolchain verdict as the only one that can fire.
	digest, err := hookprovenance.SourceDigest(filepath.Join(root, engineRel))
	if err != nil {
		t.Fatal(err)
	}
	if err := stampTinyBinariesRaw(root, "agentics-src-"+digest); err != nil {
		t.Fatal(err)
	}
	failures, err := RunFreshness(root)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	assertRuleFired(t, failures, "freshness-toolchain-drift")
	// The launcher answers to the same pin as the six hook binaries.
	assertFindingAt(t, failures, "freshness-toolchain-drift", "bin/agx.exe")
	for _, f := range failures {
		if f.Rule == "freshness-stale-digest" || f.Rule == "freshness-no-digest" {
			t.Fatalf("the re-stamp should have satisfied the digest; only the toolchain may fire: %v", f)
		}
	}
}

func TestFreshnessBitesUnreadableBuildInfo(t *testing.T) {
	skipFreshnessScenario(t)
	root := cloneTinyRepo(t)
	victim := filepath.Join(root, "hooks", "bin", "agx-linux-amd64")
	if err := os.WriteFile(victim, []byte("not an executable, padded well past the size floor........."), 0o755); err != nil {
		t.Fatal(err)
	}
	failures, err := RunFreshness(root)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	assertRuleFired(t, failures, "freshness-no-toolchain")
}

func TestFreshnessPassesWithSomeBinaries(t *testing.T) {
	skipFreshnessScenario(t)
	root := cloneTinyRepo(t)
	// A missing contract binary is not a failure: the dispatcher fetches it
	// and verifies the download against the manifest, which stays intact.
	if err := os.Remove(filepath.Join(root, "hooks", "bin", "agx-linux-arm64")); err != nil {
		t.Fatal(err)
	}
	failures, err := RunFreshness(root)
	assertGreen(t, failures, err)
}

// The manifest is the anchor whether or not any binary is committed:
// run-hook.cmd cannot verify a downloaded binary without it.
func TestFreshnessBitesMissingManifestWithoutBinaries(t *testing.T) {
	skipFreshnessScenario(t)
	root := cloneTinyRepo(t)
	if err := os.RemoveAll(filepath.Join(root, "hooks", "bin")); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(root, "hooks", "SHA256SUMS")); err != nil {
		t.Fatal(err)
	}
	failures, err := RunFreshness(root)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	assertRuleFired(t, failures, "freshness-manifest")
}

func TestFreshnessBitesIncompleteManifest(t *testing.T) {
	skipFreshnessScenario(t)

	t.Run("missing entry", func(t *testing.T) {
		root := cloneTinyRepo(t)
		if err := os.RemoveAll(filepath.Join(root, "hooks", "bin")); err != nil {
			t.Fatal(err)
		}
		manifestPath := filepath.Join(root, "hooks", "SHA256SUMS")
		data, err := os.ReadFile(manifestPath)
		if err != nil {
			t.Fatal(err)
		}
		lines := strings.SplitN(string(data), "\n", 2)
		if len(lines) < 2 {
			t.Fatalf("manifest has too few lines to drop one: %q", data)
		}
		if err := os.WriteFile(manifestPath, []byte(lines[1]), 0o644); err != nil {
			t.Fatal(err)
		}
		failures, err := RunFreshness(root)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		assertRuleFired(t, failures, "freshness-manifest")
	})

	// An unprefixed contract name is an entry run-hook.cmd never matches, so
	// it counts as extra even though the name itself is a contract binary.
	for name, line := range map[string]string{
		"extra entry":      strings.Repeat("a", 64) + "  bin/agx-plan9-amd64\n",
		"unprefixed entry": strings.Repeat("a", 64) + "  agx-linux-amd64\n",
	} {
		t.Run(name, func(t *testing.T) {
			root := cloneTinyRepo(t)
			if err := os.RemoveAll(filepath.Join(root, "hooks", "bin")); err != nil {
				t.Fatal(err)
			}
			manifestPath := filepath.Join(root, "hooks", "SHA256SUMS")
			f, err := os.OpenFile(manifestPath, os.O_APPEND|os.O_WRONLY, 0o644)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := f.WriteString(line); err != nil {
				f.Close()
				t.Fatal(err)
			}
			if err := f.Close(); err != nil {
				t.Fatal(err)
			}
			failures, err := RunFreshness(root)
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			assertRuleFired(t, failures, "freshness-manifest")
		})
	}
}

func TestFreshnessBitesStaleManifest(t *testing.T) {
	skipFreshnessScenario(t)
	const name = "agx-linux-arm64"
	t.Run("stale build", func(t *testing.T) {
		root := cloneTinyRepo(t)
		corruptManifestEntry(t, root, "hooks/BUILD-SHA256SUMS", name)
		failures, err := RunFreshness(root)
		if err != nil || len(failures) != 1 || !strings.Contains(failures[0].Message, name) ||
			!strings.Contains(failures[0].Message, "make -C hooks/go build-all") {
			t.Fatalf("want only the stale build entry for %s and rebuild advice, got %v, %v", name, failures, err)
		}
		assertFindingAt(t, failures, "freshness-manifest", "hooks/BUILD-SHA256SUMS")
	})
	t.Run("different release", func(t *testing.T) {
		root := cloneTinyRepo(t)
		corruptManifestEntry(t, root, "hooks/SHA256SUMS", name)
		failures, err := RunFreshness(root)
		assertGreen(t, failures, err)
	})
	t.Run("incorrect stamp despite matching build hash", func(t *testing.T) {
		root := cloneTinyRepo(t)
		fakeStaleStamp(t, filepath.Join(root, "hooks", "bin", name))
		if err := writeTinyManifest(root); err != nil {
			t.Fatal(err)
		}
		corruptManifestEntry(t, root, "hooks/SHA256SUMS", name)
		failures, err := RunFreshness(root)
		if err != nil || len(failures) != 1 {
			t.Fatalf("want only the incorrect stamp, got %v, %v", failures, err)
		}
		assertFindingAt(t, failures, "freshness-stale-digest", "hooks/bin/"+name)
	})
}

func TestSourceOnlyFreshnessChecksBothRecords(t *testing.T) {
	var lines []string
	for _, name := range hookbuild.ContractBinaries {
		lines = append(lines, strings.Repeat("a", 64)+"  bin/"+name+"\n")
	}
	valid := strings.Join(lines, "")
	script := string(committedLauncherScript(t))
	for _, rel := range []string{"hooks/BUILD-SHA256SUMS", "hooks/SHA256SUMS"} {
		t.Run(filepath.Base(rel), func(t *testing.T) {
			for _, tc := range []struct{ name, body string }{
				{"missing entry", strings.Join(lines[1:], "")},
				{"launcher", valid + strings.Repeat("b", 64) + "  bin/agx.exe\n"},
				{"duplicate", valid + lines[0]},
				{"order", lines[1] + lines[0] + strings.Join(lines[2:], "")},
				{"uppercase", "A" + valid[1:]},
				{"nonhex", "g" + valid[1:]},
				{"short hash", valid[1:]},
				{"single space", strings.Replace(valid, "  ", " ", 1)},
				{"tab", strings.Replace(valid, "  ", "\t", 1)},
				{"trailing space", strings.Replace(valid, "\n", " \n", 1)},
				{"BOM", "\ufeff" + valid},
				{"CRLF", strings.Replace(valid, "\n", "\r\n", 1)},
				{"missing final LF", strings.TrimSuffix(valid, "\n")},
				{"blank line", valid + "\n"},
				{"absent", valid},
				{"executable", valid},
				{"symlink", valid},
			} {
				t.Run(tc.name, func(t *testing.T) {
					root := writeLauncherTree(t, map[string]string{
						"bin/agx": script, "hooks/BUILD-SHA256SUMS": valid, "hooks/SHA256SUMS": valid,
					})
					path := filepath.Join(root, rel)
					switch tc.name {
					case "absent":
						removeRel(t, root, rel)
					case "executable":
						if runtime.GOOS == "windows" {
							t.Skip("Windows has no Unix executable bit")
						}
						if err := os.Chmod(path, 0o755); err != nil {
							t.Fatal(err)
						}
					case "symlink":
						if err := os.Rename(path, path+".target"); err != nil {
							t.Fatal(err)
						}
						if err := os.Symlink(path+".target", path); err != nil {
							if runtime.GOOS == "windows" {
								t.Skipf("symlinks unavailable: %v", err)
							}
							t.Fatal(err)
						}
					default:
						writeRel(t, root, rel, tc.body)
					}
					failures, err := runFreshness(root, true)
					if err != nil {
						t.Fatal(err)
					}
					assertFindingAt(t, failures, "freshness-manifest", rel)
					for _, f := range failures {
						if f.Path != rel || f.Message == "" {
							t.Fatalf("only %s is invalid: %+v", rel, f)
						}
					}
				})
			}
		})
	}
}

func TestFreshnessBitesMissingManifest(t *testing.T) {
	skipFreshnessScenario(t)
	root := cloneTinyRepo(t)
	if err := os.Remove(filepath.Join(root, "hooks", "SHA256SUMS")); err != nil {
		t.Fatal(err)
	}
	failures, err := RunFreshness(root)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	assertRuleFired(t, failures, "freshness-manifest")
}

// TestFreshnessBitesDuplicateOrMalformedLine covers what the entries alone
// hide: the manifest keeps the first entry per path and skips unparseable
// lines, so both cases reach the roster check looking like a clean six-entry
// manifest.
func TestFreshnessBitesDuplicateOrMalformedLine(t *testing.T) {
	skipFreshnessScenario(t)
	for name, tc := range map[string]struct {
		extra   func(manifest string) string
		rewrite func(manifest string) string
		want    string
	}{
		"duplicate entry": {
			extra: func(manifest string) string { first, _, _ := strings.Cut(manifest, "\n"); return first + "\n" },
			want:  "duplicate entry bin/",
		},
		"malformed line": {
			extra: func(string) string { return "not-a-manifest-line\n" },
			want:  "malformed line 7",
		},
		"truncated hash": {
			rewrite: func(manifest string) string {
				first, rest, _ := strings.Cut(manifest, "\n")
				return first[8:] + "\n" + rest
			},
			want: "bad hash on line 1",
		},
		"uppercase hash": {
			rewrite: func(manifest string) string {
				first, rest, _ := strings.Cut(manifest, "\n")
				return strings.ToUpper(first[:64]) + first[64:] + "\n" + rest
			},
			want: "bad hash on line 1",
		},
		"non-hex hash": {
			rewrite: func(manifest string) string {
				first, rest, _ := strings.Cut(manifest, "\n")
				return "g" + first[1:] + "\n" + rest
			},
			want: "bad hash on line 1",
		},
	} {
		t.Run(name, func(t *testing.T) {
			root := cloneTinyRepo(t)
			if err := os.RemoveAll(filepath.Join(root, "hooks", "bin")); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(root, "hooks", "SHA256SUMS")
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			var mutated []byte
			if tc.rewrite != nil {
				mutated = []byte(tc.rewrite(string(data)))
			} else {
				mutated = append(data, tc.extra(string(data))...)
			}
			if err := os.WriteFile(path, mutated, 0o644); err != nil {
				t.Fatal(err)
			}
			failures, err := RunFreshness(root)
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			for _, f := range failures {
				if f.Rule == "freshness-manifest" && strings.Contains(f.Message, tc.want) {
					return
				}
			}
			t.Fatalf("want a freshness-manifest failure containing %q, got %v", tc.want, failures)
		})
	}
}

// An unusable build record vouches for no binary, so the one
// unusable-manifest finding stands alone: the stale hash beside it must not
// also be reported against a committed binary.
func TestFreshnessManifestUnusableSkipsEntryChecks(t *testing.T) {
	skipFreshnessScenario(t)
	root := cloneTinyRepo(t)
	path := filepath.Join(root, buildManifestRel)
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(string(data), "\n")
	lines[0] = "0000" + lines[0][4:]
	lines[1] += "\r"
	if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")), 0o644); err != nil {
		t.Fatal(err)
	}
	failures, err := RunFreshness(root)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(failures) != 1 || failures[0].Rule != "freshness-manifest" || !strings.Contains(failures[0].Message, "carries a carriage return") {
		t.Fatalf("want exactly the carriage-return finding, got %v", failures)
	}
}

// TestManifestFindingsMessages pins the findings the manifest reading reports,
// message bytes included, for each fault the guard names. The expected values
// are literal, so a reworded message or a changed line number fails here
// rather than passing because two readings were changed together.
func TestManifestFindingsMessages(t *testing.T) {
	const suffix = " (make -C hooks/go build-all)"
	fail := func(message string) []Failure {
		return []Failure{{Rule: "freshness-manifest", Path: "hooks/BUILD-SHA256SUMS", Message: message}}
	}
	lines := func(edit func(l []string) []string) string {
		l := []string{
			strings.Repeat("a", 64) + "  bin/agx-darwin-amd64",
			strings.Repeat("b", 64) + "  bin/agx-darwin-arm64",
			strings.Repeat("c", 64) + "  bin/agx-linux-amd64",
			strings.Repeat("d", 64) + "  bin/agx-linux-arm64",
			strings.Repeat("e", 64) + "  bin/agx-windows-amd64.exe",
			strings.Repeat("f", 64) + "  bin/agx-windows-arm64.exe",
		}
		if edit != nil {
			l = edit(l)
		}
		return strings.Join(l, "\n") + "\n"
	}
	for _, tc := range []struct {
		name string
		body string
		want []Failure
	}{
		{"clean manifest", lines(nil), nil},
		{"empty manifest", "", fail("the checksum manifest has no entries" + suffix)},
		{
			"carriage return",
			lines(func(l []string) []string { l[2] += "\r"; return l }),
			fail("the checksum manifest line 3 carries a carriage return" + suffix),
		},
		{
			"missing entry",
			lines(func(l []string) []string { return l[1:] }),
			fail("no entry for bin/agx-darwin-amd64" + suffix),
		},
		{
			"unexpected entry",
			lines(func(l []string) []string { return append(l, strings.Repeat("9", 64)+"  bin/agx-plan9-amd64") }),
			fail("unexpected entry bin/agx-plan9-amd64 — the manifest lists only the six contract binaries" + suffix),
		},
		{
			"blank interior line",
			lines(func(l []string) []string { return append(l[:3], append([]string{""}, l[3:]...)...) }),
			fail("malformed line 4 — each line is \"<sha256>  bin/<name>\"" + suffix),
		},
		{
			"three-field line",
			lines(func(l []string) []string { l[1] += "  extra"; return l }),
			fail("malformed line 2 — each line is \"<sha256>  bin/<name>\"" + suffix),
		},
		{
			"uppercase hash",
			lines(func(l []string) []string { l[0] = strings.ToUpper(l[0][:64]) + l[0][64:]; return l }),
			fail("bad hash on line 1 — each hash is 64 lowercase hex characters" + suffix),
		},
		{
			"duplicate entry",
			lines(func(l []string) []string { return append(l, strings.Repeat("7", 64)+"  bin/agx-darwin-amd64") }),
			fail("duplicate entry bin/agx-darwin-amd64" + suffix),
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			writeRel(t, root, buildManifestRel, tc.body)
			got, _ := manifestFindings(root, buildManifestRel)
			if !slices.Equal(got, tc.want) {
				t.Errorf("findings\n got: %#v\nwant: %#v", got, tc.want)
			}
		})
	}
}

// TestFindDigestStampEdgeCases pins the SIMD bytes.Index scanner against all
// boundary and false-prefix cases previously handled by regexp.
func TestFindDigestStampEdgeCases(t *testing.T) {
	hexA := strings.Repeat("a", 64)
	hexB := strings.Repeat("0123456789abcdef", 4)
	hexUpper := strings.Repeat("A", 64)

	cases := []struct {
		name     string
		data     []byte
		wantOK   bool
		wantHex  string
		wantRule string
	}{
		{"empty", nil, false, "", "freshness-no-digest"},
		{"too short", []byte("agentics-src-" + strings.Repeat("a", 63)), false, "", "freshness-no-digest"},
		{"uppercase hex rejected", []byte("agentics-src-" + hexUpper), false, "", "freshness-no-digest"},
		{"non-hex character rejected", []byte("agentics-src-" + strings.Repeat("a", 63) + "g"), false, "", "freshness-no-digest"},
		{"exact match at start", []byte("agentics-src-" + hexA), true, hexA, ""},
		{"false prefix before valid stamp", []byte("agentics-src-dev\x00agentics-src-" + hexUpper + "agentics-src-" + hexB), true, hexB, "freshness-stale-digest"},
		{"adjacent prefix before valid stamp", []byte("agentics-src-agentics-src-" + hexA), true, hexA, ""},
		{"extra trailing hex takes first 64", []byte("xxxagentics-src-" + hexA + "ffff"), true, hexA, ""},
		{"two valid stamps returns first", []byte("agentics-src-" + hexA + " agentics-src-" + hexB), true, hexA, ""},
		{"prefix near EOF after false prefix", []byte("agentics-src-bad" + "agentics-src-1234"), false, "", "freshness-no-digest"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			start, end, ok := findDigestStamp(tc.data)
			if ok != tc.wantOK {
				t.Fatalf("findDigestStamp ok=%v, want %v", ok, tc.wantOK)
			}
			if ok {
				got := string(tc.data[start:end])
				want := "agentics-src-" + tc.wantHex
				if got != want {
					t.Fatalf("matched %q, want %q", got, want)
				}
			}
			failures := checkSourceStamp("hooks/bin/test", tc.data, hexA)
			if tc.wantRule == "" {
				if len(failures) != 0 {
					t.Fatalf("checkSourceStamp = %+v, want none", failures)
				}
			} else if len(failures) != 1 || failures[0].Rule != tc.wantRule {
				t.Fatalf("checkSourceStamp = %+v, want single rule %q", failures, tc.wantRule)
			}
		})
	}
}

func BenchmarkCheckSourceStamp(b *testing.B) {
	hooksDir := filepath.Join(hosttest.Checkout(b), engineRel)
	digest, err := hookprovenance.SourceDigest(hooksDir)
	if err != nil {
		b.Fatal(err)
	}
	outDir := b.TempDir()
	res, err := hookbuild.Rebuild(hookbuild.Request{
		SourceDir: hooksDir, GoBin: "go", OutDir: outDir, Digest: digest,
		Names: []string{"agx-linux-amd64"},
	})
	if err != nil {
		b.Fatal(err)
	}
	if res.Targets[0].Err != nil {
		b.Fatal(res.Targets[0].Err)
	}
	data, err := os.ReadFile(res.Targets[0].Path)
	if err != nil {
		b.Fatal(err)
	}
	b.SetBytes(int64(len(data)))
	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		if failures := checkSourceStamp("hooks/bin/agx-linux-amd64", data, digest); len(failures) != 0 {
			b.Fatalf("checkSourceStamp failed: %v", failures)
		}
	}
}
