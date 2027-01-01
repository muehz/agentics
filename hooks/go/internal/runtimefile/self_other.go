//go:build !windows

package runtimefile

// VerifySelf reports no error and touches no file: outside Windows the
// dispatcher checks the guard before it starts it.
func VerifySelf() error { return nil }
