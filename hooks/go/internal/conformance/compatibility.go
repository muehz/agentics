package conformance

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/conformance/registration"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

// CompatibilityInvocation identifies one provider command and its native shell invocation.
type CompatibilityInvocation struct {
	Surface surface.ID
	Event   string
	Field   string
	Hook    string
	Timeout time.Duration
	Program string
	Args    []string
}

// CompatibilityInventory checks all provider configs before selecting native invocations for goos.
func CompatibilityInventory(repoRoot, goos string) ([]CompatibilityInvocation, error) {
	if goos != "linux" && goos != "windows" {
		return nil, fmt.Errorf("unsupported compatibility OS %q", goos)
	}
	expected, err := acceptedCompatibilityRoutes(repoRoot)
	if err != nil {
		return nil, err
	}
	// The matrix checks command fields. The schema also checks the surrounding
	// document, including handler types, version and fields unknown to the reader.
	failures, err := RunSchema(repoRoot)
	if err != nil {
		return nil, err
	}
	if len(failures) != 0 {
		f := failures[0]
		return nil, fmt.Errorf("%s: %s: %s: %s", registration.ProviderForConfig(f.Path), f.Path, f.Rule, f.Message)
	}

	// Only the approved wrappers below can supply shell input. No string from
	// the config reader or a payload becomes an argument to the shell.
	var inventory []CompatibilityInvocation
	for _, route := range expected {
		if !route.runsOn(goos) {
			continue
		}
		program, args, err := route.HostCommand(goos, repoRoot)
		if err != nil {
			return nil, fmt.Errorf("%s %s %s: %w", route.Surface, route.Event, route.Field, err)
		}
		inventory = append(inventory, CompatibilityInvocation{
			Surface: route.Surface, Event: route.Event, Field: route.Field,
			Hook: route.Hook, Timeout: route.Timeout, Program: program, Args: args,
		})
	}
	return inventory, nil
}

// compatibilityRoute is one accepted command field and the system whose host
// runs it. An empty goos stands for every system.
type compatibilityRoute struct {
	registration.Registration
	goos string
}

func (r compatibilityRoute) runsOn(goos string) bool { return r.goos == "" || r.goos == goos }

// acceptedCompatibilityRoutes reads the configs and returns the complete route
// set they match. A tool is compared with its direct set when its guarded call
// starts the guard without the dispatcher, and with the dispatcher set
// otherwise, so a mix of the two matches neither.
func acceptedCompatibilityRoutes(repoRoot string) ([]compatibilityRoute, error) {
	all, err := registration.Read(filepath.Join(repoRoot, "hooks"))
	if err != nil {
		return nil, err
	}
	direct := make(map[surface.ID]bool)
	for _, r := range all {
		if r.Event == r.Surface.PreToolEvent() && guardPath.MatchString(r.Command) {
			direct[r.Surface] = true
		}
	}
	var expected []compatibilityRoute
	for _, id := range []surface.ID{surface.ClaudeCode, surface.Copilot, surface.Codex, surface.Antigravity} {
		expected = append(expected, compatibilityRoutes(id, direct[id])...)
	}
	if err := checkCompatibilityRoutes(all, expected); err != nil {
		return nil, err
	}
	return expected, nil
}

// This roster is independent of the checked-out configs. Enabling a new field
// requires an explicit native invocation and fixtures for a released runtime.
// Session start comes first because it will install the guard that the direct
// forms launch.
func compatibilityRoutes(id surface.ID, direct bool) []compatibilityRoute {
	type launch struct{ goos, field, command string }
	startEvent, startMatcher, guardMatcher := "SessionStart", "", "*"
	var start, guard []launch
	var programArgs []string
	var onFailure string
	switch id {
	case surface.ClaudeCode:
		const wrapper = `"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd"`
		startMatcher, guardMatcher = "startup", `^(?:Read|Grep|Glob|NotebookRead|Bash|PowerShell|Write|Edit|MultiEdit|NotebookEdit|mcp__.*)$`
		start = []launch{{"linux", "command", wrapper + " claude-code startup"}}
		guard = []launch{{"linux", "command", wrapper + " claude-code pre-tool"}}
		if direct {
			startMatcher = directStartMatcher
			start = []launch{{"linux", "command", claudeDirectStart}}
			guard = []launch{{"linux", "command", claudeDirectProgram}}
			programArgs, onFailure = []string{"claude-code", "pre-tool"}, "block"
		}
	case surface.Copilot:
		const wrapper, psWrapper = `"${COPILOT_PLUGIN_ROOT}/hooks/run-hook.cmd"`, `& "$env:COPILOT_PLUGIN_ROOT\hooks\run-hook.cmd"`
		startEvent, guardMatcher = "sessionStart", ".*"
		start = []launch{{"linux", "bash", wrapper + " copilot startup"}, {"windows", "powershell", psWrapper + " copilot startup"}}
		guard = []launch{{"linux", "bash", wrapper + " copilot pre-tool"}, {"windows", "powershell", psWrapper + " copilot pre-tool"}}
		if direct {
			guard = []launch{{"", "exec", copilotDirectProgram}}
			programArgs = []string{"copilot", "pre-tool"}
		}
	case surface.Codex:
		const wrapper, winWrapper = `"${PLUGIN_ROOT}/hooks/run-hook.cmd"`, `cmd /c "%PLUGIN_ROOT%\hooks\run-hook.cmd"`
		startMatcher = "startup"
		winStart, winGuard := winWrapper+" codex startup", winWrapper+" codex pre-tool"
		if direct {
			startMatcher, winStart, winGuard = directStartMatcher, codexDirectStart, codexDirectGuard
		}
		start = []launch{{"linux", "command", wrapper + " codex startup"}, {"windows", "commandWindows", winStart}}
		guard = []launch{{"linux", "command", wrapper + " codex pre-tool"}, {"windows", "commandWindows", winGuard}}
	case surface.Antigravity:
		start = []launch{{"linux", "command", `"./hooks/run-hook.cmd" antigravity startup`}}
		guard = []launch{{"linux", "command", `"./hooks/run-hook.cmd" antigravity pre-tool`}}
		if direct {
			guard = []launch{{"linux", "command", antigravityDirectGuard}}
		}
	}
	var routes []compatibilityRoute
	for _, l := range start {
		routes = append(routes, compatibilityRoute{registration.Registration{
			Surface: id, Event: startEvent, Field: l.field, Hook: "startup", Command: l.command,
			Matcher: startMatcher, HasMatcher: startMatcher != "", Timeout: 25 * time.Second,
		}, l.goos})
	}
	for _, l := range guard {
		routes = append(routes, compatibilityRoute{registration.Registration{
			Surface: id, Event: id.PreToolEvent(), Field: l.field, Hook: "pre-tool", Command: l.command,
			Matcher: guardMatcher, HasMatcher: true, Timeout: 25 * time.Second,
			ProgramArgs: programArgs, OnFailure: onFailure,
		}, l.goos})
	}
	return routes
}

func checkCompatibilityRoutes(all []registration.Registration, expected []compatibilityRoute) error {
	seen := make([]bool, len(expected))
	for _, r := range all {
		i := slices.IndexFunc(expected, func(w compatibilityRoute) bool {
			return w.Surface == r.Surface && w.Event == r.Event && w.Field == r.Field
		})
		if i < 0 {
			return fmt.Errorf("%s %s: unexpected %s", r.Surface, r.Event, r.Field)
		}
		if seen[i] {
			return fmt.Errorf("%s %s: duplicate %s", r.Surface, r.Event, r.Field)
		}
		seen[i] = true
		want := expected[i]
		label := fmt.Sprintf("%s %s %s", r.Surface, r.Event, r.Field)
		switch {
		case r.Matcher != want.Matcher || r.HasMatcher != want.HasMatcher:
			return fmt.Errorf("%s: matcher mismatch", label)
		case r.Timeout != want.Timeout:
			return fmt.Errorf("%s: timeout must be %s", label, want.Timeout)
		case r.Hook != want.Hook:
			return fmt.Errorf("%s: unsupported hook %q", label, r.Hook)
		case len(r.Args) != 0:
			return fmt.Errorf("%s: unsupported arguments", label)
		case r.Command != want.Command:
			return fmt.Errorf("%s: wrapper mismatch", label)
		case !slices.Equal(r.ProgramArgs, want.ProgramArgs):
			return fmt.Errorf("%s: program arguments must be %q", label, want.ProgramArgs)
		case r.OnFailure != want.OnFailure:
			return fmt.Errorf("%s: onFailure must be %q", label, want.OnFailure)
		}
	}
	for i, w := range expected {
		if !seen[i] {
			return fmt.Errorf("%s %s: missing %s", w.Surface, w.Event, w.Field)
		}
	}
	return nil
}

// RunCompatibility exercises one phase of the native registration matrix.
func RunCompatibility(root, fixtures, goos, phase string) (int, error) {
	if !filepath.IsAbs(root) {
		return 0, errors.New("root must be an absolute path")
	}
	if !filepath.IsAbs(fixtures) {
		return 0, errors.New("fixtures must be an absolute path")
	}
	if phase != "cold" && phase != "offline" {
		return 0, errors.New("phase must be cold or offline")
	}
	inventory, err := CompatibilityInventory(root, goos)
	if err != nil {
		return 0, err
	}
	work, err := os.MkdirTemp("", "agx-compatibility-")
	if err != nil {
		return 0, err
	}
	defer os.RemoveAll(work)
	run := compatibilityRun{root: root, fixtures: fixtures, goos: goos, phase: phase, work: work}
	return run.exercise(inventory)
}

type compatibilityRun struct {
	root, fixtures, goos, phase, work string
}

func (run compatibilityRun) exercise(inventory []CompatibilityInvocation) (int, error) {
	expected, err := acceptedCompatibilityRoutes(run.root)
	if err != nil {
		return 0, err
	}
	exercised := make(map[string]bool)
	for _, field := range inventory {
		label := fmt.Sprintf("%s %s %s", field.Surface, field.Event, field.Field)
		probes := compatibilityProbes(field, run.root, run.goos)
		if len(probes) == 0 {
			return 0, fmt.Errorf("%s %s: no compatibility fixtures", run.phase, label)
		}
		for _, probe := range probes {
			if err := run.invoke(field, probe); err != nil {
				return 0, fmt.Errorf("%s %s %s: %w", run.phase, label, probe.name, err)
			}
		}
		exercised[label] = true
	}
	for _, route := range expected {
		label := fmt.Sprintf("%s %s %s", route.Surface, route.Event, route.Field)
		if route.runsOn(run.goos) && !exercised[label] {
			return 0, fmt.Errorf("%s %s: unexercised field", run.phase, label)
		}
	}
	return len(exercised), nil
}

type compatibilityProbe struct {
	name, file string
	status     int
	stdout     any
	stderr     string
}

func compatibilityProbes(field CompatibilityInvocation, root, goos string) []compatibilityProbe {
	if field.Hook == "startup" {
		launcher := filepath.Join(root, "bin", "agx")
		if goos == "windows" {
			launcher += ".exe"
		}
		quote := strings.NewReplacer("'", "''", "‘", "'‘", "’", "'’", "‚", "'‚", "‛", "'‛")
		hint := "For agx commands, run PowerShell: & '" + quote.Replace(launcher) +
			"' help or Bash: '" + strings.ReplaceAll(filepath.ToSlash(launcher), "'", "'\\''") + "' help."
		start := compatibilityProbe{name: "startup hint"}
		switch field.Surface {
		case surface.ClaudeCode, surface.Codex:
			start.stdout = map[string]any{"hookSpecificOutput": map[string]any{"hookEventName": "SessionStart", "additionalContext": hint}}
		case surface.Copilot:
			start.stdout = map[string]any{"additionalContext": hint}
		case surface.Antigravity:
			start.stdout = map[string]any{"injectSteps": []any{map[string]any{"systemMessage": map[string]any{"systemMessage": hint}}}}
		default:
			return nil
		}
		return []compatibilityProbe{start}
	}

	if field.Hook != "pre-tool" {
		return nil
	}
	const reason = "[commands] 1 blocking threat(s) detected: destructive_file_ops - Remove only specific, verified paths instead of the filesystem root. " +
		"If the user still wants to delete the root, tell the user that agents cannot perform this action and ask them to run it manually in their own terminal."
	allow := compatibilityProbe{name: "allow", file: "pre-tool-use.json"}
	deny := compatibilityProbe{name: "destructive_file_ops denial", file: "pre-tool-use-dangerous.json"}
	switch field.Surface {
	case surface.ClaudeCode:
		deny.status, deny.stderr = 2, reason+"\n"
	case surface.Copilot:
		deny.stdout = map[string]any{"permissionDecision": "deny", "permissionDecisionReason": reason}
	case surface.Codex:
		allow.stdout = map[string]any{}
		deny.stdout = map[string]any{"hookSpecificOutput": map[string]any{
			"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason,
		}}
	case surface.Antigravity:
		allow.stdout = map[string]any{"decision": "allow"}
		deny.stdout = map[string]any{"decision": "deny", "reason": reason}
	default:
		return nil
	}
	return []compatibilityProbe{allow, deny}
}

// Only the trusted inventory supplies shell syntax. Payloads travel on stdin,
// even when the fixture describes a destructive shell command.
func (run compatibilityRun) invoke(field CompatibilityInvocation, probe compatibilityProbe) error {
	input := []byte(`{"source":"startup","initialPrompt":"NEVER_INCLUDE_THIS"}`)
	if probe.file != "" {
		path := filepath.Join(run.fixtures, "hooks", "go", "surfaces", string(field.Surface), "payloads", probe.file)
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		input = data
	}

	ctx, cancel := context.WithTimeout(context.Background(), field.Timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, field.Program, field.Args...)
	cmd.WaitDelay = time.Second
	cmd.Dir = run.work
	cmd.Env = compatibilityEnv(run.phase)
	switch field.Surface {
	case surface.ClaudeCode:
		cmd.Env = append(cmd.Env, "CLAUDE_PLUGIN_ROOT="+run.root)
	case surface.Copilot:
		cmd.Env = append(cmd.Env, "COPILOT_PLUGIN_ROOT="+run.root)
	case surface.Codex:
		cmd.Env = append(cmd.Env, "PLUGIN_ROOT="+run.root)
	case surface.Antigravity:
		cmd.Dir = run.root
	default:
		return fmt.Errorf("unsupported surface %q", field.Surface)
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdin, cmd.Stdout, cmd.Stderr = bytes.NewReader(input), &stdout, &stderr
	err := runCompatibilityProcess(ctx, cmd)
	if ctx.Err() != nil {
		return fmt.Errorf("timed out after %s", field.Timeout)
	}
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) {
		return err
	}
	if status := cmd.ProcessState.ExitCode(); status != probe.status {
		return fmt.Errorf("exit %d, want %d", status, probe.status)
	}
	if stderr.String() != probe.stderr {
		return errors.New("unexpected stderr")
	}
	if probe.stdout == nil {
		if stdout.Len() != 0 {
			return errors.New("expected empty stdout")
		}
	} else {
		var got any
		if json.Unmarshal(stdout.Bytes(), &got) != nil || !reflect.DeepEqual(got, probe.stdout) {
			return errors.New("unexpected stdout document")
		}
	}
	return nil
}

// Keep the stage's private cache, data directories and transport settings.
// Shell initialization, guard overrides and credentials must not reach hooks.
// Keep PowerShell's module cache path: without it, the first cmdlet on a hosted
// Windows runner rescans every installed module.
func compatibilityEnv(phase string) []string {
	var env []string
	for _, key := range []string{
		"PATH", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "TMP", "TEMP", "TMPDIR",
		"SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "PROCESSOR_ARCHITECTURE", "PROCESSOR_ARCHITEW6432", "PROCESSOR_IDENTIFIER",
		"PSModuleAnalysisCachePath",
		"XDG_CACHE_HOME", "XDG_DATA_HOME", "PLUGIN_DATA", "CLAUDE_PLUGIN_DATA", "COPILOT_PLUGIN_DATA",
		"AGX_RELEASE_URL", "AGX_NO_FETCH",
	} {
		if value, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+value)
		}
	}
	if phase == "offline" {
		env = append(env, "AGX_NO_FETCH=1")
	}
	return env
}
