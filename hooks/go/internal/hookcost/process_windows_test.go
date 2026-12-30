//go:build windows

package hookcost

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestProcessWindowsCmdLineAndCancelFallback(t *testing.T) {
	ctx := context.Background()

	// cmd.exe (case-insensitive) with 4 args and args[2]=="/c" uses raw CmdLine.
	cmd := Process(ctx, `C:\Windows\System32\CMD.EXE`, []string{"/d", "/s", "/c", `echo "hi"`})
	if cmd.SysProcAttr == nil || !strings.HasSuffix(cmd.SysProcAttr.CmdLine, ` /d /s /c "echo "hi""`) {
		t.Fatalf("SysProcAttr = %+v, want raw /d /s /c CmdLine", cmd.SysProcAttr)
	}

	// Non-matching executable, arg count, or flag leaves SysProcAttr unset.
	for _, tc := range []struct {
		exe  string
		args []string
	}{
		{`C:\Windows\System32\cmd.exe`, []string{"/c", "echo hi"}},
		{`C:\Windows\System32\cmd.exe`, []string{"/d", "/s", "/k", "echo hi"}},
		{`C:\Windows\System32\whoami.exe`, []string{"a", "b", "/c", "d"}},
	} {
		other := Process(ctx, tc.exe, tc.args)
		if other.SysProcAttr != nil {
			t.Errorf("Process(%q, %v) set SysProcAttr=%+v, want nil", tc.exe, tc.args, other.SysProcAttr)
		}
	}

	// Cancel before Start returns os.ErrProcessDone.
	if err := cmd.Cancel(); !errors.Is(err, os.ErrProcessDone) {
		t.Fatalf("Cancel(unstarted) = %v, want os.ErrProcessDone", err)
	}

	// When taskkill.exe is unavailable (missing SystemRoot), Cancel must fall back
	// to cmd.Process.Kill() so the child exits promptly without leaving grandchildren.
	pingExe := filepath.Join(os.Getenv("SystemRoot"), "System32", "ping.exe")
	t.Setenv("SystemRoot", t.TempDir())
	childCtx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	fallbackCmd := Process(childCtx, pingExe, []string{"-n", "30", "127.0.0.1"})
	start := time.Now()
	if err := fallbackCmd.Start(); err != nil {
		t.Fatalf("fallback command failed to start: %v", err)
	}
	err := fallbackCmd.Wait()
	elapsed := time.Since(start)
	if !errors.Is(childCtx.Err(), context.DeadlineExceeded) {
		t.Fatalf("context err = %v, want %v", childCtx.Err(), context.DeadlineExceeded)
	}
	if err == nil || elapsed > 5*time.Second {
		t.Fatalf("fallback Cancel failed to kill child promptly: elapsed=%s err=%v", elapsed, err)
	}
}
