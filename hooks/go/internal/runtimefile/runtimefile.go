// Package runtimefile opens, reads and verifies the plugin's own runtime files.
// A path that is itself a link or a Windows reparse point is refused. Links in
// parent directories are not detected, so callers check those directories with
// IsSafeDir.
package runtimefile

import (
	"crypto/sha256"
	"io"
	"strings"
)

// MaxMetadataBytes bounds reads of SHA256SUMS and plugin.json.
const MaxMetadataBytes = 1 << 20

// ReadSafeRegularFile opens path without following links or Windows reparse
// points and reads up to limit bytes, failing closed if the file exceeds limit.
func ReadSafeRegularFile(path string, limit int64) ([]byte, bool) {
	f, err := OpenSafeRegularFile(path)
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

// VerifyFileDigest opens path as a regular non-reparse file (with
// FILE_SHARE_READ | FILE_SHARE_DELETE on Windows) and checks its SHA-256 digest.
func VerifyFileDigest(path string, want [sha256.Size]byte) bool {
	f, err := OpenSafeRegularFile(path)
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

// ParseManifestDigest locates the first line in SHA256SUMS whose second
// space/tab-delimited field equals "bin/" + name and validates its 64-hex
// SHA-256 digest, matching hooks/fetch-hook.ps1.
func ParseManifestDigest(data []byte, name string) (string, [sha256.Size]byte, bool) {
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
