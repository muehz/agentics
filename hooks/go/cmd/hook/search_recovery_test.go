package main

import (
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
