package flow

import (
	"bytes"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

// Restrict the oracle to complete, unambiguous pairs so that it can count
// directly from the input without sharing the parser's Markdown machinery.
var simplePair = regexp.MustCompile(`^### Task ([0-9]+): [^\r\n]+\r?\n- \[[ x]\] Complete task-([0-9]+)(?:(?:\r?\n)+|$)`)

func referenceIDs(body []byte) []string {
	var ids []string
	seen := map[string]bool{}
	for len(body) > 0 {
		m := simplePair.FindSubmatch(body)
		if m == nil || !bytes.Equal(m[1], m[2]) {
			return nil
		}
		id := "task-" + string(m[1])
		if seen[id] {
			return nil
		}
		seen[id] = true
		ids = append(ids, id)
		body = body[len(m[0]):]
	}
	return ids
}

func TestReferenceIDsEmptyLines(t *testing.T) {
	for _, eol := range []string{"\n", "\r\n"} {
		body := strings.Join([]string{
			"### Task 2: Second", "- [x] Complete task-2", "",
			"### Task 3: Third", "- [ ] Complete task-3", "",
		}, eol)
		if got := referenceIDs([]byte(body)); !reflect.DeepEqual(got, []string{"task-2", "task-3"}) {
			t.Errorf("line ending %q: got %v, want [task-2 task-3]", eol, got)
		}
	}
}

func FuzzFlowParse(f *testing.F) {
	for _, seed := range []string{
		"### Task 1: First\n- [ ] Complete task-1\n",
		"### Task 2: Second\n- [x] Complete task-2\n\n### Task 3: Third\n- [ ] Complete task-3\n",
		"### Task 2: Second\n- [x] Complete task-2\n\r### Task 3: Third\n- [ ] Complete task-3\n",
		sliced, legacy, "## Task\r\n\r\n- [ ] Complete build\r\n\r\n- **Files:** foo",
		"## Task\n- [X] Complete broken", "### Task a\n**Dependencies:** a", "~~~\n### Task 4\n~~~", "",
	} {
		f.Add([]byte(seed))
	}
	f.Fuzz(func(t *testing.T, body []byte) {
		for _, name := range []string{"plan.md", "brief.md"} {
			parse := parsePlan
			if name == "brief.md" {
				parse = func(b []byte) (taskSet, *FlowError) { return parseTasks(b, true) }
			}
			p, e := parse(body)
			q, other := parse(body)
			if !reflect.DeepEqual(p, q) || !reflect.DeepEqual(e, other) {
				t.Fatal("nondeterministic parse", name)
			}
			norm := normalizeArtifact(name, body)
			if !bytes.Equal(norm, normalizeArtifact(name, norm)) {
				t.Fatalf("normalization changed %s twice: %q", name, norm)
			}
			if name == "plan.md" {
				if ids := referenceIDs(body); len(ids) > 0 {
					var got []string
					for _, task := range p.tasks {
						got = append(got, task.id)
					}
					if e != nil || strings.Join(got, ",") != strings.Join(ids, ",") {
						t.Fatalf("independent task IDs: want %v got %v (%v)", ids, got, e)
					}
				}
			}
		}
	})
}
