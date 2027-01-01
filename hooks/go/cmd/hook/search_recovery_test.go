package main

import (
	"path/filepath"
	"strings"
	"testing"
)

// A dynamic flag may consume the next option as its value. It cannot change
// an earlier pattern-file operand or hide an independent protected read.
func TestSearchRecoveryBindingOrder(t *testing.T) {
	pinScriptGuardEnv(t)
	root := t.TempDir()
	writeScript(t, root, "notes.txt", "needle\n")
	const (
		start     = `filter=--exclude; grep `
		uncertain = `"$filter" -nf ` + canary + "/.env notes.txt"
		known     = "-nf docs/.env "
	)
	for _, id := range scriptSurfaces {
		for _, tc := range []struct {
			name, args          string
			possible, confirmed bool
		}{
			{"option after dynamic", uncertain, true, false},
			{"option before dynamic", known + `"$filter" notes.txt`, false, true},
			{"both", known + uncertain, true, true},
		} {
			t.Run(string(id)+"/"+tc.name, func(t *testing.T) {
				code, out, diag := invokeWithLegalArgs(t, scriptStdin(id, root, start+tc.args), id, pg)
				reason := requireDeny(t, id, code, out, diag)
				if strings.Contains(out+diag, canary) || !strings.Contains(reason, "(dotenv, critical)") ||
					strings.Contains(reason, "search text from a file path") != tc.possible ||
					strings.Contains(reason, "docs/.env (dotenv, critical)") != tc.confirmed {
					t.Errorf("incorrect binding order: %q", reason)
				}
			})
		}
		code, out, diag := invokeWithLegalArgs(t, scriptStdin(id, root, "grep --exclude=-nf -e "+canary+"/.env notes.txt"), id, pg)
		requireSilent(t, id, code, out, diag)
		code, out, diag = invokeWithLegalArgs(t, scriptStdin(id, root, "grep --exclude=-nf -e needle docs/.env"), id, pg)
		requireOutcome(t, id, "deny", "docs/.env (dotenv, critical)", code, out, diag)
	}
}

// A script read that confirms a typed search operand is still script content,
// so the message names the script line in either order.
func TestSearchRecoveryScriptReadKeepsItsLine(t *testing.T) {
	pinScriptGuardEnv(t)
	root := t.TempDir()
	writeScript(t, root, "notes.txt", "needle\n")
	writeScript(t, root, "read.sh", "#!/bin/sh\ncat "+canary+"/.env\n")
	const (
		search = "grep --unknown " + canary + "/.env notes.txt"
		read   = "bash ./read.sh"
	)
	location := "script content redacted (" + filepath.Join(root, "read.sh") + ":2)"
	for _, id := range scriptSurfaces {
		for _, command := range []string{search + "; " + read, read + "; " + search} {
			code, out, diag := invokeWithLegalArgs(t, scriptStdin(id, root, command), id, pg)
			reason := requireDeny(t, id, code, out, diag)
			if strings.Contains(out+diag, canary) || !strings.Contains(reason, "1 credential file read(s) blocked") ||
				!strings.Contains(reason, location+" (dotenv, critical)") || strings.Contains(reason, "search text from a file path") {
				t.Errorf("%s %q: got %q", id, command, reason)
			}
		}
	}
}
