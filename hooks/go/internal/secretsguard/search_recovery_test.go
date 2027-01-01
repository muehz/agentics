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

// PowerShell binds named parameters first, so a named -Pattern leaves the
// positional value for the path even when that value is written ahead of it.
func TestSearchRecoveryNamedPatternBindsFirst(t *testing.T) {
	root := globFixture(t, "marker/.env", "docs/.env", "notes.txt")
	for _, command := range []string{
		"Select-String docs/.env -Pattern needle",
		"Select-String -Pattern needle docs/.env",
		"Select-String docs/.env -Pattern:needle",
		"Select-String -Pattern:needle docs/.env",
		"sls docs/.env -SimpleMatch -Pattern needle",
		"sls -SimpleMatch docs/.env -Pattern needle -CaseSensitive",
		"Select-String docs/.env —Pattern needle",
	} {
		kind, message := run(t, buildEventAt(t, "PowerShell", map[string]any{"command": command}, root), nil)
		if kind != "deny" || !strings.Contains(message, "1 credential file read(s) blocked") ||
			!strings.Contains(message, "docs/.env (dotenv, critical)") || strings.Contains(message, "search text from a file path") {
			t.Errorf("%q: got %s %q", command, kind, message)
		}
	}
	// Each of these leaves the positional value's role unproved.
	for _, command := range []string{
		"Select-String marker/.env -Pattern $dynamic",
		"Select-String marker/.env -Pattern:$dynamic",
		"Select-String marker/.env -Pattern ''",
		"Select-String marker/.env -Pattern",
		"Select-String marker/.env -Pattern -SimpleMatch",
		"Select-String marker/.env -Pattern one -Pattern two",
		"Select-String marker/.env -Pattern needle -Unknown",
		"Select-String marker/.env -Pattern needle -Pa docs/notes.txt",
		"Select-String marker/.env -Pattern needle -Pat:docs/notes.txt",
		"Select-String marker/.env -Pat needle",
		"Select-String marker/.env -- -Pattern needle",
		"Select-String marker/.env -Pattern needle $extra",
		"Select-String marker/.env -SimpleMatch:$flag -Pattern needle",
		"Select-String marker/.env -Pattern needle -Path docs/notes.txt",
		"Select-String -Path docs/notes.txt marker/.env -Pattern needle",
		"Select-String marker/.env -LiteralPath docs/notes.txt -Pattern needle",
		"Select-String marker/.env docs/notes.txt -Pattern needle",
		"Select-String marker/.env",
		"Select-String marker/.env -SimpleMatch",
		"Select-String marker/.env -Path -SimpleMatch -Pattern needle",
		"Select-String docs/notes.txt -Pattern needle marker/.env",
		"Select-String docs/notes.txt -Pattern marker/.env",
		"Select-String -Pattern marker/.env docs/notes.txt",
	} {
		kind, message := run(t, buildEventAt(t, "PowerShell", map[string]any{"command": command}, root), nil)
		if kind != "deny" || strings.Contains(message, "marker") || !strings.Contains(message, "search text from a file path") ||
			!strings.Contains(message, "(dotenv, critical)") {
			t.Errorf("%q: got %s %q", command, kind, message)
		}
	}
}
