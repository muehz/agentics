package flow

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestMeasuredFlowCost(t *testing.T) {
	// Exclude the once-per-suite setup even when this test runs alone.
	if _, err := templateRepo(); err != nil {
		t.Fatal(err)
	}
	for _, approveAt := range []int{2, 1} {
		t.Run(fmt.Sprintf("approve-v%d", approveAt), func(t *testing.T) {
			// Fixture commands rebuild their environment from suite.gitConfig,
			// while Git invoked by flow inherits the process environment.
			// Keep this serial and trace both paths for just this fixture.
			dir := t.TempDir()
			trace := filepath.Join(dir, "events.json")
			config := filepath.Join(dir, "gitconfig")
			git(t, dir, "config", "--file", config, "trace2.eventTarget", filepath.ToSlash(trace))
			original := suite.gitConfig
			t.Cleanup(func() { suite.gitConfig = original })
			suite.gitConfig = config
			t.Setenv("GIT_TRACE2_EVENT", filepath.ToSlash(trace))

			repo, approved := boundRepo(t, approveAt)
			starts := 0
			for _, line := range readLines(t, trace) {
				var event struct {
					Event string `json:"event"`
					SID   string `json:"sid"`
				}
				if err := json.Unmarshal([]byte(line), &event); err != nil {
					t.Fatal(err)
				}
				if event.Event == "start" && !strings.Contains(event.SID, "/") {
					starts++
				}
			}
			// Allow ordinary commits through approval, a batch for the tail,
			// and Git lookups, but no per-revision add/commit loop.
			if starts == 0 || starts > 12 {
				t.Errorf("boundRepo started %d top-level Git processes, want 1..12 for 21 revisions", starts)
			}

			const spec = folderX + "/spec.md"
			const state = folderX + "/state.tsv"
			history := strings.Fields(gitOut(t, repo, "rev-list", "--reverse", "HEAD"))
			if len(history) != 22 || history[approveAt] != approved {
				t.Fatalf("want init and 21 revisions with %s at v%d, got %v", approved, approveAt, history)
			}
			if got := gitOut(t, repo, "rev-list", "HEAD", "--", state); got != approved {
				t.Fatalf("state history = %q, want only approved commit %s", got, approved)
			}
			var requests, want strings.Builder
			for i, sha := range history[1:] {
				fmt.Fprintf(&requests, "%s:%s\n", sha, spec)
				body := fmt.Sprintf("v%d\n", i+1)
				fmt.Fprintf(&want, "blob %d\n%s\n", len(body), body)
			}
			got, err := gitBytes(repo, []byte(requests.String()), "cat-file", "--batch=%(objecttype) %(objectsize)")
			if err != nil || string(got) != want.String() {
				t.Fatalf("want spec revisions v1 through v21, got %q (%v)", got, err)
			}
			hash := sha256Hex(fmt.Sprintf("v%d\n", approveAt))
			rows := stateRowsIn(t, filepath.Join(repo, state))
			if len(rows) != 1 || rows[0][3] != "approve" || rows[0][4] != "spec.md" ||
				rows[0][5] != "ok" || rows[0][7] != "text="+hash {
				t.Fatalf("want one approval for v%d, got %q", approveAt, rows)
			}
			receipt := rows[0][0] + "\tapprove\t" + folderX + "\tspec.md\t" + hash
			if lines := readLines(t, ledgerPathOf(repo)); !slices.Equal(lines, []string{receipt}) {
				t.Fatalf("approval receipts = %q, want %q", lines, receipt)
			}
			if status := gitOut(t, repo, "status", "--porcelain", "--untracked-files=all"); status != " M "+spec {
				t.Fatalf("want only an unstaged spec edit, got %q", status)
			}
			if body, err := os.ReadFile(filepath.Join(repo, spec)); err != nil || string(body) != "v22\n" {
				t.Fatalf("working spec = %q (%v), want v22", body, err)
			}
		})
	}
}

func TestBatchAncestryEdgeCases(t *testing.T) {
	t.Run("all-ancestors-fast-path-and-tag-peeling", func(t *testing.T) {
		repo := newRepo(t)
		var shas []string
		for i := range 5 {
			writeFile(t, repo, fmt.Sprintf("f%d.txt", i), fmt.Sprintf("v%d\n", i))
			commitAll(t, repo, fmt.Sprintf("c%d", i))
			shas = append(shas, gitOut(t, repo, "rev-parse", "HEAD"))
		}
		git(t, repo, "tag", "-a", "v1", "-m", "annotated tag", shas[2])
		blobSHA := gitOut(t, repo, "rev-parse", "HEAD:f0.txt")
		treeSHA := gitOut(t, repo, "rev-parse", "HEAD^{tree}")

		revs := []string{shas[0], shas[1][:10], "v1", shas[4], "0000000000000000000000000000000000000000", blobSHA, treeSHA, "-option", ""}
		c := countCost(t)
		headSHA, resolved, ok := batchResolveCommits(repo, revs)
		if !ok || headSHA != shas[4] {
			t.Fatalf("batchResolveCommits: ok=%v head=%q want %q", ok, headSHA, shas[4])
		}
		if resolved[shas[0]] != shas[0] || resolved[shas[1][:10]] != shas[1] || resolved["v1"] != shas[2] || resolved[shas[4]] != shas[4] {
			t.Fatalf("resolved = %v", resolved)
		}
		for _, bad := range []string{"0000000000000000000000000000000000000000", blobSHA, treeSHA, "-option", ""} {
			if _, exists := resolved[bad]; exists {
				t.Errorf("non-commit %q resolved unexpectedly", bad)
			}
		}
		resolvedList := make([]string, 0, len(resolved))
		for _, full := range resolved {
			resolvedList = append(resolvedList, full)
		}
		anc := batchIsAncestor(repo, resolvedList, headSHA)
		for _, sha := range []string{shas[0], shas[1], shas[2], shas[4]} {
			if !anc[sha] {
				t.Errorf("expected %s to be ancestor of HEAD", sha)
			}
		}
		if c.gitStarts["cat-file"] != 1 || c.gitStarts["merge-base"] != 1 || c.gitStarts["rev-list"] != 0 {
			t.Errorf("unexpected git starts on all-ancestor fast path: %v", c.gitStarts)
		}
	})

	t.Run("mixed-rebased-and-orphan-and-head-behind", func(t *testing.T) {
		repo := newRepo(t)
		base := gitOut(t, repo, "rev-parse", "HEAD")
		writeFile(t, repo, "a.txt", "a\n")
		commitAll(t, repo, "a")
		anc1 := gitOut(t, repo, "rev-parse", "HEAD")

		// Create diverged branch with chained non-ancestors.
		git(t, repo, "switch", "-q", "-c", "side")
		writeFile(t, repo, "s1.txt", "1\n")
		commitAll(t, repo, "s1")
		side1 := gitOut(t, repo, "rev-parse", "HEAD")
		writeFile(t, repo, "s2.txt", "2\n")
		commitAll(t, repo, "s2")
		side2 := gitOut(t, repo, "rev-parse", "HEAD")

		// Create disconnected orphan branch.
		git(t, repo, "checkout", "-q", "--orphan", "orphan")
		git(t, repo, "rm", "-rf", "-q", ".")
		writeFile(t, repo, "o1.txt", "o1\n")
		commitAll(t, repo, "o1")
		orp1 := gitOut(t, repo, "rev-parse", "HEAD")
		writeFile(t, repo, "o2.txt", "o2\n")
		commitAll(t, repo, "o2")
		orp2 := gitOut(t, repo, "rev-parse", "HEAD")

		// Return to main and add a commit so HEAD is ahead of anc1.
		git(t, repo, "switch", "-q", "main")
		writeFile(t, repo, "m2.txt", "m2\n")
		commitAll(t, repo, "m2")
		head := gitOut(t, repo, "rev-parse", "HEAD")

		anc := batchIsAncestor(repo, []string{base, anc1, side1, side2, orp1, orp2}, head)
		for _, wantTrue := range []string{base, anc1, head} {
			if !anc[wantTrue] {
				t.Errorf("expected %s to be ancestor of %s", wantTrue, head)
			}
		}
		for _, wantFalse := range []string{side1, side2, orp1, orp2} {
			if anc[wantFalse] {
				t.Errorf("expected %s NOT to be ancestor of %s", wantFalse, head)
			}
		}

		// Exercise HEAD reset behind recorded commits (targetSHA not in independent set).
		ancBehind := batchIsAncestor(repo, []string{base, side1, side2, head}, anc1)
		if !ancBehind[base] || !ancBehind[anc1] {
			t.Errorf("expected base and anc1 to be ancestors of anc1: %v", ancBehind)
		}
		for _, descendant := range []string{side1, side2, head} {
			if ancBehind[descendant] {
				t.Errorf("descendant %s must not be ancestor of %s", descendant, anc1)
			}
		}

		// Exercise >cap fallback by lowering ancestryRevListCap temporarily.
		origCap := ancestryRevListCap
		ancestryRevListCap = 1
		defer func() { ancestryRevListCap = origCap }()
		ancCapped := batchIsAncestor(repo, []string{base, anc1, side1, side2, orp1, orp2}, head)
		if !ancCapped[base] || !ancCapped[anc1] || ancCapped[side1] || ancCapped[side2] || ancCapped[orp1] || ancCapped[orp2] {
			t.Errorf("capped fallback mismatch: %v", ancCapped)
		}
	})

	t.Run("unborn-head", func(t *testing.T) {
		dir := t.TempDir()
		git(t, dir, "init", "-q", "-b", "main")
		headSHA, resolved, ok := batchResolveCommits(dir, []string{"HEAD"})
		if ok || headSHA != "" || resolved != nil {
			t.Fatalf("unborn HEAD: ok=%v head=%q resolved=%v", ok, headSHA, resolved)
		}
	})
}

func TestAuditRebasedShortCircuitsPatchIDBeforeLowerLayer(t *testing.T) {
	repo, _ := auditRepo(t)
	// Create 6 task commits on topic, log verify auto for each.
	writePlan(t, repo, "# Plan\n\n### Task 1: Work\n\n**ID:** task-1\n\n**Files:**\n\n- Create: `src/`\n")
	for i := range 6 {
		file := fmt.Sprintf("src/f%d.txt", i)
		commitFile(t, repo, file, fmt.Sprintf("body-%d\n", i), fmt.Sprintf("task %d", i))
		logOK(t, repo, auditFolder, "execute", "verify", fmt.Sprintf("task-%d", i), "ok", "green", "auto", "execute go")
	}
	// Advance main and rebase topic onto the new main so every recorded SHA is non-ancestor.
	git(t, repo, "switch", "-q", "main")
	newBase := commitFile(t, repo, "unrelated.txt", "base\n", "advance main")
	git(t, repo, "switch", "-q", "topic")
	git(t, repo, "rebase", "-q", "main")

	c := countCost(t)
	res := runFlow(t, repo, nil, "audit", "--folder", auditFolder, "--base", newBase)
	mustExit(t, res, 0, "rebased audit")
	if !strings.Contains(res.stdout, "audit: clean\n") {
		t.Fatalf("expected clean rebased audit, got:\n%s", res.stdout)
	}
	// Reordered patchIDs short-circuit avoids lowerLayer per-row merge-base and cat-file -e.
	if c.gitStarts["cat-file"] > 1 {
		t.Errorf("expected at most 1 cat-file call on rebased audit, got %d (%v)", c.gitStarts["cat-file"], c.gitStarts)
	}
	if c.gitStarts["merge-base"] > 2 {
		t.Errorf("expected at most 2 merge-base calls on rebased audit, got %d (%v)", c.gitStarts["merge-base"], c.gitStarts)
	}
}

func TestCleanBoundStatusAndAuditSkipPatchID(t *testing.T) {
	repo, base := auditRepo(t)
	writePlan(t, repo, "# Plan\n\n### Task 1: Work\n\n**ID:** task-1\n\n**Files:**\n\n- Create: `src/`\n")
	for i := range 4 {
		commitFile(t, repo, fmt.Sprintf("src/t%d.txt", i), fmt.Sprintf("t%d\n", i), fmt.Sprintf("t%d", i))
		logOK(t, repo, auditFolder, "execute", "verify", fmt.Sprintf("task-%d", i), "ok", "green", "auto", "execute go")
	}

	c := countCost(t)
	res := runFlow(t, repo, nil, "status", "--folder", auditFolder)
	mustExit(t, res, 0, "clean bound status")
	if c.gitStarts["patch-id"] != 0 {
		t.Errorf("clean bound status spawned patch-id %d times, want 0 (%v)", c.gitStarts["patch-id"], c.gitStarts)
	}

	c.reset()
	res = runFlow(t, repo, nil, "audit", "--folder", auditFolder, "--base", base)
	mustExit(t, res, 0, "clean bound audit")
	if !strings.Contains(res.stdout, "audit: clean\n") {
		t.Fatalf("expected audit: clean, got:\n%s", res.stdout)
	}
	if c.gitStarts["patch-id"] != 0 {
		t.Errorf("clean bound audit spawned patch-id %d times, want 0 (%v)", c.gitStarts["patch-id"], c.gitStarts)
	}
}

// The unassigned state file keeps the rows of every small fix, so an audit that
// diffed the commit of each would cost more with every fix the repository had.
func TestSmallFixAuditReadsNoOtherBranchesCommits(t *testing.T) {
	repo, base := smallFixRepo(t, "fix/a")
	git(t, repo, "switch", "-q", "-c", "fix/b", "main")
	logSkip(t, repo, "fix/b", base)
	for i := range 3 {
		other := commitFile(t, repo, fmt.Sprintf("src/b%d.txt", i), fmt.Sprintf("b%d\n", i), fmt.Sprintf("fix b%d", i))
		logOK(t, repo, unassignedFolder, "execute", "commit", "user", "ok", "user commit", "auto:"+other, "gate go")
	}
	git(t, repo, "switch", "-q", "fix/a")
	logVerifyFix(t, repo, "ok", commitFile(t, repo, "src/a.txt", "a\n", "fix a"))

	c := countCost(t)
	wantLines(t, auditOf(t, repo, "flow: row 6: included (matching commit)\n", "--base", base), []string{smallFixNote, "audit: clean"})
	if c.gitStarts["show"] != 0 {
		t.Errorf("the audit of fix/a diffed the commits of fix/b: %v", c.gitStarts)
	}
}

func TestBatchPatchIDsOfMultipleAndMissingFallback(t *testing.T) {
	t.Parallel()
	repo := newRepo(t)
	var shas []string
	for i := range 3 {
		writeFile(t, repo, fmt.Sprintf("b%d.txt", i), fmt.Sprintf("body %d\n", i))
		commitAll(t, repo, fmt.Sprintf("b%d", i))
		shas = append(shas, gitOut(t, repo, "rev-parse", "HEAD"))
	}
	got := batchPatchIDsOf(repo, shas)
	for _, sha := range shas {
		want := strings.ToLower(patchIDOf(repo, sha))
		if got[sha] != want || want == "" {
			t.Errorf("batchPatchIDsOf[%s] = %q, want %q", sha, got[sha], want)
		}
	}
	// A missing SHA loses no valid one.
	missing := "0000000000000000000000000000000000000001"
	mixed := batchPatchIDsOf(repo, []string{shas[0], missing, shas[2]})
	if mixed[shas[0]] != got[shas[0]] || mixed[shas[2]] != got[shas[2]] || mixed[missing] != "" {
		t.Errorf("mixed batchPatchIDsOf = %v", mixed)
	}
}

// Windows refuses a command line of 32,767 characters, which some 800 SHA-1
// names fill, and a branch rebased since its rows were written names commits
// this clone no longer has. Neither may start Git once per commit.
func TestBatchPatchIDsOfALongHistory(t *testing.T) {
	repo := newRepo(t)
	const commits = 900
	var stream strings.Builder
	for i := range commits {
		fmt.Fprintf(&stream, "commit refs/heads/long\ncommitter t <t@example.com> %d +0000\ndata 1\nc\nM 100644 inline f\ndata %d\n%d\n", 1790000000+i, len(strconv.Itoa(i)), i)
	}
	if _, err := gitBytes(repo, []byte(stream.String()), "fast-import", "--quiet"); err != nil {
		t.Fatal(err)
	}
	shas := strings.Fields(gitOut(t, repo, "rev-list", "refs/heads/long"))
	if len(shas) != commits {
		t.Fatalf("%d commits, want %d", len(shas), commits)
	}
	missing := strings.Repeat("0", 39) + "1"
	c := countCost(t)
	got := batchPatchIDsOf(repo, append([]string{missing}, shas...))
	ids := map[string]bool{}
	for _, sha := range shas {
		ids[got[sha]] = true
	}
	if len(ids) != commits || ids[""] || got[missing] != "" {
		t.Errorf("%d patch-ids for %d commits, one empty: %v, missing commit: %q", len(ids), commits, ids[""], got[missing])
	}
	if starts := c.gitStarts["show"]; starts < 2 || starts > 10 {
		t.Errorf("%d commits started git show %d times, want a few bounded batches", commits, starts)
	}
}

func TestSinglePassGitLogAndInspectCommitEdgeCases(t *testing.T) {
	t.Parallel()
	repo := t.TempDir()
	t.Cleanup(func() { makeGitObjectsWritable(repo) })
	git(t, repo, "init", "-q", "-b", "main")
	git(t, repo, "config", "core.autocrlf", "false")
	// Unborn HEAD rejected by inspectCommit.
	if _, _, _, ok := inspectCommit(repo, "HEAD"); ok {
		t.Fatal("unborn HEAD should fail inspectCommit")
	}
	// Empty root commit.
	git(t, repo, "commit", "-q", "--allow-empty", "-m", "empty root")
	rootEmpty := gitOut(t, repo, "rev-parse", "HEAD")
	if sha, merge, paths, ok := inspectCommit(repo, rootEmpty); !ok || sha != rootEmpty || merge || len(paths) != 0 {
		t.Fatalf("empty root inspectCommit = (%q, %v, %v, %v)", sha, merge, paths, ok)
	}
	// Commit with file and empty subject.
	writeFile(t, repo, "a.txt", "a\n")
	git(t, repo, "add", "a.txt")
	git(t, repo, "commit", "-q", "--allow-empty-message", "-m", "")
	emptySubjWithFile := gitOut(t, repo, "rev-parse", "HEAD")
	// Empty commit with empty subject.
	git(t, repo, "commit", "-q", "--allow-empty", "--allow-empty-message", "-m", "")
	emptySubjNoFile := gitOut(t, repo, "rev-parse", "HEAD")
	// Side branch and merge commit.
	git(t, repo, "switch", "-q", "-c", "side", emptySubjWithFile)
	writeFile(t, repo, "b.txt", "b\n")
	commitAll(t, repo, "side commit")
	sideSHA := gitOut(t, repo, "rev-parse", "HEAD")
	git(t, repo, "switch", "-q", "main")
	git(t, repo, "merge", "-q", "--no-ff", "side", "-m", "merge side")
	mergeSHA := gitOut(t, repo, "rev-parse", "HEAD")

	scan, err := scanRangeCommits(repo, "HEAD", rootEmpty)
	if err != nil {
		t.Fatalf("scanRangeCommits: %v", err)
	}
	if len(scan.merges) != 1 || scan.merges[0] != mergeSHA {
		t.Fatalf("merges = %v, want [%s]", scan.merges, mergeSHA)
	}
	if len(scan.commits) != 3 {
		t.Fatalf("commits = %+v, want 3 non-merge commits", scan.commits)
	}
	bySHA := map[string]rangeCommit{}
	for _, c := range scan.commits {
		bySHA[c.sha] = c
	}
	if c := bySHA[emptySubjWithFile]; c.subject != "" || !slices.Equal(c.paths, []string{"a.txt"}) {
		t.Errorf("emptySubjWithFile = %+v", c)
	}
	if c := bySHA[emptySubjNoFile]; c.subject != "" || len(c.paths) != 0 {
		t.Errorf("emptySubjNoFile = %+v", c)
	}
	if c := bySHA[sideSHA]; c.subject != "side commit" || !slices.Equal(c.paths, []string{"b.txt"}) {
		t.Errorf("sideSHA = %+v", c)
	}
	if len(scan.all) != 4 {
		t.Errorf("all = %v, want 4 commits", scan.all)
	}

	// inspectCommit rejects ranges, negations, options, and non-commits; peels tags.
	git(t, repo, "tag", "-a", "rel", "-m", "tag", sideSHA)
	if sha, merge, paths, ok := inspectCommit(repo, "rel"); !ok || sha != sideSHA || merge || !slices.Equal(paths, []string{"b.txt"}) {
		t.Errorf("tag inspectCommit = (%q, %v, %v, %v)", sha, merge, paths, ok)
	}
	if sha, merge, _, ok := inspectCommit(repo, mergeSHA); !ok || sha != mergeSHA || !merge {
		t.Errorf("merge inspectCommit = (%q, %v, %v)", sha, merge, ok)
	}
	blobSHA := gitOut(t, repo, "rev-parse", "HEAD:a.txt")
	for _, bad := range []string{"", "-n", "^HEAD", rootEmpty + "..HEAD", "HEAD^@", "HEAD^!", "HEAD^-", blobSHA} {
		if _, _, _, ok := inspectCommit(repo, bad); ok {
			t.Errorf("inspectCommit(%q) unexpectedly succeeded", bad)
		}
	}
}

// A user's diff and log settings shape what git log prints. They must change
// neither the commit nor the paths that commit evidence is checked against.
func TestInspectCommitIgnoresDiffSettings(t *testing.T) {
	repo := newRepo(t)
	writeFile(t, repo, "sub/a.txt", "a\n")
	commitAll(t, repo, "add")
	git(t, repo, "mv", "sub/a.txt", "sub/b.txt")
	// A gitlink stands for a submodule without needing a second repository.
	git(t, repo, "update-index", "--add", "--cacheinfo", "160000,"+gitOut(t, repo, "rev-parse", "HEAD")+",sub/module")
	writeFile(t, repo, "outside.txt", "o\n")
	git(t, repo, "add", "outside.txt")
	git(t, repo, "commit", "-q", "-m", "change")
	head := gitOut(t, repo, "rev-parse", "HEAD")
	want := []string{"outside.txt", "sub/a.txt", "sub/b.txt", "sub/module"}
	for _, setting := range []string{"", "diff.relative=true", "diff.ignoreSubmodules=all", "diff.renames=copies", "diff.noprefix=true",
		"diff.external=false", "log.showSignature=true", "log.follow=true", "log.diffMerges=separate", "format.pretty=oneline", "core.quotePath=true"} {
		t.Run(setting, func(t *testing.T) {
			if key, value, ok := strings.Cut(setting, "="); ok {
				git(t, repo, "config", key, value)
				defer git(t, repo, "config", "--unset", key)
			}
			sha, merge, paths, ok := inspectCommit(filepath.Join(repo, "sub"), "HEAD")
			if !ok || sha != head || merge || !slices.Equal(paths, want) {
				t.Errorf("inspectCommit = %q, %v, %q, %v; want %q, false, %q, true", sha, merge, paths, ok, head, want)
			}
		})
	}
}

// A commit that changes only the work folder is no evidence of a task, from
// whatever directory the row is logged.
func TestLogAutoRefusesAnArtifactCommitUnderRelativeDiffs(t *testing.T) {
	repo := newRepo(t)
	git(t, repo, "config", "diff.relative", "true")
	writeFile(t, repo, folderX+"/brief.md", "# Brief\n")
	commitAll(t, repo, "brief")
	res := runFlow(t, filepath.Join(repo, "docs"), nil, "log", "execute", "verify", "task-1", "ok", "green", "auto", "execute go", "--folder", folderX)
	if res.code != 2 {
		t.Errorf("log: exit %d, want 2 for a commit of the work folder alone\n%s", res.code, res.combined())
	}
}

// nestedWorkRoot makes docs/specs of repo a repository of its own with one
// commit, as a submodule or a separate checkout below repo is.
func nestedWorkRoot(t *testing.T, repo string) string {
	t.Helper()
	nested := filepath.Join(repo, "docs", "specs")
	writeFile(t, nested, "README.md", "nested\n")
	git(t, nested, "init", "-q", "-b", "main")
	git(t, nested, "config", "core.autocrlf", "false")
	t.Cleanup(func() { makeGitObjectsWritable(nested) })
	commitAll(t, nested, "nested")
	return nested
}

// A row's commit is looked for in the repository that holds the work folder.
// When that is a checkout below the outer one, the commits of the outer branch
// are none of its ancestors, however much its path looks like a part of it.
func TestNestedCheckoutKeepsItsOwnAncestors(t *testing.T) {
	repo, base := auditRepo(t)
	nestedWorkRoot(t, repo)
	outer := commitFile(t, repo, "src/a.txt", "a\n", "outer work")
	appendRows(t, repo, row("2026-10-14T11:00:00Z", "execute", "verify", "task-1", "ok", "green", "commit="+outer+" patch-id="+strings.Repeat("a", 40), "execute go"))
	want := "mismatch: verify task-1 commit " + outer + " is not an ancestor of HEAD"
	if got := statusOf(t, repo, auditFolder); !strings.HasPrefix(lineWith(got, "mismatch:"), want) {
		t.Errorf("status hides the mismatch:\n%s", strings.Join(got, "\n"))
	}
	if got := auditFolderOf(t, repo, base); !hasLine(got, want) {
		t.Errorf("audit hides the mismatch:\n%s", strings.Join(got, "\n"))
	}
}

// holds must find the edges of a checkout without Git where it can, and agree
// with Git where it asks.
func TestHoldsTellsNestedRepositoriesApart(t *testing.T) {
	repo := newRepo(t)
	nested := nestedWorkRoot(t, repo)
	inside := filepath.Join(repo, "src", "deep")
	below := filepath.Join(nested, "2026-10")
	for _, dir := range []string{inside, below, filepath.Join(repo, "bare", "in")} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	// A HEAD marks a directory Git may take for a bare repository.
	writeFile(t, repo, "bare/HEAD", "ref: refs/heads/main\n")
	outside := t.TempDir()
	for _, native := range []bool{true, false} {
		if !native {
			t.Setenv("GIT_CONFIG_COUNT", "0")
		}
		view := newRepoView(repo, os.Getenv)
		c := countCost(t)
		for _, tc := range []struct {
			dir  string
			want bool
		}{{repo, true}, {inside, true}, {nested, false}, {below, false}, {outside, false}, {"", false}} {
			if got := view.holds(tc.dir); got != tc.want {
				t.Errorf("native %v: holds(%q) = %v, want %v", native, tc.dir, got, tc.want)
			}
		}
		if native && (c.gitStarts["rev-parse"] != 0 || view.holds(filepath.Join(repo, "bare", "in"))) {
			t.Errorf("native: %d rev-parse calls, want none, and a directory below a HEAD is Git's to judge", c.gitStarts["rev-parse"])
		}
	}
}

// The history search runs in the repository that holds the work folder, so the
// path it looks for starts at that repository's root.
func TestStalePointerInANestedCheckout(t *testing.T) {
	repo := newRepo(t)
	nested := nestedWorkRoot(t, repo)
	const folder = "docs/specs/2026-10/x"
	writeFile(t, repo, folder+"/spec.md", "v1\n")
	approveAuto(t, repo, folder, "spec.md")
	commitAll(t, nested, "approved")
	approved := gitOut(t, nested, "rev-parse", "HEAD")
	writeFile(t, repo, folder+"/spec.md", "v2\n")
	wantPointer(t, staleLineOf(t, repo, folder, "spec.md"), foundPointer(t, nested, approved, "2026-10/x/spec.md"))
}

func TestStreamingStalePointerNonBlobAndSingleCatFile(t *testing.T) {
	repo := newRepo(t)
	writeFile(t, repo, folderX+"/spec.md", "v1\n")
	approveAuto(t, repo, folderX, "spec.md")
	commitAll(t, repo, "v1")
	wantSHA := gitOut(t, repo, "rev-parse", "HEAD")
	// Add 10 intermediate edits, including replacing spec.md with a directory in one commit.
	git(t, repo, "rm", "-q", folderX+"/spec.md")
	writeFile(t, repo, folderX+"/spec.md/nested.txt", "dir\n")
	commitAll(t, repo, "replaced with dir")
	git(t, repo, "rm", "-rf", "-q", folderX+"/spec.md")
	for i := 2; i <= 10; i++ {
		writeFile(t, repo, folderX+"/spec.md", fmt.Sprintf("v%d\n", i))
		commitAll(t, repo, fmt.Sprintf("v%d", i))
	}
	writeFile(t, repo, folderX+"/spec.md", "dirty\n")

	c := countCost(t)
	line := staleLineOf(t, repo, folderX, "spec.md")
	wantPointer(t, line, foundPointer(t, repo, wantSHA, folderX+"/spec.md"))
	if c.gitStarts["show"] != 0 || c.gitStarts["cat-file"] != 1 || c.gitStarts["log"] != 1 {
		t.Errorf("streaming stale pointer git starts = %v; want show=0 cat-file=1 log=1", c.gitStarts)
	}
}

func TestStep2LookupSkipsDuplicateDiffWhenForkEqualsTip(t *testing.T) {
	repo := newRepo(t)
	git(t, repo, "switch", "-q", "-c", "feature")
	lookupSeed(t, repo, flowA, "")
	commitAll(t, repo, "add flow")

	// Branch forked directly from current main (fork == tip): only 1 git diff.
	c := countCost(t)
	wantFolder(t, whereOf(t, repo), flowA)
	if c.gitStarts["diff"] != 1 {
		t.Errorf("fork==tip step-2 diff spawns = %d, want 1 (%v)", c.gitStarts["diff"], c.gitStarts)
	}

	// Advance main so fork != tip: runs both diffs and still finds flowA.
	git(t, repo, "switch", "-q", "main")
	writeFile(t, repo, "main-only.txt", "m\n")
	commitAll(t, repo, "advance main")
	git(t, repo, "switch", "-q", "feature")
	c.reset()
	wantFolder(t, whereOf(t, repo), flowA)
	if c.gitStarts["diff"] != 2 {
		t.Errorf("fork!=tip step-2 diff spawns = %d, want 2 (%v)", c.gitStarts["diff"], c.gitStarts)
	}
}

func TestHasPlanSourcesSkipsInvalidRowCheck(t *testing.T) {
	repo := newRepo(t)
	writeFile(t, repo, folderX+"/intent.md", "# Intent\n")
	writeFile(t, repo, folderX+"/spec.md", linkedSpec)
	writeFile(t, repo, folderX+"/plan.md", linkedPlan)
	for _, target := range []string{"intent.md", "spec.md"} {
		approveAuto(t, repo, folderX, target)
	}
	// Append a bare-commit verify row that newTrail would otherwise check via git cat-file.
	head := gitOut(t, repo, "rev-parse", "HEAD")
	f, err := os.OpenFile(filepath.Join(repo, folderX, "state.tsv"), os.O_WRONLY|os.O_APPEND, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.WriteString(row("2026-10-14T11:00:00Z", "execute", "verify", "task-1", "ok", "green", "commit="+head, "execute go") + "\n")
	_ = f.Close()

	hash, _ := textHashAndBytes(filepath.Join(repo, folderX), "plan.md")
	c := countCost(t)
	res := runFlow(t, repo, nil, "log", "decompose", "approve", "plan.md", "ok", "approved", "auto", "execute go", "--folder", folderX, "--expect-blob", hash)
	mustExit(t, res, 0, "approve plan.md")
	if c.gitStarts["cat-file"] != 0 {
		t.Errorf("hasPlanSources spawned cat-file %d times, want 0 (%v)", c.gitStarts["cat-file"], c.gitStarts)
	}
}

func TestRepoViewFallbacksAndEdgeCases(t *testing.T) {
	t.Run("blocking-env-vars-fallback", func(t *testing.T) {
		repo := newRepo(t)
		for _, env := range []struct{ key, val string }{
			{"GIT_DIR", filepath.Join(repo, ".git")},
			{"GIT_WORK_TREE", repo},
			{"GIT_COMMON_DIR", filepath.Join(repo, ".git")},
			{"GIT_CEILING_DIRECTORIES", filepath.Dir(filepath.Dir(repo))},
			{"GIT_DISCOVERY_ACROSS_FILESYSTEM", "1"},
			{"GIT_CONFIG_COUNT", "1"},
			{"GIT_CONFIG_PARAMETERS", "'flow.x=1'"},
			{"GIT_CONFIG", filepath.Join(repo, ".git", "config")},
		} {
			t.Run(env.key, func(t *testing.T) {
				t.Setenv(env.key, env.val)
				if env.key == "GIT_CONFIG_COUNT" {
					t.Setenv("GIT_CONFIG_KEY_0", "flow.x")
					t.Setenv("GIT_CONFIG_VALUE_0", "1")
				}
				if env.key == "GIT_DIR" {
					t.Setenv("GIT_WORK_TREE", repo)
				}
				v := newRepoView(repo, os.Getenv)
				if v.discoverFast() {
					t.Errorf("%s set: discoverFast() returned true, want false", env.key)
				}
				if v.top() != filepath.ToSlash(repo) || v.common() != filepath.Join(repo, ".git") || v.branch() != "main" {
					t.Errorf("%s fallback facts: top=%q common=%q branch=%q", env.key, v.top(), v.common(), v.branch())
				}
			})
		}
	})

	t.Run("git-dir-missing", func(t *testing.T) {
		repo := newRepo(t)
		t.Setenv("GIT_DIR", filepath.Join(t.TempDir(), "missing"))
		v := newRepoView(repo, os.Getenv)
		if v.top() != "" || v.common() != "" || v.branch() != "" || v.defaultRef() != "" {
			t.Errorf("GIT_DIR=missing: top=%q common=%q branch=%q ref=%q", v.top(), v.common(), v.branch(), v.defaultRef())
		}
	})

	t.Run("bare-repo-and-inside-dot-git", func(t *testing.T) {
		bare := filepath.Join(t.TempDir(), "bare.git")
		t.Cleanup(func() { makeDirObjectsWritable(filepath.Join(bare, "objects")) })
		git(t, filepath.Dir(bare), "init", "-q", "--bare", bare)
		barePhys, err := filepath.EvalSymlinks(bare)
		if err != nil {
			t.Fatal(err)
		}
		v := newRepoView(barePhys, os.Getenv)
		if v.top() != "" || v.common() != barePhys {
			t.Errorf("bare repo: top=%q common=%q want \"\", %q", v.top(), v.common(), barePhys)
		}

		repo := newRepo(t)
		dotGit := filepath.Join(repo, ".git")
		v2 := newRepoView(dotGit, os.Getenv)
		if v2.top() != "" || v2.common() != dotGit {
			t.Errorf("inside .git: top=%q common=%q want \"\", %q", v2.top(), v2.common(), dotGit)
		}
	})

	t.Run("packed-refs-and-main-before-master", func(t *testing.T) {
		repo := newRepo(t)
		git(t, repo, "branch", "master")
		git(t, repo, "pack-refs", "--all")
		// Keep master loose while main lives only in packed-refs.
		git(t, repo, "update-ref", "refs/heads/master", "HEAD")
		v := newRepoView(repo, os.Getenv)
		if got := v.defaultRef(); got != "main" {
			t.Errorf("packed main vs loose master: defaultRef() = %q, want main", got)
		}
		if sha := v.refSHA("main"); sha != gitOut(t, repo, "rev-parse", "main") {
			t.Errorf("refSHA(main) = %q", sha)
		}
		// Delete main -> falls back to master.
		git(t, repo, "checkout", "-q", "master")
		git(t, repo, "branch", "-D", "main")
		git(t, repo, "pack-refs", "--all")
		v2 := newRepoView(repo, os.Getenv)
		if got := v2.defaultRef(); got != "master" {
			t.Errorf("packed master: defaultRef() = %q, want master", got)
		}
	})

	t.Run("unborn-head-zero-spawns", func(t *testing.T) {
		dir, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		git(t, dir, "init", "-q", "-b", "main")
		c := countCost(t)
		v := newRepoView(dir, os.Getenv)
		if v.top() != filepath.ToSlash(dir) || v.branch() != "main" || v.defaultRef() != "" {
			t.Errorf("unborn: top=%q branch=%q ref=%q", v.top(), v.branch(), v.defaultRef())
		}
		if len(c.gitStarts) != 0 {
			t.Errorf("unborn HEAD spawned Git: %v", c.gitStarts)
		}
	})

	t.Run("config-directives-force-fallback", func(t *testing.T) {
		for _, tc := range []struct {
			name, snippet string
			wantSafeDisc  bool
			wantHasStore  bool
		}{
			{"standard", "[core]\n\tbare = false\n\tfilemode = true\n", true, false},
			{"core-bare-true", "[core]\n\tbare = true\n", false, false},
			{"core-bare-implicit", "[core]\n\tbare\n", false, false},
			{"core-worktree", "[core]\n\tworktree = ../wt\n", false, false},
			{"include", "[include]\n\tpath = extra\n", false, true},
			{"includeIf", "[includeIf \"gitdir:~/work/\"]\n\tpath = extra\n", false, true},
			{"worktreeConfig", "[extensions]\n\tworktreeConfig = true\n", false, true},
			{"reftable", "[extensions]\n\trefStorage = reftable\n", false, false},
			{"safe-bareRepository", "[safe]\n\tbareRepository = explicit\n", false, false},
			{"flowStorage", "[agentics]\n\tflowStorage = local\n", true, true},
			{"line-continuation", "[core]\n\tcomment = a\\\nb\n", false, true},
		} {
			facts := inspectGitConfig([]byte(tc.snippet))
			if facts.plainDiscovery != tc.wantSafeDisc || facts.mayHoldStorage != tc.wantHasStore {
				t.Errorf("%s: inspectGitConfig = %+v, want discovery %v and storage %v", tc.name, facts, tc.wantSafeDisc, tc.wantHasStore)
			}
		}

		// Real include file setting agentics.flowStorage must be honored via Git fallback.
		repo := newRepo(t)
		extra := filepath.Join(t.TempDir(), "inc.gitconfig")
		if err := os.WriteFile(extra, []byte("[agentics]\n\tflowStorage = local\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		git(t, repo, "config", "include.path", filepath.ToSlash(extra))
		v := newRepoView(repo, os.Getenv)
		if got, err := v.storage(); got != storageLocal || err != nil {
			t.Errorf("included flowStorage = (%q, %v), want local, nil", got, err)
		}
	})

	t.Run("reftable-stub-and-nonstandard-symref-fallback", func(t *testing.T) {
		repo := newRepo(t)
		// Create a fake reftable directory to confirm usesFilesRefs() returns false and falls back cleanly.
		if err := os.MkdirAll(filepath.Join(repo, ".git", "reftable"), 0o755); err != nil {
			t.Fatal(err)
		}
		v := newRepoView(repo, os.Getenv)
		if v.usesFilesRefs() {
			t.Fatal("reftable dir present: usesFilesRefs() returned true")
		}
		if v.branch() != "main" || v.defaultRef() != "main" {
			t.Errorf("reftable fallback: branch=%q defaultRef=%q", v.branch(), v.defaultRef())
		}
	})

	t.Run("env-git-config-resolution-and-edge-cases", func(t *testing.T) {
		tmp := t.TempDir()
		cleanCfg := filepath.Join(tmp, "clean.gitconfig")
		localStorCfg := filepath.Join(tmp, "stor.gitconfig")
		includeCfg := filepath.Join(tmp, "inc.gitconfig")
		if err := os.WriteFile(cleanCfg, []byte("[user]\n\tname = Test\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(localStorCfg, []byte("[agentics]\n\tflowStorage = local\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(includeCfg, []byte("[include]\n\tpath = other\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		envOf := func(m map[string]string) func(string) string {
			return func(k string) string { return m[k] }
		}
		// nil getenv -> conservatively false.
		if _, _, ok := inspectEnvGitConfigs("git", nil); ok {
			t.Error("nil getenv should fail inspectEnvGitConfigs")
		}
		// Unknown GIT_CONFIG_NOSYSTEM value -> fallback.
		if _, _, ok := inspectEnvGitConfigs("git", envOf(map[string]string{"GIT_CONFIG_NOSYSTEM": "maybe"})); ok {
			t.Error("unknown GIT_CONFIG_NOSYSTEM should fallback")
		}
		// On macOS, an unrecognized binary name fails closed whenever
		// GIT_CONFIG_NOSYSTEM is unset because Apple Git still reads its own
		// share/git-core/gitconfig alongside GIT_CONFIG_SYSTEM.
		knownGit := "git"
		if runtime.GOOS == "darwin" {
			knownGit = "/opt/homebrew/bin/git"
			if _, _, ok := inspectEnvGitConfigs("git", envOf(map[string]string{
				"GIT_CONFIG_SYSTEM": cleanCfg,
				"GIT_CONFIG_GLOBAL": cleanCfg,
			})); ok {
				t.Error("unrecognized git binary on darwin with GIT_CONFIG_SYSTEM should fallback")
			}
		}
		// Explicit GIT_CONFIG_SYSTEM + GIT_CONFIG_GLOBAL with clean files.
		safe, hasStor, ok := inspectEnvGitConfigs(knownGit, envOf(map[string]string{
			"GIT_CONFIG_SYSTEM": cleanCfg,
			"GIT_CONFIG_GLOBAL": cleanCfg,
		}))
		if !ok || !safe || hasStor {
			t.Errorf("clean explicit configs = (%v, %v, %v), want true, false, true", safe, hasStor, ok)
		}
		// Missing explicit GIT_CONFIG_SYSTEM or GIT_CONFIG_GLOBAL -> fallback.
		if _, _, ok := inspectEnvGitConfigs(knownGit, envOf(map[string]string{"GIT_CONFIG_SYSTEM": filepath.Join(tmp, "missing")})); ok {
			t.Error("missing GIT_CONFIG_SYSTEM should fallback")
		}
		if _, _, ok := inspectEnvGitConfigs(knownGit, envOf(map[string]string{"GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": filepath.Join(tmp, "missing")})); ok {
			t.Error("missing GIT_CONFIG_GLOBAL should fallback")
		}
		// Global config with flowStorage flags hasStorage=true.
		safe, hasStor, ok = inspectEnvGitConfigs(knownGit, envOf(map[string]string{
			"GIT_CONFIG_NOSYSTEM": "1",
			"GIT_CONFIG_GLOBAL":   localStorCfg,
		}))
		if !ok || !safe || !hasStor {
			t.Errorf("global flowStorage = (%v, %v, %v), want true, true, true", safe, hasStor, ok)
		}
		// System config with [include] flags safeDiscovery=false, hasStorage=true.
		safe, hasStor, ok = inspectEnvGitConfigs(knownGit, envOf(map[string]string{
			"GIT_CONFIG_SYSTEM": includeCfg,
			"GIT_CONFIG_GLOBAL": cleanCfg,
		}))
		if !ok || safe || !hasStor {
			t.Errorf("system include = (%v, %v, %v), want false, true, true", safe, hasStor, ok)
		}
		// Home + XDG config discovery when GIT_CONFIG_GLOBAL is unset.
		homeDir := filepath.Join(tmp, "home")
		if err := os.MkdirAll(filepath.Join(homeDir, ".config", "git"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(homeDir, ".gitconfig"), []byte("[user]\n\temail = a@b\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		safe, hasStor, ok = inspectEnvGitConfigs("git", envOf(map[string]string{
			"GIT_CONFIG_NOSYSTEM": "1",
			"HOME":                homeDir,
		}))
		if !ok || !safe || hasStor {
			t.Errorf("default home config = (%v, %v, %v), want true, false, true", safe, hasStor, ok)
		}
		// Missing HOME -> fallback.
		if _, _, ok := inspectEnvGitConfigs("git", envOf(map[string]string{"GIT_CONFIG_NOSYSTEM": "1"})); ok {
			t.Error("empty HOME should fallback")
		}
		// stampOf on existing and missing files.
		if abs, stamp, ok := stampOf(cleanCfg); !ok || abs == "" || stamp.size == 0 {
			t.Errorf("stampOf(cleanCfg) = (%q, %+v, %v)", abs, stamp, ok)
		}
		if _, _, ok := stampOf(filepath.Join(tmp, "nope")); ok {
			t.Error("stampOf(missing) should return false")
		}
	})
}

func TestAlgorithmicCleanups(t *testing.T) {
	t.Parallel()

	t.Run("invalidLines-10k-rows-O(N)", func(t *testing.T) {
		const n = 10000
		rows := make([]trailRow, 0, n)
		for i := range n {
			ts := fmt.Sprintf("2026-10-%02dT%02d:%02d:%02dZ", 1+(i/3600)%28, (i/3600)%24, (i/60)%60, i%60)
			target := fmt.Sprintf("task-%d", i%500)
			switch {
			case i < n/2:
				rows = append(rows, trailRow{
					stateRow: stateRow{ts, "s1", "execute", "verify", target, "ok", "bad", "none", "execute go"},
					reason:   "none is not a key=value pair",
				})
			case i == n-1:
				rows = append(rows, trailRow{
					stateRow: stateRow{ts, "s1", "execute", "waive", "bad-operand", "ok", "bad", "none", "execute go"},
					reason:   "unknown operand",
				})
			default:
				// Only even targets get a valid superseding verify row.
				if (i%500)%2 == 0 {
					rows = append(rows, trailRow{
						stateRow: stateRow{ts, "s1", "execute", "verify", target, "ok", "ok", "commit=abcdef1 patch-id=" + strings.Repeat("a", 40), "execute go"},
					})
				} else {
					rows = append(rows, trailRow{
						stateRow: stateRow{ts, "s1", "execute", "note", "coverage", "ok", "note", "none", "execute go"},
					})
				}
			}
		}
		tr := &trail{rows: rows}
		start := time.Now()
		lines := tr.invalidLines()
		elapsed := time.Since(start)
		if len(lines) != n/2+1 {
			t.Fatalf("got %d invalid lines, want %d", len(lines), n/2+1)
		}
		// Spot-check even target (superseded by earliest valid row at index n/2 + target).
		if !strings.Contains(lines[0], "(superseded "+rows[n/2].stateRow[0]+")") {
			t.Errorf("line[0] = %q, want superseded by %s", lines[0], rows[n/2].stateRow[0])
		}
		// Spot-check odd target (never superseded).
		if strings.Contains(lines[1], "superseded") {
			t.Errorf("line[1] should not be superseded: %q", lines[1])
		}
		// Waive row is never superseded.
		if strings.Contains(lines[len(lines)-1], "superseded") {
			t.Errorf("waive line should not be superseded: %q", lines[len(lines)-1])
		}
		if elapsed > 2*time.Second {
			t.Errorf("10k-row invalidLines took %v, expected O(N) (<2s)", elapsed)
		}
	})

	t.Run("scopeMatcher-matches-listedIn", func(t *testing.T) {
		divPaths := []string{`docs\notes\{a,b}.md`, "extra/"}
		tasks := []planTask{
			{id: "t1", paths: []string{"src/{foo,bar}.go", "pkg/*.go", "exact/file.txt"}},
			{id: "t2", paths: []string{strings.Repeat("{a,b}", 9) + ".txt"}}, // 512 > maxBraceExpansions(256) -> literal
		}
		matcher := newScopeMatcher(divPaths, tasks)
		allListed := append(slices.Clone(divPaths), tasks[0].paths...)
		allListed = append(allListed, tasks[1].paths...)
		probes := []string{
			"docs/notes/a.md", "docs/notes/b.md", "docs/notes/c.md",
			"extra/deep/file.txt", "extra",
			"src/foo.go", "src/bar.go", "src/baz.go",
			"pkg/x.go", "pkg/sub/x.go",
			"exact/file.txt", "exact/other.txt",
			strings.Repeat("{a,b}", 9) + ".txt", "aaaaaaaaa.txt",
		}
		for _, p := range probes {
			want := listedIn(p, allListed)
			got := matcher.matches(p)
			if got != want {
				t.Errorf("path %q: scopeMatcher=%v, listedIn=%v", p, got, want)
			}
		}
	})

	t.Run("parseRows-sorted-and-unsorted", func(t *testing.T) {
		sorted := headerRow + "\n" +
			row("2026-10-01T10:00:00Z", "intent", "create", "intent.md", "ok", "1", "none", "spec go") + "\n" +
			row("2026-10-01T10:01:00Z", "spec", "create", "spec.md", "ok", "2", "none", "plan go") + "\n"
		if got := rowsIn([]byte(sorted)); len(got) != 2 || got[0][4] != "intent.md" || got[1][4] != "spec.md" {
			t.Fatalf("sorted rowsIn = %v", got)
		}
		unsorted := headerRow + "\n" +
			row("2026-10-01T10:02:00Z", "spec", "create", "b.md", "ok", "2", "none", "plan go") + "\n" +
			row("2026-10-01T10:01:00Z", "intent", "create", "a1.md", "ok", "1", "none", "spec go") + "\n" +
			row("2026-10-01T10:01:00Z", "intent", "create", "a2.md", "ok", "1b", "none", "spec go") + "\n"
		got := rowsIn([]byte(unsorted))
		if len(got) != 3 || got[0][4] != "a1.md" || got[1][4] != "a2.md" || got[2][4] != "b.md" {
			t.Fatalf("unsorted stable rowsIn = %v", got)
		}
	})

	t.Run("inline-ascii-validators", func(t *testing.T) {
		if !isEvidencePair("a-b=val") || isEvidencePair("=v") || isEvidencePair("k=") || isEvidencePair("A=v") || isEvidencePair("k=a b") {
			t.Error("isEvidencePair mismatch")
		}
		if !isPositiveInt("1") || !isPositiveInt("42") || isPositiveInt("0") || isPositiveInt("") || isPositiveInt("1a") {
			t.Error("isPositiveInt mismatch")
		}
		if !isNonZeroExit("1") || !isNonZeroExit("-1") || isNonZeroExit("0") || isNonZeroExit("-0") || isNonZeroExit("--1") {
			t.Error("isNonZeroExit mismatch")
		}
		if !isCommitID("0123456") || isCommitID("012345") || isCommitID("012345G") || isCommitID(strings.Repeat("a", 65)) {
			t.Error("isCommitID mismatch")
		}
		if !isEvidenceWord("a0-z") || isEvidenceWord("") || isEvidenceWord("A") || isEvidenceWord("a_b") {
			t.Error("isEvidenceWord mismatch")
		}
		if !isEvidenceSlices("S1,S23") || isEvidenceSlices("") || isEvidenceSlices("S0") || isEvidenceSlices("S1,") || isEvidenceSlices("s1") {
			t.Error("isEvidenceSlices mismatch")
		}
		if !isMonthName("2026-12") || isMonthName("2026-1") || isMonthName("2026/12") || isMonthName("202a-12") {
			t.Error("isMonthName mismatch")
		}
	})
}

func BenchmarkInvalidLines10k(b *testing.B) {
	const n = 10000
	rows := make([]trailRow, 0, n)
	for i := range n {
		ts := fmt.Sprintf("2026-10-%02dT%02d:%02d:%02dZ", 1+(i/3600)%28, (i/3600)%24, (i/60)%60, i%60)
		target := "task-" + strconv.Itoa(i%500)
		if i < n/2 {
			rows = append(rows, trailRow{
				stateRow: stateRow{ts, "s1", "execute", "verify", target, "ok", "bad", "none", "execute go"},
				reason:   "none is not a key=value pair",
			})
		} else {
			rows = append(rows, trailRow{
				stateRow: stateRow{ts, "s1", "execute", "verify", target, "ok", "ok", "commit=abcdef1", "execute go"},
			})
		}
	}
	b.ResetTimer()
	for b.Loop() {
		tr := &trail{rows: rows}
		_ = tr.invalidLines()
	}
}

func BenchmarkScopeMatcher(b *testing.B) {
	tasks := make([]planTask, 30)
	for i := range tasks {
		tasks[i] = planTask{
			id: fmt.Sprintf("task-%d", i),
			paths: []string{
				fmt.Sprintf("hooks/go/internal/pkg%d/{a,b,c}.go", i),
				fmt.Sprintf("hooks/go/internal/pkg%d/{a,b,c}_test.go", i),
			},
		}
	}
	changed := make([]string, 200)
	for i := range changed {
		changed[i] = fmt.Sprintf("hooks/go/internal/pkg%d/c_test.go", i%30)
	}
	b.Run("precompiled", func(b *testing.B) {
		for b.Loop() {
			m := newScopeMatcher(nil, tasks)
			for _, p := range changed {
				_ = m.matches(p)
			}
		}
	})
	b.Run("listedIn-per-file", func(b *testing.B) {
		for b.Loop() {
			for _, p := range changed {
				for _, task := range tasks {
					if listedIn(p, task.paths) {
						break
					}
				}
			}
		}
	})
}

func makePackedRefsFixture(n int, sorted bool) []byte {
	var b strings.Builder
	if sorted {
		b.WriteString("# pack-refs with: peeled fully-peeled sorted \n")
	} else {
		b.WriteString("# pack-refs with: peeled \n")
	}
	for i := range n {
		idx := i
		if !sorted {
			idx = n - 1 - i
		}
		fmt.Fprintf(&b, "%040x refs/tags/v0.%06d\n", idx+1, idx)
		if i%3 == 0 {
			fmt.Fprintf(&b, "^%040x\n", idx+1000000)
		}
	}
	return []byte(b.String())
}

func TestValidateAndLookupPackedRefs(t *testing.T) {
	sortedData := makePackedRefsFixture(256, true)
	if ok, sorted := validatePackedRefs(sortedData); !ok || !sorted {
		t.Fatalf("sorted packed-refs: got (%v, %v), want (true, true)", ok, sorted)
	}
	if allocs := testing.AllocsPerRun(50, func() {
		if ok, sorted := validatePackedRefs(sortedData); !ok || !sorted {
			t.Fatal("expected valid sorted packed-refs")
		}
	}); allocs != 0 {
		t.Errorf("validatePackedRefs allocated %v times on sorted packed-refs, want 0", allocs)
	}
	for _, probe := range []struct {
		name      string
		wantSHA   string
		wantState refState
	}{
		{"refs/tags/v0.000000", fmt.Sprintf("%040x", 1), refHeld},
		{"refs/tags/v0.000127", fmt.Sprintf("%040x", 128), refHeld},
		{"refs/tags/v0.000255", fmt.Sprintf("%040x", 256), refHeld},
		{"refs/heads/main", "", refAbsent},
		{"refs/tags/v0.0001275", "", refAbsent},
		{"refs/tags/v9.999999", "", refAbsent},
		{"HEAD", "", refAbsent},
	} {
		gotSHA, gotState := lookupPackedRefSorted(sortedData, probe.name)
		linSHA, linState := lookupPackedRefLinear(sortedData, probe.name)
		if gotSHA != probe.wantSHA || gotState != probe.wantState {
			t.Errorf("lookupPackedRefSorted(%q) = (%q, %v), want (%q, %v)", probe.name, gotSHA, gotState, probe.wantSHA, probe.wantState)
		}
		if gotSHA != linSHA || gotState != linState {
			t.Errorf("lookupPackedRefSorted(%q) != linear: (%q, %v) vs (%q, %v)", probe.name, gotSHA, gotState, linSHA, linState)
		}
	}

	// Comment line in the middle with a ref-like suffix must not confuse binary search.
	shaA := strings.Repeat("a", 40)
	shaB := strings.Repeat("b", 40)
	withMidComment := []byte("# header\n" + shaA + " refs/heads/alpha\n# refs/heads/main\n" + shaB + " refs/heads/main\n^" + shaA + "\n")
	if ok, sorted := validatePackedRefs(withMidComment); !ok || !sorted {
		t.Fatalf("mid-comment packed-refs: got (%v, %v), want (true, true)", ok, sorted)
	}
	if gotSHA, gotState := lookupPackedRefSorted(withMidComment, "refs/heads/main"); gotSHA != shaB || gotState != refHeld {
		t.Fatalf("mid-comment lookup = (%q, %v), want (%q, refHeld)", gotSHA, gotState, shaB)
	}

	// Unsorted packed-refs stays valid (sorted=false) and finds every ref linearly.
	unsortedData := makePackedRefsFixture(64, false)
	if ok, sorted := validatePackedRefs(unsortedData); !ok || sorted {
		t.Fatalf("unsorted packed-refs: got (%v, %v), want (true, false)", ok, sorted)
	}
	if gotSHA, gotState := lookupPackedRefLinear(unsortedData, "refs/tags/v0.000010"); gotSHA != fmt.Sprintf("%040x", 11) || gotState != refHeld {
		t.Fatalf("unsorted lookup = (%q, %v)", gotSHA, gotState)
	}

	// Negative tests: duplicates (adjacent and non-adjacent) and malformed lines fail validation.
	for _, tc := range []struct {
		name string
		body string
	}{
		{"adjacent duplicate", shaA + " refs/heads/a\n" + shaB + " refs/heads/a\n"},
		{"non-adjacent unsorted duplicate", shaA + " refs/heads/b\n" + shaB + " refs/heads/a\n" + shaB + " refs/heads/b\n"},
		{"crlf", shaA + " refs/heads/a\r\n"},
		{"missing trailing newline", shaA + " refs/heads/a"},
		{"empty line", shaA + " refs/heads/a\n\n"},
		{"uppercase sha", strings.Repeat("A", 40) + " refs/heads/a\n"},
		{"double peel", shaA + " refs/tags/v1\n^" + shaB + "\n^" + shaB + "\n"},
		{"tab in name", shaA + " refs/heads/a\tb\n"},
		{"nul in name", shaA + " refs/heads/a\x00b\n"},
		{"too short for refs/", shaA + " refs\n"},
	} {
		if ok, _ := validatePackedRefs([]byte(tc.body)); ok {
			t.Errorf("negative %s: validatePackedRefs accepted invalid input", tc.name)
		}
	}
}

func BenchmarkValidatePackedRefs10k(b *testing.B) {
	data := makePackedRefsFixture(10000, true)
	b.SetBytes(int64(len(data)))
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		ok, sorted := validatePackedRefs(data)
		if !ok || !sorted {
			b.Fatal("expected valid sorted packed-refs")
		}
	}
}

func BenchmarkLookupPackedRefSorted10k(b *testing.B) {
	data := makePackedRefsFixture(10000, true)
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		if _, state := lookupPackedRefSorted(data, "refs/tags/v0.007500"); state != refHeld {
			b.Fatal("expected refHeld")
		}
	}
}
