package conformance

import (
	"bytes"
	"encoding/json"
	"os"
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
	root := hosttest.Checkout(t)
	all, err := hosttest.Registrations(filepath.Join(root, "hooks"))
	if err != nil {
		t.Fatal(err)
	}
	for goos, count := range map[string]int{"linux": 8, "windows": 4} {
		got, err := CompatibilityInventory(root, goos)
		if err != nil || len(got) != count {
			t.Fatalf("%s: got %d fields, %v, want %d", goos, len(got), err, count)
		}
		for _, r := range all {
			windows := r.Field == "powershell" || r.Field == "commandWindows"
			if windows != (goos == "windows") {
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
		win   = `"commandWindows":"cmd /c \"%PLUGIN_ROOT%\\hooks\\run-hook.cmd\" codex pre-tool"`
		start = `{"type":"command","command":"\"./hooks/run-hook.cmd\" antigravity startup","timeout":25}`
	)
	for _, tc := range []struct {
		name, provider, event, old, replacement, reason string
	}{
		{"drop", "codex", "PreToolUse", win + ",", "", "missing commandWindows"},
		{"duplicate", "antigravity", "SessionStart", start, start + "," + start, "duplicate command"},
		{"add", "codex", "PreToolUse", win, win + `,"bash":"\"./hooks/run-hook.cmd\" codex pre-tool"`, "unexpected bash"},
		{"field", "copilot", "preToolUse", `"powershell":`, `"command":`, "unexpected command"},
		{"provider", "claude-code", "PreToolUse", "claude-code pre-tool", "codex pre-tool", "targets provider codex"},
		{"event", "codex", "PostToolUse", "PreToolUse", "PostToolUse", "unexpected command"},
		{"matcher", "claude-code", "SessionStart", `"matcher":"startup"`, `"matcher":"resume"`, "matcher mismatch"},
		{"empty matcher", "copilot", "sessionStart", `"sessionStart":[{`, `"sessionStart":[{"matcher":"",`, "matcher mismatch"},
		{"wrapper", "copilot", "preToolUse", `& \"$env:`, `echo ignored; & \"$env:`, "wrapper mismatch"},
		{"timeout", "antigravity", "PreToolUse", `"timeout":25`, `"timeout":26`, "timeout must be 25s"},
		{"argument", "copilot", "sessionStart", "copilot startup", "copilot startup --fresh", "unsupported arguments"},
		{"unsupported call", "codex", "PreToolUse", win, strings.Replace(win, "pre-tool", "pre-tool-v2", 1), "unsupported hook"},
		{"duplicate key", "codex", "PreToolUse", win, win + "," + win, "duplicate object member name"},
		{"extra group field", "claude-code", "PreToolUse", `"PreToolUse":[{`, `"PreToolUse":[{"shell":"extra",`, "config-schema-claude-group-fields"},
		{"unknown field", "copilot", "preToolUse", `"bash":`, `"shell":"extra","bash":`, "config-schema-copilot-pre"},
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
	fields, startup, preTool := 8, "claude-code SessionStart command", "claude-code PreToolUse command"
	if runtime.GOOS == "windows" {
		fields, startup, preTool = 4, "copilot sessionStart powershell", "copilot preToolUse powershell"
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
	if err == nil || !strings.Contains(err.Error(), preTool+" allow: exit 2, want 0") || f.requests.Load() != 2 {
		t.Errorf("offline cache miss: %v, requests %d", err, f.requests.Load())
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

// The child closes the hook pipes, so merely bounding pipe reads cannot stop
// it from writing to the working directory after its parent times out.
func TestCompatibilityTimeoutStopsChild(t *testing.T) {
	root := writeConfigRepo(t, nil)
	goos, timeout := "linux", 500*time.Millisecond
	script := `#!/bin/sh
(
  echo started > started
  sleep 1
  echo late > late
) </dev/null >/dev/null 2>&1 &
wait
`
	delay := time.Second
	if runtime.GOOS == "windows" {
		// A loaded runner can need several seconds to start PowerShell. The child must still be asleep at the limit.
		goos, timeout, delay = "windows", 10*time.Second, 11*time.Second
		script = `@echo off
powershell.exe -NoProfile -NonInteractive -Command "Set-Content started started; Start-Sleep -Seconds 11; Set-Content late late" <nul >nul 2>&1
`
	}
	if err := os.WriteFile(filepath.Join(root, "hooks", "run-hook.cmd"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	inventory, err := CompatibilityInventory(root, goos)
	if err != nil {
		t.Fatal(err)
	}
	run := compatibilityRun{root: root, fixtures: hosttest.Checkout(t), goos: goos, phase: "offline", work: t.TempDir()}
	field := &inventory[0]
	field.Timeout = timeout
	start := time.Now()
	_, err = run.exercise(inventory)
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

// Interpose on the real dispatcher and change one property of its response.
// Every other callback and both input fixtures stay on the known-good path.
func TestCompatibilityResponses(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix dispatcher interposition")
	}
	f, run := compatibilityFixture(t)
	script := filepath.Join(f.hooksDir, "run-hook.cmd")
	if err := os.Rename(script, filepath.Join(f.hooksDir, "control.cmd")); err != nil {
		t.Fatal(err)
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
		{"allow noise", "copilot pre-tool", `out='{}'`, "copilot preToolUse bash allow: expected empty stdout"},
		{"missing allow", "codex pre-tool", `out=`, "codex PreToolUse command allow: unexpected stdout document"},
		{"allow decision", "antigravity pre-tool", `out='{"decision":"deny"}'`, "antigravity PreToolUse command allow: unexpected stdout document"},
		{"wrong status", "claude-code pre-tool", `status=0`, "claude-code PreToolUse command destructive_file_ops denial: exit 0, want 2"},
		{"usage", "claude-code pre-tool", `if [[ "$status" == 2 ]]; then echo 'usage: agx' >&2; fi`, "claude-code PreToolUse command destructive_file_ops denial: unexpected stderr"},
		{"infrastructure", "copilot pre-tool", `if [[ -n "$out" ]]; then out='{"permissionDecision":"deny","permissionDecisionReason":"agx: guard runtime unavailable - failing closed"}'; fi`, "copilot preToolUse bash destructive_file_ops denial: unexpected stdout document"},
		{"wrong guard", "codex pre-tool", `out=${out//destructive_file_ops/other}`, "codex PreToolUse command destructive_file_ops denial: unexpected stdout document"},
		{"wrong decision", "antigravity pre-tool", `out=${out//deny/allow}`, "antigravity PreToolUse command destructive_file_ops denial: unexpected stdout document"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := strings.NewReplacer("TARGET", shQuote(tc.target), "CHANGE", tc.change).Replace(wrapper)
			if err := os.WriteFile(script, []byte(body), 0755); err != nil {
				t.Fatal(err)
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
