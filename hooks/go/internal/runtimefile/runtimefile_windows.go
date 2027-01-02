//go:build windows

package runtimefile

import (
	"os"
	"syscall"
)

// IsSafeDir reports whether path exists as a real directory and is neither a
// symlink nor a Windows reparse point.
func IsSafeDir(path string) bool {
	info, err := os.Lstat(path)
	if err != nil || info.Mode().Type() != os.ModeDir {
		return false
	}
	p, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return false
	}
	attrs, err := syscall.GetFileAttributes(p)
	if err != nil {
		return false
	}
	return attrs&syscall.FILE_ATTRIBUTE_DIRECTORY != 0 && attrs&syscall.FILE_ATTRIBUTE_REPARSE_POINT == 0
}

// OpenSafeRegularFile opens path for reading only when it is a regular
// non-reparse file. Opening with FILE_SHARE_READ | FILE_SHARE_DELETE matches
// hooks/fetch-hook.ps1 so an exclusively locked preseed fails gracefully and
// falls through to the user cache, and FILE_FLAG_OPEN_REPARSE_POINT closes the
// leaf swap race between Lstat and CreateFile.
func OpenSafeRegularFile(path string) (*os.File, error) {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return nil, os.ErrInvalid
	}
	p, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	attrs, err := syscall.GetFileAttributes(p)
	if err != nil || attrs&(syscall.FILE_ATTRIBUTE_DIRECTORY|syscall.FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
		return nil, os.ErrInvalid
	}
	const share = syscall.FILE_SHARE_READ | syscall.FILE_SHARE_DELETE
	const flags = syscall.FILE_ATTRIBUTE_NORMAL | syscall.FILE_FLAG_OPEN_REPARSE_POINT
	h, err := syscall.CreateFile(p, syscall.GENERIC_READ, share, nil, syscall.OPEN_EXISTING, flags, 0)
	if err != nil {
		return nil, err
	}
	var fi syscall.ByHandleFileInformation
	if err := syscall.GetFileInformationByHandle(h, &fi); err != nil {
		_ = syscall.CloseHandle(h)
		return nil, err
	}
	if fi.FileAttributes&(syscall.FILE_ATTRIBUTE_DIRECTORY|syscall.FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
		_ = syscall.CloseHandle(h)
		return nil, os.ErrInvalid
	}
	return os.NewFile(uintptr(h), path), nil
}
