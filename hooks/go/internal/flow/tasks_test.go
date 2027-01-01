package flow

import (
	"slices"
	"strings"
	"testing"
)

const legacy = "### Task 3: First task\n\n**Dependencies:** None\n"
const sliced = "## S1: Base\n" + legacy + "## s2 — Followup\n### Task 4: Later\n**ID:** auth-1 **Dependencies:**\n`task-3` **Packet\nreview:** yes\n"

func TestPlanMetadata(t *testing.T) {
	data := "~~~\n### Task 7: fake\n~~~\n" + sliced + "**Files:**\n- [X] Complete not metadata\n"
	p, e := parsePlan([]byte(strings.ReplaceAll(data, "\n", "\r\n")))
	if e != nil || len(p.tasks) != 2 {
		t.Fatalf("expected two tasks, got %+v, %v", p, e)
	}
	a, b := p.tasks[0], p.tasks[1]
	if a.id != "task-3" || a.title != "First task" || a.slice != "S1" || b.slice != "S2" || b.id != "auth-1" || !slices.Equal(b.deps, []string{"task-3"}) {
		t.Fatalf("%+v %+v", a, b)
	}
}

func TestMalformedTasks(t *testing.T) {
	const a = "### Task a: first\n"
	const b = "### Task b: second\n"
	const box = "- [ ] Complete a\n"
	for _, tc := range []struct{ data, why string }{
		{a + a, "duplicate task"}, {a + "**Dependencies:** nope", "unknown dependency"},
		{a + "**Dependencies:** b\n" + b + "**Dependencies:** a", "cycle"},
		{a + "**Dependencies:** a+b", "invalid dependency"},
		{a + "- [X] Complete a", "malformed"}, {a + "- [ ] Complete a b", "malformed"},
		{a + box + box, "multiple"}, {a + "- [x] Complete b", "mismatch"},
		{a + box + b, "missing"}, {"### Task ?", "invalid task"},
		{"## S1\n\nRetired: gone\n" + a + "## S2\n" + b + "**Dependencies:** a", "retired"},
	} {
		_, e := parsePlan([]byte(tc.data))
		if e == nil || e.Code != 2 || !strings.Contains(e.Message, tc.why) {
			t.Errorf("%q want %s, got %v", tc.data, tc.why, e)
		}
	}
}

func TestStatusBoundaries(t *testing.T) {
	for _, brief := range []bool{false, true} {
		head := "### Task auth: Auth"
		stops := []string{"**Files:**", "**Acceptance criteria:**", "#### Work", "**Steps:**", "<details>"}
		if brief {
			head = "## Task"
			stops = []string{"- **Files:**", "- **Verification:**", "- **Constraints:**", "- **Acceptance criterion:**", "### Other"}
		}
		for _, stop := range stops {
			p, e := parseTasks([]byte(head+"\n~~~\n- [ ] Complete fake\n~~~\n- [x] Complete auth\n"+stop+"\n- [ ] Complete migration documentation\n"), brief)
			if e != nil || len(p.tasks) != 1 || !p.tasks[0].done || p.tasks[0].id != "auth" || p.tasks[0].status != 4 {
				t.Errorf("%q: %+v %v", stop, p, e)
			}
		}
	}
}

func TestInsertionPreservesSpacing(t *testing.T) {
	for _, src := range []string{"## Task", "## Task\r\n- **Files:** a", "## Task\n\n- **Files:** a\n", "## Task\n\n\nIntro\n", "## Task\n\n"} {
		p, e := parseTasks([]byte(src), true)
		if e != nil {
			t.Fatal(e)
		}
		after := p.insert([]byte(src))
		if !strings.Contains(string(after), "- [ ] Complete brief") || string(normalizeArtifact("brief.md", after)) != string(normalizeArtifact("brief.md", []byte(src))) {
			t.Errorf("changed %q to %q", src, after)
		}
	}
}

func TestWrappedMetadataStopsAtLists(t *testing.T) {
	for _, bullet := range []string{"* ", "+ ", "2. ", "1) "} {
		p, e := parsePlan([]byte(legacy + "### Task b: B\n**Dependencies:** task-3\n" + bullet + "note"))
		if e != nil || len(p.tasks) != 2 || !slices.Equal(p.tasks[1].deps, []string{"task-3"}) {
			t.Errorf("marker %q: %+v %v", bullet, p, e)
		}
	}
}

func TestTrailingSpaceIsNotCanonical(t *testing.T) {
	_, e := parsePlan([]byte("### Task a\r\n- [ ] Complete a \r\n"))
	wantFailure(t, e, 2, "malformed")
}
