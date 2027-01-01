package hooks_test

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/checkrun"
	"github.com/muehz/agentics/hooks/go/internal/hosttest"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

func TestFlowCommands(t *testing.T) {
	hosttest.ScrubGuardEnv(t)
	hosttest.IsolateHome(t)
	root := hosttest.Checkout(t)
	all, err := hosttest.Registrations(filepath.Join(root, "hooks"))
	if err != nil {
		t.Fatal(err)
	}

	// Check the published command forms once, then send concrete operands through each host's pre-tool registration.
	type check struct{ command, reason string }
	var commands []check
	operands := strings.NewReplacer("<tool>", "update_plan", "<task-id>", "task-1", "<work-folder>", "docs/specs/2026-12/feature-export")
	for _, example := range []struct{ file, form string }{
		{"gate/SKILL.md", "agx flow"},
		{"intent/SKILL.md", "agx flow enter intent <work-folder>"},
		{"spec/SKILL.md", "agx flow approve spec"},
		{"decompose/SKILL.md", "agx flow approve plan"},
		{"execute/SKILL.md", "agx flow enter execute --for <tool>"},
		{"execute/SKILL.md", "agx flow done <task-id> --for <tool>"},
		{"execute/SKILL.md", "agx flow done <task-id> --undo --for <tool>"},
		{"gate/SKILL.md", "agx flow enter gate"},
		{"execute/references/flow.md", "agx flow close --discard"},
	} {
		md, err := os.ReadFile(filepath.Join(root, "skills", example.file))
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(md), "`"+example.form+"`") {
			t.Fatalf("%s lacks %q", example.file, example.form)
		}
		commands = append(commands, check{operands.Replace(example.form), ""})
	}
	// Dynamic command names are opaque to the parser. A literal command with arguments is inspected separately.
	commands = append(commands, []check{
		{"agx flow enter execute; $(id)", "command_parse_limit"},
		{"agx flow approve spec; `id`", "command_parse_limit"},
		{"agx flow done task-1; rm -rf /", "destructive_file_ops"},
		{"agx flow enter execute; $command", "command_parse_limit"},
		{"$cells = @('flow', 'enter', 'execute')", "command_parse_limit"},
	}...)
	cwd := t.TempDir()
	for _, provider := range []surface.ID{surface.ClaudeCode, surface.Copilot, surface.Codex, surface.Antigravity} {
		for _, platform := range []string{"linux", "windows"} {
			t.Run(string(provider)+"/"+platform, func(t *testing.T) {
				selected, err := hosttest.Selected(all, provider, hosttest.NativeTool(provider, "Bash"), platform)
				if err != nil || len(selected) != 1 || selected[0].Hook != "pre-tool" {
					t.Fatalf("expected one pre-tool registration, got %v, err=%v", selected, err)
				}
				reg := selected[0]
				for _, example := range commands {
					payload := hosttest.Stdin(reg.Surface, hosttest.Call{Tool: "Bash", Cwd: cwd, Input: map[string]any{"command": example.command}})
					got, ok := checkrun.Answer(checkrun.Production(), reg.Surface, reg.Hook, reg.Args, bytes.NewReader(payload))
					verdict := hosttest.Read(reg.Surface, got.Exit, got.Stdout, got.Stderr)
					want := hosttest.Allow
					if example.reason != "" {
						want = hosttest.Deny
					}
					if !ok || verdict.Decision != want || (example.reason != "" && !strings.Contains(verdict.Reason, ": "+example.reason+" - ")) {
						t.Errorf("command %q: want %v (%s), got handled=%v verdict=%+v", example.command, want, example.reason, ok, verdict)
					}
				}
			})
		}
	}
}
