package commandguard

import (
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

const commitHeredocMarker = "MARKER_BODY_LINE"

// commitHeredocScan builds the combined scan body for a Bash command and
// strips it with the command's own parse, as the guard does.
func commitHeredocScan(t *testing.T, command string) string {
	t.Helper()
	doc, err := encodeCompact(map[string]string{"command": command})
	if err != nil {
		t.Fatal(err)
	}
	invocations := shellwords.Parse(command, shellwords.POSIX).Invocations
	return stripHeredocsFor("Bash "+doc, command, invocations, true)
}

func TestCommitHeredocStrip(t *testing.T) {
	body := commitHeredocMarker + "\n"
	for _, tc := range []struct {
		name, command string
		stripped      bool
	}{
		{"stdin -F -", "git commit -F - <<'EOF'\n" + body + "EOF", true},
		{"stdin --file=-", "git commit --file=- <<'EOF'\n" + body + "EOF", true},
		{"stdin --file -", "git commit --file - <<'EOF'\n" + body + "EOF", true},
		{"stdin after flags", "git commit -s --no-verify -F - <<'EOF'\n" + body + "EOF", true},
		{"stdin after &&", "git add -A && git commit -F - <<'EOF'\n" + body + "EOF", true},
		{"message substitution", "git commit -m \"$(cat <<'EOF'\n" + body + "EOF\n)\"", true},
		{"message= substitution", "git commit --message=\"$(cat <<'EOF'\n" + body + "EOF\n)\"", true},
		{"unquoted delimiter", "git commit -F - <<EOF\n" + body + "EOF", false},
		{"sudo wrapper", "sudo git commit -F - <<'EOF'\n" + body + "EOF", false},
		{"env prefix", "env X=1 git commit -F - <<'EOF'\n" + body + "EOF", false},
		{"bash -c wrapper", "bash -c \"x; git commit -F - <<'EOF'\n" + body + "EOF\n\"", false},
		{"comment before intro", "echo hi # ; git commit -F - <<'EOF'\n" + body + "EOF", false},
		{"text after delimiter", "git commit -F - <<'EOF' | sh\n" + body + "EOF", false},
		{"substitution not closed by )\"", "git commit -m \"$(cat <<'EOF'\n" + body + "EOF\n; true)\"", false},
		{"substitution in command position", "$(cat <<'EOF'\n" + body + "EOF\n)", false},
		{"unterminated stdin body", "git commit -F - <<'EOF'\n" + body, false},
		{"fake intro in echo string beside a real commit", "echo \"a; git commit -F - <<'EOF'\n" + body + "EOF\n\"; git commit -F - <<'X'\nmsg\nX", false},
		{"same-line cat and commit heredocs", "cat <<'A' > p.sh; git commit -F - <<'B'\n" + body + "A\nmsg\nB", false},
		{"hash earlier on the intro line", "x#y; git commit -F - <<'EOF'\n" + body + "EOF", false},
		{"unrelated stdin commit cannot pay for a fake intro", "git commit -F -; echo \"x; git commit -F - <<'EOF'\n\"; " + body + "EOF", false},
		{"stdin commit from a file cannot pay for a fake intro", "git commit -F - < m.txt; x=\"\ngit commit -F - <<'EOF'\n\"; " + body + "EOF", false},
		{"delimiter must match the real commit's heredoc", "git commit -F - <<'A'\nmsg\nA\necho \"x; git commit -F - <<'EOF'\n\"; " + body + "EOF", false},
		{"literal backslash-n in the message still strips", "git commit -F - <<'EOF'\n" + commitHeredocMarker + "a\\nb\nEOF", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := commitHeredocScan(t, tc.command)
			if present := strings.Contains(got, commitHeredocMarker); present == tc.stripped {
				t.Fatalf("stripped=%v, want %v: %q", !present, tc.stripped, got)
			}
		})
	}
}

// TestGhRulesKeepCatBodyBesideCommitHeredoc: a command holding both an
// eligible commit heredoc and a cat/tee heredoc must let the gh rules keep
// seeing the cat/tee body — text a cat/tee heredoc writes to a file can be
// executed later in the same command (bash p.sh) — while the commit message
// body is still safe to strip. The full bank strip (catTee=true) removes
// both bodies; the gh-only strip (catTee=false) removes only the commit body.
func TestGhRulesKeepCatBodyBesideCommitHeredoc(t *testing.T) {
	const commitMarker = "COMMIT_MARKER"
	gatedVerb := "gh pr " + "create"
	command := "git commit -F - <<'A'\n" + commitMarker + "\nA\n" +
		"cat > p.sh <<'B'\n" + gatedVerb + "\nB\n" +
		"bash p.sh"

	doc, err := encodeCompact(map[string]string{"command": command})
	if err != nil {
		t.Fatal(err)
	}
	combined := "Bash " + doc
	invocations := shellwords.Parse(command, shellwords.POSIX).Invocations

	ghOnly := stripHeredocsFor(combined, command, invocations, false)
	if !strings.Contains(ghOnly, gatedVerb) {
		t.Fatalf("gh-only strip removed the cat/tee body: %q", ghOnly)
	}
	if strings.Contains(ghOnly, commitMarker) {
		t.Fatalf("gh-only strip kept the commit body: %q", ghOnly)
	}

	full := stripHeredocsFor(combined, command, invocations, true)
	if strings.Contains(full, gatedVerb) {
		t.Fatalf("full strip kept the cat/tee body: %q", full)
	}
	if strings.Contains(full, commitMarker) {
		t.Fatalf("full strip kept the commit body: %q", full)
	}

	// bash p.sh is itself an uninspectable wrapper, so command_parse_limit
	// also fires and names the deny reason (it is reported first); the
	// diagnostic table is what proves the gh rule independently caught the
	// gated verb the cat/tee body carries.
	outcome, diag, _ := runGo(t, tableCase{command: command})
	if outcome.Kind() != "deny" {
		t.Fatalf("kind = %s, want deny (%s)", outcome.Kind(), outcome.Payload())
	}
	if !strings.Contains(diag, "unsafe_publication") {
		t.Fatalf("diagnostic table lacks the unsafe_publication finding:\n%s", diag)
	}
}

func TestGhCommandFromStrippedFailsClosed(t *testing.T) {
	const fallback = "original command"
	for _, tc := range []struct{ name, body, want string }{
		{"decodes the command", `Bash {"command":"git commit -F - <<'EOF'\nEOF"}`, "git commit -F - <<'EOF'\nEOF"},
		{"wrong tool prefix", `Shell {"command":"x"}`, fallback},
		{"not JSON", `Bash {"command":"x"`, fallback},
		{"extra key", `Bash {"command":"x","other":"y"}`, fallback},
		{"non-string command", `Bash {"command":1}`, fallback},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := ghCommandFromStripped("Bash", tc.body, fallback); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

// TestQuotedFakeHeredocIntroDenies is the #651 regression: a heredoc intro
// that only appears inside a quoted shell string (x="...") must never be
// treated as real — neither to be "paid for" by an unrelated real commit
// heredoc, nor to open a cat/tee exemption on its own — because the line it
// sits on never provably starts as executable shell text. Before the fix,
// stripHeredocsFor split the JSON-encoded scan text on the literal \n escape
// with no quote tracking at all, so the fake intro line matched the same
// text-only rules as a real one and its "body" (which holds the destructive
// command) was stripped out of the scan.
func TestQuotedFakeHeredocIntroDenies(t *testing.T) {
	destructive := "rm -" + "rf /"
	for _, tc := range []struct{ name, command string }{
		{
			"commit paid by a real commit",
			"git commit -F - <<'EOF'\nmsg\nEOF\nx=\"\ngit commit -F - <<'EOF'\n\"\n" + destructive + "\nEOF\n",
		},
		{
			"cat",
			"x=\"\ncat <<'EOF'\n\"\n" + destructive + "\nEOF\n",
		},
		{
			"tee",
			"x=\"\ntee note <<'EOF'\n\"\n" + destructive + "\nEOF\n",
		},
		{
			"cat unquoted delimiter",
			"x=\"\ncat <<EOF\n\"\n" + destructive + "\nEOF\n",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := commitHeredocScan(t, tc.command); !strings.Contains(got, "rm -") {
				t.Fatalf("strip removed the destructive line: %q", got)
			}

			c := tableCase{tool: "Bash", command: tc.command, want: "deny"}
			assertCaseSemantics(t, c, recordCase(t, c))
		})
	}
}

func TestCommitHeredocSafeGlobalsPass(t *testing.T) {
	gated := "gh pr " + "create"
	body := commitHeredocMarker + "\nit's fine\n" + gated + "\n"
	for _, tc := range []struct{ name, command string }{
		{"-C repo", "git -C repo commit -F - <<'EOF'\n" + body + "EOF\n"},
		{"-C quoted path", `git -C "my repo" commit -F - <<'EOF'` + "\n" + body + "EOF\n"},
		{"--no-pager tab-stripped", "git --no-pager commit -F - <<-'EOF'\n" + body + "\tEOF\n"},
		{"-P", "git -P commit -F - <<'EOF'\n" + body + "EOF\n"},
		{"--git-dir", "git --git-dir .git commit -F - <<'EOF'\n" + body + "EOF\n"},
		{"--work-tree", "git --work-tree . commit -F - <<'EOF'\n" + body + "EOF\n"},
		{"--namespace", "git --namespace ns commit -F - <<'EOF'\n" + body + "EOF\n"},
		{"-C substitution single-quoted", "git -C repo commit -m \"$(cat <<'EOF'\n" + body + "EOF\n)\""},
		{"-C substitution tab-stripped", "git -C repo commit -m \"$(cat <<-'EOF'\n" + body + "\tEOF\n)\""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := commitHeredocScan(t, tc.command); strings.Contains(got, commitHeredocMarker) {
				t.Fatalf("safe commit heredoc was not stripped: %q", got)
			}
			assertGhOutcome(t, "Bash", tc.command, "pass", "")
		})
	}
}

func TestCommitHeredocRejectedFormsDeny(t *testing.T) {
	gated := "gh pr " + "create"
	destructive := "rm -" + "rf /"
	for _, tc := range []struct{ name, command, category string }{
		{"-c config override", "git -c user.name=a commit -F - <<'EOF'\n" + commitHeredocMarker + "\n" + gated + "\nEOF\n", "unsafe_publication"},
		{"--config-env override", "git --config-env k=v commit -F - <<'EOF'\n" + commitHeredocMarker + "\n" + gated + "\nEOF\n", "unsafe_publication"},
		{"dynamic -C var", "git -C \"$REPO\" commit -F - <<'EOF'\n" + commitHeredocMarker + "\n" + gated + "\nEOF\n", "unsafe_publication"},
		{"dynamic -C subst", "git -C \"$(pwd)\" commit -F - <<'EOF'\n" + commitHeredocMarker + "\n" + gated + "\nEOF\n", "unsafe_publication"},
		{"-t consumes -F", "git commit -t -F - <<'EOF'\n" + commitHeredocMarker + "\n" + gated + "\nEOF\n", "unsafe_publication"},
		{"-- precedes -F -", "git commit -- -F - <<'EOF'\n" + commitHeredocMarker + "\n" + gated + "\nEOF\n", "unsafe_publication"},
		{"CRLF commit heredoc", "git commit -F - <<'EOF'\r\n" + commitHeredocMarker + "\r\n" + gated + "\r\nEOF\r\n", "unsafe_publication"},
		{"plain credit cannot pay for tab-stripped fake intro", "git commit -F - <<'EOF'\nmsg\nEOF\necho \"x; git commit -F - <<-'EOF'\n\"; " + commitHeredocMarker + "\n" + destructive + "\n\tEOF\n", "destructive_file_ops"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := commitHeredocScan(t, tc.command); !strings.Contains(got, commitHeredocMarker) {
				t.Fatalf("unsafe commit heredoc was stripped: %q", got)
			}
			assertGhOutcome(t, "Bash", tc.command, "deny", tc.category)
		})
	}
	t.Run("EOF quote suffix does not close early", func(t *testing.T) {
		for _, tc := range []struct{ name, closingLine, category string }{
			{"unclosed quote", `EOF"foo`, "command_parse_limit"},
			{"balanced quote", `EOF"foo"`, "destructive_file_ops"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				command := "git commit -F - <<'EOF'\n" + commitHeredocMarker + "\n" + tc.closingLine + "\n" + destructive
				// Feed an unescaped quote after EOF on a non-final JSON segment to pin
				// that only the closing quote on the final segment can terminate a body.
				text := "Bash {\"command\":\"git commit -F - <<'EOF'\\n" + commitHeredocMarker + "\\n" + tc.closingLine + "\\n" + destructive + "\"}"
				invocations := shellwords.Parse(command, shellwords.POSIX).Invocations
				if got := stripHeredocsFor(text, command, invocations, true); !strings.Contains(got, commitHeredocMarker) {
					t.Fatalf("early quote-suffix terminator stripped body: %q", got)
				}
				assertGhOutcome(t, "Bash", command, "deny", tc.category)
			})
		}
	})

	t.Run("abbreviated flags, nested child, and unclosed substitution keep body scanned", func(t *testing.T) {
		for _, tc := range []struct {
			name     string
			command  string
			category string
		}{
			{"abbreviated --fil=- is not eligible", "git commit --fil=- <<'EOF'\n" + commitHeredocMarker + "\n" + gated + "\nEOF\n", "unsafe_publication"},
			{"abbreviated --mes substitution is not eligible", "git commit --mes \"$(cat <<'EOF'\n" + commitHeredocMarker + "\n" + gated + "\nEOF\n)\"", "unsafe_publication"},
			{"unterminated substitution at final segment without )\" is not stripped", "git commit -m \"$(cat <<'EOF'\n" + commitHeredocMarker + "\n" + gated + "\nEOF", "command_parse_limit"},
			{"unterminated commit stdin heredoc is not stripped", "git commit -F - <<'EOF'\n" + commitHeredocMarker + "\n" + gated, "unsafe_publication"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				if got := commitHeredocScan(t, tc.command); !strings.Contains(got, commitHeredocMarker) {
					t.Fatalf("ineligible commit heredoc was stripped: %q", got)
				}
				assertGhOutcome(t, "Bash", tc.command, "deny", tc.category)
			})
		}

		// A child invocation with Parent == 0 must not earn commit heredoc eligibility.
		child := shellwords.Invocation{
			Dialect:     shellwords.POSIX,
			Inspectable: true,
			Complete:    true,
			Parent:      0,
			Words:       literalWordsForTest("git", "commit", "-F", "-"),
			Raw:         "git commit -F - <<'EOF'",
		}
		if got := eligibleCommitHeredocs([]shellwords.Invocation{child}, nil); len(got) != 0 {
			t.Fatalf("Parent==0 commit invocation unexpectedly earned eligibility: %+v", got)
		}
	})
}
