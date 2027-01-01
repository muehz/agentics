package flow

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

const runTimeout = 60 * time.Second

type result struct {
	code           int
	stdout, stderr string
}

func (r result) combined() string { return r.stdout + r.stderr }

func baseEnv(extra ...string) []string {
	env := []string{
		"PATH=" + os.Getenv("PATH"), "HOME=" + suite.home, "USERPROFILE=" + suite.home,
		"TMPDIR=" + os.TempDir(), "TEMP=" + os.TempDir(), "TMP=" + os.TempDir(),
		"GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=" + suite.gitConfig,
		"GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@example.com",
		"GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@example.com",
	}
	for _, name := range []string{"PATHEXT", "SystemRoot", "windir", "ComSpec"} {
		if value := os.Getenv(name); value != "" {
			env = append(env, name+"="+value)
		}
	}
	for _, setting := range extra {
		name, _, hasValue := strings.Cut(setting, "=")
		kept := env[:0]
		for _, have := range env {
			key, _, _ := strings.Cut(have, "=")
			if key != name {
				kept = append(kept, have)
			}
		}
		env = kept
		if hasValue {
			env = append(env, setting)
		}
	}
	return env
}

func runFlow(t *testing.T, dir string, extraEnv []string, args ...string) result {
	t.Helper()
	return runFlowWithClock(t, dir, extraEnv, time.Now, args...)
}

func runFlowWithClock(t *testing.T, dir string, extraEnv []string, now func() time.Time, args ...string) result {
	t.Helper()
	env := make(map[string]string)
	for _, setting := range baseEnv(extraEnv...) {
		key, value, _ := strings.Cut(setting, "=")
		env[key] = value
	}
	var stdout, stderr bytes.Buffer
	code := Run(args, dir, func(key string) string {
		if value, ok := env[key]; ok {
			return value
		}
		if strings.HasPrefix(key, "GIT_") {
			return os.Getenv(key)
		}
		return ""
	}, now, &stdout, &stderr)
	return result{code, stdout.String(), stderr.String()}
}

func runCmd(t *testing.T, dir, path string, args, env []string) result {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), runTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Env, cmd.Dir = env, dir
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	res := result{stdout: stdout.String(), stderr: stderr.String()}
	if err != nil {
		var exitErr *exec.ExitError
		if ctx.Err() != nil {
			t.Fatalf("run %s %v exceeded %s", path, args, runTimeout)
		}
		if !errors.As(err, &exitErr) {
			t.Fatalf("run %s %v failed to start: %v", path, args, err)
		}
		res.code = exitErr.ExitCode()
	}
	return res
}

func mustExit(t *testing.T, res result, want int, what string) {
	t.Helper()
	if res.code != want {
		t.Fatalf("%s: exit %d, want %d\n%s", what, res.code, want, res.combined())
	}
}

func git(t *testing.T, dir string, args ...string) string {
	t.Helper()
	res := runCmd(t, dir, "git", args, baseEnv())
	mustExit(t, res, 0, "git "+strings.Join(args, " "))
	return res.stdout
}

func gitOut(t *testing.T, dir string, args ...string) string {
	t.Helper()
	return strings.TrimRight(git(t, dir, args...), "\n")
}

func writeFile(t *testing.T, root, rel, content string) {
	t.Helper()
	p := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

// physicalTempDir resolves symlinks and Windows short names so startup
// discovery and snapshot cleanup receive physical roots.
func physicalTempDir(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

// newRepo returns a fresh repository on branch main with one commit "init"
// holding README.md ("x\n"), copied from the suite template. The returned path
// is the physical repository root.
func newRepo(t *testing.T) string {
	t.Helper()
	dir := physicalTempDir(t)
	template, err := templateRepo()
	if err != nil {
		t.Fatal(err)
	}
	if err := copyTree(template, dir); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "windows" {
		// Git writes loose objects read-only, which can make Windows
		// t.TempDir() RemoveAll fail with Access is denied after commitAll.
		t.Cleanup(func() { makeGitObjectsWritable(dir) })
	}
	return dir
}

func makeGitObjectsWritable(repo string) {
	makeDirObjectsWritable(filepath.Join(repo, ".git", "objects"))
}

func makeDirObjectsWritable(objects string) {
	_ = filepath.WalkDir(objects, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		_ = os.Chmod(path, 0o600)
		return nil
	})
}

// copyTree copies the directories and regular files under src into dst, which
// exists. Files keep their mode plus owner write, because Git writes its
// objects read-only and Windows cannot delete a read-only file when the test
// directory is cleaned up.
func copyTree(src, dst string) error {
	return filepath.WalkDir(src, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		if !d.Type().IsRegular() {
			return fmt.Errorf("copyTree: %s is not a regular file", path)
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		body, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(target, body, info.Mode().Perm()|0o200)
	})
}

func commitAll(t *testing.T, repo, msg string) {
	t.Helper()
	git(t, repo, "add", "-A")
	git(t, repo, "commit", "-q", "-m", msg)
}

func TestGlobalConfigIsolation(t *testing.T) {
	r := runCmd(t, t.TempDir(), "git", []string{"config", "--global", "--list"}, baseEnv())
	mustExit(t, r, 0, "isolated global config")
	if r.stdout != "" {
		t.Fatalf("isolated global config contains host settings: %q", r.stdout)
	}
}

// TestNewRepoState pins what newRepo hands every test: the repository a
// per-test "git init" used to build.
func TestNewRepoState(t *testing.T) {
	repo := newRepo(t)
	if got := gitOut(t, repo, "rev-parse", "--show-toplevel"); filepath.FromSlash(got) != repo {
		t.Errorf("toplevel = %q, want %q", got, repo)
	}
	if got := gitOut(t, repo, "symbolic-ref", "--short", "HEAD"); got != "main" {
		t.Errorf("branch = %q, want main", got)
	}
	if got := gitOut(t, repo, "log", "--format=%s"); got != "init" {
		t.Errorf("log = %q, want one commit init", got)
	}
	if got := gitOut(t, repo, "ls-tree", "-r", "--name-only", "HEAD"); got != "README.md" {
		t.Errorf("tree = %q, want README.md", got)
	}
	if got := gitOut(t, repo, "show", "HEAD:README.md"); got != "x" {
		t.Errorf("README.md = %q, want x", got)
	}
	if got := gitOut(t, repo, "config", "core.autocrlf"); got != "false" {
		t.Errorf("core.autocrlf = %q, want false", got)
	}
	if got := gitOut(t, repo, "status", "--porcelain"); got != "" {
		t.Errorf("status = %q, want clean", got)
	}
}

func TestFlowUsage(t *testing.T) {
	dir := t.TempDir()
	r := runFlow(t, dir, nil)
	mustExit(t, r, 1, "missing command")
	if !strings.Contains(r.stderr, "usage:") || r.stdout != "" {
		t.Fatal(r)
	}
	if got := StartupSummary(dir, os.Getenv); got != "" {
		t.Fatalf("summary outside repo: %q", got)
	}
}
