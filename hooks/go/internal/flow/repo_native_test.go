package flow

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// gitAnswers is what the Git commands a repository view stands in for print,
// each run on its own.
type gitAnswers struct {
	top, common, branch, defaultRef, storage string
}

// askGit reads the facts of dir from Git alone, so that a test can hold the
// view to them. A repository Git refuses, or a directory in none, gives empty
// answers.
func askGit(dir string) gitAnswers {
	var a gitAnswers
	a.top = gitText(dir, "rev-parse", "--show-toplevel")
	a.common = cleanGitPath(dir, gitText(dir, "rev-parse", "--git-common-dir"))
	a.storage = gitText(dir, "config", "--get", "agentics.flowStorage")
	if a.top == "" {
		return a
	}
	a.branch = gitText(a.top, "symbolic-ref", "--quiet", "--short", "HEAD")
	a.defaultRef = gitText(a.top, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD")
	for _, branch := range []string{"main", "master"} {
		if a.defaultRef == "" && gitText(a.top, "show-ref", "--verify", "refs/heads/"+branch) != "" {
			a.defaultRef = branch
		}
	}
	return a
}

// wantGitAnswers fails unless the view of dir answers as Git does, and returns
// what Git answered. The storage setting is compared as the view reports it,
// which reads an unset value as the committed store.
func wantGitAnswers(t *testing.T, dir string) gitAnswers {
	t.Helper()
	want := askGit(dir)
	view := newRepoView(dir, os.Getenv)
	storage, err := view.storage()
	if err != nil {
		t.Errorf("storage(): %v", err)
	}
	got := gitAnswers{view.top(), view.common(), view.branch(), view.defaultRef(), storage}
	compared := want
	if compared.storage == "" {
		compared.storage = storageCommitted
	}
	if got != compared {
		t.Errorf("the view answers differently from Git:\n got  %+v\n want %+v", got, compared)
	}
	return want
}

// foreignOwner makes the ownership check report that another user owns path,
// which a test cannot arrange on disk without privileges.
func foreignOwner(t *testing.T, path string) {
	t.Helper()
	old := ownedByCurrentUser
	ownedByCurrentUser = func(asked string) bool { return asked != path && old(asked) }
	t.Cleanup(func() { ownedByCurrentUser = old })
}

// Git refuses a repository another user owns unless safe.directory allows it,
// so the native path may answer only for paths the current user owns. Each path
// Git checks is made foreign on its own.
func TestNativeDiscoveryNeedsOwnedPaths(t *testing.T) {
	repo := newRepo(t)
	linked := filepath.Join(filepath.Dir(repo), "linked-"+filepath.Base(repo))
	git(t, repo, "worktree", "add", "-q", "-b", "side", linked)
	t.Cleanup(func() { _ = os.RemoveAll(linked) })
	pointer, err := os.ReadFile(filepath.Join(linked, ".git"))
	if err != nil {
		t.Fatal(err)
	}
	linkedGitDir := filepath.FromSlash(strings.TrimPrefix(strings.TrimSpace(string(pointer)), "gitdir: "))
	for _, c := range []struct{ name, dir, foreign string }{
		{"worktree", repo, repo},
		{"git-directory", repo, filepath.Join(repo, ".git")},
		{"linked-worktree", linked, linked},
		{"linked-git-file", linked, filepath.Join(linked, ".git")},
		{"linked-git-directory", linked, linkedGitDir},
	} {
		t.Run(c.name, func(t *testing.T) {
			if !newRepoView(c.dir, os.Getenv).discoverFast() {
				t.Fatal("the current user owns the repository, but the native path did not answer")
			}
			foreignOwner(t, c.foreign)
			if newRepoView(c.dir, os.Getenv).discoverFast() {
				t.Errorf("the native path trusted %s, which another user owns", c.foreign)
			}
			starts := countCost(t)
			if top := newRepoView(c.dir, os.Getenv).top(); top == "" || starts.gitStarts["rev-parse"] == 0 {
				t.Errorf("top() = %q after %v; want the answer Git gives", top, starts.gitStarts)
			}
		})
	}
}

// A ledger in a repository Git refuses is one the repository's owner can forge,
// so status must not confirm an approval from it. safe.directory still admits
// the repository, because Git then answers.
func TestStatusTrustsNoLedgerOfARefusedRepository(t *testing.T) {
	repo := newRepo(t)
	writeFile(t, repo, folderX+"/spec.md", "spec\n")
	approveAuto(t, repo, folderX, "spec.md")
	unconfirmed := func(t *testing.T) bool {
		t.Helper()
		res := runFlow(t, repo, nil, "status", "--folder", folderX)
		mustExit(t, res, 0, "status")
		return strings.Contains(res.stdout, "\nunconfirmed: "+folderX+"/spec.md ")
	}
	if unconfirmed(t) {
		t.Fatal("the approval is unconfirmed in a repository the current user owns")
	}
	// Git's own test switch makes every path look foreign to it.
	t.Setenv("GIT_TEST_ASSUME_DIFFERENT_OWNER", "1")
	foreignOwner(t, repo)
	if a := wantGitAnswers(t, repo); a.top != "" {
		t.Fatalf("Git accepts the repository, so the case proves nothing: %+v", a)
	}
	if !unconfirmed(t) {
		t.Error("status confirmed an approval from the ledger of a repository Git refuses")
	}
	allowed := filepath.Join(t.TempDir(), "gitconfig")
	if err := os.WriteFile(allowed, []byte("[safe]\n\tdirectory = "+filepath.ToSlash(repo)+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_CONFIG_GLOBAL", allowed)
	if a := wantGitAnswers(t, repo); a.top == "" {
		t.Error("safe.directory does not admit the repository")
	}
	if unconfirmed(t) {
		t.Error("safe.directory admits the repository, but status does not read its ledger")
	}
}

// A variable that changes what Git answers must turn the native path off, even
// one this package has never heard of and even with an empty value.
func TestNativeDiscoveryKnowsTheGitEnvironment(t *testing.T) {
	for _, c := range []struct {
		environ []string
		want    bool
	}{
		{nil, true},
		{[]string{"PATH=/bin", "HOME=/h", "GITHUB_TOKEN=x", "=C:=C:\\"}, true},
		{[]string{"GIT_EDITOR=true", "GIT_TRACE=1", "GIT_TRACE2_EVENT=x", "GIT_AUTHOR_NAME=a", "GIT_COMMITTER_DATE=d", "GIT_CONFIG_GLOBAL=/g"}, true},
		{[]string{"GIT_DIR="}, false},
		{[]string{"git_dir=x"}, false},
		{[]string{"GIT_TEST_ASSUME_DIFFERENT_OWNER=1"}, false},
		{[]string{"GIT_SOME_FUTURE_SETTING=1"}, false},
	} {
		if got := plainGitEnviron(c.environ); got != c.want {
			t.Errorf("plainGitEnviron(%q) = %v, want %v", c.environ, got, c.want)
		}
	}
}
