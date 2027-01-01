//go:build windows

package flow

import (
	"errors"
	"os"
	"syscall"
	"unsafe"
)

func redirected(info os.FileInfo) bool {
	data, ok := info.Sys().(*syscall.Win32FileAttributeData)
	return !ok || data.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0
}

const noFollow = 0

var (
	kernel32     = syscall.NewLazyDLL("kernel32.dll")
	lockFileEx   = kernel32.NewProc("LockFileEx")
	unlockFileEx = kernel32.NewProc("UnlockFileEx")
)

func tryLock(f *os.File) (bool, error) {
	const (
		exclusive       = 2
		failImmediately = 1
		lockViolation   = syscall.Errno(33)
	)
	var offset syscall.Overlapped
	ok, _, err := lockFileEx.Call(f.Fd(), exclusive|failImmediately, 0, 1, 0, uintptr(unsafe.Pointer(&offset)))
	if ok != 0 {
		return true, nil
	}
	if err == lockViolation || err == syscall.ERROR_IO_PENDING {
		return false, nil
	}
	return false, err
}

func unlock(f *os.File) {
	var offset syscall.Overlapped
	unlockFileEx.Call(f.Fd(), 0, 1, 0, uintptr(unsafe.Pointer(&offset)))
}

func sharingViolation(err error) bool { return errors.Is(err, syscall.Errno(32)) }
