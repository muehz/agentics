package flow

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestFolderLockIdentity(t *testing.T) {
	want := fmt.Sprintf("%x.lock", sha256.Sum256([]byte("work/item")))
	for _, name := range []string{"Work/Item", "WORK/item", "work/item"} {
		if got := folderLockName(name); got != want {
			t.Errorf("lock for %q = %q, want %q", name, got, want)
		}
	}
}

func TestLockContention(t *testing.T) {
	path := filepath.Join(t.TempDir(), "bindings.lock")
	writeFile(t, filepath.Dir(path), "bindings.lock", strings.Repeat("x", 500))
	first, e := acquireLock(path, realClock)
	if e != nil || first == nil {
		t.Fatalf("first lock: %v", e)
	}
	defer first.release()
	now := time.Now()
	var waits []time.Duration
	clock := lockClock{func() time.Time { return now }, func(d time.Duration) { now = now.Add(d); waits = append(waits, d/time.Millisecond) }}
	start := now
	_, e = acquireLock(path, clock)
	wantFailure(t, e, 1, "flow: folder lock held (pid=")
	if !strings.Contains(e.Message, " host=") || !strings.Contains(e.Message, " ts=") || !strings.HasSuffix(e.Message, "Z)") {
		t.Fatalf("diagnostic %s", e)
	}
	if now.Sub(start) != 5*time.Second || len(waits) < 5 || !slices.Equal(waits[:5], []time.Duration{25, 50, 100, 200, 250}) || slices.Max(waits) != 250 {
		t.Fatalf("backoff %v", waits)
	}
	first.release()
	fi, err := os.Stat(path)
	if err != nil || runtime.GOOS != "windows" && fi.Mode().Perm() != 0600 {
		t.Fatalf("persistent lock %v, %v", fi, err)
	}
	next, e := acquireLock(path, realClock)
	if e != nil {
		t.Fatal(e)
	}
	next.release()
}

func TestAtomicReplace(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "spec.md")
	for _, s := range []string{"a long body", "short"} {
		if e := atomicWrite(path, []byte(s)); e != nil {
			t.Fatal(e)
		}
		if data, err := os.ReadFile(path); err != nil || string(data) != s {
			t.Fatalf("snapshot %q, %v", data, err)
		}
	}
	if fi, err := os.Stat(path); err != nil || runtime.GOOS != "windows" && fi.Mode().Perm() != 0600 {
		t.Fatalf("snapshot mode %v, %v", fi, err)
	}
	wantFailure(t, atomicWrite(dir, nil), 2, "unsafe file")
	_, e := acquireLock(dir, realClock)
	wantFailure(t, e, 2, "unsafe file")
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 {
		t.Fatalf("unexpected temp: %v, %v", entries, err)
	}
}

func TestLockAndReplaceErrors(t *testing.T) {
	path := filepath.Join(t.TempDir(), "absent", "item")
	wantFailure(t, atomicWrite(path, nil), 1, "open")
	wantFailure(t, replaceFile(path, path+"2"), 1, "replace snapshot")
	empty, err := os.CreateTemp(t.TempDir(), "empty")
	if err != nil {
		t.Fatal(err)
	}
	defer empty.Close()
	if got := lockDiagnostic(empty); got != "timed out after 5s" {
		t.Fatal(got)
	}
}

func TestLockReleasedOnProcessExit(t *testing.T) {
	const helper = "FLOW_TEST_LOCK_CHILD"
	if os.Getenv(helper) == "yes" {
		lock, e := acquireLock("bindings.lock", realClock)
		if e != nil {
			t.Fatal(e)
		}
		// Leave the handle open. The kernel owns cleanup after process exit.
		runtime.KeepAlive(lock)
		return
	}
	dir := t.TempDir()
	r := runCmd(t, dir, os.Args[0], []string{"-test.run=^TestLockReleasedOnProcessExit$"}, baseEnv(helper+"=yes"))
	mustExit(t, r, 0, "child lock")
	path := filepath.Join(dir, "bindings.lock")
	before, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	lock, e := acquireLock(path, realClock)
	if e != nil {
		t.Fatal(e)
	}
	defer lock.release()
	after, err := lock.file.Stat()
	if err != nil || !os.SameFile(before, after) {
		t.Fatalf("lock file replaced %v", err)
	}
}

func TestAtomicRenameFailure(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows sharing semantics")
	}
	dir := t.TempDir()
	writeFile(t, dir, "brief.md", "original")
	path := filepath.Join(dir, "brief.md")
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	wantFailure(t, atomicWrite(path, []byte("replacement")), 1, "replace snapshot")
	if data, err := os.ReadFile(path); err != nil || string(data) != "original" {
		t.Fatalf("target %q: %v", data, err)
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 {
		t.Fatalf("left temporary file: %v %v", entries, err)
	}
}
