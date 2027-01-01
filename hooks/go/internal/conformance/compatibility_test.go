package conformance

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/hosttest"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

// Callbacks run from a temporary directory, where a relative plugin root names nothing.
func TestRunCompatibilityRejectsRelativeRoot(t *testing.T) {
	_, err := RunCompatibility("plugin", t.TempDir(), "linux", "cold")
	if err == nil || err.Error() != "root must be an absolute path" {
		t.Fatalf("relative root: %v", err)
	}
}

func TestCompatibilityInventory(t *testing.T) {
	for name, root := range map[string]string{
		"shipped": hosttest.Checkout(t), "written out": writeDirectRepo(t, "", nil),
	} {
		t.Run(name, func(t *testing.T) { checkCompatibilityInventory(t, root) })
	}
}

func checkCompatibilityInventory(t *testing.T, root string) {
	all, err := hosttest.Registrations(filepath.Join(root, "hooks"))
	if err != nil {
		t.Fatal(err)
	}
	for goos, count := range map[string]int{"linux": 8, "windows": 4} {
		got, err := CompatibilityInventory(root, goos)
		if err != nil || len(got) != count {
			t.Fatalf("%s: got %d fields, %v, want %d", goos, len(got), err, count)
		}
		// Session start installs the guard on Windows, so it must run first.
		started := map[surface.ID]bool{}
		for _, v := range got {
			if v.Hook == "pre-tool" && !started[v.Surface] {
				t.Errorf("%s: %s runs its guarded call before its session start", goos, v.Surface)
			}
			started[v.Surface] = started[v.Surface] || v.Hook == "startup"
		}
		for _, r := range all {
			windows := r.Field == "powershell" || r.Field == "commandWindows"
			if r.Field != "exec" && windows != (goos == "windows") {
				continue
			}
			program, args, err := r.HostCommand(goos, root)
			if err != nil {
				t.Fatal(err)
			}
			i := slices.IndexFunc(got, func(v CompatibilityInvocation) bool {
				return v.Surface == r.Surface && v.Event == r.Event && v.Field == r.Field
			})
			if i < 0 {
				t.Fatalf("%s missing %s %s %s", goos, r.Surface, r.Event, r.Field)
			}
			v := got[i]
			if v.Program != program || !slices.Equal(v.Args, args) || v.Hook != r.Hook || v.Timeout != 25*time.Second {
				t.Errorf("%s: got %+v, want %s %q for %+v", goos, v, program, args, r)
			}
			got = slices.Delete(got, i, i+1)
		}
		if len(got) != 0 {
			t.Fatalf("%s unexpected fields: %+v", goos, got)
		}
	}
}

func TestCompatibilityRejectsDriftBeforeOSSelection(t *testing.T) {
	const (
		start   = `{"type":"command","command":"\"./hooks/run-hook.cmd\" antigravity startup","timeout":25}`
		program = `"exec":"${COPILOT_PLUGIN_ROOT}/bin/agx","args":["copilot","pre-tool"]`
	)
	win := `"commandWindows":"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(formCodexGuard) + `"`
	for _, tc := range []struct {
		name, provider, event, old, replacement, reason string
	}{
		{"drop", "codex", "PreToolUse", win + ",", "", "missing commandWindows"},
		{"duplicate", "antigravity", "SessionStart", start, start + "," + start, "duplicate command"},
		{"add", "codex", "PreToolUse", win, win + `,"bash":"\"./hooks/run-hook.cmd\" codex pre-tool"`, "unexpected bash"},
		{"field", "copilot", "preToolUse", program, `"command":"\"${COPILOT_PLUGIN_ROOT}/hooks/run-hook.cmd\" copilot pre-tool"`, "unexpected command"},
		{"provider", "claude-code", "PreToolUse", `["claude-code","pre-tool"]`, `["codex","pre-tool"]`, "targets provider codex"},
		{"event", "codex", "PostToolUse", "PreToolUse", "PostToolUse", "unexpected command"},
		{"matcher", "claude-code", "SessionStart", `"matcher":"startup|resume|fork"`, `"matcher":"resume"`, "matcher mismatch"},
		{"empty matcher", "copilot", "sessionStart", `"sessionStart":[{`, `"sessionStart":[{"matcher":"",`, "matcher mismatch"},
		{"wrapper", "copilot", "sessionStart", `& \"$env:`, `echo ignored; & \"$env:`, "wrapper mismatch"},
		{"guard wrapper", "codex", "PreToolUse", `"\"${PLUGIN_ROOT}`, `"echo ignored; \"${PLUGIN_ROOT}`, "wrapper mismatch"},
		{"program", "copilot", "preToolUse", "/bin/agx", "/bin/other", "args without a direct program"},
		{"timeout", "antigravity", "PreToolUse", `"timeout":25`, `"timeout":26`, "timeout must be 25s"},
		{"argument", "copilot", "sessionStart", "copilot startup", "copilot startup --fresh", "unsupported arguments"},
		{"unsupported call", "codex", "PreToolUse", "codex pre-tool", "codex pre-tool-v2", "unsupported hook"},
		{"unsupported program call", "copilot", "preToolUse", `"pre-tool"`, `"pre-tool-v2"`, "unsupported hook"},
		{"unsupported call in a guard text", "codex", "PreToolUse", win, strings.Replace(win, "pre-tool", "pre-tool-v2", 1), "is not a known launch text"},
		{"duplicate key", "codex", "PreToolUse", win, win + "," + win, "duplicate object member name"},
		{"extra group field", "claude-code", "PreToolUse", `"PreToolUse":[{`, `"PreToolUse":[{"shell":"extra",`, "config-schema-claude-group-fields"},
		{"unknown field", "copilot", "preToolUse", `"exec":`, `"shell":"extra","exec":`, "config-schema-copilot-pre"},
		{"hidden field", "codex", "SessionStart", `{"hooks":`, `{"SessionStart":{"command":"extra"},"hooks":`, "unexpected top-level"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := writeConfigRepo(t, func(provider, content string) string {
				if provider != tc.provider {
					return content
				}
				var compact bytes.Buffer
				if err := json.Compact(&compact, []byte(content)); err != nil {
					t.Fatal(err)
				}
				changed := strings.Replace(compact.String(), tc.old, tc.replacement, 1)
				if changed == compact.String() || !json.Valid([]byte(changed)) {
					t.Fatal("mutation must change one registration and preserve valid JSON syntax")
				}
				return changed
			})
			for _, goos := range []string{"linux", "windows"} {
				got, err := CompatibilityInventory(root, goos)
				if err == nil || len(got) != 0 {
					t.Fatalf("%s returned %d invocations and error %v", goos, len(got), err)
				}
				for _, want := range []string{tc.provider, tc.event, tc.reason} {
					if !strings.Contains(err.Error(), want) {
						t.Errorf("%s: %v, want %q", goos, err, want)
					}
				}
			}
		})
	}
}

func TestCompatibilityRejectsPartialDirectConfigs(t *testing.T) {
	for _, tc := range []struct {
		name, provider, reason string
		edit                   func(guard, startGroup, start map[string]any)
	}{
		{"old start matcher", "claude-code", "matcher mismatch", func(_, group, _ map[string]any) { group["matcher"] = "startup" }},
		{"old start command", "codex", "wrapper mismatch", func(_, _, start map[string]any) {
			start["commandWindows"] = `cmd /c "%PLUGIN_ROOT%\hooks\run-hook.cmd" codex startup`
		}},
		{"old guard", "codex", "wrapper mismatch", func(guard, _, _ map[string]any) {
			guard["commandWindows"] = `cmd /c "%PLUGIN_ROOT%\hooks\run-hook.cmd" codex pre-tool`
		}},
		{"no onFailure", "claude-code", `onFailure must be "block"`, func(guard, _, _ map[string]any) { delete(guard, "onFailure") }},
		{"continue on failure", "claude-code", `onFailure must be "block"`, func(guard, _, _ map[string]any) { guard["onFailure"] = "continue" }},
		{"extra onFailure", "copilot", `onFailure must be ""`, func(guard, _, _ map[string]any) { guard["onFailure"] = "block" }},
		{"extra argument", "copilot", "unsupported arguments", func(guard, _, _ map[string]any) {
			guard["args"] = []any{"copilot", "pre-tool", "--mode"}
		}},
		{"no Windows start", "codex", "missing commandWindows", func(_, _, start map[string]any) { delete(start, "commandWindows") }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := writeDirectRepo(t, tc.provider, func(doc map[string]any) {
				_, guard, startGroup, start := configEntries(doc)
				tc.edit(guard, startGroup, start)
			})
			for _, goos := range []string{"linux", "windows"} {
				got, err := CompatibilityInventory(root, goos)
				if err == nil || len(got) != 0 || !strings.Contains(err.Error(), tc.provider) || !strings.Contains(err.Error(), tc.reason) {
					t.Errorf("%s returned %d invocations and error %v, want %s %q", goos, len(got), err, tc.provider, tc.reason)
				}
			}
		})
	}
}

func TestCompatibilityRejectsDispatcherForms(t *testing.T) {
	for provider, want := range map[string]string{
		"claude-code": "claude-code PreToolUse command: wrapper mismatch",
		"copilot":     "copilot preToolUse: unexpected bash",
		"codex":       "codex PreToolUse commandWindows: wrapper mismatch",
		"antigravity": "antigravity PreToolUse command: wrapper mismatch",
	} {
		t.Run(provider, func(t *testing.T) {
			root := writeDirectRepo(t, provider, func(doc map[string]any) { useDispatcher(provider, doc) })
			for _, goos := range []string{"linux", "windows"} {
				if got, err := CompatibilityInventory(root, goos); err == nil || len(got) != 0 || err.Error() != want {
					t.Errorf("%s returned %d invocations and error %v, want %q", goos, len(got), err, want)
				}
			}
		})
	}
}

// The reader rejects a direct program without arguments before the routes are
// compared, so this compares a changed registration directly.
func TestCompatibilityRoutesCompareProgramArgs(t *testing.T) {
	all, err := hosttest.Registrations(filepath.Join(writeDirectRepo(t, "", nil), "hooks"))
	if err != nil {
		t.Fatal(err)
	}
	var expected []compatibilityRoute
	for _, id := range surface.All() {
		expected = append(expected, compatibilityRoutes(id)...)
	}
	if err := checkCompatibilityRoutes(all, expected); err != nil {
		t.Fatalf("control: %v", err)
	}
	i := slices.IndexFunc(all, func(r hosttest.Registration) bool { return r.Field == "exec" })
	all[i].ProgramArgs = nil
	if err := checkCompatibilityRoutes(all, expected); err == nil || !strings.Contains(err.Error(), "program arguments must be") {
		t.Fatalf("missing program arguments: %v", err)
	}
}

func compatibilityFixture(t *testing.T) (*fetchFixture, compatibilityRun) {
	t.Helper()
	f := fetchFixtureForRuntime(t, true)
	fixtures := hosttest.Checkout(t)
	root := filepath.Dir(f.hooksDir)
	goos, launcher := "linux", "sh"
	if runtime.GOOS == "windows" {
		goos, launcher = "windows", "exe"
		// Use the same plain plugin directory as the Windows staging job.
		plugin := filepath.Join(filepath.Dir(root), "plugin")
		if err := os.Rename(root, plugin); err != nil {
			t.Fatal(err)
		}
		root = plugin
		f.hooksDir = filepath.Join(root, "hooks")
	}
	installLauncherEntry(t, root, launcher)
	for _, spec := range configSpecs {
		data, err := os.ReadFile(filepath.Join(fixtures, spec.relPath))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, spec.relPath), data, 0644); err != nil {
			t.Fatal(err)
		}
	}
	hosttest.IsolateHome(t)
	for _, kv := range f.cacheEnv {
		key, value, _ := strings.Cut(kv, "=")
		t.Setenv(key, value)
	}
	for _, key := range []string{"PLUGIN_DATA", "CLAUDE_PLUGIN_DATA", "COPILOT_PLUGIN_DATA", "XDG_DATA_HOME"} {
		t.Setenv(key, t.TempDir())
	}
	t.Setenv("AGX_RELEASE_URL", f.server.URL)
	t.Setenv("AGX_NO_FETCH", "")
	return f, compatibilityRun{root: root, fixtures: fixtures, goos: goos, phase: "offline", work: t.TempDir()}
}

func TestCompatibilityCallbacks(t *testing.T) {
	f, run := compatibilityFixture(t)
	fields, startup := 8, "claude-code SessionStart command"
	if runtime.GOOS == "windows" {
		fields, startup = 4, "copilot sessionStart powershell"
	}
	for _, phase := range []string{"cold", "offline"} {
		count, err := RunCompatibility(run.root, run.fixtures, run.goos, phase)
		if err != nil || count != fields || f.requests.Load() != 2 {
			t.Errorf("%s: exercised %d fields, %d requests, error %v", phase, count, f.requests.Load(), err)
		}
	}
	if err := os.Rename(filepath.Join(run.root, "bin"), filepath.Join(run.root, "no-launcher")); err != nil {
		t.Fatal(err)
	}
	_, err := RunCompatibility(run.root, run.fixtures, run.goos, "offline")
	if err == nil || !strings.Contains(err.Error(), startup) || !strings.Contains(err.Error(), "startup hint") {
		t.Errorf("silent startup: got %v, want %s startup hint failure", err, startup)
	}
	if err := os.Rename(filepath.Join(run.root, "no-launcher"), filepath.Join(run.root, "bin")); err != nil {
		t.Fatal(err)
	}
	// Even if the caller omitted AGX_NO_FETCH, a cache miss must not
	// silently turn the offline phase into a second cold pass.
	if err := os.Rename(f.cached(), f.cached()+".away"); err != nil {
		t.Fatal(err)
	}
	_, err = RunCompatibility(run.root, run.fixtures, run.goos, "offline")
	if err == nil || !strings.Contains(err.Error(), startup+" startup hint: unexpected stdout document") || f.requests.Load() != 2 {
		t.Errorf("offline cache miss: %v, requests %d", err, f.requests.Load())
	}
	// Session start stops that run, so the guarded calls need their own. On
	// Windows the saved guard would answer them.
	wants := map[surface.ID]string{
		surface.ClaudeCode: "exit 126, want 0", surface.Copilot: "exit 126, want 0",
		surface.Codex: "exit 2, want 0", surface.Antigravity: "unexpected stderr",
	}
	if runtime.GOOS == "windows" {
		if err := os.Remove(filepath.Join(run.root, "bin", "agx.exe")); err != nil {
			t.Fatal(err)
		}
		wants = map[surface.ID]string{surface.Copilot: "", surface.Codex: "exit 2, want 0"}
	}
	inventory, err := CompatibilityInventory(run.root, run.goos)
	if err != nil {
		t.Fatal(err)
	}
	for _, field := range inventory {
		if field.Hook != "pre-tool" {
			continue
		}
		want, known := wants[field.Surface]
		if !known {
			t.Errorf("no expected result for the guarded call of %s", field.Surface)
		}
		delete(wants, field.Surface)
		err := run.invoke(field, compatibilityProbes(field, run.root, run.goos)[0])
		// An empty want is a program that the host cannot start.
		if err == nil || want != "" && err.Error() != want || want == "" && !errors.Is(err, os.ErrNotExist) || f.requests.Load() != 2 {
			t.Errorf("offline guarded call of %s: %v, want %q, requests %d", field.Surface, err, want, f.requests.Load())
		}
	}
	if len(wants) != 0 {
		t.Errorf("guarded calls that never ran: %v", wants)
	}
}

// guardedField returns the first guarded call in inventory.
func guardedField(t *testing.T, inventory []CompatibilityInvocation) CompatibilityInvocation {
	t.Helper()
	i := slices.IndexFunc(inventory, func(v CompatibilityInvocation) bool { return v.Hook == "pre-tool" })
	if i < 0 {
		t.Fatal("inventory has no guarded call")
	}
	return inventory[i]
}

// The plugin folder's path has a space here, which each form must survive.
func TestCompatibilityDirectForms(t *testing.T) {
	f, run := compatibilityFixture(t)
	root := filepath.Join(filepath.Dir(run.root), "plugin folder")
	if err := os.Rename(run.root, root); err != nil {
		t.Fatal(err)
	}
	fields := 8
	if runtime.GOOS == "windows" {
		fields = 4
	}
	for provider, spec := range configSpecs {
		data, err := json.Marshal(directConfig(provider))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, spec.relPath), data, 0644); err != nil {
			t.Fatal(err)
		}
	}
	for _, phase := range []string{"cold", "offline"} {
		count, err := RunCompatibility(root, run.fixtures, run.goos, phase)
		if err != nil || count != fields || f.requests.Load() != 2 {
			t.Errorf("%s: exercised %d fields, %d requests, error %v", phase, count, f.requests.Load(), err)
		}
	}
}

// Each recorder logs its call and hands it to the program it replaces.
func TestCompatibilityStartsSessionFirst(t *testing.T) {
	_, run := compatibilityFixture(t)
	run.phase = "cold"
	recorded := []string{filepath.Join(run.root, "hooks", "run-hook.cmd")}
	recorder := `#!/bin/bash
printf '%s\n' "$*" >>"${0%/*}/../hooks/calls.log"
exec bash "${0%/*}/control.cmd" "$@"
`
	if runtime.GOOS == "windows" {
		recorder = `@echo off
>>"%~dp0calls.log" echo %*
call "%~dp0control.cmd" %*
exit /b %ERRORLEVEL%
`
	} else {
		recorded = append(recorded, filepath.Join(run.root, "bin", "agx"))
	}
	for _, script := range recorded {
		if err := os.Rename(script, filepath.Join(filepath.Dir(script), "control.cmd")); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(script, []byte(recorder), 0755); err != nil {
			t.Fatal(err)
		}
	}
	calls := func() []string {
		data, err := os.ReadFile(filepath.Join(run.root, "hooks", "calls.log"))
		if err != nil {
			t.Fatal(err)
		}
		return strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")
	}
	if runtime.GOOS == "windows" {
		inventory, err := CompatibilityInventory(run.root, run.goos)
		if err != nil {
			t.Fatal(err)
		}
		// Without bin/agx.exe a guarded call that runs before its session start
		// fails for Copilot CLI, and for Codex it calls the dispatcher. Each
		// tool starts without the file, because one tool's start saves it for all.
		for _, id := range []surface.ID{surface.Copilot, surface.Codex} {
			if err := os.Remove(filepath.Join(run.root, "bin", "agx.exe")); err != nil {
				t.Fatalf("%s: %v", id, err)
			}
			fields := slices.DeleteFunc(slices.Clone(inventory), func(v CompatibilityInvocation) bool { return v.Surface != id })
			if _, err := run.exercise(fields); err == nil || !strings.Contains(err.Error(), "unexercised field") {
				t.Errorf("%s: got %v, want only the other tool's fields unexercised", id, err)
			}
		}
		if got, want := calls(), []string{"copilot startup", "codex startup", ""}; !slices.Equal(got, want) {
			t.Errorf("dispatcher calls %q, want %q", got, want)
		}
		return
	}
	if _, err := RunCompatibility(run.root, run.fixtures, run.goos, "cold"); err != nil {
		t.Fatal(err)
	}
	got := calls()
	for _, id := range surface.All() {
		start, guard := slices.Index(got, string(id)+" startup"), slices.Index(got, string(id)+" pre-tool")
		if start < 0 || guard < start {
			t.Errorf("%s: session start is call %d and the guarded call is %d in %q", id, start, guard, got)
		}
	}
}

func TestCompatibilityCoverage(t *testing.T) {
	f, run := compatibilityFixture(t)
	if _, err := RunCompatibility(run.root, run.fixtures, run.goos, "cold"); err != nil {
		t.Fatal(err)
	}
	inventory, err := CompatibilityInventory(run.root, run.goos)
	if err != nil {
		t.Fatal(err)
	}
	first := inventory[0]
	label := string(first.Surface) + " " + first.Event + " " + first.Field
	for _, tc := range []struct {
		name, reason string
		change       func([]CompatibilityInvocation) []CompatibilityInvocation
	}{
		{"skipped", "unexercised field", func(fields []CompatibilityInvocation) []CompatibilityInvocation {
			return fields[1:]
		}},
		{"unknown hook", "no compatibility fixtures", func(fields []CompatibilityInvocation) []CompatibilityInvocation {
			fields[0].Hook = "next-event"
			return fields
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			n, err := run.exercise(tc.change(slices.Clone(inventory)))
			if err == nil || !strings.Contains(err.Error(), label) || !strings.Contains(err.Error(), tc.reason) || n != 0 {
				t.Errorf("got %d, %v, want %s %s", n, err, label, tc.reason)
			}
		})
	}
	if f.requests.Load() != 2 {
		t.Fatal("unexpected download")
	}
}

func TestCompatibilityInvokeRejectsUnknownSurface(t *testing.T) {
	run := compatibilityRun{work: t.TempDir(), phase: "offline"}
	field := CompatibilityInvocation{
		Surface: "unknown", Timeout: 5 * time.Second,
		Program: "sh", Args: []string{"-c", "echo started > started"},
	}
	if runtime.GOOS == "windows" {
		field.Program, field.Args = "cmd.exe", []string{"/d", "/s", "/c", "echo started > started"}
	}
	marker := filepath.Join(run.work, "started")
	if err := run.invoke(field, compatibilityProbe{}); err == nil || err.Error() != `unsupported surface "unknown"` {
		t.Errorf("unknown surface: got %v, want unsupported surface error", err)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatalf("unknown surface command ran or marker inaccessible: %v", err)
	}
	field.Surface = surface.Copilot
	if err := run.invoke(field, compatibilityProbe{}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatalf("known surface command did not run: %v", err)
	}
}

// Hosted Windows runners point PowerShell at a prebuilt module cache with this variable. Without it, the first
// cmdlet of every probe rescans the installed modules, which takes longer than a short limit.
func TestCompatibilityEnvKeepsModuleAnalysisCache(t *testing.T) {
	t.Setenv("PSModuleAnalysisCachePath", "module-cache")
	for _, phase := range []string{"cold", "offline"} {
		if !slices.Contains(compatibilityEnv(phase), "PSModuleAnalysisCachePath=module-cache") {
			t.Errorf("%s probes lose PSModuleAnalysisCachePath", phase)
		}
	}
}

// sleepingChildSource starts itself again as a child without the hook pipes
// and waits for it.
const sleepingChildSource = `package main

import (
	"os"
	"os/exec"
	"time"
)

func main() {
	if os.Args[1] != "child" {
		if exec.Command(os.Args[0], "child").Run() != nil {
			os.Exit(1)
		}
		return
	}
	if os.WriteFile("started", nil, 0600) != nil {
		os.Exit(1)
	}
	time.Sleep(6 * time.Second)
	os.WriteFile("late", nil, 0600)
}
`

// The child closes the hook pipes, so merely bounding pipe reads cannot stop
// it from writing to the working directory after its parent times out.
func TestCompatibilityTimeoutStopsChild(t *testing.T) {
	root := writeConfigRepo(t, nil)
	if err := os.Mkdir(filepath.Join(root, "bin"), 0755); err != nil {
		t.Fatal(err)
	}
	goos, timeout, delay := "linux", 500*time.Millisecond, time.Second
	if runtime.GOOS == "windows" {
		// A loaded runner can need seconds to start a new program. The child must still be asleep at the limit.
		goos, timeout, delay = "windows", 5*time.Second, 6*time.Second
		// The host starts bin/agx.exe itself, so a batch file cannot stand in for it.
		source := filepath.Join(t.TempDir(), "main.go")
		if err := os.WriteFile(source, []byte(sleepingChildSource), 0600); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command("go", "build", "-o", filepath.Join(root, "bin", "agx.exe"), source).CombinedOutput(); err != nil {
			t.Fatalf("build program: %v\n%s", err, out)
		}
	} else {
		script := `#!/bin/sh
(
  echo started > started
  sleep 1
  echo late > late
) </dev/null >/dev/null 2>&1 &
wait
`
		if err := os.WriteFile(filepath.Join(root, "bin", "agx"), []byte(script), 0755); err != nil {
			t.Fatal(err)
		}
	}
	inventory, err := CompatibilityInventory(root, goos)
	if err != nil {
		t.Fatal(err)
	}
	run := compatibilityRun{root: root, fixtures: hosttest.Checkout(t), goos: goos, phase: "offline", work: t.TempDir()}
	field := guardedField(t, inventory)
	field.Timeout = timeout
	start := time.Now()
	_, err = run.exercise([]CompatibilityInvocation{field})
	want := string(field.Surface) + " " + field.Event + " " + field.Field + " allow: timed out after " + timeout.String()
	if err == nil || !strings.Contains(err.Error(), want) || time.Since(start) > timeout+3*time.Second {
		t.Fatalf("elapsed %s, got %v, want %q", time.Since(start), err, want)
	}
	if _, err := os.Stat(filepath.Join(run.work, "started")); err != nil {
		t.Fatalf("child never started: %v", err)
	}
	time.Sleep(delay + 250*time.Millisecond)
	if _, err := os.Stat(filepath.Join(run.work, "late")); !os.IsNotExist(err) {
		t.Fatalf("child wrote after timeout or marker inaccessible: %v", err)
	}
}

// Interpose on the guard's script and the dispatcher and change one property of its response.
// Every other callback and both input fixtures stay on the known-good path.
func TestCompatibilityResponses(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix script interposition")
	}
	f, run := compatibilityFixture(t)
	scripts := []string{filepath.Join(f.hooksDir, "run-hook.cmd"), filepath.Join(run.root, "bin", "agx")}
	for _, script := range scripts {
		if err := os.Rename(script, filepath.Join(filepath.Dir(script), "control.cmd")); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("GITHUB_TOKEN", "must-not-reach-hooks")
	t.Setenv("SKIP_COMMAND_GUARD", "true")
	const wrapper = `#!/bin/bash
[[ -z "$GITHUB_TOKEN$SKIP_COMMAND_GUARD" ]] || exit 91
case "$1" in
  antigravity) [[ -f ./hooks.json ]] || exit 92 ;;
  *) [[ ! -f ./hooks.json ]] || exit 93 ;;
esac
out=$(bash "${0%/*}/control.cmd" "$@")
status=$?
if [[ "$*" == TARGET ]]; then
  CHANGE
fi
if [[ -n "$out" ]]; then printf '%s\n' "$out"; fi
exit "$status"
`
	for _, tc := range []struct {
		name, target, change, want string
	}{
		{"control", "", ":", ""},
		{"wrong launcher", "copilot startup", `out=${out//bin\/agx/bin\/other}`, "copilot sessionStart bash startup hint: unexpected stdout document"},
		{"wrong envelope", "codex startup", `out=${out//hookSpecificOutput/other}`, "codex SessionStart command startup hint: unexpected stdout document"},
		{"wrong stream", "antigravity startup", `printf '%s\n' "$out" >&2; out=`, "antigravity SessionStart command startup hint: unexpected stderr"},
		{"allow noise", "copilot pre-tool", `out='{}'`, "copilot preToolUse exec allow: expected empty stdout"},
		{"missing allow", "codex pre-tool", `out=`, "codex PreToolUse command allow: unexpected stdout document"},
		{"allow decision", "antigravity pre-tool", `out='{"decision":"deny"}'`, "antigravity PreToolUse command allow: unexpected stdout document"},
		{"wrong status", "claude-code pre-tool", `status=0`, "claude-code PreToolUse command destructive_file_ops denial: exit 0, want 2"},
		{"usage", "claude-code pre-tool", `if [[ "$status" == 2 ]]; then echo 'usage: agx' >&2; fi`, "claude-code PreToolUse command destructive_file_ops denial: unexpected stderr"},
		{"infrastructure", "copilot pre-tool", `if [[ -n "$out" ]]; then out='{"permissionDecision":"deny","permissionDecisionReason":"agx: guard runtime unavailable - failing closed"}'; fi`, "copilot preToolUse exec destructive_file_ops denial: unexpected stdout document"},
		{"wrong guard", "codex pre-tool", `out=${out//destructive_file_ops/other}`, "codex PreToolUse command destructive_file_ops denial: unexpected stdout document"},
		{"wrong decision", "antigravity pre-tool", `out=${out//deny/allow}`, "antigravity PreToolUse command destructive_file_ops denial: unexpected stdout document"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := strings.NewReplacer("TARGET", shQuote(tc.target), "CHANGE", tc.change).Replace(wrapper)
			for _, script := range scripts {
				if err := os.WriteFile(script, []byte(body), 0755); err != nil {
					t.Fatal(err)
				}
			}
			n, err := RunCompatibility(run.root, run.fixtures, run.goos, "cold")
			if tc.want == "" {
				if err != nil || n != 8 {
					t.Fatalf("control: got %d, %v", n, err)
				}
			} else if err == nil || !strings.Contains(err.Error(), tc.want) || n != 0 {
				t.Errorf("got %d, %v, want %s", n, err, tc.want)
			}
		})
	}
}
