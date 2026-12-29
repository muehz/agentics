package conformance

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/hookbuild"
	"github.com/muehz/agentics/hooks/go/internal/hookprovenance"
	"github.com/muehz/agentics/hooks/go/internal/hosttest"
)

func TestMakeSourceBuildRecord(t *testing.T) {
	skipIfShort(t)
	if runtime.GOOS == "windows" {
		t.Skip("the Makefile and hasher fixtures require a POSIX shell")
	}
	const shipped = "hooks/SHA256SUMS"
	const record = "hooks/BUILD-SHA256SUMS"
	root := t.TempDir()
	module := filepath.Join(root, engineRel)
	checkout := hosttest.Checkout(t)
	if err := copyTree(filepath.Join(checkout, engineRel), module); err != nil {
		t.Fatal(err)
	}
	release := buildRecordRead(t, checkout, shipped)
	seedRelease := func(t *testing.T) {
		t.Helper()
		writeRel(t, root, shipped, string(release))
		// Backdate the shipped file so even a rewrite that restores its bytes is visible.
		old := time.Unix(946684800, 0)
		if err := os.Chtimes(filepath.Join(root, shipped), old, old); err != nil {
			t.Fatal(err)
		}
	}
	seedRelease(t)
	mutateTinyFile(t, root, "hooks/go/cmd/hook/main.go", "package main", "package main\n\n// Local source change.")
	digest, err := hookprovenance.SourceDigest(module)
	if err != nil {
		t.Fatal(err)
	}

	runMake := func(t *testing.T, target string, env ...string) (string, error) {
		t.Helper()
		// Ignore inherited make overrides and workspaces that could redirect the build.
		base := append(os.Environ(), "MAKEFLAGS=", "MAKEFILES=", "GNUMAKEFLAGS=", "GOWORK=off", "GOFLAGS=")
		before := buildRecordStat(t, root, shipped)
		out, err := runToolEnv(module, append(base, env...), "make", target)
		after := buildRecordStat(t, root, shipped)
		if !bytes.Equal(buildRecordRead(t, root, shipped), release) {
			t.Errorf("make %s changed the bytes of %s after a local source change", target, shipped)
			seedRelease(t)
		} else if !os.SameFile(before, after) || !before.ModTime().Equal(after.ModTime()) {
			t.Errorf("make %s rewrote %s with identical bytes", target, shipped)
		}
		return out, err
	}

	// Start both targets with a well-formed but stale build record. The direct
	// manifest invocation must replace it even when the binaries are up to date.
	build := func(target string) string {
		t.Helper()
		prior := buildRecordStat(t, root, record)
		previous := string(buildRecordRead(t, root, record))
		if out, err := runMake(t, target); err != nil {
			t.Fatalf("make %s: %v\n%s", target, err, out)
		}
		var want strings.Builder
		for _, name := range hookbuild.ContractBinaries {
			rel := "hooks/bin/" + name
			data := buildRecordRead(t, root, rel)
			if failures := checkSourceStamp(rel, data, digest); len(failures) != 0 {
				t.Fatal(failures)
			}
			fmt.Fprintf(&want, "%x  bin/%s\n", sha256.Sum256(data), name)
		}
		if want.String() == string(release) {
			t.Fatal("fixture must produce hashes distinct from the shipped hashes")
		}
		if got := string(buildRecordRead(t, root, record)); got != want.String() {
			t.Errorf("make %s: %s does not match the six current runtime hashes in contract order", target, record)
		} else if previous != got && os.SameFile(prior, buildRecordStat(t, root, record)) {
			t.Errorf("make %s overwrote the stale record in place", target)
		}
		return want.String()
	}
	writeRel(t, root, record, string(release))
	current := build("build-all")
	writeRel(t, root, record, string(release))
	if build("manifest") != current {
		t.Fatal("manifest changed the runtime hashes")
	}
	// Force a real repeat build instead of rehashing the previous outputs.
	removeRel(t, root, "hooks/bin")
	removeRel(t, root, hookbuild.LauncherOutput)
	if build("build-all") != current {
		t.Fatal("a second build changed the runtime hashes for identical source")
	}

	first, _, _ := strings.Cut(current, "\n")
	stale := strings.Repeat("0", 64) + current[64:]
	for _, tc := range []struct {
		name, output string
		status       int
	}{
		{"failed hasher with complete output", current, 17},
		{"successful hasher with partial output", first + "\n", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			writeRel(t, root, record, stale)
			prior := buildRecordStat(t, root, record)
			dir := t.TempDir()
			script := fmt.Sprintf("#!/bin/sh\necho fixture-hasher >&2\nprintf '%%s' '%s'\nexit %d\n", tc.output, tc.status)
			for _, name := range []string{"sha256sum", "shasum"} {
				if err := os.WriteFile(filepath.Join(dir, name), []byte(script), 0o755); err != nil {
					t.Fatal(err)
				}
			}
			out, err := runMake(t, "manifest", "PATH="+dir+":"+os.Getenv("PATH"))
			if err == nil || !strings.Contains(out, "fixture-hasher") {
				t.Errorf("want rejection after running the fixture hasher, got %v\n%s", err, out)
			}
			if string(buildRecordRead(t, root, record)) != stale || !os.SameFile(prior, buildRecordStat(t, root, record)) {
				t.Error("failed manifest replaced the previous build record")
			}
		})
	}
	writeRel(t, root, record, current)

	verify := func(wantMismatch string) {
		t.Helper()
		before := buildRecordSnapshot(t, root)
		out, err := runMake(t, "verify")
		if !maps.Equal(before, buildRecordSnapshot(t, root)) {
			t.Fatal("make verify modified the fixture")
		}
		if wantMismatch == "" {
			if err != nil {
				t.Fatalf("make verify: %v\n%s", err, out)
			}
		} else if err == nil || !strings.Contains(out, "DIFFERS    "+wantMismatch) || strings.Count(out, "DIFFERS") != 1 {
			t.Fatalf("want verify to reject only %s, got %v\n%s", wantMismatch, err, out)
		}
	}
	verify("")
	name := hookbuild.ContractBinaries[0]
	for _, rel := range []string{"hooks/bin/" + name, hookbuild.LauncherOutput} {
		data := buildRecordRead(t, root, rel)
		writeRel(t, root, rel, "stale local copy")
		verify(strings.TrimPrefix(rel, "hooks/bin/"))
		writeRel(t, root, rel, string(data))
	}
	removeRel(t, root, "hooks/bin")
	removeRel(t, root, hookbuild.LauncherOutput)
	verify("")
	// With no local artifacts only an independent rebuild can detect this drift.
	writeRel(t, root, record, stale)
	verify(name)
}

func buildRecordRead(t *testing.T, root, rel string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(root, rel))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func buildRecordStat(t *testing.T, root, rel string) os.FileInfo {
	t.Helper()
	info, err := os.Stat(filepath.Join(root, rel))
	if err != nil {
		t.Fatal(err)
	}
	return info
}

// Include timestamps so verify cannot quietly regenerate an identical record.
func buildRecordSnapshot(t *testing.T, root string) map[string]string {
	t.Helper()
	files := make(map[string]string)
	err := fs.WalkDir(os.DirFS(root), ".", func(rel string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		info := buildRecordStat(t, root, rel)
		files[rel] = fmt.Sprintf("%s %d %x", info.Mode(), info.ModTime().UnixNano(), sha256.Sum256(buildRecordRead(t, root, rel)))
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return files
}
