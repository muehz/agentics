package secretsguard

import (
	"strings"
	"testing"
)

func TestSearchRecoveryFileOptionProof(t *testing.T) {
	root := globFixture(t, "marker/.env", "docs/.env", "notes.txt")
	for _, command := range []string{
		"grep --unknown -f marker/.env notes.txt",
		"grep --unknown -nfmarker/.env notes.txt",
		"grep --unknown --file=marker/.env notes.txt",
		"grep --unknown -nf marker/.e[n]v notes.txt",
		"rg --no-config --unknown --pre marker/.env notes.txt",
		"rg --no-config --unknown --pre=marker/.env notes.txt",
		"rg --no-config --unknown --ignore-file marker/.env notes.txt",
		"rg -nf marker/.env notes.txt",
		"rg --file=marker/.env notes.txt",
	} {
		kind, msg := run(t, buildEventAt(t, "Bash", map[string]any{"command": command}, root), map[string]string{"RIPGREP_CONFIG_PATH": "config.txt"})
		if kind != "deny" || strings.Contains(msg, "marker") || !strings.Contains(msg, "search text from a file path") ||
			!strings.Contains(msg, "(dotenv, critical)") {
			t.Errorf("%s: got %s %q", command, kind, msg)
		}
	}
	for _, command := range []string{
		"grep -n -f docs/.env --unknown notes.txt",
		"grep -nf docs/.env --unknown notes.txt",
		"grep --file=docs/.env --unknown notes.txt",
		"rg --no-config -nf docs/.env --unknown notes.txt",
		"rg --no-config --pre docs/.env --unknown notes.txt",
		"rg --no-config --pre=docs/.env --unknown notes.txt",
	} {
		kind, msg := run(t, buildEventAt(t, "Bash", map[string]any{"command": command}, root), map[string]string{"RIPGREP_CONFIG_PATH": "config.txt"})
		if kind != "deny" || !strings.Contains(msg, "docs/.env (dotenv, critical)") || strings.Contains(msg, "search text from a file path") {
			t.Errorf("%s: got %s %q", command, kind, msg)
		}
	}
}

// A read status follows the operand that produced the finding. Another command
// can spell the same text and still read nothing.
func TestSearchRecoveryReadStatusFollowsTheFinding(t *testing.T) {
	root := globFixture(t, "marker/.env", "notes.txt")
	const (
		search    = "Select-String -Pattern 'marker/.e[n]v' -Path notes.txt"
		unmatched = "Get-Content -LiteralPath 'marker/.e[n]v'"
	)
	for _, command := range []string{search + "; " + unmatched, unmatched + "; " + search} {
		kind, message := run(t, buildEventAt(t, "PowerShell", map[string]any{"command": command}, root), nil)
		if kind != "deny" || strings.Contains(message, "marker") || !strings.Contains(message, "search text from a file path") ||
			!strings.Contains(message, "possible credential path (dotenv, critical)") || strings.Contains(message, "credential file read(s) blocked") {
			t.Errorf("%q: got %s %q", command, kind, message)
		}
	}
	for _, tc := range []struct{ search, read, shown string }{
		// The same operand twice is inspected once.
		{search, "Get-Content 'marker/.e[n]v'", "marker/.e[n]v"},
		// A literal read and a wildcard search operand are inspected separately.
		{"Select-String -Pattern marker/.env -Path notes.txt", "Get-Content -LiteralPath marker/.env", "marker/.env"},
	} {
		for _, command := range []string{tc.search + "; " + tc.read, tc.read + "; " + tc.search} {
			kind, message := run(t, buildEventAt(t, "PowerShell", map[string]any{"command": command}, root), nil)
			if kind != "deny" || !strings.Contains(message, "1 credential file read(s) blocked") ||
				!strings.Contains(message, tc.shown+" (dotenv, critical)") || strings.Contains(message, "search text from a file path") {
				t.Errorf("%q: got %s %q", command, kind, message)
			}
		}
	}
}
