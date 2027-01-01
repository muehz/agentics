package flow

import (
	"bytes"
	"regexp"
	"slices"
	"strings"
)

type task struct {
	id, title, slice string
	deps             []string
	heading, status  int
	done             bool
}

type planSlice struct {
	order   int
	retired bool
}

type taskSet struct {
	scope  []string
	tasks  []*task
	slices map[string]planSlice
	byID   map[string]*task
}

var (
	taskID       = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)
	malformed    = regexp.MustCompile(`^- \[[ xX]\]\s+Complete\b`)
	sliceHeading = regexp.MustCompile(`^## ([Ss][0-9]+)\b`)
	digits       = regexp.MustCompile(`^[0-9]+$`)
	listItem     = regexp.MustCompile(`^[ \t]*(?:[-+*]|[0-9]+[.)])[ \t]`)
	label        = regexp.MustCompile(`\*\*[^*]+:\*\*`)
)

func parsePlan(body []byte) (taskSet, *FlowError) { return parseTasks(body, false) }

func parsePlanSlices(body []byte) (taskSet, *FlowError) {
	p := taskSet{slices: map[string]planSlice{}}
	lines := artifactLines(body)
	for i, line := range lines {
		if line.section {
			if _, e := p.readSlice(lines[i:]); e != nil {
				return p, e
			}
		}
	}
	return p, nil
}

func (p *taskSet) readSlice(section []artifactLine) (string, *FlowError) {
	m := sliceHeading.FindSubmatch(section[0].text)
	if m == nil {
		return "", nil
	}
	id := strings.ToUpper(string(m[1]))
	if _, seen := p.slices[id]; seen {
		return "", failure(2, "duplicate slice %s", id)
	}
	// Index every heading, including retired and empty sections. Selection
	// uses declaration order independently of the order IDs were requested.
	info := planSlice{order: len(p.slices)}
	for _, next := range section[1:] {
		if next.fenced || len(next.text) == 0 {
			continue
		}
		info.retired = strings.HasPrefix(strings.TrimSpace(string(next.text)), "Retired:")
		break
	}
	p.slices[id] = info
	return id, nil
}

func parseTasks(body []byte, brief bool) (taskSet, *FlowError) {
	return parseTasksWithin(body, brief, nil)
}

func parseTasksWithin(body []byte, brief bool, budget *startupBudget) (taskSet, *FlowError) {
	p := taskSet{slices: map[string]planSlice{}, byID: map[string]*task{}}
	lines := artifactLines(body)
	raw := bytes.Split(body, []byte{'\n'})
	slice := ""
	for i, line := range lines {
		if line.fenced {
			continue
		}
		text := string(line.text)
		if !brief && line.section {
			var e *FlowError
			slice, e = p.readSlice(lines[i:])
			if e != nil {
				return p, e
			}
		}
		if !brief && text == "### Task" {
			return p, failure(2, "invalid task heading at line %d", i+1)
		}
		if brief && text != "## Task" || !brief && !strings.HasPrefix(text, "### Task ") {
			continue
		}
		t := &task{heading: i, slice: slice, id: "brief", title: "Brief"}
		if !brief {
			rest := strings.TrimSpace(strings.TrimPrefix(text, "### Task "))
			if rest == "" {
				return p, failure(2, "invalid task at line %d", i+1)
			}
			token := strings.Fields(rest)[0]
			t.id = strings.TrimSuffix(token, ":")
			if digits.MatchString(t.id) {
				t.id = "task-" + t.id
			}
			t.title = strings.TrimSpace(strings.TrimPrefix(rest, token))
		}
		if p.slices[slice].retired {
			continue
		}
		if brief && len(p.tasks) > 0 {
			return p, failure(2, "multiple brief task sections")
		}
		if budget != nil {
			if budget.tasksLeft == 0 {
				return p, failure(1, "%v", errStartupBudget)
			}
			budget.tasksLeft--
		}
		if e := t.readPreamble(lines[i+1:], raw[i+1:], brief, budget); e != nil {
			return p, e
		}
		if !taskID.MatchString(t.id) {
			return p, failure(2, "invalid task ID %q at line %d", t.id, i+1)
		}
		if p.byID[t.id] != nil {
			return p, failure(2, "duplicate task %s", t.id)
		}
		p.byID[t.id] = t
		p.tasks = append(p.tasks, t)
	}
	return p, p.validate()
}

func (t *task) readPreamble(lines []artifactLine, raw [][]byte, brief bool, budget *startupBudget) *FlowError {
	var paragraph []string
	var gotID bool
	var statusID string
	seenDeps := map[string]bool{}
	flush := func() *FlowError {
		text := strings.Join(paragraph, " ")
		paragraph = nil
		if brief {
			return nil
		}
		if _, rest, ok := strings.Cut(text, "**ID:**"); ok && !gotID {
			if words := strings.Fields(rest); len(words) > 0 && !strings.HasPrefix(words[0], "**") {
				t.id = words[0]
				gotID = true
			}
		}
		if _, rest, ok := strings.Cut(text, "**Dependencies:**"); ok {
			if next := label.FindStringIndex(rest); next != nil {
				rest = rest[:next[0]]
			}
			rest = strings.TrimSpace(rest)
			if rest != "" && !strings.EqualFold(rest, "none") {
				// Charge every reference before splitting, including repeats.
				if budget != nil {
					n := strings.Count(rest, ",") + 1
					if n > budget.depsLeft {
						return failure(1, "%v", errStartupBudget)
					}
					budget.depsLeft -= n
				}
				for rawID := range strings.SplitSeq(rest, ",") {
					if id := dependencyID(rawID); !seenDeps[id] {
						seenDeps[id] = true
						t.deps = append(t.deps, id)
					}
				}
			}
		}
		return nil
	}
	for i, line := range lines {
		text := string(line.text)
		if line.fenced {
			if e := flush(); e != nil {
				return e
			}
			continue
		}
		if preambleEnd(text, brief) {
			break
		}
		// Fences and headings ignore trailing blanks, but a status line
		// must match the complete physical line except for its CRLF.
		original := bytes.TrimSuffix(raw[i], []byte{'\r'})
		if taskStatus.Match(original) {
			if t.status != 0 {
				return failure(2, "multiple status lines at line %d", t.heading+i+2)
			}
			t.status = t.heading + i + 1
			t.done = text[3] == 'x'
			statusID = strings.TrimPrefix(text[6:], "Complete ")
		} else if malformed.Match(original) {
			return failure(2, "malformed Complete checkbox at line %d", t.heading+i+2)
		}
		if brief && t.title == "Brief" && text != "" && !strings.HasPrefix(text, "- ") {
			t.title = text
		}
		if text == "" || listItem.MatchString(text) {
			if e := flush(); e != nil {
				return e
			}
			continue
		}
		paragraph = append(paragraph, strings.TrimSpace(text))
	}
	if e := flush(); e != nil {
		return e
	}
	if statusID != "" {
		if brief {
			t.id = statusID
		} else if t.id != statusID {
			return failure(2, "status ID mismatch for task %s at line %d", t.id, t.status+1)
		}
	}
	return nil
}

func dependencyID(raw string) string {
	id := strings.TrimSpace(raw)
	if len(id) >= 2 && id[0] == 96 && id[len(id)-1] == 96 {
		return id[1 : len(id)-1]
	}
	return id
}

func preambleEnd(text string, brief bool) bool {
	return strings.HasPrefix(text, "#") || preambleMarker(text, brief)
}

func preambleMarker(text string, brief bool) bool {
	markers := []string{"**files:**", "**acceptance criteria:**", "**steps:**", "<details>"}
	if brief {
		markers = []string{"- **files:**", "- **acceptance criterion:**", "- **verification:**", "- **constraints:**"}
	}
	lower := strings.ToLower(text)
	for _, marker := range markers {
		if strings.HasPrefix(lower, marker) {
			return true
		}
	}
	return false
}

func (p taskSet) validate() *FlowError {
	type frame struct {
		task *task
		next int
	}
	const (
		visiting uint8 = iota + 1
		visited
	)
	state := make(map[*task]uint8, len(p.tasks))
	var stack []frame
	var missing []string
	for _, root := range p.tasks {
		if root.status == 0 {
			missing = append(missing, root.id)
		}
		if state[root] == visited {
			continue
		}
		state[root] = visiting
		stack = append(stack, frame{task: root})
		for len(stack) > 0 {
			top := &stack[len(stack)-1]
			t := top.task
			if top.next == len(t.deps) {
				state[t] = visited
				stack = stack[:len(stack)-1]
				continue
			}
			// Finish each dependency before checking its siblings so the first
			// diagnostic follows depth-first declaration order.
			id := t.deps[top.next]
			top.next++
			if !taskID.MatchString(id) {
				return failure(2, "task %s: invalid dependency %q", t.id, id)
			}
			dep := p.byID[id]
			if dep == nil {
				return failure(2, "task %s: unknown dependency %s (missing or retired)", t.id, id)
			}
			switch state[dep] {
			case visiting:
				return failure(2, "dependency cycle at task %s", dep.id)
			case visited:
				continue
			}
			state[dep] = visiting
			stack = append(stack, frame{task: dep})
		}
	}
	if len(missing) > 0 && len(missing) < len(p.tasks) {
		return failure(2, "missing task status lines: %s", strings.Join(missing, ", "))
	}
	return nil
}

// insert leaves the original separators in place. Where the heading already
// has a blank line, surround the checkbox with one additional separator so
// removing it during approval comparison restores the original bytes.
func (p taskSet) insert(body []byte) []byte {
	lines := bytes.Split(body, []byte{'\n'})
	for _, t := range p.tasks {
		i := t.heading
		sep := "\n"
		if bytes.HasSuffix(lines[i], []byte{'\r'}) {
			sep = "\r\n"
		}
		prefix := sep
		if i+1 < len(lines) && len(bytes.TrimSpace(lines[i+1])) == 0 {
			prefix += sep
		}
		lines[i] = append(bytes.TrimSuffix(lines[i], []byte{'\r'}), prefix+"- [ ] Complete "+t.id...)
		if sep == "\r\n" {
			lines[i] = append(lines[i], '\r')
		}
	}
	return bytes.Join(lines, []byte{'\n'})
}

func (p taskSet) selectTasks(ids []string) (taskSet, *FlowError) {
	if len(ids) == 0 {
		return p, nil
	}
	for _, id := range ids {
		info, ok := p.slices[id]
		if !ok {
			return p, failure(2, "unknown slice %s", id)
		}
		if info.retired {
			return p, failure(2, "retired slice %s", id)
		}
	}
	slices.SortFunc(ids, func(a, b string) int { return p.slices[a].order - p.slices[b].order })
	p.scope = ids
	var selected []*task
	for _, t := range p.tasks {
		if p.includes(t) {
			selected = append(selected, t)
		}
	}
	p.tasks = selected
	return p, nil
}

func (p taskSet) includes(t *task) bool {
	return len(p.scope) == 0 || slices.Contains(p.scope, t.slice)
}

func (p taskSet) waiting(t *task) []*task {
	var pending []*task
	for _, id := range t.deps {
		if d := p.byID[id]; !d.done {
			pending = append(pending, d)
		}
	}
	return pending
}

func (p taskSet) completed() int {
	n := 0
	for _, t := range p.tasks {
		if t.done {
			n++
		}
	}
	return n
}

func list(ids []string) string {
	if len(ids) == 0 {
		return "none"
	}
	return strings.Join(ids, ", ")
}

func (p taskSet) ready() string {
	var ids []string
	for _, t := range p.tasks {
		if !t.done && len(p.waiting(t)) == 0 {
			ids = append(ids, t.id)
		}
	}
	return list(ids)
}

type provenance struct{ intent, spec, none bool }

var upstreamName = regexp.MustCompile(`\b(intent|spec)\.md\b`)

func derivedFrom(body []byte) provenance {
	var result provenance
	front, continued := false, false
	for i, line := range artifactLines(body) {
		text := strings.TrimSpace(string(line.text))
		if line.fenced || !front && strings.HasPrefix(text, "##") {
			break
		}
		if text == "---" {
			if i != 0 {
				break
			}
			front = true
			continue
		}
		value, ok := strings.CutPrefix(text, "derived-from:")
		if !ok {
			if continued && strings.HasPrefix(text, "- ") {
				value = text[2:]
			} else {
				if !front && text != "" && !strings.Contains(text, ":") {
					break
				}
				continued = false
				continue
			}
		}
		continued = strings.TrimSpace(value) == "" || !ok
		value, _, _ = strings.Cut(value, " #")
		result.none = result.none || strings.Trim(strings.TrimSpace(value), "'\"") == "none"
		for _, m := range upstreamName.FindAllString(value, -1) {
			result.intent = result.intent || m == "intent.md"
			result.spec = result.spec || m == "spec.md"
		}
	}
	return result
}
