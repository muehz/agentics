//go:build !linux && !windows

package commandguard

import (
	"testing"
	"time"
)

// batchElapsed measures a single batch of the scaling tests.
func batchElapsed(_ *testing.T, run func()) time.Duration {
	start := time.Now()
	run()
	return time.Since(start)
}
