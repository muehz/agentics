package flow

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// repoViewCase is a repository state a view is read in. build returns the
// directory the view runs in; for the no-repository case it is a plain
// directory, and the test runs from it too, because a command with an empty
// top level runs Git in the process directory.
type repoViewCase struct {
	name  string
	build func(t *testing.T) string
}

func TestStartupSummaryNeverStartsGit(t *testing.T) {
	check := func(t *testing.T, dir, want string) {
		t.Helper()
		starts := countCost(t)
		got := StartupSummary(dir, os.Getenv)
		if got != want || len(starts.gitStarts) != 0 {
			t.Errorf("summary %q, Git starts %v; want %q with no Git starts", got, starts.gitStarts, want)
		}
	}
	t.Run("outside", func(t *testing.T) { check(t, t.TempDir(), "") })
	t.Run("default and detached", func(t *testing.T) {
		dir := newRepo(t)
		git(t, dir, "config", "branch.main.agentics-flow", "work")
		check(t, dir, "")
		git(t, dir, "switch", "--detach", "-q")
		check(t, dir, "")
	})
	t.Run("exact branch and quoted slice", func(t *testing.T) {
		dir := topicRepo(t).dir
		git(t, dir, "config", "branch.Topic.1.agentics-flow", "other")
		check(t, dir, "")
		git(t, dir, "config", topicKey, "docs/Work")
		check(t, dir, "Flow: Work · intent")
		if _, err := os.Stat(filepath.Join(dir, ".git", "agentics")); !os.IsNotExist(err) {
			t.Fatalf("unexpected clone-local directory: %v", err)
		}
		writeFile(t, dir, "docs/Work/plan.md", "derived-from: none\n"+sliced)
		git(t, dir, "config", topicKey, "docs/Work#S1")
		git(t, dir, "pack-refs", "--all")
		check(t, dir, "Flow: Work[S1] · decompose")
	})
	t.Run("linked worktree with local storage", func(t *testing.T) {
		dir := newRepo(t)
		linked := filepath.Join(physicalTempDir(t), "linked")
		git(t, dir, "worktree", "add", "-q", "-b", "topic.1", linked)
		git(t, dir, "config", topicKey, "work")
		git(t, dir, "config", "agentics.flowStorage", "local")
		t.Setenv("FLOW_STORAGE", "committed")
		put(t, dir, "agentics/work/work/plan.md", "derived-from: none\n"+sliced)
		check(t, linked, "Flow: work · decompose")
		writeFile(t, linked, "work/plan.md", sliced)
		check(t, linked, "")
	})
	const bound = "[branch \"topic.1\"]\nagentics-flow = work\n"
	for _, tc := range []struct{ name, file, body string }{
		{"duplicate binding", "config", bound + bound},
		{"implicit boolean", "config", "[branch \"topic.1\"]\nagentics-flow\n"},
		{"duplicate storage", "config", bound + "[agentics]\nflowStorage=local\nflowStorage=committed\n"},
		{"malformed config", "config", bound + "[broken\n"},
		{"unsupported include", "config", bound + "[include]\npath = other\n"},
		{"invalid HEAD", "HEAD", "ref: refs/heads/../topic.1\n"},
		{"broken branch", "refs/heads/topic.1", "broken\n"},
		{"broken default", "refs/remotes/origin/HEAD", "broken\n"},
		{"broken packed refs", "packed-refs", "broken\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := topicRepo(t).dir
			put(t, dir, "config", bound)
			put(t, dir, tc.file, tc.body)
			check(t, dir, "")
		})
	}
	t.Run("invalid storage", func(t *testing.T) {
		dir := topicRepo(t).dir
		git(t, dir, "config", topicKey, "work")
		t.Setenv("FLOW_STORAGE", "invalid")
		check(t, dir, "")
	})
}

func repoViewCases() []repoViewCase {
	return []repoViewCase{
		{"no-repository", func(t *testing.T) string {
			dir, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			t.Chdir(dir)
			return dir
		}},
		{"detached-head", func(t *testing.T) string {
			repo := newRepo(t)
			git(t, repo, "checkout", "-q", "--detach")
			return repo
		}},
		{"feature-branch", func(t *testing.T) string {
			repo := newRepo(t)
			git(t, repo, "checkout", "-q", "-b", "feature")
			return repo
		}},
		{"main-with-origin-head", func(t *testing.T) string {
			repo := newRepo(t)
			git(t, repo, "update-ref", "refs/remotes/origin/main", "HEAD")
			git(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
			return repo
		}},
		{"master-without-remote", func(t *testing.T) string {
			repo := newRepo(t)
			git(t, repo, "branch", "-m", "master")
			return repo
		}},
		{"linked-worktree", func(t *testing.T) string {
			repo := newRepo(t)
			linked := filepath.Join(t.TempDir(), "linked")
			git(t, repo, "worktree", "add", "-q", "-b", "side", linked)
			resolved, err := filepath.EvalSymlinks(linked)
			if err != nil {
				t.Fatal(err)
			}
			return resolved
		}},
		{"repository-subdirectory", func(t *testing.T) string {
			repo := newRepo(t)
			sub := filepath.Join(repo, "deep", "down")
			if err := os.MkdirAll(sub, 0o755); err != nil {
				t.Fatal(err)
			}
			return sub
		}},
	}
}

func errText(err error) string {
	if err == nil {
		return "<nil>"
	}
	return err.Error()
}

// repoFacts is what a repository view answers, as literal values.
type repoFacts struct {
	top, root, branch, defaultRef, common string
	onDefault                             bool
}

// linkedCommon reads the common directory of a linked worktree from the
// pointer file Git leaves in it, which names the worktree's own directory
// inside the common one.
func linkedCommon(t *testing.T, worktree string) string {
	t.Helper()
	body, err := os.ReadFile(filepath.Join(worktree, ".git"))
	if err != nil {
		t.Fatal(err)
	}
	pointer, ok := strings.CutPrefix(strings.TrimSpace(string(body)), "gitdir: ")
	if !ok {
		t.Fatalf("not a worktree pointer: %q", body)
	}
	return filepath.Dir(filepath.Dir(filepath.FromSlash(pointer)))
}

// TestRepoViewFacts pins each method of the view as a literal value per
// repository state, and the storage reading per setting, with the error text.
func TestRepoViewFacts(t *testing.T) {
	// plain is a repository on main with no remote: its own .git is the common
	// directory.
	plain := func(top, branch, ref string, onDefault bool) repoFacts {
		return repoFacts{top: filepath.ToSlash(top), root: top, branch: branch, defaultRef: ref,
			common: filepath.Join(top, ".git"), onDefault: onDefault}
	}
	want := map[string]func(t *testing.T, dir string) repoFacts{
		"no-repository": func(t *testing.T, dir string) repoFacts {
			return repoFacts{root: dir, onDefault: true}
		},
		"detached-head": func(t *testing.T, dir string) repoFacts { return plain(dir, "", "main", true) },
		"feature-branch": func(t *testing.T, dir string) repoFacts {
			return plain(dir, "feature", "main", false)
		},
		"main-with-origin-head": func(t *testing.T, dir string) repoFacts {
			return plain(dir, "main", "origin/main", true)
		},
		"master-without-remote": func(t *testing.T, dir string) repoFacts {
			return plain(dir, "master", "master", true)
		},
		"linked-worktree": func(t *testing.T, dir string) repoFacts {
			return repoFacts{top: filepath.ToSlash(dir), root: dir, branch: "side", defaultRef: "main",
				common: linkedCommon(t, dir)}
		},
		"repository-subdirectory": func(t *testing.T, dir string) repoFacts {
			top := filepath.Dir(filepath.Dir(dir))
			return plain(top, "main", "main", true)
		},
	}
	for _, c := range repoViewCases() {
		t.Run(c.name, func(t *testing.T) {
			if c.name != "no-repository" {
				t.Parallel()
			}
			wantFacts, ok := want[c.name]
			if !ok {
				t.Fatalf("no expected facts for %s", c.name)
			}
			dir := c.build(t)
			w := wantFacts(t, dir)
			view := newRepoView(dir, func(string) string { return "" })
			got := repoFacts{top: view.top(), root: view.root(), branch: view.branch(), defaultRef: view.defaultRef(),
				common: view.common(), onDefault: view.onDefault()}
			if got != w {
				t.Errorf("facts:\n got  %+v\n want %+v", got, w)
			}
			if setting, err := view.storage(); setting != storageCommitted || err != nil {
				t.Errorf("storage() = %q, %v; want %q, nil", setting, err, storageCommitted)
			}
		})
	}

	for _, c := range []struct {
		name, config, env string
		want, wantErr     string
	}{
		{name: "none", want: "committed"},
		{name: "environment", env: "local", want: "local"},
		{name: "config", config: "local", want: "local"},
		{name: "both", config: "committed", env: "local", want: "committed"},
		{name: "invalid-config", config: "shared",
			wantErr: `flow: storage setting "shared" from Git config agentics.flowStorage is invalid; use committed or local`},
		{name: "invalid-environment", env: "Local",
			wantErr: `flow: storage setting "Local" from FLOW_STORAGE is invalid; use committed or local`},
		{name: "invalid-in-each", config: "shared", env: "Local",
			wantErr: `flow: storage setting "shared" from Git config agentics.flowStorage is invalid; use committed or local`},
	} {
		t.Run("storage-"+c.name, func(t *testing.T) {
			t.Parallel()
			repo := newRepo(t)
			if c.config != "" {
				git(t, repo, "config", "agentics.flowStorage", c.config)
			}
			getenv := func(key string) string {
				if key == "FLOW_STORAGE" {
					return c.env
				}
				return ""
			}
			got, err := newRepoView(repo, getenv).storage()
			if got != c.want || (c.wantErr == "" && err != nil) || (c.wantErr != "" && errText(err) != c.wantErr) {
				t.Fatalf("storage() = %q, %v; want %q, %q", got, err, c.want, c.wantErr)
			}
		})
	}
}

func TestRepoViewAsksOnce(t *testing.T) {
	for _, c := range repoViewCases() {
		t.Run(c.name, func(t *testing.T) {
			dir := c.build(t)
			if c.name == "no-repository" {
				// The fast path answers here only by walking to the root, and it
				// leaves a filesystem boundary to Git. The temporary directory can
				// be a mount of its own, such as a tmpfs.
				old := deviceOf
				t.Cleanup(func() { deviceOf = old })
				deviceOf = func(string) (uint64, bool) { return 0, true }
			}
			trace := filepath.Join(t.TempDir(), "trace.txt")
			t.Setenv("GIT_TRACE", trace)
			view := newRepoView(dir, os.Getenv)
			if body, _ := os.ReadFile(trace); len(body) != 0 {
				t.Fatalf("building the view started Git:\n%s", body)
			}
			for range 2 {
				view.top()
				view.root()
				view.branch()
				view.defaultRef()
				view.onDefault()
				view.common()
				view.storage()
			}
			body, err := os.ReadFile(trace)
			if err != nil && !errors.Is(err, os.ErrNotExist) {
				t.Fatal(err)
			}
			seen := map[string]int{}
			for _, line := range strings.Split(string(body), "\n") {
				if _, command, ok := strings.Cut(line, "built-in: git "); ok {
					seen[strings.TrimSpace(command)]++
				}
			}
			for command, n := range seen {
				if n != 1 {
					t.Errorf("git %s ran %d times, want at most once", command, n)
				}
			}
			// Fast path avoids spawning Git for standard repositories.
			if len(seen) != 0 {
				t.Errorf("fast path spawned unexpected Git commands: %v\ntrace:\n%s", seen, body)
			}
		})
		t.Run(c.name+"-git-fallback", func(t *testing.T) {
			dir := c.build(t)
			trace := filepath.Join(t.TempDir(), "trace.txt")
			t.Setenv("GIT_TRACE", trace)
			// Force the Tier 1 Git fallback path to verify every Git query still runs at most once.
			t.Setenv("GIT_CONFIG_COUNT", "1")
			t.Setenv("GIT_CONFIG_KEY_0", "flow.testFallback")
			t.Setenv("GIT_CONFIG_VALUE_0", "1")
			view := newRepoView(dir, os.Getenv)
			if body, _ := os.ReadFile(trace); len(body) != 0 {
				t.Fatalf("building the view started Git:\n%s", body)
			}
			for range 2 {
				view.top()
				view.root()
				view.branch()
				view.defaultRef()
				view.onDefault()
				view.common()
				view.storage()
			}
			body, err := os.ReadFile(trace)
			if err != nil {
				t.Fatal(err)
			}
			seen := map[string]int{}
			for _, line := range strings.Split(string(body), "\n") {
				if _, command, ok := strings.Cut(line, "built-in: git "); ok {
					seen[strings.TrimSpace(command)]++
				}
			}
			if len(seen) == 0 {
				t.Fatalf("the fallback trace names no Git command:\n%s", body)
			}
			for command, n := range seen {
				if n != 1 {
					t.Errorf("git %s ran %d times, want once", command, n)
				}
			}
			for _, want := range []string{"rev-parse --show-toplevel --git-common-dir --git-dir", "config --get agentics.flowStorage"} {
				if seen[want] != 1 {
					t.Errorf("git %s ran %d times, want once; trace:\n%s", want, seen[want], body)
				}
			}
		})
	}
}

func TestBindingsShareRepositoryDiscovery(t *testing.T) {
	repo := newRepo(t)
	git(t, repo, "switch", "-qc", "topic")
	git(t, repo, "config", "branch.topic.agentics-flow", "docs/work")
	t.Setenv("GIT_CONFIG_COUNT", "0")
	c := countCost(t)
	v := newRepoView(repo, os.Getenv)
	bindings, e := v.activeBindings()
	if e != nil || bindings[v.branch()].folder != "docs/work" {
		t.Fatalf("bindings %v, %v", bindings, e)
	}
	if _, e := v.resolveFolder("docs/work", false); e != nil {
		t.Fatal(e)
	}
	if c.gitStarts["rev-parse"] != 1 || c.gitStarts["for-each-ref"] != 1 {
		t.Fatalf("Git starts = %v", c.gitStarts)
	}
}

func TestRepoViewMembership(t *testing.T) {
	repo := newRepo(t)
	sub := filepath.Join(repo, "one", "two")
	nested := filepath.Join(repo, "other")
	if err := os.MkdirAll(sub, 0700); err != nil {
		t.Fatal(err)
	}
	git(t, repo, "init", "-q", nested)
	for _, fallback := range []bool{false, true} {
		if fallback {
			t.Setenv("GIT_CONFIG_COUNT", "0")
		}
		v := newRepoView(sub, os.Getenv)
		if got := v.resolvedTop(); got != repo {
			t.Fatalf("resolved root %q, want %q", got, repo)
		}
		for range 2 {
			if !v.holds(repo) || !v.holds(sub) || v.holds(nested) || v.holds("") || v.holds(filepath.Dir(repo)) {
				t.Fatalf("checkout membership wrong (fallback=%t)", fallback)
			}
		}
	}
	v := newRepoView(filepath.Join(repo, ".git"), os.Getenv)
	if v.top() != "" || v.common() != filepath.Join(repo, ".git") {
		t.Fatalf("inside .git: %q %q", v.top(), v.common())
	}
}

func TestPackedBranchDiscovery(t *testing.T) {
	repo := newRepo(t)
	const sha = "0123456789abcdef0123456789abcdef01234567"
	const head = sha + " refs/heads/"
	const a = head + "aaa\n"
	const b = head + "bbb\n"
	const c = head + "ccc\n"
	const peel = "^" + sha + "\n"
	for _, data := range []string{"\n", a + "no newline", a + "\r\n", a + a, c + b + a + c, peel, a + "^bad\n", sha + " heads/main\n", head + "bad name\n", "g" + a[1:]} {
		if valid, _ := validatePackedRefs([]byte(data)); valid {
			t.Errorf("accepted malformed refs %q", data)
		}
	}
	for _, tc := range []struct {
		body   string
		sorted bool
	}{{a + b + c, true}, {c + b + a, false}} {
		writeFile(t, repo, ".git/packed-refs", "# pack-refs with: peeled\n"+tc.body+peel)
		v := newRepoView(repo, os.Getenv)
		v.discover()
		for _, key := range []string{"aaa", "bbb", "ccc", "aa", "aaaa", "aab", "zzzz"} {
			shaGot, state := v.readRef("refs/heads/" + key)
			if key == "aaa" || key == "bbb" || key == "ccc" {
				if shaGot != sha || state != refHeld {
					t.Errorf("ref %s = %q %v", key, shaGot, state)
				}
			} else if state != refAbsent {
				t.Errorf("missing %s = %v", key, state)
			}
		}
		if v.packedSorted != tc.sorted {
			t.Errorf("sorted = %t, want %t", v.packedSorted, tc.sorted)
		}
	}
}
func TestDefaultRefDisambiguation(t *testing.T) {
	for _, ref := range []string{"origin/main", "remotes/origin/main", "refs/remotes/origin/main", "main", "refs/heads/main"} {
		if !isDefaultBranch("main", ref) || isDefaultBranch("feature", ref) {
			t.Errorf("default %q", ref)
		}
	}
	if !isDefaultBranch("refs/heads/main", "origin/main") || isDefaultBranch("main", "refs/heads/origin/main") {
		t.Error("heads ref confused with a remote")
	}
}

func TestDiscardKeepsUnrelatedTempFiles(t *testing.T) {
	root := physicalTempDir(t)
	writeFile(t, root, "work/unrelated.tmp.123", "keep")
	if e := discardSnapshots(root, "work"); e != nil {
		t.Fatal(e)
	}
	if _, err := os.Stat(filepath.Join(root, "work", "unrelated.tmp.123")); err != nil {
		t.Fatal(err)
	}
}
