package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/hosttest"
	"github.com/muehz/agentics/hooks/go/internal/scriptsnap"
	"github.com/muehz/agentics/hooks/go/internal/shellwords"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

// Both literal-vector suites independently record this call, including the
// empty argument. A successful syntax check alone supplies no argument values.
const knownLiteral = "agx_record first '' last"

func TestOpaqueContractLiteralControl(t *testing.T) {
	err := checkOpacity(shellwords.Parse(knownLiteral, shellwords.POSIX), "unterminated quoted word")
	const want = `inspectable command, want opaque refusal "unterminated quoted word"`
	if err == nil || err.Error() != want {
		t.Fatalf("mislabeled literal: got %v, want %s", err, want)
	}
}

func checkOpacity(parsed shellwords.Result, refusal string) error {
	if refusal != "" {
		// PowerShell can recover a prefix and emit a separate structural
		// refusal. Require the specific refusal even when the prefix parses.
		for _, inv := range parsed.Invocations {
			if !inv.Inspectable && inv.Reason.Refused() && inv.Reason.String() == refusal {
				return nil
			}
		}
		return fmt.Errorf("inspectable command, want opaque refusal %q", refusal)
	}
	if len(parsed.Invocations) != 1 {
		return fmt.Errorf("got %d invocations, want one", len(parsed.Invocations))
	}
	inv := parsed.Invocations[0]
	if !inv.Complete || !inv.Inspectable || inv.Reason.Refused() {
		return fmt.Errorf("expected transparent literal, got %v", inv.Reason)
	}
	want := []string{"agx_record", "first", "", "last"}
	if len(inv.Words) != len(want) {
		return fmt.Errorf("literal has %d words, want %d", len(inv.Words), len(want))
	}
	for i, word := range inv.Words {
		if !word.Literal || word.Text != want[i] {
			return fmt.Errorf("argv[%d] = %q, want literal %q", i, word.Text, want[i])
		}
	}
	return nil
}

func TestOpaqueContract(t *testing.T) {
	pinScriptGuardEnv(t)
	root := t.TempDir()
	for _, shell := range []struct {
		tool, dynamic, malformed string
		dialect                  shellwords.Dialect
		interpreters             []string
	}{
		{"Bash", `"$runner" arg`, "unterminated quoted word", shellwords.POSIX, []string{"sh", "bash"}},
		{"PowerShell", `& $runner arg`, "script-opaque:unsupported-syntax", shellwords.PowerShell, []string{"pwsh"}},
	} {
		t.Run(shell.tool, func(t *testing.T) {
			// A dynamic command name has valid syntax but no independent
			// literal vector. Preserve this distinction even on shell-less hosts.
			const expansion = "script-opaque:command-position-expansion"
			cases := []struct {
				id, source, refusal, finding string
				invalid                      bool
			}{
				{"literal", knownLiteral, "", "", false},
				{"expansion", shell.dynamic, expansion, expansion, false},
				{"unterminated", "agx_record 'open", shell.malformed, "command_parse_limit", true},
			}
			for _, name := range shell.interpreters {
				t.Run(name, func(t *testing.T) {
					path := syntaxInterpreter(t, name)
					for _, tc := range cases {
						t.Run(tc.id, func(t *testing.T) {
							checkSyntaxOnly(t, path, name, tc.source, tc.invalid)
						})
					}
				})
			}
			for _, tc := range cases {
				t.Run(tc.id, func(t *testing.T) {
					// Enable the same script inspection as the grouped guards.
					parsed := shellwords.ParseScripts(t.Context(), tc.source, shell.dialect, shellwords.ScriptOptions{
						Reader: scriptsnap.New(), Cwd: root,
						Context: shellwords.ExecutionContext{Dialect: shell.dialect, Proven: true},
					})
					if err := checkOpacity(parsed, tc.refusal); err != nil {
						t.Fatal(err)
					}
					checkGroupedOpacity(t, root, shell.tool, tc.source, tc.finding)
				})
			}
		})
	}
}

func checkGroupedOpacity(t *testing.T, root, tool, source, finding string) {
	t.Helper()
	want := "pass"
	if finding != "" {
		want = "deny"
	}
	for _, id := range surface.All() {
		t.Run(string(id), func(t *testing.T) {
			// Preserve the neutral PowerShell tool on adapters whose
			// native shell name would select POSIX.
			native := tool == "PowerShell" && (id == surface.Codex || id == surface.Antigravity)
			payload := hosttest.Stdin(id, hosttest.Call{
				Tool: tool, Native: native, Cwd: root, Input: map[string]any{"command": source},
			})
			code, out, diag := invokeWithLegalArgs(t, string(payload), id, "pre-tool")
			requireOutcome(t, id, want, finding, code, out, diag)
		})
	}
}

// Do not launch a discovery probe with inherited profiles or a relative path.
func syntaxInterpreter(t *testing.T, name string) string {
	t.Helper()
	ambient := t.TempDir()
	t.Chdir(ambient)
	writeHardeningFile(t, filepath.Join(ambient, "ambient-cwd"), "present")
	writeHardeningFile(t, filepath.Join(ambient, ".profile"), "echo ambient-profile\n")
	if err := os.Mkdir(filepath.Join(ambient, "powershell"), 0o700); err != nil {
		t.Fatal(err)
	}
	writeHardeningFile(t, filepath.Join(ambient, "powershell", "profile.ps1"), "$env:AGX_PROFILE_RAN = 'yes'\n")
	for _, key := range []string{"ENV", "BASH_ENV"} {
		t.Setenv(key, filepath.ToSlash(filepath.Join(ambient, ".profile")))
	}
	for _, key := range []string{"HOME", "USERPROFILE", "XDG_CONFIG_HOME"} {
		t.Setenv(key, ambient)
	}

	exe := name
	if runtime.GOOS == "windows" {
		exe += ".exe"
	}
	for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
		if !filepath.IsAbs(dir) {
			continue
		}
		path := filepath.Join(dir, exe)
		if runtime.GOOS == "windows" && name == "bash" &&
			(strings.EqualFold(path, filepath.Join(os.Getenv("SystemRoot"), "System32", exe)) ||
				strings.EqualFold(path, filepath.Join(os.Getenv("LOCALAPPDATA"), "Microsoft", "WindowsApps", exe))) {
			continue // WSL launchers cannot check native host paths.
		}
		found, err := exec.LookPath(path)
		if err == nil {
			t.Logf("syntax interpreter %s", found)
			return found
		}
		if !errors.Is(err, os.ErrNotExist) && !errors.Is(err, os.ErrPermission) && !errors.Is(err, exec.ErrNotFound) && !errors.Is(err, syscall.EISDIR) {
			t.Fatal(err)
		}
	}
	for _, required := range strings.Split(os.Getenv("AGX_REQUIRED_INTERPRETERS"), ",") {
		if strings.TrimSpace(required) == name {
			t.Fatalf("%s required by AGX_REQUIRED_INTERPRETERS is absent", name)
		}
	}
	t.Skipf("optional interpreter %s is absent from PATH", name)
	return ""
}

const pwshDiagnostics = `
$ErrorActionPreference = 'Stop'
if ($env:AGX_PROFILE_RAN -or [IO.File]::Exists([IO.Path]::Combine($PWD.Path, 'ambient-cwd')) -or
    [IO.File]::Exists([IO.Path]::Combine($env:XDG_CONFIG_HOME, '.profile'))) { throw 'ambient sentinel' }
$tokens = $errors = $null
$null = [System.Management.Automation.Language.Parser]::ParseInput([Console]::In.ReadToEnd(), [ref]$tokens, [ref]$errors)
[Console]::Write('agx-diagnostics-v1:' + ($errors.ErrorId -join ','))
`

func checkSyntaxOnly(t *testing.T, path, name, source string, invalid bool) {
	t.Helper()
	args := []string{"-n", "-s"}
	switch name {
	case "bash":
		args = []string{"--noprofile", "--norc", "-n", "-s"}
	case "pwsh":
		args = []string{"-NoLogo", "-NoProfile", "-NonInteractive", "-Command", pwshDiagnostics}
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, args...)
	home, config := t.TempDir(), t.TempDir()
	cmd.Dir = t.TempDir()
	cmd.Env = []string{
		"PATH=" + t.TempDir(), "HOME=" + home, "USERPROFILE=" + home, "LC_ALL=C",
		"XDG_CONFIG_HOME=" + config, "APPDATA=" + config, "LOCALAPPDATA=" + config,
		"PSModulePath=" + config, "POWERSHELL_TELEMETRY_OPTOUT=1",
	}
	cmd.WaitDelay = time.Second
	cmd.Stdin = strings.NewReader(source)
	out, err := cmd.CombinedOutput()
	if name != "pwsh" && invalid {
		// A broken launcher or timeout must never pass as a syntax error.
		var exit *exec.ExitError
		if !errors.As(err, &exit) || exit.ExitCode() != 2 || strings.Contains(string(out), "ambient-profile") ||
			(!strings.Contains(strings.ToLower(string(out)), "unterminated quoted string") &&
				!strings.Contains(string(out), "unexpected EOF while looking for matching")) {
			t.Fatalf("%s -n: got %v, want unterminated quote diagnostic", name, err)
		}
		return
	}
	if err != nil {
		t.Fatalf("%s syntax recorder failed: %v", name, err)
	}
	want := ""
	if name == "pwsh" {
		want = "agx-diagnostics-v1:"
		if invalid {
			want += "TerminatorExpectedAtEndOfString"
		}
	}
	if string(out) != want {
		t.Fatalf("%s: unexpected syntax recording, want %q", name, want)
	}
}
