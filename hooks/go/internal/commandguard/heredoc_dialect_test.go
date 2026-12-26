package commandguard

import (
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

func TestHeredocCommentCannotHideCommand(t *testing.T) {
	for _, tool := range []string{"Bash", "PowerShell", "mcp__shell__PowerShell"} {
		for _, prefix := range []string{"# cat <<EOF", "echo safe # tee <<'EOF'"} {
			t.Run(tool+"/"+prefix, func(t *testing.T) {
				tc := tableCase{tool: tool, command: prefix + "\nFormat-Volume -DriveLetter Z\n# EOF", want: "deny"}
				got := recordCase(t, tc)
				assertCaseSemantics(t, tc, got)
				if !strings.Contains(got.Outcome.Payload(), "Do not format a volume") {
					t.Fatalf("wrong denial: %s", got.Outcome)
				}
			})
		}
	}
}

func TestHeredocExemptionRequiresBash(t *testing.T) {
	for _, tool := range []string{"Bash", "PowerShell", "mcp__shell__PowerShell"} {
		t.Run(tool, func(t *testing.T) {
			want := "deny"
			if tool == "Bash" {
				want = "pass"
			}
			tc := tableCase{tool: tool, command: "cat <<'EOF'\nFormat-Volume -DriveLetter Z\nEOF", want: want}
			assertCaseSemantics(t, tc, recordCase(t, tc))
		})
	}
}

func TestHeredocCatTeeDialectsAndFailClosed(t *testing.T) {
	destructive := "rm -" + "rf /"
	gated := "gh pr " + "create"
	for _, tc := range []struct{ name, command, marker string }{
		{"cat tab-stripped destructive", "cat <<-'EOF'\n" + destructive + "\n\tEOF\n", destructive},
		{"cat double-quoted destructive", "cat <<\"EOF\"\n" + destructive + "\nEOF\n", destructive},
		{"cat backslash destructive", "cat <<\\EOF\n" + destructive + "\nEOF\n", destructive},
		{"tee tab-stripped destructive", "tee draft.md <<-'EOF'\n" + destructive + "\n\tEOF\n", destructive},
		{"tee double-quoted destructive", "tee draft.md <<\"EOF\"\n" + destructive + "\nEOF\n", destructive},
		{"tee backslash destructive", "tee draft.md <<\\EOF\n" + destructive + "\nEOF\n", destructive},
		{"cat tab-stripped gated", "cat <<-'EOF'\n" + gated + "\n\tEOF\n", gated},
		{"tee double-quoted gated", "tee draft.md <<\"EOF\"\n" + gated + "\nEOF\n", gated},
		{"cat backslash gated", "cat <<\\EOF\n" + gated + "\nEOF\n", gated},
	} {
		t.Run("pass/"+tc.name, func(t *testing.T) {
			doc, err := encodeCompact(map[string]string{"command": tc.command})
			if err != nil {
				t.Fatal(err)
			}
			invocations := shellwords.Parse(tc.command, shellwords.POSIX).Invocations
			if got := stripHeredocsFor("Bash "+doc, tc.command, invocations, true); strings.Contains(got, tc.marker) {
				t.Fatalf("clean heredoc body was not stripped: %q", got)
			}
			assertGhOutcome(t, "Bash", tc.command, "pass", "")
		})
	}
	for _, tc := range []struct{ name, command, marker, category string }{
		{"cat CRLF", "cat <<'EOF'\r\n" + destructive + "\r\nEOF\r\n", destructive, "destructive_file_ops"},
		{"tee CRLF gated", "tee draft.md <<'EOF'\r\n" + gated + "\r\nEOF\r\n", gated, "unsafe_publication"},
		{"cat intro CR redirect", "cat <<'EOF' > out.txt\r\n" + destructive + "\nEOF\n", destructive, "destructive_file_ops"},
		{"tee intro CR gated", "tee draft.md <<'EOF'\r\n" + gated + "\nEOF\n", gated, "unsafe_publication"},
		{"malformed backslash inside delim", "cat <<E\\OF\n" + destructive + "\nEOF\n", destructive, "destructive_file_ops"},
		{"malformed quote plus backslash delim", "cat <<'E'\\OF\n" + destructive + "\nEOF\n", destructive, "destructive_file_ops"},
		{"malformed ansi-c delim", "cat <<$'EOF'\n" + destructive + "\nEOF\n", destructive, "destructive_file_ops"},
		{"unterminated cat destructive", "cat <<'EOF'\n" + destructive + "\n", destructive, "destructive_file_ops"},
		{"unterminated tee gated", "tee draft.md <<'EOF'\n" + gated + "\n", gated, "unsafe_publication"},
	} {
		t.Run("deny/"+tc.name, func(t *testing.T) {
			doc, err := encodeCompact(map[string]string{"command": tc.command})
			if err != nil {
				t.Fatal(err)
			}
			invocations := shellwords.Parse(tc.command, shellwords.POSIX).Invocations
			if got := stripHeredocsFor("Bash "+doc, tc.command, invocations, true); !strings.Contains(got, tc.marker) {
				t.Fatalf("unsafe heredoc body was stripped: %q", got)
			}
			assertGhOutcome(t, "Bash", tc.command, "deny", tc.category)
		})
	}
}
