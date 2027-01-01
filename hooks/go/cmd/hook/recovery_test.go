package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/surface"
)

// Exercise each remedy as a new pre-tool request. The scripts and commands are
// fixtures for the guards to inspect, never commands for the test to run.
func TestGroupedRecoveryGuidance(t *testing.T) {
	pinScriptGuardEnv(t)
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "docs"), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{
		"docs/notes.txt": "needle\n",
		"docs/.env":      "placeholder\n",
		"cat.exe":        "MZ\x00\x00",
		"ok.sh":          "cat docs/notes.txt\n",
		"read.sh":        "cat docs/.env\n",
		"pinned.sh":      "PATH=./" + canary + "\ncat docs/notes.txt\n",
		"ok.ps1":         "Get-Content docs/notes.txt\n",
		"read.ps1":       "Get-Content docs/.env\n",
		"pinned.ps1":     "$env:PATH = './" + canary + "'\nGet-Content docs/notes.txt\n",
		"wild.sh":        "cat " + canary + "/*.txt\n",
		"delete.sh":      "rm \"$" + canary + "\"\n",
		"file.sh":        "rm docs/notes.txt\n",
		"protected.sh":   "rm docs/.env\n",
		"long.sh":        strings.Repeat("#\n", 10001) + "cat docs/notes.txt\n",
	} {
		writeScript(t, dir, name, body)
	}
	cat := "'" + filepath.ToSlash(filepath.Join(dir, "cat.exe")) + "' "
	const (
		credential = "credential file read(s) blocked"
		protected  = "destructive_file_ops"
		pinned     = "script-opaque:pinned-assignment"
		variable   = "script-opaque:command-position-expansion"
		lookup     = "script-env-pinned"
	)
	cases := []struct {
		name, tool, original, retry, control string
		reason, advice, controlReason        string
	}{
		{"script prefix", "Bash", "PATH=./" + canary + " bash ./ok.sh", "bash ./ok.sh", "bash ./read.sh",
			lookup, "Remove the environment override", credential},
		{"command lookup", "Bash", "PATH=./" + canary + " cat docs/notes.txt", cat + "docs/notes.txt", cat + "docs/.env",
			lookup, "known absolute executable path", credential},
		{"PowerShell lookup", "PowerShell", "$env:PATH = './" + canary + "'; Get-Content docs/notes.txt", "Get-Content docs/notes.txt", "Get-Content docs/.env",
			lookup, "inherited environment", credential},
		{"script assignment", "Bash", "bash ./pinned.sh", "bash ./ok.sh", "bash ./read.sh",
			pinned, "Leave the setting unchanged", credential},
		{"PowerShell assignment", "Bash", "pwsh -File ./pinned.ps1", "pwsh -File ./ok.ps1", "pwsh -File ./read.ps1",
			pinned, "before starting the session", credential},
		{"variable command", "Bash", `"$runner" docs/notes.txt`, "cat docs/notes.txt", "cat docs/.env",
			variable, "literal command name", credential},
		{"PowerShell variable command", "PowerShell", "& $runner docs/notes.txt", "Get-Content docs/notes.txt", "Get-Content docs/.env",
			variable, "literal command name", credential},
		{"script directory", "Bash", `cd "$dir" && bash ./ok.sh`, "bash ./ok.sh", "bash ./read.sh",
			"script-cwd-unproven", "original working directory", credential},
		{"earlier write", "Bash", "make && bash ./ok.sh", "bash ./ok.sh", "bash ./read.sh",
			"script-predecessor-may-write", "only if it succeeds", credential},
		{"earlier state", "Bash", "export PATH=/tools && bash ./ok.sh", "bash ./ok.sh", "bash ./read.sh",
			"script-predecessor-state", "inherited shell state", credential},
		{"script write", "Bash", "bash ./ok.sh && echo more >> ./ok.sh", "bash ./ok.sh", "bash ./read.sh",
			"script-writes-inspected", "separate tool calls", credential},
		{"inspection budget", "Bash", "bash ./long.sh", "bash ./ok.sh", "bash ./read.sh",
			"script-budget", "failure handling", credential},
		{"script wildcard", "Bash", "bash ./wild.sh", "bash ./ok.sh", "bash ./read.sh",
			"glob could not be resolved", "absolute pattern", credential},
		{"relative search", "Bash", "cd ./docs; rg --no-config -e needle *.txt", "rg --no-config -e needle ./docs/*.txt", "rg --no-config -e needle ./docs/.e[n]v",
			"relative wildcard has no known absolute working directory", "directory change can fail", credential},
		{"PowerShell location", "PowerShell", "Set-Location docs; Get-Content *.txt", "Get-Content docs/notes.txt", "Get-Content docs/.env",
			"relative wildcard has no known absolute working directory", "original working directory", credential},
		{"dynamic wildcard", "Bash", "cat $" + canary + "/*.txt", "cat docs/notes.txt", "cat docs/.env",
			"dynamic wildcard operand", "list the exact files", credential},
		{"glob budget", "Bash", "cat " + strings.Repeat("dir/", 33) + "*.txt", "cat docs/*.txt", "cat docs/.e[n]v",
			"pattern component limit exceeded", "narrow the pattern", credential},
		{"brace search", "Bash", "rg --no-config needle docs/{notes,other}.txt", "rg --no-config needle docs/notes.txt", "rg --no-config needle docs/.env",
			"unsupported search brace expansion", "list the exact files", credential},
		{"path list", "PowerShell", "Get-Content -Path docs/notes.txt,$files", "Get-Content -LiteralPath docs/notes.txt", "Get-Content -LiteralPath docs/.env",
			"script-opaque:unsupported-syntax", "path list", credential},
		{"search data", "PowerShell", "Select-String -Pattern " + canary + "/.env -Path docs/notes.txt", "rg --no-config -e " + canary + "/.env docs/notes.txt", "rg --no-config -e needle docs/.env",
			"(dotenv, critical)", "search text from a file path", credential},
		{"deletion", "Bash", `unlink "$target"`, "unlink docs/notes.txt", "unlink docs/.env",
			"command_parse_limit", "verify every deletion target", protected},
		{"PowerShell deletion", "PowerShell", "Remove-Item -Path $target", "Remove-Item -LiteralPath docs/notes.txt", "Remove-Item -LiteralPath docs/.env",
			"command_parse_limit", "one verified literal path", protected},
		{"script operand", "Bash", "bash ./delete.sh", "bash ./file.sh", "bash ./protected.sh",
			"script-operand-not-literal", "verify the target", protected},
	}
	for _, id := range scriptSurfaces {
		for _, tc := range cases {
			t.Run(string(id)+"/"+tc.name, func(t *testing.T) {
				run := func(command string) (int, string, string) {
					// These hosts use a Bash envelope. A literal -Command
					// selects PowerShell. Keep the external search retry
					// standalone so its argument roles remain provable.
					if tc.tool == "PowerShell" && (id == surface.Codex || id == surface.Antigravity) && !strings.HasPrefix(command, "rg ") {
						command = "pwsh -NoProfile -Command '" + strings.ReplaceAll(command, "'", "'\"'\"'") + "'"
					}
					return invokeWithLegalArgs(t, secretsShellStdin(id, dir, tc.tool, command), id, pg)
				}
				code, out, diag := run(tc.original)
				reason := requireDeny(t, id, code, out, diag)
				if !strings.Contains(reason, tc.reason) || !strings.Contains(reason, tc.advice) {
					t.Errorf("expected %q and %q in %q", tc.reason, tc.advice, reason)
				}
				if strings.Contains(out+diag, canary) || strings.Contains(reason, "inside the script") ||
					strings.Contains(reason, credential) || strings.Contains(reason, protected) {
					t.Errorf("refusal leaked content, gave contradictory advice or claimed a confirmed operation: %q", reason)
				}
				code, out, diag = run(tc.retry)
				requireSilent(t, id, code, out, diag)
				code, out, diag = run(tc.control)
				control := requireDeny(t, id, code, out, diag)
				if !strings.Contains(control, tc.controlReason) || strings.Contains(control, tc.advice) {
					t.Errorf("expected a protected target, got %q", control)
				}
			})
		}
		t.Run(string(id)+"/independent denial survives retry", func(t *testing.T) {
			for _, read := range []string{"cat $folder/*.txt", "cat docs/notes.txt"} {
				code, out, diag := invokeWithLegalArgs(t, scriptStdin(id, dir, "git reset --hard HEAD~1; "+read), id, pg)
				reason := requireDeny(t, id, code, out, diag)
				if !strings.Contains(reason, "destructive_git_ops") || strings.Contains(reason, "list the exact files") != strings.Contains(read, "$folder") {
					t.Errorf("wrong findings for %q: %q", read, reason)
				}
			}
		})
	}
}
