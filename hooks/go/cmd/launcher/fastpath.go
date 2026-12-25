package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"runtime"
	"strings"
	"unicode/utf8"
)

const (
	// maxMetadataBytes bounds SHA256SUMS and plugin.json reads on the fast path.
	maxMetadataBytes = 1 << 20
	// maxJSONDepth bounds recursive validation of plugin.json.
	maxJSONDepth = 64
)

// provisionDirect verifies a local preseed or user-cached runtime directly in
// Go, matching the security invariants of hooks/fetch-hook.ps1 without
// spawning cmd.exe or PowerShell. On any miss, lock, digest mismatch, or
// metadata/reparse-point anomaly it returns ("", false) so provision falls back
// to run-hook.cmd --provision-only.
func provisionDirect(hooks, name string, getenv func(string) string, stderr io.Writer) (string, bool) {
	metadataDir := filepath.Join(filepath.Dir(hooks), ".claude-plugin")
	if !isSafeDir(metadataDir) {
		return "", false
	}
	manifestData, ok := readSafeRegularFile(filepath.Join(hooks, "SHA256SUMS"), maxMetadataBytes)
	if !ok {
		return "", false
	}
	want, wantBytes, ok := parseManifestDigest(manifestData, name)
	if !ok {
		return "", false
	}
	metaData, ok := readSafeRegularFile(filepath.Join(metadataDir, "plugin.json"), maxMetadataBytes)
	if !ok {
		return "", false
	}
	version, ok := parsePluginVersion(metaData)
	if !ok {
		return "", false
	}

	binDir := filepath.Join(hooks, "bin")
	installed := filepath.Join(binDir, name)
	if isSafeDir(binDir) && verifyFileDigest(installed, wantBytes) {
		if getenv("AGX_DEBUG") != "" {
			fmt.Fprintf(stderr, "run-hook resolved binary: %s\n", installed)
		}
		return installed, true
	}

	cacheRoot := getenv("LOCALAPPDATA")
	if !validCacheRoot(cacheRoot, runtime.GOOS) {
		return "", false
	}
	dir := cacheRoot
	for _, component := range []string{"agentics", version, want} {
		dir = filepath.Join(dir, component)
		if !isSafeDir(dir) {
			return "", false
		}
	}
	dest := filepath.Join(dir, name)
	if verifyFileDigest(dest, wantBytes) {
		if getenv("AGX_DEBUG") != "" {
			fmt.Fprintf(stderr, "run-hook resolved binary: %s\n", dest)
		}
		return dest, true
	}
	return "", false
}

// readSafeRegularFile opens path without following links or Windows reparse
// points and reads up to limit bytes, failing closed if the file exceeds limit.
func readSafeRegularFile(path string, limit int64) ([]byte, bool) {
	f, err := openSafeRegularFile(path)
	if err != nil {
		return nil, false
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, false
	}
	return data, true
}

// verifyFileDigest opens path as a regular non-reparse file (with
// FILE_SHARE_READ | FILE_SHARE_DELETE on Windows) and checks its SHA-256 digest.
func verifyFileDigest(path string, want [sha256.Size]byte) bool {
	f, err := openSafeRegularFile(path)
	if err != nil {
		return false
	}
	defer f.Close()
	h := sha256.New()
	var buf [64 * 1024]byte
	if _, err := io.CopyBuffer(h, f, buf[:]); err != nil {
		return false
	}
	var got [sha256.Size]byte
	h.Sum(got[:0])
	return got == want
}

// parseManifestDigest locates the first line in SHA256SUMS whose second
// space/tab-delimited field equals "bin/" + name and validates its 64-hex
// SHA-256 digest, matching hooks/fetch-hook.ps1.
func parseManifestDigest(data []byte, name string) (string, [sha256.Size]byte, bool) {
	var zero [sha256.Size]byte
	target := "bin/" + name
	for _, raw := range strings.Split(string(data), "\n") {
		line := strings.TrimSuffix(raw, "\r")
		fields := strings.FieldsFunc(line, func(r rune) bool { return r == ' ' || r == '\t' })
		if len(fields) >= 2 && fields[1] == target {
			return decodeHexSHA256(fields[0])
		}
	}
	return "", zero, false
}

func decodeHexSHA256(s string) (string, [sha256.Size]byte, bool) {
	var sum [sha256.Size]byte
	if len(s) != sha256.Size*2 {
		return "", sum, false
	}
	var lower [sha256.Size * 2]byte
	for i := range sha256.Size {
		hi, ok1 := hexNibble(s[2*i])
		lo, ok2 := hexNibble(s[2*i+1])
		if !ok1 || !ok2 {
			return "", sum, false
		}
		sum[i] = hi<<4 | lo
		lower[2*i] = lowerHexDigit(hi)
		lower[2*i+1] = lowerHexDigit(lo)
	}
	return string(lower[:]), sum, true
}

func hexNibble(c byte) (byte, bool) {
	switch {
	case c >= '0' && c <= '9':
		return c - '0', true
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10, true
	case c >= 'A' && c <= 'F':
		return c - 'A' + 10, true
	default:
		return 0, false
	}
}

func lowerHexDigit(n byte) byte {
	if n < 10 {
		return '0' + n
	}
	return 'a' + n - 10
}

// parsePluginVersion parses the top-level "version" string from plugin.json
// and validates its semver syntax. Any case-insensitive duplicate key,
// PowerShell-reserved property name, non-string version, trailing token, or
// malformed JSON causes a miss so hooks/fetch-hook.ps1 decides.
func parsePluginVersion(data []byte) (string, bool) {
	if !utf8.Valid(data) {
		return "", false
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	tok, err := dec.Token()
	if err != nil || tok != json.Delim('{') {
		return "", false
	}
	version, ok := readPluginObject(dec, true, 1)
	if !ok {
		return "", false
	}
	if _, err := dec.Token(); err != io.EOF {
		return "", false
	}
	if !validSemver(version) {
		return "", false
	}
	return version, true
}

func readPluginObject(dec *json.Decoder, root bool, depth int) (string, bool) {
	if depth > maxJSONDepth {
		return "", false
	}
	seen := make(map[string]struct{})
	var version string
	for dec.More() {
		tok, err := dec.Token()
		if err != nil {
			return "", false
		}
		key, ok := tok.(string)
		if !ok {
			return "", false
		}
		upper := strings.ToUpper(key)
		// PowerShell reserves empty, __type, and ps* property names on objects.
		if upper == "" || upper == "__TYPE" || strings.HasPrefix(upper, "PS") {
			return "", false
		}
		if _, dup := seen[upper]; dup {
			return "", false
		}
		seen[upper] = struct{}{}

		val, err := dec.Token()
		if err != nil {
			return "", false
		}
		if root && upper == "VERSION" {
			s, ok := val.(string)
			if !ok {
				return "", false
			}
			version = s
			continue
		}
		if !validateJSONValue(dec, val, depth) {
			return "", false
		}
	}
	tok, err := dec.Token()
	if err != nil || tok != json.Delim('}') {
		return "", false
	}
	return version, true
}

func validateJSONValue(dec *json.Decoder, val json.Token, depth int) bool {
	switch v := val.(type) {
	case json.Delim:
		if v == '{' {
			_, ok := readPluginObject(dec, false, depth+1)
			return ok
		}
		return skipPluginArray(dec, depth+1)
	case string:
		// Windows PowerShell's ConvertFrom-Json interprets /Date(...)/ strings specially.
		return !strings.Contains(v, "/Date(")
	default:
		return true
	}
}

func skipPluginArray(dec *json.Decoder, depth int) bool {
	if depth > maxJSONDepth {
		return false
	}
	for dec.More() {
		val, err := dec.Token()
		if err != nil || !validateJSONValue(dec, val, depth) {
			return false
		}
	}
	tok, err := dec.Token()
	return err == nil && tok == json.Delim(']')
}

// validSemver reports whether s matches
// ^[0-9]+\.[0-9]+\.[0-9]+([-+][A-Za-z0-9-]+([.+-][A-Za-z0-9-]+)*)?$.
func validSemver(s string) bool {
	i := 0
	for part := range 3 {
		if part > 0 {
			if i >= len(s) || s[i] != '.' {
				return false
			}
			i++
		}
		start := i
		for i < len(s) && s[i] >= '0' && s[i] <= '9' {
			i++
		}
		if i == start {
			return false
		}
	}
	if i == len(s) {
		return true
	}
	if s[i] != '-' && s[i] != '+' {
		return false
	}
	i++
	for {
		start := i
		for i < len(s) && isSemverIdentByte(s[i]) {
			i++
		}
		if i == start {
			return false
		}
		if i == len(s) {
			return true
		}
		if s[i] != '.' && s[i] != '+' {
			return false
		}
		i++
	}
}

func isSemverIdentByte(c byte) bool {
	return (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '-'
}

// validCacheRoot reports whether cacheRoot is an acceptable LOCALAPPDATA root.
// On Windows it requires an absolute drive or UNC path matching
// ^([A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+), matching hooks/fetch-hook.ps1.
func validCacheRoot(cacheRoot, goos string) bool {
	if cacheRoot == "" || !utf8.ValidString(cacheRoot) || strings.ContainsAny(cacheRoot, "\x00\r\n") {
		return false
	}
	if goos != "windows" {
		return strings.HasPrefix(cacheRoot, "/")
	}
	if len(cacheRoot) >= 3 && isASCIIAlpha(cacheRoot[0]) && cacheRoot[1] == ':' && (cacheRoot[2] == '\\' || cacheRoot[2] == '/') {
		return true
	}
	if strings.HasPrefix(cacheRoot, `\\`) {
		server, rest, ok := strings.Cut(cacheRoot[2:], `\`)
		return ok && len(server) > 0 && len(rest) > 0 && rest[0] != '\\'
	}
	return false
}

func isASCIIAlpha(c byte) bool {
	letter := c | 0x20
	return letter >= 'a' && letter <= 'z'
}
