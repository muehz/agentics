package flow

import (
	"strings"
	"testing"
)

func TestDeliveryPaths(t *testing.T) {
	for _, tc := range []struct {
		spec, plan        string
		brief, full, need bool
		next              string
	}{
		{"", "", false, false, false, "intent"},
		{"", "derived-from: none\n" + legacy, false, false, false, "decompose"},
		{"", legacy, false, false, false, "decompose"},
		{"", legacy, true, false, false, "intent"},
		{"", "---\nderived-from: [spec.md]\n---\n", true, true, false, "spec"},
		{"", "derived-from: [intent.md]", false, true, true, "intent"},
		{"derived-from: none", "", false, true, false, "spec"},
		{"---\nderived-from: [intent.md]\n---", "", false, true, true, "intent"},
		{"# Intro\n\n~~~\nderived-from: intent.md\n~~~", "", false, true, false, "spec"},
	} {
		p := folderPaths{live: t.TempDir(), approved: t.TempDir()}
		if tc.spec != "" {
			writeFile(t, p.live, "spec.md", tc.spec)
		}
		if tc.plan != "" {
			writeFile(t, p.live, "plan.md", tc.plan)
		}
		if tc.brief {
			writeFile(t, p.live, "brief.md", "## Task")
		}
		f, e := loadFlow(p, binding{})
		if e != nil || f.full != tc.full || f.needIntent != tc.need || f.next() != tc.next || f.brief != (tc.brief && !tc.full) {
			t.Errorf("%+v: got %+v %v", tc, f, e)
		}
	}
}

func TestSliceSelection(t *testing.T) {
	p, e := parsePlan([]byte(sliced + "## S3\nRetired: no longer needed\n## S4\n"))
	if e != nil {
		t.Fatal(e)
	}
	for _, id := range []string{"S3", "S9"} {
		_, e := p.selectTasks([]string{id})
		wantFailure(t, e, 2, id)
	}
	ids := []string{"S2", "S1"}
	q, e := p.selectTasks(ids)
	if e != nil || strings.Join(ids, ",") != "S1,S2" || len(q.tasks) != 2 || q.ready() != "task-3" {
		t.Fatalf("%+v %v %v", q, e, ids)
	}
}
func TestSummaryAndSQL(t *testing.T) {
	repo := topicRepo(t).dir
	env := func(string) string { return "" }
	want := func(expected string) {
		t.Helper()
		if got := StartupSummary(repo, env); got != expected {
			t.Errorf("summary %q, want %q", got, expected)
		}
	}
	want("")
	if StartupSummary("", env) != "" {
		t.Fatal("empty directory")
	}
	checkCLI(t, repo, 0, "intent", "enter", "intent", "docs/work")
	want("Flow: work · intent")
	writeFile(t, repo, "docs/work/plan.md", "derived-from: none\n"+sliced)
	want("Flow: work · decompose")
	checkCLI(t, repo, 0, "next: execute", "approve", "plan")
	want("Flow: work · execute · 0/2 · next task-3")
	checkCLI(t, repo, 0, "Plan file:", "enter", "execute", "--for", "sql")
	checkCLI(t, repo, 0, "waiting on external: task-3 in S1", "enter", "execute", "--slice", "s2")
	want("Flow: work[S2] · execute · 0/1 · next blocked")
	checkCLI(t, repo, 3, "merge S1 into this branch first", "done", "auth-1")
	checkCLI(t, repo, 2, "outside bound slices", "done", "task-3")
	writeFile(t, repo, "docs/work/plan.md", "derived-from: none\n## S2\n### Task 8: OK\n- [x] Complete task-8\n")
	want("Flow: work[S2] · gate · 1/1 · next gate")
	writeFile(t, repo, "docs/work/plan.md", "derived-from: none\n## S2\n### Task bogus!\n")
	want("")
	for _, bad := range []string{"work\nextra", "døcs", "work#S2\t", "work#S１"} {
		git(t, repo, "config", topicKey, bad)
		want("")
	}
}

func TestSummaryLimit(t *testing.T) {
	f := workflow{binding: binding{folder: strings.Repeat("f", 180), slices: []string{"S1", "S2"}}}
	if got := f.summary(); len(got) != 160 || !strings.HasSuffix(got, "[S1,S2] · intent") {
		t.Errorf("truncation %q", got)
	}
	f.slices = []string{"S" + strings.Repeat("1", 155)}
	if f.summary() != "" {
		t.Error("oversized suffix")
	}
	for _, id := range []string{"s1", "S2\n", "S2\x00", "S_"} {
		f.slices = []string{id}
		if f.summary() != "" {
			t.Errorf("accepted slice %q", id)
		}
	}
	f = exampleFlow(t)
	f.standalone = true
	f.plan = artifact{present: true, approved: true}
	f.view.tasks[1].id = "bad\n"
	if f.summary() != "" {
		t.Error("accepted bad ID")
	}
}
