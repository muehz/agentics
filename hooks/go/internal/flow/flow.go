package flow

import (
	"fmt"
	"io"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const usage = `usage: agx flow [--for <tool>]
       agx flow enter <phase> [folder] [--slice S1[,S2]] [--for <tool>]
       agx flow approve <artifact>... [--undo]
       agx flow done <task-id> [--undo] [--for <tool>]
       agx flow close [--discard]
phases: intent, spec, decompose, execute, gate
artifacts: intent, spec, plan, brief (optional .md)
tools: plain, sql, tasks, update_plan, update_steps (only for flow, enter execute, or done)
`

var phases = []string{"intent", "spec", "decompose", "execute", "gate"}

type command struct {
	verb, phase, folder, slices, tool, id string
	targets                               []string
	undo, discard                         bool
}

func parseArgs(args []string) (command, bool) {
	c := command{}
	var words []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		switch arg {
		case "--undo":
			if c.undo {
				return c, false
			}
			c.undo = true
		case "--discard":
			if c.discard {
				return c, false
			}
			c.discard = true
		case "--for", "--slice":
			i++
			if i == len(args) || args[i] == "" || strings.HasPrefix(args[i], "-") {
				return c, false
			}
			if arg == "--slice" {
				if c.slices != "" {
					return c, false
				}
				c.slices = args[i]
			} else {
				if c.tool != "" || !slices.Contains([]string{"plain", "tasks", "sql", "update_plan", "update_steps"}, args[i]) {
					return c, false
				}
				c.tool = args[i]
			}
		default:
			if arg == "" || strings.HasPrefix(arg, "-") {
				return c, false
			}
			words = append(words, arg)
		}
	}
	if len(words) > 0 {
		c.verb = words[0]
		words = words[1:]
	}
	switch c.verb {
	case "enter":
		if len(words) < 1 || len(words) > 2 || !slices.Contains(phases, words[0]) {
			return c, false
		}
		c.phase = words[0]
		if len(words) == 2 {
			c.folder = words[1]
		}
	case "approve":
		if len(words) == 0 {
			return c, false
		}
		for _, word := range words {
			name := strings.TrimSuffix(word, ".md")
			if !slices.Contains([]string{"intent", "spec", "plan", "brief"}, name) {
				return c, false
			}
			if !slices.Contains(c.targets, name) {
				c.targets = append(c.targets, name)
			}
		}
	case "done":
		if len(words) > 1 {
			return c, false
		}
		if len(words) == 1 {
			c.id = words[0]
		}
	case "", "close":
		if len(words) != 0 {
			return c, false
		}
	default:
		return c, false
	}
	if c.tool != "" && c.verb != "" && c.verb != "done" && c.phase != "execute" ||
		c.undo && c.verb != "approve" && c.verb != "done" ||
		c.discard && c.verb != "close" ||
		c.slices != "" && c.verb != "enter" {
		return c, false
	}
	if c.tool == "" {
		c.tool = "plain"
	}
	return c, true
}

// Run executes the flow command with separate normal and diagnostic streams.
func Run(args []string, dir string, getenv func(string) string, _ func() time.Time, stdout, stderr io.Writer) int {
	if len(args) == 1 && (args[0] == "-h" || args[0] == "--help") {
		fmt.Fprint(stdout, usage)
		return 0
	}
	c, ok := parseArgs(args)
	v := newRepoView(dir, getenv)
	if !ok || c.verb == "" && v.top() == "" {
		fmt.Fprint(stderr, usage)
		return 1
	}
	var out strings.Builder
	e := c.run(v, &out)
	if e != nil {
		if e.Code == 1 && c.verb == "approve" {
			fmt.Fprint(stdout, out.String())
		}
		fmt.Fprintln(stderr, e)
		return e.Code
	}
	fmt.Fprint(stdout, out.String())
	return 0
}

func (c command) run(v *repoView, out *strings.Builder) *FlowError {
	// Validate before creating locks. Close and unbound status never resolve
	// a folder, and folder resolution reuses this view's cached setting.
	if _, err := v.storage(); err != nil {
		return &FlowError{2, err.Error()}
	}
	switch c.verb {
	case "":
		return c.report(v, out)
	case "close":
		msg, e := v.Close(c.discard)
		fmt.Fprintln(out, msg)
		return e
	}

	if c.verb == "enter" {
		return c.enter(v, out)
	}
	policy := c.planPolicy(true)
	e := v.withBound(policy.validateSlices, func(b binding, p folderPaths) *FlowError {
		if c.verb == "approve" {
			return c.approve(p, b, policy, out)
		}
		f, e := policy.load(p, b)
		if e != nil {
			return e
		}
		if c.id == "" {
			return failure(1, "open tasks: %s", f.view.ids(true))
		}
		return c.done(f, out)
	})
	if e != nil && c.verb == "done" && c.id == "" && !strings.HasPrefix(e.Message, "flow: open tasks:") {
		return failure(1, "open tasks: none")
	}
	if e != nil && strings.HasPrefix(e.Message, "flow: no active flow bound") {
		return &FlowError{3, "blocked: no flow bound to branch " + v.branch() + `; run "agx flow enter <phase> <folder>" first`}
	}
	return e
}

// Enter must keep both locks from binding selection through the phase
// action. A blocked phase deliberately leaves the new binding in place.
func (c command) enter(v *repoView, out *strings.Builder) *FlowError {
	return v.withBindings(func(s branchState) *FlowError {
		b, bound := s.active[s.branch]
		hadSlices := len(b.slices) > 0
		if c.folder != "" {
			if e := validateFolder(c.folder); e != nil {
				return e
			}
			if bound && b.folder != c.folder {
				return failure(2, `branch %s is already bound to %s; run "agx flow close" first`, s.branch, b.value())
			}
			b.folder = c.folder
		} else if !bound {
			return &FlowError{3, "blocked: no flow bound to branch " + s.branch + "; pass <folder> to bind"}
		}
		if c.slices != "" {
			request, e := parseBinding(b.folder + "#" + c.slices)
			if e != nil {
				return e
			}
			if hadSlices && (len(request.slices) != len(b.slices) || slices.ContainsFunc(b.slices, func(id string) bool { return !slices.Contains(request.slices, id) })) {
				return failure(2, "branch %s already bound to %s", s.branch, b.value())
			}
			b = request
		}
		if e := s.checkCollision(b); e != nil {
			return e
		}
		lock, e := s.lockFolder(b.folder)
		if e != nil {
			return e
		}
		defer lock.release()
		p, e := v.resolveFolder(b.folder, false)
		if e != nil {
			return e
		}
		if !bound || c.folder != "" {
			for _, root := range []string{p.top, filepath.Join(s.base, "work"), p.approvedRoot} {
				if e := checkSpelling(root, b.folder); e != nil {
					return e
				}
			}
		}
		policy := c.planPolicy(hadSlices)
		if len(b.slices) > 0 {
			if e := policy.validateSlices(filepath.Join(p.live, "plan.md"), b.slices); e != nil {
				return e
			}
		}
		if !bound || c.slices != "" {
			p, e = v.resolveFolder(b.folder, true)
			if e != nil {
				return e
			}
			if _, err := runGit(v.dir, nil, "config", "--local", "branch."+s.branch+".agentics-flow", b.value()); err != nil {
				return failure(1, "set binding: %v", err)
			}
		}
		fmt.Fprintf(out, "enter: %s %s\n", c.phase, b.value())
		if c.phase == "intent" {
			return nil
		}
		f, e := policy.load(p, b)
		if e != nil {
			return e
		}
		if e := f.check(c.phase); e != nil {
			return e
		}
		switch c.phase {
		case "decompose":
			if !f.plan.present && f.plan.approved {
				for name, other := range s.active {
					if name != s.branch && sameFolder(other.folder, b.folder) {
						return blocked("decompose", "cannot remove plan approval while %s is also bound", name)
					}
				}
				return removeSnapshot(f.plan.snapshot)
			}
		case "execute":
			if f.view.tasks[0].status == 0 {
				if e := atomicWrite(f.active.path, f.all.insert(f.active.body)); e != nil {
					return e
				}
				fmt.Fprintf(out, "inserted %d task status lines into %s\n", len(f.all.tasks), f.active.path)
			}
			f.render(out, c.tool, nil)
			if c.tool == "sql" {
				fmt.Fprintln(out, "-- Copilot: overwrite the <session_context> Plan file: path with the canonical artifact body when exposed.")
			}
		}
		return nil
	})
}

// A new selection must be valid before it is recorded. An existing binding
// must let the owner repair missing or malformed tasks without losing scope.
type planPolicy struct {
	checklist bool
	explicit  bool
	withdraw  bool
	budget    *startupBudget
}

func (c command) planPolicy(carried bool) planPolicy {
	p := planPolicy{checklist: true, explicit: c.slices != ""}
	if p.explicit && !carried {
		return p
	}
	switch c.verb {
	case "enter":
		p.checklist = c.phase == "execute" || c.phase == "gate"
	case "approve":
		p.withdraw = c.undo
		p.checklist = slices.Contains(c.targets, "plan") || slices.Contains(c.targets, "brief")
	}
	return p
}

func (p planPolicy) validateSlices(path string, ids []string) *FlowError {
	if p.withdraw {
		return nil
	}
	data, exists, e := readArtifact(path)
	if e != nil {
		return e
	}
	if !exists {
		if p.explicit {
			return failure(2, "no plan.md for slice %s", list(ids))
		}
		// A carried binding remains valid. Checklist consumers report the
		// missing artifact through the same precondition as unsliced work.
		return nil
	}
	parse := parsePlanSlices
	if p.checklist {
		parse = parsePlan
	}
	plan, e := parse(data)
	if e != nil {
		return e
	}
	_, e = plan.selectTasks(ids)
	return e
}

func inspect(v *repoView, branch string) (workflow, bool, *FlowError) {
	bindings, e := v.activeBindings()
	if e != nil {
		return workflow{}, false, e
	}
	b, ok := bindings[branch]
	if !ok {
		return workflow{}, false, nil
	}
	return inspectBinding(v, b)
}

func inspectBinding(v *repoView, b binding) (workflow, bool, *FlowError) {
	p, e := v.resolveFolder(b.folder, false)
	if e != nil {
		return workflow{}, false, e
	}
	policy := planPolicy{checklist: true}
	if v.startup != nil {
		policy.budget = v.startup.budget
	}
	f, e := policy.load(p, b)
	if e != nil {
		return f, true, e
	}
	return f, true, f.parseErr
}

func (c command) report(v *repoView, out *strings.Builder) *FlowError {
	branch := v.branch()
	if strings.HasPrefix(branch, "heads/") {
		branch = strings.TrimPrefix(gitText(v.dir, "symbolic-ref", "--quiet", "HEAD"), "refs/heads/")
	}
	switch {
	case branch == "":
		fmt.Fprintln(out, "branch: (detached HEAD — unbound)")
	case isDefaultBranch(branch, v.defaultRef()):
		fmt.Fprintf(out, "branch: %s (default branch — unbound)\n", branch)
	default:
		f, bound, e := inspect(v, branch)
		if e != nil {
			return e
		}
		if !bound {
			fmt.Fprintf(out, "branch:   %s\nflow:     none bound\nnext:     intent (or execute fix if small-fix signals hold)\n", branch)
			return nil
		}
		mode := storageCommitted
		if inside(v.resolvedCommon(), f.active.path) {
			mode = storageLocal
		}
		fmt.Fprintf(out, "flow:     %s (%s)\nbranch:   %s\n", f.value(), mode, branch)
		if f.needIntent {
			f.intent.report(out)
		}
		if f.full {
			f.spec.report(out)
		}
		if f.expectsChecklist() {
			f.active.report(out)
		}
		if len(f.view.tasks) > 0 {
			f.render(out, "plain", nil)
			if f.view.completed() < len(f.view.tasks) {
				changes, err := runGit(v.dir, nil, "--no-optional-locks", "status", "--porcelain")
				if err != nil {
					return failure(1, "read working tree: %v", err)
				}
				if len(changes) > 0 {
					fmt.Fprintln(out, "warning:  working tree has uncommitted changes with unticked tasks")
				}
			}
		}
		next := f.next()
		fmt.Fprintf(out, "next:     %s", next)
		switch next {
		case "execute":
			fmt.Fprintf(out, " (ready: %s)", f.view.ready())
		case "gate":
			fmt.Fprint(out, " (or finish the PR if gate already passed)")
		}
		fmt.Fprintln(out)
		if c.tool != "plain" && len(f.view.tasks) > 0 {
			f.render(out, c.tool, nil)
		}
	}
	return nil
}

// StartupSummary describes the current flow without writing or starting Git.
// It omits the hint if local metadata is inconclusive or the startup
// budget is exhausted.
func StartupSummary(wd string, getenv func(string) string) string {
	if wd == "" || getenv == nil {
		return ""
	}
	v := newRepoView(wd, getenv)
	b, ok := v.startupBinding()
	if !ok {
		return ""
	}
	f, ok, e := inspectBinding(v, b)
	if !ok || e != nil {
		return ""
	}
	return f.summary()
}
