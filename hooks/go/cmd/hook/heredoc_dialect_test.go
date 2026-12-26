package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/surface"
)

func TestHeredocCommentProviderCoverage(t *testing.T) {
	for _, surface := range surface.All() {
		for _, tool := range []string{"Bash", "PowerShell"} {
			t.Run(string(surface)+"/"+tool, func(t *testing.T) {
				command := "# cat <<EOF\nFormat-Volume -DriveLetter Z\n# EOF"
				if (surface == "codex" || surface == "antigravity") && tool == "PowerShell" {
					tool, command = "Bash", "pwsh -Command '"+command+"'"
				}
				payload := secretsShellStdin(surface, t.TempDir(), tool, command)
				code, out, diagnostic := invokeWithLegalArgs(t, payload, surface, "command-guardian")
				requireDeny(t, surface, code, out, diagnostic)
				if !strings.Contains(out+diagnostic, "Do not format a volume") {
					t.Fatalf("wrong denial: %s %s", out, diagnostic)
				}
			})
		}
	}
}

func TestHeredocCatTeeDialectsProviderCoverage(t *testing.T) {
	destructive := "rm -" + "rf /"
	gated := "gh pr " + "create"
	cases := []struct{ name, command, want, category string }{
		{"cat tab-stripped destructive", "cat <<-'EOF'\n" + destructive + "\n\tEOF\n", "pass", ""},
		{"cat double-quoted destructive", "cat <<\"EOF\"\n" + destructive + "\nEOF\n", "pass", ""},
		{"cat backslash destructive", "cat <<\\EOF\n" + destructive + "\nEOF\n", "pass", ""},
		{"tee tab-stripped destructive", "tee draft.md <<-'EOF'\n" + destructive + "\n\tEOF\n", "pass", ""},
		{"tee double-quoted destructive", "tee draft.md <<\"EOF\"\n" + destructive + "\nEOF\n", "pass", ""},
		{"tee backslash destructive", "tee draft.md <<\\EOF\n" + destructive + "\nEOF\n", "pass", ""},
		{"cat tab-stripped gated", "cat <<-'EOF'\n" + gated + "\n\tEOF\n", "pass", ""},
		{"cat CRLF", "cat <<'EOF'\r\n" + destructive + "\r\nEOF\r\n", "deny", "destructive_file_ops"},
		{"tee CRLF gated", "tee draft.md <<'EOF'\r\n" + gated + "\r\nEOF\r\n", "deny", "unsafe_publication"},
		{"cat intro CR redirect", "cat <<'EOF' > out.txt\r\n" + destructive + "\nEOF\n", "deny", "destructive_file_ops"},
		{"malformed backslash inside delim", "cat <<E\\OF\n" + destructive + "\nEOF\n", "deny", "destructive_file_ops"},
		{"malformed quote plus backslash delim", "cat <<'E'\\OF\n" + destructive + "\nEOF\n", "deny", "destructive_file_ops"},
		{"malformed ansi-c delim", "cat <<$'EOF'\n" + destructive + "\nEOF\n", "deny", "destructive_file_ops"},
		{"unterminated cat destructive", "cat <<'EOF'\n" + destructive + "\n", "deny", "destructive_file_ops"},
		{"unterminated tee gated", "tee draft.md <<'EOF'\n" + gated + "\n", "deny", "unsafe_publication"},
	}
	for _, tc := range cases {
		for _, surf := range surface.All() {
			t.Run(string(surf)+"/"+tc.name, func(t *testing.T) {
				t.Setenv("COMMAND_GUARD_MODE", "block")
				t.Setenv("COMMAND_GUARD_ALLOWLIST", "")
				logs := filepath.Join(t.TempDir(), "guard-logs")
				t.Setenv("COMMAND_GUARD_LOG_DIR", logs)
				payload := secretsShellStdin(surf, t.TempDir(), "Bash", tc.command)
				code, out, diagnostic := invokeWithLegalArgs(t, payload, surf, "command-guardian")
				if tc.want == "pass" {
					requireDestructiveOutcome(t, surf, "pass", "", "", code, out, diagnostic)
					return
				}
				requireDeny(t, surf, code, out, diagnostic)
				log, _ := os.ReadFile(filepath.Join(logs, "guard.log"))
				if !strings.Contains(out+diagnostic, ": "+tc.category+" - ") && !strings.Contains(string(log), `"category":"`+tc.category+`"`) {
					t.Fatalf("missing %s denial: stdout=%q stderr=%q log=%q", tc.category, out, diagnostic, log)
				}
			})
		}
	}
}
