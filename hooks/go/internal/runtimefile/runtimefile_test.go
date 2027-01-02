package runtimefile

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hookutil/hookutiltest"
)

func TestParseManifestDigest(t *testing.T) {
	const name = "agx-windows-amd64.exe"
	sum := sha256.Sum256([]byte("payload"))
	lowerHex := hex.EncodeToString(sum[:])
	upperHex := strings.ToUpper(lowerHex)
	mixedHex := strings.ToUpper(lowerHex[:32]) + lowerHex[32:]
	otherHex := strings.Repeat("a", 64)

	cases := []struct {
		label    string
		manifest string
		wantHex  string
		ok       bool
	}{
		{"standard two-space", lowerHex + "  bin/" + name + "\n", lowerHex, true},
		{"leading spaces and tabs", " \t " + lowerHex + "\tbin/" + name + " \t\n", lowerHex, true},
		{"CRLF line ending", lowerHex + "  bin/" + name + "\r\n", lowerHex, true},
		{"uppercase hex", upperHex + "  bin/" + name + "\n", lowerHex, true},
		{"mixed case hex", mixedHex + "  bin/" + name + "\n", lowerHex, true},
		{"duplicate entry first wins", lowerHex + "  bin/" + name + "\n" + otherHex + "  bin/" + name + "\n", lowerHex, true},
		{"invalid first match fails", "not-a-hash  bin/" + name + "\n" + lowerHex + "  bin/" + name + "\n", "", false},
		{"wrong length hash", lowerHex[:63] + "  bin/" + name + "\n", "", false},
		{"non-hex character", "g" + lowerHex[1:] + "  bin/" + name + "\n", "", false},
		{"missing entry", lowerHex + "  bin/agx-windows-arm64.exe\n", "", false},
		{"case-sensitive path", lowerHex + "  bin/AGX-WINDOWS-AMD64.EXE\n", "", false},
		{"NBSP not field separator", lowerHex + "\u00a0bin/" + name + "\n", "", false},
		{"empty manifest", "", "", false},
	}
	for _, tc := range cases {
		t.Run(tc.label, func(t *testing.T) {
			gotHex, gotSum, ok := ParseManifestDigest([]byte(tc.manifest), name)
			if ok != tc.ok {
				t.Fatalf("ParseManifestDigest ok = %v, want %v (got %q)", ok, tc.ok, gotHex)
			}
			if !ok {
				return
			}
			if gotHex != tc.wantHex || gotSum != sum {
				t.Fatalf("got (%q, %x), want (%q, %x)", gotHex, gotSum, tc.wantHex, sum)
			}
		})
	}
}

func TestOpenSafeRegularFileRejectsNonRegular(t *testing.T) {
	dir := t.TempDir()
	if f, err := OpenSafeRegularFile(dir); err == nil {
		_ = f.Close()
		t.Fatal("OpenSafeRegularFile accepted a directory")
	}
	if f, err := OpenSafeRegularFile(filepath.Join(dir, "missing")); err == nil {
		_ = f.Close()
		t.Fatal("OpenSafeRegularFile accepted a missing file")
	}
	if runtime.GOOS != "windows" && os.Geteuid() != 0 {
		unreadable := filepath.Join(dir, "unreadable")
		if err := os.WriteFile(unreadable, []byte("x"), 0o000); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(unreadable, 0o600) })
		if f, err := OpenSafeRegularFile(unreadable); err == nil {
			_ = f.Close()
			t.Fatal("OpenSafeRegularFile opened an unreadable file")
		}
	}
}

func TestOpenSafeRegularFileRejectsSymlink(t *testing.T) {
	dir := t.TempDir()
	target := writeFile(t, filepath.Join(dir, "target"), "payload")
	link := filepath.Join(dir, "link")
	hookutiltest.SymlinkOrSkip(t, target, link)
	if f, err := OpenSafeRegularFile(link); err == nil {
		_ = f.Close()
		t.Fatal("OpenSafeRegularFile followed a symlink")
	}
}

func TestIsSafeDir(t *testing.T) {
	dir := t.TempDir()
	if !IsSafeDir(dir) {
		t.Fatal("IsSafeDir(real dir) = false, want true")
	}
	for _, bad := range []string{writeFile(t, filepath.Join(dir, "file"), "x"), filepath.Join(dir, "missing")} {
		if IsSafeDir(bad) {
			t.Errorf("IsSafeDir(%q) = true, want false", bad)
		}
	}
	target := filepath.Join(dir, "target")
	if err := os.Mkdir(target, 0o700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link")
	hookutiltest.SymlinkOrSkip(t, target, link)
	if IsSafeDir(link) {
		t.Error("IsSafeDir accepted a symlink to a directory")
	}
}

func TestReadSafeRegularFile(t *testing.T) {
	const content = "payload"
	dir := t.TempDir()
	path := writeFile(t, filepath.Join(dir, "file"), content)

	for _, limit := range []int64{int64(len(content)), int64(len(content)) + 1} {
		if data, ok := ReadSafeRegularFile(path, limit); !ok || string(data) != content {
			t.Errorf("limit %d: got (%q, %v), want (%q, true)", limit, data, ok, content)
		}
	}
	if data, ok := ReadSafeRegularFile(path, int64(len(content))-1); ok || data != nil {
		t.Errorf("file over the limit: got (%q, %v), want a rejection", data, ok)
	}
	for label, bad := range map[string]string{"directory": dir, "missing file": filepath.Join(dir, "missing")} {
		if data, ok := ReadSafeRegularFile(bad, MaxMetadataBytes); ok || data != nil {
			t.Errorf("%s: got (%q, %v), want a rejection", label, data, ok)
		}
	}

	t.Run("symlink", func(t *testing.T) {
		link := filepath.Join(dir, "link")
		hookutiltest.SymlinkOrSkip(t, path, link)
		if data, ok := ReadSafeRegularFile(link, MaxMetadataBytes); ok || data != nil {
			t.Errorf("got (%q, %v), want a rejection", data, ok)
		}
	})
}

func TestVerifyFileDigest(t *testing.T) {
	const content = "payload"
	dir := t.TempDir()
	path := writeFile(t, filepath.Join(dir, "file"), content)
	want := sha256.Sum256([]byte(content))

	if !VerifyFileDigest(path, want) {
		t.Error("rejected a file with the expected digest")
	}
	if VerifyFileDigest(writeFile(t, filepath.Join(dir, "tampered"), content+"x"), want) {
		t.Error("accepted a file with another digest")
	}
	// The digest of no bytes is what an ignored open or read error would compute.
	empty := sha256.Sum256(nil)
	for label, bad := range map[string]string{"directory": dir, "missing file": filepath.Join(dir, "missing")} {
		if VerifyFileDigest(bad, empty) {
			t.Errorf("accepted a %s", label)
		}
	}

	t.Run("symlink", func(t *testing.T) {
		link := filepath.Join(dir, "link")
		hookutiltest.SymlinkOrSkip(t, path, link)
		if VerifyFileDigest(link, want) {
			t.Error("followed a symlink to a file with the expected digest")
		}
	})
}

func writeFile(t *testing.T, path, content string) string {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}
