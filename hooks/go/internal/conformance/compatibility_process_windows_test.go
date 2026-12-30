package conformance

import (
	"errors"
	"flag"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/surface"
)

func TestCompatibilityTimeoutWithoutTaskkill(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	const runTest = "-test.run=^TestCompatibilityTimeoutWithoutTaskkill$"
	switch flag.Arg(0) {
	case "compatibility-parent":
		// The descendant has no hook pipes that could keep the launcher alive.
		if err := exec.Command(exe, runTest, "--", "compatibility-child").Run(); err != nil {
			t.Fatal(err)
		}
		return
	case "compatibility-child":
		if err := os.WriteFile("pid", []byte(strconv.Itoa(os.Getpid())), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename("pid", "started"); err != nil {
			t.Fatal(err)
		}
		time.Sleep(5 * time.Second)
		if err := os.WriteFile("late", nil, 0o600); err != nil {
			t.Fatal(err)
		}
		return
	}

	run := compatibilityRun{work: t.TempDir(), phase: "offline"}
	field := CompatibilityInvocation{
		Surface: surface.Codex, Program: exe, Args: []string{runTest, "--", "compatibility-parent"},
		Timeout: 3 * time.Second,
	}
	emptyRoot := t.TempDir()
	done := make(chan error, 1)
	start := time.Now()
	go func() { done <- run.invoke(field, compatibilityProbe{}) }()
	limit := time.After(8 * time.Second)
	var data []byte
	for {
		data, err = os.ReadFile(filepath.Join(run.work, "started"))
		if err == nil {
			break
		}
		if !os.IsNotExist(err) {
			t.Fatal(err)
		}
		select {
		case err := <-done:
			t.Fatalf("compatibility invocation ended before the child started: %v", err)
		case <-limit:
			t.Fatal("waiting for compatibility child to start")
		case <-time.After(10 * time.Millisecond):
		}
	}
	// Both helpers have inherited the real SystemRoot. Only cancellation
	// in this process should see an unavailable taskkill.exe.
	t.Setenv("SystemRoot", emptyRoot)
	if time.Since(start) >= field.Timeout {
		t.Fatal("could not disable taskkill before the compatibility timeout")
	}
	pid, err := strconv.ParseUint(string(data), 10, 32)
	if err != nil {
		t.Fatal(err)
	}
	child, err := syscall.OpenProcess(syscall.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		t.Fatal(err)
	}
	defer syscall.CloseHandle(child)
	select {
	case err := <-done:
		if err == nil || err.Error() != "timed out after 3s" {
			t.Fatalf("expected compatibility timeout, got %v", err)
		}
	case <-limit:
		t.Fatal("compatibility invocation did not return after timeout")
	}
	// Wait for the actual child to exit before inspecting the late write.
	if status, err := syscall.WaitForSingleObject(child, 6000); err != nil || status != syscall.WAIT_OBJECT_0 {
		t.Fatalf("child did not exit: status=%d, err=%v", status, err)
	}
	if _, err := os.Stat(filepath.Join(run.work, "late")); !os.IsNotExist(err) {
		t.Fatalf("child wrote after timeout without taskkill or marker inaccessible: %v", err)
	}
}

func TestCompatibilityMissingExecutableFailsAtStart(t *testing.T) {
	run := compatibilityRun{work: t.TempDir(), phase: "offline"}
	field := CompatibilityInvocation{
		Surface: surface.Codex, Program: filepath.Join(run.work, "missing.exe"), Timeout: 3 * time.Second,
		Args: []string{"/d", "/s", "/c", "echo started > started"},
	}
	err := run.invoke(field, compatibilityProbe{})
	if !errors.Is(err, os.ErrNotExist) || !strings.Contains(err.Error(), field.Program) {
		t.Fatalf("want missing executable error naming %q, got %v", field.Program, err)
	}
	if _, err := os.Stat(filepath.Join(run.work, "started")); !os.IsNotExist(err) {
		t.Fatalf("failed launch ran the command or marker inaccessible: %v", err)
	}
}
