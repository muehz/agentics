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
