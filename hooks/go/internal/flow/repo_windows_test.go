//go:build windows

package flow

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hookutil/hookutiltest"
)

func TestPathOwnedByCurrentUser(t *testing.T) {
	dir := t.TempDir()
	if !pathOwnedByCurrentUser(dir) {
		t.Error("a directory the test made is not owned by the current user")
	}
	if pathOwnedByCurrentUser(filepath.Join(dir, "missing")) {
		t.Error("a missing path is owned")
	}
	if pathOwnedByCurrentUser(filepath.Join(dir, "bad\x00path")) {
		t.Error("a path with NUL is owned")
	}
	// TrustedInstaller owns the Windows directory, for an administrator too.
	if pathOwnedByCurrentUser(os.Getenv("SystemRoot")) {
		t.Error("the Windows directory is owned by the current user")
	}

	// Exercise runsElevated directly so its token-membership check is covered.
	_ = runsElevated()

	// Exact syscall.MAX_PATH (260) boundary: an extended \\?\ path of length 260
	// exists and is owned by the current user, yet must be rejected by >= MAX_PATH.
	extPrefix := `\\?\` + dir + `\`
	if need := syscall.MAX_PATH - len(extPrefix); need > 1 && need < 200 {
		exactMax := extPrefix + strings.Repeat("a", need)
		if len(exactMax) != syscall.MAX_PATH {
			t.Fatalf("len(exactMax) = %d, want %d", len(exactMax), syscall.MAX_PATH)
		}
		if err := os.Mkdir(exactMax, 0o700); err != nil {
			t.Fatalf("mkdir exact MAX_PATH: %v", err)
		}
		t.Cleanup(func() { _ = os.Remove(exactMax) })
		if pathOwnedByCurrentUser(exactMax) {
			t.Fatalf("pathOwnedByCurrentUser(len=%d) = true, want false at MAX_PATH", len(exactMax))
		}
		underMax := extPrefix + strings.Repeat("b", need-1)
		if err := os.Mkdir(underMax, 0o700); err != nil {
			t.Fatalf("mkdir MAX_PATH-1: %v", err)
		}
		t.Cleanup(func() { _ = os.Remove(underMax) })
		if !pathOwnedByCurrentUser(underMax) {
			t.Fatalf("pathOwnedByCurrentUser(len=%d) = false, want true below MAX_PATH", len(underMax))
		}
	}
}

func TestPhysicalDirWindows(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	got, plain := physicalDir(dir)
	if !plain || !strings.EqualFold(got, dir) {
		t.Fatalf("physicalDir(real) = (%q, %v), want (%q, true)", got, plain, dir)
	}
	if p, ok := physicalDir(filepath.Join(dir, "missing")); p != "" || ok {
		t.Fatalf("physicalDir(missing) = (%q, %v), want (\"\", false)", p, ok)
	}
	if p, ok := physicalDir(filepath.Join(dir, "bad\x00dir")); p != "" || ok {
		t.Fatalf("physicalDir(NUL) = (%q, %v), want (\"\", false)", p, ok)
	}

	target := filepath.Join(dir, "target")
	if err := os.Mkdir(target, 0o700); err != nil {
		t.Fatal(err)
	}
	junc := filepath.Join(dir, "junc")
	hookutiltest.JunctionOrSkip(t, target, junc)
	jGot, jPlain := physicalDir(junc)
	if jPlain || !strings.EqualFold(jGot, target) {
		t.Fatalf("physicalDir(junction) = (%q, %v), want (%q, false)", jGot, jPlain, target)
	}
}
