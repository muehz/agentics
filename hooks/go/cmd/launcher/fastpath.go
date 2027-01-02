package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"runtime"
	"strings"
	"unicode/utf8"

	"github.com/muehz/agentics/hooks/go/internal/runtimefile"
)

// maxJSONDepth bounds recursive validation of plugin.json.
const maxJSONDepth = 64

// provisionDirect verifies a local preseed or user-cached runtime directly in
// Go, matching the security invariants of hooks/fetch-hook.ps1 without
// spawning cmd.exe or PowerShell. On any miss, lock, digest mismatch, or
// metadata/reparse-point anomaly it returns ("", false) so provision falls back
// to run-hook.cmd --provision-only.
func provisionDirect(hooks, name string, getenv func(string) string, stderr io.Writer) (string, bool) {
	metadataDir := filepath.Join(filepath.Dir(hooks), ".claude-plugin")
	if !runtimefile.IsSafeDir(metadataDir) {
		return "", false
	}
	manifestData, ok := runtimefile.ReadSafeRegularFile(filepath.Join(hooks, "SHA256SUMS"), runtimefile.MaxMetadataBytes)
	if !ok {
		return "", false
	}
	want, wantBytes, ok := runtimefile.ParseManifestDigest(manifestData, name)
	if !ok {
		return "", false
	}
	metaData, ok := runtimefile.ReadSafeRegularFile(filepath.Join(metadataDir, "plugin.json"), runtimefile.MaxMetadataBytes)
	if !ok {
		return "", false
	}
	version, ok := parsePluginVersion(metaData)
	if !ok {
		return "", false
	}

	binDir := filepath.Join(hooks, "bin")
	installed := filepath.Join(binDir, name)
	if runtimefile.IsSafeDir(binDir) && runtimefile.VerifyFileDigest(installed, wantBytes) {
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
		if !runtimefile.IsSafeDir(dir) {
			return "", false
		}
	}
	dest := filepath.Join(dir, name)
	if runtimefile.VerifyFileDigest(dest, wantBytes) {
		if getenv("AGX_DEBUG") != "" {
			fmt.Fprintf(stderr, "run-hook resolved binary: %s\n", dest)
		}
		return dest, true
	}
	return "", false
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
