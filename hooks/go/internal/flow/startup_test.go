package flow

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStartupReadBudget(t *testing.T) {
	b := startupBudget{bytesLeft: 4, linesLeft: 2}
	for _, input := range []string{"a\n", "bc", ""} {
		got, err := b.read(strings.NewReader(input))
		if err != nil || string(got) != input {
			t.Fatalf("read %q: %q, %v", input, got, err)
		}
	}
	if b.bytesLeft != 0 || b.linesLeft != 0 {
		t.Fatalf("wrong remaining budget: %+v", b)
	}
	b = startupBudget{bytesLeft: 2, linesLeft: 5}
	input := strings.NewReader("abcd")
	if got, err := b.read(input); err != errStartupBudget || got != nil || input.Len() != 1 {
		t.Fatalf("expected one lookahead byte and no partial result, got %q, %v, %d unread", got, err, input.Len())
	}
	b = startupBudget{bytesLeft: 10, linesLeft: 1}
	if got, err := b.read(strings.NewReader("a\nb")); err != errStartupBudget || got != nil {
		t.Fatalf("line limit: %q, %v", got, err)
	}
}

func TestStartupGraphBudget(t *testing.T) {
	const plan = "### Task a\n### Task b\n**Dependencies:** a, a\n### Task c\n**Dependencies:** b\n"
	b := startupBudget{tasksLeft: 3, depsLeft: 3}
	p, e := parseTasksWithin([]byte(plan), false, &b)
	if e != nil || len(p.tasks) != 3 || len(p.tasks[1].deps) != 1 || b.tasksLeft != 0 || b.depsLeft != 0 {
		t.Fatalf("expected three tasks and three references before deduplication, got %+v, %v", b, e)
	}
	for _, small := range []startupBudget{{tasksLeft: 2, depsLeft: 3}, {tasksLeft: 3, depsLeft: 2}} {
		_, e := parseTasksWithin([]byte(plan), false, &small)
		wantFailure(t, e, 1, "startup budget exceeded")
	}
}

func TestStartupBudgetIncludesGitMetadata(t *testing.T) {
	repo := topicRepo(t).dir
	put(t, repo, "config", "[branch \"topic.1\"]\nagentics-flow = work\n"+strings.Repeat("# note\n", 16_384))
	starts := countCost(t)
	if got := StartupSummary(repo, os.Getenv); got != "" || len(starts.gitStarts) != 0 {
		t.Fatalf("expected no summary or Git fallback, got %q, starts %v", got, starts.gitStarts)
	}
}

func TestStartupBudgetDoesNotLimitCLI(t *testing.T) {
	const one = "derived-from: none\n### Task a\n- [ ] Complete a\n"
	var many strings.Builder
	many.WriteString(one)
	for i := 0; i < 1024; i++ {
		fmt.Fprintf(&many, "### Task x%d\n- [ ] Complete x%d\n", i, i)
	}
	for _, tc := range []struct{ name, plan string }{
		{"bytes", one + strings.Repeat("x", 1<<20)},
		{"lines", one + strings.Repeat("\n", 16384)},
		{"tasks", many.String()},
		{"dependency references", one + "### Task b\n- [ ] Complete b\n**Dependencies:** " + strings.Repeat("a,", 4096) + "a\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo := topicRepo(t).dir
			git(t, repo, "config", topicKey, "work")
			writeFile(t, repo, "work/plan.md", tc.plan)
			if got := StartupSummary(repo, os.Getenv); got != "" {
				t.Fatalf("expected no hint above the startup budget, got %q", got)
			}
			checkCLI(t, repo, 0, "approved: plan.md", "approve", "plan")
			checkCLI(t, repo, 0, "enter: execute work", "enter", "execute")
		})
	}
}

func TestStartupBudgetSharedByArtifactsAndSnapshots(t *testing.T) {
	repo := topicRepo(t).dir
	git(t, repo, "config", topicKey, "work")
	writeFile(t, repo, "work/plan.md", "derived-from: none\n### Task a\n- [ ] Complete a\n"+strings.Repeat("x", 1<<19))
	if got := StartupSummary(repo, os.Getenv); got != "Flow: work · decompose" {
		t.Fatalf("live plan alone should fit, got %q", got)
	}
	checkCLI(t, repo, 0, "approved: plan.md", "approve", "plan")
	starts := countCost(t)
	if got := StartupSummary(repo, os.Getenv); got != "" || len(starts.gitStarts) != 0 {
		t.Fatalf("expected silent fallback without Git, got %q, starts %v", got, starts.gitStarts)
	}
}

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
