package conformance

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/hookbuild"
	"github.com/muehz/agentics/hooks/go/internal/hookprovenance"
	"github.com/muehz/agentics/hooks/go/internal/hosttest"
)

func TestMakeBuildAllWithEqualTimestamps(t *testing.T) {
	skipIfShort(t)
	if runtime.GOOS == "windows" {
		t.Skip("the Makefile requires a POSIX shell")
	}
	root := t.TempDir()
	module := filepath.Join(root, engineRel)
	if err := copyTree(filepath.Join(hosttest.Checkout(t), engineRel), module); err != nil {
		t.Fatal(err)
	}
	outputs := []string{hookbuild.LauncherOutput}
	for _, name := range hookbuild.ContractBinaries {
		outputs = append(outputs, "hooks/bin/"+name)
	}
	build := func() string {
		t.Helper()
		env := append(os.Environ(), "MAKEFLAGS=", "MAKEFILES=", "GNUMAKEFLAGS=", "GOWORK=off", "GOFLAGS=")
		if out, err := runToolEnv(module, env, "make", "build-all"); err != nil {
			t.Fatalf("make build-all: %v\n%s", err, out)
		}
		digest, err := hookprovenance.SourceDigest(module)
		if err != nil {
			t.Fatal(err)
		}
		for _, rel := range outputs {
			if failures := checkSourceStamp(rel, buildRecordRead(t, root, rel), digest); len(failures) != 0 {
				t.Errorf("%s: %s", rel, failures[0].Message)
			}
		}
		return digest
	}
	before := build()
	mutateTinyFile(t, root, "hooks/go/cmd/hook/main.go", "package main", "package main\n\n// Changed after the first build.")

	// Reproduce the timestamp tie even on filesystems with subsecond precision.
	sources, err := hookprovenance.SourceFiles(module)
	if err != nil {
		t.Fatal(err)
	}
	stamp := time.Unix(946684800, 0)
	for _, rel := range sources {
		if err := os.Chtimes(filepath.Join(module, rel), stamp, stamp); err != nil {
			t.Fatal(err)
		}
	}
	for _, rel := range outputs {
		if err := os.Chtimes(filepath.Join(root, rel), stamp, stamp); err != nil {
			t.Fatal(err)
		}
	}
	if build() == before {
		t.Fatal("the source edit did not change the digest")
	}
}
