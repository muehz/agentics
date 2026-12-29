package commandguard

import (
	"testing"
	"time"
)

func TestBatchElapsedExcludesSleep(t *testing.T) {
	// A wall clock always reports at least the requested sleep, including
	// any extra delay before the scheduler lets this goroutine resume.
	const pause = 20 * time.Millisecond
	if elapsed := batchElapsed(t, func() { time.Sleep(pause) }); elapsed >= pause {
		t.Fatalf("batch charged %v for a %v sleep", elapsed, pause)
	}
}
