package registration

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/surface"
)

func TestProviderForConfig(t *testing.T) {
	cases := []struct {
		path string
		want surface.ID
	}{
		{"hooks.claude.json", surface.ClaudeCode},
		{filepath.Join("hooks", "hooks.copilot.json"), surface.Copilot},
		{filepath.Join("a", "b", "hooks.codex.json"), surface.Codex},
		{"hooks.json", surface.Antigravity},
		{"other.json", ""},
		{"", ""},
	}
	for _, tc := range cases {
		if got := ProviderForConfig(tc.path); got != tc.want {
			t.Errorf("ProviderForConfig(%q) = %q, want %q", tc.path, got, tc.want)
		}
	}
}

func writeValidConfigTree(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	hooksDir := filepath.Join(root, "hooks")
	if err := os.MkdirAll(hooksDir, 0o755); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		filepath.Join(hooksDir, "hooks.claude.json"): `{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup",
        "hooks": [
          {"timeout": 15, "command": "\"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd\" claude-code startup"}
        ]
      }
    ],
    "PreToolUse": [
      {
        "hooks": [
          {"timeout": 25, "command": "\"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd\" claude-code pre-tool --strict fast"}
        ]
      }
    ]
  }
}`,
		filepath.Join(hooksDir, "hooks.copilot.json"): `{
  "version": 1,
  "hooks": {
    "preToolUse": [
      {
        "matcher": ".*",
        "timeoutSec": 20,
        "powershell": "& \"$env:COPILOT_PLUGIN_ROOT\\hooks\\run-hook.cmd\" copilot pre-tool",
        "bash": "\"${COPILOT_PLUGIN_ROOT}/hooks/run-hook.cmd\" copilot pre-tool"
      }
    ]
  }
}`,
		filepath.Join(hooksDir, "hooks.codex.json"): `{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "*",
        "hooks": [
          {
            "timeout": 30,
            "commandWindows": "& \"$env:PLUGIN_ROOT\\hooks\\run-hook.cmd\" codex pre-tool",
            "command": "\"${PLUGIN_ROOT}/hooks/run-hook.cmd\" codex pre-tool"
          }
        ]
      }
    ]
  }
}`,
		filepath.Join(root, "hooks.json"): `{
  "agentics": {
    "SessionStart": [
      {"timeout": 10, "command": "\"./hooks/run-hook.cmd\" antigravity startup"}
    ],
    "PreToolUse": [
      {
        "matcher": "*",
        "hooks": [
          {"timeout": 12, "command": "\"./hooks/run-hook.cmd\" antigravity pre-tool"}
        ]
      }
    ]
  }
}`,
	}
	for p, body := range files {
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return hooksDir
}

func TestReadValidOrderAndFields(t *testing.T) {
	hooksDir := writeValidConfigTree(t)
	regs, err := Read(hooksDir)
	if err != nil {
		t.Fatalf("Read failed: %v", err)
	}
	if len(regs) != 8 {
		t.Fatalf("len(regs) = %d, want 8: %+v", len(regs), regs)
	}

	// Verify file order (claude, copilot, codex, antigravity), sorted event order
	// (PreToolUse before SessionStart), and field order (command before commandWindows,
	// bash before powershell).
	type summary struct {
		surface    surface.ID
		event      string
		field      string
		hook       string
		matcher    string
		hasMatcher bool
		timeout    time.Duration
		args       []string
	}
	want := []summary{
		{surface.ClaudeCode, "PreToolUse", "command", "pre-tool", "", false, 25 * time.Second, []string{"--strict", "fast"}},
		{surface.ClaudeCode, "SessionStart", "command", "startup", "startup", true, 15 * time.Second, []string{}},
		{surface.Copilot, "preToolUse", "bash", "pre-tool", ".*", true, 20 * time.Second, []string{}},
		{surface.Copilot, "preToolUse", "powershell", "pre-tool", ".*", true, 20 * time.Second, []string{}},
		{surface.Codex, "PreToolUse", "command", "pre-tool", "*", true, 30 * time.Second, []string{}},
		{surface.Codex, "PreToolUse", "commandWindows", "pre-tool", "*", true, 30 * time.Second, []string{}},
		{surface.Antigravity, "PreToolUse", "command", "pre-tool", "*", true, 12 * time.Second, []string{}},
		{surface.Antigravity, "SessionStart", "command", "startup", "", false, 10 * time.Second, []string{}},
	}
	for i, w := range want {
		got := regs[i]
		if got.Surface != w.surface || got.Event != w.event || got.Field != w.field ||
			got.Hook != w.hook || got.Matcher != w.matcher || got.HasMatcher != w.hasMatcher ||
			got.Timeout != w.timeout || !reflect.DeepEqual(got.Args, w.args) {
			t.Errorf("regs[%d] = %+v, want %+v", i, got, w)
		}
	}
}

func TestReadRejectsInvalidConfigs(t *testing.T) {
	cases := []struct {
		name    string
		file    string // relative to hooksDir; "../hooks.json" targets parent
		content string // empty removes the file
		wantErr string
	}{
		{"missing file", "hooks.claude.json", "", "hooks.claude.json"},
		{"invalid json", "hooks.claude.json", "{", "claude"},
		{"duplicate key", "hooks.claude.json", `{"hooks":{"PreToolUse":[{"hooks":[{"timeout":1,"command":"run-hook.cmd\" claude-code a","command":"run-hook.cmd\" claude-code b"}]}]}}`, "duplicate"},
		{"root not object", "hooks.claude.json", `[]`, "not an object"},
		{"unexpected top-level key claude", "hooks.claude.json", `{"version":1,"hooks":{"PreToolUse":[]}}`, "unexpected top-level key"},
		{"unexpected top-level key copilot", "hooks.copilot.json", `{"version":1,"extra":true,"hooks":{"preToolUse":[]}}`, "unexpected top-level key"},
		{"missing root key", "hooks.claude.json", `{}`, "`hooks` is missing or not an object"},
		{"empty root key", "hooks.claude.json", `{"hooks":{}}`, "`hooks` is empty"},
		{"event not array", "hooks.claude.json", `{"hooks":{"PreToolUse":{}}}`, "event PreToolUse is not an array"},
		{"entry not object", "hooks.claude.json", `{"hooks":{"PreToolUse":["bad"]}}`, "PreToolUse entry 0 is not an object"},
		{"no registrations", "hooks.claude.json", `{"hooks":{"PreToolUse":[]}}`, "no registrations"},
		{"matcher not string", "hooks.claude.json", `{"hooks":{"PreToolUse":[{"matcher":null,"hooks":[]}]}}`, "is not a string"},
		{"missing hooks array grouped", "hooks.claude.json", `{"hooks":{"PreToolUse":[{"timeout":5,"command":"run-hook.cmd\" claude-code pre-tool"}]}}`, "has no hooks array"},
		{"antigravity PreToolUse still requires hooks array", "../hooks.json", `{"agentics":{"PreToolUse":[{"timeout":5,"command":"run-hook.cmd\" antigravity pre-tool"}]}}`, "has no hooks array"},
		{"command not object", "hooks.claude.json", `{"hooks":{"PreToolUse":[{"hooks":["bad"]}]}}`, "command 0 is not an object"},
		{"wrong timeout key claude", "hooks.claude.json", `{"hooks":{"PreToolUse":[{"hooks":[{"timeoutSec":5,"command":"run-hook.cmd\" claude-code pre-tool"}]}]}}`, `timeout is under "timeoutSec", not "timeout"`},
		{"wrong timeout key copilot", "hooks.copilot.json", `{"hooks":{"preToolUse":[{"timeout":5,"bash":"run-hook.cmd\" copilot pre-tool"}]}}`, `timeout is under "timeout", not "timeoutSec"`},
		{"missing timeout", "hooks.claude.json", `{"hooks":{"PreToolUse":[{"hooks":[{"command":"run-hook.cmd\" claude-code pre-tool"}]}]}}`, "is missing or not a positive number"},
		{"zero timeout", "hooks.claude.json", `{"hooks":{"PreToolUse":[{"hooks":[{"timeout":0,"command":"run-hook.cmd\" claude-code pre-tool"}]}]}}`, "is missing or not a positive number"},
		{"negative timeout", "hooks.claude.json", `{"hooks":{"PreToolUse":[{"hooks":[{"timeout":-1,"command":"run-hook.cmd\" claude-code pre-tool"}]}]}}`, "is missing or not a positive number"},
		{"command field not string", "hooks.claude.json", `{"hooks":{"PreToolUse":[{"hooks":[{"timeout":5,"command":42}]}]}}`, "field command is not a string"},
		{"missing run-hook marker", "hooks.claude.json", `{"hooks":{"PreToolUse":[{"hooks":[{"timeout":5,"command":"echo hi"}]}]}}`, "lacks the quoted"},
		{"missing hook word", "hooks.claude.json", `{"hooks":{"PreToolUse":[{"hooks":[{"timeout":5,"command":"run-hook.cmd\" claude-code"}]}]}}`, "names no surface and hook"},
		{"unknown surface", "hooks.claude.json", `{"hooks":{"PreToolUse":[{"hooks":[{"timeout":5,"command":"run-hook.cmd\" unknown pre-tool"}]}]}}`, "names the unknown surface"},
		{"wrong provider", "hooks.claude.json", `{"hooks":{"PreToolUse":[{"hooks":[{"timeout":5,"command":"run-hook.cmd\" codex pre-tool"}]}]}}`, "targets provider codex, want claude-code"},
		{"no command fields", "hooks.claude.json", `{"hooks":{"PreToolUse":[{"hooks":[{"timeout":5}]}]}}`, "has none of the fields"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			hooksDir := writeValidConfigTree(t)
			target := filepath.Join(hooksDir, tc.file)
			if tc.content == "" {
				if err := os.Remove(target); err != nil {
					t.Fatal(err)
				}
			} else if err := os.WriteFile(target, []byte(tc.content), 0o644); err != nil {
				t.Fatal(err)
			}
			_, err := Read(hooksDir)
			if err == nil {
				t.Fatalf("expected error containing %q, got nil", tc.wantErr)
			}
			if !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("error = %q, want substring %q", err.Error(), tc.wantErr)
			}
		})
	}
}

func TestSelectedAndMatchers(t *testing.T) {
	if _, err := Selected(nil, surface.ID("bogus"), "Read", "linux"); err == nil || !strings.Contains(err.Error(), "unknown surface") {
		t.Fatalf("Selected(bogus) err = %v, want unknown surface", err)
	}

	all := []Registration{
		{Surface: surface.ClaudeCode, Event: "PreToolUse", Field: "command", Hook: "simple", Matcher: "Read, Write | Edit_1-x"},
		{Surface: surface.ClaudeCode, Event: "PreToolUse", Field: "command", Hook: "regex", Matcher: "^(?:Bash|PowerShell)$"},
		{Surface: surface.ClaudeCode, Event: "PreToolUse", Field: "command", Hook: "star", Matcher: "*"},
		{Surface: surface.ClaudeCode, Event: "PreToolUse", Field: "command", Hook: "empty", Matcher: ""},
		{Surface: surface.ClaudeCode, Event: "SessionStart", Field: "command", Hook: "start", Matcher: "*"},
		{Surface: surface.ClaudeCode, Event: "", Field: "command", Hook: "blank-event", Matcher: "*"},
		{Surface: surface.Antigravity, Event: "PreToolUse", Field: "command", Hook: "agy", Matcher: "*"},
		{Surface: surface.Codex, Event: "PreToolUse", Field: "command", Hook: "codex-unix", Matcher: "^(?:Edit|Write)$"},
		{Surface: surface.Codex, Event: "PreToolUse", Field: "commandWindows", Hook: "codex-win", Matcher: "^Write$"},
		{Surface: surface.Copilot, Event: "preToolUse", Field: "bash", Hook: "cop-omitted", HasMatcher: false},
		{Surface: surface.Copilot, Event: "preToolUse", Field: "bash", Hook: "cop-empty", HasMatcher: true, Matcher: ""},
		{Surface: surface.Copilot, Event: "preToolUse", Field: "bash", Hook: "cop-anchored", HasMatcher: true, Matcher: "Read"},
		{Surface: surface.Copilot, Event: "preToolUse", Field: "powershell", Hook: "cop-win", HasMatcher: true, Matcher: ".*"},
	}

	hooksOf := func(regs []Registration) []string {
		out := make([]string, len(regs))
		for i, r := range regs {
			out[i] = r.Hook
		}
		return out
	}

	cases := []struct {
		name string
		id   surface.ID
		tool string
		goos string
		want []string
	}{
		{"claude simple exact", surface.ClaudeCode, "Edit_1-x", "linux", []string{"simple", "star", "empty"}},
		{"claude simple rejects partial", surface.ClaudeCode, "NotebookRead", "windows", []string{"star", "empty"}},
		{"claude regex matches Bash", surface.ClaudeCode, "Bash", "linux", []string{"regex", "star", "empty"}},
		{"antigravity command on windows", surface.Antigravity, "Read", "windows", []string{"agy"}},
		{"codex unix apply_patch aliases Edit/Write", surface.Codex, "apply_patch", "linux", []string{"codex-unix"}},
		{"codex win apply_patch aliases Write", surface.Codex, "apply_patch", "windows", []string{"codex-win"}},
		{"codex unix non-matching tool", surface.Codex, "Bash", "linux", []string{}},
		{"copilot unix exact anchored + omitted", surface.Copilot, "Read", "linux", []string{"cop-omitted", "cop-anchored"}},
		{"copilot unix anchored rejects substring", surface.Copilot, "NotebookRead", "linux", []string{"cop-omitted"}},
		{"copilot windows selects powershell", surface.Copilot, "Bash", "windows", []string{"cop-win"}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := Selected(all, tc.id, tc.tool, tc.goos)
			if err != nil {
				t.Fatalf("Selected failed: %v", err)
			}
			if !reflect.DeepEqual(hooksOf(got), tc.want) {
				t.Fatalf("hooks = %v, want %v", hooksOf(got), tc.want)
			}
		})
	}

	direct := append(all, Registration{Surface: surface.Copilot, Event: "preToolUse", Field: "exec", Hook: "cop-exec"},
		Registration{Surface: surface.Codex, Event: "PreToolUse", Field: "exec", Hook: "codex-exec"})
	for goos, want := range map[string][]string{
		"linux": {"cop-omitted", "cop-exec"}, "darwin": {"cop-omitted", "cop-exec"}, "windows": {"cop-win", "cop-exec"},
	} {
		got, err := Selected(direct, surface.Copilot, "Bash", goos)
		if err != nil || !reflect.DeepEqual(hooksOf(got), want) {
			t.Errorf("copilot exec on %s = %v, %v; want %v", goos, hooksOf(got), err, want)
		}
	}
	if got, err := Selected(direct, surface.Codex, "Bash", "linux"); err != nil || len(got) != 0 {
		t.Errorf("codex exec = %+v, %v; want none", got, err)
	}

	// Non-Codex apply_patch must not expand to Edit/Write.
	nonCodex := []Registration{{Surface: surface.Antigravity, Event: "PreToolUse", Field: "command", Hook: "edit-only", Matcher: "^Edit$"}}
	got, err := Selected(nonCodex, surface.Antigravity, "apply_patch", "linux")
	if err != nil || len(got) != 0 {
		t.Fatalf("non-Codex apply_patch = %+v, err=%v, want empty", got, err)
	}

	// Invalid regex returns an error from Selected.
	bad := []Registration{{Surface: surface.ClaudeCode, Event: "PreToolUse", Field: "command", Matcher: "[unclosed"}}
	if _, err := Selected(bad, surface.ClaudeCode, "Read", "linux"); err == nil {
		t.Fatal("expected invalid regex error, got nil")
	}
}

func TestSimpleMatcherCharacterBounds(t *testing.T) {
	valid := []string{"a", "z", "A", "Z", "0", "9", "a_z-0,9 | A"}
	for _, s := range valid {
		if !simpleMatcher(s) {
			t.Errorf("simpleMatcher(%q) = false, want true", s)
		}
	}
	// Characters immediately adjacent to ASCII letter/digit ranges and regex metacharacters.
	invalid := []string{"`", "{", "@", "[", "/", ":", ".", "*", "^", "$", "(a)"}
	for _, s := range invalid {
		if simpleMatcher(s) {
			t.Errorf("simpleMatcher(%q) = true, want false", s)
		}
	}
}

func TestHostCommand(t *testing.T) {
	if _, _, err := (Registration{Field: "other", Command: "x"}).HostCommand("linux", "/plugin"); err == nil {
		t.Fatal("expected unknown field error")
	}
	if _, _, err := (Registration{Field: "command", Command: ""}).HostCommand("linux", "/plugin"); err == nil {
		t.Fatal("expected empty command error")
	}

	cmdWithVars := `"${CLAUDE_PLUGIN_ROOT}" "${PLUGIN_ROOT}" "${COPILOT_PLUGIN_ROOT}"`
	cases := []struct {
		name     string
		field    string
		command  string
		goos     string
		wantName string
		wantArgs []string
	}{
		{
			"windows command rewrites env vars",
			"command", cmdWithVars, "windows",
			"cmd.exe", []string{"/d", "/s", "/c", `"%CLAUDE_PLUGIN_ROOT%" "%PLUGIN_ROOT%" "%COPILOT_PLUGIN_ROOT%"`},
		},
		{
			"linux command keeps env vars under sh",
			"command", cmdWithVars, "linux",
			"sh", []string{"-c", cmdWithVars},
		},
		{
			"windows commandWindows does not rewrite vars",
			"commandWindows", cmdWithVars, "windows",
			"powershell.exe", []string{"-NoLogo", "-NoProfile", "-NonInteractive", "-Command", cmdWithVars + "; exit $LASTEXITCODE"},
		},
		{
			"windows commandWindows call operator uses powershell",
			"commandWindows", `& "$env:PLUGIN_ROOT\hooks\run-hook.cmd" codex startup`, "windows",
			"powershell.exe", []string{"-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `& "$env:PLUGIN_ROOT\hooks\run-hook.cmd" codex startup; exit $LASTEXITCODE`},
		},
		{
			"windows commandWindows cmd prefix uses powershell",
			"commandWindows", `cmd /c "%PLUGIN_ROOT%\hooks\run-hook.cmd" codex startup`, "windows",
			"powershell.exe", []string{"-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `cmd /c "%PLUGIN_ROOT%\hooks\run-hook.cmd" codex startup; exit $LASTEXITCODE`},
		},
		{
			"linux commandWindows uses sh",
			"commandWindows", "echo ok", "linux",
			"sh", []string{"-c", "echo ok"},
		},
		{
			"linux bash uses bash",
			"bash", "echo ok", "linux",
			"bash", []string{"-c", "echo ok"},
		},
		{
			"windows bash uses cmd",
			"bash", "echo ok", "windows",
			"cmd.exe", []string{"/d", "/s", "/c", "echo ok"},
		},
		{
			"windows powershell appends LASTEXITCODE",
			"powershell", `& "$env:COPILOT_PLUGIN_ROOT\run-hook.cmd"`, "windows",
			"powershell.exe", []string{"-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `& "$env:COPILOT_PLUGIN_ROOT\run-hook.cmd"; exit $LASTEXITCODE`},
		},
		{
			"linux powershell still uses powershell.exe",
			"powershell", "Write-Host ok", "linux",
			"powershell.exe", []string{"-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "Write-Host ok; exit $LASTEXITCODE"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			name, args, err := (Registration{Field: tc.field, Command: tc.command}).HostCommand(tc.goos, "/plugin")
			if err != nil {
				t.Fatalf("HostCommand failed: %v", err)
			}
			if name != tc.wantName || !reflect.DeepEqual(args, tc.wantArgs) {
				t.Fatalf("HostCommand = (%q, %v), want (%q, %v)", name, args, tc.wantName, tc.wantArgs)
			}
		})
	}
}

// These literals are written out rather than taken from the reader, so an edit
// to an accepted text in the reader fails here.
const (
	claudeStartForm = `echo --% >/dev/null;: ' | out-null
<#'
"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd" claude-code startup
exit
#>
& "$env:CLAUDE_PLUGIN_ROOT\hooks\run-hook.cmd" claude-code startup`
	codexGuardText       = `& "$env:PLUGIN_ROOT\bin\agx.exe" codex pre-tool; if (-not $?) { & "$env:PLUGIN_ROOT\hooks\run-hook.cmd" codex pre-tool; if (-not $?) { exit 2 } }; exit 0`
	codexStartText       = `& "$env:PLUGIN_ROOT\hooks\run-hook.cmd" codex startup`
	antigravityGuardText = `"./bin/agx" antigravity pre-tool || "./hooks/run-hook.cmd" antigravity pre-tool || command printf '{"decision":"deny","reason":"agx: guard unavailable - failing closed"}' || echo {"decision":"deny","reason":"agx: guard unavailable - failing closed"}`
	claudeProgram        = "${CLAUDE_PLUGIN_ROOT}/bin/agx"
	copilotProgram       = "${COPILOT_PLUGIN_ROOT}/bin/agx"
)

// configFiles names each provider's config relative to the hooks directory.
var configFiles = map[surface.ID]string{
	surface.ClaudeCode:  "hooks.claude.json",
	surface.Copilot:     "hooks.copilot.json",
	surface.Codex:       "hooks.codex.json",
	surface.Antigravity: "../hooks.json",
}

// readEntry reads a valid tree whose config for id holds only command, and
// returns what the reader makes of it.
func readEntry(t *testing.T, id surface.ID, event string, command map[string]any) (string, []Registration, error) {
	t.Helper()
	hooksDir := writeValidConfigTree(t)
	rootKey, timeoutKey, entry := "hooks", "timeout", any(nil)
	switch {
	case id == surface.Copilot:
		timeoutKey, entry = "timeoutSec", command
	case id == surface.Antigravity && event == "SessionStart":
		rootKey, entry = "agentics", command
	default:
		if id == surface.Antigravity {
			rootKey = "agentics"
		}
		entry = map[string]any{"hooks": []any{command}}
	}
	command[timeoutKey] = 25
	body, err := json.Marshal(map[string]any{rootKey: map[string]any{event: []any{entry}}})
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(hooksDir, configFiles[id])
	if err := os.WriteFile(path, body, 0o644); err != nil {
		t.Fatal(err)
	}
	all, err := Read(hooksDir)
	var found []Registration
	for _, r := range all {
		if r.Surface == id {
			found = append(found, r)
		}
	}
	return path, found, err
}

func TestReadLaunchForms(t *testing.T) {
	cases := []struct {
		name    string
		id      surface.ID
		event   string
		field   string
		hook    string
		command map[string]any
		program []string
		failure string
	}{
		{"claude guarded", surface.ClaudeCode, "PreToolUse", "command", "pre-tool", map[string]any{"command": claudeProgram, "args": []string{"claude-code", "pre-tool"}, "onFailure": "block"}, []string{"claude-code", "pre-tool"}, "block"},
		{"claude start", surface.ClaudeCode, "SessionStart", "command", "startup", map[string]any{"command": claudeStartForm}, nil, ""},
		{"copilot guarded", surface.Copilot, "preToolUse", "exec", "pre-tool", map[string]any{"exec": copilotProgram, "args": []string{"copilot", "pre-tool"}}, []string{"copilot", "pre-tool"}, ""},
		{"codex guarded", surface.Codex, "PreToolUse", "commandWindows", "pre-tool", map[string]any{"commandWindows": codexGuardText}, nil, ""},
		{"codex start", surface.Codex, "SessionStart", "commandWindows", "startup", map[string]any{"commandWindows": codexStartText}, nil, ""},
		{"antigravity guarded", surface.Antigravity, "PreToolUse", "command", "pre-tool", map[string]any{"command": antigravityGuardText}, nil, ""},
		{"antigravity start", surface.Antigravity, "SessionStart", "command", "startup", map[string]any{"command": `"./hooks/run-hook.cmd" antigravity startup`}, nil, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			literal := tc.command[tc.field]
			_, got, err := readEntry(t, tc.id, tc.event, tc.command)
			if err != nil {
				t.Fatal(err)
			}
			want := []Registration{{Surface: tc.id, Event: tc.event, Field: tc.field, Command: literal.(string), Hook: tc.hook, Args: []string{}, ProgramArgs: tc.program, OnFailure: tc.failure, Timeout: 25 * time.Second}}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("Read = %+v, want %+v", got, want)
			}
		})
	}
	t.Run("words after the hook of a direct program", func(t *testing.T) {
		_, got, err := readEntry(t, surface.ClaudeCode, "PreToolUse", map[string]any{"command": claudeProgram, "args": []string{"claude-code", "pre-tool", "--mode", "a b"}})
		if err != nil || len(got) != 1 || !reflect.DeepEqual(got[0].Args, []string{"--mode", "a b"}) || !reflect.DeepEqual(got[0].ProgramArgs, []string{"claude-code", "pre-tool", "--mode", "a b"}) {
			t.Fatalf("Read = %+v, %v", got, err)
		}
	})
}

func TestReadRejectsLaunchForms(t *testing.T) {
	claudeArgs := []any{"claude-code", "pre-tool"}
	copilotArgs := []any{"copilot", "pre-tool"}
	const copilotBash = `"${COPILOT_PLUGIN_ROOT}/hooks/run-hook.cmd" copilot pre-tool`
	cases := []struct {
		name    string
		id      surface.ID
		command map[string]any
		want    string
	}{
		{"direct wrong provider", surface.ClaudeCode, map[string]any{"command": claudeProgram, "args": []any{"codex", "pre-tool"}}, "targets provider codex, want claude-code"},
		{"direct unknown provider", surface.ClaudeCode, map[string]any{"command": claudeProgram, "args": []any{"cursor", "pre-tool"}}, "names the unknown surface"},
		{"direct missing hook", surface.ClaudeCode, map[string]any{"command": claudeProgram, "args": []any{"claude-code"}}, "names no surface and hook"},
		{"direct empty hook", surface.ClaudeCode, map[string]any{"command": claudeProgram, "args": []any{"claude-code", ""}}, "names no surface and hook"},
		{"direct number in args", surface.ClaudeCode, map[string]any{"command": claudeProgram, "args": []any{"claude-code", "pre-tool", 1}}, "args entry 2 is not a string"},
		{"args not an array", surface.ClaudeCode, map[string]any{"command": claudeProgram, "args": "claude-code pre-tool"}, "args is not an array"},
		{"args null", surface.ClaudeCode, map[string]any{"command": claudeProgram, "args": nil}, "args is not an array"},
		{"args beside shell text", surface.ClaudeCode, map[string]any{"command": claudeStartForm, "args": claudeArgs}, "args without a direct program"},
		{"args beside an unknown program", surface.ClaudeCode, map[string]any{"command": "${CLAUDE_PLUGIN_ROOT}/bin/other", "args": claudeArgs}, "args without a direct program"},
		{"args beside another provider's program", surface.Codex, map[string]any{"command": claudeProgram, "args": []any{"codex", "pre-tool"}}, "args without a direct program"},
		{"claude program without args", surface.ClaudeCode, map[string]any{"command": claudeProgram}, "lacks the quoted"},
		{"exec without args", surface.Copilot, map[string]any{"exec": copilotProgram}, "exec is not the direct program"},
		{"exec of an unknown program", surface.Copilot, map[string]any{"exec": "${COPILOT_PLUGIN_ROOT}/bin/other", "args": copilotArgs}, "args without a direct program"},
		{"exec of a shell text", surface.Copilot, map[string]any{"exec": copilotBash}, "exec is not the direct program"},
		{"exec beside bash", surface.Copilot, map[string]any{"exec": copilotProgram, "args": copilotArgs, "bash": copilotBash}, "direct program beside field bash"},
		{"exec beside powershell", surface.Copilot, map[string]any{"exec": copilotProgram, "args": copilotArgs, "powershell": copilotBash}, "direct program beside field powershell"},
		{"exec beside command", surface.Copilot, map[string]any{"exec": copilotProgram, "args": copilotArgs, "command": copilotBash}, "direct program beside field command"},
		{"onFailure not a string", surface.ClaudeCode, map[string]any{"command": claudeProgram, "args": claudeArgs, "onFailure": true}, "onFailure is not a string"},
		{"guard at another path", surface.Antigravity, map[string]any{"command": strings.Replace(antigravityGuardText, "./bin/agx", "/usr/bin/agx", 1)}, "is not a known launch text"},
		{"only a guard at another path", surface.Antigravity, map[string]any{"command": `"/usr/bin/agx" antigravity pre-tool`}, "is not a known launch text"},
		{"antigravity without deny commands", surface.Antigravity, map[string]any{"command": `"./bin/agx" antigravity pre-tool || "./hooks/run-hook.cmd" antigravity pre-tool`}, "is not a known launch text"},
		{"antigravity with one deny command", surface.Antigravity, map[string]any{"command": antigravityGuardText[:strings.LastIndex(antigravityGuardText, " || ")]}, "is not a known launch text"},
		{"antigravity with a third deny command", surface.Antigravity, map[string]any{"command": antigravityGuardText + " || echo allowed"}, "is not a known launch text"},
		{"antigravity guard alone", surface.Antigravity, map[string]any{"command": `"./bin/agx" antigravity pre-tool`}, "is not a known launch text"},
		{"antigravity fallback to another hook", surface.Antigravity, map[string]any{"command": strings.Replace(antigravityGuardText, "pre-tool", "startup", 1)}, "is not a known launch text"},
		{"codex guard alone", surface.Codex, map[string]any{"commandWindows": `& "$env:PLUGIN_ROOT\bin\agx.exe" codex pre-tool`}, "is not a known launch text"},
		{"codex with another last command", surface.Codex, map[string]any{"commandWindows": codexGuardText + "; other"}, "is not a known launch text"},
		{"another command on the next line", surface.ClaudeCode, map[string]any{"command": "\"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd\" claude-code startup\nother"}, "is not a known launch text"},
		{"hook on the next line", surface.ClaudeCode, map[string]any{"command": "\"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd\" claude-code\nstartup"}, "names no surface and hook"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			event := "PreToolUse"
			if tc.id == surface.Copilot {
				event = "preToolUse"
			}
			path, _, err := readEntry(t, tc.id, event, tc.command)
			if err == nil || !strings.HasPrefix(err.Error(), filepath.Clean(path)) || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("Read error = %v, want %q in %s", err, tc.want, path)
			}
		})
	}
}

func TestHostCommandDirect(t *testing.T) {
	args := []string{"claude-code", "pre-tool"}
	for _, r := range []Registration{
		{Field: "command", Command: claudeProgram, Hook: "pre-tool", Args: []string{}, ProgramArgs: args},
		{Field: "exec", Command: copilotProgram, Hook: "pre-tool", Args: []string{}, ProgramArgs: args},
	} {
		for goos, want := range map[string]string{"windows": "/a b/plugin/bin/agx.exe", "linux": "/a b/plugin/bin/agx", "darwin": "/a b/plugin/bin/agx"} {
			name, got, err := r.HostCommand(goos, "/a b/plugin")
			if err != nil || name != want || !reflect.DeepEqual(got, args) {
				t.Errorf("%s on %s = %q, %q, %v; want %q, %q", r.Field, goos, name, got, err, want, args)
			}
		}
		if name, _, err := r.HostCommand("linux", ""); err == nil || !strings.Contains(err.Error(), "plugin root") {
			t.Errorf("%s without a plugin root = %q, %v", r.Field, name, err)
		}
	}
	if name, _, err := (Registration{Field: "exec", Command: copilotProgram}).HostCommand("linux", "/plugin"); err == nil || !strings.Contains(err.Error(), "no program arguments") {
		t.Errorf("exec without arguments = %q, %v", name, err)
	}
}

func TestHostCommandClaudeStart(t *testing.T) {
	restore := gitBash
	t.Cleanup(func() { gitBash = restore })
	start := Registration{Field: "command", Command: claudeStartForm}
	today := Registration{Field: "command", Command: `"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd" claude-code startup`}
	powershell := []string{"-NoLogo", "-NoProfile", "-NonInteractive", "-Command", claudeStartForm + "; exit $LASTEXITCODE"}
	for _, tc := range []struct {
		name, bash, goos, want string
		r                      Registration
		args                   []string
	}{
		{"git bash", "/git/bin/bash.exe", "windows", "/git/bin/bash.exe", start, []string{"-c", claudeStartForm}},
		{"no git bash", "", "windows", "powershell.exe", start, powershell},
		{"linux", "/git/bin/bash.exe", "linux", "sh", start, []string{"-c", claudeStartForm}},
		{"other text keeps cmd", "/git/bin/bash.exe", "windows", "cmd.exe", today, []string{"/d", "/s", "/c", `"%CLAUDE_PLUGIN_ROOT%/hooks/run-hook.cmd" claude-code startup`}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gitBash = func() string { return tc.bash }
			name, args, err := tc.r.HostCommand(tc.goos, "/plugin")
			if err != nil || name != tc.want || !reflect.DeepEqual(args, tc.args) {
				t.Fatalf("HostCommand = %q, %q, %v; want %q, %q", name, args, err, tc.want, tc.args)
			}
		})
	}
}

func TestFindGitBash(t *testing.T) {
	root := t.TempDir()
	write := func(parts ...string) string {
		path := filepath.Join(append([]string{root}, parts...)...)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, nil, 0o755); err != nil {
			t.Fatal(err)
		}
		return path
	}
	// WSL's launcher comes first on PATH, as the system folder does on Windows.
	system := filepath.Dir(write("Windows", "System32", "bash.exe"))
	write("Windows", "System32", "bash")
	onPath := write("onpath", "Git", "bin", "bash.exe")
	// Windows resolves git to git.exe and other systems to git.
	for _, dir := range []string{"cmd", "mingw64/bin"} {
		write("onpath", "Git", filepath.FromSlash(dir), "git.exe")
		write("onpath", "Git", filepath.FromSlash(dir), "git")
	}
	installed := write("Program Files", "Git", "bin", "bash.exe")
	userInstall := write("Local", "Programs", "Git", "bin", "bash.exe")
	absent := filepath.Join(root, "absent")
	for _, tc := range []struct{ name, gitDir, programFiles, localAppData, want string }{
		{"git cmd folder", filepath.Join(root, "onpath", "Git", "cmd"), absent, absent, onPath},
		{"git mingw folder", filepath.Join(root, "onpath", "Git", "mingw64", "bin"), absent, absent, onPath},
		{"program files", absent, filepath.Join(root, "Program Files"), absent, installed},
		{"user install", absent, absent, filepath.Join(root, "Local"), userInstall},
		{"only the system folder", absent, absent, absent, ""},
		{"unset folders", absent, "", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("PATH", system+string(os.PathListSeparator)+tc.gitDir)
			t.Setenv("ProgramFiles", tc.programFiles)
			t.Setenv("LOCALAPPDATA", tc.localAppData)
			if got := findGitBash(); got != tc.want {
				t.Fatalf("findGitBash = %q, want %q", got, tc.want)
			}
		})
	}
}
