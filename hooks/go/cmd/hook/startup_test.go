package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/flow"
	"github.com/muehz/agentics/hooks/go/internal/hookutil/hookutiltest"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

func TestStartupProviderOutput(t *testing.T) {
	t.Chdir(t.TempDir())
	root := filepath.Join(t.TempDir(), "install 'é' & $money!")
	bin := filepath.Join(root, "bin")
	if err := os.MkdirAll(bin, 0755); err != nil {
		t.Fatal(err)
	}
	name := "agx"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	launcher := filepath.Join(bin, name)
	writeStartupResolverFixture(t, root)
	if err := os.WriteFile(launcher, []byte("launcher fixture"), 0755); err != nil {
		t.Fatal(err)
	}
	wrong := t.TempDir()
	if err := os.WriteFile(filepath.Join(wrong, name), []byte("different launcher"), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", wrong)
	t.Setenv("AGX_SOURCE_DIGEST", "1")
	hint := "For agx commands, run PowerShell: & '" + strings.ReplaceAll(launcher, "'", "''") +
		"' help or Bash: '" + strings.ReplaceAll(filepath.ToSlash(launcher), "'", "'\\''") + "' help."
	nested := map[string]any{"hookSpecificOutput": map[string]any{"hookEventName": "SessionStart", "additionalContext": hint}}
	for provider, want := range map[string]any{
		"claude-code": nested, "codex": nested,
		"copilot":     map[string]any{"additionalContext": hint},
		"antigravity": map[string]any{"injectSteps": []any{map[string]any{"systemMessage": map[string]any{"systemMessage": hint}}}},
	} {
		t.Run(provider, func(t *testing.T) {
			code, out, diag := invoke(t, `{"source":"startup","initialPrompt":"NEVER_INCLUDE_THIS"}`, "--startup-hint", provider, root)
			var got any
			if code != 0 || diag != "" || json.Unmarshal([]byte(out), &got) != nil || !reflect.DeepEqual(got, want) {
				t.Fatalf("startup exit %d stdout %q stderr %q, want %#v", code, out, diag, want)
			}
		})
	}
}

func TestStartupIgnoresInvalidCopilotInput(t *testing.T) {
	for _, input := range []string{
		"", `{}`, `null`, `{"source":null}`, `{"source":7}`, `{"source":"resume"}`,
		`{"source":"compact"}`, `{"source":"startup"} {}`, `{"source":"new"`,
		`{"source":"startup","initialPrompt":"` + strings.Repeat("p", 1<<20) + `"}`,
	} {
		if freshCopilotSession(strings.NewReader(input)) {
			t.Fatalf("accepted unexpected input (%d bytes)", len(input))
		}
	}
	for _, source := range []string{"new", "startup"} {
		if !freshCopilotSession(strings.NewReader(`{"source":"` + source + `"}`)) {
			t.Errorf("rejected fresh source %q", source)
		}
	}
}

func TestStartupRejectsRedirectedLauncher(t *testing.T) {
	root := t.TempDir()
	target := t.TempDir()
	name := "agx"
	if runtime.GOOS == "windows" {
		name = "agx.exe"
	}
	if err := os.WriteFile(filepath.Join(target, name), []byte("other"), 0755); err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(root, "bin")
	writeStartupResolverFixture(t, root)
	if runtime.GOOS == "windows" {
		hookutiltest.JunctionOrSkip(t, target, bin)
	} else if err := os.Symlink(target, bin); err != nil {
		t.Fatal(err)
	}
	if path := installedLauncher(root); path != "" {
		t.Fatalf("advertised redirected directory: %q", path)
	}
	if runtime.GOOS != "windows" {
		if err := os.Remove(bin); err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(bin, 0755); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(bin, name)
		if err := os.Symlink(filepath.Join(target, name), path); err != nil {
			t.Fatal(err)
		}
		if got := installedLauncher(root); got != "" {
			t.Fatalf("advertised symlink: %q", got)
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("not executable"), 0644); err != nil {
			t.Fatal(err)
		}
		if got := installedLauncher(root); got != "" {
			t.Fatalf("advertised non-executable: %q", got)
		}
	}
}

func TestStartupRejectsWindowsAncestorJunction(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("native Windows launcher contract")
	}
	parent := t.TempDir()
	root := filepath.Join(parent, "plugin")
	writeStartupResolverFixture(t, root)
	if err := os.Mkdir(filepath.Join(root, "bin"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "bin", "agx.exe"), []byte("installed fixture"), 0755); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(t.TempDir(), "linked-parent")
	hookutiltest.JunctionOrSkip(t, parent, link)
	for _, tc := range []struct {
		root     string
		wantHint bool
	}{{root, true}, {filepath.Join(link, "plugin"), false}} {
		code, out, diag := invoke(t, "{}", "--startup-hint", "claude-code", tc.root)
		if code != 0 || diag != "" || (out != "") != tc.wantHint {
			t.Fatalf("root %q: startup exit %d stdout %q stderr %q, want hint %t", tc.root, code, out, diag, tc.wantHint)
		}
	}
	hooks := filepath.Join(root, "hooks")
	physical := filepath.Join(parent, "resolver")
	if err := os.Rename(hooks, physical); err != nil {
		t.Fatal(err)
	}
	hookutiltest.JunctionOrSkip(t, physical, hooks)
	if path := installedLauncher(root); path != "" {
		t.Fatalf("advertised launcher with redirected resolver scripts: %q", path)
	}
}

func writeStartupResolverFixture(t *testing.T, root string) {
	t.Helper()
	hooks := filepath.Join(root, "hooks")
	if err := os.MkdirAll(hooks, 0755); err != nil {
		t.Fatal(err)
	}
	scripts := []string{"run-hook.cmd"}
	if runtime.GOOS == "windows" {
		scripts = append(scripts, "fetch-hook.ps1")
	}
	for _, script := range scripts {
		if err := os.WriteFile(filepath.Join(hooks, script), nil, 0644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestStartupWindowsRequiresDriveRoot(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("native Windows launcher contract")
	}
	// These names must be rejected before any filesystem or network access.
	for _, root := range []string{`\\server\share\plugin`, `\\?\UNC\server\share\plugin`, `C:plugin`, `\plugin`} {
		if startupRootAllowed(root) {
			t.Errorf("accepted startup root %q", root)
		}
	}
	if !startupRootAllowed(`C:\installed\plugin`) {
		t.Fatal("rejected absolute drive path")
	}
}

func TestStartupUnixAllowsLinkedInstallAncestor(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX launcher contract")
	}
	parent := t.TempDir()
	bin := filepath.Join(parent, "plugin", "bin")
	writeStartupResolverFixture(t, filepath.Dir(bin))
	if err := os.MkdirAll(bin, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "agx"), nil, 0755); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(t.TempDir(), "alias")
	if err := os.Symlink(parent, alias); err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(alias, "plugin")
	if got := installedLauncher(root); got != filepath.Join(root, "bin", "agx") {
		t.Fatalf("linked Unix ancestor: launcher %q", got)
	}
}

func TestStartupRejectsUnixLinkedResolver(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX launcher contract")
	}
	for _, rel := range []string{"hooks", "hooks/run-hook.cmd"} {
		t.Run(rel, func(t *testing.T) {
			root := t.TempDir()
			writeStartupResolverFixture(t, root)
			bin := filepath.Join(root, "bin")
			if err := os.Mkdir(bin, 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(bin, "agx"), nil, 0755); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(root, rel)
			target := filepath.Join(root, "original")
			if err := os.Rename(path, target); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(target, path); err != nil {
				t.Fatal(err)
			}
			code, out, diag := invoke(t, `{}`, "--startup-hint", "claude-code", root)
			if code != 0 || out != "" || diag != "" {
				t.Fatalf("linked %s: exit %d stdout %q stderr %q", rel, code, out, diag)
			}
		})
	}
}

func isolateStartupGitEnv(t *testing.T) {
	t.Helper()
	for _, entry := range os.Environ() {
		name, _, _ := strings.Cut(entry, "=")
		upper := strings.ToUpper(name)
		if strings.HasPrefix(upper, "GIT_") || upper == "FLOW_STORAGE" {
			t.Setenv(name, "")
			if err := os.Unsetenv(name); err != nil {
				t.Fatal(err)
			}
		}
	}
	emptyCfg := filepath.Join(t.TempDir(), "gitconfig")
	if err := os.WriteFile(emptyCfg, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CONFIG_GLOBAL", emptyCfg)
	t.Setenv("GIT_AUTHOR_NAME", "test")
	t.Setenv("GIT_AUTHOR_EMAIL", "test@example.com")
	t.Setenv("GIT_COMMITTER_NAME", "test")
	t.Setenv("GIT_COMMITTER_EMAIL", "test@example.com")
}

func makeStartupGitObjectsWritable(dir string) {
	_ = filepath.WalkDir(filepath.Join(dir, ".git", "objects"), func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		_ = os.Chmod(p, 0o600)
		return nil
	})
}

func runStartupGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %s in %s: %v\n%s", strings.Join(args, " "), dir, err, out)
	}
	return strings.TrimRight(string(out), "\r\n")
}

func newStartupGitRepo(t *testing.T) string {
	t.Helper()
	isolateStartupGitEnv(t)
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "windows" {
		t.Cleanup(func() { makeStartupGitObjectsWritable(dir) })
	}
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runStartupGit(t, dir, "init", "-q", "-b", "main")
	runStartupGit(t, dir, "config", "core.autocrlf", "false")
	runStartupGit(t, dir, "config", "maintenance.auto", "false")
	runStartupGit(t, dir, "add", "-A")
	runStartupGit(t, dir, "commit", "-q", "-m", "init")
	return dir
}

func newBoundFeatureWorktree(t *testing.T, branch, folder string, withTasks bool) (repo, worktree string) {
	t.Helper()
	repo = newStartupGitRepo(t)
	parent, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	worktree = filepath.Join(parent, "wt")
	runStartupGit(t, repo, "worktree", "add", "-q", "-b", branch, worktree)
	runStartupGit(t, repo, "config", "--local", "branch."+branch+".agentics-flow", folder)
	planPath := filepath.Join(worktree, filepath.FromSlash(folder), "plan.md")
	if err := os.MkdirAll(filepath.Dir(planPath), 0o755); err != nil {
		t.Fatal(err)
	}
	const planBody = "derived-from: none\n## S1: Base\n### Task 1: First task\n\n**Dependencies:** None\n\n### Task 2: Second task\n\n**Dependencies:** task-1\n"
	if err := os.WriteFile(planPath, []byte(planBody), 0o644); err != nil {
		t.Fatal(err)
	}
	if withTasks {
		for _, args := range [][]string{
			{"approve", "plan"},
			{"enter", "execute"},
			{"done", "task-1"},
		} {
			var out, errb bytes.Buffer
			if code := flow.Run(args, worktree, os.Getenv, time.Now, &out, &errb); code != 0 {
				t.Fatalf("flow %v: exit=%d stdout=%q stderr=%q", args, code, out.String(), errb.String())
			}
		}
	}
	return repo, worktree
}

func writeStartupLauncherFixture(t *testing.T) (root, baseHint string) {
	t.Helper()
	root = filepath.Join(t.TempDir(), "plugin")
	bin := filepath.Join(root, "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	name := "agx"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	launcher := filepath.Join(bin, name)
	writeStartupResolverFixture(t, root)
	if err := os.WriteFile(launcher, []byte("launcher fixture"), 0o755); err != nil {
		t.Fatal(err)
	}
	baseHint = "For agx commands, run PowerShell: & '" + strings.ReplaceAll(launcher, "'", "''") +
		"' help or Bash: '" + strings.ReplaceAll(filepath.ToSlash(launcher), "'", "'\\''") + "' help."
	return root, baseHint
}

func startupEnvelope(id surface.ID, hint string) any {
	switch id {
	case surface.ClaudeCode, surface.Codex:
		return map[string]any{"hookSpecificOutput": map[string]any{"hookEventName": "SessionStart", "additionalContext": hint}}
	case surface.Copilot:
		return map[string]any{"additionalContext": hint}
	case surface.Antigravity:
		return map[string]any{"injectSteps": []any{map[string]any{"systemMessage": map[string]any{"systemMessage": hint}}}}
	default:
		panic("unexpected surface: " + string(id))
	}
}

func mustJSONPayload(t *testing.T, v any) string {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func assertStartupEnvelope(t *testing.T, id surface.ID, code int, out, diag, wantHint string) {
	t.Helper()
	want := startupEnvelope(id, wantHint)
	var got any
	if code != 0 || diag != "" || json.Unmarshal([]byte(out), &got) != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("%s: exit=%d stdout=%q stderr=%q, want %#v", id, code, out, diag, want)
	}
}

func TestStartupFlowSummaryAcrossProviders(t *testing.T) {
	root, baseHint := writeStartupLauncherFixture(t)
	_, worktree := newBoundFeatureWorktree(t, "feat/demo", "docs/specs/2026-12/demo-flow", true)
	_, otherWorktree := newBoundFeatureWorktree(t, "feat/other", "docs/specs/2026-12/other-flow", false)
	// Keep process wd outside any Git repo so hints must come from payload paths.
	t.Chdir(t.TempDir())

	const wantDemo = "Flow: demo-flow · execute · 1/2 · next task-2"
	const wantOther = "Flow: other-flow · decompose"

	cases := []struct {
		name    string
		payload map[string]any
		want    string
	}{
		{"cwd", map[string]any{"source": "startup", "cwd": worktree}, wantDemo},
		{"workspacePaths[0] when cwd absent", map[string]any{"source": "startup", "workspacePaths": []string{otherWorktree}}, wantOther},
		{"workspacePaths[0] when cwd empty", map[string]any{"source": "startup", "cwd": "", "workspacePaths": []string{otherWorktree}}, wantOther},
		{"workspacePaths[0] when cwd null", map[string]any{"source": "startup", "cwd": nil, "workspacePaths": []string{otherWorktree}}, wantOther},
		{"workspacePaths[0] when cwd relative", map[string]any{"source": "startup", "cwd": "relative/dir", "workspacePaths": []string{otherWorktree}}, wantOther},
		{"cwd takes precedence over workspacePaths[0]", map[string]any{"source": "startup", "cwd": worktree, "workspacePaths": []string{otherWorktree}}, wantDemo},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			stdin := mustJSONPayload(t, tc.payload)
			wantHint := baseHint + "\n" + tc.want
			for _, id := range surface.All() {
				t.Run(string(id), func(t *testing.T) {
					code, out, diag := invoke(t, stdin, "--startup-hint", string(id), root)
					assertStartupEnvelope(t, id, code, out, diag, wantHint)
				})
			}
		})
	}
}

func TestStartupFlowBudgetKeepsLauncherHint(t *testing.T) {
	root, baseHint := writeStartupLauncherFixture(t)
	_, worktree := newBoundFeatureWorktree(t, "feat/budget", "work", false)
	payload := mustJSONPayload(t, map[string]any{"source": "startup", "cwd": worktree})
	if err := os.WriteFile(filepath.Join(worktree, "work", "plan.md"), bytes.Repeat([]byte("x"), 1<<20), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, id := range surface.All() {
		t.Run(string(id), func(t *testing.T) {
			code, out, diag := invoke(t, payload, "--startup-hint", string(id), root)
			assertStartupEnvelope(t, id, code, out, diag, baseHint)
		})
	}
}

func TestStartupFlowProcessWdFallback(t *testing.T) {
	root, baseHint := writeStartupLauncherFixture(t)
	_, worktree := newBoundFeatureWorktree(t, "feat/fallback", "docs/specs/2026-12/fallback-flow", false)
	t.Chdir(worktree)

	const wantSummary = "Flow: fallback-flow · decompose"
	wantHint := baseHint + "\n" + wantSummary

	t.Run("empty stdin", func(t *testing.T) {
		for _, id := range surface.All() {
			t.Run(string(id), func(t *testing.T) {
				code, out, diag := invoke(t, "", "--startup-hint", string(id), root)
				if id == surface.Copilot {
					if code != 0 || out != "" || diag != "" {
						t.Fatalf("copilot empty stdin: exit=%d stdout=%q stderr=%q, want empty", code, out, diag)
					}
					return
				}
				assertStartupEnvelope(t, id, code, out, diag, wantHint)
			})
		}
	})

	for _, tc := range []struct {
		name    string
		payload map[string]any
	}{
		{"no path fields", map[string]any{"source": "startup"}},
		{"empty cwd and empty workspacePaths", map[string]any{"source": "startup", "cwd": "", "workspacePaths": []string{}}},
		{"null cwd and null workspacePaths", map[string]any{"source": "startup", "cwd": nil, "workspacePaths": nil}},
		{"relative cwd and relative workspacePaths", map[string]any{"source": "startup", "cwd": "rel/sub", "workspacePaths": []string{"other/rel"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			stdin := mustJSONPayload(t, tc.payload)
			for _, id := range surface.All() {
				t.Run(string(id), func(t *testing.T) {
					code, out, diag := invoke(t, stdin, "--startup-hint", string(id), root)
					assertStartupEnvelope(t, id, code, out, diag, wantHint)
				})
			}
		})
	}
}

func TestStartupFlowNeverLeaksBoundProcessWd(t *testing.T) {
	root, baseHint := writeStartupLauncherFixture(t)
	_, boundWorktree := newBoundFeatureWorktree(t, "feat/bound", "docs/specs/2026-12/secret-flow", true)
	nonRepo := t.TempDir()
	nonexistent := filepath.Join(t.TempDir(), "does-not-exist")
	// Process wd is a bound worktree: any accidental fallback to os.Getwd() leaks Flow:.
	t.Chdir(boundWorktree)

	type tc struct {
		name             string
		stdin            string
		copilotEmitsBase bool
	}
	cases := []tc{
		{"nonexistent absolute cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": nonexistent}), true},
		{"nonexistent absolute cwd does not fall back to workspacePaths", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": nonexistent, "workspacePaths": []string{boundWorktree}}), true},
		{"non-repo absolute cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": nonRepo}), true},
		{"nonexistent absolute workspacePaths[0]", mustJSONPayload(t, map[string]any{"source": "startup", "workspacePaths": []string{nonexistent}}), true},
		{"non-repo absolute workspacePaths[0]", mustJSONPayload(t, map[string]any{"source": "startup", "workspacePaths": []string{nonRepo}}), true},
		{"missing parent traversal in cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": boundWorktree + "/missing/..", "workspacePaths": []string{boundWorktree}}), true},
		{"missing parent traversal in workspacePaths[0]", mustJSONPayload(t, map[string]any{"source": "startup", "workspacePaths": []string{boundWorktree + "/missing/.."}}), true},
		{"file path in cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": filepath.Join(boundWorktree, "README.md"), "workspacePaths": []string{boundWorktree}}), true},
		{"file path in workspacePaths[0]", mustJSONPayload(t, map[string]any{"source": "startup", "workspacePaths": []string{filepath.Join(boundWorktree, "README.md")}}), true},
		{"UNC backslash cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": `\\server\share\repo`, "workspacePaths": []string{boundWorktree}}), true},
		{"UNC slash cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": `//server/share/repo`, "workspacePaths": []string{boundWorktree}}), true},
		{"Windows extended UNC cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": `\\?\UNC\server\share\repo`, "workspacePaths": []string{boundWorktree}}), true},
		{"Windows device cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": `\\.\COM1`, "workspacePaths": []string{boundWorktree}}), true},
		{"UNC workspacePaths[0]", mustJSONPayload(t, map[string]any{"source": "startup", "workspacePaths": []string{`\\server\share\repo`}}), true},
		{"control NUL in cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": boundWorktree + "\x00", "workspacePaths": []string{boundWorktree}}), true},
		{"control newline in cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": boundWorktree + "\n", "workspacePaths": []string{boundWorktree}}), true},
		{"control in relative cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": "rel\x1bdir", "workspacePaths": []string{boundWorktree}}), true},
		{"control in workspacePaths[0]", mustJSONPayload(t, map[string]any{"source": "startup", "workspacePaths": []string{boundWorktree + "\t"}}), true},
		{"invalid raw UTF-8 in stdin", `{"source":"startup","cwd":"` + filepath.ToSlash(boundWorktree) + "\xff" + `"}`, true},
		{"lone surrogate escape in cwd", `{"source":"startup","cwd":"\uD800"}`, true},
		{"wrong cwd type", `{"source":"startup","cwd":123}`, true},
		{"wrong workspacePaths type", `{"source":"startup","workspacePaths":"/repo"}`, true},
		{"non-string workspacePaths[0]", `{"source":"startup","workspacePaths":[123]}`, true},
		{"null workspacePaths[0]", `{"source":"startup","workspacePaths":[null]}`, true},
		{"malformed JSON", `{broken`, false},
		{"trailing JSON tokens", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": boundWorktree}) + ` {}`, false},
		{"null JSON payload", `null`, false},
		{"array JSON payload", `[]`, false},
		{"oversized stdin", `{"source":"startup","pad":"` + strings.Repeat("a", 1<<20) + `"}`, false},
	}
	if runtime.GOOS == "windows" {
		cases = append(cases,
			tc{"drive-relative cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": `C:repo`, "workspacePaths": []string{boundWorktree}}), true},
			tc{"root-relative cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": `\repo`, "workspacePaths": []string{boundWorktree}}), true},
			tc{"Windows device name cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": `NUL`, "workspacePaths": []string{boundWorktree}}), true},
			tc{"Windows absolute device path cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": boundWorktree + `\NUL`, "workspacePaths": []string{boundWorktree}}), true},
			tc{"Windows missing parent traversal in cwd", mustJSONPayload(t, map[string]any{"source": "startup", "cwd": boundWorktree + `\missing\..`, "workspacePaths": []string{boundWorktree}}), true},
			tc{"Windows missing parent traversal in workspacePaths[0]", mustJSONPayload(t, map[string]any{"source": "startup", "workspacePaths": []string{boundWorktree + `\missing\..`}}), true},
		)
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			for _, id := range surface.All() {
				t.Run(string(id), func(t *testing.T) {
					code, out, diag := invoke(t, c.stdin, "--startup-hint", string(id), root)
					if id == surface.Copilot && !c.copilotEmitsBase {
						if code != 0 || out != "" || diag != "" {
							t.Fatalf("copilot %s: exit=%d stdout=%q stderr=%q, want empty", c.name, code, out, diag)
						}
						return
					}
					assertStartupEnvelope(t, id, code, out, diag, baseHint)
				})
			}
		})
	}

	t.Run("stdin read error", func(t *testing.T) {
		for _, id := range surface.All() {
			t.Run(string(id), func(t *testing.T) {
				var out, errb bytes.Buffer
				code := run([]string{"--startup-hint", string(id), root}, errReader{errors.New("boom")}, &out, &errb)
				if id == surface.Copilot {
					if code != 0 || out.Len() != 0 || errb.Len() != 0 {
						t.Fatalf("copilot read err: exit=%d stdout=%q stderr=%q, want empty", code, out.String(), errb.String())
					}
					return
				}
				assertStartupEnvelope(t, id, code, out.String(), errb.String(), baseHint)
			})
		}
	})

	t.Run("redirected traversal does not clean back to bound worktree", func(t *testing.T) {
		otherSub := filepath.Join(nonRepo, "sub")
		if err := os.MkdirAll(otherSub, 0o755); err != nil {
			t.Fatal(err)
		}
		if runtime.GOOS == "windows" {
			juncToWt := filepath.Join(t.TempDir(), "junc-wt")
			hookutiltest.JunctionOrSkip(t, boundWorktree, juncToWt)
			juncToOther := filepath.Join(boundWorktree, "junc-other")
			hookutiltest.JunctionOrSkip(t, otherSub, juncToOther)
			t.Cleanup(func() { _ = os.Remove(juncToOther) })
			for _, sub := range []struct {
				name    string
				payload map[string]any
			}{
				{"junction cwd", map[string]any{"source": "startup", "cwd": juncToWt, "workspacePaths": []string{boundWorktree}}},
				{"junction traversal cwd", map[string]any{"source": "startup", "cwd": boundWorktree + `\junc-other\..`, "workspacePaths": []string{boundWorktree}}},
			} {
				t.Run(sub.name, func(t *testing.T) {
					stdin := mustJSONPayload(t, sub.payload)
					for _, id := range surface.All() {
						t.Run(string(id), func(t *testing.T) {
							code, out, diag := invoke(t, stdin, "--startup-hint", string(id), root)
							assertStartupEnvelope(t, id, code, out, diag, baseHint)
						})
					}
				})
			}
			return
		}
		linkToOther := filepath.Join(boundWorktree, "link-other")
		if err := os.Symlink(otherSub, linkToOther); err != nil {
			t.Fatal(err)
		}
		stdin := mustJSONPayload(t, map[string]any{"source": "startup", "cwd": boundWorktree + "/link-other/..", "workspacePaths": []string{boundWorktree}})
		for _, id := range surface.All() {
			t.Run(string(id), func(t *testing.T) {
				code, out, diag := invoke(t, stdin, "--startup-hint", string(id), root)
				assertStartupEnvelope(t, id, code, out, diag, baseHint)
			})
		}
	})
}

type errReader struct{ err error }

func (e errReader) Read([]byte) (int, error) { return 0, e.err }

func TestStartupFlowOmitsUnavailableStates(t *testing.T) {
	root, baseHint := writeStartupLauncherFixture(t)
	t.Chdir(t.TempDir())

	defaultRepo := newStartupGitRepo(t)

	unboundRepo := newStartupGitRepo(t)
	runStartupGit(t, unboundRepo, "switch", "-qc", "feat/unbound")

	detachedRepo := newStartupGitRepo(t)
	runStartupGit(t, detachedRepo, "switch", "--detach")

	invalidTokenRepo := newStartupGitRepo(t)
	runStartupGit(t, invalidTokenRepo, "switch", "-qc", "feat/bad-token")
	runStartupGit(t, invalidTokenRepo, "config", "--local", "branch.feat/bad-token.agentics-flow", "../bad folder!")

	nonRepo := t.TempDir()

	for _, tc := range []struct {
		name string
		dir  string
	}{
		{"default branch", defaultRepo},
		{"unbound feature branch", unboundRepo},
		{"detached HEAD", detachedRepo},
		{"invalid binding token", invalidTokenRepo},
		{"non-repo directory", nonRepo},
	} {
		t.Run(tc.name, func(t *testing.T) {
			stdin := mustJSONPayload(t, map[string]any{"source": "startup", "cwd": tc.dir})
			for _, id := range surface.All() {
				t.Run(string(id), func(t *testing.T) {
					code, out, diag := invoke(t, stdin, "--startup-hint", string(id), root)
					assertStartupEnvelope(t, id, code, out, diag, baseHint)
				})
			}
		})
	}

	t.Run("copilot non-fresh session stays gated even for bound worktree", func(t *testing.T) {
		_, worktree := newBoundFeatureWorktree(t, "feat/gated", "docs/specs/2026-12/gated-flow", false)
		for _, source := range []string{"resume", "compact"} {
			stdin := mustJSONPayload(t, map[string]any{"source": source, "cwd": worktree})
			code, out, diag := invoke(t, stdin, "--startup-hint", string(surface.Copilot), root)
			if code != 0 || out != "" || diag != "" {
				t.Fatalf("copilot %s: exit=%d stdout=%q stderr=%q, want empty", source, code, out, diag)
			}
		}
	})
}

type singleReadCounter struct {
	r        io.Reader
	consumed int
	eof      bool
	more     bool
}

func (s *singleReadCounter) Read(p []byte) (int, error) {
	if s.eof {
		s.more = true
		return 0, io.EOF
	}
	n, err := s.r.Read(p)
	s.consumed += n
	if err == io.EOF {
		s.eof = true
	}
	return n, err
}

func TestStartupReadsStdinOnce(t *testing.T) {
	root, baseHint := writeStartupLauncherFixture(t)
	_, worktree := newBoundFeatureWorktree(t, "feat/once", "docs/specs/2026-12/once-flow", false)
	t.Chdir(t.TempDir())
	stdin := mustJSONPayload(t, map[string]any{"source": "startup", "cwd": worktree})
	wantHint := baseHint + "\nFlow: once-flow · decompose"

	padPrefix := stdin[:len(stdin)-1] + `,"pad":"`
	const padSuffix = `"}`
	exactPad := startupStdinLimit - len(padPrefix) - len(padSuffix)
	if exactPad < 0 {
		t.Fatalf("base startup payload (%d bytes) exceeds limit %d", len(stdin), startupStdinLimit)
	}
	exactStdin := padPrefix + strings.Repeat("a", exactPad) + padSuffix
	if len(exactStdin) != startupStdinLimit {
		t.Fatalf("exactStdin len = %d, want %d", len(exactStdin), startupStdinLimit)
	}
	oversizedStdin := padPrefix + strings.Repeat("a", exactPad+4096) + padSuffix

	for _, id := range surface.All() {
		t.Run(string(id), func(t *testing.T) {
			t.Run("normal", func(t *testing.T) {
				counter := &singleReadCounter{r: strings.NewReader(stdin)}
				var out, errb bytes.Buffer
				code := run([]string{"--startup-hint", string(id), root}, counter, &out, &errb)
				if counter.more {
					t.Fatalf("%s read stdin more than once", id)
				}
				if counter.consumed != len(stdin) {
					t.Fatalf("%s consumed %d bytes, want %d", id, counter.consumed, len(stdin))
				}
				assertStartupEnvelope(t, id, code, out.String(), errb.String(), wantHint)
			})

			t.Run("exact limit", func(t *testing.T) {
				counter := &singleReadCounter{r: strings.NewReader(exactStdin)}
				var out, errb bytes.Buffer
				code := run([]string{"--startup-hint", string(id), root}, counter, &out, &errb)
				if counter.more {
					t.Fatalf("%s read stdin more than once", id)
				}
				if counter.consumed != startupStdinLimit {
					t.Fatalf("%s consumed %d bytes, want %d", id, counter.consumed, startupStdinLimit)
				}
				assertStartupEnvelope(t, id, code, out.String(), errb.String(), wantHint)
			})

			t.Run("oversized", func(t *testing.T) {
				counter := &singleReadCounter{r: strings.NewReader(oversizedStdin)}
				var out, errb bytes.Buffer
				code := run([]string{"--startup-hint", string(id), root}, counter, &out, &errb)
				if counter.more {
					t.Fatalf("%s read stdin more than once", id)
				}
				if counter.consumed > startupStdinLimit+1 {
					t.Fatalf("%s consumed %d bytes on oversized input, want at most %d", id, counter.consumed, startupStdinLimit+1)
				}
				if id == surface.Copilot {
					if code != 0 || out.Len() != 0 || errb.Len() != 0 {
						t.Fatalf("copilot oversized: exit=%d stdout=%q stderr=%q, want empty", code, out.String(), errb.String())
					}
					return
				}
				assertStartupEnvelope(t, id, code, out.String(), errb.String(), baseHint)
			})
		})
	}
}
