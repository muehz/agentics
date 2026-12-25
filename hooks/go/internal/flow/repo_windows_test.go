//go:build windows

package flow

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPathOwnedByCurrentUser(t *testing.T) {
	dir := t.TempDir()
	if !pathOwnedByCurrentUser(dir) {
		t.Error("a directory the test made is not owned by the current user")
	}
	if pathOwnedByCurrentUser(filepath.Join(dir, "missing")) {
		t.Error("a missing path is owned")
	}
	// TrustedInstaller owns the Windows directory, for an administrator too.
	if pathOwnedByCurrentUser(os.Getenv("SystemRoot")) {
		t.Error("the Windows directory is owned by the current user")
	}
}
