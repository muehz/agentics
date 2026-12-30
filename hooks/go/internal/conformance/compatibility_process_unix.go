//go:build !windows

package conformance

import (
	"context"
	"os/exec"
	"syscall"
)

// A provider shell can wait on a dispatcher with its own redirected streams.
// Cancel the entire group even when no child still holds a pipe open.
func runCompatibilityProcess(_ context.Context, cmd *exec.Cmd) error {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	return cmd.Run()
}
