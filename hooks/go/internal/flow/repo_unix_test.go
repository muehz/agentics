//go:build unix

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
	if os.Geteuid() != 0 && pathOwnedByCurrentUser("/") {
		t.Error("the root directory is owned by an ordinary user")
	}
}

// Only root can give a file away, so this runs where the tests run as root, such
// as in a container.
func TestForeignRepositoryOnDisk(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("needs root to change an owner")
	}
	const other = 12345
	repo := newRepo(t)
	for _, foreign := range []string{repo, filepath.Join(repo, ".git")} {
		if err := os.Chown(foreign, other, other); err != nil {
			t.Fatal(err)
		}
		if a := wantGitAnswers(t, repo); a.top != "" {
			t.Errorf("Git accepts %s of another user: %+v", foreign, a)
		}
		// Under sudo Git also accepts the calling user's repository.
		t.Setenv("SUDO_UID", "12345")
		if a := wantGitAnswers(t, repo); a.top == "" {
			t.Errorf("Git refuses the sudo user's own %s", foreign)
		}
		if err := os.Unsetenv("SUDO_UID"); err != nil {
			t.Fatal(err)
		}
		if err := os.Chown(foreign, 0, 0); err != nil {
			t.Fatal(err)
		}
	}
	wantGitAnswers(t, repo)
}
