package conformance

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hookbuild"
	"github.com/muehz/agentics/hooks/go/internal/hookutil/hookutiltest"
	"github.com/muehz/agentics/hooks/go/internal/hosttest"
)

// launcherArgs reach the agx binary through each launcher unchanged. They
// carry the characters cmd.exe, MSYS and sh each rewrite when quoting is
// wrong. None starts with "/": MSYS rewrites such arguments as paths when it
// starts a native program, which is the host's behavior, not the launcher's.
var launcherArgs = []string{
	`say "hi"`,
	"a&b",
	"x|y",
	"out>file",
	"caret^up",
	"%PATH%",
	"$(id)",
	`back\"quote`,
	`trailing\`,
	"",
	"two words",
	"plain",
	"--flag=value",
}

// launcherBinaries are every name bin/agx can select.
var launcherBinaries = []string{
	"agx-darwin-amd64",
	"agx-darwin-arm64",
	"agx-linux-amd64",
	"agx-linux-arm64",
	"agx-windows-amd64.exe",
	"agx-windows-arm64.exe",
}

const launcherStubSource = `package main

import (
	"encoding/json"
	"os"
)

func main() {
	_ = json.NewEncoder(os.Stdout).Encode(os.Args[1:])
	os.Exit(7)
}
`

// launcherScript returns the repository's bin/agx bytes.
func launcherScript(t *testing.T) []byte {
	t.Helper()
	script, err := os.ReadFile(filepath.Join(hosttest.Checkout(t), "bin", "agx"))
	if err != nil {
		t.Fatalf("read bin/agx: %v", err)
	}
	return script
}

// launcherTree writes bin/agx into a fresh plugin root and returns the root.
// Nothing touches the repository's bin/ or hooks/bin/.
func launcherTree(t *testing.T, script []byte) string {
	t.Helper()
	root := t.TempDir()
	for _, dir := range []string{"bin", filepath.Join("hooks", "bin")} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "bin", "agx"), script, 0o755); err != nil {
		t.Fatal(err)
	}
	return root
}

// launcherStub builds the argv-printing stub with the go on PATH, which
// go test points at the module's toolchain.
func launcherStub(t *testing.T) []byte {
	t.Helper()
	if testing.Short() {
		t.Skip("-short: the launcher argv cases build Go programs")
	}
	goBin, err := exec.LookPath("go")
	if err != nil {
		t.Skip("go not on PATH")
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "stub.go"), []byte(launcherStubSource), 0o644); err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(dir, "stub")
	cmd := exec.Command(goBin, "build", "-o", out, "stub.go")
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build stub: %v\n%s", err, output)
	}
	stub, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	return stub
}

// installLauncherStub writes the stub under every binary name so the
// selection on the test host does not decide whether the argv case runs.
func installLauncherStub(t *testing.T, root string, stub []byte) {
	t.Helper()
	for _, file := range []string{"run-hook.cmd", "fetch-hook.ps1"} {
		data, err := os.ReadFile(filepath.Join(hosttest.Checkout(t), "hooks", file))
		if err != nil {
			t.Fatal(err)
		}
		writeRel(t, root, "hooks/"+file, string(data))
	}
	writeRel(t, root, ".claude-plugin/plugin.json", `{"version":"1.2.3"}`)
	var manifest strings.Builder
	digest := sha256.Sum256(stub)
	for _, name := range launcherBinaries {
		fmt.Fprintf(&manifest, "%x  bin/%s\n", digest, name)
		if err := os.WriteFile(filepath.Join(root, "hooks", "bin", name), stub, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	writeRel(t, root, "hooks/SHA256SUMS", manifest.String())
}

// Match the dispatcher to the asset the fixture serves, even when the Go
// test process is running under emulation on an ARM64 Windows machine.
func launcherProcessorEnv(name string) []string {
	target := hookbuild.ContractTargets[name]
	if target[0] != "windows" {
		return nil
	}
	// Translated x64 launchers also consult the processor identifier.
	// Give them the same architecture through both inputs.
	identifier := "Intel64"
	if target[1] == "arm64" {
		identifier = "ARMv8"
	}
	return []string{
		"PROCESSOR_ARCHITECTURE=" + strings.ToUpper(target[1]),
		"PROCESSOR_ARCHITEW6432=",
		"PROCESSOR_IDENTIFIER=" + identifier,
	}
}

func launcherEnv(name string) []string {
	var env []string
	for _, kv := range os.Environ() {
		key, _, _ := strings.Cut(kv, "=")
		upper := strings.ToUpper(key)
		if strings.HasPrefix(upper, "CLAUDE_") || strings.HasPrefix(upper, "CODEX_") ||
			strings.HasPrefix(upper, "COPILOT_") || strings.HasPrefix(upper, "ANTIGRAVITY_") ||
			strings.HasPrefix(upper, "AGX_") || upper == "PROCESSOR_ARCHITECTURE" ||
			upper == "PROCESSOR_ARCHITEW6432" || upper == "PROCESSOR_IDENTIFIER" {
			continue
		}
		env = append(env, kv)
	}
	return append(env, launcherProcessorEnv(name)...)
}

// shQuote single-quotes s for a generated sh script.
func shQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// gitBashLauncher returns a command that runs root's bin/agx under Git Bash
// with args. Go's Windows command-line quoting does not survive MSYS's
// parsing, so the arguments travel single-quoted inside a generated script,
// and every path is forward-slashed so $0 carries a "/" separator.
func gitBashLauncher(t *testing.T, sh, root string, args []string) *exec.Cmd {
	t.Helper()
	return gitBashLauncherAt(t, sh, filepath.ToSlash(filepath.Join(root, "bin", "agx")), args)
}

// gitBashLauncherAt is gitBashLauncher with the script path given as $0
// exactly, so a caller can pass a native backslash path.
func gitBashLauncherAt(t *testing.T, sh, script string, args []string) *exec.Cmd {
	t.Helper()
	var b strings.Builder
	b.WriteString("exec sh " + shQuote(script))
	for _, arg := range args {
		b.WriteString(" " + shQuote(arg))
	}
	b.WriteString("\n")
	driver := filepath.Join(t.TempDir(), "drive.sh")
	if err := os.WriteFile(driver, []byte(b.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	return exec.Command(sh, filepath.ToSlash(driver))
}

type launcherResult struct {
	exit           int
	stdout, stderr string
}

func runLauncher(t *testing.T, cmd *exec.Cmd) launcherResult {
	t.Helper()
	var stdout, stderr bytes.Buffer
	if cmd.Stdin == nil {
		cmd.Stdin = strings.NewReader("")
	}
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	exit := 0
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		exit = exitErr.ExitCode()
	} else if err != nil {
		t.Fatal(err)
	}
	return launcherResult{exit: exit, stdout: stdout.String(), stderr: stderr.String()}
}

func assertLauncherArgv(t *testing.T, got launcherResult) {
	t.Helper()
	if got.exit != 7 {
		t.Fatalf("exit = %d, want the stub's 7 (stdout %q, stderr %q)", got.exit, got.stdout, got.stderr)
	}
	var argv []string
	if err := json.Unmarshal([]byte(got.stdout), &argv); err != nil {
		t.Fatalf("stub output %q: %v", got.stdout, err)
	}
	if len(argv) != len(launcherArgs) {
		t.Fatalf("argv = %q, want %q", argv, launcherArgs)
	}
	for i := range launcherArgs {
		if argv[i] != launcherArgs[i] {
			t.Errorf("arg %d = %q, want %q", i, argv[i], launcherArgs[i])
		}
	}
}

func TestLauncherPassesArgvThroughSh(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("/bin/sh is the non-Windows entry; Windows runs the Git Bash case")
	}
	script := launcherScript(t)
	stub := launcherStub(t)
	root := launcherTree(t, script)
	installLauncherStub(t, root, stub)
	cmd := exec.Command("/bin/sh", append([]string{filepath.Join(root, "bin", "agx")}, launcherArgs...)...)
	assertLauncherArgv(t, runLauncher(t, cmd))
}

// rebuildLauncher builds the agx launcher from hooksDir into outDir, and fails
// the test on the error and on a failed launcher build. Rebuild reports a failed
// target in its Result, and the launcher's error carries the go command's
// output.
func rebuildLauncher(t *testing.T, hooksDir, goBin, outDir string) {
	t.Helper()
	res, err := hookbuild.Rebuild(hookbuild.Request{SourceDir: hooksDir, GoBin: goBin, OutDir: outDir, Launcher: true})
	if err != nil {
		t.Fatal(err)
	}
	if res.Launcher.Err != nil {
		t.Fatal(res.Launcher.Err)
	}
}

func TestLauncherPassesArgvThroughExe(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("bin/agx.exe is the native Windows entry")
	}
	stub := launcherStub(t)
	root := launcherTree(t, nil)
	installLauncherStub(t, root, stub)
	goBin, err := exec.LookPath("go")
	if err != nil {
		t.Skip("go not on PATH")
	}
	hooksDir := filepath.Join(hosttest.Checkout(t), "hooks", "go")
	exe := filepath.Join(root, filepath.FromSlash(hookbuild.LauncherOutput))
	rebuildLauncher(t, hooksDir, goBin, filepath.Dir(exe))
	cmd := exec.Command(exe, launcherArgs...)
	cmd.Env = launcherEnv(hookbuild.HostBinary(runtime.GOOS, runtime.GOARCH))
	assertLauncherArgv(t, runLauncher(t, cmd))
}

func TestLauncherPassesArgvThroughGitBash(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Git Bash runs bin/agx only on Windows")
	}
	sh := hookutiltest.RequireInterpreter(t, "sh")
	script := launcherScript(t)
	stub := launcherStub(t)
	root := launcherTree(t, script)
	installLauncherStub(t, root, stub)
	cmd := gitBashLauncher(t, sh, root, launcherArgs)
	cmd.Env = launcherEnv(hookbuild.HostBinary(runtime.GOOS, runtime.GOARCH))
	assertLauncherArgv(t, runLauncher(t, cmd))
}

// TestLauncherPassesArgvThroughGitBashBackslashPath runs bin/agx with $0 as
// a native Windows path, the form a Windows caller hands Git Bash, so the
// plugin root must come from splitting $0 on a backslash.
func TestLauncherPassesArgvThroughGitBashBackslashPath(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Git Bash runs bin/agx only on Windows")
	}
	sh := hookutiltest.RequireInterpreter(t, "sh")
	script := launcherScript(t)
	stub := launcherStub(t)
	root := launcherTree(t, script)
	installLauncherStub(t, root, stub)
	native := filepath.Join(root, "bin", "agx")
	if strings.Contains(native, "/") {
		t.Fatalf("native path %q holds a forward slash", native)
	}
	cmd := gitBashLauncherAt(t, sh, native, launcherArgs)
	cmd.Env = launcherEnv(hookbuild.HostBinary(runtime.GOOS, runtime.GOARCH))
	assertLauncherArgv(t, runLauncher(t, cmd))
}

// Each install has its own release server and cache. Direct calls run outside
// the install with provider-specific environment removed.
func TestLauncherDirectProvision(t *testing.T) {
	for _, surface := range launcherSurfaces() {
		for _, state := range []string{"cold", "preseed", "provider-warmed", "offline miss"} {
			t.Run(surface+"/"+state, func(t *testing.T) {
				f := newFetchFixture(t)
				root := filepath.Dir(f.hooksDir)
				installLauncherEntry(t, root, surface)
				if state == "preseed" {
					if err := os.WriteFile(filepath.Join(f.hooksDir, "bin", f.name), f.binary, 0755); err != nil {
						t.Fatal(err)
					}
				}
				if state == "provider-warmed" {
					providerEnv := append(launcherProcessorEnv(f.name), "CLAUDE_PLUGIN_ROOT="+root, "CLAUDE_PLUGIN_DATA="+t.TempDir())
					code, _, diag := f.dispatch(t, providerEnv, "claude-code", "command-guardian")
					if code != 1 || f.requests.Load() != 2 {
						t.Fatalf("provider warm-up: exit %d, requests %d, stderr %q", code, f.requests.Load(), diag)
					}
				}
				before := f.requests.Load()
				cmd := launchCommand(t, root, surface, "help")
				cmd.Dir = t.TempDir()
				cmd.Env = append(launcherEnv(f.name), f.cacheEnv...)
				cmd.Env = append(cmd.Env, "AGX_RELEASE_URL="+f.server.URL)
				if state != "cold" {
					cmd.Env = append(cmd.Env, "AGX_NO_FETCH=1")
				}
				got := runLauncher(t, cmd)
				if state == "offline miss" {
					if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, "provision") {
						t.Fatalf("offline: %+v", got)
					}
				} else if got.exit != 0 || !strings.Contains(got.stdout, "agx") {
					t.Fatalf("direct help: %+v", got)
				}
				if state == "provider-warmed" {
					payload, err := os.ReadFile(filepath.Join(hosttest.Checkout(t), "hooks", "go", "surfaces", "claude-code", "payloads", "pre-tool-use-dangerous.json"))
					if err != nil {
						t.Fatal(err)
					}
					guard := launchCommand(t, root, surface, "claude-code", "command-guardian", "--mode", "block")
					guard.Env, guard.Dir, guard.Stdin = cmd.Env, cmd.Dir, bytes.NewReader(payload)
					if result := runLauncher(t, guard); result.exit != 2 || result.stdout != "" || !strings.Contains(result.stderr, "destructive_file_ops") {
						t.Fatalf("direct guard: %+v", result)
					}
				}
				want := int64(0)
				if state == "cold" {
					want = 2
				}
				if n := f.requests.Load() - before; n != want {
					t.Fatalf("direct requests = %d, want %d", n, want)
				}
			})
		}
	}
}

func TestLauncherTrustsOnlyInstalledChecksums(t *testing.T) {
	shipped := string(buildRecordRead(t, hosttest.Checkout(t), "hooks/SHA256SUMS"))
	for _, surface := range launcherSurfaces() {
		for _, source := range []string{"build record", "release server"} {
			t.Run(surface+"/"+source, func(t *testing.T) {
				f := fetchFixtureForRuntime(t, true)
				root := filepath.Dir(f.hooksDir)
				installLauncherEntry(t, root, surface)
				writeRel(t, root, "hooks/SHA256SUMS", shipped)
				digest := fmt.Sprintf("%x", sha256.Sum256(f.binary))
				end := strings.Index(shipped, "  bin/"+f.name+"\n")
				if end < len(digest) || shipped[end-len(digest):end] == digest {
					t.Fatalf("need a shipped digest distinct from the local %s", f.name)
				}
				local := shipped[:end-len(digest)] + digest + shipped[end:]
				env := append(launcherEnv(f.name), f.cacheEnv...)
				want := "cannot provision runtime"
				var downloads, sums atomic.Int64
				if source == "build record" {
					writeRel(t, root, "hooks/BUILD-SHA256SUMS", local)
					if err := os.WriteFile(filepath.Join(f.hooksDir, "bin", f.name), f.binary, 0755); err != nil {
						t.Fatal(err)
					}
					env = append(env, "AGX_NO_FETCH=1", "AGX_RELEASE_URL="+f.server.URL)
				} else {
					server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						switch r.URL.Path {
						case "/v" + fetchFixtureVersion + "/" + f.name:
							downloads.Add(1)
							w.Write(f.binary)
						case "/v" + fetchFixtureVersion + "/SHA256SUMS":
							sums.Add(1)
							fmt.Fprint(w, strings.ReplaceAll(local, "  bin/", "  "))
						default:
							http.NotFound(w, r)
						}
					}))
					t.Cleanup(server.Close)
					env = append(env, "AGX_RELEASE_URL="+server.URL)
					want = "v" + fetchFixtureVersion + " SHA256SUMS does not match hooks/SHA256SUMS"
				}
				help := func() launcherResult {
					cmd := launchCommand(t, root, surface, "help")
					cmd.Dir, cmd.Env = t.TempDir(), env
					return runLauncher(t, cmd)
				}
				if got := help(); got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, want) {
					t.Fatalf("expected rejection with %q, got %+v", want, got)
				}
				var wantSums int64
				if source == "release server" {
					wantSums = 1
				}
				if f.requests.Load() != 0 || sums.Load() != wantSums || downloads.Load() != 0 {
					t.Fatalf("offline requests %d, remote sums %d, downloads %d", f.requests.Load(), sums.Load(), downloads.Load())
				}
				if entries := f.cacheEntries(t); len(entries) != 0 {
					t.Fatalf("rejected runtime left cache entries %v", entries)
				}
				if string(buildRecordRead(t, root, "hooks/SHA256SUMS")) != shipped {
					t.Fatal("launcher changed the installed checksums")
				}
				// Change only the installed trust record to prove the same bytes run.
				writeRel(t, root, "hooks/SHA256SUMS", local)
				if got := help(); got.exit != 0 || !strings.Contains(got.stdout, "agx flow") {
					t.Fatalf("verified runtime did not run: %+v", got)
				}
			})
		}
	}
}

func launcherSurfaces() []string {
	if runtime.GOOS == "windows" {
		return []string{"exe", "git-bash"}
	}
	return []string{"sh"}
}

func installLauncherEntry(t *testing.T, root, surface string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(root, "bin"), 0755); err != nil {
		t.Fatal(err)
	}
	if surface == "exe" {
		rebuildLauncher(t, filepath.Join(hosttest.Checkout(t), "hooks", "go"), "go", filepath.Join(root, "bin"))
		return
	}
	if err := os.WriteFile(filepath.Join(root, "bin", "agx"), launcherScript(t), 0755); err != nil {
		t.Fatal(err)
	}
}

func launchCommand(t *testing.T, root, surface string, args ...string) *exec.Cmd {
	t.Helper()
	switch surface {
	case "exe":
		return exec.Command(filepath.Join(root, "bin", "agx.exe"), args...)
	case "git-bash":
		return gitBashLauncher(t, hookutiltest.RequireInterpreter(t, "sh"), root, args)
	default:
		return exec.Command("/bin/sh", append([]string{filepath.Join(root, "bin", "agx")}, args...)...)
	}
}

func TestLauncherRefusesNonImageBinary(t *testing.T) {
	surface := "sh"
	if runtime.GOOS == "windows" {
		surface = "git-bash"
	}
	for _, tc := range []struct{ name, body, reason string }{
		{"empty", "", "empty file"}, {"text", "echo ran\n", "not an executable image"}, {"short", "M", "not an executable image"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := launcherTree(t, launcherScript(t))
			installLauncherStub(t, root, []byte(tc.body))
			got := runLauncher(t, launchCommand(t, root, surface))
			if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, tc.reason) {
				t.Fatalf("invalid native image: %+v", got)
			}
		})
	}
}

// Exercise an unavailable inspector with a verified, runnable image. The
// installed launcher's system utility lookup is independent of the test PATH.
func TestLauncherFailsClosedWithoutOd(t *testing.T) {
	script := launcherScript(t)
	probe := []byte("command -p od -An -tx1 -N4 ")
	if bytes.Count(script, probe) != 1 {
		t.Fatal("cannot identify the launcher's image inspection command")
	}
	root := launcherTree(t, bytes.Replace(script, probe, []byte("false "), 1))
	installLauncherStub(t, root, launcherStub(t))
	surface := "sh"
	if runtime.GOOS == "windows" {
		surface = "git-bash"
	}
	cmd := launchCommand(t, root, surface, launcherArgs...)
	cmd.Env = append(launcherEnv(hookbuild.HostBinary(runtime.GOOS, runtime.GOARCH)), "AGX_NO_FETCH=1")
	got := runLauncher(t, cmd)
	if got.exit != 126 || got.stdout != "" || !strings.HasSuffix(got.stderr, ": cannot inspect the file\n") {
		t.Fatalf("failed image inspection: %+v", got)
	}
}

// launcherModeExecutable reports whether a `git ls-files -s` line records
// mode 100755. An empty line means the file is untracked.
func launcherModeExecutable(line string) error {
	line = strings.TrimSpace(line)
	if line == "" {
		return errors.New("bin/agx is not tracked")
	}
	if !strings.HasPrefix(line, "100755 ") {
		mode, _, _ := strings.Cut(line, " ")
		return fmt.Errorf("bin/agx is committed with mode %s, want 100755", mode)
	}
	return nil
}

func TestLauncherModeExecutable(t *testing.T) {
	cases := []struct {
		line string
		ok   bool
	}{
		{line: "100755 3b18e512dba79e4c8300dd08aeb37f8e728b8dad 0\tbin/agx\n", ok: true},
		{line: "100644 3b18e512dba79e4c8300dd08aeb37f8e728b8dad 0\tbin/agx\n", ok: false},
		{line: "", ok: false},
	}
	for _, tc := range cases {
		err := launcherModeExecutable(tc.line)
		if (err == nil) != tc.ok {
			t.Errorf("launcherModeExecutable(%q) = %v, want ok=%v", tc.line, err, tc.ok)
		}
	}
}

func TestLauncherCommittedExecutable(t *testing.T) {
	git, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git not on PATH")
	}
	root := hosttest.Checkout(t)
	if err := exec.Command(git, "-C", root, "rev-parse", "--is-inside-work-tree").Run(); err != nil {
		t.Skipf("%s is not a usable git work tree (a source archive or a mounted worktree): %v", root, err)
	}
	out, err := exec.Command(git, "-C", root, "ls-files", "-s", "--", "bin/agx").Output()
	if err != nil {
		t.Fatalf("git ls-files: %v", err)
	}
	if err := launcherModeExecutable(string(out)); err != nil {
		t.Fatal(err)
	}
}

func TestLauncherRejectsMalformedResolution(t *testing.T) {
	stub := launcherStub(t)
	for _, surface := range launcherSurfaces() {
		t.Run(surface, func(t *testing.T) {
			root := launcherTree(t, launcherScript(t))
			installLauncherEntry(t, root, surface)
			installLauncherStub(t, root, stub)
			name := hookbuild.HostBinary(runtime.GOOS, runtime.GOARCH)
			if surface == "exe" || surface == "sh" {
				// Both bin/agx.exe and bin/agx verify local preseed and cache entries
				// directly before invoking run-hook.cmd --provision-only. Mismatching
				// SHA256SUMS forces the fallback resolver path while keeping
				// hooks/bin/<name> in place so the "valid" case still exercises
				// installed-binary path validation.
				writeRel(t, root, "hooks/SHA256SUMS", fmt.Sprintf("%s  bin/%s\n", strings.Repeat("0", 64), name))
			}
			// The real resolver prints the physical path: the POSIX dispatcher prints pwd -P even when TMPDIR names
			// a symlink, and the Windows dispatcher prints the long form of any 8.3 short name. bin/agx
			// compares that spelling with its own pwd -P, and bin/agx.exe, which runs from the spelling it was
			// started with, must accept it as the same file.
			path, err := filepath.EvalSymlinks(filepath.Join(root, "hooks", "bin", name))
			if err != nil {
				t.Fatal(err)
			}
			caller := t.TempDir()
			cacheDir := t.TempDir()
			unrelated := filepath.Join(caller, name)
			if err := os.WriteFile(unrelated, stub, 0755); err != nil {
				t.Fatal(err)
			}
			for _, tc := range []struct {
				name, output string
				status       int
			}{
				{"valid", path + "\n", 0}, {"no LF", path, 0}, {"extra LF", path + "\n\n", 0}, {"trailing bytes", path + "\nx", 0},
				{"CRLF", path + "\r\n", 0}, {"NUL", path + "\x00\n", 0}, {"two paths", path + "\n" + path + "\n", 0},
				{"unrelated image", unrelated + "\n", 0}, {"relative", name + "\n", 0},
				{"invalid UTF8", path + "\xff\n", 0},
				{"truncated UTF8", path + "\xe2\x82\n", 0},
				{"overlong UTF8", path + "\xe0\x80\x80\n", 0},
				{"surrogate UTF8", path + "\xed\xa0\x80\n", 0},
				{"out of range UTF8", path + "\xf4\x90\x80\x80\n", 0},
				{"failed resolver", path + "\n", 23},
			} {
				t.Run(tc.name, func(t *testing.T) {
					writeRel(t, root, "hooks/response", tc.output)
					body := fmt.Sprintf("#!/bin/sh\n[ \"$#\" = 1 ] && [ \"$1\" = --provision-only ] || exit 99\ncommand -p cat \"${0%%/*}/response\"\nexit %d\n", tc.status)
					if runtime.GOOS == "windows" {
						body = fmt.Sprintf("@echo off\r\nif not \"%%~1\"==\"--provision-only\" exit /b 99\r\nif not \"%%~2\"==\"\" exit /b 99\r\ntype response\r\nexit /b %d\r\n", tc.status)
					}
					writeRel(t, root, "hooks/run-hook.cmd", body)
					cmd := launchCommand(t, root, surface, launcherArgs...)
					cmd.Dir = caller
					cmd.Env = append(launcherEnv(name), "LOCALAPPDATA="+cacheDir)
					got := runLauncher(t, cmd)
					if tc.name == "valid" {
						assertLauncherArgv(t, got)
						return
					}
					reason := "provision"
					if strings.HasSuffix(tc.name, "UTF8") {
						reason = "invalid UTF-8 in provision-only response"
					}
					if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, reason) {
						t.Fatalf("malformed response: %+v", got)
					}
				})
			}
		})
	}
}

// TestLauncherExeFastPath verifies that bin/agx.exe resolves verified preseed
// and user-cache binaries directly in Go without spawning run-hook.cmd, while
// failing closed on tampered entries, locked preseeds, and reparse points.
func TestLauncherExeFastPath(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("bin/agx.exe is the native Windows entry")
	}
	stub := launcherStub(t)
	name := hookbuild.HostBinary(runtime.GOOS, runtime.GOARCH)
	digest := fmt.Sprintf("%x", sha256.Sum256(stub))

	// Build bin/agx.exe once and copy it into each subtest's isolated root.
	builtBin := t.TempDir()
	rebuildLauncher(t, filepath.Join(hosttest.Checkout(t), "hooks", "go"), "go", builtBin)
	launcherBytes, err := os.ReadFile(filepath.Join(builtBin, "agx.exe"))
	if err != nil {
		t.Fatal(err)
	}

	setupRoot := func(t *testing.T, stubRunHook bool) (root, cacheDir string) {
		t.Helper()
		root = launcherTree(t, nil)
		installLauncherStub(t, root, stub)
		if err := os.WriteFile(filepath.Join(root, "bin", "agx.exe"), launcherBytes, 0o755); err != nil {
			t.Fatal(err)
		}
		if stubRunHook {
			writeRel(t, root, "hooks/run-hook.cmd", "@echo off\r\nexit /b 99\r\n")
		}
		return root, t.TempDir()
	}

	seedCache := func(t *testing.T, cacheDir string, body []byte) string {
		t.Helper()
		dest := filepath.Join(cacheDir, "agentics", "1.2.3", digest, name)
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(dest, body, 0o755); err != nil {
			t.Fatal(err)
		}
		return dest
	}

	t.Run("preseed hit skips run-hook.cmd", func(t *testing.T) {
		root, cacheDir := setupRoot(t, true)
		cmd := launchCommand(t, root, "exe", launcherArgs...)
		cmd.Env = append(launcherEnv(name), "LOCALAPPDATA="+cacheDir, "AGX_DEBUG=1")
		got := runLauncher(t, cmd)
		assertLauncherArgv(t, got)
		wantDebug := "run-hook resolved binary: " + filepath.Join(root, "hooks", "bin", name) + "\n"
		if got.stderr != wantDebug {
			t.Fatalf("stderr = %q, want %q", got.stderr, wantDebug)
		}
	})

	t.Run("user cache hit skips run-hook.cmd", func(t *testing.T) {
		root, cacheDir := setupRoot(t, true)
		if err := os.Remove(filepath.Join(root, "hooks", "bin", name)); err != nil {
			t.Fatal(err)
		}
		cached := seedCache(t, cacheDir, stub)
		cmd := launchCommand(t, root, "exe", launcherArgs...)
		cmd.Env = append(launcherEnv(name), "LOCALAPPDATA="+cacheDir, "AGX_DEBUG=1")
		got := runLauncher(t, cmd)
		assertLauncherArgv(t, got)
		wantDebug := "run-hook resolved binary: " + cached + "\n"
		if got.stderr != wantDebug {
			t.Fatalf("stderr = %q, want %q", got.stderr, wantDebug)
		}
	})

	t.Run("tampered preseed uses verified cache without run-hook.cmd", func(t *testing.T) {
		root, cacheDir := setupRoot(t, true)
		if err := os.WriteFile(filepath.Join(root, "hooks", "bin", name), []byte("tampered"), 0o755); err != nil {
			t.Fatal(err)
		}
		seedCache(t, cacheDir, stub)
		cmd := launchCommand(t, root, "exe", launcherArgs...)
		cmd.Env = append(launcherEnv(name), "LOCALAPPDATA="+cacheDir)
		assertLauncherArgv(t, runLauncher(t, cmd))
	})

	t.Run("tampered preseed without cache falls back to run-hook.cmd", func(t *testing.T) {
		root, cacheDir := setupRoot(t, true)
		if err := os.WriteFile(filepath.Join(root, "hooks", "bin", name), []byte("tampered"), 0o755); err != nil {
			t.Fatal(err)
		}
		cmd := launchCommand(t, root, "exe", launcherArgs...)
		cmd.Env = append(launcherEnv(name), "LOCALAPPDATA="+cacheDir)
		got := runLauncher(t, cmd)
		if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, "cannot provision runtime") {
			t.Fatalf("tampered preseed without cache: %+v", got)
		}
	})

	t.Run("locked preseed uses verified cache without run-hook.cmd", func(t *testing.T) {
		root, cacheDir := setupRoot(t, true)
		seedCache(t, cacheDir, stub)
		installed := filepath.Join(root, "hooks", "bin", name)
		ps := filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
		lock := exec.Command(ps, "-NoProfile", "-NonInteractive", "-Command",
			"$ErrorActionPreference='Stop'; $f=[IO.File]::Open($env:AGX_TEST_PRESEED,'Open','Read','None'); [Console]::WriteLine('ready'); [void][Console]::ReadLine(); $f.Dispose()")
		lock.Env = append(os.Environ(), "AGX_TEST_PRESEED="+installed)
		done, err := lock.StdinPipe()
		if err != nil {
			t.Fatal(err)
		}
		ready, err := lock.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := lock.Start(); err != nil {
			t.Fatal(err)
		}
		defer func() {
			done.Close()
			if err := lock.Wait(); err != nil {
				t.Error(err)
			}
		}()
		line, err := bufio.NewReader(ready).ReadString('\n')
		if err != nil || strings.TrimSpace(line) != "ready" {
			t.Fatalf("lock preseed: %q, %v", line, err)
		}
		cmd := launchCommand(t, root, "exe", launcherArgs...)
		cmd.Env = append(launcherEnv(name), "LOCALAPPDATA="+cacheDir)
		assertLauncherArgv(t, runLauncher(t, cmd))
	})

	t.Run("junction on hooks/bin fails closed", func(t *testing.T) {
		root, cacheDir := setupRoot(t, false)
		binDir := filepath.Join(root, "hooks", "bin")
		target := filepath.Join(t.TempDir(), "real-bin")
		if err := os.Rename(binDir, target); err != nil {
			t.Fatal(err)
		}
		hookutiltest.JunctionOrSkip(t, target, binDir)
		cmd := launchCommand(t, root, "exe", launcherArgs...)
		cmd.Env = append(launcherEnv(name), "LOCALAPPDATA="+cacheDir, "AGX_NO_FETCH=1")
		got := runLauncher(t, cmd)
		if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, "cannot provision runtime") {
			t.Fatalf("junction hooks/bin: %+v", got)
		}
	})

	t.Run("junction on .claude-plugin fails closed", func(t *testing.T) {
		root, cacheDir := setupRoot(t, false)
		metaDir := filepath.Join(root, ".claude-plugin")
		target := filepath.Join(t.TempDir(), "real-meta")
		if err := os.Rename(metaDir, target); err != nil {
			t.Fatal(err)
		}
		hookutiltest.JunctionOrSkip(t, target, metaDir)
		cmd := launchCommand(t, root, "exe", launcherArgs...)
		cmd.Env = append(launcherEnv(name), "LOCALAPPDATA="+cacheDir, "AGX_NO_FETCH=1")
		got := runLauncher(t, cmd)
		if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, "unsafe installed verification metadata") {
			t.Fatalf("junction .claude-plugin: %+v", got)
		}
	})

	t.Run("symlink on SHA256SUMS fails closed", func(t *testing.T) {
		root, cacheDir := setupRoot(t, false)
		manifest := filepath.Join(root, "hooks", "SHA256SUMS")
		target := filepath.Join(t.TempDir(), "SHA256SUMS")
		if err := os.Rename(manifest, target); err != nil {
			t.Fatal(err)
		}
		hookutiltest.SymlinkOrSkip(t, target, manifest)
		cmd := launchCommand(t, root, "exe", launcherArgs...)
		cmd.Env = append(launcherEnv(name), "LOCALAPPDATA="+cacheDir, "AGX_NO_FETCH=1")
		got := runLauncher(t, cmd)
		if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, "unsafe installed verification metadata") {
			t.Fatalf("symlink SHA256SUMS: %+v", got)
		}
	})

	t.Run("symlink on plugin.json fails closed", func(t *testing.T) {
		root, cacheDir := setupRoot(t, false)
		meta := filepath.Join(root, ".claude-plugin", "plugin.json")
		target := filepath.Join(t.TempDir(), "plugin.json")
		if err := os.Rename(meta, target); err != nil {
			t.Fatal(err)
		}
		hookutiltest.SymlinkOrSkip(t, target, meta)
		cmd := launchCommand(t, root, "exe", launcherArgs...)
		cmd.Env = append(launcherEnv(name), "LOCALAPPDATA="+cacheDir, "AGX_NO_FETCH=1")
		got := runLauncher(t, cmd)
		if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, "unsafe installed verification metadata") {
			t.Fatalf("symlink plugin.json: %+v", got)
		}
	})

	for _, component := range []string{"slug", "version", "digest"} {
		t.Run("junction on cache "+component+" fails closed", func(t *testing.T) {
			root, cacheDir := setupRoot(t, false)
			if err := os.Remove(filepath.Join(root, "hooks", "bin", name)); err != nil {
				t.Fatal(err)
			}
			cached := seedCache(t, cacheDir, stub)
			alias := filepath.Dir(cached)
			for _, level := range []string{"digest", "version"} {
				if component == level {
					break
				}
				alias = filepath.Dir(alias)
			}
			target := filepath.Join(t.TempDir(), "real-cache")
			if err := os.Rename(alias, target); err != nil {
				t.Fatal(err)
			}
			hookutiltest.JunctionOrSkip(t, target, alias)
			cmd := launchCommand(t, root, "exe", launcherArgs...)
			cmd.Env = append(launcherEnv(name), "LOCALAPPDATA="+cacheDir, "AGX_NO_FETCH=1")
			got := runLauncher(t, cmd)
			if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, "unsafe runtime cache directory") {
				t.Fatalf("junction cache %s: %+v", component, got)
			}
		})
	}
}

// TestLauncherShFastPath verifies that POSIX bin/agx resolves verified preseed
// and user-cache binaries directly without invoking run-hook.cmd, while failing
// closed on tampered entries, symlinks, malformed metadata, and shadow PATH
// binaries across both /bin/sh and /bin/dash (when present).
func TestLauncherShFastPath(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX direct fast path runs on Unix; Windows uses bin/agx.exe or cmd.exe")
	}
	stub := launcherStub(t)
	script := launcherScript(t)
	name := hookbuild.HostBinary(runtime.GOOS, runtime.GOARCH)
	digest := fmt.Sprintf("%x", sha256.Sum256(stub))

	interpreters := []string{"/bin/sh"}
	if dash, err := exec.LookPath("dash"); err == nil {
		interpreters = append(interpreters, dash)
	}

	cacheEnvFor := func(cacheHome string) (cacheDir string, env []string) {
		if runtime.GOOS == "darwin" {
			return filepath.Join(cacheHome, "Library", "Caches"), []string{"HOME=" + cacheHome}
		}
		return cacheHome, []string{"XDG_CACHE_HOME=" + cacheHome, "HOME=" + cacheHome}
	}

	setupRoot := func(t *testing.T, stubRunHook bool) (root, cacheDir string, cacheEnv []string) {
		t.Helper()
		root = launcherTree(t, script)
		installLauncherStub(t, root, stub)
		if stubRunHook {
			writeRel(t, root, "hooks/run-hook.cmd", "#!/bin/sh\nexit 99\n")
		}
		cacheDir, cacheEnv = cacheEnvFor(t.TempDir())
		return root, cacheDir, cacheEnv
	}

	seedCache := func(t *testing.T, cacheDir string, body []byte) string {
		t.Helper()
		dest := filepath.Join(cacheDir, "agentics", "1.2.3", digest, name)
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(dest, body, 0o755); err != nil {
			t.Fatal(err)
		}
		return dest
	}

	runWith := func(t *testing.T, interp, root string, extraEnv ...string) launcherResult {
		t.Helper()
		cmd := exec.Command(interp, append([]string{filepath.Join(root, "bin", "agx")}, launcherArgs...)...)
		cmd.Dir = t.TempDir()
		cmd.Env = append(launcherEnv(name), extraEnv...)
		return runLauncher(t, cmd)
	}

	for _, interp := range interpreters {
		tag := filepath.Base(interp)
		t.Run(tag+"/preseed hit skips run-hook.cmd", func(t *testing.T) {
			root, _, cacheEnv := setupRoot(t, true)
			got := runWith(t, interp, root, append(cacheEnv, "AGX_NO_FETCH=1")...)
			assertLauncherArgv(t, got)
		})

		t.Run(tag+"/user cache hit skips run-hook.cmd", func(t *testing.T) {
			root, cacheDir, cacheEnv := setupRoot(t, true)
			if err := os.Remove(filepath.Join(root, "hooks", "bin", name)); err != nil {
				t.Fatal(err)
			}
			seedCache(t, cacheDir, stub)
			got := runWith(t, interp, root, append(cacheEnv, "AGX_NO_FETCH=1")...)
			assertLauncherArgv(t, got)
		})

		t.Run(tag+"/tampered preseed uses verified cache without run-hook.cmd", func(t *testing.T) {
			root, cacheDir, cacheEnv := setupRoot(t, true)
			if err := os.WriteFile(filepath.Join(root, "hooks", "bin", name), []byte("tampered"), 0o755); err != nil {
				t.Fatal(err)
			}
			seedCache(t, cacheDir, stub)
			got := runWith(t, interp, root, append(cacheEnv, "AGX_NO_FETCH=1")...)
			assertLauncherArgv(t, got)
		})

		t.Run(tag+"/tampered preseed without cache fails closed", func(t *testing.T) {
			root, _, cacheEnv := setupRoot(t, true)
			if err := os.WriteFile(filepath.Join(root, "hooks", "bin", name), []byte("tampered"), 0o755); err != nil {
				t.Fatal(err)
			}
			got := runWith(t, interp, root, append(cacheEnv, "AGX_NO_FETCH=1")...)
			if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, "cannot provision runtime") {
				t.Fatalf("tampered preseed without cache: %+v", got)
			}
		})
	}

	t.Run("openssl fast path without sha256sum skips run-hook.cmd and shasum", func(t *testing.T) {
		opensslPath, err := exec.LookPath("openssl")
		if err != nil {
			t.Skip("openssl unavailable on this host")
		}
		root, _, cacheEnv := setupRoot(t, true)
		// Record the actual agx_hash_kind executed inside agx_verify_file on the
		// fixture copy so reversing the OpenSSL/shasum preference fails even when
		// system shasum is installed (command -p bypasses caller PATH).
		launcherPath := filepath.Join(root, "bin", "agx")
		script, err := os.ReadFile(launcherPath)
		if err != nil {
			t.Fatal(err)
		}
		needle := []byte("  if [ \"$agx_hash_kind\" = sha256sum ]; then\n")
		if bytes.Count(script, needle) != 1 {
			t.Fatal("cannot locate agx_verify_file hash dispatch in bin/agx")
		}
		patched := bytes.Replace(script, needle, append([]byte("  printf '%s\\n' \"$agx_hash_kind\" >> \"$AGX_TEST_HASH_LOG\"\n"), needle...), 1)
		if err := os.WriteFile(launcherPath, patched, 0o755); err != nil {
			t.Fatal(err)
		}
		bin := t.TempDir()
		if err := os.Symlink(opensslPath, filepath.Join(bin, "openssl")); err != nil {
			t.Fatal(err)
		}
		if shasumPath, err := exec.LookPath("shasum"); err == nil {
			if err := os.Symlink(shasumPath, filepath.Join(bin, "shasum")); err != nil {
				t.Fatal(err)
			}
		} else {
			if err := os.WriteFile(filepath.Join(bin, "shasum"), []byte("#!/bin/sh\nexit 1\n"), 0o755); err != nil {
				t.Fatal(err)
			}
		}
		hashLog := filepath.Join(t.TempDir(), "hash-kind.log")
		got := runWith(t, "/bin/sh", root, append(cacheEnv, "PATH="+bin, "AGX_NO_FETCH=1", "AGX_TEST_HASH_LOG="+hashLog)...)
		assertLauncherArgv(t, got)
		if gotLog, err := os.ReadFile(hashLog); err != nil || string(gotLog) != "openssl\n" {
			t.Fatalf("bin/agx selected hash kind %q (err=%v), want %q", string(gotLog), err, "openssl\n")
		}
	})

	t.Run("shadow verification tools on PATH are never executed", func(t *testing.T) {
		root, _, cacheEnv := setupRoot(t, true)
		shadow := t.TempDir()
		marker := filepath.Join(shadow, "shadow-called")
		for _, tool := range []string{"sha256sum", "openssl", "shasum", "od", "uname"} {
			if err := os.WriteFile(filepath.Join(shadow, tool), []byte("#!/bin/sh\nprintf called > \"$AGX_TEST_SHADOW_MARKER\"\nexit 1\n"), 0o755); err != nil {
				t.Fatal(err)
			}
		}
		got := runWith(t, "/bin/sh", root, append(cacheEnv, "PATH="+shadow+":"+os.Getenv("PATH"), "AGX_NO_FETCH=1", "AGX_TEST_SHADOW_MARKER="+marker)...)
		assertLauncherArgv(t, got)
		if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("bin/agx executed shadow verification tool: %v", err)
		}
	})

	t.Run("symlink on hooks/bin fails closed", func(t *testing.T) {
		root, _, cacheEnv := setupRoot(t, false)
		binDir := filepath.Join(root, "hooks", "bin")
		target := filepath.Join(t.TempDir(), "real-bin")
		if err := os.Rename(binDir, target); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, binDir); err != nil {
			t.Fatal(err)
		}
		got := runWith(t, "/bin/sh", root, append(cacheEnv, "AGX_NO_FETCH=1")...)
		if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, "cannot provision runtime") {
			t.Fatalf("symlink hooks/bin: %+v", got)
		}
	})

	t.Run("symlink on hooks/bin/asset fails closed", func(t *testing.T) {
		root, _, cacheEnv := setupRoot(t, false)
		asset := filepath.Join(root, "hooks", "bin", name)
		target := filepath.Join(t.TempDir(), name)
		if err := os.Rename(asset, target); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, asset); err != nil {
			t.Fatal(err)
		}
		got := runWith(t, "/bin/sh", root, append(cacheEnv, "AGX_NO_FETCH=1")...)
		if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, "cannot provision runtime") {
			t.Fatalf("symlink hooks/bin/asset: %+v", got)
		}
	})

	t.Run("symlink on .claude-plugin fails closed", func(t *testing.T) {
		root, _, cacheEnv := setupRoot(t, false)
		metaDir := filepath.Join(root, ".claude-plugin")
		target := filepath.Join(t.TempDir(), "real-meta")
		if err := os.Rename(metaDir, target); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, metaDir); err != nil {
			t.Fatal(err)
		}
		got := runWith(t, "/bin/sh", root, append(cacheEnv, "AGX_NO_FETCH=1")...)
		if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, "cannot provision runtime") {
			t.Fatalf("symlink .claude-plugin: %+v", got)
		}
	})

	t.Run("symlink on SHA256SUMS fails closed", func(t *testing.T) {
		root, _, cacheEnv := setupRoot(t, false)
		manifest := filepath.Join(root, "hooks", "SHA256SUMS")
		target := filepath.Join(t.TempDir(), "SHA256SUMS")
		if err := os.Rename(manifest, target); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, manifest); err != nil {
			t.Fatal(err)
		}
		got := runWith(t, "/bin/sh", root, append(cacheEnv, "AGX_NO_FETCH=1")...)
		if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, "cannot provision runtime") {
			t.Fatalf("symlink SHA256SUMS: %+v", got)
		}
	})

	t.Run("symlink on plugin.json fails closed", func(t *testing.T) {
		root, _, cacheEnv := setupRoot(t, false)
		meta := filepath.Join(root, ".claude-plugin", "plugin.json")
		target := filepath.Join(t.TempDir(), "plugin.json")
		if err := os.Rename(meta, target); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, meta); err != nil {
			t.Fatal(err)
		}
		got := runWith(t, "/bin/sh", root, append(cacheEnv, "AGX_NO_FETCH=1")...)
		if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, "cannot provision runtime") {
			t.Fatalf("symlink plugin.json: %+v", got)
		}
	})

	for _, component := range []string{"slug", "version", "digest", "asset"} {
		t.Run("symlink on cache "+component+" fails closed", func(t *testing.T) {
			root, cacheDir, cacheEnv := setupRoot(t, false)
			if err := os.Remove(filepath.Join(root, "hooks", "bin", name)); err != nil {
				t.Fatal(err)
			}
			cached := seedCache(t, cacheDir, stub)
			alias := cached
			for _, level := range []string{"asset", "digest", "version"} {
				if component == level {
					break
				}
				alias = filepath.Dir(alias)
			}
			target := filepath.Join(t.TempDir(), "real-cache")
			if err := os.Rename(alias, target); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(target, alias); err != nil {
				t.Fatal(err)
			}
			got := runWith(t, "/bin/sh", root, append(cacheEnv, "AGX_NO_FETCH=1")...)
			if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, "cannot provision runtime") {
				t.Fatalf("symlink cache %s: %+v", component, got)
			}
		})
	}

	for _, tc := range []struct {
		name, manifest, plugin string
	}{
		{"duplicate version in plugin.json", fmt.Sprintf("%s  bin/%s\n", digest, name), `{"version":"1.2.3","version":"4.5.6"}` + "\n"},
		{"binary mode star in SHA256SUMS", fmt.Sprintf("%s *bin/%s\n", digest, name), `{"version":"1.2.3"}` + "\n"},
		{"path traversal version in plugin.json", fmt.Sprintf("%s  bin/%s\n", digest, name), `{"version":"../../escape"}` + "\n"},
	} {
		t.Run("malformed "+tc.name+" fails closed", func(t *testing.T) {
			root, _, cacheEnv := setupRoot(t, false)
			writeRel(t, root, "hooks/SHA256SUMS", tc.manifest)
			writeRel(t, root, ".claude-plugin/plugin.json", tc.plugin)
			got := runWith(t, "/bin/sh", root, append(cacheEnv, "AGX_NO_FETCH=1")...)
			if got.exit != 126 || got.stdout != "" || !strings.Contains(got.stderr, "cannot provision runtime") {
				t.Fatalf("%s: %+v", tc.name, got)
			}
		})
	}
}
