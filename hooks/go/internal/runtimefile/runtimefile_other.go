//go:build !windows

package runtimefile

import "os"

// IsSafeDir reports whether path exists as a real non-symlink directory.
func IsSafeDir(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode().Type() == os.ModeDir
}

// OpenSafeRegularFile opens path for reading only when it is a regular
// non-symlink file, re-verifying identity after opening.
func OpenSafeRegularFile(path string) (*os.File, error) {
	linfo, err := os.Lstat(path)
	if err != nil || !linfo.Mode().IsRegular() {
		return nil, os.ErrInvalid
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	finfo, err := f.Stat()
	if err != nil || !finfo.Mode().IsRegular() || !os.SameFile(linfo, finfo) {
		_ = f.Close()
		return nil, os.ErrInvalid
	}
	return f, nil
}
