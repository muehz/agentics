//go:build windows

package scriptsnap

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hookutil/hookutiltest"
)

func TestStripNamespaceWindows(t *testing.T) {
	cases := []struct {
		in, want string
	}{
		{`\\?\UNC\server\share\dir\a.sh`, `\\server\share\dir\a.sh`},
		{`\\?\C:\dir\a.sh`, `C:\dir\a.sh`},
		{`C:\plain\a.sh`, `C:\plain\a.sh`},
	}
	for _, tc := range cases {
		if got := stripNamespace(tc.in); got != tc.want {
			t.Errorf("stripNamespace(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestFinalPathByHandleWindows(t *testing.T) {
	if _, err := finalPathByHandle(syscall.InvalidHandle); err == nil {
		t.Fatal("finalPathByHandle(InvalidHandle) succeeded, want error")
	}

	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "plain.sh")
	if err := os.WriteFile(file, []byte("echo ok\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	got, ok, err := handlePath(f)
	if err != nil || !ok || !strings.EqualFold(got, file) {
		_ = f.Close()
		t.Fatalf("handlePath(open) = (%q, %v, %v), want %q", got, ok, err, file)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := handlePath(f); err == nil || ok {
		t.Fatalf("handlePath(closed) = (%v, %v), want error", ok, err)
	}

	// Build an extended-length path > 512 UTF-16 units so finalPathByHandle
	// exercises the dynamic buffer growth branch (int(n) >= len(buf)).
	longDir := `\\?\` + dir
	seg := strings.Repeat("d", 60)
	for len(longDir) < 540 {
		longDir = longDir + `\` + seg
		if err := os.Mkdir(longDir, 0o700); err != nil {
			t.Fatalf("mkdir extended path: %v", err)
		}
	}
	longFile := longDir + `\leaf.sh`
	t.Cleanup(func() {
		_ = os.Remove(longFile)
		for cur := longDir; len(cur) > len(`\\?\`+dir); cur = cur[:strings.LastIndex(cur, `\`)] {
			_ = os.Remove(cur)
		}
	})
	if err := os.WriteFile(longFile, []byte("echo long\n"), 0o600); err != nil {
		t.Fatalf("write extended file: %v", err)
	}
	lf, err := os.Open(longFile)
	if err != nil {
		t.Fatalf("open extended file: %v", err)
	}
	defer lf.Close()
	resolved, err := finalPathByHandle(syscall.Handle(lf.Fd()))
	if err != nil {
		t.Fatalf("finalPathByHandle(long) error: %v", err)
	}
	wantSuffix := `\` + seg + `\leaf.sh`
	if !strings.HasSuffix(resolved, wantSuffix) || len(resolved) <= 512 {
		t.Fatalf("finalPathByHandle(long) = %q (len=%d), want len>512 suffix %q", resolved, len(resolved), wantSuffix)
	}
}

func TestResolveExistingWindowsFastPathAndJunctions(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	// Exact on-disk mixed-case filename: the Windows kernel handle fast path
	// returns canonical on-disk case, whereas resolveByHand preserves caller case.
	realFile := filepath.Join(dir, "MixedCase.sh")
	if err := os.WriteFile(realFile, []byte("echo ok\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	wrongCase := filepath.Join(dir, "MIXEDCASE.SH")
	got, ok := resolveExisting(wrongCase)
	if !ok {
		t.Fatal("resolveExisting(wrongCase) returned ok=false")
	}
	if filepath.Base(got) != "MixedCase.sh" {
		t.Fatalf("resolveExisting(%q) base = %q, want canonical %q", wrongCase, filepath.Base(got), "MixedCase.sh")
	}

	// Missing leaf under an NTFS junction resolves through the junction.
	target := filepath.Join(dir, "real-dir")
	if err := os.Mkdir(target, 0o700); err != nil {
		t.Fatal(err)
	}
	junc := filepath.Join(dir, "junc-dir")
	hookutiltest.JunctionOrSkip(t, target, junc)
	missingUnderJunc := filepath.Join(junc, "future.sh")
	gotJunc, ok := resolveExisting(missingUnderJunc)
	if !ok || !strings.EqualFold(gotJunc, filepath.Join(target, "future.sh")) {
		t.Fatalf("resolveExisting(missing under junction) = (%q, %v), want %q", gotJunc, ok, filepath.Join(target, "future.sh"))
	}

	// NUL byte triggers UTF16PtrFromString error and falls back cleanly.
	if _, ok := resolveExisting(filepath.Join(dir, "bad\x00name")); !ok {
		t.Fatal("resolveExisting(NUL fallback) returned ok=false")
	}
}
