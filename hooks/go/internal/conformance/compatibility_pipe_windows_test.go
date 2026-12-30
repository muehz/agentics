package conformance

import (
	"flag"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/surface"
)

// Once the launcher exits, os/exec stops watching the context but can spend
// another second draining stdout. The deadline still applies to the child.
func TestCompatibilityTimeoutWhileDrainingStdout(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	const runTest = "-test.run=^TestCompatibilityTimeoutWhileDrainingStdout$"
	const timeout = 3 * time.Second
	if flag.Arg(0) == "pipe-launcher" || flag.Arg(0) == "pipe-child" {
		nanos, err := strconv.ParseInt(flag.Arg(1), 10, 64)
		if err != nil {
			t.Fatal(err)
		}
		deadline := time.Unix(0, nanos)
		if flag.Arg(0) == "pipe-launcher" {
			child := exec.Command(exe, runTest, "--", "pipe-child", flag.Arg(1))
			child.Stdout = os.Stdout
			if err := child.Start(); err != nil {
				t.Fatal(err)
			}
			if err := child.Process.Release(); err != nil {
				t.Fatal(err)
			}
			time.Sleep(time.Until(deadline.Add(-450 * time.Millisecond)))
			return
		}

		// Prove the launcher really exited before the timeout. Otherwise the
		// ordinary cancellation path could make a broken drain look correct.
		parent, err := syscall.OpenProcess(syscall.SYNCHRONIZE, false, uint32(os.Getppid()))
		if err != nil {
			t.Fatal(err)
		}
		defer syscall.CloseHandle(parent)
		if status, err := syscall.WaitForSingleObject(parent, 3000); err != nil || status != syscall.WAIT_OBJECT_0 || !time.Now().Before(deadline) {
			t.Fatalf("launcher did not exit before deadline: status=%d, err=%v", status, err)
		}
		if err := os.WriteFile("draining", nil, 0o600); err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Until(deadline.Add(300 * time.Millisecond)))
		if err := os.WriteFile("late", nil, 0o600); err != nil {
			t.Fatal(err)
		}
		return
	}

	run := compatibilityRun{work: t.TempDir(), phase: "offline"}
	deadline := time.Now().Add(timeout)
	field := CompatibilityInvocation{
		Surface: surface.Codex, Program: exe, Timeout: timeout,
		Args: []string{runTest, "--", "pipe-launcher", strconv.FormatInt(deadline.UnixNano(), 10)},
	}
	err = run.invoke(field, compatibilityProbe{})
	if err == nil || err.Error() != "timed out after 3s" {
		t.Fatalf("expected compatibility timeout during pipe drain, got %v", err)
	}
	if _, err := os.Stat(filepath.Join(run.work, "draining")); err != nil {
		t.Fatalf("child did not outlive the launcher before timeout: %v", err)
	}
	time.Sleep(time.Until(deadline.Add(time.Second)))
	if _, err := os.Stat(filepath.Join(run.work, "late")); !os.IsNotExist(err) {
		t.Fatalf("child wrote after deadline while stdout was draining or marker inaccessible: %v", err)
	}
}
