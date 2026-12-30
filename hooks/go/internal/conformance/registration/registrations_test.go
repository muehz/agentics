package registration

import (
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
            "commandWindows": "cmd /c \"%PLUGIN_ROOT%\\hooks\\run-hook.cmd\" codex pre-tool",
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
	if _, _, err := (Registration{Field: "other", Command: "x"}).HostCommand("linux"); err == nil {
		t.Fatal("expected unknown field error")
	}
	if _, _, err := (Registration{Field: "command", Command: ""}).HostCommand("linux"); err == nil {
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
			"cmd.exe", []string{"/d", "/s", "/c", cmdWithVars},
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
			name, args, err := (Registration{Field: tc.field, Command: tc.command}).HostCommand(tc.goos)
			if err != nil {
				t.Fatalf("HostCommand failed: %v", err)
			}
			if name != tc.wantName || !reflect.DeepEqual(args, tc.wantArgs) {
				t.Fatalf("HostCommand = (%q, %v), want (%q, %v)", name, args, tc.wantName, tc.wantArgs)
			}
		})
	}
}
