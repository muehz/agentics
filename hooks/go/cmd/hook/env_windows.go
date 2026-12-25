//go:build windows

package main

import "syscall"

var printDigestEnvKey = mustUTF16Ptr(printDigestEnv)

func mustUTF16Ptr(s string) *uint16 {
	p, err := syscall.UTF16PtrFromString(s)
	if err != nil {
		panic(err)
	}
	return p
}

// isDigestEnvEnabled reports whether AGX_SOURCE_DIGEST is set to exactly "1"
// in the live process environment, with zero heap allocations on Windows.
func isDigestEnvEnabled() bool {
	var buf [4]uint16
	n, err := syscall.GetEnvironmentVariable(printDigestEnvKey, &buf[0], uint32(len(buf)))
	return err == nil && n == 1 && buf[0] == '1'
}
