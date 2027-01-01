package flow

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

var taskStatus = regexp.MustCompile(`^- \[[ x]\] Complete [A-Za-z0-9][A-Za-z0-9._-]*$`)

func normalizeArtifact(name string, body []byte) []byte {
	lines := artifactLines(body)
	var kept [][]byte
	var task, skip, dropBlank bool
	for i, line := range lines {
		if dropBlank {
			dropBlank = false
			continue
		}
		text := string(line.text)
		if name == "brief.md" {
			if line.section {
				skip = text == "## Divergences"
				task = text == "## Task"
			}
			if skip {
				continue
			}
			if task && !line.fenced {
				if strings.HasPrefix(text, "### ") || preambleMarker(text, true) {
					task = false
				}
				if task && taskStatus.Match(line.text) {
					// Collapse just the separator introduced with the status.
					if i+1 < len(lines) && len(lines[i+1].text) == 0 && len(kept) > 0 {
						prev := kept[len(kept)-1]
						if len(prev) == 0 {
							kept = kept[:len(kept)-1]
						} else if string(prev) == "## Task" {
							dropBlank = true
						}
					}
					continue
				}
			}
		}
		kept = append(kept, line.text)
	}
	for len(kept) > 0 && len(kept[len(kept)-1]) == 0 {
		kept = kept[:len(kept)-1]
	}
	if len(kept) == 0 {
		return nil
	}
	return append(bytes.Join(kept, []byte{'\n'}), '\n')
}

// artifactLine is one line of an artifact body as artifactLines reads it.
type artifactLine struct {
	text            []byte
	fenced, section bool
}

// artifactLines tracks Markdown boundaries for normalization and parsing.
// Lines split on LF, so a body with a final newline ends in one empty
// line. Classify fences and unindented section headings after trimming
// trailing spaces, tabs and CRs so that rereading a snapshot finds the same
// boundaries. An empty "## " heading becomes "##" after trimming.
func artifactLines(body []byte) []artifactLine {
	raw := bytes.Split(body, []byte{'\n'})
	lines := make([]artifactLine, len(raw))
	var fence codeFence
	for i, line := range raw {
		text := bytes.TrimRight(line, " \t\r")
		fenced := fence.step(text)
		lines[i] = artifactLine{
			text:    text,
			fenced:  fenced,
			section: !fenced && (bytes.HasPrefix(text, []byte("## ")) || bytes.Equal(text, []byte("##"))),
		}
	}
	return lines
}

// codeFence follows the fenced code blocks of a Markdown file line by line.
// The zero value is outside any block. Indentation before a fence is not
// limited, so that a block inside a list item counts too; a block left open
// runs to the end of the file, as Markdown renders it.
type codeFence struct {
	char byte
	size int
}

// step reads the next line, with trailing blanks removed, and reports whether
// it lies inside a fenced code block or delimits one.
func (f *codeFence) step(line []byte) bool {
	text := bytes.TrimLeft(line, " \t")
	run := 0
	for run < len(text) && (text[0] == '`' || text[0] == '~') && text[run] == text[0] {
		run++
	}
	if f.size > 0 {
		// Only a run of the opening character, at least as long and with
		// nothing after it, closes the block.
		if run >= f.size && text[0] == f.char && run == len(text) {
			*f = codeFence{}
		}
		return true
	}
	// A backtick fence's info string cannot hold a backtick, or the line would be inline code.
	if run < 3 || (text[0] == '`' && bytes.IndexByte(text[run:], '`') >= 0) {
		return false
	}
	*f = codeFence{text[0], run}
	return true
}

func removeSnapshot(path string) *FlowError {
	exists, e := regularFile(path)
	if e != nil || !exists {
		return e
	}
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return failure(1, "remove snapshot: %v", err)
	}
	return nil
}

// lineDiff counts insertions and deletions around a longest common subsequence.
// If the changed region exceeds the work budget, replacing that whole
// region gives upper bounds for both counts.
func lineDiff(old, live []byte) (added, deleted int, exact bool) {
	lines := func(data []byte) [][]byte {
		if len(data) == 0 {
			return nil
		}
		return bytes.Split(bytes.TrimSuffix(data, []byte{'\n'}), []byte{'\n'})
	}
	a, b := lines(old), lines(live)
	for len(a) > 0 && len(b) > 0 && bytes.Equal(a[0], b[0]) {
		a, b = a[1:], b[1:]
	}
	for len(a) > 0 && len(b) > 0 && bytes.Equal(a[len(a)-1], b[len(b)-1]) {
		a, b = a[:len(a)-1], b[:len(b)-1]
	}
	added, deleted = len(b), len(a)
	if len(b) > len(a) {
		a, b = b, a
	}
	if len(b) == 0 {
		return added, deleted, true
	}
	const maxComparisons = 1_000_000
	if len(a) > maxComparisons/len(b) {
		return added, deleted, false
	}
	// Equal-length lines can require a full byte scan on every comparison.
	bytesLeft := 64 << 20
	row := make([]int, len(b)+1)
	for _, x := range a {
		diagonal := 0
		for j, y := range b {
			if len(x) == len(y) {
				bytesLeft -= len(x)
				if bytesLeft < 0 {
					return added, deleted, false
				}
			}
			above := row[j+1]
			if bytes.Equal(x, y) {
				row[j+1] = diagonal + 1
			} else {
				row[j+1] = max(above, row[j])
			}
			diagonal = above
		}
	}
	common := row[len(b)]
	return added - common, deleted - common, true
}

func diffHint(approved, live string) string {
	for _, path := range []string{approved, live} {
		if !utf8.ValidString(path) || strings.IndexFunc(path, unicode.IsControl) >= 0 {
			return fmt.Sprintf("approved snapshot: %q\nlive file: %q", approved, live)
		}
	}
	command := func(q *strings.Replacer) string {
		return "git diff --no-index -- '" + q.Replace(approved) + "' '" + q.Replace(live) + "'"
	}
	bash := command(strings.NewReplacer("'", "'\\''"))
	if runtime.GOOS != "windows" {
		return "diff: " + bash
	}
	ps := command(strings.NewReplacer("'", "''", "‘", "'‘", "’", "'’", "‚", "'‚", "‛", "'‛"))
	return "diff (PowerShell): " + ps + "\ndiff (Bash): " + bash
}

// BatchValidateFuncs checks the live bytes captured for an approval. Each
// validator receives the absolute path and unmodified file contents. Optional
// AfterSupersede runs between retiring the specification and changing intent.
type BatchValidateFuncs struct {
	Provenance, Plan, Brief func(path string, body []byte) *FlowError
	AfterSupersede          func() *FlowError
}

type approval struct {
	name      string
	body      []byte
	unchanged bool
}

func readArtifact(path string) ([]byte, bool, *FlowError) {
	return readArtifactWithin(path, nil)
}

func readArtifactWithin(path string, budget *startupBudget) ([]byte, bool, *FlowError) {
	exists, e := regularFile(path)
	if e != nil || !exists {
		return nil, false, e
	}
	f, e := openRegular(path, os.O_RDONLY)
	if e != nil {
		return nil, false, e
	}
	defer f.Close()
	body, err := budget.read(f)
	if err != nil {
		return nil, false, failure(1, "read artifact: %v", err)
	}
	return body, true, nil
}

func (c BatchValidateFuncs) validate(name, path string, body []byte) *FlowError {
	if c.Provenance != nil {
		if e := c.Provenance(path, body); e != nil {
			return e
		}
	}
	switch name {
	case "plan.md":
		if c.Plan != nil {
			return c.Plan(path, body)
		}
	case "brief.md":
		if c.Brief != nil {
			return c.Brief(path, body)
		}
	}
	return nil
}

// prepare computes the state after each target without touching the snapshots.
// Changing intent invalidates even an otherwise byte-identical specification.
func (p folderPaths) prepare(targets []string, undo bool, checks BatchValidateFuncs) ([]approval, *FlowError) {
	order := []string{"intent", "spec", "plan", "brief"}
	selected := map[string]bool{}
	for _, name := range targets {
		if !slices.Contains(order, name) {
			return nil, failure(2, "unknown approval target %q", name)
		}
		selected[name] = true
	}
	if len(selected) == 0 {
		return nil, failure(2, "missing approval target")
	}
	if selected["brief"] && len(selected) > 1 {
		return nil, failure(2, "approve brief separately")
	}
	// Replacing a specification also touches its retired copy and reports
	// whether an approved plan survives. Check both before the first write.
	if selected["spec"] && !undo {
		for _, name := range []string{"spec.superseded.md", "plan.md"} {
			if _, e := regularFile(filepath.Join(p.approved, name)); e != nil {
				return nil, e
			}
		}
	}
	var batch []approval
	intentValid, specValid, retired := false, false, false
	for _, target := range order {
		required := target == "intent" && (selected["spec"] || selected["plan"]) || target == "spec" && selected["plan"]
		if !selected[target] && (undo || !required) {
			continue
		}
		name := target + ".md"
		saved, exists, e := readArtifact(filepath.Join(p.approved, name))
		if e != nil {
			return nil, e
		}
		item := approval{name: name}
		if undo {
			batch = append(batch, item)
			continue
		}
		if target == "spec" && !intentValid {
			return nil, failure(3, "intent approval required")
		}
		if target == "plan" && !specValid {
			return nil, failure(3, "spec approval required")
		}
		path := filepath.Join(p.live, name)
		body, present, e := readArtifact(path)
		if e != nil {
			return nil, e
		}
		if !present {
			return nil, failure(3, "missing %s", name)
		}
		item.body = normalizeArtifact(name, body)
		item.unchanged = exists && bytes.Equal(item.body, saved)
		if selected[target] {
			if e := checks.validate(name, path, body); e != nil {
				return nil, e
			}
			batch = append(batch, item)
		}
		switch target {
		case "intent":
			intentValid = selected[target] || item.unchanged
			retired = selected[target] && !item.unchanged
		case "spec":
			specValid = selected[target] || item.unchanged && !retired
		}
	}
	return batch, nil
}

// keepSnapshot tightens old snapshot modes only after the whole batch validates.
func keepSnapshot(path string) *FlowError {
	f, e := openPrivate(path, os.O_RDONLY)
	if e != nil {
		return e
	}
	f.Close()
	return nil
}

func (p folderPaths) supersede(checks BatchValidateFuncs) *FlowError {
	src, dst := filepath.Join(p.approved, "spec.md"), filepath.Join(p.approved, "spec.superseded.md")
	exists, e := regularFile(src)
	if e != nil || !exists {
		return e
	}
	if _, e := regularFile(dst); e != nil {
		return e
	}
	if e := keepSnapshot(src); e != nil {
		return e
	}
	if e := replaceFile(src, dst); e != nil {
		return e
	}
	if checks.AfterSupersede != nil {
		return checks.AfterSupersede()
	}
	return nil
}

var writeSnapshot = atomicWrite

// approve is called inside withBound, so the captured inputs and all writes
// share one folder lock. Validation failures never leave a partial batch.
func (p folderPaths) approve(targets []string, undo bool, checks BatchValidateFuncs) ([]string, *FlowError) {
	batch, e := p.prepare(targets, undo, checks)
	if e != nil {
		return nil, e
	}
	if !undo {
		tree := directoryTree{root: p.approvedRoot, private: true}
		if _, e := tree.walk(p.folder, true); e != nil {
			return nil, e
		}
	}
	var messages []string
	for _, item := range batch {
		path := filepath.Join(p.approved, item.name)
		if item.name == "intent.md" && (undo || !item.unchanged) {
			if e := p.supersede(checks); e != nil {
				return messages, e
			}
		}
		if undo {
			if e := removeSnapshot(path); e != nil {
				return messages, e
			}
			messages = append(messages, "unapproved: "+item.name)
			continue
		}
		lines := bytes.Count(item.body, []byte{'\n'})
		if item.name == "intent.md" && item.unchanged {
			if e := keepSnapshot(path); e != nil {
				return messages, e
			}
			messages = append(messages, fmt.Sprintf("approved: intent.md (%d lines, unchanged)", lines))
			continue
		}
		if item.name == "plan.md" {
			exists, e := regularFile(path)
			if e != nil {
				return messages, e
			}
			if exists {
				if e := keepSnapshot(path); e != nil {
					return messages, e
				}
				messages = append(messages, "approved: plan.md (already approved; first snapshot retained)")
				continue
			}
		}
		if e := writeSnapshot(path, item.body); e != nil {
			return messages, e
		}
		messages = append(messages, fmt.Sprintf("approved: %s (%d lines)", item.name, lines))
		if item.name == "spec.md" {
			if e := removeSnapshot(filepath.Join(p.approved, "spec.superseded.md")); e != nil {
				return messages, e
			}
			exists, e := regularFile(filepath.Join(p.approved, "plan.md"))
			if e != nil {
				return messages, e
			}
			if exists {
				messages = append(messages, "plan approval retained; run \"agx flow approve plan --undo\" if tasks must change")
			}
		}
	}
	return messages, nil
}
