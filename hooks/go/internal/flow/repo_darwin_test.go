//go:build darwin

package flow

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

const cltGitPath = "/Library/Developer/CommandLineTools/usr/bin/git"

func inspectEnvGitConfigs(gitBin string, getenv func(string) string) (safeDiscovery, hasStorage, ok bool) {
	return scanEnvGitConfigs(gitBin, getenv, nil)
}

// makeFakeAppleDeveloperDir builds a runnable macOS DEVELOPER_DIR containing a
// copy of the real Apple CLT git binary, a minimal xcrun dispatcher so
// /usr/bin/git executes that copy, and the supplied share/git-core/gitconfig.
func makeFakeAppleDeveloperDir(t *testing.T, root, gitconfig string) string {
	t.Helper()
	gitBytes, err := os.ReadFile(cltGitPath)
	if err != nil {
		t.Skipf("Apple CLT git unavailable at %s: %v", cltGitPath, err)
	}
	binDir := filepath.Join(root, "usr", "bin")
	shareDir := filepath.Join(root, "usr", "share", "git-core")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(shareDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(binDir, "git"), gitBytes, 0o755); err != nil {
		t.Fatal(err)
	}
	const xcrunShim = "#!/bin/sh\ntool=\"$1\"; shift\nexec \"$(dirname \"$0\")/$tool\" \"$@\"\n"
	if err := os.WriteFile(filepath.Join(binDir, "xcrun"), []byte(xcrunShim), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(shareDir, "gitconfig"), []byte(gitconfig), 0o644); err != nil {
		t.Fatal(err)
	}
	return root
}

// Apple Git (/usr/bin/git) always reads <DEVELOPER_DIR>/usr/share/git-core/gitconfig
// whenever GIT_CONFIG_NOSYSTEM is unset, even when GIT_CONFIG_SYSTEM=/dev/null.
// Fast-path inspection must scan that file and fall back whenever it sets
// discovery-altering keys or agentics.flowStorage.
func TestDarwinAppleGitScansShareGitconfigEvenWithDevNullSystem(t *testing.T) {
	if _, err := os.Stat("/usr/bin/git"); err != nil {
		t.Skipf("/usr/bin/git unavailable: %v", err)
	}
	repo := newRepo(t)
	home := t.TempDir()

	setShimEnv := func(t *testing.T, devDir string, nosystem string) {
		t.Helper()
		t.Setenv("PATH", "/usr/bin:/bin")
		t.Setenv("DEVELOPER_DIR", devDir)
		vars := map[string]string{
			"GIT_CONFIG_SYSTEM": os.DevNull,
			"GIT_CONFIG_GLOBAL": os.DevNull,
			"HOME":              home,
		}
		if nosystem != "" {
			vars["GIT_CONFIG_NOSYSTEM"] = nosystem
		}
		setGitEnviron(t, vars)
		gotBin, err := exec.LookPath("git")
		if err != nil || gotBin != "/usr/bin/git" {
			t.Fatalf("LookPath(git) = (%q, %v), want /usr/bin/git", gotBin, err)
		}
	}

	t.Run("clean-share-gitconfig-hits-fast-path", func(t *testing.T) {
		devDir := makeFakeAppleDeveloperDir(t, filepath.Join(t.TempDir(), "dev"), "[credential]\n\thelper = osxkeychain\n")
		setShimEnv(t, devDir, "")

		safe, hasStor, ok := inspectEnvGitConfigs("/usr/bin/git", os.Getenv)
		if !ok || !safe || hasStor {
			t.Fatalf("inspectEnvGitConfigs = (%v, %v, %v), want (true, false, true)", safe, hasStor, ok)
		}
		c := countCost(t)
		v := newRepoView(repo, os.Getenv)
		if !v.discoverFast() {
			t.Fatal("clean Apple Git share/git-core/gitconfig missed discoverFast")
		}
		if !v.storageConfigUnsetFast() {
			t.Fatal("clean Apple Git share/git-core/gitconfig missed storageConfigUnsetFast")
		}
		if len(c.gitStarts) != 0 {
			t.Errorf("clean Apple Git fast path spawned git: %v", c.gitStarts)
		}
		wantGitAnswers(t, repo)
	})

	t.Run("flow-storage-in-share-gitconfig-detected-with-devnull-system", func(t *testing.T) {
		devDir := makeFakeAppleDeveloperDir(t, filepath.Join(t.TempDir(), "dev"), "[agentics]\n\tflowStorage = local\n")
		setShimEnv(t, devDir, "")

		// Prove live Apple Git reads agentics.flowStorage even with GIT_CONFIG_SYSTEM=/dev/null.
		if live := gitText(repo, "config", "--get", "agentics.flowStorage"); live != storageLocal {
			t.Fatalf("live /usr/bin/git with GIT_CONFIG_SYSTEM=/dev/null returned %q, want %q", live, storageLocal)
		}
		safe, hasStor, ok := inspectEnvGitConfigs("/usr/bin/git", os.Getenv)
		if !ok || !safe || !hasStor {
			t.Fatalf("inspectEnvGitConfigs = (%v, %v, %v), want (true, true, true)", safe, hasStor, ok)
		}
		if newRepoView(repo, os.Getenv).storageConfigUnsetFast() {
			t.Fatal("storageConfigUnsetFast returned true despite agentics.flowStorage in share/git-core/gitconfig")
		}
		ans := wantGitAnswers(t, repo)
		if ans.storage != storageLocal {
			t.Errorf("wantGitAnswers storage = %q, want %q", ans.storage, storageLocal)
		}
	})

	t.Run("core-worktree-in-share-gitconfig-disables-fast-discovery", func(t *testing.T) {
		otherWT := t.TempDir()
		devDir := makeFakeAppleDeveloperDir(t, filepath.Join(t.TempDir(), "dev"), "[core]\n\tworktree = "+otherWT+"\n")
		setShimEnv(t, devDir, "")

		safe, hasStor, ok := inspectEnvGitConfigs("/usr/bin/git", os.Getenv)
		if !ok || safe || hasStor {
			t.Fatalf("inspectEnvGitConfigs = (%v, %v, %v), want (false, false, true)", safe, hasStor, ok)
		}
		c := countCost(t)
		v := newRepoView(repo, os.Getenv)
		if v.discoverFast() {
			t.Fatal("discoverFast returned true despite core.worktree in share/git-core/gitconfig")
		}
		_ = v.top()
		if c.gitStarts["rev-parse"] == 0 {
			t.Errorf("expected fallback to git rev-parse, got starts %v", c.gitStarts)
		}
	})

	t.Run("unreadable-share-gitconfig-fails-closed", func(t *testing.T) {
		if os.Geteuid() == 0 {
			t.Skip("root can read chmod 0000 files")
		}
		devDir := makeFakeAppleDeveloperDir(t, filepath.Join(t.TempDir(), "dev"), "[credential]\n\thelper = osxkeychain\n")
		cfgPath := filepath.Join(devDir, "usr", "share", "git-core", "gitconfig")
		if err := os.Chmod(cfgPath, 0o000); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(cfgPath, 0o644) })
		setShimEnv(t, devDir, "")

		if _, _, ok := inspectEnvGitConfigs("/usr/bin/git", os.Getenv); ok {
			t.Fatal("unreadable share/git-core/gitconfig should fail closed")
		}
		if newRepoView(repo, os.Getenv).discoverFast() {
			t.Fatal("discoverFast succeeded despite unreadable share/git-core/gitconfig")
		}
	})

	t.Run("nosystem-suppresses-share-gitconfig", func(t *testing.T) {
		devDir := makeFakeAppleDeveloperDir(t, filepath.Join(t.TempDir(), "dev"), "[agentics]\n\tflowStorage = local\n")
		setShimEnv(t, devDir, "1")

		if live := gitText(repo, "config", "--get", "agentics.flowStorage"); live != "" {
			t.Fatalf("live /usr/bin/git with GIT_CONFIG_NOSYSTEM=1 returned %q, want empty", live)
		}
		safe, hasStor, ok := inspectEnvGitConfigs("/usr/bin/git", os.Getenv)
		if !ok || !safe || hasStor {
			t.Fatalf("inspectEnvGitConfigs = (%v, %v, %v), want (true, false, true)", safe, hasStor, ok)
		}
		c := countCost(t)
		v := newRepoView(repo, os.Getenv)
		gotStorage, err := v.storage()
		if err != nil || gotStorage != storageCommitted {
			t.Fatalf("storage() = (%q, %v), want (%q, nil)", gotStorage, err, storageCommitted)
		}
		if len(c.gitStarts) != 0 {
			t.Errorf("GIT_CONFIG_NOSYSTEM=1 fast path spawned git: %v", c.gitStarts)
		}
	})

	t.Run("xcode-app-bundle-developer-dir-resolved", func(t *testing.T) {
		bundleRoot := filepath.Join(t.TempDir(), "FakeXcode.app")
		makeFakeAppleDeveloperDir(t, filepath.Join(bundleRoot, "Contents", "Developer"), "[agentics]\n\tflowStorage = local\n")
		setShimEnv(t, bundleRoot, "")

		if live := gitText(repo, "config", "--get", "agentics.flowStorage"); live != storageLocal {
			t.Fatalf("live /usr/bin/git with .app DEVELOPER_DIR returned %q, want %q", live, storageLocal)
		}
		safe, hasStor, ok := inspectEnvGitConfigs("/usr/bin/git", os.Getenv)
		if !ok || !safe || !hasStor {
			t.Fatalf("inspectEnvGitConfigs = (%v, %v, %v), want (true, true, true)", safe, hasStor, ok)
		}
		ans := wantGitAnswers(t, repo)
		if ans.storage != storageLocal {
			t.Errorf("wantGitAnswers storage = %q, want %q", ans.storage, storageLocal)
		}
	})
}

// Direct invocation of Apple CLT Git (/Library/Developer/CommandLineTools/usr/bin/git)
// hits the zero-spawn fast path when clean, ignores DEVELOPER_DIR, and fails
// closed when invoked through a symlink placed in another prefix.
func TestDarwinDirectCLTGitHitsFastPath(t *testing.T) {
	if _, err := os.Stat(cltGitPath); err != nil {
		t.Skipf("Apple CLT git unavailable at %s: %v", cltGitPath, err)
	}
	repo := newRepo(t)
	home := t.TempDir()

	for _, tc := range []struct {
		name      string
		sysPath   string
		devDirEnv string
	}{
		{"default-system", "", ""},
		{"devnull-system", os.DevNull, ""},
		{"ignores-invalid-developer-dir", os.DevNull, "relative/ignored"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("PATH", "/Library/Developer/CommandLineTools/usr/bin:/usr/bin:/bin")
			t.Setenv("DEVELOPER_DIR", tc.devDirEnv)
			vars := map[string]string{
				"GIT_CONFIG_GLOBAL": os.DevNull,
				"HOME":              home,
			}
			if tc.sysPath != "" {
				vars["GIT_CONFIG_SYSTEM"] = tc.sysPath
			}
			setGitEnviron(t, vars)

			gotBin, err := exec.LookPath("git")
			if err != nil || gotBin != cltGitPath {
				t.Fatalf("LookPath(git) = (%q, %v), want %q", gotBin, err, cltGitPath)
			}
			c := countCost(t)
			v := newRepoView(repo, os.Getenv)
			if v.top() == "" || v.common() == "" || v.branch() != "main" || v.defaultRef() != "main" {
				t.Fatalf("unexpected repo facts: top=%q common=%q branch=%q ref=%q", v.top(), v.common(), v.branch(), v.defaultRef())
			}
			if stor, err := v.storage(); err != nil || stor != storageCommitted {
				t.Fatalf("storage() = (%q, %v), want (%q, nil)", stor, err, storageCommitted)
			}
			if len(c.gitStarts) != 0 {
				t.Errorf("direct CLT git fast path spawned git: %v", c.gitStarts)
			}
			wantGitAnswers(t, repo)
		})
	}

	t.Run("symlink-outside-clt-prefix-fails-closed", func(t *testing.T) {
		altPrefix := t.TempDir()
		binDir := filepath.Join(altPrefix, "bin")
		shareDir := filepath.Join(altPrefix, "share", "git-core")
		if err := os.MkdirAll(binDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(shareDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(cltGitPath, filepath.Join(binDir, "git")); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(shareDir, "gitconfig"), []byte("[agentics]\n\tflowStorage = local\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		t.Setenv("PATH", binDir+":/usr/bin:/bin")
		setGitEnviron(t, map[string]string{
			"GIT_CONFIG_SYSTEM": os.DevNull,
			"GIT_CONFIG_GLOBAL": os.DevNull,
			"HOME":              home,
		})
		// Live symlinked Apple Git reads altPrefix/share/git-core/gitconfig.
		if live := gitText(repo, "config", "--get", "agentics.flowStorage"); live != storageLocal {
			t.Fatalf("live symlinked CLT git returned %q, want %q", live, storageLocal)
		}
		if newRepoView(repo, os.Getenv).discoverFast() {
			t.Fatal("symlinked CLT git outside CLT prefix should fail closed")
		}
		ans := wantGitAnswers(t, repo)
		if ans.storage != storageLocal {
			t.Errorf("wantGitAnswers storage = %q, want %q", ans.storage, storageLocal)
		}
	})
}

// Relative, missing, unreadable, or incomplete DEVELOPER_DIR (or unreadable
// xcode_select_link) must fail closed to exec git for /usr/bin/git.
func TestDarwinInvalidDeveloperDirFailsClosed(t *testing.T) {
	if _, err := os.Stat("/usr/bin/git"); err != nil {
		t.Skipf("/usr/bin/git unavailable: %v", err)
	}
	repo := newRepo(t)
	home := t.TempDir()

	origLink := xcodeSelectLink
	t.Cleanup(func() { xcodeSelectLink = origLink })

	cases := []struct {
		name     string
		devDir   string
		linkPath string
	}{
		{"relative", "relative/dev", filepath.Join(t.TempDir(), "missing-link")},
		{"missing", filepath.Join(t.TempDir(), "missing-dev"), filepath.Join(t.TempDir(), "missing-link")},
		{"empty-no-git", t.TempDir(), filepath.Join(t.TempDir(), "missing-link")},
		{"unset-with-missing-xcode-select-link", "", filepath.Join(t.TempDir(), "missing-link")},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			xcodeSelectLink = tc.linkPath
			t.Setenv("PATH", "/usr/bin:/bin")
			t.Setenv("DEVELOPER_DIR", tc.devDir)
			setGitEnviron(t, map[string]string{
				"GIT_CONFIG_SYSTEM": os.DevNull,
				"GIT_CONFIG_GLOBAL": os.DevNull,
				"HOME":              home,
			})
			c := countCost(t)
			v := newRepoView(repo, os.Getenv)
			if v.discoverFast() {
				t.Fatal("discoverFast succeeded for invalid DEVELOPER_DIR")
			}
			if v.storageConfigUnsetFast() {
				t.Fatal("storageConfigUnsetFast succeeded for invalid DEVELOPER_DIR")
			}
			_ = v.top()
			if c.gitStarts["rev-parse"] == 0 {
				t.Errorf("expected fallback to git rev-parse, got starts %v", c.gitStarts)
			}
		})
	}

	t.Run("xcode-select-link-resolves-active-devdir", func(t *testing.T) {
		devDir := makeFakeAppleDeveloperDir(t, filepath.Join(t.TempDir(), "dev"), "[agentics]\n\tflowStorage = local\n")
		linkPath := filepath.Join(t.TempDir(), "xcode_select_link")
		if err := os.Symlink(devDir, linkPath); err != nil {
			t.Fatal(err)
		}
		xcodeSelectLink = linkPath
		t.Setenv("PATH", "/usr/bin:/bin")
		t.Setenv("DEVELOPER_DIR", "")
		setGitEnviron(t, map[string]string{
			"GIT_CONFIG_SYSTEM": os.DevNull,
			"GIT_CONFIG_GLOBAL": os.DevNull,
			"HOME":              home,
		})
		safe, hasStor, ok := inspectEnvGitConfigs("/usr/bin/git", os.Getenv)
		if !ok || !safe || !hasStor {
			t.Fatalf("inspectEnvGitConfigs via xcodeSelectLink = (%v, %v, %v), want (true, true, true)", safe, hasStor, ok)
		}
	})

	t.Run("real-xcode-select-link-when-readable", func(t *testing.T) {
		target, err := os.Readlink("/var/db/xcode_select_link")
		if err != nil {
			t.Skipf("/var/db/xcode_select_link unreadable here: %v", err)
		}
		if _, err := os.Stat(filepath.Join(target, "usr", "bin", "git")); err != nil {
			t.Skipf("active developer dir %s has no usr/bin/git: %v", target, err)
		}
		xcodeSelectLink = "/var/db/xcode_select_link"
		t.Setenv("PATH", "/usr/bin:/bin")
		t.Setenv("DEVELOPER_DIR", "")
		setGitEnviron(t, map[string]string{
			"GIT_CONFIG_SYSTEM": os.DevNull,
			"GIT_CONFIG_GLOBAL": os.DevNull,
			"HOME":              home,
		})
		c := countCost(t)
		v := newRepoView(repo, os.Getenv)
		if !v.discoverFast() || !v.storageConfigUnsetFast() {
			t.Fatalf("real /var/db/xcode_select_link -> %s missed fast path", target)
		}
		if len(c.gitStarts) != 0 {
			t.Errorf("real /var/db/xcode_select_link fast path spawned git: %v", c.gitStarts)
		}
		wantGitAnswers(t, repo)
	})
}
