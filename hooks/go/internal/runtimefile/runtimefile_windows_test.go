//go:build windows

package runtimefile

import (
	"crypto/sha256"
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hookutil/hookutiltest"
)

func TestWindowsReparsePointsAreRejected(t *testing.T) {
	dir := t.TempDir()
	realFile := filepath.Join(dir, "bin.exe")
	if err := os.WriteFile(realFile, []byte("payload"), 0o600); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(dir, "target")
	if err := os.Mkdir(target, 0o700); err != nil {
		t.Fatal(err)
	}
	junc := filepath.Join(dir, "junc")
	hookutiltest.JunctionOrSkip(t, target, junc)

	if !IsSafeDir(dir) {
		t.Fatal("IsSafeDir(real dir) = false, want true")
	}
	for _, bad := range []string{realFile, filepath.Join(dir, "missing"), filepath.Join(dir, "bad\x00dir"), junc} {
		if IsSafeDir(bad) {
			t.Errorf("IsSafeDir(%q) = true, want false", bad)
		}
	}

	f, err := OpenSafeRegularFile(realFile)
	if err != nil {
		t.Fatalf("OpenSafeRegularFile(realFile) error: %v", err)
	}
	data, err := io.ReadAll(f)
	_ = f.Close()
	if err != nil || string(data) != "payload" {
		t.Fatalf("OpenSafeRegularFile read = (%q, %v), want payload", data, err)
	}
	for _, bad := range []string{dir, junc, filepath.Join(dir, "missing"), filepath.Join(dir, "bad\x00file")} {
		got, err := OpenSafeRegularFile(bad)
		if err == nil {
			_ = got.Close()
			t.Errorf("OpenSafeRegularFile(%q) succeeded, want error", bad)
		} else if !errors.Is(err, os.ErrInvalid) {
			t.Errorf("OpenSafeRegularFile(%q) err = %v, want os.ErrInvalid", bad, err)
		}
	}
}

func TestExclusivelyLockedFileIsRejected(t *testing.T) {
	path := writeFile(t, filepath.Join(t.TempDir(), "locked"), "payload")
	p, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		t.Fatal(err)
	}
	h, err := syscall.CreateFile(p, syscall.GENERIC_READ, 0, nil, syscall.OPEN_EXISTING, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer syscall.CloseHandle(h)

	if f, err := OpenSafeRegularFile(path); err == nil {
		_ = f.Close()
		t.Error("OpenSafeRegularFile opened a locked file")
	}
	if data, ok := ReadSafeRegularFile(path, MaxMetadataBytes); ok || data != nil {
		t.Errorf("ReadSafeRegularFile = (%q, %v), want a rejection", data, ok)
	}
	if VerifyFileDigest(path, sha256.Sum256(nil)) {
		t.Error("VerifyFileDigest accepted a locked file")
	}
}
