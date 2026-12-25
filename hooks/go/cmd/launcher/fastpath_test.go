package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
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
			gotHex, gotSum, ok := parseManifestDigest([]byte(tc.manifest), name)
			if ok != tc.ok {
				t.Fatalf("parseManifestDigest ok = %v, want %v (got %q)", ok, tc.ok, gotHex)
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

func TestValidSemverMatchesRegex(t *testing.T) {
	re := regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+([-+][A-Za-z0-9-]+([.+-][A-Za-z0-9-]+)*)?$`)
	samples := []string{
		"0.0.0",
		"1.2.3",
		"1.232.1",
		"10.20.30-alpha.1",
		"1.2.3-rc.1+build.42",
		"1.2.3+20130313144700",
		"1.2.3-beta+exp.sha.5114f85",
		"1.2.3-a--b",
		"1.2.3--",
		"1.2.3-a.-b",
		"1.2.3-a+-b",
		"1.2.3-a-+b",
		"1.2.3+a-b",
		"",
		"1",
		"1.2",
		"1.2.",
		".1.2",
		"1..2",
		"1.2.3.4",
		"v1.2.3",
		"1.2.3-",
		"1.2.3+",
		"1.2.3-a.",
		"1.2.3-a+",
		"1.2.3-.a",
		"1.2.3-a..b",
		"1.2.3-a.+b",
		"1.2.3-a++b",
		"1.2.3-a/b",
		`1.2.3\..\1.2.3`,
		"../../escape",
		"1.2.3 ",
		"1.2.3-a_b",
	}
	for _, s := range samples {
		want := re.MatchString(s)
		if got := validSemver(s); got != want {
			t.Errorf("validSemver(%q) = %v, want %v", s, got, want)
		}
	}
}

func TestParsePluginVersion(t *testing.T) {
	deep := strings.Repeat(`{"a":`, maxJSONDepth+2) + `1` + strings.Repeat(`}`, maxJSONDepth+2)
	deepArr := `{"version":"1.2.3","a":` + strings.Repeat(`[`, maxJSONDepth+2) + `1` + strings.Repeat(`]`, maxJSONDepth+2) + `}`
	cases := []struct {
		label string
		input string
		want  string
		ok    bool
	}{
		{"simple", `{"name":"agentics","version":"1.2.3"}`, "1.2.3", true},
		{"nested objects arrays primitives", `{"name":"agentics","version":"1.232.1","author":{"name":"x"},"keywords":["a","b"],"enabled":true,"count":42,"extra":null}`, "1.232.1", true},
		{"escaped version", `{"version":"9.\u0039.9"}`, "9.9.9", true},
		{"escaped key", `{"ver\u0073ion":"9.9.9"}`, "9.9.9", true},
		{"recased key", `{"Version":"9.9.9"}`, "9.9.9", true},
		{"nested version ignored", `{"author":{"version":"9.9.9"},"version":"1.2.3"}`, "1.2.3", true},
		{"nested version only", `{"author":{"version":"9.9.9"}}`, "", false},
		{"sibling objects same key", `{"a":{"name":"x"},"b":{"Name":"y"},"version":"1.2.3"}`, "1.2.3", true},
		{"duplicate exact key", `{"version":"1.2.3","version":"4.5.6"}`, "", false},
		{"duplicate recased key", `{"version":"1.2.3","Version":"4.5.6"}`, "", false},
		{"duplicate nested key", `{"author":{"name":"a","Name":"b"},"version":"1.2.3"}`, "", false},
		{"duplicate non-ascii case", "{\"\u00e9\":\"a\",\"\u00c9\":\"b\",\"version\":\"1.2.3\"}", "", false},
		{"empty key", `{"":"x","version":"1.2.3"}`, "", false},
		{"dunder type key", `{"__type":"x","version":"1.2.3"}`, "", false},
		{"ps reserved key", `{"psobject":"x","version":"1.2.3"}`, "", false},
		{"nested ps reserved key", `{"author":{"PSBase":"x"},"version":"1.2.3"}`, "", false},
		{"date literal string", `{"a":"/Date(1)/","version":"1.2.3"}`, "", false},
		{"array version", `{"version":["1.2.3"]}`, "", false},
		{"number version", `{"version":1.2}`, "", false},
		{"null version", `{"version":null}`, "", false},
		{"object version", `{"version":{"a":"b"}}`, "", false},
		{"escaped traversal", `{"version":"9.9.9\u005c..\u005c9.9.9"}`, "", false},
		{"trailing garbage", `{"version":"1.2.3"} x`, "", false},
		{"trailing comma", `{"version":"1.2.3",}`, "", false},
		{"truncated value", `{"version":`, "", false},
		{"truncated object", `{"version":"1.2.3"`, "", false},
		{"bad array syntax", `{"a":[1 2],"version":"1.2.3"}`, "", false},
		{"truncated array", `{"a":[1`, "", false},
		{"root array", `[{"version":"1.2.3"}]`, "", false},
		{"invalid UTF-8", "{\"version\":\"1.2.3\xff\"}", "", false},
		{"too deep object", deep, "", false},
		{"too deep array", deepArr, "", false},
		{"empty", "", "", false},
	}
	for _, tc := range cases {
		t.Run(tc.label, func(t *testing.T) {
			got, ok := parsePluginVersion([]byte(tc.input))
			if ok != tc.ok || got != tc.want {
				t.Fatalf("parsePluginVersion(%q) = (%q, %v), want (%q, %v)", tc.input, got, ok, tc.want, tc.ok)
			}
		})
	}
}

func TestValidCacheRoot(t *testing.T) {
	cases := []struct {
		root string
		goos string
		want bool
	}{
		{`C:\Users\me\AppData\Local`, "windows", true},
		{`c:/Users/me/AppData/Local`, "windows", true},
		{`\\server\share`, "windows", true},
		{`\\server\share\sub`, "windows", true},
		{"", "windows", false},
		{`relative\path`, "windows", false},
		{`C:relative`, "windows", false},
		{`1:\bad`, "windows", false},
		{`/unix/path`, "windows", false},
		{`\\server`, "windows", false},
		{`\\server\`, "windows", false},
		{`\\server\\share`, "windows", false},
		{`\\\share`, "windows", false},
		{"C:\\bad\npath", "windows", false},
		{"C:\\bad\x00path", "windows", false},
		{"C:\\bad\xffpath", "windows", false},
		{"/tmp/cache", "linux", true},
		{"relative/cache", "linux", false},
	}
	for _, tc := range cases {
		if got := validCacheRoot(tc.root, tc.goos); got != tc.want {
			t.Errorf("validCacheRoot(%q, %q) = %v, want %v", tc.root, tc.goos, got, tc.want)
		}
	}
}

type fastPathFixture struct {
	root    string
	hooks   string
	cache   string
	name    string
	version string
	payload []byte
	digest  string
}

func newFastPathFixture(t *testing.T) *fastPathFixture {
	t.Helper()
	root := t.TempDir()
	hooks := filepath.Join(root, "hooks")
	if err := os.MkdirAll(filepath.Join(hooks, "bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, ".claude-plugin"), 0o755); err != nil {
		t.Fatal(err)
	}
	const (
		name    = "agx-windows-amd64.exe"
		version = "1.2.3"
	)
	payload := []byte("verified-runtime-bytes")
	sum := sha256.Sum256(payload)
	digest := hex.EncodeToString(sum[:])
	if err := os.WriteFile(filepath.Join(hooks, "SHA256SUMS"), []byte(fmt.Sprintf("%s  bin/%s\n", digest, name)), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, ".claude-plugin", "plugin.json"), []byte(`{"name":"agentics","version":"`+version+`"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	return &fastPathFixture{
		root:    root,
		hooks:   hooks,
		cache:   t.TempDir(),
		name:    name,
		version: version,
		payload: payload,
		digest:  digest,
	}
}

func (f *fastPathFixture) writePreseed(t *testing.T, data []byte) string {
	t.Helper()
	p := filepath.Join(f.hooks, "bin", f.name)
	if err := os.WriteFile(p, data, 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func (f *fastPathFixture) writeCache(t *testing.T, data []byte) string {
	t.Helper()
	p := filepath.Join(f.cache, "agentics", f.version, f.digest, f.name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, data, 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestProvisionDirectPreseedAndCache(t *testing.T) {
	t.Run("preseed hit with debug", func(t *testing.T) {
		f := newFastPathFixture(t)
		installed := f.writePreseed(t, f.payload)
		var stderr bytes.Buffer
		got, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache, "AGX_DEBUG": "1"}), &stderr)
		if !ok || got != installed {
			t.Fatalf("provisionDirect = (%q, %v), want (%q, true)", got, ok, installed)
		}
		wantDebug := "run-hook resolved binary: " + installed + "\n"
		if stderr.String() != wantDebug {
			t.Fatalf("stderr = %q, want %q", stderr.String(), wantDebug)
		}
	})

	t.Run("cache hit without preseed", func(t *testing.T) {
		f := newFastPathFixture(t)
		cached := f.writeCache(t, f.payload)
		var stderr bytes.Buffer
		got, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache, "AGX_DEBUG": "1"}), &stderr)
		if !ok || got != cached {
			t.Fatalf("provisionDirect = (%q, %v), want (%q, true)", got, ok, cached)
		}
		wantDebug := "run-hook resolved binary: " + cached + "\n"
		if stderr.String() != wantDebug {
			t.Fatalf("stderr = %q, want %q", stderr.String(), wantDebug)
		}
	})

	t.Run("tampered preseed falls back to valid cache", func(t *testing.T) {
		f := newFastPathFixture(t)
		f.writePreseed(t, []byte("tampered"))
		cached := f.writeCache(t, f.payload)
		var stderr bytes.Buffer
		got, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &stderr)
		if !ok || got != cached || stderr.Len() != 0 {
			t.Fatalf("provisionDirect = (%q, %v, stderr %q), want (%q, true, empty)", got, ok, stderr.String(), cached)
		}
	})

	t.Run("cold miss", func(t *testing.T) {
		f := newFastPathFixture(t)
		var stderr bytes.Buffer
		if got, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache, "AGX_DEBUG": "1"}), &stderr); ok || got != "" || stderr.Len() != 0 {
			t.Fatalf("cold miss = (%q, %v, stderr %q), want miss", got, ok, stderr.String())
		}
	})

	t.Run("tampered cache misses", func(t *testing.T) {
		f := newFastPathFixture(t)
		f.writeCache(t, []byte("tampered"))
		var stderr bytes.Buffer
		if got, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &stderr); ok || got != "" {
			t.Fatalf("tampered cache = (%q, %v), want miss", got, ok)
		}
	})

	t.Run("invalid LOCALAPPDATA misses when preseed absent", func(t *testing.T) {
		f := newFastPathFixture(t)
		if got, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": "relative"}), &bytes.Buffer{}); ok || got != "" {
			t.Fatalf("invalid LOCALAPPDATA = (%q, %v), want miss", got, ok)
		}
	})
}

func TestProvisionDirectMetadataGuards(t *testing.T) {
	t.Run("missing metadata dir", func(t *testing.T) {
		f := newFastPathFixture(t)
		f.writePreseed(t, f.payload)
		if err := os.RemoveAll(filepath.Join(f.root, ".claude-plugin")); err != nil {
			t.Fatal(err)
		}
		if _, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &bytes.Buffer{}); ok {
			t.Fatal("expected miss without .claude-plugin")
		}
	})

	t.Run("missing SHA256SUMS", func(t *testing.T) {
		f := newFastPathFixture(t)
		f.writePreseed(t, f.payload)
		if err := os.Remove(filepath.Join(f.hooks, "SHA256SUMS")); err != nil {
			t.Fatal(err)
		}
		if _, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &bytes.Buffer{}); ok {
			t.Fatal("expected miss without SHA256SUMS")
		}
	})

	t.Run("bad SHA256SUMS entry", func(t *testing.T) {
		f := newFastPathFixture(t)
		f.writePreseed(t, f.payload)
		if err := os.WriteFile(filepath.Join(f.hooks, "SHA256SUMS"), []byte("bad  bin/"+f.name+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &bytes.Buffer{}); ok {
			t.Fatal("expected miss with bad SHA256SUMS")
		}
	})

	t.Run("missing plugin.json", func(t *testing.T) {
		f := newFastPathFixture(t)
		f.writePreseed(t, f.payload)
		if err := os.Remove(filepath.Join(f.root, ".claude-plugin", "plugin.json")); err != nil {
			t.Fatal(err)
		}
		if _, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &bytes.Buffer{}); ok {
			t.Fatal("expected miss without plugin.json")
		}
	})

	t.Run("bad plugin.json version", func(t *testing.T) {
		f := newFastPathFixture(t)
		f.writePreseed(t, f.payload)
		if err := os.WriteFile(filepath.Join(f.root, ".claude-plugin", "plugin.json"), []byte(`{"version":"../../escape"}`), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &bytes.Buffer{}); ok {
			t.Fatal("expected miss with bad plugin version")
		}
	})

	t.Run("oversized metadata rejected", func(t *testing.T) {
		f := newFastPathFixture(t)
		f.writePreseed(t, f.payload)
		huge := bytes.Repeat([]byte(" "), maxMetadataBytes+10)
		if err := os.WriteFile(filepath.Join(f.hooks, "SHA256SUMS"), huge, 0o644); err != nil {
			t.Fatal(err)
		}
		if _, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &bytes.Buffer{}); ok {
			t.Fatal("expected miss with oversized SHA256SUMS")
		}
	})
}

func TestProvisionDirectRejectsSymlinks(t *testing.T) {
	t.Run("SHA256SUMS symlink", func(t *testing.T) {
		f := newFastPathFixture(t)
		f.writePreseed(t, f.payload)
		f.writeCache(t, f.payload)
		manifest := filepath.Join(f.hooks, "SHA256SUMS")
		realFile := filepath.Join(t.TempDir(), "SHA256SUMS")
		data, err := os.ReadFile(manifest)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(realFile, data, 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.Remove(manifest); err != nil {
			t.Fatal(err)
		}
		hookutiltest.SymlinkOrSkip(t, realFile, manifest)
		if _, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &bytes.Buffer{}); ok {
			t.Fatal("accepted symlinked SHA256SUMS")
		}
	})

	t.Run("plugin.json symlink", func(t *testing.T) {
		f := newFastPathFixture(t)
		f.writePreseed(t, f.payload)
		meta := filepath.Join(f.root, ".claude-plugin", "plugin.json")
		realFile := filepath.Join(t.TempDir(), "plugin.json")
		if err := os.WriteFile(realFile, []byte(`{"version":"1.2.3"}`), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.Remove(meta); err != nil {
			t.Fatal(err)
		}
		hookutiltest.SymlinkOrSkip(t, realFile, meta)
		if _, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &bytes.Buffer{}); ok {
			t.Fatal("accepted symlinked plugin.json")
		}
	})

	t.Run(".claude-plugin dir symlink", func(t *testing.T) {
		f := newFastPathFixture(t)
		f.writePreseed(t, f.payload)
		metaDir := filepath.Join(f.root, ".claude-plugin")
		target := filepath.Join(t.TempDir(), "meta")
		if err := os.Rename(metaDir, target); err != nil {
			t.Fatal(err)
		}
		hookutiltest.SymlinkOrSkip(t, target, metaDir)
		if _, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &bytes.Buffer{}); ok {
			t.Fatal("accepted symlinked .claude-plugin dir")
		}
	})

	t.Run("hooks/bin symlink skipped", func(t *testing.T) {
		f := newFastPathFixture(t)
		f.writePreseed(t, f.payload)
		binDir := filepath.Join(f.hooks, "bin")
		target := filepath.Join(t.TempDir(), "real-bin")
		if err := os.Rename(binDir, target); err != nil {
			t.Fatal(err)
		}
		hookutiltest.SymlinkOrSkip(t, target, binDir)
		if _, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &bytes.Buffer{}); ok {
			t.Fatal("accepted symlinked hooks/bin without valid cache")
		}
	})

	t.Run("preseed file symlink skipped", func(t *testing.T) {
		f := newFastPathFixture(t)
		realFile := filepath.Join(t.TempDir(), f.name)
		if err := os.WriteFile(realFile, f.payload, 0o755); err != nil {
			t.Fatal(err)
		}
		hookutiltest.SymlinkOrSkip(t, realFile, filepath.Join(f.hooks, "bin", f.name))
		if _, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &bytes.Buffer{}); ok {
			t.Fatal("accepted symlinked preseed binary")
		}
	})

	for _, component := range []string{"slug", "version", "digest", "asset"} {
		t.Run("cache "+component+" symlink", func(t *testing.T) {
			f := newFastPathFixture(t)
			cached := f.writeCache(t, f.payload)
			alias := cached
			for _, level := range []string{"asset", "digest", "version"} {
				if component == level {
					break
				}
				alias = filepath.Dir(alias)
			}
			target := filepath.Join(t.TempDir(), "target")
			if err := os.Rename(alias, target); err != nil {
				t.Fatal(err)
			}
			hookutiltest.SymlinkOrSkip(t, target, alias)
			if _, ok := provisionDirect(f.hooks, f.name, envFrom(map[string]string{"LOCALAPPDATA": f.cache}), &bytes.Buffer{}); ok {
				t.Fatalf("accepted symlinked cache %s", component)
			}
		})
	}
}

func TestOpenSafeRegularFileRejectsNonRegular(t *testing.T) {
	dir := t.TempDir()
	if f, err := openSafeRegularFile(dir); err == nil {
		_ = f.Close()
		t.Fatal("openSafeRegularFile accepted a directory")
	}
	if f, err := openSafeRegularFile(filepath.Join(dir, "missing")); err == nil {
		_ = f.Close()
		t.Fatal("openSafeRegularFile accepted a missing file")
	}
	if runtime.GOOS != "windows" && os.Geteuid() != 0 {
		unreadable := filepath.Join(dir, "unreadable")
		if err := os.WriteFile(unreadable, []byte("x"), 0o000); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(unreadable, 0o600) })
		if f, err := openSafeRegularFile(unreadable); err == nil {
			_ = f.Close()
			t.Fatal("openSafeRegularFile opened an unreadable file")
		}
	}
}
