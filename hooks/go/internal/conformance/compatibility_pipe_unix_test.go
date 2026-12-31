//go:build !windows

package conformance

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// The launcher exits at once and leaves a descendant holding stdout.
func TestCompatibilityTimeoutStopsDescendantAfterLauncherExit(t *testing.T) {
	const timeout = 500 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	late := filepath.Join(t.TempDir(), "late")
	cmd := exec.CommandContext(ctx, "sh", "-c", `(sleep 1; echo late > "$1") &`, "sh", late)
	cmd.WaitDelay = 3 * time.Second
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	start := time.Now()
	err := runCompatibilityProcess(ctx, cmd)
	if elapsed := time.Since(start); elapsed >= time.Second {
		t.Fatalf("returned after %s, want the %s deadline: %v", elapsed, timeout, err)
	}
	// A launcher that never started would also return early and write nothing.
	if !errors.Is(ctx.Err(), context.DeadlineExceeded) {
		t.Fatalf("returned before the deadline: %v", err)
	}
	time.Sleep(time.Second)
	if _, err := os.Stat(late); !os.IsNotExist(err) {
		t.Fatalf("descendant wrote after the deadline or marker inaccessible: %v", err)
	}
}

// The drain limit can expire first, so the deadline never gets to stop the group.
func TestCompatibilityStopsDescendantWhenDrainingGivesUp(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	late := filepath.Join(t.TempDir(), "late")
	cmd := exec.CommandContext(ctx, "sh", "-c", `(sleep 1; echo late > "$1") &`, "sh", late)
	cmd.WaitDelay = 200 * time.Millisecond
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	if err := runCompatibilityProcess(ctx, cmd); !errors.Is(err, exec.ErrWaitDelay) {
		t.Fatalf("err = %v, want %v", err, exec.ErrWaitDelay)
	}
	time.Sleep(1500 * time.Millisecond)
	if _, err := os.Stat(late); !os.IsNotExist(err) {
		t.Fatalf("descendant outlived the runner or marker inaccessible: %v", err)
	}
}
