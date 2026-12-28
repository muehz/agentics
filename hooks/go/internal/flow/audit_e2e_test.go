package flow

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestSmallFixAttribution keeps decisions separate from coverage. A quoted
// success must not even supersede a preceding invalid red verification.
func TestSmallFixAttribution(t *testing.T) {
	t.Parallel()
	t.Run("membership", testSmallFixMembership)
	repo, base := smallFixRepo(t, "fix/a")
	missing := commitFile(t, repo, "src/missing", "one\n", "missing evidence")
	logVerifyFix(t, repo, "ok", missing)
	logOK(t, repo, unassignedFolder, "execute", "pivot", "fix fix/a", "ok", "closed", "none", "intent go")
	logOK(t, repo, unassignedFolder, "execute", "skip", "chain fix/a", "ok", "reopened", "base="+base, "execute go")
	hand := commitFile(t, repo, "src/hand", "two\n", "hand change")
	logOK(t, repo, unassignedFolder, "execute", "commit", "user", "ok", "accepted", "auto:"+hand, "gate go")
	fix := commitFile(t, repo, "src/fix", "three\n", "covered by commit")
	patch := commitFile(t, repo, "src/rebased", "four\n", "covered by patch")
	id := patchIDOf(repo, patch)
	if id == "" {
		t.Fatal("expected a patch ID for the last commit")
	}
	stamp := nowStamp()
	verify := func(target, status, evidence string) string {
		return row(stamp, "execute", "verify", target, status, "checked", evidence, "execute go")
	}
	const quote = "no-commit exit=1 cmd=test out=error "
	appendUnassigned(t, repo,
		verify("fix", "failed", "branch=fix/a patch-id="+id),
		verify("fix", "ok", "branch=fix/b commit="+missing),
		verify("fix", "ok", "commit="+fix+" patch-id="+patchIDOf(repo, fix)),
		verify("red-fix", "ok", "commit="+base+" patch-id="+id),
		verify("fix", "failed", "cause=timeout"),
		verify("fix", "ok", "branch=fix/a commit="+missing),
		verify("fix", "ok", "head="+missing),
		verify("fix", "ok", "integrated="+missing),
		verify("fix", "ok", "patch-id="+id),
		verify("red-fix", "ok", "commit="+missing),
		verify("red-fix", "ok", quote+"branch=fix/a commit="+missing),
		verify("red-fix", "ok", quote+"branch=fix/b commit="+fix),
		verify("red-fix", "ok", quote+"commit="+missing),
		verify("red-fix", "ok", "no-commit exit=0 cmd=test out=error branch=fix/b commit="+missing),
		verify("task-1", "ok", "commit="+missing+" patch-id="+pid40),
		// A malformed task quote needs a format finding but no fix decision.
		verify("red-task-1", "ok", "no-commit exit=0 cmd=test out=error branch=fix/a commit="+missing),
	)
	for _, path := range []string{filepath.Join(repo, unassignedFolder, "state.tsv"), ledgerPathOf(repo)} {
		before, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		defer assertPortabilityBytes(t, path, before)
	}
	mustExit(t, runFlow(t, repo, nil, "where"), 5, "unbound small fix")
	res := runFlow(t, repo, nil, "audit", "--base", base)
	mustExit(t, res, 0, "small-fix audit")
	want := []string{
		"flow: row 6: included (matching branch)",
		"flow: row 7: excluded (foreign branch)",
		"flow: row 8: included (matching commit)",
		"flow: row 9: included (matching patch-id)",
		"flow: row 10: excluded (no independent match)",
		"flow: row 11: included (matching branch)",
		"flow: row 12: excluded (no independent match)",
		"flow: row 13: excluded (no independent match)",
		"flow: row 14: excluded (no independent match)",
		"flow: row 15: included (matching commit)",
		"flow: row 16: excluded (quoted output)",
		"flow: row 17: excluded (quoted output)",
		"flow: row 18: excluded (quoted output)",
		"flow: row 19: excluded (quoted output)",
	}
	if res.stderr != strings.Join(want, "\n")+"\n" {
		t.Errorf("want one value-free decision per verification after the latest skip:\n%s\ngot %q", strings.Join(want, "\n"), res.stderr)
	}
	wantLines(t, strings.Split(strings.TrimSuffix(res.stdout, "\n"), "\n"), []string{
		"unaccounted: " + missing[:12] + " missing evidence",
		"invalid: " + stamp + " s1 verify fix: fix ok evidence is one of: commit=<sha> patch-id=<id>; commit=<sha> on a merge commit",
		"invalid: " + stamp + " s1 verify red-fix: commit " + missing + " is not a merge, so it needs patch-id=",
		"invalid: " + stamp + " s1 verify red-fix: exit must be a non-zero integer exit status",
		"invalid: " + stamp + " s1 verify red-task-1: exit must be a non-zero integer exit status",
		smallFixNote,
		"audit: 5 findings",
	})
}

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
