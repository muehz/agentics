package conformance

import (
	"syscall"
	"testing"
	"unsafe"
)

type tokenPrivilege struct {
	count      uint32
	luid       [2]uint32
	attributes uint32
}

// honorFilePermissions turns the backup and restore privileges off for this process and the programs it starts. Git
// Bash turns them on for an administrator, and a move then ignores the file's permissions.
func honorFilePermissions(t *testing.T) {
	t.Helper()
	advapi := syscall.NewLazyDLL("advapi32.dll")
	lookup, adjust := advapi.NewProc("LookupPrivilegeValueW"), advapi.NewProc("AdjustTokenPrivileges")
	process, err := syscall.GetCurrentProcess()
	if err != nil {
		t.Fatal(err)
	}
	var token syscall.Token
	if err := syscall.OpenProcessToken(process, syscall.TOKEN_ADJUST_PRIVILEGES|syscall.TOKEN_QUERY, &token); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { token.Close() })
	for _, name := range []string{"SeBackupPrivilege", "SeRestorePrivilege"} {
		wide, err := syscall.UTF16PtrFromString(name)
		if err != nil {
			t.Fatal(err)
		}
		off, previous := tokenPrivilege{count: 1}, tokenPrivilege{}
		if ok, _, err := lookup.Call(0, uintptr(unsafe.Pointer(wide)), uintptr(unsafe.Pointer(&off.luid))); ok == 0 {
			t.Fatalf("%s: %v", name, err)
		}
		// A process without the privilege succeeds here with nothing to change.
		var size uint32
		if ok, _, err := adjust.Call(uintptr(token), 0, uintptr(unsafe.Pointer(&off)), unsafe.Sizeof(previous),
			uintptr(unsafe.Pointer(&previous)), uintptr(unsafe.Pointer(&size))); ok == 0 {
			t.Fatalf("%s: %v", name, err)
		}
		if previous.count != 0 {
			t.Cleanup(func() { adjust.Call(uintptr(token), 0, uintptr(unsafe.Pointer(&previous)), 0, 0, 0) })
		}
	}
}
