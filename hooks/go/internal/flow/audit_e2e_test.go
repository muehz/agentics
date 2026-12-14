package flow

import "testing"

// TestAuditEndToEnd runs flow audit over one branch that holds each kind of
// commit the checks tell apart: a task commit, a gate housekeeping commit, a
// hand-made commit with a forged row, a merge from the base, and a commit
// outside every task's files. Only the forged row and the stray path are
// findings, and attesting the forged commit through the gate clears the first.
func TestAuditEndToEnd(t *testing.T) {
	t.Parallel()
	repo, _ := auditRepo(t)

	task := commitFile(t, repo, "src/a.go", "package a\n", "add a")
	logOK(t, repo, auditFolder, "execute", "verify", "task-1", "ok", "tests pass", "auto:"+task, "execute go")

	housekeeping := commitFile(t, repo, "src/b.go", "package b\n", "tidy b")
	logOK(t, repo, auditFolder, "gate", "commit", "housekeeping", "ok", "gate commit", "auto:"+housekeeping, "gate")

	hand := commitFile(t, repo, "src/c.go", "package c\n", "hand edit c")
	appendRows(t, repo, row("2026-11-01T10:00:00Z", "execute", "commit", "user", "ok", "by hand", "commit="+hand, "execute go"))

	git(t, repo, "switch", "-q", "main")
	commitFile(t, repo, "base.txt", "base\n", "base moves on")
	git(t, repo, "switch", "-q", "topic")
	git(t, repo, "merge", "-q", "--no-ff", "-m", "merge main", "main")
	merge := gitOut(t, repo, "rev-parse", "HEAD")
	base := gitOut(t, repo, "rev-parse", "main")

	stray := commitFile(t, repo, "outside/z.txt", "z\n", "stray z")
	logOK(t, repo, auditFolder, "execute", "verify", "task-1", "ok", "tests pass", "auto:"+stray, "execute go")

	wantLines(t, auditFolderOf(t, repo, base), []string{
		"unaccounted: " + hand[:12] + " hand edit c (row not attested here)",
		"out-of-scope: outside/z.txt",
		"note: merge commit " + merge[:12] + " not audited",
		"audit: 2 findings",
	})

	logOK(t, repo, auditFolder, "gate", "commit", "user", "ok", "accepted", "auto:"+hand, "gate")
	wantLines(t, auditFolderOf(t, repo, base), []string{
		"out-of-scope: outside/z.txt",
		"note: merge commit " + merge[:12] + " not audited",
		"audit: 1 findings",
	})
}

// TestLaneStartAudit checks the two commits a lane inherits. The controller
// supplies the housekeeping row only for the standalone union rule.
func TestLaneStartAudit(t *testing.T) {
	t.Parallel()
	const rule = "docs/specs/**/state.tsv merge=union\n"
	const plan = "# Plan\n\n## S1: First\n\n**Lane:** yes\n\n" +
		"### Task 1: Change src\n\n**ID:** task-1\n\n**Files:**\n\n- Modify: `src/`\n"

	newSetup := func(t *testing.T, extra string) (repo, base, setup string) {
		t.Helper()
		repo = newRepo(t)
		git(t, repo, "switch", "-q", "-c", "topic")
		seedFlow(t, repo, auditFolder, "topic")
		writeFile(t, repo, ".gitattributes", rule)
		git(t, repo, "add", "--", ".gitattributes")
		if extra != "" {
			writeFile(t, repo, extra, "package other\n")
			git(t, repo, "add", "--", extra)
		}
		git(t, repo, "commit", "-q", "-m", "enable union")
		return repo, gitOut(t, repo, "rev-parse", "main"), gitOut(t, repo, "rev-parse", "HEAD")
	}
	start := func(t *testing.T, repo string) string {
		t.Helper()
		writePlan(t, repo, plan)
		commitAll(t, repo, "plan and trail")
		head := gitOut(t, repo, "rev-parse", "HEAD")
		git(t, repo, "switch", "-q", "-c", "topic-s1", head)
		mustExit(t, bindAt(t, repo, "--folder", auditFolder, "--slice", "S1"), 0, "bind S1")
		return "note: exempt (work-folder) " + head[:12]
	}
	checkStatus := func(t *testing.T, repo, want string) {
		t.Helper()
		lines := statusOf(t, repo, auditFolder)
		wantLines(t, linesWith(lines, "slice:"), []string{"slice: S1 (topic-s1)"})
		wantLines(t, linesWith(lines, "mismatch:"), nil)
		wantLines(t, linesWith(lines, "unaccounted:"), []string{"unaccounted: " + want})
	}

	t.Run("missing row", func(t *testing.T) {
		repo, base, setup := newSetup(t, "")
		note := start(t, repo)
		wantLines(t, auditFolderOf(t, repo, base), []string{
			"unaccounted: " + setup[:12] + " enable union",
			"out-of-scope: .gitattributes",
			note,
			"audit: 2 findings",
		})
		checkStatus(t, repo, "1 "+setup[:7])
	})

	t.Run("mixed commit", func(t *testing.T) {
		repo, base, mixed := newSetup(t, "other.go")
		note := start(t, repo)
		wantLines(t, auditFolderOf(t, repo, base), []string{
			"unaccounted: " + mixed[:12] + " enable union",
			"out-of-scope: .gitattributes",
			"out-of-scope: other.go",
			note,
			"audit: 3 findings",
		})
		checkStatus(t, repo, "1 "+mixed[:7])
	})

	t.Run("attested setup", func(t *testing.T) {
		repo, base, setup := newSetup(t, "")
		logOK(t, repo, auditFolder, "execute", "commit", "housekeeping", "ok", "enable union", "auto:"+setup, "execute go")
		note := start(t, repo)
		wantLines(t, auditFolderOf(t, repo, base), []string{note, "audit: clean"})
		checkStatus(t, repo, "none")

		t.Run("copied row", func(t *testing.T) {
			clone := t.TempDir()
			git(t, repo, "clone", "-q", "--no-hardlinks", repo, clone)
			git(t, clone, "remote", "set-head", "origin", "main")
			mustExit(t, bindAt(t, clone, "--folder", auditFolder, "--slice", "S1"), 0, "bind S1")
			wantLines(t, auditFolderOf(t, clone, base), []string{
				"unaccounted: " + setup[:12] + " enable union (row not attested here)",
				"out-of-scope: .gitattributes",
				note,
				"audit: 2 findings",
			})
			checkStatus(t, clone, "1 "+setup[:7])
		})

		later := commitFile(t, repo, ".gitattributes", rule+"*.txt text\n", "change text handling")
		wantLines(t, auditFolderOf(t, repo, base), []string{
			"unaccounted: " + later[:12] + " change text handling",
			"out-of-scope: .gitattributes",
			note,
			"audit: 2 findings",
		})
		checkStatus(t, repo, "1 "+later[:7])
	})
}
