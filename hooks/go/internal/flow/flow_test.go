package flow

import (
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func checkCLI(t *testing.T, repo string, code int, part string, args ...string) string {
	t.Helper()
	r := runFlow(t, repo, nil, args...)
	mustExit(t, r, code, strings.Join(args, " "))
	if code == 0 && r.stderr != "" || code != 0 && r.stdout != "" || !strings.Contains(r.combined(), part) {
		t.Fatalf("%v want %q, got %+v", args, part, r)
	}
	return r.combined()
}

func TestDefaultBranchStripsOnlyOneRemotePrefix(t *testing.T) {
	const ref = "refs/remotes/remotes/origin/main"
	if isDefaultBranch("main", ref) || !isDefaultBranch("remotes/origin/main", ref) {
		t.Fatalf("stripped a second remote prefix from %q", ref)
	}
}

func TestCLIGrammar(t *testing.T) {
	repo := newRepo(t)
	help := checkCLI(t, repo, 0, "usage:", "--help")
	checkCLI(t, repo, 0, help, "-h")
	for _, old := range []string{"log", "status", "where", "bind", "path", "audit"} {
		if strings.Contains(help, old) {
			t.Errorf("retired %q in help", old)
		}
		checkCLI(t, repo, 1, help, old)
	}
	for _, args := range []string{"enter", "enter unknown", "enter intent --for plain", "enter spec --for tasks", "enter decompose --for sql", "enter gate --for plain", "--for other", "approve", "approve plan --for plain", "close --for tasks", "close --undo", "done x --bad", "--for", "enter spec --slice", "enter intent a b", "done a b", "approve bogus", "--slice S2", "--undo", "--for sql --for tasks"} {
		checkCLI(t, repo, 1, help, strings.Fields(args)...)
	}
	checkCLI(t, repo, 0, "branch: main (default branch — unbound)")
	checkCLI(t, repo, 2, "default branch", "done", "x")
	git(t, repo, "switch", "-qc", "feature")
	checkCLI(t, repo, 0, "flow:     none bound")
	checkCLI(t, repo, 3, "no flow bound", "enter", "intent")
	checkCLI(t, repo, 3, "no flow bound", "approve", "intent", "--undo")
	checkCLI(t, repo, 3, "no flow bound", "done", "one")
	checkCLI(t, repo, 1, "none", "done")
	checkCLI(t, repo, 0, "no active", "close")
	git(t, repo, "switch", "--detach")
	checkCLI(t, repo, 0, "(detached HEAD — unbound)")
	checkCLI(t, repo, 2, "detached", "enter", "spec", "work")
	if StartupSummary(repo, os.Getenv) != "" {
		t.Fatal("detached summary")
	}
}

func TestCLIStorageClose(t *testing.T) {
	for _, tc := range []struct {
		command, config, env, source string
	}{
		{"close", "invalid", "local", "Git config agentics.flowStorage"},
		{"close --discard", "", "invalid", "FLOW_STORAGE"},
	} {
		t.Run(tc.command, func(t *testing.T) {
			repo, p := approvalCLI(t)
			checkCLI(t, repo, 0, "approved: spec.md", "approve", "intent", "spec")
			if tc.config != "" {
				git(t, repo, "config", "agentics.flowStorage", tc.config)
			}
			r := runFlow(t, repo, []string{"FLOW_STORAGE=" + tc.env}, strings.Fields(tc.command)...)
			want := "flow: storage setting \"invalid\" from " + tc.source + " is invalid; use committed or local\n"
			if r.code != 2 || r.stdout != "" || r.stderr != want {
				t.Errorf("want exit 2 and stderr %q, got %+v", want, r)
			}
			if got := gitText(repo, "config", "--local", "--get", topicKey); got != "work" {
				t.Errorf("binding changed to %q", got)
			}
			checkSnapshot(t, p, "intent", "goal\n")
			checkSnapshot(t, p, "spec", "spec\n")
		})
	}
}

func TestCLIStorageBeforeWork(t *testing.T) {
	env := []string{"FLOW_STORAGE=invalid"}
	for _, command := range []string{"", "enter intent work", "approve intent", "done task-1", "close", "close --discard"} {
		t.Run("unbound "+command, func(t *testing.T) {
			repo := topicRepo(t).dir
			r := runFlow(t, repo, env, strings.Fields(command)...)
			if r.code != 2 || r.stdout != "" || !strings.Contains(r.stderr, `storage setting "invalid" from FLOW_STORAGE`) {
				t.Errorf("expected invalid storage on stderr, got %+v", r)
			}
			if _, err := os.Stat(filepath.Join(repo, ".git", "agentics")); !os.IsNotExist(err) {
				t.Errorf("expected no flow metadata or locks, stat: %v", err)
			}
		})
	}
	repo := newRepo(t)
	if r := runFlow(t, repo, env, "--help"); r != (result{0, usage, ""}) {
		t.Errorf("help: %+v", r)
	}
	if r := runFlow(t, repo, env, "close", "--undo"); r != (result{1, "", usage}) {
		t.Errorf("invalid arguments: %+v", r)
	}
}

func TestCLIStorageGitPrecedence(t *testing.T) {
	repo := topicRepo(t).dir
	git(t, repo, "config", "agentics.flowStorage", "local")
	trace := filepath.Join(t.TempDir(), "trace.txt")
	t.Setenv("GIT_TRACE", trace)
	r := runFlow(t, repo, []string{"FLOW_STORAGE=invalid"}, "enter", "intent", "work")
	if r != (result{0, "enter: intent work\n", ""}) {
		t.Fatalf("valid Git storage should win: %+v", r)
	}
	if info, err := os.Stat(filepath.Join(repo, ".git", "agentics", "work", "work")); err != nil || !info.IsDir() {
		t.Fatalf("missing local work folder: %v", err)
	}
	body, err := os.ReadFile(trace)
	if err != nil || strings.Count(string(body), "built-in: git config --get agentics.flowStorage") != 1 {
		t.Fatalf("expected one storage lookup, got %v\n%s", err, body)
	}
}

func TestChainLifecycle(t *testing.T) {
	repo := topicRepo(t).dir
	const plan = "derived-from: [spec.md]\n" + sliced
	writeFile(t, repo, "work/intent.md", "goal")
	writeFile(t, repo, "work/spec.md", "derived-from: intent.md\nrequirements")
	writeFile(t, repo, "work/plan.md", plan)
	commitAll(t, repo, "artifacts")
	checkCLI(t, repo, 3, "blocked: intent.md", "enter", "execute", "work")
	checkCLI(t, repo, 2, "already bound", "enter", "intent", "elsewhere")
	checkCLI(t, repo, 3, "intent.md", "enter", "spec")
	checkCLI(t, repo, 0, "next: execute", "approve", "plan.md", "spec", "intent", "intent")
	checkCLI(t, repo, 2, "no canonical", "enter", "gate")
	checkCLI(t, repo, 2, "no canonical", "done", "task-3")
	sql := checkCLI(t, repo, 0, "inserted 2 task status lines", "enter", "execute", "--for", "sql")
	if !strings.Contains(sql, "INSERT INTO todos") {
		t.Fatal(sql)
	}
	checkCLI(t, repo, 3, "unticked", "enter", "gate")
	checkCLI(t, repo, 3, "waits on unticked dependency task-3", "done", "auth-1")
	checkCLI(t, repo, 1, "task-3, auth-1", "done")
	checkCLI(t, repo, 2, "task-3, auth-1", "done", "other")
	checkCLI(t, repo, 0, "task-3 done (1/2)", "done", "task-3")
	steps := checkCLI(t, repo, 0, `status: done    | title: "[task-3] First task"`, "enter", "execute", "--for", "update_steps")
	if !strings.Contains(steps, `status: pending | title: "[auth-1] Later"`) {
		t.Fatal(steps)
	}
	checkCLI(t, repo, 0, "already done", "done", "task-3")
	checkCLI(t, repo, 0, "tasks (1/2 done)", "enter", "execute")
	checkCLI(t, repo, 0, "warning:  working tree has uncommitted changes with unticked tasks")
	checkCLI(t, repo, 0, "auth-1 done (2/2)", "done", "auth-1")
	checkCLI(t, repo, 0, "gate", "enter", "gate")
	checkCLI(t, repo, 0, "gate (or finish the PR if gate already passed)")
	writeFile(t, repo, "work/spec.md", "derived-from: intent.md\nnew")
	checkCLI(t, repo, 3, "changed since approval (+1 -1)", "enter", "gate")
	msg := checkCLI(t, repo, 0, "plan approval retained", "approve", "spec")
	if !strings.Contains(msg, "next: gate") || !strings.Contains(msg, "+1 -1") {
		t.Fatal(msg)
	}
	checkCLI(t, repo, 0, "dependent task(s) still marked done: auth-1", "done", "task-3", "--undo")
	checkCLI(t, repo, 0, "already pending", "done", "task-3", "--undo")
	writeFile(t, repo, "work/intent.md", "new")
	checkCLI(t, repo, 3, "spec.md", "approve", "intent", "plan")
	checkCLI(t, repo, 3, "git diff --no-index", "enter", "execute")
	checkCLI(t, repo, 0, "next: spec", "approve", "intent")
	checkCLI(t, repo, 0, "next: execute", "approve", "spec")
	checkCLI(t, repo, 0, "closed: work", "close")
}

func TestApprovalPaths(t *testing.T) {
	for _, name := range []string{"spec", "plan", "brief"} {
		t.Run(name, func(t *testing.T) {
			repo := topicRepo(t).dir
			checkCLI(t, repo, 0, "intent", "enter", "intent", "work")
			file := "work/" + name + ".md"
			body := "derived-from: none\n" + legacy
			if name == "brief" {
				body = "## Task\r\n\r\n- **Files:** hello\r\n"
			}
			writeFile(t, repo, file, body)
			checkCLI(t, repo, 0, "approved: "+name+".md", "approve", name)
			if name == "spec" {
				writeFile(t, repo, "work/plan.md", legacy)
				checkCLI(t, repo, 0, "next: execute", "approve", "plan")
			}
			checkCLI(t, repo, 0, "inserted 1", "enter", "execute")
			id := "task-3"
			if name == "brief" {
				id = "brief"
				checkCLI(t, repo, 3, "brief", "enter", "decompose")
				checkCLI(t, repo, 2, "brief", "approve", "plan")
			}
			checkCLI(t, repo, 0, "tracker: mark ["+id+"] done", "done", id)
			checkCLI(t, repo, 0, "gate", "enter", "gate")
			if err := os.Remove(filepath.Join(repo, file)); err != nil {
				t.Fatal(err)
			}
			checkCLI(t, repo, 3, "missing but has an approval snapshot", "enter", "execute")
			owner := map[string]string{"spec": "spec", "brief": "intent", "plan": "decompose"}[name]
			checkCLI(t, repo, 0, owner, "enter", owner)
			checkCLI(t, repo, 0, "unapproved:", "approve", name, "--undo")
		})
	}
}

func approvalCLI(t *testing.T) (string, folderPaths) {
	t.Helper()
	repo := topicRepo(t).dir
	checkCLI(t, repo, 0, "intent", "enter", "intent", "work")
	writeFile(t, repo, "work/intent.md", "goal")
	writeFile(t, repo, "work/spec.md", "spec")
	return repo, folderPaths{approved: filepath.Join(repo, ".git", "agentics", "approved", "work")}
}

func TestApprovalRejectsSnapshotDirectory(t *testing.T) {
	repo, p := approvalCLI(t)
	dir := p.approved
	if err := os.MkdirAll(filepath.Join(dir, "spec.md"), 0700); err != nil {
		t.Fatal(err)
	}
	checkCLI(t, repo, 2, "unsafe file: "+filepath.Join(dir, "spec.md"), "approve", "intent", "spec")
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 || entries[0].Name() != "spec.md" || !entries[0].IsDir() {
		t.Fatalf("unexpected approval directory contents: %v, %v", entries, err)
	}
}

func TestPartialApprovalReceipts(t *testing.T) {
	repo, p := approvalCLI(t)
	write := writeSnapshot
	t.Cleanup(func() { writeSnapshot = write })
	writeSnapshot = func(path string, body []byte) *FlowError {
		if filepath.Base(path) == "spec.md" {
			checkSnapshot(t, p, "intent", "goal\n")
			return failure(1, "write spec.md: %v", io.ErrClosedPipe)
		}
		return write(path, body)
	}
	r := runFlow(t, repo, nil, "approve", "intent", "spec")
	if r.code != 1 || r.stdout != "approved: intent.md (1 lines)\n" || r.stderr != "flow: write spec.md: "+io.ErrClosedPipe.Error()+"\n" {
		t.Fatalf("unexpected partial approval: %+v", r)
	}
	checkSnapshot(t, p, "intent", "goal\n")
	checkSnapshot(t, p, "spec", "")
}

func TestLinkedFlows(t *testing.T) {
	repo := topicRepo(t).dir
	git(t, repo, "config", "agentics.flowStorage", "local")
	side := filepath.Join(t.TempDir(), "side")
	git(t, repo, "worktree", "add", "-q", "-b", "side", side)
	work := filepath.Join(repo, ".git", "agentics", "work", "flow")
	writeFile(t, work, "plan.md", "derived-from: none\n"+sliced+"## S3\n### Task x: X\n")
	// Both checkouts share one canonical file. Race each operation from the
	// same starting line and check the persisted result through the CLI.
	race := func(a, b []string) {
		t.Helper()
		start := make(chan struct{})
		results := make(chan result, 2)
		for dir, args := range map[string][]string{repo: a, side: b} {
			go func() { <-start; results <- runFlow(t, dir, nil, args...) }()
		}
		close(start)
		for range 2 {
			r := <-results
			if r.code != 0 || r.stderr != "" {
				t.Errorf("concurrent %v / %v: %+v", a, b, r)
			}
		}
	}
	bind := []string{"enter", "decompose", "flow"}
	race(bind, bind)
	approve := []string{"approve", "plan"}
	race(approve, approve)
	execute := []string{"enter", "execute"}
	race(execute, execute)
	race([]string{"done", "task-3"}, []string{"done", "x"})
	checkCLI(t, repo, 0, "tasks (2/3 done)")
	checkCLI(t, side, 0, "auth-1: Later (ready)")
	for _, dir := range []string{repo, side} {
		if got := gitOut(t, dir, "status", "--porcelain"); got != "" {
			t.Errorf("dirty %s", got)
		}
	}
	closeArgs := []string{"close", "--discard"}
	race(closeArgs, closeArgs)
	if _, err := os.Stat(filepath.Join(repo, ".git", "agentics", "approved", "flow", "plan.md")); !os.IsNotExist(err) {
		t.Fatal(err)
	}
	checkCLI(t, repo, 0, "none bound")
	checkCLI(t, side, 0, "none bound")
}

func TestCarriedSlicesAndSibling(t *testing.T) {
	repo := topicRepo(t).dir
	const body = "derived-from: none\n" + sliced + "## S3\nRetired: obsolete\n## S4\n"
	writeFile(t, repo, "flow/plan.md", body)
	checkCLI(t, repo, 2, "retired slice", "enter", "intent", "flow", "--slice", "s3")
	checkCLI(t, repo, 2, "unknown slice", "enter", "intent", "flow", "--slice", "S9")
	checkCLI(t, repo, 3, "no in-scope", "enter", "execute", "flow", "--slice", "S4")
	checkCLI(t, repo, 3, "no in-scope", "enter", "gate")
	checkCLI(t, repo, 3, "no in-scope", "done", "task-3")
	checkCLI(t, repo, 2, "already bound", "enter", "execute", "--slice", "S2")
	checkCLI(t, repo, 0, "closed:", "close")
	checkCLI(t, repo, 0, "flow#S1,S2", "enter", "decompose", "flow", "--slice", "s2,s1,s2")
	checkCLI(t, repo, 0, "approved: plan", "approve", "plan")
	git(t, repo, "branch", "sibling")
	git(t, repo, "config", "branch.sibling.agentics-flow", "flow")
	if err := os.Remove(filepath.Join(repo, "flow", "plan.md")); err != nil {
		t.Fatal(err)
	}
	for _, phase := range []string{"intent", "spec"} {
		checkCLI(t, repo, 0, phase, "enter", phase)
	}
	checkCLI(t, repo, 2, "no plan.md", "enter", "intent", "--slice", "S1,S2")
	checkCLI(t, repo, 3, "plan.md is missing but has an approval snapshot", "enter", "execute")
	checkCLI(t, repo, 3, "sibling", "enter", "decompose")
	git(t, repo, "branch", "-D", "sibling")
	checkCLI(t, repo, 0, "decompose", "enter", "decompose")
	checkSnapshot(t, folderPaths{approved: filepath.Join(repo, ".git", "agentics", "approved", "flow")}, "plan", "")
	checkCLI(t, repo, 0, "next:     decompose")
	writeFile(t, repo, "flow/brief.md", "## Task\n- [x] Complete other\n")
	if got := StartupSummary(repo, os.Getenv); got != "Flow: flow[S1,S2] · decompose" {
		t.Fatalf("missing sliced plan should keep its scope, got %q", got)
	}
	checkCLI(t, repo, 0, "plan:     missing")
	checkCLI(t, repo, 3, "plan.md is missing", "enter", "gate")
	checkCLI(t, repo, 0, "unapproved:", "approve", "plan", "--undo")
}

func TestCarriedSlicePlanRepair(t *testing.T) {
	repo := topicRepo(t).dir
	const plan = "derived-from: none\n## S1\n### Task a: First\n- [ ] Complete a\n"
	const mixed = plan + "### Task b: New\n"
	const missing = "missing task status lines: b"
	t.Run("new binding", func(t *testing.T) {
		writeFile(t, repo, "work/plan.md", mixed)
		checkCLI(t, repo, 2, missing, "enter", "decompose", "work", "--slice", "S1")
		checkCLI(t, repo, 0, "none bound")
	})
	t.Run("first slice on a whole-plan binding", func(t *testing.T) {
		dir := topicRepo(t).dir
		writeFile(t, dir, "work/plan.md", mixed)
		checkCLI(t, dir, 0, "enter: decompose work", "enter", "decompose", "work")
		checkCLI(t, dir, 2, missing, "enter", "decompose", "--slice", "S1")
		if got := gitOut(t, dir, "config", "--local", "--get", topicKey); got != "work" {
			t.Fatalf("failed selection changed binding to %q", got)
		}
	})

	writeFile(t, repo, "work/plan.md", plan)
	checkCLI(t, repo, 0, "work#S1", "enter", "decompose", "work", "--slice", "S1")
	checkCLI(t, repo, 0, "approved: plan.md", "approve", "plan")
	writeFile(t, repo, "work/plan.md", mixed)
	for _, phase := range []string{"intent", "spec", "decompose"} {
		t.Run(phase, func(t *testing.T) {
			checkCLI(t, repo, 0, "enter: "+phase+" work#S1", "enter", phase)
			checkCLI(t, repo, 0, "enter: "+phase+" work#S1", "enter", phase, "work", "--slice", "s1")
		})
	}
	for _, args := range [][]string{{"enter", "execute"}, {"enter", "gate"}, {"done", "a"}, {"approve", "plan"}, {"approve", "brief"}} {
		t.Run(strings.Join(args, " "), func(t *testing.T) {
			checkCLI(t, repo, 2, missing, args...)
		})
	}
	writeFile(t, repo, "work/spec.md", "draft")
	checkCLI(t, repo, 2, missing, "approve", "spec", "plan")
	checkCLI(t, repo, 3, "spec.md must be approved first", "enter", "decompose")
	checkCLI(t, repo, 0, "approved: spec.md", "approve", "spec")
	checkCLI(t, repo, 0, "enter: decompose work#S1", "enter", "decompose")
	writeFile(t, repo, "work/intent.md", "draft")
	checkCLI(t, repo, 3, "intent.md must be approved first", "enter", "spec")
	git(t, repo, "branch", "-c", "sibling")
	checkCLI(t, repo, 2, "slice S1 is already bound to sibling", "enter", "intent")
}

func TestMissingCarriedPlanRecovery(t *testing.T) {
	repo, p := approvalCLI(t)
	const plan = "derived-from: spec.md\n## S1\n### Task a: First\n- [x] Complete a\n"
	writeFile(t, repo, "work/plan.md", plan)
	checkCLI(t, repo, 0, "work#S1", "enter", "intent", "--slice", "S1")
	checkCLI(t, repo, 0, "approved: plan.md", "approve", "intent", "spec", "plan")
	if err := os.Remove(filepath.Join(repo, "work", "plan.md")); err != nil {
		t.Fatal(err)
	}
	report := checkCLI(t, repo, 0, "work#S1 (committed)")
	if !strings.Contains(report, "plan:     missing") || !strings.Contains(report, "next:     decompose") {
		t.Fatalf("missing plan not reported: %s", report)
	}
	checkCLI(t, repo, 2, "no plan.md", "enter", "decompose", "--slice", "S1")
	for _, args := range [][]string{{"enter", "execute"}, {"enter", "gate"}, {"done", "a"}, {"approve", "plan"}} {
		checkCLI(t, repo, 3, "plan.md is missing but has an approval snapshot", args...)
	}
	writeFile(t, repo, "work/intent.md", "new goal")
	writeFile(t, repo, "work/spec.md", "new spec")
	checkCLI(t, repo, 3, "intent.md changed", "approve", "spec")
	checkCLI(t, repo, 3, "plan.md is missing", "approve", "intent", "spec", "plan")
	checkSnapshot(t, p, "intent", "goal\n")
	checkSnapshot(t, p, "spec", "spec\n")
	checkCLI(t, repo, 0, "next: spec", "approve", "intent")
	checkCLI(t, repo, 0, "next: decompose", "approve", "spec")
	checkSnapshot(t, p, "plan", plan)
	checkCLI(t, repo, 3, "plan.md is missing", "enter", "gate")
	checkCLI(t, repo, 0, "enter: decompose work#S1", "enter", "decompose")
	checkSnapshot(t, p, "plan", "")
	writeFile(t, repo, "work/plan.md", plan)
	checkCLI(t, repo, 3, "plan.md must be approved first", "enter", "gate")
	checkCLI(t, repo, 0, "approved: plan.md", "approve", "plan")
	checkCLI(t, repo, 0, "enter: gate work#S1", "enter", "gate")
}

func TestCarriedSliceUpstreamApproval(t *testing.T) {
	repo, p := approvalCLI(t)
	const plan = "derived-from: spec.md\n## S1\n### Task a: First\n- [ ] Complete a\n"
	writeFile(t, repo, "work/plan.md", plan)
	checkCLI(t, repo, 0, "work#S1", "enter", "intent", "--slice", "S1")
	checkCLI(t, repo, 0, "approved: plan.md", "approve", "intent", "spec", "plan")

	const partial = plan + "### Task b: New\n"
	writeFile(t, repo, "work/plan.md", partial)
	writeFile(t, repo, "work/spec.md", "revised")
	checkCLI(t, repo, 3, "spec.md changed since approval", "enter", "decompose")
	checkCLI(t, repo, 0, "next: decompose", "approve", "spec")
	checkCLI(t, repo, 0, "enter: decompose work#S1", "enter", "decompose")

	writeFile(t, repo, "work/intent.md", "new goal")
	checkCLI(t, repo, 3, "intent.md changed since approval", "approve", "spec")
	checkCLI(t, repo, 2, "missing task status lines: b", "approve", "intent", "spec", "plan")
	checkSnapshot(t, p, "intent", "goal\n")
	checkSnapshot(t, p, "spec", "revised\n")
	checkCLI(t, repo, 0, "next: spec", "approve", "intent")
	checkSnapshot(t, p, "spec", "")
	checkSnapshot(t, p, "spec.superseded", "revised\n")
	checkCLI(t, repo, 3, "spec.md must be approved first", "enter", "decompose")
	checkCLI(t, repo, 0, "next: decompose", "approve", "spec.md", "intent.md")
	checkSnapshot(t, p, "spec", "revised\n")
	checkSnapshot(t, p, "plan", plan)
	checkCLI(t, repo, 2, "missing task status lines: b", "enter", "execute")
	if got, err := os.ReadFile(filepath.Join(repo, "work", "plan.md")); err != nil || string(got) != partial {
		t.Fatalf("unexpected plan after upstream approval: %q, %v", got, err)
	}
}

func TestCarriedSliceHeadingsDuringRepair(t *testing.T) {
	repo, p := approvalCLI(t)
	writeFile(t, repo, "work/plan.md", sliced)
	checkCLI(t, repo, 0, "work#S2", "enter", "intent", "work", "--slice", "S2")
	const broken = "## S1\n### Task a\n- [X] Complete a\n"
	for _, tc := range []struct {
		tail, want string
		code       int
	}{
		{"## s2\n", "enter: intent work#S2", 0},
		{"~~~\n## S2\n~~~\n", "unknown slice S2", 2},
		{"## s2\n\nRetired: replaced\n", "retired slice S2", 2},
		{"## S2\n## s2\n", "duplicate slice S2", 2},
	} {
		t.Run(tc.want, func(t *testing.T) {
			writeFile(t, repo, "work/plan.md", broken+tc.tail)
			checkCLI(t, repo, tc.code, tc.want, "enter", "intent")
			if tc.code != 0 {
				checkCLI(t, repo, tc.code, tc.want, "approve", "intent")
				checkSnapshot(t, p, "intent", "")
			}
		})
	}
}

func TestFreshCloneRecovery(t *testing.T) {
	repo := topicRepo(t).dir
	writeFile(t, repo, "work/intent.md", "intent")
	writeFile(t, repo, "work/spec.md", "derived-from: intent.md")
	writeFile(t, repo, "work/plan.md", "derived-from: spec.md\n### Task 1: Start\n- [x] Complete task-1\n### Task 2: End\n- [ ] Complete task-2\n")
	commitAll(t, repo, "progress")
	clone := filepath.Join(t.TempDir(), "clone")
	git(t, repo, "clone", "-q", "--no-local", repo, clone)
	t.Cleanup(func() { makeGitObjectsWritable(clone) })
	git(t, clone, "switch", "-qc", "resume")
	checkCLI(t, clone, 3, "intent.md", "enter", "execute", "work", "--for", "sql")
	writeFile(t, clone, "work/plan.md", "### Task 1: Invalid\n- [X] Complete task-1")
	checkCLI(t, clone, 2, "malformed", "approve", "intent", "spec", "plan")
	p := folderPaths{approved: filepath.Join(clone, ".git", "agentics", "approved", "work")}
	checkSnapshot(t, p, "intent", "")
	checkSnapshot(t, p, "spec", "")
	git(t, clone, "restore", "work/plan.md")
	checkCLI(t, clone, 0, "next: execute", "approve", "intent", "spec", "plan")
	checkCLI(t, clone, 0, "[x] task-1: Start", "enter", "execute")
	if err := os.Rename(filepath.Join(p.approved, "spec.md"), filepath.Join(p.approved, "spec.superseded.md")); err != nil {
		t.Fatal(err)
	}
	checkCLI(t, clone, 3, "spec.md must be approved", "enter", "execute")
	checkCLI(t, clone, 0, "next: execute", "approve", "intent", "spec")
	checkSnapshot(t, p, "spec.superseded", "")
}

func TestProvenanceBlocks(t *testing.T) {
	repo := topicRepo(t).dir
	writeFile(t, repo, "work/plan.md", legacy)
	for _, phase := range []string{"intent", "spec", "decompose"} {
		checkCLI(t, repo, 0, phase, "enter", phase, "work")
	}
	for _, args := range [][]string{{"enter", "execute"}, {"enter", "gate"}, {"approve", "plan"}} {
		checkCLI(t, repo, 3, "no derived-from header", args...)
	}
	writeFile(t, repo, "work/plan.md", "derived-from: [spec.md]\n"+legacy)
	writeFile(t, repo, "work/brief.md", "## Task")
	checkCLI(t, repo, 2, "full chain", "approve", "brief")
	checkCLI(t, repo, 3, "spec.md is missing", "enter", "execute")
	checkCLI(t, repo, 3, "spec.md is missing", "approve", "plan")
	writeFile(t, repo, "work/spec.md", "derived-from: [intent.md]")
	checkCLI(t, repo, 3, "intent.md is missing", "approve", "spec")
	writeFile(t, repo, "work/intent.md", "goal")
	checkCLI(t, repo, 0, "next: execute", "approve", "plan", "intent", "spec")
	if err := os.Remove(filepath.Join(repo, "work", "intent.md")); err != nil {
		t.Fatal(err)
	}
	checkCLI(t, repo, 3, "missing but has an approval snapshot", "enter", "spec")
	checkCLI(t, repo, 0, "intent", "enter", "intent")
}
func TestExternalDependenciesFollowActiveStore(t *testing.T) {
	for _, storage := range []string{"local", "committed"} {
		t.Run(storage, func(t *testing.T) {
			repo := topicRepo(t).dir
			git(t, repo, "config", "agentics.flowStorage", storage)
			root := repo
			if storage == "local" {
				root = filepath.Join(repo, ".git", "agentics", "work")
			}
			const first = "derived-from: none\n## S1\n### Task a: First\n- [ ] Complete a\n## S2\n### Task b: Next\n- [ ] Complete b\n**Dependencies:** a\n"
			writeFile(t, root, "work/plan.md", first)
			checkCLI(t, repo, 3, "approved first", "enter", "execute", "work", "--slice", "S2")
			checkCLI(t, repo, 0, "approved: plan.md", "approve", "plan")
			checkCLI(t, repo, 3, "dependency a in slice S1", "done", "b")
			got := checkCLI(t, repo, 0, "agentics-flow:work#S2", "--for", "sql")
			if strings.Contains(got, "INSERT INTO todo_deps") || strings.Contains(got, "First") {
				t.Fatal(got)
			}
			writeFile(t, root, "work/plan.md", strings.Replace(first, "[ ]", "[x]", 1))
			checkCLI(t, repo, 0, "b: Next (ready)", "enter", "execute")
			checkCLI(t, repo, 0, "TASK_UPDATE", "done", "b", "--for", "tasks")
			checkCLI(t, repo, 0, "gate", "enter", "gate")
		})
	}
}

func TestEmptyAndBriefPreconditions(t *testing.T) {
	repo := topicRepo(t).dir
	checkCLI(t, repo, 3, "next: intent", "enter", "execute", "work")
	writeFile(t, repo, "work/brief.md", "## Task\n- [ ] Complete x\n")
	checkCLI(t, repo, 0, "approved: brief", "approve", "brief")
	writeFile(t, repo, "work/brief.md", "## Task\n- [X] Complete x\n")
	checkCLI(t, repo, 3, "changed since approval", "done", "x")
}
