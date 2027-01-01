//go:build unix

package flow

import (
	"os"
	"syscall"
)

func redirected(info os.FileInfo) bool { return info.Mode()&os.ModeSymlink != 0 }

const noFollow = syscall.O_NOFOLLOW

func tryLock(f *os.File) (bool, error) {
	err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
	if err == syscall.EWOULDBLOCK || err == syscall.EAGAIN {
		return false, nil
	}
	return err == nil, err
}

func unlock(f *os.File) { _ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN) }

func sharingViolation(error) bool { return false }
