//go:build windows

package main

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hookutil/hookutiltest"
)

func TestProvisionDirectWindowsReparseAndLock(t *testing.T) {
	t.Run("locked preseed falls back to valid cache", func(t *testing.T) {
		f := newFastPathFixture(t)
		installed := f.writePreseed(t, f.payload)
		cached := f.writeCache(t, f.payload)

		p, err := syscall.UTF16PtrFromString(installed)
		if err != nil {
			t.Fatal(err)
		}
		// Hold an exclusive handle (share mode 0) like fetch_test.go's lock fixture.
		h, err := syscall.CreateFile(p, syscall.GENERIC_READ, 0, nil, syscall.OPEN_EXISTING, syscall.FILE_ATTRIBUTE_NORMAL, 0)
		if err != nil {
			t.Fatalf("lock preseed: %v", err)
		}
		defer syscall.CloseHandle(h)

		var stderr bytes.Buffer
		got, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &stderr)
		if !ok || got != cached {
			t.Fatalf("locked preseed = (%q, %v), want cache (%q, true)", got, ok, cached)
		}
	})

	t.Run("hooks/bin junction refused", func(t *testing.T) {
		f := newFastPathFixture(t)
		f.writePreseed(t, f.payload)
		binDir := filepath.Join(f.hooks, "bin")
		target := filepath.Join(t.TempDir(), "real-bin")
		if err := os.Rename(binDir, target); err != nil {
			t.Fatal(err)
		}
		hookutiltest.JunctionOrSkip(t, target, binDir)
		if got, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &bytes.Buffer{}); ok {
			t.Fatalf("accepted junctioned hooks/bin: %q", got)
		}
	})

	t.Run(".claude-plugin junction refused", func(t *testing.T) {
		f := newFastPathFixture(t)
		f.writePreseed(t, f.payload)
		metaDir := filepath.Join(f.root, ".claude-plugin")
		target := filepath.Join(t.TempDir(), "real-meta")
		if err := os.Rename(metaDir, target); err != nil {
			t.Fatal(err)
		}
		hookutiltest.JunctionOrSkip(t, target, metaDir)
		if got, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &bytes.Buffer{}); ok {
			t.Fatalf("accepted junctioned .claude-plugin: %q", got)
		}
	})

	for _, component := range []string{"slug", "version", "digest"} {
		t.Run("cache "+component+" junction refused", func(t *testing.T) {
			f := newFastPathFixture(t)
			cached := f.writeCache(t, f.payload)
			alias := filepath.Dir(cached)
			for _, level := range []string{"digest", "version"} {
				if component == level {
					break
				}
				alias = filepath.Dir(alias)
			}
			target := filepath.Join(t.TempDir(), "real-cache")
			if err := os.Rename(alias, target); err != nil {
				t.Fatal(err)
			}
			hookutiltest.JunctionOrSkip(t, target, alias)
			if got, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &bytes.Buffer{}); ok {
				t.Fatalf("accepted junctioned cache %s: %q", component, got)
			}
		})
	}
}

func TestFastPathWindowsHelpers(t *testing.T) {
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

	if !isSafeDir(dir) {
		t.Fatal("isSafeDir(real dir) = false, want true")
	}
	for _, bad := range []string{realFile, filepath.Join(dir, "missing"), filepath.Join(dir, "bad\x00dir"), junc} {
		if isSafeDir(bad) {
			t.Errorf("isSafeDir(%q) = true, want false", bad)
		}
	}

	f, err := openSafeRegularFile(realFile)
	if err != nil {
		t.Fatalf("openSafeRegularFile(realFile) error: %v", err)
	}
	data, err := io.ReadAll(f)
	_ = f.Close()
	if err != nil || string(data) != "payload" {
		t.Fatalf("openSafeRegularFile read = (%q, %v), want payload", data, err)
	}
	for _, bad := range []string{dir, junc, filepath.Join(dir, "missing"), filepath.Join(dir, "bad\x00file")} {
		got, err := openSafeRegularFile(bad)
		if err == nil {
			_ = got.Close()
			t.Errorf("openSafeRegularFile(%q) succeeded, want error", bad)
		} else if !errors.Is(err, os.ErrInvalid) {
			t.Errorf("openSafeRegularFile(%q) err = %v, want os.ErrInvalid", bad, err)
		}
	}
}
