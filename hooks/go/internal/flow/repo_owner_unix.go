//go:build unix

package flow

import (
	"os"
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
