//go:build windows

package scriptsnap

import "syscall"

const (
	fileFlagBackupSemantics = 0x02000000
	errCantResolveFilename  = syscall.Errno(1921) // ERROR_CANT_RESOLVE_FILENAME: symlink/reparse cycle
)

// resolveExisting resolves the links in path, whether or not the final components exist. When a component is missing
// the rest is appended as written, so a missing file under a link into a protected directory still resolves there.
//
// On Windows, opening a metadata-only handle (dwDesiredAccess = 0, no data read access) with
// FILE_FLAG_BACKUP_SEMANTICS resolves both symlinks and NTFS junctions in kernel in one open, followed by
// GetFinalPathNameByHandleW. Missing files, dangling links, and long paths fall back to resolveByHand.
func resolveExisting(path string) (string, bool) {
	p, err := syscall.UTF16PtrFromString(path)
	if err == nil {
		h, openErr := syscall.CreateFile(
			p,
			0,
			syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE|syscall.FILE_SHARE_DELETE,
			nil,
			syscall.OPEN_EXISTING,
			fileFlagBackupSemantics,
			0,
		)
		if openErr == nil {
			resolved, pathErr := finalPathByHandle(h)
			_ = syscall.CloseHandle(h)
			if pathErr == nil {
				return resolved, true
			}
		} else if openErr == errCantResolveFilename {
			return "", false
		}
	}
	return resolveByHand(path)
}
