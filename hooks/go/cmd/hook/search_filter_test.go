package main

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hosttest"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

func TestGroupedSearchFilterRoles(t *testing.T) {
	pinScriptGuardEnv(t)
	root := t.TempDir()
	writeScript(t, root, "notes.txt", "needle\n")
	const (
		rg     = "rg --no-config "
		filter = "--glob=" + canary + "/.env "
		file   = "--file=docs/.env "
	)
	for _, id := range scriptSurfaces {
		for _, tc := range []struct {
			name, tool, command string
			possible, confirmed bool
		}{
			{"filter", "PowerShell", rg + filter + "needle --unknown", true, false},
			{"separate filter", "PowerShell", rg + "--glob " + canary + "/.env needle --unknown", true, false},
			{"filter then file", "PowerShell", rg + filter + file + "notes.txt --unknown", true, true},
			{"file then filter", "PowerShell", rg + file + filter + "notes.txt --unknown", true, true},
			{"file", "PowerShell", rg + file + "notes.txt --unknown", false, true},
			{"exempt filter and file", "PowerShell", rg + filter + file + "notes.txt", false, true},
			{"PowerShell wrapper", "Bash", "pwsh -Command '" + rg + filter + file + "notes.txt'", true, true},
			{"POSIX filter", "Bash", rg + filter + "needle notes.txt", true, false},
			{"POSIX separate filter", "Bash", rg + "--glob " + canary + "/.env needle notes.txt", true, false},
			{"POSIX include", "Bash", "grep --include=" + canary + "/.env needle notes.txt", true, false},
			{"POSIX separate include", "Bash", "grep --include " + canary + "/.env needle notes.txt", true, false},
			{"POSIX ignore file", "Bash", rg + "--ignore-file=docs/.env needle notes.txt", false, true},
			{"POSIX exclude file", "Bash", "grep --exclude-from docs/.env needle notes.txt", false, true},
			{"POSIX filter and file", "Bash", rg + filter + file + "notes.txt --unknown", true, true},
			{"POSIX filter and literal file", "Bash", "grep --exclude=" + canary + "/.env --exclude-from=docs/.env needle --unknown", true, true},
		} {
			t.Run(string(id)+"/"+tc.name, func(t *testing.T) {
				// The two Bash-only host names also get a real wrapped
				// PowerShell invocation in the wrapper row.
				native := tc.tool == "PowerShell" && (id == surface.Codex || id == surface.Antigravity)
				payload := hosttest.Stdin(id, hosttest.Call{Tool: tc.tool, Native: native, Cwd: root, Input: map[string]any{"command": tc.command}})
				code, out, diag := invokeWithLegalArgs(t, string(payload), id, pg)
				reason := requireDeny(t, id, code, out, diag)
				if strings.Contains(out+diag, canary) || !strings.Contains(reason, "(dotenv, critical)") ||
					strings.Contains(reason, "search text from a file path") != tc.possible ||
					strings.Contains(reason, "docs/.env (dotenv, critical)") != tc.confirmed ||
					strings.Contains(reason, "credential file read(s) blocked") != tc.confirmed {
					t.Errorf("incorrect joined filter or file reporting: %q", reason)
				}
			})
		}
	}
}

func TestGroupedScriptSearchRecovery(t *testing.T) {
	pinScriptGuardEnv(t)
	root := t.TempDir()
	writeScript(t, root, "filter.sh", "#!/bin/sh\nrg --no-config --glob="+canary+"/.env needle --unknown\n")
	writeScript(t, root, "notes.sh", "#!/bin/sh\nrg --no-config -e needle notes.txt\n")
	writeScript(t, root, "protected.sh", "#!/bin/sh\nrg --no-config -e needle "+canary+"/.env\n")
	for _, id := range scriptSurfaces {
		t.Run(string(id), func(t *testing.T) {
			run := func(script string) (int, string, string) {
				return invokeWithLegalArgs(t, scriptStdin(id, root, "bash ./"+script), id, pg)
			}
			for _, script := range []string{"filter.sh", "protected.sh"} {
				code, out, diag := run(script)
				reason := requireDeny(t, id, code, out, diag)
				location := "script content redacted (" + filepath.Join(root, script) + ":2)"
				if strings.Contains(out+diag, canary) || !strings.Contains(reason, location) ||
					!strings.Contains(reason, "(dotenv, critical)") ||
					strings.Contains(reason, "search text from a file path") != (script == "filter.sh") ||
					strings.Contains(reason, "rg --no-config -e") != (script == "filter.sh") ||
					strings.Contains(reason, "credential file read(s) blocked") != (script == "protected.sh") {
					t.Errorf("%s: unexpected search diagnosis %q", script, reason)
				}
			}
			code, out, diag := run("notes.sh")
			requireSilent(t, id, code, out, diag)
		})
	}
}
