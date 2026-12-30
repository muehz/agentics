//go:build !windows

package conformance

import (
	"context"
	"os/exec"
	"syscall"
)

// A provider shell can wait on a dispatcher with its own redirected streams.
// Cancel the entire group even when no child still holds a pipe open.
func runCompatibilityProcess(ctx context.Context, cmd *exec.Cmd) error {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	killGroup := func() error {
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	cmd.Cancel = killGroup
	if err := cmd.Start(); err != nil {
		return err
	}
	// Descendants can outlive the launcher, and Wait can give up on their pipes
	// before the deadline. Nothing may survive the probe.
	defer func() { _ = killGroup() }()
	// os/exec stops watching the context when the launcher exits. Keep the
	// deadline active while Wait drains pipes inherited by its descendants.
	stop := context.AfterFunc(ctx, func() { _ = killGroup() })
	defer stop()
	return cmd.Wait()
}
