package flow

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

type artifact struct {
	name, path, snapshot    string
	body, saved, normalized []byte
	present, approved       bool
}

func (a artifact) exists() bool { return a.present || a.approved }
func (a artifact) valid() bool {
	return a.present && a.approved && (a.name == "plan" || bytes.Equal(a.saved, a.normalized))
}

func (p folderPaths) read(name string) (artifact, *FlowError) {
	file := name + ".md"
	a := artifact{name: name, path: filepath.Join(p.live, file), snapshot: filepath.Join(p.approved, file)}
	var e *FlowError
	a.body, a.present, e = readArtifact(a.path)
	if e != nil {
		return a, e
	}
	a.saved, a.approved, e = readArtifact(a.snapshot)
	if a.present {
		a.normalized = normalizeArtifact(file, a.body)
	}
	return a, e
}

type workflow struct {
	binding
	full, needIntent, brief, standalone bool
	intent, spec, plan, active          artifact
	all, view                           taskSet
	parseErr                            *FlowError
}

// Defer task errors to consumers of the checklist. Earlier phases must be
// reachable even when a downstream artifact still needs repair.
func loadFlow(p folderPaths, b binding) (workflow, *FlowError) {
	f := workflow{binding: b}
	var e *FlowError
	if f.intent, e = p.read("intent"); e != nil {
		return f, e
	}
	if f.spec, e = p.read("spec"); e != nil {
		return f, e
	}
	if f.plan, e = p.read("plan"); e != nil {
		return f, e
	}
	from := derivedFrom(f.plan.body)
	f.needIntent = f.intent.exists() || derivedFrom(f.spec.body).intent || from.intent
	f.full = f.needIntent || f.spec.exists() || from.spec
	f.active = f.plan
	if !f.full {
		brief, e := p.read("brief")
		if e != nil {
			return f, e
		}
		if brief.exists() {
			f.brief = true
			f.active = brief
		} else {
			f.standalone = from.none
		}
	}
	f.all, f.parseErr = parseTasks(f.active.body, f.brief)
	if f.parseErr == nil {
		f.view, f.parseErr = f.all.selectTasks(b.slices)
	}
	return f, nil
}

func (f workflow) next() string {
	switch {
	case f.needIntent && !f.intent.valid(), f.brief && !f.active.valid(), !f.full && !f.brief && !f.plan.exists():
		return "intent"
	case f.full && !f.spec.valid():
		return "spec"
	case f.brief && len(f.view.tasks) == 0:
		return "intent"
	case !f.brief && (!f.full && !f.standalone || !f.plan.valid() || len(f.view.tasks) == 0):
		return "decompose"
	case f.view.completed() < len(f.view.tasks):
		return "execute"
	default:
		return "gate"
	}
}

func blocked(next, format string, args ...any) *FlowError {
	return &FlowError{3, "blocked: " + fmt.Sprintf(format, args...) + "\nnext: " + next}
}

func (a artifact) owner() string {
	switch a.name {
	case "brief":
		return "intent"
	case "plan":
		return "decompose"
	}
	return a.name
}

func (a artifact) require() *FlowError {
	switch {
	case a.valid():
		return nil
	case !a.present && a.approved:
		return blocked(a.owner(), `%[1]s.md is missing but has an approval snapshot; restore %[1]s.md or run "agx flow approve %[1]s --undo"`, a.name)
	case !a.present:
		return blocked(a.owner(), "%s.md is missing", a.name)
	case !a.approved:
		return blocked(a.owner(), "%s.md must be approved first", a.name)
	default:
		added, deleted := lineDiff(a.saved, a.normalized)
		return blocked(a.owner(), "%s.md changed since approval (+%d -%d)\n%s", a.name, added, deleted, diffHint(a.snapshot, a.path))
	}
}

func (a artifact) report(out *strings.Builder) {
	state := "unapproved"
	switch {
	case !a.present:
		state = "missing"
	case a.valid():
		state = fmt.Sprintf("approved (%d lines)", bytes.Count(a.saved, []byte{'\n'}))
	case a.approved:
		state = "changed since approval"
	}
	fmt.Fprintf(out, "%-10s%s\n", a.name+":", state)
}

func (f workflow) check(phase string) *FlowError {
	if f.needIntent {
		if e := f.intent.require(); e != nil {
			return e
		}
	}
	if phase == "spec" {
		return nil
	}
	if f.full {
		if e := f.spec.require(); e != nil {
			return e
		}
	}
	if phase == "decompose" {
		if f.brief {
			return blocked("intent", "brief path has no decompose phase")
		}
		return nil
	}
	if !f.full && !f.brief && !f.plan.exists() {
		return blocked("intent", "no active plan or brief")
	}
	// Brief approval covers the live revision. Reject stale revisions
	// before acting on their checkboxes, including malformed ones.
	if phase == "done" && f.brief && !f.active.valid() {
		return f.active.require()
	}
	if e := f.checkTasks(); e != nil {
		return e
	}
	if e := f.active.require(); e != nil {
		return e
	}
	if phase == "gate" {
		if t := f.view.tasks[0]; t.status == 0 {
			return missingStatus(t.id)
		}
		if f.view.completed() != len(f.view.tasks) {
			return blocked("execute", "unticked tasks remain")
		}
	}
	return nil
}

func (f workflow) checkTasks() *FlowError {
	if !f.active.present {
		return f.active.require()
	}
	if !f.full && !f.brief && !f.standalone {
		return blocked("decompose", `plan.md has no derived-from header; add "derived-from: none" for a standalone plan or restore the upstream spec.md`)
	}
	if f.parseErr != nil {
		return f.parseErr
	}
	if len(f.view.tasks) == 0 {
		return blocked(f.active.owner(), "%s.md has no in-scope executable tasks", f.active.name)
	}
	return nil
}

func missingStatus(id string) *FlowError {
	return failure(2, `task %s has no canonical status line; run "agx flow enter execute" first`, id)
}

func (p taskSet) ids(open bool) string {
	var ids []string
	for _, t := range p.tasks {
		if !open || !t.done {
			ids = append(ids, t.id)
		}
	}
	return list(ids)
}

func (c command) done(f workflow, out *strings.Builder) *FlowError {
	if e := f.check("done"); e != nil {
		return e
	}
	p := f.view
	t := p.byID[c.id]
	if t == nil {
		return failure(2, "unknown task %q; valid tasks: %s", c.id, p.ids(false))
	}
	if !p.includes(t) {
		return failure(2, "task %s in slice %s is outside bound slices %s", c.id, t.slice, list(p.scope))
	}
	if t.status == 0 {
		return missingStatus(t.id)
	}
	if !c.undo {
		for _, d := range p.waiting(t) {
			note := ""
			if !p.includes(d) {
				note = fmt.Sprintf(" in slice %s; merge %s into this branch first", d.slice, d.slice)
			}
			return blocked("execute", "%s waits on unticked dependency %s%s", t.id, d.id, note)
		}
	}
	status := "done"
	mark := byte('x')
	if c.undo {
		status = "pending"
		mark = ' '
	}
	if t.done != c.undo {
		fmt.Fprintf(out, "%s %s (already %s)\n", t.id, status, status)
	} else {
		lines := bytes.Split(f.active.body, []byte{'\n'})
		lines[t.status][3] = mark
		if e := atomicWrite(f.active.path, f.active.body); e != nil {
			return e
		}
		t.done = !c.undo
		fmt.Fprintf(out, "%s %s (%d/%d)   ready: %s\n", t.id, status, p.completed(), len(p.tasks), p.ready())
		if c.undo {
			var dependents []string
			for _, other := range p.tasks {
				if other.done && slices.Contains(other.deps, c.id) {
					dependents = append(dependents, other.id)
				}
			}
			if len(dependents) > 0 {
				fmt.Fprintf(out, "warning: dependent task(s) still marked done: %s — run \"agx flow done <id> --undo\" if invalidated\n", list(dependents))
			}
		}
	}
	f.render(out, c.tool, t)
	return nil
}

func (c command) approve(p folderPaths, b binding, out *strings.Builder) *FlowError {
	has := func(name string) bool { return slices.Contains(c.targets, name) }
	if has("brief") && len(c.targets) > 1 {
		return failure(2, "approve brief separately")
	}
	var lines []string
	var e *FlowError
	if c.undo {
		lines, e = p.approve(c.targets, true, BatchValidateFuncs{})
	} else {
		f, err := loadFlow(p, b)
		// A real directory at the replacement destination cannot be a snapshot.
		// Leave it untouched and report the write failure after validated earlier
		// receipts. Never treat links or other special files as absent.
		if err != nil && has("intent") && has("spec") && len(c.targets) == 2 {
			info, statErr := os.Lstat(filepath.Join(p.approved, "spec.md"))
			if statErr == nil && info.IsDir() && !redirected(info) && f.intent.present && f.spec.present {
				if !f.intent.valid() {
					if e := atomicWrite(f.intent.snapshot, f.intent.normalized); e != nil {
						return e
					}
					fmt.Fprintf(out, "approved: intent.md (%d lines)\n", bytes.Count(f.intent.normalized, []byte{'\n'}))
				}
				return failure(1, "cannot replace snapshot directory %s", f.spec.snapshot)
			}
		}
		if err != nil {
			return err
		}
		if has("brief") && f.full {
			return failure(2, "cannot approve brief on full chain")
		}
		if has("plan") && f.brief {
			return failure(2, "cannot approve plan on brief path")
		}
		if has("intent") && !f.intent.present {
			return f.intent.require()
		}
		if has("spec") && !f.spec.present {
			return f.spec.require()
		}
		if has("plan") || has("brief") {
			if has("brief") && !f.brief {
				return blocked("intent", "brief.md is missing")
			}
			if e := f.checkTasks(); e != nil {
				return e
			}
		}
		if (has("spec") || has("plan")) && f.needIntent && !has("intent") && !f.intent.valid() {
			return f.intent.require()
		}
		if has("plan") && f.full && !has("spec") {
			if has("intent") && !f.intent.valid() {
				return blocked("spec", "spec.md must be approved again after intent changes")
			}
			if e := f.spec.require(); e != nil {
				return e
			}
		}
		if !f.needIntent && (has("spec") || has("plan")) {
			lines, e = c.approveIndependent(p, f)
		} else {
			lines, e = p.approve(c.targets, false, BatchValidateFuncs{
				Plan:  func(_ string, body []byte) *FlowError { _, e := parsePlan(body); return e },
				Brief: func(_ string, body []byte) *FlowError { _, e := parseTasks(body, true); return e },
			})
		}
		for i, line := range lines {
			for _, a := range []artifact{f.intent, f.spec, f.active} {
				if a.name != "plan" && a.approved && !a.valid() && strings.HasPrefix(line, "approved: "+a.name+".md ") {
					added, deleted := lineDiff(a.saved, a.normalized)
					lines[i] = fmt.Sprintf("%s, +%d -%d since last approval)", strings.TrimSuffix(line, ")"), added, deleted)
				}
			}
		}
	}
	for _, line := range lines {
		fmt.Fprintln(out, line)
	}
	if e != nil {
		return e
	}
	f, e := loadFlow(p, b)
	if e != nil {
		return e
	}
	fmt.Fprintln(out, "next:", f.next())
	return nil
}

// The full-chain batch writer requires both ancestors. A spec-first or
// standalone approval must never manufacture a missing ancestor.
func (c command) approveIndependent(p folderPaths, f workflow) ([]string, *FlowError) {
	retired := filepath.Join(p.approved, "spec.superseded.md")
	if _, e := regularFile(retired); e != nil {
		return nil, e
	}
	if _, e := (directoryTree{root: p.approvedRoot, private: true}).walk(p.folder, true); e != nil {
		return nil, e
	}
	var lines []string
	for _, a := range []artifact{f.spec, f.plan} {
		if !slices.Contains(c.targets, a.name) {
			continue
		}
		if a.name == "plan" && a.approved {
			if e := keepSnapshot(a.snapshot); e != nil {
				return lines, e
			}
			lines = append(lines, "approved: plan.md (already approved; first snapshot retained)")
			continue
		}
		if e := atomicWrite(a.snapshot, a.normalized); e != nil {
			return lines, e
		}
		lines = append(lines, fmt.Sprintf("approved: %s.md (%d lines)", a.name, bytes.Count(a.normalized, []byte{'\n'})))
		if a.name == "spec" {
			if e := removeSnapshot(retired); e != nil {
				return lines, e
			}
			if f.plan.approved {
				lines = append(lines, `plan approval retained; run "agx flow approve plan --undo" if tasks must change`)
			}
		}
	}
	return lines, nil
}

func (f workflow) summary() string {
	base := filepath.Base(f.folder)
	phase := f.next()
	if !folderPart.MatchString(base) || !slices.Contains(phases, phase) {
		return ""
	}
	suffix := ""
	if len(f.slices) > 0 {
		for _, id := range f.slices {
			if !sliceID.MatchString(id) || id[0] != 'S' {
				return ""
			}
		}
		suffix = "[" + strings.Join(f.slices, ",") + "]"
	}
	suffix += " · " + phase
	if phase == "execute" || phase == "gate" {
		next := "gate"
		if phase == "execute" {
			next = "blocked"
			for _, t := range f.view.tasks {
				if !t.done && len(f.view.waiting(t)) == 0 {
					next = t.id
					break
				}
			}
		}
		if !folderPart.MatchString(next) {
			return ""
		}
		suffix += fmt.Sprintf(" · %d/%d · next %s", f.view.completed(), len(f.view.tasks), next)
	}
	const prefix = "Flow: "
	room := 160 - len(prefix) - len(suffix)
	if room < 1 {
		return ""
	}
	return prefix + base[:min(len(base), room)] + suffix
}
