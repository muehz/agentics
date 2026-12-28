package hooks_test

import (
	"bytes"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/checkrun"
	"github.com/muehz/agentics/hooks/go/internal/hosttest"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

func TestCodexFlowLogging(t *testing.T) {
	hosttest.ScrubGuardEnv(t)
	hosttest.IsolateHome(t)
	root := hosttest.Checkout(t)
	all, err := hosttest.Registrations(filepath.Join(root, "hooks"))
	if err != nil {
		t.Fatal(err)
	}
	fences := regexp.MustCompile("(?ms)^```(bash|powershell)\n(.*?)^```$")
	for _, example := range []struct{ phase, event, file string }{
		{"intent", "waive", "capture-procedures"},
		{"spec", "approve", "draft-writing"},
		{"decompose", "challenge", "save-and-stage"},
		{"execute", "enter", "run-template"},
		{"gate", "branch", "branch/propose-and-execute"},
	} {
		md, err := os.ReadFile(filepath.Join(root, "skills", example.phase, "references", example.file+".md"))
		if err != nil {
			t.Fatal(err)
		}
		blocks := fences.FindAllStringSubmatch(strings.ReplaceAll(string(md), "\r\n", "\n"), -1)
		for _, shell := range []struct{ language, platform, prefix string }{
			{"bash", "linux", "agx flow log " + example.phase + " " + example.event + " "},
			{"powershell", "windows", "$cells = @('flow', 'log', '" + example.phase + "', '" + example.event + "',"},
		} {
			t.Run(example.phase+"/"+shell.language, func(t *testing.T) {
				var command string
				for _, block := range blocks {
					if block[1] == shell.language && strings.HasPrefix(block[2], shell.prefix) {
						command = block[2]
						break
					}
				}
				if command == "" {
					t.Fatalf("missing fenced example starting with %q", shell.prefix)
				}
				// Codex reports pwsh as Bash even on Windows.
				selected, err := hosttest.Selected(all, surface.Codex, hosttest.NativeTool(surface.Codex, "Bash"), shell.platform)
				if err != nil || len(selected) != 1 || selected[0].Hook != "pre-tool" {
					t.Fatalf("expected one Codex pre-tool registration, got %v, err=%v", selected, err)
				}
				reg := selected[0]
				payload := hosttest.Stdin(reg.Surface, hosttest.Call{
					Tool: "Bash", Cwd: t.TempDir(), Input: map[string]any{"command": command},
				})
				got, ok := checkrun.Answer(checkrun.Production(), reg.Surface, reg.Hook, reg.Args, bytes.NewReader(payload))
				verdict := hosttest.Read(reg.Surface, got.Exit, got.Stdout, got.Stderr)
				// The PowerShell assignment starts with $cells in Bash command position.
				want := hosttest.Allow
				if shell.language == "powershell" {
					want = hosttest.Deny
				}
				if !ok || verdict.Decision != want || (want == hosttest.Deny && !strings.Contains(verdict.Reason, "command_parse_limit")) {
					t.Fatalf("want %v (command_parse_limit for a denial), got handled=%v verdict=%+v", want, ok, verdict)
				}
			})
		}
	}
}
