package settings

import (
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
)

func TestSourceLazyInlineAndMultiDirectoryConcurrency(t *testing.T) {
	src := NewSource(func(cwd string) Result {
		return Result{Policy: Defaults(), RepoPath: cwd}
	})
	if src.entries != nil || src.hasFirst {
		t.Fatal("NewSource must not allocate entries map or populate cache eagerly")
	}
	if got := src.Resolve("/one"); got.RepoPath != "/one" {
		t.Fatalf("first cwd RepoPath = %q", got.RepoPath)
	}
	if src.entries != nil {
		t.Fatal("single-directory Resolve should stay in inline slot without allocating entries map")
	}
	if got := src.Resolve("/two"); got.RepoPath != "/two" {
		t.Fatalf("second cwd RepoPath = %q", got.RepoPath)
	}
	if got := src.Resolve("/one"); got.RepoPath != "/one" {
		t.Fatalf("cached first cwd RepoPath = %q", got.RepoPath)
	}

	var calls atomic.Int32
	concurrent := NewSource(func(cwd string) Result {
		calls.Add(1)
		return Result{Policy: Defaults(), RepoPath: cwd}
	})
	dirs := []string{"/a", "/b", "/c", "/d"}
	var wg sync.WaitGroup
	for _, d := range dirs {
		for range 8 {
			wg.Add(1)
			go func(dir string) {
				defer wg.Done()
				if got := concurrent.Resolve(dir); got.RepoPath != dir {
					t.Errorf("Resolve(%q) = %q", dir, got.RepoPath)
				}
			}(d)
		}
	}
	wg.Wait()
	if got := calls.Load(); got != int32(len(dirs)) {
		t.Fatalf("resolver calls = %d, want %d", got, len(dirs))
	}
}

func TestReadFileLstatFirstSymlinks(t *testing.T) {
	dir := t.TempDir()
	// Missing file -> classAbsent
	if _, class := readFile(filepath.Join(dir, "missing.json")); class != classAbsent {
		t.Fatalf("missing file class = %q, want %q", class, classAbsent)
	}
	// Directory -> ClassNotAFile
	sub := filepath.Join(dir, "subdir")
	if err := os.Mkdir(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, class := readFile(sub); class != ClassNotAFile {
		t.Fatalf("directory class = %q, want %q", class, ClassNotAFile)
	}
	// Symlink checks (Windows may forbid symlink creation without elevation/dev mode).
	target := filepath.Join(dir, "real.json")
	if err := os.WriteFile(target, []byte(`{"version":1,"policy":{"draft_prs":false}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	goodLink := filepath.Join(dir, "good.json")
	if err := os.Symlink(target, goodLink); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("symlinks unavailable on this Windows host: %v", err)
		}
		t.Fatal(err)
	}
	if overrides, class := readFile(goodLink); class != "" || overrides[DraftPRs] {
		t.Fatalf("valid symlink = (%v, %q), want draft_prs=false and empty class", overrides, class)
	}
	dangling := filepath.Join(dir, "dangling.json")
	if err := os.Symlink(filepath.Join(dir, "nope.json"), dangling); err != nil {
		t.Fatal(err)
	}
	if _, class := readFile(dangling); class != ClassUnreadable {
		t.Fatalf("dangling symlink class = %q, want %q", class, ClassUnreadable)
	}
	dirLink := filepath.Join(dir, "dirlink")
	if err := os.Symlink(sub, dirLink); err != nil {
		t.Fatal(err)
	}
	if _, class := readFile(dirLink); class != ClassNotAFile {
		t.Fatalf("directory symlink class = %q, want %q", class, ClassNotAFile)
	}
}
