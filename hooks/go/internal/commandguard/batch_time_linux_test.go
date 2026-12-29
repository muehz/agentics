package commandguard

import (
	"runtime"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

// clockThreadCPUTimeID is Linux's CLOCK_THREAD_CPUTIME_ID ABI constant.
const clockThreadCPUTimeID = 3

// batchElapsed excludes time the CI runner spends waiting for its CPU quota.
// Both readings and the measured work must stay on the same OS thread.
func batchElapsed(t *testing.T, run func()) time.Duration {
	t.Helper()
	cpuTime := func() time.Duration {
		var ts syscall.Timespec
		_, _, errno := syscall.Syscall(syscall.SYS_CLOCK_GETTIME, clockThreadCPUTimeID, uintptr(unsafe.Pointer(&ts)), 0)
		if errno != 0 {
			t.Fatalf("read thread CPU time: %v", errno)
		}
		return time.Duration(ts.Nano())
	}

	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	start := cpuTime()
	run()
	return cpuTime() - start
}

func TestBatchElapsedExcludesSleep(t *testing.T) {
	// A wall clock always reports at least the requested sleep, including
	// any extra delay before the scheduler lets this goroutine resume.
	const pause = 20 * time.Millisecond
	if elapsed := batchElapsed(t, func() { time.Sleep(pause) }); elapsed >= pause {
		t.Fatalf("batch charged %v for a %v sleep", elapsed, pause)
	}
}
