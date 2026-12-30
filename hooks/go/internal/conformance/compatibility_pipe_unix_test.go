//go:build !windows

package conformance

import (
	"bytes"
	"context"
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
	time.Sleep(time.Second)
	if _, err := os.Stat(late); !os.IsNotExist(err) {
		t.Fatalf("descendant wrote after the deadline or marker inaccessible: %v", err)
	}
}
