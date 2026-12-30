package commandguard

import (
	"runtime"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

var (
	kernel32DLL          = syscall.NewLazyDLL("kernel32.dll")
	getCurrentThread     = kernel32DLL.NewProc("GetCurrentThread")
	queryThreadCycleTime = kernel32DLL.NewProc("QueryThreadCycleTime")
)

// batchElapsed charges a batch of the scaling tests the CPU cycles of its own
// thread, so time spent preempted on a busy runner is not counted. A cycle is
// reported as a nanosecond. The result is not a wall time, and is only
// meaningful compared with another result from this function.
func batchElapsed(t *testing.T, run func()) time.Duration {
	t.Helper()
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	thread, _, _ := getCurrentThread.Call()
	cycles := func() uint64 {
		var count uint64
		if ok, _, err := queryThreadCycleTime.Call(thread, uintptr(unsafe.Pointer(&count))); ok == 0 {
			t.Fatalf("read thread cycle time: %v", err)
		}
		return count
	}
	start := cycles()
	run()
	return time.Duration(cycles() - start)
}

func TestBatchElapsedExcludesSleep(t *testing.T) {
	// A sleeping thread uses far fewer cycles than this many nanoseconds, while
	// a wall clock would report at least the full pause.
	const pause = 20 * time.Millisecond
	if elapsed := batchElapsed(t, func() { time.Sleep(pause) }); elapsed >= pause {
		t.Fatalf("batch charged %d cycles for a %v sleep", elapsed, pause)
	}
}
