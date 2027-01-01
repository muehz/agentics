package flow

import (
	"os"
	"path/filepath"
	"testing"
)

func TestStartupSummaryWorktreeConfig(t *testing.T) {
	repo := newRepo(t)
	linked := filepath.Join(physicalTempDir(t), "linked")
	git(t, repo, "worktree", "add", "-q", "-b", "topic.1", linked)
	gitDir := gitOut(t, linked, "rev-parse", "--absolute-git-dir")
	git(t, repo, "config", "--local", "extensions.worktreeConfig", "true")
	git(t, repo, "config", "--local", topicKey, "work")
	git(t, repo, "config", "--local", "agentics.flowStorage", "committed")
	writeFile(t, linked, "work/plan.md", "derived-from: none\n"+sliced)

	const summary = "Flow: work · decompose"
	check := func(t *testing.T, want string) {
		t.Helper()
		starts := countCost(t)
		got := StartupSummary(linked, os.Getenv)
		if got != want || len(starts.gitStarts) != 0 {
			t.Errorf("summary %q, Git starts %v; want %q with no Git starts", got, starts.gitStarts, want)
		}
	}
	t.Run("absent", func(t *testing.T) {
		if _, err := os.Lstat(filepath.Join(gitDir, "config.worktree")); !os.IsNotExist(err) {
			t.Fatalf("expected absent config.worktree, got %v", err)
		}
		check(t, summary)
	})
	t.Run("storage overrides but binding stays local", func(t *testing.T) {
		git(t, linked, "config", "--worktree", "agentics.flowStorage", "local")
		git(t, linked, "config", "--worktree", topicKey, "other")
		check(t, summary)
		// Existing artifacts select their own tree regardless of the storage default.
		v := newRepoView(linked, os.Getenv)
		if _, ok := v.startupBinding(); !ok || v.storageText != storageLocal {
			t.Errorf("startup storage %q, want local", v.storageText)
		}
	})
	for _, tc := range []struct{ name, body string }{
		{"include", "[include]\npath = other\n"},
		{"bare", "[core]\nbare = true\n"},
		{"redirect", "[core]\nworktree = elsewhere\n"},
		{"malformed", "[broken\n"},
		{"invalid storage", "[agentics]\nflowStorage = unknown\n"},
		{"duplicate storage", "[agentics]\nflowStorage = local\nflowStorage = committed\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			writeFile(t, gitDir, "config.worktree", tc.body)
			check(t, "")
		})
	}
	t.Run("ambiguous extension", func(t *testing.T) {
		writeFile(t, gitDir, "config.worktree", "")
		git(t, repo, "config", "--local", "--add", "extensions.worktreeConfig", "false")
		check(t, "")
	})
}
