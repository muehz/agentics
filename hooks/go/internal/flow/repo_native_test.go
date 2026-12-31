package flow

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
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
	a.common = filepath.FromSlash(gitText(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"))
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
	if want.defaultRef != "" {
		// An empty answer sends the caller to Git, so only a wrong commit fails.
		if sha, tip := view.refSHA(want.defaultRef), gitText(dir, "rev-parse", "--verify", want.defaultRef); sha != "" && sha != tip {
			t.Errorf("refSHA(%q) = %q, but Git reads %q", want.defaultRef, sha, tip)
		}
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

// A Git variable this code does not know may choose where refs are stored, so
// the refs are Git's to read, and not only the discovery.
func TestRefsAreGitsUnderAnUnknownVariable(t *testing.T) {
	repo := newRepo(t)
	if !newRepoView(repo, os.Getenv).usesFilesRefs() {
		t.Fatal("refs of an everyday repository are not read natively")
	}
	t.Setenv("GIT_SOME_FUTURE_SETTING", "")
	view := newRepoView(repo, os.Getenv)
	if view.top() == "" {
		t.Fatal("Git found no repository")
	}
	if view.usesFilesRefs() {
		t.Error("refs are read natively under a variable this code does not know")
	}
}

// put writes content to rel below the Git directory of repo, in place of
// whatever is there.
func put(t *testing.T, repo, rel, content string) {
	t.Helper()
	writeFile(t, repo, ".git/"+rel, content)
}

// With core.preferSymlinkRefs, HEAD is a symbolic link to its branch, and
// reading through the link finds the commit of the branch, as a detached HEAD
// holds one.
func TestSymlinkedHeadNamesItsBranch(t *testing.T) {
	repo := newRepo(t)
	git(t, repo, "switch", "-q", "-c", "feature")
	head := filepath.Join(repo, ".git", "HEAD")
	if err := os.Rename(head, head+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("refs/heads/feature", head); err != nil {
		t.Skipf("cannot make a symbolic link here: %v", err)
	}
	if a := wantGitAnswers(t, repo); a.branch != "feature" {
		t.Fatalf("Git names the branch %q, want feature", a.branch)
	}
}

// Git reads as a repository only a directory whose HEAD, refs and commondir it
// understands. Whatever it makes of these, the view must say the same.
func TestUnusualGitDirectories(t *testing.T) {
	for _, c := range []struct {
		name  string
		build func(t *testing.T, repo string)
	}{
		{"head-garbage", func(t *testing.T, repo string) { put(t, repo, "HEAD", "garbage\n") }},
		{"head-empty", func(t *testing.T, repo string) { put(t, repo, "HEAD", "") }},
		{"head-outside-heads", func(t *testing.T, repo string) { put(t, repo, "HEAD", "ref: refs/remotes/origin/main\n") }},
		{"head-invalid-name", func(t *testing.T, repo string) { put(t, repo, "HEAD", "ref: refs/heads/a..b\n") }},
		{"head-trailing-blanks", func(t *testing.T, repo string) { put(t, repo, "HEAD", "ref: refs/heads/main \t\r\n") }},
		{"head-two-lines", func(t *testing.T, repo string) { put(t, repo, "HEAD", "ref: refs/heads/main\nmore\n") }},
		{"head-extra-blanks", func(t *testing.T, repo string) { put(t, repo, "HEAD", "ref:   refs/heads/main\n") }},
		{"head-upper-case-id", func(t *testing.T, repo string) {
			put(t, repo, "HEAD", strings.ToUpper(gitOut(t, repo, "rev-parse", "HEAD"))+"\n")
		}},
		{"head-short-id", func(t *testing.T, repo string) { put(t, repo, "HEAD", "0123456789\n") }},
		{"no-refs", func(t *testing.T, repo string) {
			if err := os.Rename(filepath.Join(repo, ".git", "refs"), filepath.Join(repo, ".git", "moved")); err != nil {
				t.Fatal(err)
			}
		}},
		{"commondir", func(t *testing.T, repo string) {
			other := newRepo(t)
			git(t, other, "config", "agentics.flowStorage", "local")
			put(t, repo, "commondir", filepath.Join(other, ".git")+"\n")
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			repo := newRepo(t)
			c.build(t, repo)
			wantGitAnswers(t, repo)
		})
	}
}

// symbolic-ref --short leaves out as much of a ref name as stays unambiguous
// across every namespace, loose and packed, and follows a symbolic branch to
// its target.
func TestShortRefNamesAreGitsOwn(t *testing.T) {
	head := func(t *testing.T, repo string) string { return gitOut(t, repo, "rev-parse", "HEAD") + "\n" }
	remote := func(t *testing.T, repo string) {
		git(t, repo, "update-ref", "refs/remotes/origin/main", "HEAD")
		git(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	}
	pack := func(t *testing.T, repo string) { git(t, repo, "pack-refs", "--all", "--prune") }
	for _, c := range []struct {
		name  string
		build func(t *testing.T, repo string)
		// branch and ref are what Git must answer for the case to prove
		// anything; an empty one is not checked.
		branch, ref string
	}{
		{"plain", func(t *testing.T, repo string) {}, "topic", "main"},
		{"tag-of-the-branch-name", func(t *testing.T, repo string) { git(t, repo, "tag", "topic") }, "heads/topic", "main"},
		{"packed-tag-of-the-branch-name", func(t *testing.T, repo string) {
			git(t, repo, "tag", "topic")
			pack(t, repo)
		}, "heads/topic", "main"},
		{"other-ref-of-the-branch-name", func(t *testing.T, repo string) { git(t, repo, "update-ref", "refs/topic", "HEAD") }, "heads/topic", ""},
		{"packed-other-ref-of-the-branch-name", func(t *testing.T, repo string) {
			git(t, repo, "update-ref", "refs/topic", "HEAD")
			pack(t, repo)
		}, "heads/topic", ""},
		{"file-of-the-branch-name", func(t *testing.T, repo string) { put(t, repo, "topic", head(t, repo)) }, "heads/topic", ""},
		{"tag-below-the-branch-name", func(t *testing.T, repo string) { git(t, repo, "tag", "topic/1") }, "topic", ""},
		{"symbolic-branch", func(t *testing.T, repo string) {
			git(t, repo, "symbolic-ref", "refs/heads/alias", "refs/heads/main")
			git(t, repo, "symbolic-ref", "HEAD", "refs/heads/alias")
		}, "main", ""},
		{"packed-branch", pack, "topic", "main"},
		{"remote-head", remote, "topic", "origin/main"},
		{"packed-remote-head", func(t *testing.T, repo string) {
			remote(t, repo)
			pack(t, repo)
		}, "topic", "origin/main"},
		{"tag-of-the-remote-name", func(t *testing.T, repo string) {
			remote(t, repo)
			git(t, repo, "tag", "origin/main")
		}, "", "remotes/origin/main"},
		{"packed-tag-of-the-remote-name", func(t *testing.T, repo string) {
			remote(t, repo)
			git(t, repo, "tag", "origin/main")
			pack(t, repo)
		}, "", "remotes/origin/main"},
		{"packed-branch-of-the-remote-name", func(t *testing.T, repo string) {
			remote(t, repo)
			git(t, repo, "branch", "origin/main")
			pack(t, repo)
		}, "", "remotes/origin/main"},
		{"symbolic-remote-branch", func(t *testing.T, repo string) {
			remote(t, repo)
			git(t, repo, "symbolic-ref", "refs/remotes/origin/alias", "refs/remotes/origin/main")
			git(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/alias")
		}, "", "origin/main"},
		{"dangling-remote-head", func(t *testing.T, repo string) {
			git(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone")
		}, "", "origin/gone"},
		{"remote-head-of-a-local-branch", func(t *testing.T, repo string) {
			git(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/heads/main")
		}, "", "main"},
		{"remote-head-of-a-head", func(t *testing.T, repo string) {
			git(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/upstream/HEAD")
		}, "", ""},
		{"remote-head-holds-a-commit", func(t *testing.T, repo string) { put(t, repo, "refs/remotes/origin/HEAD", head(t, repo)) }, "", "main"},
		{"default-branch-in-another-letter-case", func(t *testing.T, repo string) {
			git(t, repo, "branch", "-m", "main", "scratch")
			git(t, repo, "branch", "-m", "scratch", "Main")
		}, "", ""},
		{"tag-of-the-default-branch-name", func(t *testing.T, repo string) {
			commitAt(t, repo, "later")
			git(t, repo, "tag", "main")
		}, "", "main"},
		{"packed-refs-with-carriage-returns", func(t *testing.T, repo string) {
			pack(t, repo)
			body, err := os.ReadFile(filepath.Join(repo, ".git", "packed-refs"))
			if err != nil {
				t.Fatal(err)
			}
			put(t, repo, "packed-refs", strings.ReplaceAll(string(body), "\n", "\r\n"))
		}, "", ""},
		{"packed-refs-with-invalid-line", func(t *testing.T, repo string) {
			pack(t, repo)
			body, err := os.ReadFile(filepath.Join(repo, ".git", "packed-refs"))
			if err != nil {
				t.Fatal(err)
			}
			put(t, repo, "packed-refs", string(body)+"garbage\n")
		}, "", ""},
		{"broken-default-branch", func(t *testing.T, repo string) { put(t, repo, "refs/heads/main", "garbage\n") }, "", ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			repo := newRepo(t)
			git(t, repo, "switch", "-q", "-c", "topic")
			c.build(t, repo)
			got := wantGitAnswers(t, repo)
			if c.branch != "" && got.branch != c.branch || c.ref != "" && got.defaultRef != c.ref {
				t.Errorf("Git answers branch %q and default %q, want %q and %q", got.branch, got.defaultRef, c.branch, c.ref)
			}
		})
	}
}

// "git symbolic-ref --short" keeps the short name when only a later namespace
// holds it too, whatever core.warnAmbiguousRefs says, so the files settle it.
func TestShortRefNameIgnoresLaterNamespaces(t *testing.T) {
	repo := newRepo(t)
	git(t, repo, "switch", "-q", "-c", "topic")
	git(t, repo, "update-ref", "refs/remotes/topic", "HEAD")

	view := newRepoView(repo, os.Getenv)
	if view.top() == "" {
		t.Fatal("Git did not discover the test repository")
	}
	if !view.shortensTo("refs/heads/", "topic") {
		t.Fatal("a later namespace made the branch name ambiguous, which it does not for Git")
	}
	for _, value := range []string{"true", "false"} {
		git(t, repo, "config", "core.warnAmbiguousRefs", value)
		if got := wantGitAnswers(t, repo).branch; got != "topic" {
			t.Fatalf("warnAmbiguousRefs=%s: Git names the branch %q", value, got)
		}
	}
}

// A ref name outside the plain set in packed-refs must not send every other
// lookup to Git.
func TestPackedRefsWithOtherNamesStayReadable(t *testing.T) {
	sha := strings.Repeat("a", 40)
	body := "# pack-refs with: peeled fully-peeled sorted \n" +
		sha + " refs/heads/main\n^" + sha + "\n" +
		sha + " refs/remotes/origin/fix(ui),\u00fc\n"
	if ok, sorted := validatePackedRefs([]byte(body)); !ok || !sorted {
		t.Fatalf("validatePackedRefs(%q) = (%v, %v), want (true, true)", body, ok, sorted)
	}
	for _, line := range []string{"garbage", sha + " heads/main", sha + " refs/heads/a b", "^" + sha} {
		if ok, _ := validatePackedRefs([]byte(line + "\n")); ok {
			t.Errorf("validatePackedRefs(%q) = true", line)
		}
	}
}

// commitAt adds an empty commit with message to the branch checked out in repo.
func commitAt(t *testing.T, repo, message string) {
	t.Helper()
	git(t, repo, "commit", "-q", "--allow-empty", "-m", message)
}

// The lookup skips its second diff only when the fork point is the commit Git
// reads for the default ref. A tag of that name wins over the branch, so the
// branch's own commit says nothing about the tip Git compares with.
func TestWhereReadsATagOfTheDefaultBranchName(t *testing.T) {
	repo := newRepo(t)
	lookupSeed(t, repo, flowA, "")
	commitAll(t, repo, "add flow")
	git(t, repo, "switch", "-q", "-c", "ahead")
	lookupAppend(t, repo, flowA, "execute", "note", "coverage", "ok", "noted", "none", "execute go")
	commitAll(t, repo, "only the tag holds this")
	git(t, repo, "tag", "main")
	git(t, repo, "switch", "-q", "-c", "topic", "refs/heads/main")
	if res := whereOf(t, repo); res.code != 3 {
		t.Errorf("where: exit %d, want 3, because this branch changed no flow\n%s", res.code, res.combined())
	}
}

// The configuration scan may call a file harmless only when it reads each line
// as Git does. Whatever else Git makes of a file, even a refusal, stands.
func TestConfigFilesReadAsGitReadsThem(t *testing.T) {
	const local = "[agentics]\n\tflowStorage = local\n"
	for _, c := range []struct {
		name string
		// global is the user's file, repo is added to the repository's, and
		// worktree is its config.worktree, which Git reads only when told to.
		global, repo, worktree string
	}{
		{name: "byte-order-mark", global: "\ufeff" + local},
		{name: "byte-order-mark-alone", global: "\ufeff"},
		{name: "worktree-config", repo: "[extensions]\n\tworktreeConfig = true\n", worktree: local},
		{name: "implicit-boolean-with-comment", repo: "[extensions]\n\tworktreeConfig # per worktree\n", worktree: local},
		{name: "implicit-boolean-with-semicolon", repo: "[extensions]\n\tworktreeConfig;per worktree\n", worktree: local},
		{name: "implicit-boolean-with-blanks", repo: "[extensions]\n\tworktreeConfig \t\n", worktree: local},
		{name: "comment-touching-a-value", repo: "[extensions]\n\tworktreeConfig = true#x\n", worktree: local},
		{name: "quoted-value", repo: "[extensions]\n\tworktreeConfig = \"true\"\n", worktree: local},
		{name: "off-value", repo: "[extensions]\n\tworktreeConfig = false ; off\n", worktree: local},
		{name: "one-line-section", global: "[agentics] flowStorage = local\n"},
		{name: "section-letter-case", global: "[AGENTICS]\nFLOWSTORAGE=local\n"},
		{name: "subsection-is-another-key", global: "[agentics \"x\"]\n\tflowStorage = local\n"},
		{name: "dotted-section", global: "[agentics.x]\n\tflowStorage = local\n"},
		{name: "vertical-tab", global: "[agentics]\n\v\tflowStorage = local\n"},
		{name: "carriage-returns", global: "[agentics]\r\n\tflowStorage = local\r\n"},
		{name: "doubled-carriage-return", global: "[agentics]\r\r\n\tflowStorage = local\r\n"},
		{name: "continued-comment", global: "# note \\\n" + local},
		{name: "continued-value", global: "[user]\n\tname = a \\\n[agentics]\n" + local},
		{name: "unclosed-quote", global: "[user]\n\tname = \"a\n"},
		{name: "unknown-escape", global: "[user]\n\tname = \"a\\q\"\n"},
		{name: "unclosed-section", global: "[user\n\tname = a\n"},
		{name: "bad-subsection", global: "[user x]\n\tname = a\n"},
		{name: "bad-key", global: "[user]\n\tfull_name = a\n"},
		{name: "key-without-section", global: "name = a\n"},
		{name: "null-byte", global: "[user]\n\tname = a\x00\n"},
		{name: "unknown-extension", repo: "[core]\n\trepositoryformatversion = 1\n[extensions]\n\tnobodyKnows = 1\n"},
		{name: "invalid-precious-objects-boolean", repo: "[core]\n\trepositoryformatversion = 1\n[extensions]\n\tpreciousObjects = bogus\n"},
		{name: "future-format-version", repo: "[core]\n\trepositoryformatversion = 99\n"},
		{name: "other-object-format", repo: "[core]\n\trepositoryformatversion = 1\n[extensions]\n\tobjectFormat = sha256\n"},
		{name: "ref-format-of-a-repository-git-discovers", global: "[include]\n\tpath = none\n",
			repo: "[core]\n\trepositoryformatversion = 1\n[extensions]\n\trefStorage = reftable\n"},
	} {
		t.Run(c.name, func(t *testing.T) {
			repo := newRepo(t)
			global := filepath.Join(t.TempDir(), "gitconfig")
			if err := os.WriteFile(global, []byte(c.global), 0o600); err != nil {
				t.Fatal(err)
			}
			body, err := os.ReadFile(filepath.Join(repo, ".git", "config"))
			if err != nil {
				t.Fatal(err)
			}
			put(t, repo, "config", string(body)+c.repo)
			if c.worktree != "" {
				put(t, repo, "config.worktree", c.worktree)
			}
			t.Setenv("GIT_CONFIG_GLOBAL", global)
			wantGitAnswers(t, repo)
		})
	}
}

// An everyday configuration must not send every command back to Git.
func TestEverydayConfigurationStaysNative(t *testing.T) {
	for _, body := range []string{
		"",
		"# note\n; note\n\n[user]\n\tname = Ana Müller # the user\n\temail = ana@example.invalid\n",
		"[core]\r\n\trepositoryformatversion = 0\r\n\tbare = false\r\n\teditor = \"\\\"C:\\\\Program Files\\\\ed.exe\\\" --wait\"\r\n",
		"[alias]\n\tst = status\n\tlg = \"!f() { git log -n \\\"$1\\\"; }; f\"\n[credential \"https://example.invalid\"]\n\thelper =\n\thelper = !gh auth\n",
		"[remote \"origin\"]\n\turl = https://example.invalid/r.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch \"fix/a#b\"]\n\tmerge = refs/heads/fix/a\n[pull]\n\trebase\n",
		"[extensions]\n\tworktreeConfig = false\n\tpartialClone = origin\n\tpreciousObjects = yes\n",
	} {
		if got := inspectGitConfig([]byte(body)); got != (gitConfigFacts{plainDiscovery: true, plainRefs: true}) {
			t.Errorf("inspectGitConfig(%q) = %+v, want a plain configuration", body, got)
		}
	}
}

// setGitEnviron sets the variables that name the configuration files Git reads,
// and unsets each of them that vars leaves out.
func setGitEnviron(t *testing.T, vars map[string]string) {
	t.Helper()
	for _, name := range []string{"GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_GLOBAL", "HOME", "XDG_CONFIG_HOME", "HOMEDRIVE", "HOMEPATH", "USERPROFILE", "APPDATA"} {
		t.Setenv(name, vars[name])
		if _, set := vars[name]; !set {
			if err := os.Unsetenv(name); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// Git runs in the directory of the view and not in that of the process, and it
// looks for the user's configuration in more than one place.
func TestConfigFilesAreTheOnesGitReads(t *testing.T) {
	const local = "[agentics]\n\tflowStorage = local\n"
	repo := newRepo(t)
	process, home, other := t.TempDir(), t.TempDir(), t.TempDir()
	// Every relative path below names a harmless file for the process and the
	// setting for Git.
	for _, name := range []string{"gitconfig", "relative/.gitconfig", "relative/git/config"} {
		writeFile(t, process, name, "")
		writeFile(t, repo, name, local)
	}
	writeFile(t, other, "Git/config", local)
	writeFile(t, other, ".gitconfig", local)
	t.Chdir(process)
	for _, c := range []struct {
		name    string
		windows bool
		vars    map[string]string
	}{
		{"global", false, map[string]string{"GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "gitconfig"}},
		{"system", false, map[string]string{"GIT_CONFIG_SYSTEM": "gitconfig", "HOME": home}},
		{"home", false, map[string]string{"GIT_CONFIG_NOSYSTEM": "1", "HOME": "relative"}},
		{"xdg", false, map[string]string{"GIT_CONFIG_NOSYSTEM": "1", "HOME": home, "XDG_CONFIG_HOME": "relative"}},
		{"application-data", true, map[string]string{"GIT_CONFIG_NOSYSTEM": "1", "HOME": home, "APPDATA": other}},
		{"home-drive-names-no-directory", true, map[string]string{"GIT_CONFIG_NOSYSTEM": "1", "HOMEDRIVE": filepath.VolumeName(home), "HOMEPATH": `\missing\home`, "USERPROFILE": other}},
	} {
		t.Run(c.name, func(t *testing.T) {
			if c.windows && runtime.GOOS != "windows" {
				t.Skip("Git looks there only on Windows")
			}
			setGitEnviron(t, c.vars)
			a := wantGitAnswers(t, repo)
			if c.windows && a.storage != storageLocal {
				t.Skip("this version of Git does not look there")
			}
			if a.storage != storageLocal {
				t.Errorf("Git reads the storage setting %q, so the case proves nothing", a.storage)
			}
		})
	}
}

// linkDirectory makes link lead to target: a junction or a symbolic link on
// Windows, and a symbolic link elsewhere.
func linkDirectory(t *testing.T, kind, target, link string) {
	t.Helper()
	if kind == "junction" {
		if runtime.GOOS != "windows" {
			t.Skip("only Windows has junctions")
		}
		if out, err := exec.Command("cmd", "/c", "mklink", "/J", link, target).CombinedOutput(); err != nil {
			t.Fatalf("mklink: %v\n%s", err, out)
		}
		return
	}
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("cannot make a symbolic link here: %v", err)
	}
}

// A directory reached through a link has two parents, and Git's choice of the
// one to walk to differs by platform.
func TestLinkedDirectoriesAnswerAsGitDoes(t *testing.T) {
	for _, kind := range []string{"symlink", "junction"} {
		for _, c := range []struct {
			name string
			// build returns the directory to ask in.
			build func(t *testing.T, outer, inner string) string
		}{
			{"to-a-repository", func(t *testing.T, outer, inner string) string {
				link := filepath.Join(filepath.Dir(outer), "link")
				linkDirectory(t, kind, inner, link)
				return link
			}},
			{"out-of-a-repository", func(t *testing.T, outer, inner string) string {
				linkDirectory(t, kind, t.TempDir(), filepath.Join(outer, "link"))
				return filepath.Join(outer, "link")
			}},
			{"from-one-repository-into-another", func(t *testing.T, outer, inner string) string {
				if err := os.Mkdir(filepath.Join(inner, "sub"), 0o755); err != nil {
					t.Fatal(err)
				}
				linkDirectory(t, kind, filepath.Join(inner, "sub"), filepath.Join(outer, "link"))
				return filepath.Join(outer, "link")
			}},
		} {
			t.Run(kind+"-"+c.name, func(t *testing.T) { wantGitAnswers(t, c.build(t, newRepo(t), newRepo(t))) })
		}
	}
}

// Git stops its search at the edge of a filesystem. deviceOf stands in for a
// mount, which a test cannot make without privileges.
func TestNativeDiscoveryStopsAtAFilesystemBoundary(t *testing.T) {
	repo := newRepo(t)
	mounted := filepath.Join(repo, "mnt")
	below := filepath.Join(mounted, "work")
	if err := os.MkdirAll(below, 0o755); err != nil {
		t.Fatal(err)
	}
	if !newRepoView(below, os.Getenv).discoverFast() {
		t.Fatal("the native path does not answer on one filesystem")
	}
	old := deviceOf
	t.Cleanup(func() { deviceOf = old })
	deviceOf = func(dir string) (uint64, bool) {
		if strings.HasPrefix(dir, mounted) {
			return 1, true
		}
		return 2, true
	}
	if newRepoView(below, os.Getenv).discoverFast() {
		t.Error("the native path found the repository on the other side of a filesystem boundary")
	}
	deviceOf = func(dir string) (uint64, bool) { return 0, false }
	if newRepoView(below, os.Getenv).discoverFast() {
		t.Error("the native path walked on without knowing the filesystem")
	}
}

// Git follows the pointer file of a linked worktree by its exact bytes and names
// the directories behind it without links.
func TestWorktreePointersAnswerAsGitDoes(t *testing.T) {
	for _, c := range []struct {
		name string
		// rewrite returns the new content of the pointer file.
		rewrite func(t *testing.T, repo, gitDir string) string
	}{
		{"as-git-writes-it", func(t *testing.T, repo, gitDir string) string { return "gitdir: " + gitDir + "\n" }},
		{"through-a-link", func(t *testing.T, repo, gitDir string) string {
			link := filepath.Join(t.TempDir(), "link")
			linkDirectory(t, "symlink", repo, link)
			return "gitdir: " + filepath.ToSlash(link) + strings.TrimPrefix(gitDir, filepath.ToSlash(repo)) + "\n"
		}},
		{"trailing-blank", func(t *testing.T, repo, gitDir string) string { return "gitdir: " + gitDir + " \n" }},
		{"leading-blank", func(t *testing.T, repo, gitDir string) string { return "gitdir:  " + gitDir + "\n" }},
		{"second-line", func(t *testing.T, repo, gitDir string) string { return "gitdir: " + gitDir + "\nmore\n" }},
	} {
		t.Run(c.name, func(t *testing.T) {
			repo := newRepo(t)
			linked := filepath.Join(filepath.Dir(repo), "linked")
			git(t, repo, "worktree", "add", "-q", "-b", "side", linked)
			body, err := os.ReadFile(filepath.Join(linked, ".git"))
			if err != nil {
				t.Fatal(err)
			}
			gitDir := strings.TrimPrefix(strings.TrimSpace(string(body)), "gitdir: ")
			writeFile(t, linked, ".git", c.rewrite(t, repo, gitDir))
			wantGitAnswers(t, linked)
		})
	}
}

func TestSystemGitConfigPathsCrossPlatform(t *testing.T) {
	envOf := func(m map[string]string) func(string) string {
		return func(k string) string { return m[k] }
	}
	makeFakeDevDir := func(t *testing.T, root string) string {
		t.Helper()
		gitPath := filepath.Join(root, "usr", "bin", "git")
		if err := os.MkdirAll(filepath.Dir(gitPath), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(gitPath, []byte("stub"), 0o755); err != nil {
			t.Fatal(err)
		}
		return root
	}

	fakeDev := makeFakeDevDir(t, filepath.Join(t.TempDir(), "dev"))
	fakeBundleRoot := filepath.Join(t.TempDir(), "Xcode.app")
	fakeBundleDev := makeFakeDevDir(t, filepath.Join(fakeBundleRoot, "Contents", "Developer"))

	// Stand in for /var/db/xcode_select_link so tests never depend on host state.
	origLink := xcodeSelectLink
	t.Cleanup(func() { xcodeSelectLink = origLink })
	xcodeSelectLink = filepath.Join(t.TempDir(), "missing-xcode-select-link")

	cases := []struct {
		name       string
		goos       string
		gitBin     string
		skipSystem bool
		sysPath    string
		env        map[string]string
		want       []configCandidate
		wantOK     bool
	}{
		{
			name:   "darwin-intel-homebrew-cellar-default",
			goos:   "darwin",
			gitBin: "/usr/local/Cellar/git/2.49.0/bin/git",
			want:   []configCandidate{{path: "/usr/local/etc/gitconfig"}, {path: "/etc/gitconfig"}},
			wantOK: true,
		},
		{
			name:   "darwin-intel-homebrew-bin-default",
			goos:   "darwin",
			gitBin: "/usr/local/bin/git",
			want:   []configCandidate{{path: "/usr/local/etc/gitconfig"}, {path: "/etc/gitconfig"}},
			wantOK: true,
		},
		{
			name:    "darwin-intel-homebrew-devnull",
			goos:    "darwin",
			gitBin:  "/usr/local/Cellar/git/2.49.0/bin/git",
			sysPath: "/dev/null",
			wantOK:  true,
		},
		{
			name:    "darwin-intel-homebrew-explicit-syspath",
			goos:    "darwin",
			gitBin:  "/usr/local/Cellar/git/2.49.0/bin/git",
			sysPath: "/tmp/custom.gitconfig",
			want:    []configCandidate{{path: "/tmp/custom.gitconfig", mustExist: true}},
			wantOK:  true,
		},
		{
			name:   "darwin-usr-local-prefix-requires-slash",
			goos:   "darwin",
			gitBin: "/usr/local-other/bin/git",
			wantOK: false,
		},
		{
			name:   "darwin-usr-local-custom-install-fails-closed",
			goos:   "darwin",
			gitBin: "/usr/local/custom-git/bin/git",
			wantOK: false,
		},
		{
			name:   "darwin-usr-local-cellar-other-formula-fails-closed",
			goos:   "darwin",
			gitBin: "/usr/local/Cellar/git-custom/1.0/bin/git",
			wantOK: false,
		},
		{
			name:   "darwin-arm-homebrew-cellar-default",
			goos:   "darwin",
			gitBin: "/opt/homebrew/Cellar/git/2.49.0/bin/git",
			want:   []configCandidate{{path: "/opt/homebrew/etc/gitconfig"}, {path: "/etc/gitconfig"}},
			wantOK: true,
		},
		{
			name:    "darwin-arm-homebrew-devnull",
			goos:    "darwin",
			gitBin:  "/opt/homebrew/Cellar/git/2.49.0/bin/git",
			sysPath: "/dev/null",
			wantOK:  true,
		},
		{
			name:   "darwin-direct-clt-default",
			goos:   "darwin",
			gitBin: "/Library/Developer/CommandLineTools/usr/bin/git",
			want: []configCandidate{
				{path: "/Library/Developer/CommandLineTools/usr/share/git-core/gitconfig"},
				{path: "/etc/gitconfig"},
			},
			wantOK: true,
		},
		{
			name:    "darwin-direct-clt-devnull-still-scans-share-gitconfig",
			goos:    "darwin",
			gitBin:  "/Library/Developer/CommandLineTools/usr/bin/git",
			sysPath: "/dev/null",
			want: []configCandidate{
				{path: "/Library/Developer/CommandLineTools/usr/share/git-core/gitconfig"},
			},
			wantOK: true,
		},
		{
			name:    "darwin-direct-clt-explicit-syspath-scans-both",
			goos:    "darwin",
			gitBin:  "/Library/Developer/CommandLineTools/usr/bin/git",
			sysPath: "/tmp/sys.gitconfig",
			want: []configCandidate{
				{path: "/Library/Developer/CommandLineTools/usr/share/git-core/gitconfig"},
				{path: "/tmp/sys.gitconfig", mustExist: true},
			},
			wantOK: true,
		},
		{
			name:       "darwin-direct-clt-nosystem-skips-all",
			goos:       "darwin",
			gitBin:     "/Library/Developer/CommandLineTools/usr/bin/git",
			skipSystem: true,
			wantOK:     true,
		},
		{
			name: "darwin-direct-xcode-default",
			goos: "darwin",
			// No host has this bundle. A real Xcode.app can be a symlink, which the lookup follows.
			gitBin:  "/Applications/XcodeFixture.app/Contents/Developer/usr/bin/git",
			sysPath: "",
			want: []configCandidate{
				{path: "/Applications/XcodeFixture.app/Contents/Developer/usr/share/git-core/gitconfig"},
				{path: "/etc/gitconfig"},
			},
			wantOK: true,
		},
		{
			name:    "darwin-direct-versioned-xcode-devnull",
			goos:    "darwin",
			gitBin:  "/Applications/Xcode-16.2.app/Contents/Developer/usr/bin/git",
			sysPath: "/dev/null",
			want: []configCandidate{
				{path: "/Applications/Xcode-16.2.app/Contents/Developer/usr/share/git-core/gitconfig"},
			},
			wantOK: true,
		},
		{
			name:   "darwin-direct-xcode-empty-app-name-rejected",
			goos:   "darwin",
			gitBin: "/Applications/.app/Contents/Developer/usr/bin/git",
			wantOK: false,
		},
		{
			name:   "darwin-direct-xcode-nested-dir-rejected",
			goos:   "darwin",
			gitBin: "/Applications/Sub/Xcode.app/Contents/Developer/usr/bin/git",
			wantOK: false,
		},
		{
			name:   "darwin-direct-clt-libexec-rejected",
			goos:   "darwin",
			gitBin: "/Library/Developer/CommandLineTools/usr/libexec/git-core/git",
			wantOK: false,
		},
		{
			name:    "darwin-unknown-binary-fails-closed-even-with-devnull",
			goos:    "darwin",
			gitBin:  "/opt/local/bin/git",
			sysPath: "/dev/null",
			wantOK:  false,
		},
		{
			name:   "darwin-shim-valid-developer-dir-default",
			goos:   "darwin",
			gitBin: "/usr/bin/git",
			env:    map[string]string{"DEVELOPER_DIR": fakeDev},
			want: []configCandidate{
				{path: filepath.Join(fakeDev, "usr", "share", "git-core", "gitconfig")},
				{path: "/etc/gitconfig"},
			},
			wantOK: true,
		},
		{
			name:    "darwin-shim-valid-developer-dir-devnull",
			goos:    "darwin",
			gitBin:  "/usr/bin/git",
			sysPath: "/dev/null",
			env:     map[string]string{"DEVELOPER_DIR": fakeDev},
			want: []configCandidate{
				{path: filepath.Join(fakeDev, "usr", "share", "git-core", "gitconfig")},
			},
			wantOK: true,
		},
		{
			name:    "darwin-shim-xcode-bundle-developer-dir",
			goos:    "darwin",
			gitBin:  "/usr/bin/git",
			sysPath: "/dev/null",
			env:     map[string]string{"DEVELOPER_DIR": fakeBundleRoot},
			want: []configCandidate{
				{path: filepath.Join(fakeBundleDev, "usr", "share", "git-core", "gitconfig")},
			},
			wantOK: true,
		},
		{
			name:       "darwin-shim-nosystem-with-valid-developer-dir",
			goos:       "darwin",
			gitBin:     "/usr/bin/git",
			skipSystem: true,
			env:        map[string]string{"DEVELOPER_DIR": fakeDev},
			wantOK:     true,
		},
		{
			name:       "darwin-shim-nosystem-with-relative-developer-dir-fails-closed",
			goos:       "darwin",
			gitBin:     "/usr/bin/git",
			skipSystem: true,
			env:        map[string]string{"DEVELOPER_DIR": "relative/dev"},
			wantOK:     false,
		},
		{
			name:    "darwin-shim-relative-developer-dir-fails-closed",
			goos:    "darwin",
			gitBin:  "/usr/bin/git",
			sysPath: "/dev/null",
			env:     map[string]string{"DEVELOPER_DIR": "relative/dev"},
			wantOK:  false,
		},
		{
			name:    "darwin-shim-missing-developer-dir-fails-closed",
			goos:    "darwin",
			gitBin:  "/usr/bin/git",
			sysPath: "/dev/null",
			env:     map[string]string{"DEVELOPER_DIR": filepath.Join(t.TempDir(), "does-not-exist")},
			wantOK:  false,
		},
		{
			name:    "darwin-shim-empty-developer-dir-no-git-fails-closed",
			goos:    "darwin",
			gitBin:  "/usr/bin/git",
			sysPath: "/dev/null",
			env:     map[string]string{"DEVELOPER_DIR": t.TempDir()},
			wantOK:  false,
		},
		{
			name:    "darwin-shim-missing-xcode-select-link-fails-closed",
			goos:    "darwin",
			gitBin:  "/usr/bin/git",
			sysPath: "/dev/null",
			wantOK:  false,
		},
		{
			name:    "darwin-shim-toolchains-override-fails-closed",
			goos:    "darwin",
			gitBin:  "/usr/bin/git",
			sysPath: "/dev/null",
			env:     map[string]string{"DEVELOPER_DIR": fakeDev, "TOOLCHAINS": "swift"},
			wantOK:  false,
		},
		{
			name:    "darwin-shim-xcode-developer-usr-path-fails-closed",
			goos:    "darwin",
			gitBin:  "/usr/bin/git",
			sysPath: "/dev/null",
			env:     map[string]string{"DEVELOPER_DIR": fakeDev, "XCODE_DEVELOPER_USR_PATH": "/tmp/xusr"},
			wantOK:  false,
		},
		{
			name:   "linux-usr-bin-git",
			goos:   "linux",
			gitBin: "/usr/bin/git",
			want:   []configCandidate{{path: "/etc/gitconfig"}},
			wantOK: true,
		},
		{
			name:    "linux-usr-bin-git-devnull",
			goos:    "linux",
			gitBin:  "/usr/bin/git",
			sysPath: "/dev/null",
			wantOK:  true,
		},
		{
			name:    "linux-explicit-syspath",
			goos:    "linux",
			gitBin:  "git",
			sysPath: "/tmp/sys.gitconfig",
			want:    []configCandidate{{path: "/tmp/sys.gitconfig", mustExist: true}},
			wantOK:  true,
		},
		{
			name:   "linux-usr-local-bin",
			goos:   "linux",
			gitBin: "/usr/local/bin/git",
			want:   []configCandidate{{path: "/usr/local/etc/gitconfig"}, {path: "/etc/gitconfig"}},
			wantOK: true,
		},
		{
			name:   "linux-usr-local-custom-install-fails-closed",
			goos:   "linux",
			gitBin: "/usr/local/custom-git/bin/git",
			wantOK: false,
		},
		{
			name:   "linux-opt-homebrew",
			goos:   "linux",
			gitBin: "/opt/homebrew/Cellar/git/2.49.0/bin/git",
			want:   []configCandidate{{path: "/opt/homebrew/etc/gitconfig"}, {path: "/etc/gitconfig"}},
			wantOK: true,
		},
		{
			name:   "linux-unknown-binary",
			goos:   "linux",
			gitBin: "/custom/bin/git",
			wantOK: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := systemGitConfigPathsForOS(tc.goos, tc.gitBin, tc.skipSystem, tc.sysPath, envOf(tc.env))
			if ok != tc.wantOK || !slices.Equal(got, tc.want) {
				t.Errorf("systemGitConfigPathsForOS(%q, %q, %v, %q) = (%v, %v), want (%v, %v)",
					tc.goos, tc.gitBin, tc.skipSystem, tc.sysPath, got, ok, tc.want, tc.wantOK)
			}
		})
	}

	t.Run("direct-apple-git-symlink-outside-prefix-rejected", func(t *testing.T) {
		if devDir, ok := directAppleGitDeveloperDir("/tmp/other/bin/git", "/Library/Developer/CommandLineTools/usr/bin/git"); ok || devDir != "" {
			t.Errorf("directAppleGitDeveloperDir(symlink outside prefix) = (%q, %v), want (\"\", false)", devDir, ok)
		}
	})

	t.Run("darwin-developer-dir-file-and-symlink-edge-cases", func(t *testing.T) {
		// DEVELOPER_DIR pointing to a regular file -> ENOTDIR -> fail closed.
		regFile := filepath.Join(t.TempDir(), "not-a-dir")
		if err := os.WriteFile(regFile, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, ok := darwinDeveloperDir(envOf(map[string]string{"DEVELOPER_DIR": regFile})); ok {
			t.Error("file DEVELOPER_DIR should fail closed")
		}

		// A host without symlink support skips, so the missing coverage shows.
		symlink := func(t *testing.T, target, link string) {
			t.Helper()
			if err := os.Symlink(target, link); err != nil {
				if runtime.GOOS == "windows" {
					t.Skipf("symlinks unavailable: %v", err)
				}
				t.Fatal(err)
			}
		}

		t.Run("symlinked-git-in-developer-dir-fails-closed", func(t *testing.T) {
			symDev := filepath.Join(t.TempDir(), "symdev")
			if err := os.MkdirAll(filepath.Join(symDev, "usr", "bin"), 0o755); err != nil {
				t.Fatal(err)
			}
			symlink(t, filepath.Join(fakeDev, "usr", "bin", "git"), filepath.Join(symDev, "usr", "bin", "git"))
			if _, ok := darwinDeveloperDir(envOf(map[string]string{"DEVELOPER_DIR": symDev})); ok {
				t.Error("symlinked usr/bin/git in DEVELOPER_DIR should fail closed")
			}
		})

		t.Run("absolute-xcode-select-link", func(t *testing.T) {
			absLink := filepath.Join(t.TempDir(), "abs-link")
			symlink(t, fakeDev, absLink)
			xcodeSelectLink = absLink
			got, ok := darwinDeveloperDir(envOf(nil))
			if !ok || got != fakeDev {
				t.Errorf("absolute xcodeSelectLink = (%q, %v), want (%q, true)", got, ok, fakeDev)
			}
		})

		t.Run("relative-xcode-select-link-fails-closed", func(t *testing.T) {
			relLink := filepath.Join(t.TempDir(), "rel-link")
			symlink(t, "relative/dev", relLink)
			xcodeSelectLink = relLink
			if _, ok := darwinDeveloperDir(envOf(nil)); ok {
				t.Error("relative xcodeSelectLink should fail closed")
			}
		})

		// Unreadable DEVELOPER_DIR fails closed on non-root Unix.
		if runtime.GOOS != "windows" && os.Geteuid() != 0 {
			unreadable := makeFakeDevDir(t, filepath.Join(t.TempDir(), "locked"))
			if err := os.Chmod(unreadable, 0o000); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.Chmod(unreadable, 0o755) })
			if _, ok := darwinDeveloperDir(envOf(map[string]string{"DEVELOPER_DIR": unreadable})); ok {
				t.Error("unreadable DEVELOPER_DIR should fail closed")
			}
		}
	})
}
