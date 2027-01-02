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
	"os/user"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/hookbuild"
	"github.com/muehz/agentics/hooks/go/internal/hookutil/hookutiltest"
	"github.com/muehz/agentics/hooks/go/internal/hosttest"
)

// The dispatcher's fetch path is the one route by which a hook binary can
// appear on a machine that installed the plugin without one. These tests
// drive the real run-hook.cmd (and on Windows the real fetch-hook.ps1)
// against a local stand-in for the GitHub Release and assert at the seam the
// host sees: process streams, status, and bytes published to the user cache.
//

// fetchFixtureVersion is the plugin version the fixture claims, so the
// dispatcher asks the stand-in for /v<version>/<name>.
const fetchFixtureVersion = "9.9.9"

type fetchFixture struct {
	hooksDir string
	cacheDir string
	cacheEnv []string
	stdin    string
	// bash is the interpreter that passed its probe; it is empty on Windows, where the dispatcher runs under cmd.exe.
	bash          string
	name          string
	binary        []byte
	server        *httptest.Server
	requests      atomic.Int64
	corruptBinary atomic.Bool
}

// Serve a local build when present, otherwise build a native fixture.
func newFetchFixture(t *testing.T) *fetchFixture {
	t.Helper()
	return fetchFixtureForRuntime(t, false)
}

func fetchFixtureForRuntime(t *testing.T, buildCurrent bool) *fetchFixture {
	t.Helper()
	repoRoot := hosttest.Checkout(t)
	name := hookbuild.HostBinary(runtime.GOOS, runtime.GOARCH)
	if name == "" {
		t.Skipf("no packaged hook binary for %s/%s", runtime.GOOS, runtime.GOARCH)
	}
	binary, err := os.ReadFile(filepath.Join(repoRoot, "hooks", "bin", name))
	if errors.Is(err, os.ErrNotExist) || buildCurrent {
		binary, err = sourceRuntime(repoRoot, t.TempDir())
	}
	if err != nil {
		t.Fatal(err)
	}
	var bash string
	if runtime.GOOS != "windows" {
		bash = hookutiltest.RequireInterpreter(t, "bash")
	}

	// The dispatcher prints the installed runtime by its physical path: pwd -P on POSIX, and the long form of any
	// 8.3 short name on Windows. Resolve the temporary directory so an installed path compares as the dispatcher
	// spells it.
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	hooksDir := filepath.Join(root, "installed & [é] !%PATH%", "hooks")
	if err := os.MkdirAll(filepath.Join(hooksDir, "bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(filepath.Dir(hooksDir), ".claude-plugin"), 0o755); err != nil {
		t.Fatal(err)
	}
	plugin := `{"name": "agentics", "version": "` + fetchFixtureVersion + `"}` + "\n"
	if err := os.WriteFile(filepath.Join(filepath.Dir(hooksDir), ".claude-plugin", "plugin.json"), []byte(plugin), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"run-hook.cmd", "fetch-hook.ps1"} {
		data, err := os.ReadFile(filepath.Join(repoRoot, "hooks", file))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(hooksDir, file), data, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	f := &fetchFixture{hooksDir: hooksDir, bash: bash, name: name, binary: binary}
	// Either build can differ from the release. Pin the bytes the fixture
	// will serve before individual tests introduce corruption.
	recordManifest(t, hooksDir, name, binary)
	cacheHome := filepath.Join(t.TempDir(), "runtime cache & [é]!%")
	f.cacheDir = cacheHome
	switch runtime.GOOS {
	case "windows":
		f.cacheEnv = []string{"LOCALAPPDATA=" + cacheHome}
	case "darwin":
		f.cacheEnv = []string{"HOME=" + cacheHome}
		f.cacheDir = filepath.Join(cacheHome, "Library", "Caches")
	default:
		f.cacheEnv = []string{"XDG_CACHE_HOME=" + cacheHome, "HOME=" + t.TempDir()}
	}
	releaseSums := fmt.Sprintf("%x  %s\n", sha256.Sum256(binary), name)
	f.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.requests.Add(1)
		if r.URL.Path == "/v"+fetchFixtureVersion+"/SHA256SUMS" {
			fmt.Fprint(w, releaseSums)
			return
		}
		if r.URL.Path != "/v"+fetchFixtureVersion+"/"+name {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		if f.corruptBinary.Load() {
			w.Write([]byte("wrong runtime bytes"))
			return
		}
		w.Write(binary)
	}))
	t.Cleanup(f.server.Close)
	return f
}

// Reuse one native build when a source-only checkout has no packaged runtime.
var builtRuntime struct {
	sync.Once
	data []byte
	err  error
}

func sourceRuntime(repo, scratch string) ([]byte, error) {
	builtRuntime.Do(func() {
		path := filepath.Join(scratch, "fixture-runtime")
		cmd := exec.Command("go", "build", "-buildvcs=false", "-o", path, "./cmd/hook")
		cmd.Dir = filepath.Join(repo, "hooks", "go")
		if out, err := cmd.CombinedOutput(); err != nil {
			builtRuntime.err = fmt.Errorf("build fixture: %w: %s", err, out)
			return
		}
		builtRuntime.data, builtRuntime.err = os.ReadFile(path)
	})
	return builtRuntime.data, builtRuntime.err
}

func recordManifest(t *testing.T, hooksDir, name string, data []byte) {
	t.Helper()
	line := fmt.Sprintf("%x  bin/%s\n", sha256.Sum256(data), name)
	if err := os.WriteFile(filepath.Join(hooksDir, "SHA256SUMS"), []byte(line), 0644); err != nil {
		t.Fatal(err)
	}
}

func (f *fetchFixture) cached() string {
	return filepath.Join(f.cacheDir, "agentics", fetchFixtureVersion, fmt.Sprintf("%x", sha256.Sum256(f.binary)), f.name)
}

func TestDispatcherProvisionOnly(t *testing.T) {
	f := newFetchFixture(t)
	installed := filepath.Join(f.hooksDir, "bin", f.name)
	assert := func(want string, offline bool, requests int64) {
		t.Helper()
		var env []string
		if offline {
			env = []string{"AGX_NO_FETCH=0"}
		}
		status, out, diag := f.dispatch(t, env, "--provision-only")
		if want == "" {
			if status == 0 || out != "" || !strings.Contains(diag, "agx:") {
				t.Fatalf("offline miss: exit %d stdout %q stderr %q", status, out, diag)
			}
		} else if status != 0 || strings.ReplaceAll(out, "\r\n", "\n") != want+"\n" {
			t.Fatalf("provision: exit %d stdout %q want %q stderr %q", status, out, want, diag)
		}
		if n := f.requests.Load(); n != requests {
			t.Fatalf("logical asset requests = %d, want %d", n, requests)
		}
	}
	assert("", true, 0)
	if err := os.WriteFile(installed, f.binary, 0755); err != nil {
		t.Fatal(err)
	}
	assert(installed, true, 0)
	if err := os.WriteFile(installed, []byte("invalid preseed"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Dir(installed), 0555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(filepath.Dir(installed), 0755) })
	assert(f.cached(), false, 2)
	assert(f.cached(), true, 2)
	assert(f.cached(), false, 2)
	if b, err := os.ReadFile(installed); err != nil || string(b) != "invalid preseed" {
		t.Fatalf("installed preseed overwritten: %v", err)
	}
	if err := os.WriteFile(f.cached(), []byte("stale"), 0755); err != nil {
		t.Fatal(err)
	}
	assert("", true, 2)
	assert(f.cached(), false, 4)
}

func TestDispatcherStartupProvision(t *testing.T) {
	f := fetchFixtureForRuntime(t, true)
	original := filepath.Dir(f.hooksDir)
	root := original + " 'it’s' $(echo literal)"
	if err := os.Rename(original, root); err != nil {
		t.Fatal(err)
	}
	f.hooksDir = filepath.Join(root, "hooks")
	shell := "sh"
	name := "agx"
	if runtime.GOOS == "windows" {
		shell = "exe"
		name = "agx.exe"
	}
	installLauncherEntry(t, root, shell)
	launcher := filepath.Join(root, "bin", name)
	f.stdin = `{"source":"new","cwd":"not-the-install","initialPrompt":"untrusted text"}`
	var hint string
	run := func(offline, wantHint bool, requests int64) {
		t.Helper()
		env := []string{"AGX_SOURCE_DIGEST=1"}
		if offline {
			env = append(env, "AGX_NO_FETCH=0")
		}
		status, out, diag := f.dispatch(t, env, "copilot", "startup")
		if status != 0 || diag != "" || f.requests.Load() != requests {
			t.Fatalf("startup exit %d stdout %q stderr %q requests %d, want %d", status, out, diag, f.requests.Load(), requests)
		}
		if !wantHint {
			if out != "" {
				t.Fatalf("expected silence, got %q", out)
			}
			return
		}
		var result map[string]string
		hint = ""
		if err := json.Unmarshal([]byte(out), &result); err != nil || len(result) != 1 ||
			result["additionalContext"] == "" || strings.Contains(out, "untrusted text") {
			t.Fatalf("startup did not identify the installed launcher: %q", out)
		}
		hint = result["additionalContext"]
	}
	run(true, false, 0)
	run(false, true, 2)
	run(false, true, 2)
	run(true, true, 2)
	// Execute the literal invocation from the model context in an unrelated
	// directory. Each shell rendering must survive the install name.
	checkHelp := func(t *testing.T, cmd *exec.Cmd) {
		t.Helper()
		cmd.Dir = t.TempDir()
		cmd.Env = append(launcherEnv(f.name), f.cacheEnv...)
		cmd.Env = append(cmd.Env, "AGX_NO_FETCH=1", "AGX_RELEASE_URL="+f.server.URL)
		got := runLauncher(t, cmd)
		if got.exit != 0 || !strings.Contains(got.stdout, "agx flow") || f.requests.Load() != 2 {
			t.Fatalf("hint %q failed offline: %+v; requests %d", hint, got, f.requests.Load())
		}
	}
	invocations := strings.TrimPrefix(strings.TrimSuffix(hint, "."), "For agx commands, run PowerShell: ")
	ps, bash, ok := strings.Cut(invocations, " or Bash: ")
	if !ok {
		t.Fatalf("missing shell invocations in %q", hint)
	}
	if runtime.GOOS == "windows" {
		checkHelp(t, exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps+"; exit $LASTEXITCODE"))
		checkHelp(t, exec.Command(hookutiltest.RequireInterpreter(t, "bash"), "-c", bash))
	} else {
		checkHelp(t, exec.Command("/bin/sh", "-c", bash))
		t.Run("PowerShell", func(t *testing.T) {
			pwsh, err := exec.LookPath("pwsh")
			if err != nil {
				t.Skip("pwsh unavailable on this host")
			}
			checkHelp(t, exec.Command(pwsh, "-NoProfile", "-NonInteractive", "-Command", ps+"; exit $LASTEXITCODE"))
		})
	}
	f.stdin = `{"source":"resume"}`
	run(true, false, 2)
	f.stdin = `{"source":"startup"}`
	if err := os.Remove(launcher); err != nil {
		t.Fatal(err)
	}
	// Only Windows restores the file, because only its session start saves the guard there.
	run(true, runtime.GOOS == "windows", 2)
	if err := os.RemoveAll(launcher); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(launcher, 0755); err != nil {
		t.Fatal(err)
	}
	run(true, false, 2)
}

func TestDispatcherStartupInstallsGuard(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("only Windows session start saves the guard as bin/agx.exe")
	}
	outdated := []byte("another release's guard")
	const fresh = `{"source":"new"}`
	// Each case starts from a plugin with an empty bin folder and a verified guard in the cache.
	fixture := func(t *testing.T) (f *fetchFixture, bin, target string) {
		t.Helper()
		f = fetchFixtureForRuntime(t, true)
		f.stdin = fresh
		writeExecutable(t, f.cached(), f.binary)
		bin = filepath.Join(filepath.Dir(f.hooksDir), "bin")
		if err := os.Mkdir(bin, 0755); err != nil {
			t.Fatal(err)
		}
		return f, bin, filepath.Join(bin, "agx.exe")
	}
	start := func(t *testing.T, f *fetchFixture, wantHint bool) {
		t.Helper()
		status, out, diag := f.dispatch(t, []string{"AGX_NO_FETCH=1"}, "copilot", "startup")
		if status != 0 || diag != "" || strings.Contains(out, "For agx commands") != wantHint || (!wantHint && out != "") {
			t.Fatalf("startup: exit %d stdout %q stderr %q, want hint %v", status, out, diag, wantHint)
		}
	}
	// assertBin requires exactly the named files, so a stray copy fails too.
	assertBin := func(t *testing.T, bin string, want map[string][]byte) {
		t.Helper()
		entries, err := os.ReadDir(bin)
		if err != nil {
			t.Fatal(err)
		}
		var names []string
		for _, entry := range entries {
			names = append(names, entry.Name())
		}
		if len(names) != len(want) {
			t.Errorf("bin holds %q, want %d files", names, len(want))
		}
		for name, data := range want {
			if got, err := os.ReadFile(filepath.Join(bin, name)); err != nil || !bytes.Equal(got, data) {
				t.Errorf("%s: %d bytes, %v, want %d bytes; bin holds %q", name, len(got), err, len(data), names)
			}
		}
	}

	t.Run("absent", func(t *testing.T) {
		f, bin, _ := fixture(t)
		start(t, f, true)
		assertBin(t, bin, map[string][]byte{"agx.exe": f.binary})
	})
	t.Run("downloaded", func(t *testing.T) {
		f, bin, _ := fixture(t)
		if err := os.RemoveAll(f.cacheDir); err != nil {
			t.Fatal(err)
		}
		if status, out, diag := f.dispatch(t, nil, "copilot", "startup"); status != 0 || out == "" || diag != "" || f.requests.Load() != 2 {
			t.Fatalf("startup: exit %d stdout %q stderr %q, %d requests", status, out, diag, f.requests.Load())
		}
		assertBin(t, bin, map[string][]byte{"agx.exe": f.binary})
	})
	t.Run("preseeded", func(t *testing.T) {
		f, bin, _ := fixture(t)
		if err := os.RemoveAll(f.cacheDir); err != nil {
			t.Fatal(err)
		}
		writeExecutable(t, filepath.Join(f.hooksDir, "bin", f.name), f.binary)
		start(t, f, true)
		assertBin(t, bin, map[string][]byte{"agx.exe": f.binary})
	})
	t.Run("outdated", func(t *testing.T) {
		f, bin, target := fixture(t)
		writeExecutable(t, target, outdated)
		start(t, f, true)
		assertBin(t, bin, map[string][]byte{"agx.exe": f.binary})
	})
	t.Run("separate launcher", func(t *testing.T) {
		f, bin, _ := fixture(t)
		installLauncherEntry(t, filepath.Dir(bin), "exe")
		start(t, f, true)
		assertBin(t, bin, map[string][]byte{"agx.exe": f.binary})
	})
	t.Run("up to date", func(t *testing.T) {
		f, bin, target := fixture(t)
		writeExecutable(t, target, f.binary)
		writeExecutable(t, filepath.Join(bin, ".agx.exe.old.earlier"), outdated)
		past := time.Now().Add(-48 * time.Hour).Truncate(time.Second)
		if err := os.Chtimes(target, past, past); err != nil {
			t.Fatal(err)
		}
		before, err := os.Stat(target)
		if err != nil {
			t.Fatal(err)
		}
		start(t, f, true)
		assertBin(t, bin, map[string][]byte{"agx.exe": f.binary})
		after, err := os.Stat(target)
		if err != nil || !after.ModTime().Equal(before.ModTime()) || !os.SameFile(before, after) {
			t.Errorf("matching guard was rewritten: %v", err)
		}
	})
	t.Run("running", func(t *testing.T) {
		f, bin, target := fixture(t)
		changed := append(slices.Clone(f.binary), "changed"...)
		writeExecutable(t, target, changed)
		// A changed guard refuses a hook call before it reads stdin, but the startup hint waits for stdin to end.
		guard := exec.Command(target, "--startup-hint", "copilot", filepath.Dir(bin))
		stdin, err := guard.StdinPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := guard.Start(); err != nil {
			t.Fatal(err)
		}
		exited := make(chan error, 1)
		go func() { exited <- guard.Wait() }()
		stop := sync.OnceFunc(func() {
			stdin.Close()
			if err := <-exited; err != nil {
				t.Errorf("running guard: %v", err)
			}
		})
		defer stop()
		start(t, f, true)
		select {
		case err := <-exited:
			exited <- err
			t.Fatalf("the guard ended before it was replaced: %v", err)
		default:
		}
		if got, err := os.ReadFile(target); err != nil || !bytes.Equal(got, f.binary) {
			t.Errorf("running guard was not replaced: %d bytes, %v", len(got), err)
		}
		stop()
		start(t, f, true)
		assertBin(t, bin, map[string][]byte{"agx.exe": f.binary})
	})
	// Windows refuses to replace or delete a read-only file but lets it be renamed.
	t.Run("replacement refused", func(t *testing.T) {
		f, bin, target := fixture(t)
		writeExecutable(t, target, outdated)
		if err := os.Chmod(target, 0444); err != nil {
			t.Fatal(err)
		}
		start(t, f, true)
		assertBin(t, bin, map[string][]byte{"agx.exe": f.binary})
	})
	t.Run("held open", func(t *testing.T) {
		f, bin, target := fixture(t)
		writeExecutable(t, target, outdated)
		holdInPowerShell(t, "$f=[IO.File]::Open($env:AGX_TEST_HOLD,'Open','Read','Read')", target)
		start(t, f, true)
		assertBin(t, bin, map[string][]byte{"agx.exe": outdated})
	})
	t.Run("part file cannot be moved", func(t *testing.T) {
		f, bin, target := fixture(t)
		old := filepath.Join(bin, ".agx.exe.old.earlier")
		writeExecutable(t, old, outdated)
		denyMovingNewFiles(t, bin, old)
		start(t, f, false)
		start(t, f, false)
		if got, err := os.ReadFile(old); err != nil || !bytes.Equal(got, outdated) {
			t.Errorf("old copy: %q, %v", got, err)
		}
		if _, err := os.Lstat(target); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("the part file was moved into place: %v", err)
		}
		entries, err := os.ReadDir(bin)
		if err != nil || !slices.ContainsFunc(entries, func(e os.DirEntry) bool { return strings.HasPrefix(e.Name(), ".agx.exe.part.") }) {
			t.Errorf("no part file was written: bin holds %v, %v", entries, err)
		}
	})
	t.Run("part file cannot replace the old guard", func(t *testing.T) {
		f, bin, target := fixture(t)
		writeExecutable(t, target, outdated)
		denyMovingNewFiles(t, bin, target)
		start(t, f, true)
		if got, err := os.ReadFile(target); err != nil || !bytes.Equal(got, outdated) {
			t.Errorf("old guard: %d bytes, %v", len(got), err)
		}
	})
	t.Run("bin is a junction", func(t *testing.T) {
		f, bin, _ := fixture(t)
		outside := t.TempDir()
		writeExecutable(t, filepath.Join(outside, "agx.exe"), outdated)
		if err := os.Remove(bin); err != nil {
			t.Fatal(err)
		}
		// Create the link under a plain name, because cmd would expand the fixture's path.
		cmd := exec.Command("cmd", "/d", "/c", "mklink", "/J", "bin", outside)
		cmd.Dir = filepath.Dir(bin)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("junction: %v: %s", err, out)
		}
		start(t, f, false)
		assertBin(t, outside, map[string][]byte{"agx.exe": outdated})
	})
	t.Run("target is a symlink", func(t *testing.T) {
		f, bin, target := fixture(t)
		outside := filepath.Join(t.TempDir(), "outside.exe")
		writeExecutable(t, outside, outdated)
		if err := os.Symlink(outside, target); err != nil {
			t.Skipf("this account cannot create symlinks: %v", err)
		}
		start(t, f, false)
		assertBin(t, bin, map[string][]byte{"agx.exe": outdated})
		if link, err := os.Readlink(target); err != nil || link != outside {
			t.Errorf("symlink was replaced: %q, %v", link, err)
		}
	})
	t.Run("target is a directory", func(t *testing.T) {
		f, bin, target := fixture(t)
		writeExecutable(t, filepath.Join(target, "kept"), outdated)
		start(t, f, false)
		assertBin(t, target, map[string][]byte{"kept": outdated})
		if entries, err := os.ReadDir(bin); err != nil || len(entries) != 1 {
			t.Errorf("bin holds %v, %v", entries, err)
		}
	})
	t.Run("no bin folder", func(t *testing.T) {
		f, bin, _ := fixture(t)
		if err := os.Remove(bin); err != nil {
			t.Fatal(err)
		}
		start(t, f, false)
		if _, err := os.Lstat(bin); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("startup created bin: %v", err)
		}
	})
	t.Run("guarded calls", func(t *testing.T) {
		f, bin, _ := fixture(t)
		for _, hook := range []string{"pre-tool", "command-guardian"} {
			if status, _, diag := f.dispatch(t, []string{"AGX_NO_FETCH=1"}, "claude-code", hook); !strings.Contains(diag, "run-hook resolved binary: ") {
				t.Fatalf("%s did not reach the resolver: exit %d stderr %q", hook, status, diag)
			}
		}
		if status, out, _ := f.dispatch(t, []string{"AGX_NO_FETCH=1"}, "--provision-only"); status != 0 || strings.TrimSpace(out) != f.cached() {
			t.Fatalf("provision: exit %d stdout %q", status, out)
		}
		assertBin(t, bin, nil)
	})
	// Codex runs no hook after the plugin folder's contents change, so its hooks
	// must leave every file alone.
	for provider, installs := range map[string]bool{
		"claude-code": true, "copilot": true, "antigravity": true, "codex": false, "unknown": false,
	} {
		t.Run("plugin folder after "+provider, func(t *testing.T) {
			f, bin, _ := fixture(t)
			root := filepath.Dir(bin)
			installLauncherEntry(t, root, "exe")
			want := folderContents(t, root)
			status, out, diag := f.dispatch(t, []string{"AGX_NO_FETCH=1"}, provider, "startup")
			if status != 0 || diag != "" || strings.Contains(out, "For agx commands") != (provider != "unknown") {
				t.Fatalf("startup: exit %d stdout %q stderr %q", status, out, diag)
			}
			if provider != "unknown" {
				payload, err := os.ReadFile(filepath.Join(hosttest.Checkout(t), "hooks", "go", "surfaces", provider, "payloads", "pre-tool-use.json"))
				if err != nil {
					t.Fatal(err)
				}
				f.stdin = string(payload)
				status, out, diag = f.dispatch(t, []string{"AGX_NO_FETCH=1"}, provider, "pre-tool")
				if status != 0 || !strings.Contains(diag, "run-hook resolved binary: ") {
					t.Fatalf("guarded call: exit %d stdout %q stderr %q", status, out, diag)
				}
			}
			if installs {
				want[filepath.Join("bin", "agx.exe")] = string(f.binary)
			}
			got := folderContents(t, root)
			for path, data := range got {
				if before, ok := want[path]; !ok || before != data {
					t.Errorf("%s was added or changed: %d bytes", path, len(data))
				}
				delete(want, path)
			}
			for path := range want {
				t.Errorf("%s was removed", path)
			}
		})
	}
	t.Run("two at once", func(t *testing.T) {
		f, bin, target := fixture(t)
		writeExecutable(t, target, outdated)
		var wg sync.WaitGroup
		for range 2 {
			wg.Go(func() {
				if status, out, diag := f.dispatch(t, []string{"AGX_NO_FETCH=1"}, "copilot", "startup"); status != 0 || diag != "" {
					t.Errorf("startup: exit %d stdout %q stderr %q", status, out, diag)
				}
			})
		}
		wg.Wait()
		assertBin(t, bin, map[string][]byte{"agx.exe": f.binary})
	})

	mutexName := func(f *fetchFixture) string {
		return fmt.Sprintf(`Global\agx-install-%X`, sha256.Sum256([]byte(strings.ToUpper(filepath.Dir(f.hooksDir)))))
	}
	t.Run("mutex held elsewhere", func(t *testing.T) {
		f, bin, target := fixture(t)
		writeExecutable(t, target, outdated)
		writeExecutable(t, filepath.Join(bin, ".agx.exe.old.earlier"), outdated)
		holdInPowerShell(t, "$m=[Threading.Mutex]::new($false,$env:AGX_TEST_HOLD); if (!$m.WaitOne(0)) { throw 'mutex is taken' }", mutexName(f))
		began := time.Now()
		start(t, f, true)
		if took := time.Since(began); took > 15*time.Second {
			t.Errorf("startup waited %v for the mutex", took)
		}
		assertBin(t, bin, map[string][]byte{"agx.exe": outdated, ".agx.exe.old.earlier": outdated})
	})
	t.Run("mutex abandoned", func(t *testing.T) {
		f, bin, _ := fixture(t)
		// One process keeps the mutex alive while another ends without releasing it.
		holdInPowerShell(t, "$m=[Threading.Mutex]::new($false,$env:AGX_TEST_HOLD)", mutexName(f))
		owner := windowsPowerShell("if (![Threading.Mutex]::new($false,$env:AGX_TEST_HOLD).WaitOne(0)) { exit 1 }", mutexName(f))
		if out, err := owner.CombinedOutput(); err != nil {
			t.Fatalf("abandon the mutex: %v: %s", err, out)
		}
		start(t, f, true)
		assertBin(t, bin, map[string][]byte{"agx.exe": f.binary})
	})
}

// folderContents returns the contents of every file below root by relative path. A folder's path ends in a separator.
func folderContents(t *testing.T, root string) map[string]string {
	t.Helper()
	contents := map[string]string{}
	err := filepath.WalkDir(root, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		if entry.IsDir() {
			contents[rel+string(filepath.Separator)] = ""
			return nil
		}
		data, err := os.ReadFile(path)
		contents[rel] = string(data)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return contents
}

// denyMovingNewFiles lets new files be written to bin but not moved or deleted. The existing file keeps its own
// permissions, so it can still be moved and deleted.
func denyMovingNewFiles(t *testing.T, bin, existing string) {
	t.Helper()
	current, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	account := "*" + current.Uid
	icacls := func(args ...string) {
		t.Helper()
		if out, err := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "icacls.exe"), args...).CombinedOutput(); err != nil {
			t.Fatalf("icacls %q: %v: %s", args[1:], err, out)
		}
	}
	icacls(existing, "/inheritance:d")
	t.Cleanup(func() { icacls(bin, "/remove:d", account) })
	icacls(bin, "/deny", account+":(DC)", account+":(OI)(IO)(DE)")
	honorFilePermissions(t)
	probe := filepath.Join(bin, "probe")
	writeExecutable(t, probe, []byte("probe"))
	if err := os.Rename(probe, probe+".moved"); err == nil {
		t.Fatal("this account can move a file that it is denied to move")
	}
}

func writeExecutable(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0755); err != nil {
		t.Fatal(err)
	}
}

// windowsPowerShell returns a command that runs script with subject in AGX_TEST_HOLD.
func windowsPowerShell(script, subject string) *exec.Cmd {
	ps := filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	cmd := exec.Command(ps, "-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; "+script)
	cmd.Env = append(os.Environ(), "AGX_TEST_HOLD="+subject)
	return cmd
}

// holdInPowerShell runs script in another process and keeps what it opened until the test ends.
func holdInPowerShell(t *testing.T, script, subject string) {
	t.Helper()
	cmd := windowsPowerShell(script+"; [Console]::WriteLine('ready'); [void][Console]::ReadLine()", subject)
	release, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	ready, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		release.Close()
		if err := cmd.Wait(); err != nil {
			t.Error(err)
		}
	})
	line, err := bufio.NewReader(ready).ReadString('\n')
	if err != nil || strings.TrimSpace(line) != "ready" {
		t.Fatalf("holding process: %q, %v", line, err)
	}
}

func TestDispatcherProvisionPathEncoding(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX filename bytes")
	}
	for _, tc := range []struct {
		name, component string
		valid           bool
	}{
		{"valid-unicode", "¢界🙂", true},
		{"valid-ascii-control", "path\x01end", true},
		{"invalid-byte", "bad\xff", false},
		{"invalid-continuation", "bad\xc2\x01", false},
		{"truncated", "bad\xe2\x82", false},
		{"overlong", "bad\xe0\x80\x80", false},
		{"surrogate", "bad\xed\xa0\x80", false},
		{"out-of-range", "bad\xf4\x90\x80\x80", false},
		{"line-feed", "bad\nname", false},
		{"carriage-return", "bad\rname", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFetchFixture(t)
			original := filepath.Dir(f.hooksDir)
			install := filepath.Join(filepath.Dir(original), tc.component)
			if err := os.Rename(original, install); err != nil {
				if runtime.GOOS == "darwin" && (errors.Is(err, syscall.EILSEQ) || errors.Is(err, syscall.EINVAL)) {
					t.Skipf("filesystem rejects fixture filename: %v", err)
				}
				t.Fatal(err)
			}
			f.hooksDir = filepath.Join(install, "hooks")
			runtimePath := filepath.Join(f.hooksDir, "bin", f.name)
			if err := os.WriteFile(runtimePath, f.binary, 0755); err != nil {
				t.Fatal(err)
			}
			exit, stdout, stderr := f.dispatch(t, []string{"LC_ALL=C", "AGX_NO_FETCH=0", "AGX_DEBUG="}, "--provision-only")
			if tc.valid {
				want, err := filepath.EvalSymlinks(runtimePath)
				if err != nil {
					t.Fatal(err)
				}
				if exit != 0 || stdout != want+"\n" || stderr != "" {
					t.Fatalf("valid path: exit %d stdout %q stderr %q", exit, stdout, stderr)
				}
			} else if exit == 0 || stdout != "" || !strings.Contains(stderr, "single-line UTF-8 path") {
				t.Fatalf("invalid path: exit %d stdout %q stderr %q", exit, stdout, stderr)
			}
			if f.requests.Load() != 0 {
				t.Fatalf("verified offline preseed made %d requests", f.requests.Load())
			}
		})
	}
}

func TestDispatcherProvisionClosedStdout(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX file descriptor closure")
	}
	f := newFetchFixture(t)
	if err := os.WriteFile(filepath.Join(f.hooksDir, "bin", f.name), f.binary, 0755); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(f.bash, "-c", `exec "$1" ./run-hook.cmd --provision-only >&-`, "closed-stdout", f.bash)
	cmd.Dir = f.hooksDir
	cmd.Env = append(os.Environ(), "LC_ALL=C", "AGX_NO_FETCH=0", "AGX_DEBUG=")
	diag, err := cmd.CombinedOutput()
	var exit *exec.ExitError
	if !errors.As(err, &exit) || !bytes.Contains(diag, []byte("write error")) {
		t.Fatalf("closed stdout: %v diagnostic %q", err, diag)
	}
}

func TestDispatcherConcurrentProvision(t *testing.T) {
	f := newFetchFixture(t)
	type result struct {
		status    int
		out, diag string
	}
	runs := make(chan result, 3)
	for range cap(runs) {
		go func() {
			s, o, d := f.dispatch(t, nil, "--provision-only")
			runs <- result{s, o, d}
		}()
	}
	for range cap(runs) {
		r := <-runs
		if r.status != 0 || strings.TrimRight(r.out, "\r\n") != f.cached() {
			t.Errorf("concurrent provision: %#v", r)
		}
	}
	if b, err := os.ReadFile(f.cached()); err != nil || !bytes.Equal(b, f.binary) {
		t.Fatalf("published runtime: %v", err)
	}
	if files, err := os.ReadDir(filepath.Dir(f.cached())); err != nil || len(files) != 1 {
		t.Fatalf("published directory: %v, %v", files, err)
	}
}

// dispatch runs the installed script with the fixture input and captures both streams.
func (f *fetchFixture) dispatch(t *testing.T, extraEnv []string, args ...string) (int, string, string) {
	t.Helper()
	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		// Use an explicit path without interpolating the fixture directory into cmd syntax.
		cmd = exec.Command("cmd.exe", append([]string{"/d", "/c", `.\run-hook.cmd`}, args...)...)
	} else {
		cmd = exec.Command(f.bash, append([]string{"run-hook.cmd"}, args...)...)
	}
	cmd.Dir = f.hooksDir
	env := []string{}
	for _, kv := range os.Environ() {
		// The old names are dropped too, so an ambient value cannot make a
		// test pass that should prove the dispatcher ignores them.
		if strings.HasPrefix(kv, "AGX_") || strings.HasPrefix(kv, "AGX_HOOK_") {
			continue
		}
		env = append(env, kv)
	}
	env = append(env, "AGX_RELEASE_URL="+f.server.URL, "AGX_DEBUG=1")
	env = append(env, f.cacheEnv...)
	cmd.Env = append(env, extraEnv...)
	cmd.Stdin = strings.NewReader(f.stdin)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	if cmd.ProcessState == nil {
		t.Fatalf("dispatcher did not start: %v", err)
	}
	return cmd.ProcessState.ExitCode(), stdout.String(), stderr.String()
}

// cacheEntries lists files in the cache, including partials and wrongly keyed files.
func (f *fetchFixture) cacheEntries(t *testing.T) []string {
	t.Helper()
	var names []string
	err := filepath.WalkDir(f.cacheDir, func(path string, entry os.DirEntry, err error) error {
		if errors.Is(err, os.ErrNotExist) && path == f.cacheDir {
			return nil
		}
		if err != nil {
			return err
		}
		if !entry.IsDir() {
			names = append(names, entry.Name())
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return names
}

func TestDispatcherFetchesMissingBinary(t *testing.T) {
	assertFetchesMissingBinary(t, newFetchFixture(t))
}

func TestDispatcherFetchFixtureRuntime(t *testing.T) {
	name := hookbuild.HostBinary(runtime.GOOS, runtime.GOARCH)
	if name == "" {
		t.Skipf("no packaged hook binary for %s/%s", runtime.GOOS, runtime.GOARCH)
	}
	checkout := hosttest.Checkout(t)
	shipped := buildRecordRead(t, checkout, "hooks/SHA256SUMS")
	for _, state := range []string{"absent", "unpublished prebuild"} {
		t.Run(state, func(t *testing.T) {
			root := t.TempDir()
			module := filepath.Join(root, engineRel)
			if err := copyTree(filepath.Join(checkout, engineRel), module); err != nil {
				t.Fatal(err)
			}
			for _, rel := range []string{"hooks/run-hook.cmd", "hooks/fetch-hook.ps1", "hooks/SHA256SUMS"} {
				writeRel(t, root, rel, string(buildRecordRead(t, checkout, rel)))
			}
			t.Setenv("AGX_REPO_ROOT", root)
			t.Cleanup(func() {
				if !bytes.Equal(buildRecordRead(t, root, "hooks/SHA256SUMS"), shipped) {
					t.Error("fetch fixture changed the checkout's shipped checksums")
				}
			})
			var prebuilt []byte
			if state == "unpublished prebuild" {
				mutateTinyFile(t, root, "hooks/go/cmd/hook/main.go", "package main", "package main\n\n// Unpublished build.")
				result, err := hookbuild.Rebuild(hookbuild.Request{
					SourceDir: module, GoBin: "go", OutDir: filepath.Join(root, "hooks", "bin"), Names: []string{name},
				})
				if err != nil {
					t.Fatal(err)
				}
				if err := result.Targets[0].Err; err != nil {
					t.Fatal(err)
				}
				prebuilt = buildRecordRead(t, root, "hooks/bin/"+name)
				if bytes.Contains(shipped, fmt.Appendf(nil, "%x  bin/%s", sha256.Sum256(prebuilt), name)) {
					t.Fatal("prebuilt fixture must differ from the release")
				}
			}
			f := newFetchFixture(t)
			if prebuilt != nil && !bytes.Equal(f.binary, prebuilt) {
				t.Fatal("fetch fixture ignored the existing local build")
			}
			assertFetchesMissingBinary(t, f)
		})
	}
}

func assertFetchesMissingBinary(t *testing.T, f *fetchFixture) {
	t.Helper()
	// Empty stdin on claude-code is the argv/dispatch truth table's fail-closed
	// exit 1: proof the fetched binary ran, not the dispatcher's posture.
	exit, _, stderr := f.dispatch(t, nil, "claude-code", "command-guardian")
	if exit != 1 {
		t.Fatalf("fetched binary should run and exit 1 on empty stdin, got %d\nstderr: %s", exit, stderr)
	}
	if !strings.Contains(stderr, "resolved binary") {
		t.Fatalf("dispatcher did not report resolving the fetched binary:\n%s", stderr)
	}
	got, err := os.ReadFile(f.cached())
	if err != nil {
		t.Fatalf("fetched binary missing: %v", err)
	}
	if !bytes.Equal(got, f.binary) {
		t.Fatal("fetched binary differs from the selected fixture runtime")
	}
	if entries := f.cacheEntries(t); len(entries) != 1 {
		t.Fatalf("cache should hold only the binary, got %v", entries)
	}
	if n := f.requests.Load(); n != 2 {
		t.Fatalf("expected checksums and binary, got %d", n)
	}

	// The second dispatch must use the file in place, not the network.
	exit, _, stderr = f.dispatch(t, nil, "claude-code", "command-guardian")
	if exit != 1 || strings.Contains(stderr, "fetching") {
		t.Fatalf("second dispatch should run the cached binary without fetching: exit %d\n%s", exit, stderr)
	}
	if n := f.requests.Load(); n != 2 {
		t.Fatalf("cached binary should not be downloaded again, got %d requests", n)
	}
}

func TestDispatcherAcceptsChecksumCase(t *testing.T) {
	for _, spelling := range []string{"lower", "upper", "mixed"} {
		t.Run(spelling, func(t *testing.T) {
			f := newFetchFixture(t)
			manifest := filepath.Join(f.hooksDir, "SHA256SUMS")
			data, err := os.ReadFile(manifest)
			if err != nil {
				t.Fatal(err)
			}
			lines := strings.Split(string(data), "\n")
			found := false
			for i, line := range lines {
				fields := strings.Fields(line)
				if len(fields) != 2 || fields[1] != "bin/"+f.name {
					continue
				}
				digest := strings.ToLower(fields[0])
				switch spelling {
				case "upper":
					digest = strings.ToUpper(digest)
				case "mixed":
					letters := 0
					var mixed strings.Builder
					for _, r := range digest {
						if r >= 'a' && r <= 'f' {
							if letters%2 == 0 {
								r -= 'a' - 'A'
							}
							letters++
						}
						mixed.WriteRune(r)
					}
					digest = mixed.String()
					if digest == strings.ToLower(digest) || digest == strings.ToUpper(digest) {
						t.Fatal("fixture digest needs at least two hexadecimal letters for mixed case")
					}
				}
				lines[i] = strings.Replace(line, fields[0], digest, 1)
				found = true
				break
			}
			if !found {
				t.Fatalf("manifest has no host entry for %s", f.name)
			}
			if err := os.WriteFile(manifest, []byte(strings.Join(lines, "\n")), 0o644); err != nil {
				t.Fatal(err)
			}
			exit, _, stderr := f.dispatch(t, nil, "claude-code", "command-guardian")
			if exit != 1 || !strings.Contains(stderr, "resolved binary") {
				t.Fatalf("valid %s checksum must fetch and run the binary: exit %d\n%s", spelling, exit, stderr)
			}
			installed, err := os.ReadFile(f.cached())
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(installed, f.binary) {
				t.Fatal("installed bytes differ from the served binary")
			}
			if n := f.requests.Load(); n != 2 {
				t.Fatalf("expected checksums and binary, got %d requests", n)
			}
			if entries := f.cacheEntries(t); len(entries) != 1 || entries[0] != f.name {
				t.Fatalf("cache must contain only the binary, without partial files: %v", entries)
			}
		})
	}
}

func TestDispatcherRequiresReleaseChecksumsBeforeDownload(t *testing.T) {
	f := newFetchFixture(t)
	host := fmt.Sprintf("%x  %s\n", sha256.Sum256(f.binary), f.name)
	other := "agx-linux-amd64"
	if other == f.name {
		other = "agx-darwin-arm64"
	}
	peer := fmt.Sprintf("%x  %s\n", sha256.Sum256([]byte("peer")), other)
	writeRel(t, filepath.Dir(f.hooksDir), "hooks/SHA256SUMS", strings.ReplaceAll(host+peer, "  ", "  bin/"))
	for _, tc := range []struct {
		name, sums string
	}{
		{"unavailable", ""},
		{"missing runtime", peer},
		{"duplicate runtime", host + peer + host},
		{"malformed", host + peer + "bad line\n"},
		{"different platform mismatch", host + strings.Repeat("0", 64) + "  " + other + "\n"},
		{"oversized", host + peer + strings.Repeat("a", 64) + "  " + strings.Repeat("b", 16384) + "\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var checks, binaries atomic.Int64
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/v"+fetchFixtureVersion+"/SHA256SUMS" {
					checks.Add(1)
					if tc.sums == "" {
						http.NotFound(w, r)
					} else {
						w.Header().Set("Content-Length", strconv.Itoa(len(tc.sums)))
						fmt.Fprint(w, tc.sums)
					}
					return
				}
				binaries.Add(1)
				w.Write(f.binary)
			}))
			defer server.Close()
			code, out, diag := f.dispatch(t, []string{"AGX_RELEASE_URL=" + server.URL, "AGX_DEBUG="}, "copilot", "pre-tool")
			if code != 2 || out != "" || !strings.Contains(diag, "v"+fetchFixtureVersion) || !strings.Contains(diag, "SHA256SUMS") || !strings.Contains(diag, "failing closed") {
				t.Fatalf("expected versioned checksum diagnostic, got %d %q %q", code, out, diag)
			}
			if checks.Load() != 1 || binaries.Load() != 0 || len(f.cacheEntries(t)) != 0 {
				t.Fatalf("checks %d, binaries %d, cache %v", checks.Load(), binaries.Load(), f.cacheEntries(t))
			}
		})
	}
}

func TestDispatcherDiscardsMismatchedDownload(t *testing.T) {
	f := newFetchFixture(t)
	f.corruptBinary.Store(true)
	for _, guard := range []string{"pre-tool", "command-guardian", "release-guardian", "secrets-guardian"} {
		exit, _, stderr := f.dispatch(t, nil, "claude-code", guard)
		if exit != 2 || !strings.Contains(stderr, "failing closed") {
			t.Fatalf("%s: a rejected download must fail closed at exit 2, got %d\n%s", guard, exit, stderr)
		}
		if !strings.Contains(stderr, "does not match hooks/SHA256SUMS") {
			t.Fatalf("%s: the discard must be reported:\n%s", guard, stderr)
		}
		if entries := f.cacheEntries(t); len(entries) != 0 {
			t.Fatalf("%s: a rejected download must leave nothing behind, got %v", guard, entries)
		}
	}
	// A name the wrapper does not know still fetches and discards a bad
	// download, then fails open: only the four guard names fail closed.
	const hook = "unknown-hook"
	before := f.requests.Load()
	exit, stdout, stderr := f.dispatch(t, nil, "claude-code", hook)
	if exit != 0 || stdout != "" || !strings.Contains(stderr, "does not match hooks/SHA256SUMS") || f.requests.Load() != before+2 {
		t.Fatalf("%s must fetch, discard, and fail open: exit %d stdout %q stderr %q", hook, exit, stdout, stderr)
	}
	if entries := f.cacheEntries(t); len(entries) != 0 {
		t.Fatalf("rejected download left files: %v", entries)
	}
}

func TestDispatcherHonorsNoFetch(t *testing.T) {
	f := newFetchFixture(t)
	exit, _, stderr := f.dispatch(t, []string{"AGX_NO_FETCH=1"}, "claude-code", "command-guardian")
	// The cmd half names the missing binary; the Bash half reports every
	// unusable runtime, a missing binary included, with one message.
	want := "agx: guard runtime unavailable - failing closed"
	if runtime.GOOS == "windows" {
		want = "agx: guard binary missing - failing closed"
	}
	if exit != 2 || !strings.Contains(stderr, want) {
		t.Fatalf("with fetching disabled the guard must fail closed at exit 2, got %d\n%s", exit, stderr)
	}
	if n := f.requests.Load(); n != 0 {
		t.Fatalf("AGX_NO_FETCH must keep the dispatcher off the network, saw %d requests", n)
	}
	if entries := f.cacheEntries(t); len(entries) != 0 {
		t.Fatalf("nothing may be written, got %v", entries)
	}
}

// The renamed launcher reads only the AGX_ controls. Each old variable is set
// to the value that would change the outcome if it were still read: no-fetch
// would fail the guard closed, the release URL would send the download to a
// second server, and debug would add trace lines to stderr.
func TestDispatcherIgnoresOldNoFetchVariable(t *testing.T) {
	f := newFetchFixture(t)
	var oldRequests atomic.Int64
	old := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		oldRequests.Add(1)
		http.NotFound(w, r)
	}))
	t.Cleanup(old.Close)

	exit, _, stderr := f.dispatch(t, []string{
		"AGX_HOOK_NO_FETCH=1",
		"AGX_HOOK_DEBUG=1",
		"AGX_HOOK_RELEASE_URL=" + old.URL,
		"AGX_DEBUG=",
	}, "claude-code", "command-guardian")
	if exit != 1 {
		t.Fatalf("the fetched binary should run and exit 1 on empty stdin, got %d\nstderr: %s", exit, stderr)
	}
	if n := f.requests.Load(); n != 2 {
		t.Fatalf("the fixture's release server should see one checksum and one binary request, got %d", n)
	}
	if n := oldRequests.Load(); n != 0 {
		t.Fatalf("the old release URL variable must not be read, its server saw %d requests", n)
	}
	got, err := os.ReadFile(f.cached())
	if err != nil {
		t.Fatalf("fetched binary missing: %v", err)
	}
	if !bytes.Equal(got, f.binary) {
		t.Fatal("fetched binary differs from the served one")
	}
	if entries := f.cacheEntries(t); len(entries) != 1 || entries[0] != f.name {
		t.Fatalf("cache should hold only the binary, got %v", entries)
	}
	for _, leak := range []string{"AGX_HOOK", "run-hook", "fetch-hook.ps1"} {
		if strings.Contains(stderr, leak) {
			t.Fatalf("stderr must not mention %q:\n%s", leak, stderr)
		}
	}

	control := newFetchFixture(t)
	controlExit, _, controlStderr := control.dispatch(t, []string{"AGX_DEBUG="}, "claude-code", "command-guardian")
	if controlExit != exit || controlStderr != stderr {
		t.Fatalf("old variables changed the dispatch: exit %d stderr %q, control exit %d stderr %q", exit, stderr, controlExit, controlStderr)
	}
}

func TestDispatcherGroupedMissingBinaryPostures(t *testing.T) {
	for _, hook := range []string{"pre-tool", "command-guardian", "release-guardian", "secrets-guardian", "unknown-hook"} {
		t.Run(hook, func(t *testing.T) {
			f := newFetchFixture(t)
			exit, stdout, stderr := f.dispatch(t, []string{"AGX_NO_FETCH=1", "AGX_DEBUG="}, "claude-code", hook)
			closed := hook == "pre-tool" || strings.HasSuffix(hook, "guardian")
			if closed {
				if exit != 2 || !strings.Contains(stderr, "failing closed") {
					t.Fatalf("%s must fail closed: exit %d stderr %q", hook, exit, stderr)
				}
			} else if exit != 0 || stdout != "" || stderr != "" {
				t.Fatalf("%s must fail open silently: exit %d stdout %q stderr %q", hook, exit, stdout, stderr)
			}
			if n := f.requests.Load(); n != 0 {
				t.Fatalf("no-fetch made %d requests", n)
			}
		})
	}
}

func TestDispatcherUnexecutableBinaryPostures(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix execute-bit posture; cmd startup failure is separately inspected")
	}
	for _, hook := range []string{"pre-tool", "command-guardian", "release-guardian", "secrets-guardian"} {
		t.Run(hook, func(t *testing.T) {
			f := newFetchFixture(t)
			if err := os.WriteFile(filepath.Join(f.hooksDir, "bin", f.name), f.binary, 0o644); err != nil {
				t.Fatal(err)
			}
			exit, _, stderr := f.dispatch(t, []string{"AGX_NO_FETCH=1", "AGX_DEBUG="}, "claude-code", hook)
			if exit != 2 || !strings.Contains(stderr, "failing closed") {
				t.Fatalf("unexecutable guard: exit %d stderr %q", exit, stderr)
			}
		})
	}
}

// An executable bit does not guarantee a usable interpreter or executable
// image. These fixtures reach the kernel launch failure after wrapper lookup.
func TestDispatcherKernelStartupFailurePostures(t *testing.T) {
	for _, args := range [][]string{{"claude-code", "pre-tool"}, {"claude-code", "command-guardian"}} {
		t.Run(strings.Join(args, "/"), func(t *testing.T) {
			f := newFetchFixture(t)
			binary := filepath.Join(f.hooksDir, "bin", f.name)
			body := "#!/" + filepath.ToSlash(filepath.Join(t.TempDir(), "missing-interpreter")) + "\n"
			if runtime.GOOS == "windows" {
				body = "fixture: not a Windows executable image\n"
			}
			recordManifest(t, f.hooksDir, f.name, []byte(body))
			if err := os.WriteFile(binary, []byte(body), 0o755); err != nil {
				t.Fatal(err)
			}
			control := exec.Command(binary)
			if err := control.Run(); err == nil || control.ProcessState != nil {
				t.Fatalf("fixture must fail kernel startup without executing a child: err=%v state=%v", err, control.ProcessState)
			}
			exit, stdout, stderr := f.dispatch(t, []string{"AGX_NO_FETCH=1", "AGX_DEBUG="}, args...)
			// Bash's unchanged exec failure status. Newer Bash reports an unusable
			// interpreter as 126 (found, not executable) where older Bash says 127.
			wants := []int{127, 126}
			switch runtime.GOOS {
			case "windows":
				wants = []int{216} // cmd's unchanged incompatible-image launch status.
			case "darwin":
				wants = []int{127, 126, 1} // macOS Bash 3.2 reports an unusable interpreter as 1.
			}
			switch args[1] {
			case "pre-tool":
				wants = []int{2}
				if !strings.Contains(stderr, "failing closed") {
					t.Errorf("startup failure must report the guard posture: %q", stderr)
				}
			}
			if !slices.Contains(wants, exit) || stdout != "" || stderr == "" {
				t.Fatalf("kernel startup failure posture: exit %d want one of %v stdout %q stderr %q", exit, wants, stdout, stderr)
			}
			if n := f.requests.Load(); n != 0 {
				t.Fatalf("present executable must not fetch: %d requests", n)
			}
		})
	}
}

func TestDispatcherNativeWindowsEventStatuses(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("native Windows child-status normalization; Unix successful exec preserves all child statuses")
	}
	root := t.TempDir()
	source := filepath.Join(root, "status.go")
	// This helper only emits arbitrary streams/statuses. It implements no Agentics
	// input, routing, or provider response behavior.
	program := `package main
import ("os"; "strconv"; "encoding/json")
func main() {
 if os.Getenv("AGX_TEST_CHILD_ARGV")!="" { json.NewEncoder(os.Stdout).Encode(os.Args[1:]); return }
 os.Stdout.WriteString(os.Getenv("AGX_TEST_CHILD_STDOUT"))
 os.Stderr.WriteString(os.Getenv("AGX_TEST_CHILD_STDERR"))
 status, err := strconv.Atoi(os.Getenv("AGX_TEST_CHILD_STATUS"))
 if err != nil { panic(err) }
 os.Exit(status)
}
`
	if err := os.WriteFile(source, []byte(program), 0o644); err != nil {
		t.Fatal(err)
	}
	helper := filepath.Join(root, "status.exe")
	if output, err := exec.Command("go", "build", "-o", helper, source).CombinedOutput(); err != nil {
		t.Fatalf("build native status fixture: %v\n%s", err, output)
	}
	data, err := os.ReadFile(helper)
	if err != nil {
		t.Fatal(err)
	}
	t.Run("argv", func(t *testing.T) {
		f := newFetchFixture(t)
		recordManifest(t, f.hooksDir, f.name, data)
		if err := os.WriteFile(filepath.Join(f.hooksDir, "bin", f.name), data, 0755); err != nil {
			t.Fatal(err)
		}
		args := []string{"claude-code", "command-guardian", "--mode", "block", "two words", "", "a !& b", "eight", "nine", "ten"}
		status, out, diag := f.dispatch(t, []string{"AGX_NO_FETCH=0", "AGX_DEBUG=", "AGX_TEST_CHILD_ARGV=1"}, args...)
		var got []string
		if err := json.Unmarshal([]byte(out), &got); err != nil || !slices.Equal(got, args) || status != 0 || diag != "" {
			t.Fatalf("native argv: %v %d %q %q", err, status, out, diag)
		}
	})
	check := func(t *testing.T, status, want int, childOut string, args ...string) {
		t.Helper()
		f := newFetchFixture(t)
		recordManifest(t, f.hooksDir, f.name, data)
		if err := os.WriteFile(filepath.Join(f.hooksDir, "bin", f.name), data, 0o755); err != nil {
			t.Fatal(err)
		}
		diagnostic := "fixture stderr\n"
		exit, stdout, stderr := f.dispatch(t, []string{"AGX_NO_FETCH=1", "AGX_DEBUG=", "AGX_TEST_CHILD_STDOUT=" + childOut, "AGX_TEST_CHILD_STDERR=" + diagnostic, "AGX_TEST_CHILD_STATUS=" + strconv.Itoa(status)}, args...)
		if exit != want {
			t.Fatalf("child status propagation: exit %d want %d stdout %q stderr %q", exit, want, stdout, stderr)
		}
		if args[0] == "antigravity" && args[1] == "pre-tool" && status != 0 {
			assertAntigravityFailClosedJSON(t, stdout, "agx: guard runtime unavailable - failing closed")
			if !strings.HasPrefix(stderr, diagnostic) || !strings.Contains(stderr, "failing closed") {
				t.Fatalf("antigravity guard normalization must retain child stderr and add posture: %q", stderr)
			}
			return
		}
		if stdout != childOut {
			t.Fatalf("child stdout propagation: stdout %q want %q stderr %q", stdout, childOut, stderr)
		}
		if args[1] == "pre-tool" && status != 0 && status != 2 {
			if !strings.HasPrefix(stderr, diagnostic) || !strings.Contains(stderr, "failing closed") {
				t.Fatalf("guard normalization must retain child stderr and add posture: %q", stderr)
			}
		} else if stderr != diagnostic {
			t.Fatalf("child stderr changed: got %q want %q", stderr, diagnostic)
		}
	}
	for _, provider := range []string{"claude-code", "codex", "copilot", "antigravity"} {
		for _, status := range []int{0, 1, 2, 7, 216} {
			t.Run(provider+"/pre-tool/"+strconv.Itoa(status), func(t *testing.T) {
				want := status
				childOut := "fixture stdout\n"
				if provider == "antigravity" {
					if status != 0 {
						want = 0
						childOut = "partial stdout\n"
					}
				} else if status != 0 && status != 2 {
					want = 2
				}
				check(t, status, want, childOut, provider, "pre-tool")
			})
		}
	}
	for _, hook := range []string{"command-guardian", "release-guardian", "secrets-guardian"} {
		t.Run("legacy/"+hook, func(t *testing.T) { check(t, 216, 216, "fixture stdout\n", "claude-code", hook) })
		t.Run("legacy-antigravity/"+hook, func(t *testing.T) { check(t, 216, 216, "fixture stdout\n", "antigravity", hook) })
	}
}

// assertAntigravityFailClosedJSON verifies that stdout is exactly one JSON line
// carrying decision "deny" and the expected reason string.
func assertAntigravityFailClosedJSON(t *testing.T, stdout, wantReason string) {
	t.Helper()
	trimmed := strings.TrimRight(stdout, "\r\n")
	if strings.ContainsAny(trimmed, "\r\n") {
		t.Fatalf("antigravity fail-closed stdout must be single-line JSON, got %q", stdout)
	}
	var doc map[string]any
	if err := json.Unmarshal([]byte(trimmed), &doc); err != nil {
		t.Fatalf("antigravity fail-closed stdout is not valid JSON: %v; stdout=%q", err, stdout)
	}
	if doc["decision"] != "deny" || doc["reason"] != wantReason || len(doc) != 2 {
		t.Fatalf("antigravity fail-closed JSON = %v, want decision=deny reason=%q", doc, wantReason)
	}
}

func TestDispatcherAntigravityMissingBinaryFailsClosedJSON(t *testing.T) {
	wantReason := "agx: guard runtime unavailable - failing closed"
	if runtime.GOOS == "windows" {
		wantReason = "agx: guard binary missing - failing closed"
	}
	for _, hook := range []string{"pre-tool", "command-guardian", "release-guardian", "secrets-guardian", "unknown-hook"} {
		t.Run(hook, func(t *testing.T) {
			f := newFetchFixture(t)
			exit, stdout, stderr := f.dispatch(t, []string{"AGX_NO_FETCH=1", "AGX_DEBUG="}, "antigravity", hook)
			closed := hook == "pre-tool" || strings.HasSuffix(hook, "guardian")
			if closed {
				if exit != 0 {
					t.Fatalf("%s must fail closed at exit 0 for antigravity, got %d\nstdout: %q\nstderr: %q", hook, exit, stdout, stderr)
				}
				assertAntigravityFailClosedJSON(t, stdout, wantReason)
				if !strings.Contains(stderr, wantReason) {
					t.Fatalf("%s stderr must carry the fail-closed diagnostic, got %q", hook, stderr)
				}
			} else if exit != 0 || stdout != "" || stderr != "" {
				t.Fatalf("%s must fail open silently: exit %d stdout %q stderr %q", hook, exit, stdout, stderr)
			}
			if n := f.requests.Load(); n != 0 {
				t.Fatalf("no-fetch made %d requests", n)
			}
		})
	}
}

func TestDispatcherAntigravityFailedFetchFailsClosedJSON(t *testing.T) {
	wantReason := "agx: guard runtime unavailable - failing closed"
	if runtime.GOOS == "windows" {
		wantReason = "agx: guard binary missing - failing closed"
	}
	f := newFetchFixture(t)
	f.corruptBinary.Store(true)
	for _, guard := range []string{"pre-tool", "command-guardian", "release-guardian", "secrets-guardian"} {
		t.Run(guard, func(t *testing.T) {
			exit, stdout, stderr := f.dispatch(t, nil, "antigravity", guard)
			if exit != 0 {
				t.Fatalf("%s: a rejected download must fail closed at exit 0 for antigravity, got %d\nstdout: %q\nstderr: %q", guard, exit, stdout, stderr)
			}
			assertAntigravityFailClosedJSON(t, stdout, wantReason)
			if !strings.Contains(stderr, "does not match hooks/SHA256SUMS") || !strings.Contains(stderr, "failing closed") {
				t.Fatalf("%s: stderr must report discard and fail-closed posture:\n%s", guard, stderr)
			}
			if entries := f.cacheEntries(t); len(entries) != 0 {
				t.Fatalf("%s: a rejected download must leave nothing behind, got %v", guard, entries)
			}
		})
	}
}

func TestDispatcherAntigravityKernelStartupFailureFailsClosedJSON(t *testing.T) {
	f := newFetchFixture(t)
	binary := filepath.Join(f.hooksDir, "bin", f.name)
	body := "#!/" + filepath.ToSlash(filepath.Join(t.TempDir(), "missing-interpreter")) + "\n"
	if runtime.GOOS == "windows" {
		body = "fixture: not a Windows executable image\n"
	}
	recordManifest(t, f.hooksDir, f.name, []byte(body))
	if err := os.WriteFile(binary, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	exit, stdout, stderr := f.dispatch(t, []string{"AGX_NO_FETCH=1", "AGX_DEBUG="}, "antigravity", "pre-tool")
	if exit != 0 {
		t.Fatalf("antigravity kernel startup failure must exit 0, got %d\nstdout: %q\nstderr: %q", exit, stdout, stderr)
	}
	assertAntigravityFailClosedJSON(t, stdout, "agx: guard runtime unavailable - failing closed")
	if !strings.Contains(stderr, "agx: guard runtime unavailable - failing closed") {
		t.Fatalf("antigravity kernel startup failure must report guard posture on stderr: %q", stderr)
	}
	if n := f.requests.Load(); n != 0 {
		t.Fatalf("present executable must not fetch: %d requests", n)
	}
}

func TestDispatcherAntigravityUnixNonZeroChildFailsClosedJSON(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix bash-half child-status normalization; Windows cmd half is tested in TestDispatcherNativeWindowsEventStatuses")
	}
	for _, status := range []int{0, 1, 2, 7} {
		t.Run("status-"+strconv.Itoa(status), func(t *testing.T) {
			f := newFetchFixture(t)
			body := "#!/bin/sh\n"
			if status == 0 {
				body += "printf '{\"decision\":\"allow\"}\\n'\n"
			} else {
				body += "printf 'partial stdout\\n'\n"
			}
			body += "printf 'child stderr\\n' >&2\nexit " + strconv.Itoa(status) + "\n"
			recordManifest(t, f.hooksDir, f.name, []byte(body))
			if err := os.WriteFile(filepath.Join(f.hooksDir, "bin", f.name), []byte(body), 0o755); err != nil {
				t.Fatal(err)
			}
			exit, stdout, stderr := f.dispatch(t, []string{"AGX_NO_FETCH=1", "AGX_DEBUG="}, "antigravity", "pre-tool")
			if exit != 0 {
				t.Fatalf("antigravity pre-tool exit=%d want 0 (stdout=%q stderr=%q)", exit, stdout, stderr)
			}
			if status == 0 {
				if stdout != "{\"decision\":\"allow\"}\n" || stderr != "child stderr\n" {
					t.Fatalf("status 0 streams altered: stdout=%q stderr=%q", stdout, stderr)
				}
				return
			}
			assertAntigravityFailClosedJSON(t, stdout, "agx: guard runtime unavailable - failing closed")
			if !strings.HasPrefix(stderr, "child stderr\n") || !strings.Contains(stderr, "agx: guard runtime unavailable - failing closed") {
				t.Fatalf("non-zero child stderr must be retained alongside posture: %q", stderr)
			}
		})
	}
	// Verify in-memory capture preserves exact trailing newlines (0, 1, or many)
	// and empty stdout without touching TMPDIR or invoking mktemp/cat/rm.
	for _, tc := range []struct {
		name string
		body string
		want string
	}{
		{"empty", "#!/bin/sh\nexit 0\n", ""},
		{"no-newline", "#!/bin/sh\nprintf '{\"decision\":\"allow\"}'\n", `{"decision":"allow"}`},
		{"multi-newline", "#!/bin/sh\nprintf '{\"decision\":\"allow\"}\\n\\n'\n", "{\"decision\":\"allow\"}\n\n"},
	} {
		t.Run("preserve-"+tc.name, func(t *testing.T) {
			f := newFetchFixture(t)
			recordManifest(t, f.hooksDir, f.name, []byte(tc.body))
			if err := os.WriteFile(filepath.Join(f.hooksDir, "bin", f.name), []byte(tc.body), 0o755); err != nil {
				t.Fatal(err)
			}
			badTmp := filepath.Join(t.TempDir(), "not-a-dir")
			if err := os.WriteFile(badTmp, nil, 0o644); err != nil {
				t.Fatal(err)
			}
			exit, stdout, stderr := f.dispatch(t, []string{"AGX_NO_FETCH=1", "AGX_DEBUG=", "TMPDIR=" + badTmp}, "antigravity", "pre-tool")
			if exit != 0 || stdout != tc.want || stderr != "" {
				t.Fatalf("preserve-%s: exit=%d stdout=%q want=%q stderr=%q", tc.name, exit, stdout, tc.want, stderr)
			}
		})
	}
}

func TestDispatcherFailsClosedWhenReleaseIsAbsent(t *testing.T) {
	f := newFetchFixture(t)
	plugin := filepath.Join(f.hooksDir, "..", ".claude-plugin", "plugin.json")
	if err := os.WriteFile(plugin, []byte(`{"name": "agentics", "version": "8.8.8"}`+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	exit, _, stderr := f.dispatch(t, nil, "claude-code", "command-guardian")
	if exit != 2 || !strings.Contains(stderr, "failing closed") {
		t.Fatalf("a missing release must fail closed at exit 2, got %d\n%s", exit, stderr)
	}
	if entries := f.cacheEntries(t); len(entries) != 0 {
		t.Fatalf("a failed download must leave nothing behind, got %v", entries)
	}
}

// TestDispatcherReadsPluginVersionLikeConvertFromJSON runs fetch-hook.ps1 on
// metadata its fast version read does not take: the escaped and recased forms
// ConvertFrom-Json accepts, and an escape that decodes to a cache path
// traversal, which the version check must still reject.
func TestDispatcherReadsPluginVersionLikeConvertFromJSON(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("fetch-hook.ps1 reads the plugin version only on Windows")
	}
	f := newFetchFixture(t)
	plugin := filepath.Join(f.hooksDir, "..", ".claude-plugin", "plugin.json")
	for _, tc := range []struct{ name, metadata, diag string }{
		{"escaped version", `{"name": "agentics", "version": "9.\u0039.9"}`, ""},
		{"escaped key", `{"name": "agentics", "ver\u0073ion": "9.9.9"}`, ""},
		{"recased key", `{"name": "agentics", "Version": "9.9.9"}`, ""},
		{"escaped traversal", `{"name": "agentics", "version": "9.9.9\u005c..\u005c9.9.9"}`, "invalid version in installed plugin metadata"},
	} {
		if err := os.WriteFile(plugin, []byte(tc.metadata), 0o644); err != nil {
			t.Fatal(err)
		}
		exit, stdout, stderr := f.dispatch(t, nil, "--provision-only")
		if tc.diag != "" {
			if exit == 0 || stdout != "" || !strings.Contains(stderr, tc.diag) {
				t.Errorf("%s: exit %d stdout %q, want a failure with %q\n%s", tc.name, exit, stdout, tc.diag, stderr)
			}
			continue
		}
		if got := strings.TrimRight(stdout, "\r\n"); exit != 0 || got != f.cached() {
			t.Errorf("%s: exit %d stdout %q, want %q\n%s", tc.name, exit, got, f.cached(), stderr)
		}
	}
}

// pluginVersionHarness follows the text of Read-PluginVersion in a script. It
// prints whether reading the shipped metadata loaded the module that
// ConvertFrom-Json lives in, then one line per document with what
// Read-PluginVersion and ConvertFrom-Json make of it.
const pluginVersionHarness = `
param([string]$Shipped, [string]$Documents)
$ErrorActionPreference = 'Stop'
function Format-Value($value) {
    if ($null -eq $value) { return 'null' }
    return $value.GetType().Name + ' ' + $value
}
$got = Format-Value (Read-PluginVersion ([IO.File]::ReadAllText($Shipped)))
$loaded = [bool](Get-Module Microsoft.PowerShell.Utility)
[Console]::Out.WriteLine("shipped|$got|$loaded")
foreach ($file in [IO.Directory]::GetFiles($Documents)) {
    $text = [IO.File]::ReadAllText($file)
    $fast = try { Format-Value (Read-PluginVersion $text) } catch { 'throws' }
    $slow = try { Format-Value ($text | ConvertFrom-Json).version } catch { 'throws' }
    [Console]::Out.WriteLine([IO.Path]::GetFileName($file) + "|$fast|$slow")
}
`

// TestPluginVersionReadAgreesWithConvertFromJSON compares fetch-hook.ps1's
// version read with ConvertFrom-Json, document by document, and requires the
// shipped metadata to stay on the path that loads no module.
func TestPluginVersionReadAgreesWithConvertFromJSON(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("fetch-hook.ps1 runs under Windows PowerShell")
	}
	documents := []string{
		`{"version":"1.2.3"}`,
		"{\r\n\t\"version\" : \"1.2.3\"\r\n}\r\n",
		`{"version":"1.\u0032.3"}`,
		`{"ver\u0073ion":"1.2.3"}`,
		`{"version":"1.2.3\u002f..\/.."}`,
		`{"Version":"1.2.3"}`,
		`{"version":""}`,
		`{"version":" \"1.2.3"}`,
		// Repeated keys, exact and in another case.
		`{"version":"1.2.3","version":"4.5.6"}`,
		`{"version":"1.2.3","Version":"4.5.6"}`,
		`{"version":"1.2.3","ver\u0073ion":"4.5.6"}`,
		`{"name":"a","name":"b","version":"1.2.3"}`,
		`{"name":"a","NAME":"b","version":"1.2.3"}`,
		`{"author":{"name":"a","Name":"b"},"version":"1.2.3"}`,
		`{"author":{"name":"a","name":"b"},"version":"1.2.3"}`,
		`{"a":{"name":"a"},"b":{"Name":"b"},"version":"1.2.3"}`,
		// A version that is nested, or is not a string.
		`{"author":{"version":"9.9.9"},"version":"1.2.3"}`,
		`{"author":{"version":"9.9.9"}}`,
		`{"version":{"a":"b"}}`,
		`{"version":["1.2.3"]}`,
		`{"version":1.2}`,
		`{"version":null}`,
		`{}`, `[]`, `[{"version":"1.2.3"}]`, `"version"`, "", " ",
		// Property names PowerShell or its JSON reader treats specially.
		`{"":"x","version":"1.2.3"}`,
		`{"__type":"x","version":"1.2.3"}`,
		`{"psobject":"x","version":"1.2.3"}`,
		`{"PSBase":"x","version":"1.2.3"}`,
		`{"author":{"pstypenames":"x"},"version":"1.2.3"}`,
		`{"count":"x","keys":"y","length":"z","GetType":"q","author":{"values":"v"},"version":"1.2.3"}`,
		// Other values, valid and not.
		`{"a":[],"b":{},"c":["x" , "y"],"d":true,"e":-1.5e3,"f":null,"version":"1.2.3"}`,
		`{"a":{"b":"c","d":"e","f":"g"},"version":"1.2.3"}`,
		`{"a":[["x"],{"b":{"c":"d"}}],"version":"1.2.3"}`,
		`{"a":[1 2],"version":"1.2.3"}`,
		`{"a":["x",],"version":"1.2.3"}`,
		`{"a":["x" "y"],"version":"1.2.3"}`,
		`{"a":{"b" "c"},"version":"1.2.3"}`,
		`{"a":[}],"version":"1.2.3"}`,
		`{"a":"b\q","version":"1.2.3"}`,
		`{"a":"/Date(1)/","version":"1.2.3"}`,
		`{"a":"\/Date(99999999999999999999)\/","version":"1.2.3"}`,
		"{\"a\":\"b\tc\",\"version\":\"1.2.3\"}",
		"{\"a\":\"\u2028\u007f\u00e9\U0001f642\",\"version\":\"1.2.3\"}",
		"{\"\u00e9\":\"a\",\"\u00c9\":\"b\",\"version\":\"1.2.3\"}",
		"{\"version\":\"1.2.3\",\u00a0\"a\":\"b\"}",
		`{"version":"1.2.3",}`,
		`{"version":"1.2.3"} x`,
		`{"version":"1.2.3"`,
		`{"version":"1.2.3}`,
		`{version:"1.2.3"}`,
		`{'version':'1.2.3'}`,
	}
	repo := hosttest.Checkout(t)
	data, err := os.ReadFile(filepath.Join(repo, "hooks", "fetch-hook.ps1"))
	if err != nil {
		t.Fatal(err)
	}
	script := strings.ReplaceAll(string(data), "\r\n", "\n")
	_, rest, found := strings.Cut(script, "\nfunction Read-PluginVersion")
	body, _, closed := strings.Cut(rest, "\n}\n")
	if !found || !closed {
		t.Fatal("fetch-hook.ps1 has no Read-PluginVersion function")
	}
	params, harness, _ := strings.Cut(strings.TrimPrefix(pluginVersionHarness, "\n"), "\n")
	dir := t.TempDir()
	docs := filepath.Join(dir, "documents")
	if err := os.Mkdir(docs, 0o755); err != nil {
		t.Fatal(err)
	}
	for i, text := range documents {
		if err := os.WriteFile(filepath.Join(docs, strconv.Itoa(i)), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	path := filepath.Join(dir, "compare.ps1")
	if err := os.WriteFile(path, []byte(params+"\nfunction Read-PluginVersion"+body+"\n}\n"+harness), 0o644); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(hookutiltest.RequireInterpreter(t, "powershell"), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path,
		"-Shipped", filepath.Join(repo, ".claude-plugin", "plugin.json"), "-Documents", docs)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("compare.ps1: %v\n%s", err, out)
	}
	var plugin struct{ Version string }
	metadata, err := os.ReadFile(filepath.Join(repo, ".claude-plugin", "plugin.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(metadata, &plugin); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(strings.ReplaceAll(string(out), "\r\n", "\n")), "\n")
	if want := "shipped|String " + plugin.Version + "|False"; lines[0] != want {
		t.Errorf("shipped metadata: %q, want %q", lines[0], want)
	}
	if len(lines) != 1+len(documents) {
		t.Fatalf("got %d results for %d documents:\n%s", len(lines)-1, len(documents), out)
	}
	for _, line := range lines[1:] {
		fields := strings.Split(line, "|")
		i, err := strconv.Atoi(fields[0])
		if err != nil || len(fields) != 3 {
			t.Fatalf("unexpected result %q", line)
		}
		if fields[1] != fields[2] {
			t.Errorf("%s: Read-PluginVersion gives %q, ConvertFrom-Json gives %q", documents[i], fields[1], fields[2])
		}
	}
}

// A manifest line that appears twice must still resolve to one hash. Both
// copies must agree with the same unique release entry.
func TestDispatcherToleratesDuplicateManifestEntry(t *testing.T) {
	f := newFetchFixture(t)
	path := filepath.Join(f.hooksDir, "SHA256SUMS")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var dup string
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasSuffix(line, "bin/"+f.name) {
			dup = line
		}
	}
	if dup == "" {
		t.Fatalf("hooks/SHA256SUMS has no entry for %s; the checkout is inconsistent", f.name)
	}
	if err := os.WriteFile(path, append(data, []byte(dup+"\n")...), 0o644); err != nil {
		t.Fatal(err)
	}
	exit, _, stderr := f.dispatch(t, nil, "claude-code", "command-guardian")
	if exit != 1 || strings.Contains(stderr, "does not match") {
		t.Fatalf("a duplicated manifest line must not reject correct bytes: exit %d\n%s", exit, stderr)
	}
	if entries := f.cacheEntries(t); len(entries) != 1 || entries[0] != f.name {
		t.Fatalf("cache should hold only the binary, got %v", entries)
	}
}

// Without a SHA-256 tool the Unix half cannot check a download, so it must
// not start one, and it must not report a mismatch it never measured.
func TestDispatcherStaysOfflineWithoutSHA256Tool(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fetch-hook.ps1 hashes through .NET SHA256, which every Windows PowerShell carries")
	}
	f := newFetchFixture(t)
	// PATH holds only what the dispatcher needs besides a hash tool, so
	// `command -v` finds neither sha256sum nor shasum.
	bin := t.TempDir()
	for _, tool := range []string{"bash", "curl", "awk", "sed", "head", "mkdir", "rm", "chmod", "mv", "dirname", "basename"} {
		var p string
		if tool == "bash" {
			p = hookutiltest.RequireInterpreter(t, tool)
		} else {
			var err error
			if p, err = exec.LookPath(tool); err != nil {
				t.Skipf("%s not available", tool)
			}
		}
		if err := os.Symlink(p, filepath.Join(bin, tool)); err != nil {
			t.Fatal(err)
		}
	}
	exit, _, stderr := f.dispatch(t, []string{"PATH=" + bin}, "claude-code", "command-guardian")
	if exit != 2 || !strings.Contains(stderr, "failing closed") {
		t.Fatalf("the guard must fail closed at exit 2, got %d\n%s", exit, stderr)
	}
	if strings.Contains(stderr, "does not match") || strings.Contains(stderr, "command not found") {
		t.Fatalf("no checksum was computed, so none may be reported:\n%s", stderr)
	}
	if n := f.requests.Load(); n != 0 {
		t.Fatalf("a host that cannot verify must not download, saw %d requests", n)
	}
	if entries := f.cacheEntries(t); len(entries) != 0 {
		t.Fatalf("nothing may be written, got %v", entries)
	}
}

func TestDispatcherInterruptedFetchRetries(t *testing.T) {
	f := newFetchFixture(t)
	var attempts atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v"+fetchFixtureVersion+"/SHA256SUMS" {
			fmt.Fprintf(w, "%x  %s\n", sha256.Sum256(f.binary), f.name)
			return
		}
		if r.URL.Path != "/v"+fetchFixtureVersion+"/"+f.name {
			http.NotFound(w, r)
			return
		}
		// An incomplete response cannot become the final runtime.
		w.Header().Set("Content-Length", strconv.Itoa(len(f.binary)))
		if attempts.Add(1) == 1 {
			w.Write(f.binary[:16])
			return
		}
		w.Write(f.binary)
	}))
	defer server.Close()
	env := []string{"AGX_RELEASE_URL=" + server.URL, "AGX_DEBUG="}
	s, o, d := f.dispatch(t, env, "--provision-only")
	if s == 0 || o != "" || d == "" || len(f.cacheEntries(t)) != 0 {
		t.Fatalf("partial response: %d %q %q leftovers %v", s, o, d, f.cacheEntries(t))
	}
	s, o, d = f.dispatch(t, env, "--provision-only")
	if s != 0 || strings.TrimRight(o, "\r\n") != f.cached() || attempts.Load() != 2 {
		t.Fatalf("retry: %d %q %q attempts %d", s, o, d, attempts.Load())
	}
}

func TestDispatcherRejectsCacheAliases(t *testing.T) {
	for _, component := range []string{"slug", "version", "digest", "asset"} {
		t.Run(component, func(t *testing.T) {
			f := newFetchFixture(t)
			alias := f.cached()
			for _, level := range []string{"asset", "digest", "version"} {
				if component == level {
					break
				}
				alias = filepath.Dir(alias)
			}
			if err := os.MkdirAll(filepath.Dir(alias), 0755); err != nil {
				t.Fatal(err)
			}
			target := t.TempDir()
			// Even valid bytes reachable through an alias must be refused.
			rel, err := filepath.Rel(alias, f.cached())
			if err != nil {
				t.Fatal(err)
			}
			if rel != "." {
				outside := filepath.Join(target, rel)
				if err := os.MkdirAll(filepath.Dir(outside), 0755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(outside, f.binary, 0755); err != nil {
					t.Fatal(err)
				}
			} else if runtime.GOOS != "windows" {
				target = filepath.Join(target, "runtime")
				if err := os.WriteFile(target, f.binary, 0755); err != nil {
					t.Fatal(err)
				}
			}
			if runtime.GOOS == "windows" {
				// Junctions do not require the optional Windows symlink privilege.
				cmd := exec.Command("cmd", "/d", "/c", "mklink", "/J", "alias", target)
				cmd.Dir = filepath.Dir(alias)
				if b, err := cmd.CombinedOutput(); err != nil {
					t.Fatalf("junction: %v: %s", err, b)
				}
				if err := os.Rename(filepath.Join(filepath.Dir(alias), "alias"), alias); err != nil {
					t.Fatal(err)
				}
			} else if err := os.Symlink(target, alias); err != nil {
				t.Fatal(err)
			}
			s, o, d := f.dispatch(t, nil, "--provision-only")
			if s == 0 || o != "" || d == "" || f.requests.Load() != 0 {
				t.Fatalf("cache alias accepted or fetched: %d %q %q requests %d", s, o, d, f.requests.Load())
			}
		})
	}
}

func TestDispatcherUnavailableCacheAndUnsafeMetadata(t *testing.T) {
	f := newFetchFixture(t)
	for _, env := range [][]string{{"LOCALAPPDATA=", "XDG_CACHE_HOME=", "HOME="}, {"LOCALAPPDATA=relative", "XDG_CACHE_HOME=relative", "HOME=relative"}} {
		s, o, d := f.dispatch(t, env, "--provision-only")
		if s == 0 || o != "" || !strings.Contains(d, "cache") || f.requests.Load() != 0 {
			t.Fatalf("unusable user cache: %d %q %q", s, o, d)
		}
	}
	plugin := filepath.Join(f.hooksDir, "..", ".claude-plugin", "plugin.json")
	if err := os.WriteFile(plugin, []byte("{\"version\":\"../../escape\"}"), 0644); err != nil {
		t.Fatal(err)
	}
	s, o, d := f.dispatch(t, nil, "--provision-only")
	if s == 0 || o != "" || d == "" || f.requests.Load() != 0 {
		t.Fatalf("unsafe version: %d %q %q", s, o, d)
	}
}

func TestDispatcherIgnoresOtherRuntimeIdentities(t *testing.T) {
	f := newFetchFixture(t)
	validDir := filepath.Dir(f.cached())
	for _, candidate := range []string{
		filepath.Join(filepath.Dir(filepath.Dir(validDir)), "1.0.0", filepath.Base(validDir), f.name),
		filepath.Join(filepath.Dir(validDir), strings.Repeat("0", 64), f.name),
		filepath.Join(validDir, "."+f.name+".part.orphan"),
		filepath.Join(f.hooksDir, f.name),
	} {
		if err := os.MkdirAll(filepath.Dir(candidate), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(candidate, f.binary, 0755); err != nil {
			t.Fatal(err)
		}
	}
	env := []string{"PATH=" + f.hooksDir + string(os.PathListSeparator) + os.Getenv("PATH"), "AGX_NO_FETCH=0"}
	s, o, d := f.dispatch(t, env, "--provision-only")
	if s == 0 || o != "" || !strings.Contains(d, "agx:") || f.requests.Load() != 0 {
		t.Fatalf("unrelated runtime accepted: %d %q %q", s, o, d)
	}
}

func TestDispatcherVerifiedGuardReadsStdin(t *testing.T) {
	f := newFetchFixture(t)
	payloadDir := filepath.Join(hosttest.Checkout(t), "hooks", "go", "surfaces", "claude-code", "payloads")
	env := []string{"CLAUDE_PLUGIN_ROOT=" + filepath.Dir(f.hooksDir), "CLAUDE_PLUGIN_DATA=" + t.TempDir(), "AGX_DEBUG="}
	for _, tc := range []struct {
		file   string
		status int
	}{{"pre-tool-use.json", 0}, {"pre-tool-use-dangerous.json", 2}} {
		data, err := os.ReadFile(filepath.Join(payloadDir, tc.file))
		if err != nil {
			t.Fatal(err)
		}
		f.stdin = string(data)
		s, o, d := f.dispatch(t, env, "claude-code", "command-guardian", "--mode", "block")
		if s != tc.status || o != "" || (s == 0 && d != "") || (s == 2 && !strings.Contains(d, "destructive_file_ops")) {
			t.Fatalf("guard for %s: %d %q %q", tc.file, s, o, d)
		}
	}
	if f.requests.Load() != 2 {
		t.Fatalf("cold then warm guard: %d requests", f.requests.Load())
	}
}

func TestDispatcherUsesSystemVerificationTools(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows PowerShell hashes using .NET")
	}
	f := newFetchFixture(t)
	stub := t.TempDir()
	for _, tool := range []string{"sha256sum", "openssl", "shasum", "awk", "sed", "mkdir", "mktemp", "chmod", "mv", "rm", "curl"} {
		if err := os.WriteFile(filepath.Join(stub, tool), []byte("#!/bin/sh\nprintf called > \"$AGX_TEST_TOOL_MARKER\"\nexit 1\n"), 0755); err != nil {
			t.Fatal(err)
		}
	}
	marker := filepath.Join(stub, "marker")
	s, o, d := f.dispatch(t, []string{"PATH=" + stub + ":" + os.Getenv("PATH"), "AGX_TEST_TOOL_MARKER=" + marker}, "--provision-only")
	if s != 0 || strings.TrimRight(o, "\r\n") != f.cached() {
		t.Fatalf("provision with shadow tools: %d %q %q", s, o, d)
	}
	if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("shadow verification tool ran: %v", err)
	}
}

func TestDispatcherLockedPreseedUsesVerifiedCache(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows exclusive file sharing")
	}
	f := newFetchFixture(t)
	if err := os.MkdirAll(filepath.Dir(f.cached()), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(f.cached(), f.binary, 0755); err != nil {
		t.Fatal(err)
	}
	installed := filepath.Join(f.hooksDir, "bin", f.name)
	if err := os.WriteFile(installed, f.binary, 0755); err != nil {
		t.Fatal(err)
	}
	holdInPowerShell(t, "$f=[IO.File]::Open($env:AGX_TEST_HOLD,'Open','Read','None')", installed)
	s, o, d := f.dispatch(t, []string{"AGX_NO_FETCH=0"}, "--provision-only")
	if s != 0 || strings.TrimRight(o, "\r\n") != f.cached() || f.requests.Load() != 0 {
		t.Fatalf("locked preseed: %d %q %q", s, o, d)
	}
}

func TestDispatcherUsesOpenSSLWithoutSHA256Sum(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows PowerShell hashes using .NET")
	}
	opensslPath, err := exec.LookPath("openssl")
	if err != nil {
		t.Skip("openssl not available on this host")
	}
	shasumPath, _ := exec.LookPath("shasum")
	curlPath, err := exec.LookPath("curl")
	if err != nil {
		t.Skip("curl not available on this host")
	}
	instrumentHashTool := func(t *testing.T, hooksDir string) {
		t.Helper()
		scriptPath := filepath.Join(hooksDir, "run-hook.cmd")
		script, err := os.ReadFile(scriptPath)
		if err != nil {
			t.Fatal(err)
		}
		needle := []byte(`got="$(command -p "${hash_tool[@]}" < "$1")"`)
		if bytes.Count(script, needle) != 1 {
			t.Fatal("cannot locate matches_digest hash invocation in run-hook.cmd")
		}
		patched := bytes.Replace(script, needle, append([]byte("printf '%s\\n' \"${hash_tool[0]}\" >> \"$AGX_TEST_HASH_LOG\"\n  "), needle...), 1)
		if err := os.WriteFile(scriptPath, patched, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	f := newFetchFixture(t)
	instrumentHashTool(t, f.hooksDir)
	bin := t.TempDir()
	for tool, path := range map[string]string{
		"bash":    f.bash,
		"openssl": opensslPath,
		"curl":    curlPath,
	} {
		if err := os.Symlink(path, filepath.Join(bin, tool)); err != nil {
			t.Fatal(err)
		}
	}
	// Expose shasum alongside openssl (without sha256sum) and record the actual
	// hash_tool[0] invoked via command -p inside matches_digest so reversing the
	// OpenSSL/shasum preference fails even when system shasum is installed.
	for _, tool := range []string{"mkdir", "mktemp", "chmod", "mv", "rm"} {
		p, err := exec.LookPath(tool)
		if err != nil {
			t.Skipf("%s not available", tool)
		}
		if err := os.Symlink(p, filepath.Join(bin, tool)); err != nil {
			t.Fatal(err)
		}
	}
	if shasumPath != "" {
		if err := os.Symlink(shasumPath, filepath.Join(bin, "shasum")); err != nil {
			t.Fatal(err)
		}
	} else {
		if err := os.WriteFile(filepath.Join(bin, "shasum"), []byte("#!/bin/sh\nexit 1\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	hashLog := filepath.Join(t.TempDir(), "hash-tool.log")
	env := []string{"PATH=" + bin, "AGX_TEST_HASH_LOG=" + hashLog}

	assertHashToolCalls := func(t *testing.T, logPath, wantTool string, wantMin int) int {
		t.Helper()
		raw, err := os.ReadFile(logPath)
		if err != nil {
			t.Fatalf("read hash log %s: %v", logPath, err)
		}
		lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
		if len(lines) < wantMin || (len(lines) == 1 && lines[0] == "") {
			t.Fatalf("hash log %s recorded %q, want at least %d %q call(s)", logPath, string(raw), wantMin, wantTool)
		}
		for _, line := range lines {
			if line != wantTool {
				t.Fatalf("hash log %s selected %q (all=%q), want only %q", logPath, line, string(raw), wantTool)
			}
		}
		return len(lines)
	}

	// Fetch and verify using openssl when sha256sum is absent.
	exit, out, diag := f.dispatch(t, env, "--provision-only")
	if exit != 0 || strings.TrimRight(out, "\r\n") != f.cached() || f.requests.Load() != 2 {
		t.Fatalf("openssl fetch: exit %d stdout %q stderr %q requests %d", exit, out, diag, f.requests.Load())
	}
	coldCalls := assertHashToolCalls(t, hashLog, "openssl", 1)

	// Verify warm cached hit offline using openssl.
	exit, out, diag = f.dispatch(t, append(env, "AGX_NO_FETCH=1"), "--provision-only")
	if exit != 0 || strings.TrimRight(out, "\r\n") != f.cached() || f.requests.Load() != 2 {
		t.Fatalf("openssl warm cache: exit %d stdout %q stderr %q requests %d", exit, out, diag, f.requests.Load())
	}
	assertHashToolCalls(t, hashLog, "openssl", coldCalls+1)

	// Tampered runtime must still discard and fail closed under openssl.
	tampered := newFetchFixture(t)
	instrumentHashTool(t, tampered.hooksDir)
	tampered.corruptBinary.Store(true)
	tamperedLog := filepath.Join(t.TempDir(), "tampered-hash-tool.log")
	exit, _, diag = tampered.dispatch(t, []string{"PATH=" + bin, "AGX_TEST_HASH_LOG=" + tamperedLog}, "claude-code", "pre-tool")
	if exit != 2 || !strings.Contains(diag, "does not match hooks/SHA256SUMS") || !strings.Contains(diag, "failing closed") {
		t.Fatalf("openssl mismatch must discard and fail closed: exit %d stderr %q", exit, diag)
	}
	assertHashToolCalls(t, tamperedLog, "openssl", 1)
	if entries := tampered.cacheEntries(t); len(entries) != 0 {
		t.Fatalf("openssl mismatch left files behind: %v", entries)
	}

	// When both sha256sum and openssl are absent, shasum remains the fallback.
	if shasumPath != "" {
		shasumOnly := t.TempDir()
		if err := os.Symlink(f.bash, filepath.Join(shasumOnly, "bash")); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(shasumPath, filepath.Join(shasumOnly, "shasum")); err != nil {
			t.Fatal(err)
		}
		preseeded := newFetchFixture(t)
		instrumentHashTool(t, preseeded.hooksDir)
		shasumLog := filepath.Join(t.TempDir(), "shasum-hash-tool.log")
		installed := filepath.Join(preseeded.hooksDir, "bin", preseeded.name)
		if err := os.WriteFile(installed, preseeded.binary, 0o755); err != nil {
			t.Fatal(err)
		}
		exit, out, diag = preseeded.dispatch(t, []string{"PATH=" + shasumOnly, "AGX_NO_FETCH=1", "AGX_TEST_HASH_LOG=" + shasumLog}, "--provision-only")
		if exit != 0 || strings.TrimRight(out, "\r\n") != installed {
			t.Fatalf("shasum fallback: exit %d stdout %q stderr %q", exit, out, diag)
		}
		assertHashToolCalls(t, shasumLog, "shasum", 1)
	}
}

func TestDispatcherOpenSSLOutputParsing(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX openssl digest parsing")
	}
	if _, err := exec.LookPath("openssl"); err != nil {
		t.Skip("system openssl unavailable on this host")
	}
	f := newFetchFixture(t)
	body := "#!/bin/sh\nprintf 'ok\\n'\n"
	want := fmt.Sprintf("%x", sha256.Sum256([]byte(body)))
	recordManifest(t, f.hooksDir, f.name, []byte(body))
	if err := os.WriteFile(filepath.Join(f.hooksDir, "bin", f.name), []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	// Replace only the hash command invocation in the fixture copy so the real
	// matches_digest parser sees controlled OpenSSL/LibreSSL output shapes.
	scriptPath := filepath.Join(f.hooksDir, "run-hook.cmd")
	script, err := os.ReadFile(scriptPath)
	if err != nil {
		t.Fatal(err)
	}
	needle := []byte(`got="$(command -p "${hash_tool[@]}" < "$1")"`)
	if bytes.Count(script, needle) != 1 {
		t.Fatal("cannot locate matches_digest hash invocation in run-hook.cmd")
	}
	patched := bytes.Replace(script, needle, []byte(`got="$("${hash_tool[@]}" < "$1")"`), 1)
	if err := os.WriteFile(scriptPath, patched, 0o755); err != nil {
		t.Fatal(err)
	}

	bin := t.TempDir()
	if err := os.Symlink(f.bash, filepath.Join(bin, "bash")); err != nil {
		t.Fatal(err)
	}
	fakeOpenSSL := filepath.Join(bin, "openssl")
	stub := "#!/bin/sh\n[ \"$1\" = dgst ] && [ \"$2\" = -sha256 ] || exit 9\nprintf '%b' \"$AGX_TEST_OPENSSL_OUT\"\n"
	if err := os.WriteFile(fakeOpenSSL, []byte(stub), 0o755); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name, out string
		accept    bool
	}{
		{"libressl-bare", want + "\n", true},
		{"openssl3-sha2-256", "SHA2-256(stdin)= " + want + "\n", true},
		{"openssl-sha256", "SHA256(stdin)= " + want + "\n", true},
		{"openssl1-stdin", "(stdin)= " + want + "\n", true},
		{"openssl-crlf", "SHA2-256(stdin)= " + want + "\r\n", true},
		{"reject-space-prefix-without-equals", "junk " + want + "\n", false},
		{"reject-multiple-equals", "a= b= " + want + "\n", false},
		{"reject-trailing-garbage", "SHA2-256(stdin)= " + want + " extra\n", false},
		{"reject-multiline", "warning\nSHA2-256(stdin)= " + want + "\n", false},
		{"reject-empty", "", false},
		{"reject-wrong-digest", "SHA2-256(stdin)= " + strings.Repeat("0", 64) + "\n", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env := []string{"PATH=" + bin, "AGX_NO_FETCH=1", "AGX_DEBUG=", "AGX_TEST_OPENSSL_OUT=" + tc.out}
			exit, out, diag := f.dispatch(t, env, "claude-code", "pre-tool")
			if tc.accept {
				if exit != 0 || out != "ok\n" || diag != "" {
					t.Fatalf("expected accept: exit %d stdout %q stderr %q", exit, out, diag)
				}
			} else if exit != 2 || out != "" || !strings.Contains(diag, "failing closed") {
				t.Fatalf("expected fail-closed reject: exit %d stdout %q stderr %q", exit, out, diag)
			}
		})
	}
}

func TestDispatcherRejectsMalformedManifestAndPluginJSON(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX pure-Bash manifest and plugin.json reader")
	}
	body := "#!/bin/sh\nprintf 'ok\\n'\n"
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(body)))

	for _, tc := range []struct {
		name, manifest, plugin string
		accept                 bool
	}{
		{
			name:     "valid-no-trailing-lf-and-crlf",
			manifest: digest + "  bin/%s\r",
			plugin:   `{"description":"mentions \"version\" in prose","version":"9.9.9"}`,
			accept:   true,
		},
		{
			name:     "reject-binary-mode-star",
			manifest: digest + " *bin/%s\n",
			plugin:   `{"version":"9.9.9"}` + "\n",
			accept:   false,
		},
		{
			name:     "reject-non-hex-digest",
			manifest: strings.Repeat("g", 64) + "  bin/%s\n",
			plugin:   `{"version":"9.9.9"}` + "\n",
			accept:   false,
		},
		{
			name:     "reject-short-digest",
			manifest: digest[:63] + "  bin/%s\n",
			plugin:   `{"version":"9.9.9"}` + "\n",
			accept:   false,
		},
		{
			name:     "reject-duplicate-version-multiline",
			manifest: digest + "  bin/%s\n",
			plugin:   "{\n  \"version\": \"9.9.9\",\n  \"version\": \"1.0.0\"\n}\n",
			accept:   false,
		},
		{
			name:     "reject-duplicate-version-singleline",
			manifest: digest + "  bin/%s\n",
			plugin:   `{"version":"9.9.9","version":"1.0.0"}` + "\n",
			accept:   false,
		},
		{
			name:     "reject-missing-version",
			manifest: digest + "  bin/%s\n",
			plugin:   `{"name":"agentics"}` + "\n",
			accept:   false,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFetchFixture(t)
			if err := os.WriteFile(filepath.Join(f.hooksDir, "bin", f.name), []byte(body), 0o755); err != nil {
				t.Fatal(err)
			}
			manifest := fmt.Sprintf(tc.manifest, f.name)
			if err := os.WriteFile(filepath.Join(f.hooksDir, "SHA256SUMS"), []byte(manifest), 0o644); err != nil {
				t.Fatal(err)
			}
			pluginPath := filepath.Join(f.hooksDir, "..", ".claude-plugin", "plugin.json")
			if err := os.WriteFile(pluginPath, []byte(tc.plugin), 0o644); err != nil {
				t.Fatal(err)
			}
			exit, out, diag := f.dispatch(t, []string{"AGX_NO_FETCH=1", "AGX_DEBUG="}, "claude-code", "pre-tool")
			if tc.accept {
				if exit != 0 || out != "ok\n" || diag != "" {
					t.Fatalf("expected accept: exit %d stdout %q stderr %q", exit, out, diag)
				}
			} else if exit != 2 || out != "" || !strings.Contains(diag, "failing closed") {
				t.Fatalf("expected fail-closed reject: exit %d stdout %q stderr %q", exit, out, diag)
			}
		})
	}
}
