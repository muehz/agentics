package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hookutil/hookutiltest"
)

func envFrom(vars map[string]string) func(string) string {
	return func(key string) string { return vars[key] }
}

// installedRuntime lays out hooks/bin/<name> under a temporary root and
// returns the hooks directory and the installed path.
func installedRuntime(t *testing.T, name string) (string, string) {
	t.Helper()
	hooks := filepath.Join(t.TempDir(), "hooks")
	installed := filepath.Join(hooks, "bin", name)
	if err := os.MkdirAll(filepath.Dir(installed), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(installed, []byte("runtime"), 0o755); err != nil {
		t.Fatal(err)
	}
	return hooks, installed
}

func TestRuntimePathMatchesInstalledByIdentity(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("the resolver spells the installation differently only on Windows")
	}
	const name = "agx-windows-amd64.exe"
	hooks, installed := installedRuntime(t, name)
	// Windows paths ignore case, so a resolver may print the installation in
	// another casing; only the file's identity connects the two spellings.
	spelled := filepath.Join(strings.ToUpper(filepath.Dir(installed)), name)
	if spelled == installed {
		t.Fatalf("respelling %q left it unchanged", installed)
	}
	got, err := runtimePath([]byte(spelled+"\n"), hooks, t.TempDir(), name)
	if err != nil || got != installed {
		t.Fatalf("runtimePath(%q) = %q, %v; want the installed spelling %q", spelled, got, err, installed)
	}
	other := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(other, []byte("runtime"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got, err := runtimePath([]byte(other+"\n"), hooks, t.TempDir(), name); err == nil {
		t.Fatalf("runtimePath accepted an unrelated file %q as %q", other, got)
	}
}

func TestRuntimePathDoesNotStatRemotePaths(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("UNC and device paths are absolute only on Windows")
	}
	const name = "agx-windows-amd64.exe"
	hooks, installed := installedRuntime(t, name)
	var statted []string
	old := statFile
	t.Cleanup(func() { statFile = old })
	// The stub answers without touching the file system, so no network
	// session is opened even when the guard is missing.
	statFile = func(path string) (os.FileInfo, error) {
		statted = append(statted, path)
		return nil, os.ErrNotExist
	}
	for _, remote := range []string{
		`\\host\share\` + name,
		`\\?\UNC\host\share\` + name,
		`\\.\pipe\` + name,
		`//host/share/` + name,
	} {
		statted = nil
		if got, err := runtimePath([]byte(remote+"\n"), hooks, t.TempDir(), name); err == nil {
			t.Fatalf("runtimePath accepted %q as %q", remote, got)
		}
		if len(statted) != 0 {
			t.Fatalf("runtimePath stat'ed %q for the response %q", statted, remote)
		}
	}
	// The stub is reached for a local drive path, so its silence above is the
	// guard's doing.
	statted = nil
	spelled := filepath.Join(strings.ToUpper(filepath.Dir(installed)), name)
	runtimePath([]byte(spelled+"\n"), hooks, t.TempDir(), name)
	if len(statted) == 0 {
		t.Fatalf("runtimePath did not stat the local path %q", spelled)
	}
}

func TestBinaryNameSelection(t *testing.T) {
	cases := []struct {
		name string
		vars map[string]string
		want string
	}{
		{"identifier ARMv8", map[string]string{"PROCESSOR_ARCHITECTURE": "AMD64", "PROCESSOR_IDENTIFIER": "ARMv8 (64-bit) Family 8"}, "agx-windows-arm64.exe"},
		{"identifier lowercase armv8", map[string]string{"PROCESSOR_ARCHITECTURE": "AMD64", "PROCESSOR_IDENTIFIER": "armv8 (64-bit) Family 8"}, "agx-windows-arm64.exe"},
		{"architecture ARM64", map[string]string{"PROCESSOR_ARCHITECTURE": "ARM64"}, "agx-windows-arm64.exe"},
		{"architecture lowercase arm64", map[string]string{"PROCESSOR_ARCHITECTURE": "arm64"}, "agx-windows-arm64.exe"},
		{"WOW64 architecture ARM64", map[string]string{"PROCESSOR_ARCHITECTURE": "AMD64", "PROCESSOR_ARCHITEW6432": "ARM64"}, "agx-windows-arm64.exe"},
		{"AMD64", map[string]string{"PROCESSOR_ARCHITECTURE": "AMD64", "PROCESSOR_IDENTIFIER": "Intel64 Family 6 Model 154"}, "agx-windows-amd64.exe"},
		{"all unset", map[string]string{}, "agx-windows-amd64.exe"},
		{"short identifier", map[string]string{"PROCESSOR_IDENTIFIER": "ARM"}, "agx-windows-amd64.exe"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := binaryName("windows", "amd64", envFrom(tc.vars))
			if err != nil {
				t.Fatalf("binaryName: unexpected error %v", err)
			}
			if got != tc.want {
				t.Fatalf("binaryName = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestBinaryNameNoPlatform(t *testing.T) {
	got, err := binaryName("linux", "amd64", envFrom(map[string]string{"PROCESSOR_ARCHITECTURE": "ARM64"}))
	if err == nil {
		t.Fatalf("binaryName = %q, want an error", got)
	}
	if err.Error() != "agx: no binary for this platform (linux-amd64)" {
		t.Fatalf("error = %q", err.Error())
	}
}

// layout returns a plugin root with the launcher's expected position inside
// it and the path the launcher resolves for an amd64 Windows host.
func layout(t *testing.T) (launcherPath, binaryPath string) {
	t.Helper()
	root := t.TempDir()
	return filepath.Join(root, "bin", "agx.exe"), filepath.Join(root, "hooks", "bin", "agx-windows-amd64.exe")
}

func runInProcess(t *testing.T, launcherPath string, vars map[string]string, goos string) (int, string, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := run(launch{
		args:       []string{"flow", "status"},
		getenv:     envFrom(vars),
		executable: func() (string, error) { return launcherPath, nil },
		goos:       goos,
		goarch:     "amd64",
		stdin:      strings.NewReader(""),
		stdout:     &stdout,
		stderr:     &stderr,
	})
	return code, stdout.String(), stderr.String()
}

func TestRunPrintsDigestWithoutStartingBinary(t *testing.T) {
	launcherPath, binaryPath := layout(t)
	code, stdout, stderr := runInProcess(t, launcherPath, map[string]string{"AGX_SOURCE_DIGEST": "1"}, "windows")
	if code != 0 {
		t.Fatalf("exit = %d, want 0 (stderr %q)", code, stderr)
	}
	want := sourceDigest + "\nbuilt-by " + runtime.Version() + "\n"
	if stdout != want {
		t.Fatalf("stdout = %q, want %q", stdout, want)
	}
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty: the binary at %s must not be started", stderr, binaryPath)
	}
}

// A value left in a session's environment must not replace a hook's answer. The
// installation has no runtime, so an attempt to run the guard is a provisioning
// failure and never the provenance print.
func TestRunPrintsDigestOnlyOutsideHookCalls(t *testing.T) {
	provenance := sourceDigest + "\nbuilt-by " + runtime.Version() + "\n"
	for _, tc := range []struct {
		args     []string
		hookCall bool
	}{
		{nil, false},
		{[]string{"help"}, false},
		{[]string{"codex"}, false},
		{[]string{"flow"}, false},
		{[]string{"flow", "log", "x"}, false},
		{[]string{"codex", "pre-tool"}, true},
		{[]string{"claude-code", "command-guardian", "--mode", "block"}, true},
	} {
		t.Run(strings.Join(tc.args, " "), func(t *testing.T) {
			launcherPath, _ := layout(t)
			var stdout, stderr bytes.Buffer
			code := run(launch{
				args:       tc.args,
				getenv:     envFrom(map[string]string{"AGX_SOURCE_DIGEST": "1"}),
				executable: func() (string, error) { return launcherPath, nil },
				goos:       "windows",
				goarch:     "amd64",
				stdin:      strings.NewReader(""),
				stdout:     &stdout,
				stderr:     &stderr,
			})
			if tc.hookCall {
				if code != 126 || stdout.Len() != 0 || !strings.Contains(stderr.String(), "cannot provision runtime") {
					t.Fatalf("exit %d stdout %q stderr %q, want an attempt to run the guard", code, stdout.String(), stderr.String())
				}
			} else if code != 0 || stdout.String() != provenance || stderr.Len() != 0 {
				t.Fatalf("exit %d stdout %q stderr %q, want the provenance print", code, stdout.String(), stderr.String())
			}
		})
	}
}

func TestRunDigestNeedsExactlyOne(t *testing.T) {
	launcherPath, _ := layout(t)
	code, stdout, stderr := runInProcess(t, launcherPath, map[string]string{"AGX_SOURCE_DIGEST": "true"}, "windows")
	if code != 126 || stdout != "" || !strings.Contains(stderr, "cannot provision runtime") {
		t.Fatalf("exit %d stdout %q stderr %q: a value other than 1 must attempt provisioning", code, stdout, stderr)
	}
}

func TestRunNoPlatform(t *testing.T) {
	launcherPath, _ := layout(t)
	code, stdout, stderr := runInProcess(t, launcherPath, nil, "linux")
	if code != 126 {
		t.Fatalf("exit = %d, want 126", code)
	}
	if stdout != "" || stderr != "agx: no binary for this platform (linux-amd64)\n" {
		t.Fatalf("stdout %q stderr %q", stdout, stderr)
	}
}

func TestRunCannotLocateLauncher(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run(launch{
		getenv:     envFrom(nil),
		executable: func() (string, error) { return "", errors.New("no path") },
		goos:       "windows",
		goarch:     "amd64",
		stdin:      strings.NewReader(""),
		stdout:     &stdout,
		stderr:     &stderr,
	})
	if code != 126 || !strings.HasPrefix(stderr.String(), "agx: cannot run agx-windows-amd64.exe: ") {
		t.Fatalf("exit %d stderr %q", code, stderr.String())
	}
}

// stubSource is the stand-in for the agx binary. STUB_MODE picks what it
// proves: argv arrives intact, stdin is shared, or an interrupt reaches it
// while the launcher survives.
const stubSource = `package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/signal"
)

func main() {
	switch os.Getenv("STUB_MODE") {
	case "args":
		json.NewEncoder(os.Stdout).Encode(os.Args[1:])
		os.Exit(7)
	case "stdin":
		io.Copy(os.Stdout, os.Stdin)
	case "cwd":
        dir,_:=os.Getwd()
        fmt.Println(dir)
    case "wide":
		os.Exit(300)
	case "interrupt":
		ch := make(chan os.Signal, 1)
		signal.Notify(ch, os.Interrupt)
		fmt.Println("ready")
		<-ch
		os.Exit(9)
	default:
		os.Exit(70)
	}
}
`

// driverSource starts the launcher in its own process group, waits for the
// stub's readiness line, sends CTRL_BREAK_EVENT to that group and reports the
// launcher's exit code. It runs as a separate console process so the test
// works whether or not the test process owns a console: a console program
// started from a console-less parent gets a console of its own, which the
// launcher then inherits.
const driverSource = `package main

import (
	"bufio"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

func main() {
	cmd := exec.Command(os.Args[1])
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: syscall.CREATE_NEW_PROCESS_GROUP}
	cmd.Stderr = os.Stderr
	out, err := cmd.StdoutPipe()
	if err != nil {
		fmt.Println("ERROR", err)
		os.Exit(1)
	}
	if err := cmd.Start(); err != nil {
		fmt.Println("ERROR", err)
		os.Exit(1)
	}
	ready := make(chan string, 1)
	go func() {
		line, _ := bufio.NewReader(out).ReadString('\n')
		ready <- strings.TrimSpace(line)
	}()
	select {
	case line := <-ready:
		if line != "ready" {
			fmt.Println("ERROR readiness line", line)
			cmd.Process.Kill()
			os.Exit(1)
		}
	case <-time.After(30 * time.Second):
		fmt.Println("ERROR no readiness line")
		cmd.Process.Kill()
		os.Exit(1)
	}
	gen := syscall.NewLazyDLL("kernel32.dll").NewProc("GenerateConsoleCtrlEvent")
	if r, _, err := gen.Call(syscall.CTRL_BREAK_EVENT, uintptr(cmd.Process.Pid)); r == 0 {
		fmt.Println("SKIP GenerateConsoleCtrlEvent failed:", err)
		cmd.Process.Kill()
		os.Exit(0)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case <-done:
		fmt.Println("EXIT", cmd.ProcessState.ExitCode())
	case <-time.After(30 * time.Second):
		cmd.Process.Kill()
		fmt.Println("SKIP the break event never arrived: the process has no usable console")
	}
}
`

func goTool(t *testing.T) string {
	t.Helper()
	path, err := exec.LookPath("go")
	if err != nil {
		t.Fatalf("go command not found: %v", err)
	}
	return path
}

func buildSource(t *testing.T, source, out string) {
	t.Helper()
	dir := t.TempDir()
	file := filepath.Join(dir, "main.go")
	if err := os.WriteFile(file, []byte(source), 0o644); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(goTool(t), "build", "-o", out, file)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build %s: %v\n%s", out, err, output)
	}
}

func copyFile(t *testing.T, from, to string) {
	t.Helper()
	data, err := os.ReadFile(from)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(to, data, 0o755); err != nil {
		t.Fatal(err)
	}
}

// childEnv pins the processor variables so the selected binary name does not
// depend on the host the test runs on.
func childEnv(extra ...string) []string {
	var env []string
	for _, kv := range os.Environ() {
		key, _, _ := strings.Cut(kv, "=")
		switch strings.ToUpper(key) {
		case "PROCESSOR_ARCHITECTURE", "PROCESSOR_ARCHITEW6432", "PROCESSOR_IDENTIFIER", "STUB_MODE", "AGX_SOURCE_DIGEST":
			continue
		}
		env = append(env, kv)
	}
	env = append(env, "PROCESSOR_ARCHITECTURE=AMD64", "PROCESSOR_IDENTIFIER=Intel64 Family 6 Model 154")
	return append(append(env, "AGX_NO_FETCH=1"), extra...)
}

func childBinaryName(t *testing.T, env []string) string {
	t.Helper()
	vars := map[string]string{}
	for _, kv := range env {
		key, value, _ := strings.Cut(kv, "=")
		vars[strings.ToUpper(key)] = value
	}
	name, err := binaryName("windows", runtime.GOARCH, envFrom(vars))
	if err != nil {
		t.Fatal(err)
	}
	return name
}

func exitCode(t *testing.T, err error) int {
	t.Helper()
	if err == nil {
		return 0
	}
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) {
		t.Fatalf("launcher did not run: %v", err)
	}
	return exitErr.ExitCode()
}

func TestLauncherProcess(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skipf("the launcher process runs only on Windows; this host is %s", runtime.GOOS)
	}
	built := t.TempDir()
	launcherBuild := filepath.Join(built, "agx.exe")
	stubBuild := filepath.Join(built, "stub.exe")
	cmd := exec.Command(goTool(t), "build", "-o", launcherBuild, ".")
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build launcher: %v\n%s", err, output)
	}
	buildSource(t, stubSource, stubBuild)

	// install lays out a plugin root and returns the launcher path and the
	// path the launcher will select for env.
	install := func(t *testing.T, env []string, stub string) (string, string) {
		root := t.TempDir()
		launcher := filepath.Join(root, "bin", "agx.exe")
		copyFile(t, launcherBuild, launcher)
		binary := filepath.Join(root, "hooks", "bin", childBinaryName(t, env))
		if stub != "" {
			copyFile(t, stub, binary)
		}
		hooks := filepath.Join(root, "hooks")
		for _, file := range []string{"run-hook.cmd", "fetch-hook.ps1"} {
			copyFile(t, filepath.Join("..", "..", "..", file), filepath.Join(hooks, file))
		}
		meta := filepath.Join(root, ".claude-plugin")
		if err := os.MkdirAll(meta, 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(meta, "plugin.json"), []byte(`{"version":"1.0.0"}`), 0644); err != nil {
			t.Fatal(err)
		}
		var data []byte
		if stub != "" {
			var err error
			data, err = os.ReadFile(stub)
			if err != nil {
				t.Fatal(err)
			}
		}
		setManifest(t, binary, data)
		return launcher, binary
	}

	t.Run("argv passes through and exit code returns", func(t *testing.T) {
		env := childEnv("STUB_MODE=args")
		launcher, _ := install(t, env, stubBuild)
		args := []string{`say "hi"`, "a&b", "two words", "", `back\slash\`, "plain"}
		cmd := exec.Command(launcher, args...)
		cmd.Env = env
		var stdout, stderr bytes.Buffer
		cmd.Stdout, cmd.Stderr = &stdout, &stderr
		code := exitCode(t, cmd.Run())
		if code != 7 {
			t.Fatalf("exit = %d, want 7 (stderr %q)", code, stderr.String())
		}
		var got []string
		if err := json.Unmarshal(stdout.Bytes(), &got); err != nil {
			t.Fatalf("stub output %q: %v", stdout.String(), err)
		}
		if strings.Join(got, "\x00") != strings.Join(args, "\x00") || len(got) != len(args) {
			t.Fatalf("argv = %q, want %q", got, args)
		}
	})

	t.Run("hook call runs the guard with the provenance variable set", func(t *testing.T) {
		env := childEnv("STUB_MODE=args", "AGX_SOURCE_DIGEST=1")
		launcher, _ := install(t, env, stubBuild)
		cmd := exec.Command(launcher, "codex", "pre-tool")
		cmd.Env = env
		var stdout, stderr bytes.Buffer
		cmd.Stdout, cmd.Stderr = &stdout, &stderr
		if code := exitCode(t, cmd.Run()); code != 7 || stdout.String() != "[\"codex\",\"pre-tool\"]\n" {
			t.Fatalf("exit=%d stdout=%q stderr=%q, want the guard's own answer", code, stdout.String(), stderr.String())
		}
	})

	t.Run("rejects a junction in the resolver path", func(t *testing.T) {
		env := childEnv("STUB_MODE=args")
		launcher, binary := install(t, env, stubBuild)
		hooks := filepath.Dir(filepath.Dir(binary))
		target := filepath.Join(filepath.Dir(hooks), "original-hooks")
		if err := os.Rename(hooks, target); err != nil {
			t.Fatal(err)
		}
		hookutiltest.JunctionOrSkip(t, target, hooks)
		cmd := exec.Command(launcher, "help")
		cmd.Env = env
		out, err := cmd.CombinedOutput()
		if exitCode(t, err) != 126 || !strings.Contains(string(out), "unsafe installed path") {
			t.Fatalf("resolver junction: %v: %s", err, out)
		}
	})
	t.Run("rejects an unrelated system root", func(t *testing.T) {
		env := childEnv("STUB_MODE=args")
		launcher, _ := install(t, env, stubBuild)
		cmd := exec.Command(launcher, "help")
		cmd.Env = append(env, "SystemRoot="+t.TempDir())
		out, err := cmd.CombinedOutput()
		if exitCode(t, err) != 126 || !strings.Contains(string(out), "untrusted Windows system root") {
			t.Fatalf("system root: %v: %s", err, out)
		}
	})
	t.Run("runtime inherits caller directory", func(t *testing.T) {
		env := childEnv("STUB_MODE=cwd")
		launcher, _ := install(t, env, stubBuild)
		cmd := exec.Command(launcher)
		cmd.Dir, cmd.Env = t.TempDir(), env
		out, err := cmd.CombinedOutput()
		if err != nil || strings.TrimSpace(string(out)) != cmd.Dir {
			t.Fatalf("cwd=%q want %q: %v", out, cmd.Dir, err)
		}
	})

	t.Run("stdin reaches the binary", func(t *testing.T) {
		env := childEnv("STUB_MODE=stdin")
		launcher, _ := install(t, env, stubBuild)
		cmd := exec.Command(launcher)
		cmd.Env = env
		cmd.Stdin = strings.NewReader("line one\nline two\n")
		var stdout, stderr bytes.Buffer
		cmd.Stdout, cmd.Stderr = &stdout, &stderr
		if code := exitCode(t, cmd.Run()); code != 0 {
			t.Fatalf("exit = %d (stderr %q)", code, stderr.String())
		}
		if stdout.String() != "line one\nline two\n" {
			t.Fatalf("stdout = %q", stdout.String())
		}
	})

	t.Run("exit code above 255 returns whole", func(t *testing.T) {
		env := childEnv("STUB_MODE=wide")
		launcher, _ := install(t, env, stubBuild)
		cmd := exec.Command(launcher)
		cmd.Env = env
		if code := exitCode(t, cmd.Run()); code != 300 {
			t.Fatalf("exit = %d, want 300", code)
		}
	})

	t.Run("missing binary", func(t *testing.T) {
		env := childEnv()
		launcher, _ := install(t, env, "")
		cmd := exec.Command(launcher, "flow")
		cmd.Env = env
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		if code := exitCode(t, cmd.Run()); code != 126 {
			t.Fatalf("exit = %d, want 126", code)
		}
		if !strings.Contains(stderr.String(), "cannot provision runtime") {
			t.Fatalf("stderr = %q", stderr.String())
		}
	})

	t.Run("binary that cannot start", func(t *testing.T) {
		env := childEnv()
		launcher, binary := install(t, env, "")
		if err := os.MkdirAll(filepath.Dir(binary), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(binary, []byte("this is text, not a program\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		setManifest(t, binary, []byte("this is text, not a program\n"))
		cmd := exec.Command(launcher)
		cmd.Env = env
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		if code := exitCode(t, cmd.Run()); code != 126 {
			t.Fatalf("exit = %d, want 126", code)
		}
		prefix := "agx: cannot run " + binary + ": "
		if !strings.HasPrefix(stderr.String(), prefix) {
			t.Fatalf("stderr = %q, want prefix %q", stderr.String(), prefix)
		}
	})

	t.Run("Ctrl+C leaves the launcher waiting for the binary", func(t *testing.T) {
		env := childEnv("STUB_MODE=interrupt")
		launcher, _ := install(t, env, stubBuild)
		driver := filepath.Join(t.TempDir(), "driver.exe")
		buildSource(t, driverSource, driver)
		cmd := exec.Command(driver, launcher)
		cmd.Env = env
		var stdout, stderr bytes.Buffer
		cmd.Stdout, cmd.Stderr = &stdout, &stderr
		if err := cmd.Run(); err != nil {
			t.Fatalf("driver: %v\nstdout %q\nstderr %q", err, stdout.String(), stderr.String())
		}
		line, _ := bufio.NewReader(&stdout).ReadString('\n')
		line = strings.TrimSpace(line)
		if reason, ok := strings.CutPrefix(line, "SKIP "); ok {
			t.Skipf("cannot deliver a console control event: %s", reason)
		}
		got, ok := strings.CutPrefix(line, "EXIT ")
		if !ok {
			t.Fatalf("driver output %q (stderr %q)", line, stderr.String())
		}
		if code, err := strconv.Atoi(got); err != nil || code != 9 {
			t.Fatalf("launcher exit = %s, want 9: the launcher must survive the interrupt and return the binary's code (stderr %q)", got, stderr.String())
		}
	})
}

func setManifest(t *testing.T, binary string, data []byte) {
	t.Helper()
	line := fmt.Sprintf("%x  bin/%s\n", sha256.Sum256(data), filepath.Base(binary))
	if err := os.WriteFile(filepath.Join(filepath.Dir(filepath.Dir(binary)), "SHA256SUMS"), []byte(line), 0644); err != nil {
		t.Fatal(err)
	}
}
