package flow

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os/exec"
	"strings"
	"testing"
)

func rendered(f workflow, tool string, changed *task) string {
	var out strings.Builder
	f.render(&out, tool, changed)
	return out.String()
}

func exampleFlow(t *testing.T) workflow {
	t.Helper()
	p, e := parsePlan([]byte("### Task a: A\n- [x] Complete a\n### Task b: B\n- [ ] Complete b\n### Task c: C\n- [ ] Complete c\n**Dependencies:** a, b"))
	if e != nil {
		t.Fatal(e)
	}
	return workflow{binding: binding{folder: "a_b"}, view: p}
}

func TestSanitizeControls(t *testing.T) {
	if got := sanitize("a\u009b\u0080b\u0085\t\nc\u009f\x7fd", 5); got != "ab cd" {
		t.Fatalf("sanitized title = %q", got)
	}
}

func TestNativeFormats(t *testing.T) {
	f := exampleFlow(t)
	for tool, parts := range map[string][]string{
		"plain":        {"tasks (1/3 done):\n  [x] a: A\n  [ ] b: B (ready)\n  [ ] c: C (waiting on: b)\nready: b\n"},
		"tasks":        {`tracker (tasks): scope="agentics-flow:a_b"`, `TASK key="[c]" subject="[c] C" status="pending" blockedBy="b" description_header="agentics-flow:a_b"`, "RECONCILE:", "TaskGet", "TaskList", "TaskCreate", "TaskUpdate", "FALLBACK (TodoWrite"},
		"update_plan":  {"at most one", "in_progress", `" (running)"`, `status: completed | step: "[a] A"`},
		"update_steps": {`status: done    | title: "[a] A"`, `status: pending | title: "[c] C"`},
	} {
		got := rendered(f, tool, nil)
		for _, part := range parts {
			if !strings.Contains(got, part) {
				t.Errorf("%s missing %q: %s", tool, part, got)
			}
		}
		for _, task := range f.view.tasks[:2] {
			got = rendered(f, tool, task)
			switch tool {
			case "tasks":
				if !strings.Contains(got, `TASK_UPDATE scope="agentics-flow:a_b" key="[`+task.id+`]" status="`+map[bool]string{true: "completed", false: "pending"}[task.done]+`"`) {
					t.Error(got)
				}
			case "plain":
				if got != "tracker: mark ["+task.id+"] "+map[bool]string{true: "done", false: "pending"}[task.done]+"\n" {
					t.Error(got)
				}
			default:
				if strings.Count(got, "- status:") != 3 {
					t.Error(got)
				}
			}
		}
	}
}

func TestStepsWindow(t *testing.T) {
	for _, n := range []int{1, 12, 13, 20, 25} {
		for _, done := range []int{0, n / 4, n} {
			var f workflow
			f.view.byID = map[string]*task{}
			for i := range n {
				item := &task{id: fmt.Sprint(i), done: i < done}
				f.view.tasks = append(f.view.tasks, item)
				f.view.byID[item.id] = item
				if i == done && i < n-1 {
					item.deps = []string{fmt.Sprint(n - 1)}
				}
			}
			got := rendered(f, "update_steps", nil)
			rows := strings.Count(got, "- status:")
			expanded := strings.Count(got, `title: "[`)
			if n <= 12 {
				if rows != n || expanded != n || !strings.Contains(got, `title: "[0]`) {
					t.Error(got)
				}
			} else if rows > 12 || expanded != min(10, n-done) || done > 0 && !strings.Contains(got, fmt.Sprintf("Done (%d)", done)) || n-done > 10 && (!strings.Contains(got, fmt.Sprintf("Later (%d)", n-done-10)) || strings.Contains(got, fmt.Sprintf("[%d]", done))) {
				t.Error(got)
			}
		}
	}
}

func TestTrackerSQLite(t *testing.T) {
	const plan = "### Task 1: A\n- [x] Complete task-1\n### Task b: B\n- [ ] Complete b\n" +
		"### Task c: C\n- [ ] Complete c\n**Dependencies:** task-1, task-1, b\n"
	p, e := parsePlan([]byte(plan))
	if e != nil {
		t.Fatal(e)
	}
	f := workflow{binding: binding{folder: "a_b", slices: []string{"S1"}}, view: p}
	scope := f.value()
	key := fmt.Sprintf("%x", sha256.Sum256([]byte(scope)))[:12] + ":"
	f.view.tasks[0].title = " O'Brien\\x\t\n\rnext\x00\x01\x7f " + strings.Repeat("😀", 510)
	sql := rendered(f, "sql", nil)
	if strings.Contains(strings.ToUpper(sql), " LIKE ") || !strings.Contains(sql, "SELECT count(*) AS conflicts") || !strings.Contains(sql, "O''Brien\\x next") {
		t.Errorf("bad ownership or escaping: %.400s", sql)
	}
	item := f.view.tasks[1]
	item.done = true
	tick := rendered(f, "sql", item)
	item.done = false
	untick := rendered(f, "sql", item)
	data, err := json.Marshal([]string{key, sql, tick, untick})
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("node", "--input-type=module", "-e", sqliteCheck)
	cmd.Stdin = strings.NewReader(string(data))
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("node:sqlite: %v\n%s", err, out)
	}
}

const sqliteCheck = `
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const [key,sql,tick,untick]=JSON.parse(readFileSync(0,'utf8'))
const db=new DatabaseSync(':memory:')
db.exec("PRAGMA foreign_keys = ON; CREATE TABLE todos(id TEXT PRIMARY KEY,title TEXT,description TEXT,status TEXT); CREATE TABLE todo_deps(todo_id TEXT REFERENCES todos(id),depends_on TEXT REFERENCES todos(id),PRIMARY KEY(todo_id,depends_on));")
const put=db.prepare("INSERT INTO todos(id,description) VALUES (?,?)")
const header='agentics-flow:a_b#S1'
for(const other of ['a_b#S2','a_b#S10','A_b#S1','axb#S1','a_b','a_b-more#S1'])put.run(other,'agentics-flow:'+other+'\nother')
put.run('obsolete',header)
put.run('protected',header+'\nold')
db.exec("INSERT INTO todo_deps VALUES ('a_b#S2','protected'),('obsolete','protected'),('a_b',NULL)")
const conflicts=()=>db.prepare(sql.split(';\n')[0]).get().conflicts
assert.equal(conflicts(),0)
db.exec(sql)
db.exec(sql)
const row=id=>db.prepare('SELECT * FROM todos WHERE id=?').get(id)
assert.equal(row('obsolete'),undefined)
assert.ok(row('protected'))
assert.equal(db.prepare('SELECT count(*) n FROM todos').get().n,10)
assert.equal(db.prepare("SELECT count(*) n FROM todo_deps WHERE todo_id=? AND depends_on=?").get(key+'c',key+'b').n,1)
assert.equal(db.prepare("SELECT count(*) n FROM todo_deps WHERE todo_id='a_b#S2'").get().n,1)
assert.equal(db.prepare("SELECT count(*) n FROM todo_deps WHERE todo_id=? AND depends_on=?").get(key+'c',key+'task-1').n,1)
const a=row(key+'task-1')
assert.equal(a.status,'done')
assert.ok(a.title.startsWith("O'Brien\\x next "))
assert.equal([...a.title].length,200)
assert.equal(a.description.split('\n')[0],header)
assert.equal([...a.description.split('\n')[1]].length,500)
db.exec(tick)
assert.equal(row(key+'b').status,'done')
db.exec(untick)
assert.equal(row(key+'b').status,'pending')
db.prepare("UPDATE todos SET description=NULL WHERE id=?").run(key+'b')
assert.equal(conflicts(),1)
db.exec(tick)
assert.equal(row(key+'b').status,'pending')
db.close()
`
