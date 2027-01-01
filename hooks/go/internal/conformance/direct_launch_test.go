package conformance

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/conformance/registration"
	"github.com/muehz/agentics/hooks/go/internal/hookutil/hookutiltest"
	"github.com/muehz/agentics/hooks/go/internal/hosttest"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

const (
	guardRefusal  = "agx: the guard does not match the installed plugin"
	resolvedGuard = "run-hook resolved binary: "
)

// Started as printf, this program prints its first argument, as a native
// printf.exe does with the single quotes that cmd leaves in place. Under any
// other name it is a guard that fails without an answer.
const standInSource = `package main

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

func main() {
	if strings.HasPrefix(filepath.Base(os.Args[0]), "printf") {
		fmt.Print(os.Args[1])
		return
	}
	io.Copy(io.Discard, os.Stdin)
	os.Exit(3)
}
`

// directInstall is a new installation of the plugin for one tool.
type directInstall struct {
	*fetchFixture
	id           surface.ID
	root         string
	start, guard registration.Registration
}

// directResult is what the host sees of one launch. notFound reports that
// there was no program to start.
type directResult struct {
	launcherResult
	notFound bool
}

func (r directResult) decision(id surface.ID) hosttest.Verdict {
	return hosttest.Read(id, r.exit, []byte(r.stdout), []byte(r.stderr))
}

type directCase struct {
	name string
	// source is the session-start event's source, "startup" when empty.
	source string
	run    func(t *testing.T, d *directInstall)
}

// TestDirectLaunch installs the plugin, starts a session, and then makes the
// guarded calls of the shipped configs as each tool's host makes them.
func TestDirectLaunch(t *testing.T) {
	source := filepath.Join(t.TempDir(), "main.go")
	if err := os.WriteFile(source, []byte(standInSource), 0600); err != nil {
		t.Fatal(err)
	}
	built := filepath.Join(t.TempDir(), "stand-in.exe")
	if out, err := exec.Command("go", "build", "-o", built, source).CombinedOutput(); err != nil {
		t.Fatalf("build the stand-in: %v\n%s", err, out)
	}
	standIn, err := os.ReadFile(built)
	if err != nil {
		t.Fatal(err)
	}

	for _, id := range []surface.ID{surface.ClaudeCode, surface.Copilot, surface.Codex, surface.Antigravity} {
		cases := directCases(id, standIn)
		var finished atomic.Int64
		t.Run(string(id), func(t *testing.T) {
			for _, tc := range cases {
				t.Run(tc.name, func(t *testing.T) {
					t.Parallel()
					d := newDirectInstall(t, id)
					d.startSession(t, tc.source)
					tc.run(t, d)
					finished.Add(1)
				})
			}
		})
		// A skipped or filtered case must not pass as proof. A failed one already reports itself.
		if n := finished.Load(); n != int64(len(cases)) {
			t.Errorf("%s: %d of %d cases finished", id, n, len(cases))
		}
	}
}

func directCases(id surface.ID, standIn []byte) []directCase {
	windows := runtime.GOOS == "windows"
	direct := id == surface.ClaudeCode || id == surface.Copilot
	cases := []directCase{
		{name: "allow", run: func(t *testing.T, d *directInstall) { d.callWithoutResolver(t, 0) }},
		{name: "deny", run: func(t *testing.T, d *directInstall) { d.callWithoutResolver(t, 1) }},
		{name: "missing guard", run: func(t *testing.T, d *directInstall) {
			d.removeGuard(t)
			d.assertBlocked(t, d.safeCall(t))
			if n := d.requests.Load(); n != 2 {
				t.Errorf("%d requests, want the 2 of the session start", n)
			}
		}},
	}
	// Codex starts only the dispatcher outside Windows.
	if windows || id != surface.Codex {
		cases = append(cases, directCase{name: "failing guard", run: func(t *testing.T, d *directInstall) {
			// The manifest lists the program, so every launcher accepts it as the guard.
			installed := filepath.Join(d.hooksDir, "bin", d.name)
			writeExecutable(t, installed, standIn)
			recordManifest(t, d.hooksDir, d.name, standIn)
			if windows {
				writeExecutable(t, filepath.Join(d.root, "bin", "agx.exe"), standIn)
			}
			got := d.safeCall(t, "AGX_DEBUG=1")
			d.assertBlocked(t, got)
			if direct && got.exit != 3 {
				t.Errorf("exit %d, want the program's own 3: %+v", got.exit, got)
			}
			if !direct && !strings.Contains(got.stderr, resolvedGuard) {
				t.Errorf("the dispatcher did not run the program: %+v", got)
			}
		}})
	}
	if id == surface.ClaudeCode || id == surface.Codex {
		for _, source := range []string{"resume", "fork"} {
			// startSession holds the assertions.
			cases = append(cases, directCase{name: source, source: source, run: func(*testing.T, *directInstall) {}})
		}
	}
	if id == surface.Antigravity {
		cases = append(cases, directCase{name: "nothing to start", run: func(t *testing.T, d *directInstall) { d.assertLastResort(t, standIn) }})
	}
	if !windows {
		return cases
	}
	cases = append(cases, directCase{name: "outdated guard", run: func(t *testing.T, d *directInstall) { d.assertOutdatedRefused(t, direct) }})
	switch id {
	case surface.ClaudeCode:
		cases = append(cases, directCase{name: "session start shells", run: func(t *testing.T, d *directInstall) { d.assertStartShells(t) }})
	case surface.Codex:
		cases = append(cases, directCase{name: "nothing to start", run: func(t *testing.T, d *directInstall) {
			d.removeGuard(t)
			removeFile(t, filepath.Join(d.hooksDir, "run-hook.cmd"))
			if got := d.safeCall(t); got.exit != 2 {
				t.Errorf("exit %d, want 2: %+v", got.exit, got)
			}
		}})
	}
	return cases
}

func newDirectInstall(t *testing.T, id surface.ID) *directInstall {
	t.Helper()
	f := fetchFixtureForRuntime(t, true)
	original := filepath.Dir(f.hooksDir)
	// The fixture's own folder name holds characters that cmd expands.
	root := filepath.Join(filepath.Dir(original), "plugin folder")
	if err := os.Rename(original, root); err != nil {
		t.Fatal(err)
	}
	f.hooksDir = filepath.Join(root, "hooks")
	installLauncherEntry(t, root, "sh")
	for _, spec := range configSpecs {
		data, err := os.ReadFile(filepath.Join(hosttest.Checkout(t), spec.relPath))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, spec.relPath), data, 0644); err != nil {
			t.Fatal(err)
		}
	}
	all, err := registration.Read(f.hooksDir)
	if err != nil {
		t.Fatal(err)
	}
	d := &directInstall{fetchFixture: f, id: id, root: root}
	d.start, d.guard = shippedCommand(t, all, id, "startup"), shippedCommand(t, all, id, "pre-tool")
	return d
}

// shippedCommand returns the one command that id's host runs here for hook.
func shippedCommand(t *testing.T, all []registration.Registration, id surface.ID, hook string) registration.Registration {
	t.Helper()
	field := "command"
	switch {
	case id == surface.Copilot && hook == "pre-tool":
		field = "exec"
	case id == surface.Copilot && runtime.GOOS == "windows":
		field = "powershell"
	case id == surface.Copilot:
		field = "bash"
	case id == surface.Codex && runtime.GOOS == "windows":
		field = "commandWindows"
	}
	var found []registration.Registration
	for _, r := range all {
		if r.Surface == id && r.Hook == hook && r.Field == field {
			found = append(found, r)
		}
	}
	if len(found) != 1 {
		t.Fatalf("%s has %d %s commands in %s, want 1", id, len(found), hook, field)
	}
	return found[0]
}

// probes returns the expected answers to the events for hook: one for startup, and allow then deny for pre-tool.
func (d *directInstall) probes(hook string) []compatibilityProbe {
	return compatibilityProbes(CompatibilityInvocation{Surface: d.id, Hook: hook}, d.root, runtime.GOOS)
}

func (d *directInstall) hostCommand(t *testing.T, r registration.Registration) (string, []string) {
	t.Helper()
	program, args, err := r.HostCommand(runtime.GOOS, d.root)
	if err != nil {
		t.Fatal(err)
	}
	return program, args
}

// launch runs one program as the tool's host does. Later entries in env win.
func (d *directInstall) launch(t *testing.T, program string, args []string, input []byte, env ...string) directResult {
	t.Helper()
	// Only a hang may reach this limit, because other cases load the machine.
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, program, args...)
	cmd.WaitDelay = 10 * time.Second
	cmd.Dir = t.TempDir()
	cmd.Env = append(compatibilityEnv("cold"), d.cacheEnv...)
	data := t.TempDir()
	for _, key := range []string{"PLUGIN_DATA", "CLAUDE_PLUGIN_DATA", "COPILOT_PLUGIN_DATA", "XDG_DATA_HOME"} {
		cmd.Env = append(cmd.Env, key+"="+data)
	}
	cmd.Env = append(cmd.Env, "AGX_RELEASE_URL="+d.server.URL, "AGX_NO_FETCH=")
	switch d.id {
	case surface.ClaudeCode:
		cmd.Env = append(cmd.Env, "CLAUDE_PLUGIN_ROOT="+d.root)
	case surface.Copilot:
		cmd.Env = append(cmd.Env, "COPILOT_PLUGIN_ROOT="+d.root)
	case surface.Codex:
		cmd.Env = append(cmd.Env, "PLUGIN_ROOT="+d.root)
	case surface.Antigravity:
		cmd.Dir = d.root
	}
	cmd.Env = append(cmd.Env, env...)
	var stdout, stderr bytes.Buffer
	cmd.Stdin, cmd.Stdout, cmd.Stderr = bytes.NewReader(input), &stdout, &stderr
	err := runCompatibilityProcess(ctx, cmd)
	if ctx.Err() != nil {
		t.Fatalf("%s timed out", program)
	}
	if cmd.ProcessState == nil && errors.Is(err, os.ErrNotExist) {
		return directResult{notFound: true}
	}
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) {
		t.Fatalf("%s: %v", program, err)
	}
	return directResult{launcherResult: launcherResult{exit: cmd.ProcessState.ExitCode(), stdout: stdout.String(), stderr: stderr.String()}}
}

// startSession runs the session-start command and requires its hint and, on Windows, the saved guard.
func (d *directInstall) startSession(t *testing.T, source string) {
	t.Helper()
	if source == "" {
		source = "startup"
	}
	if d.start.HasMatcher && !slices.Contains(strings.Split(d.start.Matcher, "|"), source) {
		t.Fatalf("session-start matcher %q does not select %q", d.start.Matcher, source)
	}
	saved := filepath.Join(d.root, "bin", "agx.exe")
	if _, err := os.Lstat(saved); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the install already has bin/agx.exe: %v", err)
	}
	program, args := d.hostCommand(t, d.start)
	got := d.launch(t, program, args, []byte(`{"source":"`+source+`"}`))
	if runtime.GOOS == "windows" {
		if data, err := os.ReadFile(saved); err != nil || !bytes.Equal(data, d.binary) {
			t.Fatalf("session start did not save the guard as bin/agx.exe: %d bytes, %v; %+v", len(data), err, got)
		}
	}
	assertAnswer(t, got, d.probes("startup")[0])
	if got.stderr != "" || d.requests.Load() != 2 {
		t.Fatalf("session start made %d requests, want 2: %+v", d.requests.Load(), got)
	}
}

// guardedCall runs the shipped guarded call offline with the probe's payload.
func (d *directInstall) guardedCall(t *testing.T, probe compatibilityProbe, env ...string) directResult {
	t.Helper()
	input, err := os.ReadFile(filepath.Join(hosttest.Checkout(t), "hooks", "go", "surfaces", string(d.id), "payloads", probe.file))
	if err != nil {
		t.Fatal(err)
	}
	program, args := d.hostCommand(t, d.guard)
	return d.launch(t, program, args, input, append([]string{"AGX_NO_FETCH=1"}, env...)...)
}

func (d *directInstall) safeCall(t *testing.T, env ...string) directResult {
	t.Helper()
	return d.guardedCall(t, d.probes("pre-tool")[0], env...)
}

// callWithoutResolver takes away the script that the Windows dispatcher needs, so only a direct launch can answer there.
func (d *directInstall) callWithoutResolver(t *testing.T, probe int) {
	t.Helper()
	removeFile(t, filepath.Join(d.hooksDir, "fetch-hook.ps1"))
	want := d.probes("pre-tool")[probe]
	got := d.guardedCall(t, want)
	assertAnswer(t, got, want)
	if got.stderr != want.stderr {
		t.Errorf("stderr %q, want %q", got.stderr, want.stderr)
	}
}

func (d *directInstall) removeGuard(t *testing.T) {
	t.Helper()
	if runtime.GOOS == "windows" {
		removeFile(t, filepath.Join(d.root, "bin", "agx.exe"))
	}
	removeFile(t, d.cached())
	if err := os.RemoveAll(filepath.Join(d.hooksDir, "bin")); err != nil {
		t.Fatal(err)
	}
}

// assertBlocked requires a result that makes the tool's host refuse the call.
func (d *directInstall) assertBlocked(t *testing.T, got directResult) {
	t.Helper()
	blocked := false
	switch d.id {
	case surface.ClaudeCode:
		// Claude Code lets a failed hook pass unless the command says otherwise.
		blocked = (got.notFound || got.exit != 0) && d.guard.OnFailure == "block"
	case surface.Copilot:
		blocked = got.notFound || got.exit != 0
	case surface.Codex:
		blocked = !got.notFound && (got.exit == 2 || got.exit == 0 && got.decision(d.id).Decision == hosttest.Deny)
	case surface.Antigravity:
		blocked = !got.notFound && got.exit == 0 && got.decision(d.id).Decision == hosttest.Deny
	}
	if !blocked {
		t.Errorf("%s would run the call: %+v, onFailure %q", d.id, got, d.guard.OnFailure)
	}
}

func (d *directInstall) assertOutdatedRefused(t *testing.T, direct bool) {
	t.Helper()
	saved := filepath.Join(d.root, "bin", "agx.exe")
	outdated := append(slices.Clone(d.binary), 0)
	writeExecutable(t, saved, outdated)
	// Read sharing keeps the file startable, so the call reaches the guard's own refusal.
	holdInPowerShell(t, "$f=[IO.File]::Open($env:AGX_TEST_HOLD,'Open','Read','Read')", saved)
	program, args := d.hostCommand(t, d.start)
	assertAnswer(t, d.launch(t, program, args, []byte(`{"source":"startup"}`), "AGX_NO_FETCH=1"), d.probes("startup")[0])
	if data, err := os.ReadFile(saved); err != nil || !bytes.Equal(data, outdated) {
		t.Fatalf("the held guard was replaced: %d bytes, %v", len(data), err)
	}
	got := d.safeCall(t, "AGX_DEBUG=1")
	if !strings.Contains(got.stderr, guardRefusal) {
		t.Errorf("the outdated guard did not refuse: %+v", got)
	}
	if direct {
		d.assertBlocked(t, got)
		if got.exit != 126 || got.stdout != "" {
			t.Errorf("exit %d, want 126 and no answer: %+v", got.exit, got)
		}
		return
	}
	// Both guards allow this call, so only the dispatcher's line tells whose answer it is.
	assertAnswer(t, got, d.probes("pre-tool")[0])
	// The dispatcher writes the path in the console's code page, so compare only the part below the cache folder.
	entry, err := filepath.Rel(d.cacheDir, d.cached())
	if err != nil {
		t.Fatal(err)
	}
	if _, resolved, found := strings.Cut(got.stderr, resolvedGuard); !found || !strings.Contains(resolved, entry) {
		t.Errorf("the answer is not from the verified guard: %+v", got)
	}
}

// assertLastResort runs Antigravity's guarded call in every shell that may receive it, with no program left to start.
func (d *directInstall) assertLastResort(t *testing.T, printf []byte) {
	t.Helper()
	d.removeGuard(t)
	removeFile(t, filepath.Join(d.root, "bin", "agx"))
	removeFile(t, filepath.Join(d.hooksDir, "run-hook.cmd"))
	check := func(name, program string, args []string, env ...string) {
		t.Helper()
		got := d.launch(t, program, args, []byte("{}"), env...)
		if v := got.decision(d.id); v.Decision != hosttest.Deny || v.Reason != "agx: guard unavailable - failing closed" {
			t.Errorf("%s: %+v, want one deny document", name, got)
		}
	}
	program, args := d.hostCommand(t, d.guard)
	check("host shell", program, args)
	shells := os.Getenv("PATH")
	if runtime.GOOS == "windows" {
		system := os.Getenv("SystemRoot")
		check("Windows folders only", program, args, "PATH="+filepath.Join(system, "System32")+";"+system)
		stub := t.TempDir()
		writeExecutable(t, filepath.Join(stub, "printf.exe"), printf)
		check("native printf", program, args, "PATH="+stub+";"+os.Getenv("PATH"))
		// PATH can offer the bash.exe that starts WSL first.
		shells = ""
		if bash := d.gitBash(t); bash != "" {
			shells = filepath.Dir(bash) + ";" + filepath.Join(filepath.Dir(bash), "..", "usr", "bin")
		}
	}
	for _, name := range []string{"sh", "bash", "dash"} {
		shell, err := hookutiltest.FindInterpreter(name, shells)
		if err != nil {
			t.Logf("%s not checked: %v", name, err)
			continue
		}
		check(name, shell, []string{"-c", d.guard.Command})
	}
}

// gitBash returns the Git Bash that Claude Code's session start uses, or "" when there is none.
func (d *directInstall) gitBash(t *testing.T) string {
	t.Helper()
	all, err := registration.Read(d.hooksDir)
	if err != nil {
		t.Fatal(err)
	}
	program, _ := d.hostCommand(t, shippedCommand(t, all, surface.ClaudeCode, "startup"))
	if !filepath.IsAbs(program) {
		return ""
	}
	return program
}

// assertStartShells runs Claude Code's session-start text in each shell that its Windows host may choose.
func (d *directInstall) assertStartShells(t *testing.T) {
	t.Helper()
	input := []byte(`{"source":"startup"}`)
	check := func(name, program string, args ...string) {
		t.Helper()
		got := d.launch(t, program, append(args, d.start.Command), input, "AGX_NO_FETCH=1")
		t.Logf("%s: exit %d", name, got.exit)
		assertAnswer(t, got, d.probes("startup")[0])
	}
	check("Windows PowerShell", "powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command")
	if pwsh, err := exec.LookPath("pwsh"); err == nil {
		check("PowerShell 7", pwsh, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command")
	} else {
		t.Logf("PowerShell 7 not checked: %v", err)
	}
	if bash := d.gitBash(t); bash != "" {
		check("Git Bash", bash, "-c")
	} else {
		t.Log("Git Bash not checked: not installed")
	}
}

// assertAnswer compares the exit code and the document on stdout.
func assertAnswer(t *testing.T, got directResult, want compatibilityProbe) {
	t.Helper()
	ok := !got.notFound && got.exit == want.status
	if want.stdout == nil {
		ok = ok && got.stdout == ""
	} else {
		var document any
		ok = ok && json.Unmarshal([]byte(got.stdout), &document) == nil && reflect.DeepEqual(document, want.stdout)
	}
	if !ok {
		t.Fatalf("%s: got %+v, want exit %d and %v", want.name, got, want.status, want.stdout)
	}
}

func removeFile(t *testing.T, path string) {
	t.Helper()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
}
