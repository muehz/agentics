package flow

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestBriefNormalization(t *testing.T) {
	const src = "## Task \t\r\n\r\n- [x] Complete build.1\r\n\n- **Files:** a\n\n## Divergences\nextra\n## Next\t\n\n"
	const want = "## Task\n\n- **Files:** a\n\n## Next\n"
	if got := string(normalizeArtifact("brief.md", []byte(src))); got != want {
		t.Errorf("normalized %q, want %q", got, want)
	}
}

func TestBriefNormalizationPreservesBodyCheckboxes(t *testing.T) {
	for _, marker := range []string{"- **files:**", "- **ACCEPTANCE CRITERION:**", "- **VeriFication:**", "- **constraints:**"} {
		src := "## Task\n" + marker + " details\n- [x] Complete example\n"
		checkNormalization(t, "brief.md", src, src)
	}
}

func checkNormalization(t *testing.T, name, src, want string) {
	t.Helper()
	first := normalizeArtifact(name, []byte(src))
	second := normalizeArtifact(name, first)
	if string(first) != want || string(second) != want {
		t.Errorf("%s %q: first pass %q, second pass %q, want %q", name, src, first, second, want)
	}
}

func TestArtifactLineEndings(t *testing.T) {
	const src = "a\r\r\nb\r \n\xff\t\r \t\r\nc\r\r"
	const want = "a\nb\n\xff\nc\n"
	for _, name := range []string{"intent.md", "spec.md", "plan.md", "brief.md"} {
		checkNormalization(t, name, src, want)
	}
}

func TestFencesAndSections(t *testing.T) {
	const status = "- [ ] Complete brief"
	const task = "## Task\n"
	const tick = "```"
	for _, c := range []struct{ src, want string }{
		{"", ""},
		{task + status + "\n\ncontent", task + "content\n"},
		{task + status + "\n" + status, task},
		{task + status + "\n\n- [x] Complete b\n\nfoo", task + "foo\n"},
		{task + "\n" + status + "\n\n- [ ] Complete b\n\n- **Files:** x", task + "\n- **Files:** x\n"},
		{task + status + "\n\n\n- [ ] Complete b\n\n\nfoo", task + "\n\nfoo\n"},
		{task + "  ## Divergences\nbody", task + "  ## Divergences\nbody\n"},
		{task + "## \n" + status, task + "##\n" + status + "\n"},
		{task + " ## \n" + status, task + " ##\n"},
		{task + "## Divergences\n~~~\n## Inside\n~~~\r \r\n## \n" + status, task + "##\n" + status + "\n"},
		{"## Divergences\n~~~\n## Inside\n~~~\n## Next\nkept", "## Next\nkept\n"},
		{task + " " + tick + "a`\n" + status, task + " " + tick + "a`\n"},
		{"before\n## Divergences\n## \nafter", "before\n##\nafter\n"},
	} {
		checkNormalization(t, "brief.md", c.src, c.want)
	}
	for _, prefix := range []string{"- **Files:**", "- **Verification:**", "- **Constraints:**", "- **Acceptance criterion:**", "### Child", "\t~~~~lang\n~~~\n~~~~text\n" + tick, " " + tick + "go\n## Divergences"} {
		src := task + prefix + "\n" + status + "\n"
		if got := string(normalizeArtifact("brief.md", []byte(src))); got != src {
			t.Errorf("lost protected content: %q", got)
		}
	}
	for _, name := range []string{"intent.md", "spec.md", "plan.md"} {
		src := task + status + "\n## Divergences\nkept\n"
		if got := string(normalizeArtifact(name, []byte(src+"\n\n"))); got != src {
			t.Errorf("%s: %q", name, got)
		}
	}
}

func TestLineDiff(t *testing.T) {
	pad := strings.Repeat("unchanged\n", 50000)
	for _, c := range []struct {
		old, new string
		a, d     int
	}{
		{"", "", 0, 0}, {"", "a\nb\n", 2, 0}, {"a\n", "", 0, 1},
		{"a\nb\na\n", "b\na\nc\n", 1, 1},
		{"a\nb\n", "c\nd\ne\n", 3, 2},
		{pad + "old\n" + pad, pad + "new\nextra\n" + pad, 2, 1},
	} {
		a, d, exact := lineDiff([]byte(c.old), []byte(c.new))
		if !exact || a != c.a || d != c.d {
			t.Errorf("got +%d -%d (exact %t), want exactly +%d -%d", a, d, exact, c.a, c.d)
		}
	}
}

func TestLineDiffByteBudget(t *testing.T) {
	// Only the 256 × 256 pairs of interior lines have matching lengths.
	// At 1 KiB each, comparing them takes exactly the 64 MiB budget.
	for _, tc := range []struct {
		width, count int
		exact        bool
	}{{1024, 2, true}, {1025, 258, false}} {
		middle := strings.Repeat(strings.Repeat("x", tc.width)+"\n", 256)
		a, d, exact := lineDiff([]byte("old\n"+middle+"old\n"), []byte("live\n"+middle+"live\n"))
		if a != tc.count || d != tc.count || exact != tc.exact {
			t.Errorf("width %d: got +%d -%d (exact %t), want +%d -%d (exact %t)", tc.width, a, d, exact, tc.count, tc.count, tc.exact)
		}
	}
}

func TestApprovalDiffBudget(t *testing.T) {
	repo, p := approvalCLI(t)
	// After trimming the ends, the shared interior line saves one edit on
	// each side at the 1,000 × 1,000 comparison limit.
	old := "first\nold\nshared\n" + strings.Repeat("old\n", 998) + "last\n"
	live := "first\nnew\nshared\n" + strings.Repeat("new\n", 998) + "last\n"
	writeFile(t, repo, "work/intent.md", old)
	checkCLI(t, repo, 0, "approved: intent.md (1002 lines)", "approve", "intent")
	writeFile(t, repo, "work/intent.md", live)
	checkCLI(t, repo, 3, "changed since approval (+999 -999)", "enter", "spec")

	live = strings.Replace(live, "last\n", "extra\nlast\n", 1)
	writeFile(t, repo, "work/intent.md", live)
	hint := diffHint(filepath.Join(p.approved, "intent.md"), filepath.Join(repo, "work", "intent.md"))
	checkCLI(t, repo, 3, "intent.md changed since approval (at most +1001 -1000)\n"+hint+"\nnext: intent", "enter", "spec")
	checkSnapshot(t, p, "intent", old)
	checkCLI(t, repo, 0, "approved: intent.md (1003 lines, at most +1001 -1000 since last approval)", "approve", "intent")
	checkSnapshot(t, p, "intent", live)
	checkCLI(t, repo, 0, "enter: spec work", "enter", "spec")
}

func TestDiffHints(t *testing.T) {
	const path = "a'b‘’‚‛"
	bash := "git diff --no-index -- 'a'\\''b‘’‚‛' 'live path'"
	want := "diff: " + bash
	if runtime.GOOS == "windows" {
		want = "diff (PowerShell): git diff --no-index -- 'a''b'‘'’'‚'‛' 'live path'\ndiff (Bash): " + bash
	}
	if got := diffHint(path, "live path"); got != want {
		t.Errorf("got %q, want %q", got, want)
	}
	for _, bad := range []string{"\x00", "\r", "\n", "\t", "\u0085", "\xff"} {
		for _, pair := range [][2]string{{path, bad}, {bad, path}} {
			got := diffHint(pair[0], pair[1])
			if !strings.Contains(got, "approved snapshot: \"") || !strings.Contains(got, "\nlive file: \"") || strings.Contains(got, "git diff") || strings.Contains(got, bad) && bad != "\n" {
				t.Errorf("unsafe hint %q", got)
			}
		}
	}
}

func approvalFixture(t *testing.T) folderPaths {
	t.Helper()
	v := topicRepo(t)
	p, e := v.resolveFolder("docs/work", true)
	if e != nil {
		t.Fatal(e)
	}
	for _, name := range []string{"intent", "spec", "plan", "brief"} {
		writeFile(t, p.live, name+".md", name+" \r\n\n")
	}
	return p
}

func checkSnapshot(t *testing.T, p folderPaths, name, want string) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(p.approved, name+".md"))
	if want == "" {
		if !os.IsNotExist(err) {
			t.Fatalf("%s should be absent, got %q %v", name, data, err)
		}
	} else if err != nil || string(data) != want {
		t.Fatalf("%s: got %q, %v, want %q", name, data, err, want)
	}
}

func TestPrevalidateAll(t *testing.T) {
	p := approvalFixture(t)
	var order []string
	checks := BatchValidateFuncs{
		Provenance: func(path string, body []byte) *FlowError { order = append(order, filepath.Base(path)); return nil },
		Plan:       func(path string, body []byte) *FlowError { return failure(2, "invalid plan") },
		Brief:      func(path string, body []byte) *FlowError { return failure(3, "invalid brief") },
	}
	approve := func(code int, why string, targets ...string) {
		t.Helper()
		_, e := p.approve(targets, false, checks)
		wantFailure(t, e, code, why)
		if _, err := os.Stat(p.approved); !os.IsNotExist(err) {
			t.Fatalf("approval directory changed: %v", err)
		}
	}
	approve(2, "invalid plan", "plan", "intent", "spec", "intent")
	if !slices.Equal(order, []string{"intent.md", "spec.md", "plan.md"}) {
		t.Fatalf("order %v", order)
	}
	approve(3, "invalid brief", "brief")
	approve(2, "brief", "spec", "brief")
	approve(2, "target", "other")
	approve(2, "target")
	approve(3, "intent", "spec")
	approve(3, "spec", "intent", "plan")
	checks.Provenance = func(string, []byte) *FlowError { return failure(2, "invalid provenance") }
	approve(2, "invalid provenance", "intent")
}

func approveOK(t *testing.T, p folderPaths, undo bool, targets ...string) string {
	t.Helper()
	lines, e := p.approve(targets, undo, BatchValidateFuncs{})
	if e != nil {
		t.Fatal(e)
	}
	return strings.Join(lines, "\n")
}

func TestApprovalLifecycle(t *testing.T) {
	p := approvalFixture(t)
	if got := approveOK(t, p, false, "plan", "spec", "intent", "intent"); got != "approved: intent.md (1 lines)\napproved: spec.md (1 lines)\napproved: plan.md (1 lines)" {
		t.Fatalf("batch output %q", got)
	}
	for _, name := range []string{"intent", "spec", "plan"} {
		checkSnapshot(t, p, name, name+"\n")
	}
	if got := approveOK(t, p, false, "intent"); got != "approved: intent.md (1 lines, unchanged)" {
		t.Fatal(got)
	}
	checkSnapshot(t, p, "spec", "spec\n")
	writeFile(t, p.live, "plan.md", "edited")
	if got := approveOK(t, p, false, "plan"); got != "approved: plan.md (already approved; first snapshot retained)" {
		t.Fatal(got)
	}
	checkSnapshot(t, p, "plan", "plan\n")
	writeFile(t, p.live, "intent.md", "changed")
	_, e := p.approve([]string{"intent", "plan"}, false, BatchValidateFuncs{})
	wantFailure(t, e, 3, "spec")
	checkSnapshot(t, p, "intent", "intent\n")
	checkSnapshot(t, p, "spec", "spec\n")
	_, e = p.approve([]string{"intent"}, false, BatchValidateFuncs{AfterSupersede: func() *FlowError { return failure(1, "interrupted") }})
	wantFailure(t, e, 1, "interrupted")
	checkSnapshot(t, p, "intent", "intent\n")
	checkSnapshot(t, p, "spec", "")
	checkSnapshot(t, p, "spec.superseded", "spec\n")
	approveOK(t, p, false, "intent")
	checkSnapshot(t, p, "intent", "changed\n")
	if got := approveOK(t, p, false, "spec"); !strings.Contains(got, "plan approval retained; run \"agx flow approve plan --undo\" if tasks must change") {
		t.Fatal(got)
	}
	checkSnapshot(t, p, "spec.superseded", "")
	checkSnapshot(t, p, "plan", "plan\n")
	approveOK(t, p, true, "intent")
	checkSnapshot(t, p, "intent", "")
	checkSnapshot(t, p, "spec", "")
	checkSnapshot(t, p, "spec.superseded", "spec\n")
	approveOK(t, p, false, "intent", "spec")
	for range 2 {
		approveOK(t, p, true, "spec", "plan")
	}
	checkSnapshot(t, p, "spec", "")
	checkSnapshot(t, p, "plan", "")
	writeFile(t, p.live, "brief.md", "## Task\n- [ ] Complete brief\ntext\n## Divergences\nentry")
	approveOK(t, p, false, "brief")
	checkSnapshot(t, p, "brief", "## Task\ntext\n")
	for range 2 {
		approveOK(t, p, true, "brief")
	}
	checkSnapshot(t, p, "brief", "")
}

func TestBadSnapshotPreflight(t *testing.T) {
	p := approvalFixture(t)
	approveOK(t, p, false, "intent", "spec")
	writeFile(t, p.live, "intent.md", "changed")
	if err := os.Mkdir(filepath.Join(p.approved, "spec.superseded.md"), 0700); err != nil {
		t.Fatal(err)
	}
	_, e := p.approve([]string{"intent"}, false, BatchValidateFuncs{})
	wantFailure(t, e, 2, "unsafe file")
	checkSnapshot(t, p, "intent", "intent\n")
	checkSnapshot(t, p, "spec", "spec\n")
	if err := os.Mkdir(filepath.Join(p.approved, "brief.md"), 0700); err != nil {
		t.Fatal(err)
	}
	_, e = p.approve([]string{"brief"}, false, BatchValidateFuncs{})
	wantFailure(t, e, 2, "unsafe file")
	if err := os.Remove(filepath.Join(p.live, "brief.md")); err != nil {
		t.Fatal(err)
	}
	_, e = p.approve([]string{"brief"}, true, BatchValidateFuncs{})
	wantFailure(t, e, 2, "unsafe file")
	if err := os.Remove(filepath.Join(p.approved, "spec.superseded.md")); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(p.live, "spec.md")); err != nil {
		t.Fatal(err)
	}
	_, e = p.approve([]string{"intent", "spec"}, false, BatchValidateFuncs{})
	wantFailure(t, e, 3, "missing spec.md")
	checkSnapshot(t, p, "intent", "intent\n")
}

func TestSpecSideEffectsPreflight(t *testing.T) {
	p := approvalFixture(t)
	approveOK(t, p, false, "intent", "spec")
	writeFile(t, p.live, "spec.md", "new")
	for _, name := range []string{"spec.superseded.md", "plan.md"} {
		path := filepath.Join(p.approved, name)
		if err := os.Mkdir(path, 0700); err != nil {
			t.Fatal(err)
		}
		_, e := p.approve([]string{"spec"}, false, BatchValidateFuncs{})
		wantFailure(t, e, 2, "unsafe file")
		checkSnapshot(t, p, "spec", "spec\n")
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
	}
}

func TestRetainedSnapshotPermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX modes")
	}
	p := approvalFixture(t)
	approveOK(t, p, false, "intent", "spec", "plan")
	for _, file := range []string{"intent.md", "spec.md", "plan.md"} {
		if err := os.Chmod(filepath.Join(p.approved, file), 0644); err != nil {
			t.Fatal(err)
		}
	}
	approveOK(t, p, false, "intent", "plan")
	writeFile(t, p.live, "intent.md", "second")
	approveOK(t, p, false, "intent")
	for _, file := range []string{"intent.md", "spec.superseded.md", "plan.md"} {
		if info, err := os.Stat(filepath.Join(p.approved, file)); err != nil || info.Mode().Perm() != 0600 {
			t.Fatalf("snapshot mode: %v %v", info, err)
		}
	}
}
