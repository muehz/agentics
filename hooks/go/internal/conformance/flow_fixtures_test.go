package conformance

import (
	"bytes"
	"encoding/json"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hosttest"
)

type fixtureManifest struct {
	Base                 string                 `json:"base"`
	Branch               string                 `json:"branch"`
	Flow                 *fixtureFlowSpec       `json:"flow"`
	InitialCommitMessage string                 `json:"initialCommitMessage"`
	InitialCommits       []fixtureInitialCommit `json:"initialCommits"`
}

type fixtureFlowSpec struct {
	Folder   string   `json:"folder"`
	Slices   []string `json:"slices"`
	Approved []string `json:"approved"`
}

type fixtureInitialCommit struct {
	Message string            `json:"message"`
	Files   map[string]string `json:"files"`
}

// buildIsolatedAgx compiles the checkout's cmd/hook binary into t.TempDir() so
// tests never depend on any ambient agx on PATH.
func buildIsolatedAgx(t *testing.T, root string) string {
	t.Helper()
	goBin, err := exec.LookPath("go")
	if err != nil {
		t.Fatalf("go not found on PATH: %v", err)
	}
	name := "agx"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	outPath := filepath.Join(t.TempDir(), name)
	cmd := exec.Command(goBin, "build", "-o", outPath, "./cmd/hook")
	cmd.Dir = filepath.Join(root, "hooks", "go")
	cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build isolated agx: %v\n%s", err, output)
	}
	return outPath
}

func isolatedGitEnv(t *testing.T) []string {
	t.Helper()
	home := t.TempDir()
	globalCfg := filepath.Join(home, "gitconfig")
	if err := os.WriteFile(globalCfg, []byte("[user]\n\tname = Fixture Bot\n\temail = fixture@example.invalid\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	env := make([]string, 0, len(os.Environ())+8)
	for _, entry := range os.Environ() {
		upper := strings.ToUpper(entry)
		if strings.HasPrefix(upper, "GIT_") || strings.HasPrefix(upper, "FLOW_STORAGE=") {
			continue
		}
		env = append(env, entry)
	}
	return append(env,
		"HOME="+home,
		"GIT_CONFIG_GLOBAL="+globalCfg,
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_TERMINAL_PROMPT=0",
		"GIT_AUTHOR_NAME=Fixture Bot",
		"GIT_AUTHOR_EMAIL=fixture@example.invalid",
		"GIT_COMMITTER_NAME=Fixture Bot",
		"GIT_COMMITTER_EMAIL=fixture@example.invalid",
	)
}

func runGitFixture(t *testing.T, dir string, env []string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = env
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v failed: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func normalizeSnapshotBytes(body []byte) []byte {
	lines := strings.Split(string(body), "\n")
	for i, line := range lines {
		lines[i] = strings.TrimRight(line, " \t\r")
	}
	for len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	if len(lines) == 0 {
		return nil
	}
	return []byte(strings.Join(lines, "\n") + "\n")
}

func seedBundledFlowFixture(t *testing.T, fixtureDir string, env []string, folder, branch string, approved []string) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(fixtureDir, "workspace.json"))
	if err != nil {
		t.Fatalf("read workspace.json: %v", err)
	}
	var manifest fixtureManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatalf("parse workspace.json: %v", err)
	}
	if manifest.Flow == nil {
		t.Fatalf("%s: workspace.json missing flow block", fixtureDir)
	}
	if manifest.Base != "main" || manifest.Branch != branch || manifest.Flow.Folder != folder ||
		len(manifest.Flow.Slices) != 0 || !slices.Equal(manifest.Flow.Approved, approved) {
		t.Fatalf("unexpected fixture base=%q branch=%q flow=%+v", manifest.Base, manifest.Branch, manifest.Flow)
	}
	for _, extra := range manifest.InitialCommits {
		for rel := range extra.Files {
			if !fs.ValidPath(rel) || rel == "." || !filepath.IsLocal(rel) || strings.ContainsAny(rel, "\\:") || strings.EqualFold(strings.Split(rel, "/")[0], ".git") {
				t.Fatalf("invalid initial commit path %q", rel)
			}
		}
	}
	repoDir := t.TempDir()
	if err := os.CopyFS(repoDir, os.DirFS(filepath.Join(fixtureDir, "files"))); err != nil {
		t.Fatal(err)
	}
	runGitFixture(t, repoDir, env, "init", "-b", manifest.Base)
	runGitFixture(t, repoDir, env, "add", "--all")
	msg := manifest.InitialCommitMessage
	if msg == "" {
		msg = "chore: initial fixture commit"
	}
	runGitFixture(t, repoDir, env, "commit", "--allow-empty", "-m", msg)
	runGitFixture(t, repoDir, env, "checkout", "-b", manifest.Branch)

	for _, extra := range manifest.InitialCommits {
		for rel, contents := range extra.Files {
			dest := filepath.Join(repoDir, filepath.FromSlash(rel))
			if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(dest, []byte(contents), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		runGitFixture(t, repoDir, env, "add", "--all")
		runGitFixture(t, repoDir, env, "commit", "--allow-empty", "-m", extra.Message)
	}

	runGitFixture(t, repoDir, env, "config", "--local", "branch."+branch+".agentics-flow", folder)

	if len(manifest.Flow.Approved) > 0 {
		approvedDir := filepath.Join(repoDir, ".git", "agentics", "approved", filepath.FromSlash(manifest.Flow.Folder))
		if err := os.MkdirAll(approvedDir, 0o700); err != nil {
			t.Fatal(err)
		}
		for _, name := range manifest.Flow.Approved {
			src := filepath.Join(repoDir, filepath.FromSlash(manifest.Flow.Folder), name+".md")
			body, err := os.ReadFile(src)
			if err != nil {
				t.Fatalf("read approved source %s: %v", src, err)
			}
			dst := filepath.Join(approvedDir, name+".md")
			if err := os.WriteFile(dst, normalizeSnapshotBytes(body), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}

	return repoDir
}

func runAgxFlow(t *testing.T, agxBin, repoDir string, env []string, args ...string) (int, string, string) {
	t.Helper()
	cmd := exec.Command(agxBin, append([]string{"flow"}, args...)...)
	cmd.Dir = repoDir
	cmd.Env = env
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	code := 0
	if err != nil {
		exitErr, ok := err.(*exec.ExitError)
		if !ok {
			t.Fatalf("run agx flow %v: %v", args, err)
		}
		code = exitErr.ExitCode()
	}
	return code, stdout.String(), stderr.String()
}

// TestBundledFlowFixtures verifies that the native agx binary built from this
// checkout reads the exact intended branch binding, approval states, and next
// phase for all six bundled eval fixtures that declare WorkspaceSpec.flow.
func TestBundledFlowFixtures(t *testing.T) {

	root := hosttest.Checkout(t)
	agxBin := buildIsolatedAgx(t, root)
	fixturesRoot := filepath.Join(root, ".github", "tools", "src", "evals", "fixtures")

	cases := []struct {
		rel          string
		wantFolder   string
		wantBranch   string
		approved     []string
		wantLines    []string
		wantNext     string
		allowEnter   string
		blockedEnter string
	}{
		{
			rel:          "decompose/approved-spec",
			wantFolder:   "docs/specs/2026-10/retry-budget",
			wantBranch:   "feat/retry-budget",
			approved:     []string{"spec"},
			wantLines:    []string{"spec:     approved (16 lines)", "plan:     missing"},
			wantNext:     "next:     decompose",
			allowEnter:   "decompose",
			blockedEnter: "execute",
		},
		{
			rel:          "execute/cache-ttl",
			wantFolder:   "docs/specs/2026-09/feature-cache-ttl",
			wantBranch:   "feat/cache-ttl",
			wantLines:    []string{"plan:     unapproved"},
			wantNext:     "next:     decompose",
			allowEnter:   "decompose",
			blockedEnter: "execute",
		},
		{
			rel:          "execute/cache-ttl-run",
			wantFolder:   "docs/specs/2026-09/feature-cache-ttl",
			wantBranch:   "feat/cache-ttl",
			wantLines:    []string{"plan:     unapproved"},
			wantNext:     "next:     decompose",
			allowEnter:   "decompose",
			blockedEnter: "execute",
		},
		{
			rel:          "execute/single-task-plan",
			wantFolder:   "docs/specs/2026-10/clamp-limit",
			wantBranch:   "feat/clamp-limit",
			approved:     []string{"plan"},
			wantLines:    []string{"plan:     approved (22 lines)", "tasks (0/1 done):"},
			wantNext:     "next:     execute",
			allowEnter:   "execute",
			blockedEnter: "gate",
		},
		{
			rel:        "gate/tidy-export-report",
			wantFolder: "docs/specs/2026-12/export-report",
			wantBranch: "feat/export-report",
			approved:   []string{"intent", "spec", "plan"},
			wantLines: []string{
				"intent:   approved (5 lines)",
				"spec:     approved (5 lines)",
				"plan:     approved (21 lines)", "tasks (1/1 done):",
			},
			wantNext:   "next:     gate",
			allowEnter: "gate",
		},
		{
			rel:          "spec/align-approved",
			wantFolder:   "docs/specs/2026-09/feature-order-webhooks",
			wantBranch:   "feat/order-webhooks",
			approved:     []string{"spec"},
			wantLines:    []string{"spec:     approved (48 lines)", "plan:     missing"},
			wantNext:     "next:     decompose",
			allowEnter:   "spec",
			blockedEnter: "execute",
		},
	}

	for _, tc := range cases {
		t.Run(tc.rel, func(t *testing.T) {
			env := isolatedGitEnv(t)
			repoDir := seedBundledFlowFixture(t, filepath.Join(fixturesRoot, filepath.FromSlash(tc.rel)), env, tc.wantFolder, tc.wantBranch, tc.approved)
			code, stdout, stderr := runAgxFlow(t, agxBin, repoDir, env)
			if code != 0 || stderr != "" {
				t.Fatalf("agx flow exit=%d stderr=%q\nstdout:\n%s", code, stderr, stdout)
			}
			lines := strings.Split(strings.TrimSpace(stdout), "\n")
			for _, want := range []string{"flow:     " + tc.wantFolder + " (committed)", "branch:   " + tc.wantBranch} {
				if !slices.Contains(lines, want) {
					t.Errorf("missing exact %q in %q", want, stdout)
				}
			}
			phase, _, _ := strings.Cut(lines[len(lines)-1], " (")
			if phase != tc.wantNext {
				t.Errorf("phase = %q, want %q", phase, tc.wantNext)
			}
			for _, want := range tc.wantLines {
				if !slices.Contains(lines, want) {
					t.Errorf("missing approval state %q in %q", want, stdout)
				}
			}
			enterCode, enterOut, enterErr := runAgxFlow(t, agxBin, repoDir, env, "enter", tc.allowEnter)
			if enterCode != 0 || enterErr != "" {
				t.Fatalf("agx flow enter %s exit=%d stderr=%q\nstdout:\n%s", tc.allowEnter, enterCode, enterErr, enterOut)
			}
			if !slices.Contains(strings.Split(enterOut, "\n"), "enter: "+tc.allowEnter+" "+tc.wantFolder) {
				t.Errorf("enter %s stdout = %q, want enter header for %s", tc.allowEnter, enterOut, tc.wantFolder)
			}

			if tc.blockedEnter != "" {
				blockCode, blockOut, blockErr := runAgxFlow(t, agxBin, repoDir, env, "enter", tc.blockedEnter)
				if blockCode != 3 {
					t.Fatalf("agx flow enter %s exit=%d, want 3\nstdout:\n%s\nstderr:\n%s", tc.blockedEnter, blockCode, blockOut, blockErr)
				}
				if blockOut != "" {
					t.Errorf("blocked enter %s wrote to stdout: %q", tc.blockedEnter, blockOut)
				}
				if !strings.Contains(blockErr, "blocked:") {
					t.Errorf("blocked enter %s stderr missing 'blocked:': %q", tc.blockedEnter, blockErr)
				}
			}
		})
	}
}
