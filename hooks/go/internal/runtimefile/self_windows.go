//go:build windows

package runtimefile

import (
	"crypto/sha256"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unsafe"
)

// The reasons VerifySelf gives. Each is fixed text, so the caller can put one
// on a single diagnostic line.
const (
	selfNoName       = "the running file's path is unknown"
	selfLinkedFolder = "its bin or hooks folder is missing or a link"
	selfNotRegular   = "its file cannot be opened or is a link"
	selfReplaced     = "its file was replaced after it started"
	selfNoList       = "hooks\\SHA256SUMS is missing, too large or a link"
	selfNoEntry      = "hooks\\SHA256SUMS has no entry for it"
	selfWrongDigest  = "its file differs from hooks\\SHA256SUMS"
)

var queryFullProcessImageName = syscall.NewLazyDLL("kernel32.dll").NewProc("QueryFullProcessImageNameW")

// VerifySelf checks the file this process was started from against the entry
// for the compiled architecture in the plugin's hooks\SHA256SUMS. It applies
// only to a process started as <plugin root>\bin\agx.exe, the one path that no
// dispatcher verifies first; any other path returns nil.
//
// The path comes from the operating system and not from the first argument
// word, which the caller of the process chooses.
func VerifySelf() error { return verifySelf(os.Executable) }

func verifySelf(executable func() (string, error)) error {
	const guard = `\bin\agx.exe`
	launched, err := executable()
	if err == nil {
		launched, err = plainPath(launched)
	}
	if err != nil {
		return errors.New(selfNoName)
	}
	if len(launched) < len(guard) || !strings.EqualFold(launched[len(launched)-len(guard):], guard) {
		return nil
	}
	bin := filepath.Dir(launched)
	hooks := filepath.Join(filepath.Dir(bin), "hooks")
	if !IsSafeDir(bin) || !IsSafeDir(hooks) {
		return errors.New(selfLinkedFolder)
	}
	// The file is opened before the running image is located. In the other
	// order, a swap between the two steps would pair this process with a file
	// it was not started from.
	f, err := OpenSafeRegularFile(launched)
	if err != nil {
		return errors.New(selfNotRegular)
	}
	defer f.Close()
	if !isRunningImage(f) {
		return errors.New(selfReplaced)
	}
	list, ok := ReadSafeRegularFile(filepath.Join(hooks, "SHA256SUMS"), MaxMetadataBytes)
	if !ok {
		return errors.New(selfNoList)
	}
	_, want, ok := ParseManifestDigest(list, "agx-windows-"+runtime.GOARCH+".exe")
	if !ok {
		return errors.New(selfNoEntry)
	}
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil || [sha256.Size]byte(h.Sum(nil)) != want {
		return errors.New(selfWrongDigest)
	}
	return nil
}

// plainPath removes the parts of a launch path that Windows ignores when it
// opens the file but keeps in the process's own path: a stream suffix such as
// bin::$INDEX_ALLOCATION, a trailing dot and a dot segment. It works on the
// text alone, because the name of the running file changes when the file is
// renamed.
func plainPath(path string) (string, error) {
	path = filepath.FromSlash(path)
	volume := filepath.VolumeName(path)
	parts := strings.Split(path[len(volume):], `\`)
	for i, part := range parts {
		// Outside the volume a colon can only start a stream suffix.
		parts[i], _, _ = strings.Cut(part, ":")
	}
	return filepath.Abs(volume + strings.Join(parts, `\`))
}

// isRunningImage reports whether f is the file this process runs. The launch
// path cannot tell, because it keeps its value when the file is renamed.
func isRunningImage(f *os.File) bool {
	image, err := runningImagePath()
	if err != nil {
		return false
	}
	running, err := os.Stat(image)
	if err != nil {
		return false
	}
	opened, err := f.Stat()
	return err == nil && os.SameFile(running, opened)
}

// runningImagePath returns where the running image is now. Flag 0 asks for the
// Win32 form of the path: the native form keeps the old name after a rename.
func runningImagePath() (string, error) {
	process, err := syscall.GetCurrentProcess()
	if err != nil {
		return "", err
	}
	buf := make([]uint16, syscall.MAX_LONG_PATH)
	size := uint32(len(buf))
	ok, _, err := queryFullProcessImageName.Call(
		uintptr(process), 0, uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)))
	if ok == 0 {
		return "", err
	}
	return syscall.UTF16ToString(buf[:size]), nil
}
