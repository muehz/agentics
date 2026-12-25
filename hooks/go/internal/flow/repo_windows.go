//go:build windows

package flow

import (
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"unsafe"
)

const (
	seFileObject             = 1
	ownerSecurityInformation = 1
	administratorsSID        = "S-1-5-32-544"
)

var (
	advapi32                  = syscall.NewLazyDLL("advapi32.dll")
	procGetNamedSecurityInfoW = advapi32.NewProc("GetNamedSecurityInfoW")
	procCheckTokenMembership  = advapi32.NewProc("CheckTokenMembership")

	procGetFinalPathNameByHandleW = syscall.NewLazyDLL("kernel32.dll").NewProc("GetFinalPathNameByHandleW")
)

// currentUserSID is the security identifier of the user the process runs as,
// or "" when it cannot be read.
var currentUserSID = sync.OnceValue(func() string {
	token, err := syscall.OpenCurrentProcessToken()
	if err != nil {
		return ""
	}
	defer token.Close()
	user, err := token.GetTokenUser()
	if err != nil {
		return ""
	}
	sid, err := user.User.Sid.String()
	if err != nil {
		return ""
	}
	return sid
})

// runsElevated reports whether the process holds the enabled Administrators
// group, whose files belong to the group and not to the user who made them.
var runsElevated = sync.OnceValue(func() bool {
	group, err := syscall.StringToSid(administratorsSID)
	if err != nil {
		return false
	}
	var member int32
	ok, _, _ := procCheckTokenMembership.Call(0, uintptr(unsafe.Pointer(group)), uintptr(unsafe.Pointer(&member)))
	return ok != 0 && member != 0
})

// pathOwnedByCurrentUser reports whether the owner of path is the current user,
// or the Administrators group of an elevated process. Git accepts both. It also
// accepts the home directory whoever owns it, and a path of the Administrators
// group for a user who could elevate; those read as not owned here, so Git
// decides about them.
func pathOwnedByCurrentUser(path string) bool {
	name, err := syscall.UTF16PtrFromString(path)
	// Git reads no owner for a path past MAX_PATH.
	if err != nil || len(path) >= syscall.MAX_PATH {
		return false
	}
	var owner *syscall.SID
	var descriptor syscall.Handle
	failed, _, _ := procGetNamedSecurityInfoW.Call(uintptr(unsafe.Pointer(name)), seFileObject, ownerSecurityInformation,
		uintptr(unsafe.Pointer(&owner)), 0, 0, 0, uintptr(unsafe.Pointer(&descriptor)))
	if failed != 0 {
		return false
	}
	defer func() { _, _ = syscall.LocalFree(descriptor) }()
	if owner == nil {
		return false
	}
	sid, err := owner.String()
	if err != nil || sid == "" {
		return false
	}
	return sid == currentUserSID() || sid == administratorsSID && runsElevated()
}

// filesystemOf returns the same device for every directory: Git tells no
// volumes apart on Windows. A volume or folder mounted below another directory
// is a link to physicalDir.
func filesystemOf(string) (device uint64, ok bool) { return 0, true }

// physicalDir returns the absolute directory dir without its links, or "" when
// it cannot be read. plain reports that dir holds none: no junction, symbolic
// link, mounted volume, substituted drive or short name. Versions of Git differ
// in the path they search from when it does.
func physicalDir(dir string) (path string, plain bool) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return "", false
	}
	name, err := syscall.UTF16PtrFromString(abs)
	if err != nil {
		return "", false
	}
	// Opening a directory takes the backup flag, and asking for its name no
	// access right.
	handle, err := syscall.CreateFile(name, 0, syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE|syscall.FILE_SHARE_DELETE,
		nil, syscall.OPEN_EXISTING, syscall.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return "", false
	}
	defer func() { _ = syscall.CloseHandle(handle) }()
	var buf [1024]uint16
	n, _, _ := procGetFinalPathNameByHandleW.Call(uintptr(handle), uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)), 0)
	if n == 0 || int(n) >= len(buf) {
		return "", false
	}
	path, extended := strings.CutPrefix(syscall.UTF16ToString(buf[:n]), `\\?\`)
	if share, remote := strings.CutPrefix(path, `UNC\`); extended && remote {
		return `\\` + share, false
	}
	return path, extended && strings.EqualFold(path, abs)
}
