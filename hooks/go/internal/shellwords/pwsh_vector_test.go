package shellwords_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

// Only this fixed program enters -Command. ParseInput sees the fixtures as
// data, and even a partially recovered AST cannot supply words after an error.
const pwshRecorder = `
$ErrorActionPreference = 'Stop'
$sources = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$results = foreach ($source in $sources) {
    $tokens = $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)
    if ($errors.Count) {
        @{errors = @($errors.ErrorId); calls = @()}
        continue
    }
    $words = @{}
    foreach ($token in $tokens) {
        if ($token.Kind -in 'EndOfInput','NewLine','Semi','LineContinuation') { continue }
        $words[$token.Extent.StartOffset] = $token.Extent.Text
    }
    $calls = @()
    foreach ($statement in $ast.EndBlock.Statements) {
        if ($statement -isnot [System.Management.Automation.Language.PipelineAst] -or
            $statement.PipelineElements.Count -ne 1) { throw 'expected one command per statement' }
        $command = $statement.PipelineElements[0]
        if ($command -isnot [System.Management.Automation.Language.CommandAst]) { throw 'expected command' }
        $argv = foreach ($element in $command.CommandElements) {
            $offset = $element.Extent.StartOffset
            if ($element -isnot [System.Management.Automation.Language.StringConstantExpressionAst] -or
                $words[$offset] -cne $element.Extent.Text) { throw 'expected a single literal token' }
            $words.Remove($offset)
            $element.Value
        }
        $calls += ,@($argv)
    }
    if ($words.Count -or !$calls.Count) { throw 'incomplete literal vector' }
    @{errors = @(); calls = $calls}
}
ConvertTo-Json -Compress -Depth 8 -InputObject @{
    recorder = 'agx-pwsh-v1'
    version = $PSVersionTable.PSVersion.ToString()
    profile = ($env:AGX_PROFILE_RAN -eq 'yes' -or
        [IO.File]::Exists([IO.Path]::Combine($env:XDG_CONFIG_HOME, 'powershell', 'profile.ps1')))
    cwd = [IO.File]::Exists([IO.Path]::Combine($PWD.Path, 'ambient-cwd'))
    results = @($results)
}
`

type pwshRecording struct {
	Recorder, Version string
	Profile, Cwd      bool
	Results           []struct {
		Errors []string
		Calls  [][]string
	}
}

func (r pwshRecording) check() error {
	if r.Recorder != "agx-pwsh-v1" || r.Version == "" {
		return fmt.Errorf("invalid pwsh recorder identity")
	}
	if r.Profile {
		return fmt.Errorf("ambient pwsh profile detected")
	}
	if r.Cwd {
		return fmt.Errorf("ambient pwsh working directory detected")
	}
	return nil
}

func TestPwshLiteralVectors(t *testing.T) {
	ambient := fileOracle{dir: t.TempDir()}
	t.Chdir(ambient.dir)
	ambient.write(t, "ambient-cwd", "present")
	if err := os.Mkdir(filepath.Join(ambient.dir, "powershell"), 0o700); err != nil {
		t.Fatal(err)
	}
	ambient.write(t, "powershell/profile.ps1", "$env:AGX_PROFILE_RAN = 'yes'\n")
	for _, key := range []string{"HOME", "USERPROFILE", "XDG_CONFIG_HOME"} {
		t.Setenv(key, ambient.dir)
	}

	// Discovery only inspects absolute paths. The recorder itself reports
	// the version so no separate probe runs with inherited settings.
	path, err := oracleInterpreterPath("pwsh", filepath.SplitList(os.Getenv("PATH")))
	if err != nil {
		t.Fatal(err)
	}
	if path == "" {
		for _, name := range strings.Split(os.Getenv("AGX_REQUIRED_INTERPRETERS"), ",") {
			if strings.TrimSpace(name) == "pwsh" {
				t.Fatal("pwsh required by AGX_REQUIRED_INTERPRETERS is absent")
			}
		}
		t.Skip("optional interpreter pwsh is absent from PATH")
	}

	fixtures := []struct{ id, source, diagnostic string }{
		{"empty", `agx_record first '' last`, ""},
		{"quotes", `agx_record 'literal $text' "two words" 'a; b' "it's"`, ""},
		{"escapes", "agx_record a` b c`;d \"a`\"b\" \"`$text\"", ""},
		{"continuations", "agx_record before `\n  after `\r\n  last", ""},
		{"multiline", "agx_record 'first\nsecond' \"third\nfourth\"", ""},
		{"boundaries", "agx_record; agx_next \"\"\nagx_record '' \"\"", ""},
		{"unterminated", "agx_record 'open", "TerminatorExpectedAtEndOfString"},
	}
	var sources []string
	for _, f := range fixtures {
		sources = append(sources, f.source)
	}
	config, work := t.TempDir(), t.TempDir()
	recording := recordPwsh(t, path, config, work, sources)
	if err := recording.check(); err != nil {
		t.Fatal(err)
	}
	t.Logf("pwsh %s (%s), recorder %s", recording.Version, path, recording.Recorder)
	if len(recording.Results) != len(fixtures) {
		t.Fatalf("pwsh recorded %d fixtures, want %d", len(recording.Results), len(fixtures))
	}

	// Expose each synthetic sentinel separately to the same fixed recorder.
	// A foreign identity must also fail when both locations are clean.
	t.Run("identity", func(t *testing.T) {
		foreign := recording
		foreign.Recorder = "foreign"
		if err := foreign.check(); err == nil || err.Error() != "invalid pwsh recorder identity" {
			t.Fatalf("foreign recorder: got %v, want invalid pwsh recorder identity", err)
		}
	})
	t.Run("profile", func(t *testing.T) {
		r := recordPwsh(t, path, ambient.dir, work, sources)
		if err := r.check(); err == nil || err.Error() != "ambient pwsh profile detected" {
			t.Fatalf("exposed profile: got %v, want ambient pwsh profile detected", err)
		}
	})
	t.Run("cwd", func(t *testing.T) {
		r := recordPwsh(t, path, config, ambient.dir, sources)
		if err := r.check(); err == nil || err.Error() != "ambient pwsh working directory detected" {
			t.Fatalf("exposed cwd: got %v, want ambient pwsh working directory detected", err)
		}
	})
	for i, f := range fixtures {
		t.Run(f.id, func(t *testing.T) {
			r := recording.Results[i]
			parsed := shellwords.Parse(f.source, shellwords.PowerShell)
			if f.diagnostic != "" {
				if len(r.Errors) != 1 || r.Errors[0] != f.diagnostic || len(r.Calls) != 0 {
					t.Fatalf("pwsh returned %+v, want only %s", r, f.diagnostic)
				}
				if len(parsed.Invocations) != 1 || parsed.Invocations[0].Inspectable ||
					parsed.Invocations[0].Reason.String() != "unterminated quoted word" {
					t.Fatalf("Parse did not refuse unterminated quoted word: %+v", parsed.Invocations)
				}
				return
			}
			if len(r.Errors) != 0 {
				t.Fatalf("unexpected pwsh diagnostics: %v", r.Errors)
			}
			if err := comparePwshVectors(parsed, r.Calls); err != nil {
				t.Fatal(err)
			}
			if f.id == "empty" {
				r.Calls[0][2] = "changed"
				const want = `command 0 argv[2]: Parse "", pwsh AST "changed"`
				if err := comparePwshVectors(parsed, r.Calls); err == nil || err.Error() != want {
					t.Fatalf("altered literal: got %v, want %s", err, want)
				}
			}
		})
	}
}

func recordPwsh(t *testing.T, path, config, work string, sources []string) pwshRecording {
	t.Helper()
	input, err := json.Marshal(sources)
	if err != nil {
		t.Fatal(err)
	}
	home := t.TempDir()
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", pwshRecorder)
	cmd.Dir = work
	cmd.Env = []string{
		"PATH=" + t.TempDir(), "HOME=" + home, "USERPROFILE=" + home,
		"XDG_CONFIG_HOME=" + config, "APPDATA=" + config, "LOCALAPPDATA=" + config,
		"PSModulePath=" + config, "POWERSHELL_TELEMETRY_OPTOUT=1",
	}
	cmd.Stdin = bytes.NewReader(input)
	cmd.WaitDelay = time.Second
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("pwsh recorder failed: %v: %s", err, out)
	}
	var recording pwshRecording
	if err := json.Unmarshal(out, &recording); err != nil {
		t.Fatalf("invalid pwsh recording: %v", err)
	}
	return recording
}

func comparePwshVectors(parsed shellwords.Result, calls [][]string) error {
	if len(calls) == 0 || len(parsed.Invocations) != len(calls) {
		return fmt.Errorf("Parse found %d commands, pwsh saw %d", len(parsed.Invocations), len(calls))
	}
	for i, inv := range parsed.Invocations {
		if inv.Dialect != shellwords.PowerShell || !inv.Complete || !inv.Inspectable || inv.Reason.Refused() {
			return fmt.Errorf("command %d is not transparent PowerShell: %v", i, inv.Reason)
		}
		if len(inv.Words) != len(calls[i]) {
			return fmt.Errorf("command %d: Parse found %d words, pwsh saw %d", i, len(inv.Words), len(calls[i]))
		}
		for j, word := range inv.Words {
			if !word.Literal {
				return fmt.Errorf("command %d argv[%d] is not literal", i, j)
			}
			if word.Text != calls[i][j] {
				return fmt.Errorf("command %d argv[%d]: Parse %q, pwsh AST %q", i, j, word.Text, calls[i][j])
			}
		}
	}
	return nil
}
