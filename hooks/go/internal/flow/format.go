package flow

import (
	"crypto/sha256"
	"fmt"
	"strings"
	"unicode"
)

func sanitize(text string, limit int) string {
	text = strings.Join(strings.Fields(text), " ")
	var b strings.Builder
	for _, r := range text {
		if unicode.IsControl(r) {
			continue
		}
		if limit == 0 {
			break
		}
		b.WriteRune(r)
		limit--
	}
	return b.String()
}

func (t *task) state(completed string) string {
	if t.done {
		return completed
	}
	return "pending"
}

func (t *task) subject() string { return strings.TrimSpace("[" + t.id + "] " + sanitize(t.title, 200)) }

func (f workflow) render(out *strings.Builder, tool string, changed *task) {
	p := f.view
	switch tool {
	case "sql":
		p.sql(out, f.value(), changed)
	case "tasks":
		p.manifest(out, "agentics-flow:"+f.value(), changed)
	case "update_plan":
		fmt.Fprintln(out, `tracker (update_plan — replace full plan; set at most one active task in_progress, suffix any other concurrent running task with " (running)"):`)
		for _, t := range p.tasks {
			fmt.Fprintf(out, "  - status: %-9s | step: %q\n", t.state("completed"), t.subject())
		}
	case "update_steps":
		p.steps(out)
	case "plain":
		if changed != nil {
			fmt.Fprintf(out, "tracker: mark [%s] %s\n", changed.id, changed.state("done"))
			return
		}
		fmt.Fprintf(out, "tasks (%d/%d done):\n", p.completed(), len(p.tasks))
		for _, t := range p.tasks {
			mark := " "
			if t.done {
				mark = "x"
			}
			fmt.Fprintf(out, "  [%s] %s: %s%s\n", mark, t.id, sanitize(t.title, 200), p.annotation(t))
		}
		fmt.Fprintln(out, "ready:", p.ready())
	}
}

func (p taskSet) annotation(t *task) string {
	if t.done {
		return ""
	}
	var local, external []string
	for _, d := range p.waiting(t) {
		if p.includes(d) {
			local = append(local, d.id)
		} else {
			external = append(external, d.id+" in "+d.slice)
		}
	}
	var note string
	if len(local) > 0 {
		note += " (waiting on: " + list(local) + ")"
	}
	if len(external) > 0 {
		note += " (waiting on external: " + list(external) + ")"
	}
	if note == "" {
		return " (ready)"
	}
	return note
}

func (p taskSet) manifest(out *strings.Builder, header string, changed *task) {
	if changed != nil {
		fmt.Fprintf(out, "tracker (tasks): TASK_UPDATE scope=%q key=\"[%s]\" status=%q (resolve owned host ID via session map or TaskList+TaskGet; TodoWrite fallback: mark \"[%s] ...\" %s in full list)\n", header, changed.id, changed.state("completed"), changed.id, changed.state("completed"))
		return
	}
	fmt.Fprintf(out, "tracker (tasks): scope=%q\n", header)
	for _, t := range p.tasks {
		var waiting []string
		for _, d := range p.waiting(t) {
			if p.includes(d) {
				waiting = append(waiting, d.id)
			}
		}
		fmt.Fprintf(out, "  TASK key=\"[%s]\" subject=%q status=%q blockedBy=%q description_header=%q\n", t.id, t.subject(), t.state("completed"), list(waiting), header)
	}
	fmt.Fprintln(out, `  RECONCILE: call TaskList; match candidates by "[<task-id>] " prefix and verify line 1 of description equals scope (using TaskGet whenever TaskList omits description, before updating any colliding subject or deleting any obsolete/duplicate row). Never modify or delete tasks with another scope or no agentics-flow header. Create missing keys with TaskCreate (line 1 of description = scope); update renamed/status-drifted owned keys with TaskUpdate; resolve blockedBy keys to owned host IDs; delete obsolete or duplicate rows owned by this exact scope only (keeping the lowest host ID).`)
	fmt.Fprintln(out, "  FALLBACK (TodoWrite when TaskList/TaskCreate/TaskUpdate absent): replace full list with exact subjects and statuses above.")
}

func (p taskSet) steps(out *strings.Builder) {
	row := func(state, title string) { fmt.Fprintf(out, "  - status: %-7s | title: %q\n", state, title) }
	if len(p.tasks) <= 12 {
		fmt.Fprintln(out, "tracker (update_steps — replace full checklist; mark currently running task(s) in_progress):")
		for _, t := range p.tasks {
			row(t.state("done"), t.subject())
		}
		return
	}
	var ready, waiting []*task
	for _, t := range p.tasks {
		if t.done {
			continue
		}
		if len(p.waiting(t)) == 0 {
			ready = append(ready, t)
		} else {
			waiting = append(waiting, t)
		}
	}
	pending := append(ready, waiting...)
	done := len(p.tasks) - len(pending)
	// At most two summary rows can be needed, so ten always fit.
	window := min(10, len(pending))
	later := len(pending) - window
	rows := window
	if done > 0 {
		rows++
	}
	if later > 0 {
		rows++
	}
	fmt.Fprintf(out, "tracker (update_steps — folded to %d/12 rows, ready tasks prioritized):\n", rows)
	if done > 0 {
		row("done", fmt.Sprintf("Done (%d)", done))
	}
	for _, t := range pending[:window] {
		row("pending", t.subject())
	}
	if later > 0 {
		row("pending", fmt.Sprintf("Later (%d)", later))
	}
}

func literal(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }

func (p taskSet) sql(out *strings.Builder, scope string, changed *task) {
	prefix := fmt.Sprintf("%x", sha256.Sum256([]byte(scope)))[:12] + ":"
	key := func(id string) string { return literal(prefix + id) }
	header := literal("agentics-flow:" + scope)
	owned := fmt.Sprintf("(IFNULL(description, '') = %[1]s OR substr(IFNULL(description, ''), 1, length(%[1]s) + 1) = %[1]s || char(10))", header)
	if changed != nil {
		fmt.Fprintf(out, "UPDATE todos SET status = '%s' WHERE id = %s AND %s;\n", changed.state("done"), key(changed.id), owned)
		return
	}
	var ids []string
	for _, t := range p.tasks {
		ids = append(ids, key(t.id))
	}
	keys := strings.Join(ids, ", ")
	fmt.Fprintln(out, "-- Preflight: run first. If conflicts > 0, abort SQL sync and fall back to plain checklist.")
	fmt.Fprintf(out, "SELECT count(*) AS conflicts FROM todos WHERE id IN (%s) AND NOT %s;\n", keys, owned)
	fmt.Fprintln(out, "-- Reconcile only when conflicts = 0")
	for _, t := range p.tasks {
		fmt.Fprintf(out, `INSERT INTO todos (id, title, description, status)
  VALUES (%s, %s, %s || char(10) || %s, '%s')
  ON CONFLICT(id) DO UPDATE SET title = excluded.title, description = excluded.description, status = excluded.status
  WHERE %s;
`, key(t.id), literal(sanitize(t.title, 200)), header, literal(sanitize(t.title, 500)), t.state("done"), owned)
	}
	fmt.Fprintf(out, "DELETE FROM todo_deps WHERE todo_id IN (SELECT id FROM todos WHERE %s);\n", owned)
	fmt.Fprintf(out, "DELETE FROM todos WHERE %s AND id NOT IN (%s) AND id NOT IN (SELECT depends_on FROM todo_deps WHERE depends_on IS NOT NULL);\n", owned, keys)
	for _, t := range p.tasks {
		for _, id := range t.deps {
			if p.includes(p.byID[id]) {
				fmt.Fprintf(out, "INSERT INTO todo_deps (todo_id, depends_on) VALUES (%s, %s);\n", key(t.id), key(id))
			}
		}
	}
}
