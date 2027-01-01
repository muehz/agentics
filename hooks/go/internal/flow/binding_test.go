package flow

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestBindingGrammar(t *testing.T) {
	b, e := parseBinding("A.b/x_1-2#s2,S1,S2")
	if e != nil || b.folder != "A.b/x_1-2" || !slices.Equal(b.slices, []string{"S2", "S1"}) {
		t.Errorf("parsed %+v, %v", b, e)
	}
	for _, bad := range []string{"", "/abs", "a/", "a//b", ".", "..", "a/./b", "a/../b", ".git", ".GIT/abc", "a/.Git/x", "a#", "a#S1,", "a#S-1", "a#ſ1", "a##S1", "a#1", "a b", "a\\b", "a:b", "a\x00", "a\t", "a\n", "é"} {
		if _, e := parseBinding(bad); e == nil || e.Code != 2 {
			t.Errorf("accepted invalid binding %q: %v", bad, e)
		}
	}
}

func wantFailure(t *testing.T, e *FlowError, code int, part string) {
	t.Helper()
	if e == nil || e.Code != code || !strings.Contains(e.Error(), part) {
		t.Fatalf("want exit %d containing %q, got %v", code, part, e)
	}
}

func TestStorageSelection(t *testing.T) {
	repo := newRepo(t)
	v := newRepoView(repo, os.Getenv)
	const folder = "docs/a"
	committed := filepath.Join(repo, "docs", "a")
	base := filepath.Join(repo, ".git", "agentics")
	local := filepath.Join(base, "work", "docs", "a")
	check := func(want string) {
		t.Helper()
		p, e := v.resolveFolder(folder, false)
		if e != nil || p.live != want || p.approved != filepath.Join(base, "approved", "docs", "a") {
			t.Fatalf("paths %+v, %v, want %s", p, e, want)
		}
	}
	check(committed)
	if _, err := os.Stat(base); !os.IsNotExist(err) {
		t.Fatalf("read created storage: %v", err)
	}
	t.Setenv("FLOW_STORAGE", "local")
	v = newRepoView(repo, os.Getenv)
	check(local)
	writeFile(t, committed, "other.md", "")
	check(local)
	writeFile(t, committed, "divergences.md", "")
	check(committed)
	writeFile(t, local, "brief.md", "")
	_, e := v.resolveFolder(folder, false)
	wantFailure(t, e, 2, local)
	wantFailure(t, e, 2, committed)
	t.Setenv("FLOW_STORAGE", "typo")
	_, e = newRepoView(repo, os.Getenv).resolveFolder("work", false)
	wantFailure(t, e, 2, "storage setting")
}

func TestContainment(t *testing.T) {
	for _, site := range []string{"docs", ".git/agentics", ".git/agentics/work", ".git/agentics/work/docs", ".git/agentics/locks", ".git/agentics/approved", ".git/agentics/approved/docs"} {
		t.Run(site, func(t *testing.T) {
			repo := newRepo(t)
			outside := t.TempDir()
			path := filepath.Join(repo, site)
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				t.Fatal(err)
			}
			kind := "symlink"
			if runtime.GOOS == "windows" {
				kind = "junction"
			}
			linkDirectory(t, kind, outside, path)
			_, e := newRepoView(repo, os.Getenv).resolveFolder("docs/new", true)
			wantFailure(t, e, 2, "unsafe directory")
			if entries, err := os.ReadDir(outside); err != nil || len(entries) != 0 {
				t.Fatalf("escaped %v, %v", entries, err)
			}
		})
	}
	repo := newRepo(t)
	v := newRepoView(repo, os.Getenv)
	v.discover()
	v.gitDirText = filepath.Join(repo, "metadata")
	if err := os.Mkdir(v.gitDirText, 0700); err != nil {
		t.Fatal(err)
	}
	_, e := v.resolveFolder("metadata/a", true)
	wantFailure(t, e, 2, "Git directory")
	_, e = v.resolveFolder("bad#folder", false)
	wantFailure(t, e, 2, "invalid work folder")
}

func TestCloneLayout(t *testing.T) {
	repo := newRepo(t)
	t.Setenv("FLOW_STORAGE", "local")
	v := newRepoView(repo, os.Getenv)
	base := filepath.Join(repo, ".git", "agentics")
	if err := os.MkdirAll(filepath.Join(base, "work"), 0755); err != nil {
		t.Fatal(err)
	}
	p, e := v.resolveFolder("docs/a", true)
	if e != nil {
		t.Fatal(e)
	}
	for _, dir := range []string{base, filepath.Join(base, "approved"), filepath.Join(base, "locks"), filepath.Join(base, "work"), p.live} {
		fi, err := os.Stat(dir)
		if err != nil || !fi.IsDir() || runtime.GOOS != "windows" && fi.Mode().Perm() != 0700 {
			t.Fatalf("directory %q: %v %v", dir, fi, err)
		}
	}
	if runtime.GOOS == "windows" {
		for _, dir := range []string{v.common(), base, filepath.Join(base, "approved"), filepath.Join(base, "locks"), filepath.Join(base, "work")} {
			t.Run(filepath.Base(dir), func(t *testing.T) {
				foreignOwner(t, dir)
				_, e := v.resolveFolder("docs/a", false)
				wantFailure(t, e, 2, "clone-local directory is not owned by the current user")
			})
		}
	}
}

func topicRepo(t *testing.T) *repoView {
	t.Helper()
	repo := newRepo(t)
	git(t, repo, "switch", "-qc", "topic.1")
	return newRepoView(repo, os.Getenv)
}

const topicKey = "branch.topic.1.agentics-flow"

func TestEnterAndBound(t *testing.T) {
	v := topicRepo(t)
	git(t, v.dir, "config", "branch.deleted.agentics-flow", "work#S2")
	git(t, v.dir, "config", "branch.gone.agentics-flow", "../bad")
	validate := func(plan string, ids []string) *FlowError {
		if plan != filepath.Join(v.dir, "work", "plan.md") || !slices.Equal(ids, []string{"S2", "S1"}) {
			t.Fatalf("validate %s %v", plan, ids)
		}
		return nil
	}
	for _, code := range []int{2, 3} {
		reject := func(string, []string) *FlowError { return failure(code, "slice rejected") }
		wantFailure(t, v.enter("work#s2,S1", reject), code, "slice rejected")
		if got := gitText(v.dir, "config", "--local", "--get", topicKey); got != "" {
			t.Fatalf("invalid slice persisted: %q", got)
		}
	}
	if e := v.enter("work#s2,S1,S2", validate); e != nil {
		t.Fatal(e)
	}
	if got := gitOut(t, v.dir, "config", "--local", "--get", topicKey); got != "work#S2,S1" {
		t.Fatal(got)
	}
	called := false
	action := func(b binding, p folderPaths) *FlowError {
		called = true
		if b.folder != "work" || p.live != filepath.Join(v.dir, "work") {
			t.Fatalf("bound %v %v", b, p)
		}
		for _, name := range []string{"bindings.lock", folderLockName("work")} {
			f, e := openPrivate(filepath.Join(v.common(), "agentics", "locks", name), os.O_RDWR)
			if e != nil {
				t.Fatal(e)
			}
			defer f.Close()
			if got, err := tryLock(f); got || err != nil {
				t.Fatalf("%s not held: %v, %v", name, got, err)
			}
		}
		return nil
	}
	if e := v.withBound(validate, action); e != nil || !called {
		t.Fatalf("bound callback %t %v", called, e)
	}
	git(t, v.dir, "branch", "-c", "copy.name")
	called = false
	for _, e := range []*FlowError{v.withBound(validate, action), v.enter("work#s2,S1", validate)} {
		wantFailure(t, e, 2, "copy.name")
		wantFailure(t, e, 2, "S2")
	}
	if called {
		t.Fatal("colliding mutation ran")
	}
}

func TestMutationGuard(t *testing.T) {
	repo := newRepo(t)
	v := newRepoView(repo, os.Getenv)
	wantFailure(t, v.enter("a", nil), 2, "default branch")
	git(t, repo, "switch", "--detach", "-q")
	_, e := newRepoView(repo, os.Getenv).Close(true)
	wantFailure(t, e, 2, "detached")
	v = topicRepo(t)
	wantFailure(t, v.enter("../a", nil), 2, "invalid work folder")
	wantFailure(t, v.withBound(nil, nil), 2, "no active flow")
	git(t, v.dir, "config", "branch.main.agentics-flow", "Item#S1")
	if foldFolders {
		wantFailure(t, v.enter("item#S2", nil), 2, "spelling")
		writeFile(t, v.dir, "Docs/item/intent.md", "a")
		wantFailure(t, v.enter("docs/item", nil), 2, "spelling")
	}
	git(t, v.dir, "config", "--add", "branch.main.agentics-flow", "another")
	wantFailure(t, v.enter("new", nil), 2, "multiple bindings")
}

func TestCloseAndDiscard(t *testing.T) {
	v := topicRepo(t)
	closeFlow := func(discard bool, want string) {
		t.Helper()
		msg, e := v.Close(discard)
		if e != nil || msg != want {
			t.Fatalf("close %q %v, want %q", msg, e, want)
		}
	}
	closeFlow(false, "no active flow bound to topic.1")
	const closed = "closed: x/y on topic.1"
	dir := filepath.Join(v.common(), "agentics", "approved", "x", "y")
	files := []string{"intent.md", "spec.md", "spec.superseded.md", "plan.md", "brief.md", "spec.md.tmp.123"}
	for _, file := range files {
		writeFile(t, dir, file, "keep")
	}
	writeFile(t, dir, "nested/intent.md", "child")
	writeFile(t, dir, "notes", "untouched")
	git(t, v.dir, "config", topicKey, "x/y")
	closeFlow(false, closed)
	git(t, v.dir, "config", topicKey, "x/y")
	git(t, v.dir, "branch", "-c", "sibling")
	closeFlow(true, closed)
	if got := gitOut(t, v.dir, "config", "branch.sibling.agentics-flow"); got != "x/y" {
		t.Fatal(got)
	}
	git(t, v.dir, "branch", "-D", "sibling")
	git(t, v.dir, "config", topicKey, "x/y")
	for _, file := range files {
		if _, err := os.Stat(filepath.Join(dir, file)); err != nil {
			t.Fatal(err)
		}
	}
	closeFlow(true, closed)
	for _, file := range files {
		if _, err := os.Stat(filepath.Join(dir, file)); !os.IsNotExist(err) {
			t.Fatalf("left %s: %v", file, err)
		}
	}
	for _, file := range []string{"nested/intent.md", "notes"} {
		if _, err := os.Stat(filepath.Join(dir, file)); err != nil {
			t.Fatal(err)
		}
	}
	closeFlow(true, "no active flow bound to topic.1")
}

func TestDiscardRetry(t *testing.T) {
	v := topicRepo(t)
	git(t, v.dir, "config", topicKey, "a/b")
	base := filepath.Join(v.common(), "agentics", "approved")
	path := filepath.Join(base, "a", "b", "intent.md")
	if err := os.MkdirAll(path, 0700); err != nil {
		t.Fatal(err)
	}
	_, e := v.Close(true)
	wantFailure(t, e, 2, "unsafe file")
	if got := gitOut(t, v.dir, "config", topicKey); got != "a/b" {
		t.Fatal(got)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if _, e := v.Close(true); e != nil {
		t.Fatal(e)
	}
	if names, err := os.ReadDir(base); err != nil || len(names) != 0 {
		t.Fatalf("prune %v, %v", names, err)
	}
}

func TestMutationFailures(t *testing.T) {
	outside := newRepoView(t.TempDir(), os.Getenv)
	wantFailure(t, outside.enter("item", nil), 2, "no Git worktree")
	_, e := outside.activeBindings()
	wantFailure(t, e, 1, "list local branches")
	v := topicRepo(t)
	wantFailure(t, v.enter("item#S1", nil), 2, "slice validation")
	git(t, v.dir, "config", topicKey, "item#")
	wantFailure(t, v.enter("item", nil), 2, "invalid slice")
	git(t, v.dir, "config", "--unset", topicKey)
	git(t, v.dir, "tag", "topic.1")
	if e := newRepoView(v.dir, os.Getenv).enter("item", nil); e != nil {
		t.Fatal(e)
	}
	if got := gitOut(t, v.dir, "config", topicKey); got != "item" {
		t.Fatalf("wrong branch %q", got)
	}
	for _, root := range []string{v.dir, filepath.Join(v.common(), "agentics", "work")} {
		path := filepath.Join(root, "item", "intent.md")
		if err := os.MkdirAll(path, 0700); err != nil {
			t.Fatal(err)
		}
		wantFailure(t, v.enter("item", nil), 2, "unsafe file")
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{folderLockName("item"), "bindings.lock"} {
		lock := filepath.Join(v.common(), "agentics", "locks", name)
		if err := os.Remove(lock); err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(lock, 0700); err != nil {
			t.Fatal(err)
		}
		wantFailure(t, v.enter("item", nil), 2, "unsafe file")
		_, e = v.Close(true)
		wantFailure(t, e, 2, "unsafe file")
	}
}

func TestBindingConfigWriteFailure(t *testing.T) {
	v := topicRepo(t)
	git(t, v.dir, "config", topicKey, "first")
	writeFile(t, v.common(), "config.lock", "")
	wantFailure(t, v.enter("second", nil), 1, "set binding")
	_, e := v.Close(false)
	wantFailure(t, e, 1, "unset binding")
	if got := gitOut(t, v.dir, "config", topicKey); got != "first" {
		t.Fatal(got)
	}
}

func TestExistingOtherStoreSpelling(t *testing.T) {
	if !foldFolders {
		t.Skip("case-sensitive platform")
	}
	v := topicRepo(t)
	writeFile(t, v.common(), "agentics/work/Item/unrelated", "")
	wantFailure(t, v.enter("item", nil), 2, "spelling")
}

func TestWindowsAliasRejected(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows aliases")
	}
	for _, name := range []string{"work.", "docs/.git.", "aux", "dir/con"} {
		t.Run(name, func(t *testing.T) { wantFailure(t, validateFolder(name), 2, "invalid work folder") })
	}
}

func TestLinkedCheckoutBindings(t *testing.T) {
	v := topicRepo(t)
	git(t, v.dir, "config", "agentics.flowStorage", "local")
	dir := filepath.Join(t.TempDir(), "linked")
	git(t, v.dir, "worktree", "add", "-qb", "other", dir)
	other := newRepoView(dir, os.Getenv)
	valid := func(string, []string) *FlowError { return nil }
	if e := v.enter("projects/task#S1", valid); e != nil {
		t.Fatal(e)
	}
	wantFailure(t, other.enter("projects/task#S1", valid), 2, "topic.1")
	if e := other.enter("projects/task#S2", valid); e != nil {
		t.Fatal(e)
	}
	if e := other.withBound(valid, func(_ binding, p folderPaths) *FlowError {
		if p.live != filepath.Join(v.common(), "agentics", "work", "projects", "task") {
			t.Fatalf("linked path %s", p.live)
		}
		writeFile(t, p.live, "intent.md", "approved")
		_, e := p.approve([]string{"intent"}, false, BatchValidateFuncs{})
		return e
	}); e != nil {
		t.Fatal(e)
	}
	if _, e := other.Close(true); e != nil {
		t.Fatal(e)
	}
	if e := v.withBound(valid, func(_ binding, p folderPaths) *FlowError {
		checkSnapshot(t, p, "intent", "approved\n")
		return nil
	}); e != nil {
		t.Fatal(e)
	}
}
