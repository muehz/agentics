package conformance

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

func configureCompatibilityProcess(cmd *exec.Cmd) {
	if cmd.Args[0] == "cmd.exe" {
		// cmd /s /c requires raw shell syntax. Go's normal argv quoting
		// would backslash-escape the approved wrapper's embedded quotes.
		cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: syscall.EscapeArg(cmd.Path) + " /d /s /c \"" + cmd.Args[4] + "\""}
	}
	cmd.Cancel = func() error {
		// Kill descendants while the parent PID still identifies the tree.
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		killer := filepath.Join(os.Getenv("SystemRoot"), "System32", "taskkill.exe")
		kill := exec.CommandContext(ctx, killer, "/pid", strconv.Itoa(cmd.Process.Pid), "/t", "/f")
		kill.Env = cmd.Env
		if err := kill.Run(); err != nil {
			return cmd.Process.Kill()
		}
		return nil
	}
}
