//go:build unix

package flow

import (
	"os"
	"path/filepath"
	"syscall"
)

// pathOwnedByCurrentUser reports whether the effective user owns path, not what
// a link at path names. Git accepts such a path under every user. The path
// Git also accepts under sudo, one the calling user owns, reads as not owned
// here, so Git decides about it.
func pathOwnedByCurrentUser(path string) bool {
	info, err := os.Lstat(path)
	if err != nil {
		return false
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && int64(stat.Uid) == int64(os.Geteuid())
}

// filesystemOf returns the device that holds dir, which Git compares at each
// step of its search for a repository.
func filesystemOf(dir string) (device uint64, ok bool) {
	info, err := os.Stat(dir)
	if err != nil {
		return 0, false
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, false
	}
	return uint64(stat.Dev), true
}

// physicalDir returns the absolute directory dir without its links, which is
// the working directory of a process started there. plain reports that Git
// searches from that path, as it does on every Unix.
func physicalDir(dir string) (path string, plain bool) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return "", false
	}
	path, err = filepath.EvalSymlinks(abs)
	if err != nil {
		return "", false
	}
	return path, true
}
