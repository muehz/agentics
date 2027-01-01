package flow

import (
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"runtime"
	"strings"
	"syscall"
	"time"
)

func folderLockName(folder string) string {
	return fmt.Sprintf("%x.lock", sha256.Sum256([]byte(strings.ToLower(folder))))
}

type lockClock struct {
	now   func() time.Time
	sleep func(time.Duration)
}

var realClock = lockClock{time.Now, time.Sleep}

type fileLock struct{ file *os.File }

func openRegular(path string, flags int) (*os.File, *FlowError) {
	if _, e := regularFile(path); e != nil {
		return nil, e
	}
	f, err := os.OpenFile(path, flags|noFollow, 0o600)
	if err != nil {
		return nil, failure(1, "open %s: %v", path, err)
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		f.Close()
		if flags&os.O_EXCL != 0 {
			os.Remove(path)
		}
		return nil, failure(2, "unsafe file: %s", path)
	}
	return f, nil
}

func openPrivate(path string, flags int) (*os.File, *FlowError) {
	f, e := openRegular(path, flags)
	if e != nil {
		return nil, e
	}
	if runtime.GOOS != "windows" {
		if err := f.Chmod(0o600); err != nil {
			f.Close()
			if flags&os.O_EXCL != 0 {
				os.Remove(path)
			}
			return nil, failure(1, "set file mode: %v", err)
		}
	}
	return f, nil
}

// release leaves the inode in place so waiters always lock the same file.
func (l *fileLock) release() {
	if l.file != nil {
		unlock(l.file)
		l.file.Close()
		l.file = nil
	}
}

func lockDiagnostic(f *os.File) string {
	var buf [512]byte
	// Windows denies reads overlapping the locked byte, the 'p' in pid.
	offset := 0
	if runtime.GOOS == "windows" {
		offset = 1
		buf[0] = 'p'
	}
	n, _ := f.ReadAt(buf[offset:], int64(offset))
	if n > 0 {
		if text := strings.TrimSpace(string(buf[:n+offset])); strings.HasPrefix(text, "pid=") {
			return text
		}
	}
	return "timed out after 5s"
}

func acquireLock(path string, clock lockClock) (*fileLock, *FlowError) {
	f, e := openPrivate(path, os.O_RDWR|os.O_CREATE)
	if e != nil {
		return nil, e
	}
	deadline := clock.now().Add(5 * time.Second)
	delay := 25 * time.Millisecond
	for {
		ok, err := tryLock(f)
		if ok {
			break
		}
		if err != nil && !errors.Is(err, syscall.EINTR) {
			f.Close()
			return nil, failure(1, "lock: %v", err)
		}
		remaining := deadline.Sub(clock.now())
		if remaining <= 0 {
			text := lockDiagnostic(f)
			f.Close()
			return nil, failure(1, "folder lock held (%s)", text)
		}
		if err == nil {
			clock.sleep(min(delay, remaining))
			delay = min(delay*2, 250*time.Millisecond)
		}
	}
	lock := &fileLock{f}
	host, _ := os.Hostname()
	err := f.Truncate(0)
	if err == nil {
		_, err = fmt.Fprintf(f, "pid=%d host=%s ts=%s\n", os.Getpid(), host, clock.now().UTC().Format(time.RFC3339))
	}
	if err != nil {
		lock.release()
		return nil, failure(1, "write lock diagnostic: %v", err)
	}
	return lock, nil
}

func replaceFile(src, dst string) *FlowError {
	for attempt := 0; ; attempt++ {
		err := os.Rename(src, dst)
		if err == nil {
			return nil
		}
		if attempt >= 5 || !sharingViolation(err) {
			return failure(1, "replace snapshot: %v", err)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func atomicWrite(path string, body []byte) *FlowError {
	if _, e := regularFile(path); e != nil {
		return e
	}
	var nonce [12]byte
	rand.Read(nonce[:])
	tmp := fmt.Sprintf("%s.tmp.%d.%x", path, os.Getpid(), nonce)
	f, e := openPrivate(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY)
	if e != nil {
		return e
	}
	defer os.Remove(tmp)
	n, err := f.Write(body)
	if err == nil && n != len(body) {
		err = io.ErrShortWrite
	}
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return failure(1, "write snapshot: %v", err)
	}
	return replaceFile(tmp, path)
}
