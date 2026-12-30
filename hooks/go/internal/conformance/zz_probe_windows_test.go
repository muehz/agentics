package conformance

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// Temporary: times PowerShell startup on a hosted runner. Not for merging.
func TestProbeWindowsStartup(t *testing.T) {
	variant := os.Getenv("PROBE_VARIANT")
	if variant == "" {
		t.Skip("probe only")
	}
	env := compatibilityEnv("offline")
	if strings.HasSuffix(variant, "full") {
		env = os.Environ()
	}
	add := func(keys ...string) {
		for _, key := range keys {
			value, ok := os.LookupEnv(key)
			t.Logf("adding %s set=%v", key, ok)
			if ok {
				env = append(env, key+"="+value)
			}
		}
	}
	t.Logf("PROBE %s cachepath-set=%v", variant, os.Getenv("PSModuleAnalysisCachePath") != "")
	if variant == "full-nocachepath-full" {
		env = slices.DeleteFunc(os.Environ(), func(entry string) bool {
			name, _, _ := strings.Cut(entry, "=")
			return strings.EqualFold(name, "PSModuleAnalysisCachePath")
		})
	}
	switch variant {
	case "compat-cachepath":
		add("PSModuleAnalysisCachePath")
	case "compat-psmodulepath":
		add("PSModulePath")
	case "compat-windows":
		add("SystemDrive", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "ALLUSERSPROFILE",
			"CommonProgramFiles", "NUMBER_OF_PROCESSORS", "OS", "COMPUTERNAME", "USERNAME", "HOMEDRIVE", "HOMEPATH", "PUBLIC")
	}
	write := "Set-Content started started"
	if variant == "compat-dotnet" {
		write = "[IO.File]::WriteAllText((Join-Path $PWD.ProviderPath 'started'),'x')"
	}
	if variant == "compat-dotnet-pure" || strings.HasSuffix(variant, "pure-job") {
		write = "[IO.File]::WriteAllText([IO.Path]::Combine([Environment]::CurrentDirectory,'started'),'x')"
	}
	for i := range 3 {
		dir := t.TempDir()
		args := []string{"-NoProfile", "-NonInteractive", "-Command", write}
		if strings.HasPrefix(variant, "chain") {
			script := filepath.Join(dir, "run-hook.cmd")
			body := "@echo off\r\necho cmd-reached %TIME%\r\npowershell.exe -NoProfile -NonInteractive -Command \"" + write + "\" <nul\r\necho cmd-done %TIME%\r\n"
			if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
				t.Fatal(err)
			}
			args = []string{"-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "& \"" + script + "\"; exit $LASTEXITCODE"}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
		cmd := exec.CommandContext(ctx, "powershell.exe", args...)
		cmd.Dir, cmd.Env, cmd.WaitDelay = dir, env, time.Second
		var out bytes.Buffer
		cmd.Stdout, cmd.Stderr = &out, &out
		start := time.Now()
		var err error
		if strings.Contains(variant, "job") {
			err = runCompatibilityProcess(ctx, cmd)
		} else {
			err = cmd.Run()
		}
		elapsed := time.Since(start)
		cancel()
		_, stat := os.Stat(filepath.Join(dir, "started"))
		t.Logf("PROBE %s run=%d elapsed=%s wrote=%v err=%v output=%q", variant, i, elapsed.Round(time.Millisecond), stat == nil, err, out.String())
	}
}
