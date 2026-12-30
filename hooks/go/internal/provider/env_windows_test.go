//go:build windows

package provider

import (
	"strings"
	"testing"
	"unicode/utf16"
)

func TestGetenvFastWindowsBoundariesAndUtf16(t *testing.T) {
	// Lengths 255 (fits in 256-unit stack buffer), 256 (exact buffer size -> heap path),
	// and 257 (exceeds buffer -> heap path).
	for _, n := range []int{1, 255, 256, 257} {
		want := strings.Repeat("x", n)
		t.Setenv("AGX_VAULT", want)
		got, ok := getenvFast("AGX_VAULT")
		if !ok || got != want {
			t.Fatalf("getenvFast(len=%d) = (len=%d, %v), want len=%d", n, len(got), ok, n)
		}
	}

	// A short set value must use the stack path (1 alloc for the returned string,
	// not 2+ from allocating the fallback []uint16 slice).
	t.Setenv("AGX_VAULT", "short")
	if allocs := testing.AllocsPerRun(50, func() {
		if v, ok := getenvFast("AGX_VAULT"); !ok || v != "short" {
			t.Fatalf("unexpected %q %v", v, ok)
		}
	}); allocs > 1 {
		t.Fatalf("getenvFast(short set) allocs = %.1f, want <= 1", allocs)
	}

	// Direct utf16SliceToString boundary checks: len==256 vs 257, 0x7f vs 0x80, and surrogate pairs.
	u256 := make([]uint16, 256)
	for i := range u256 {
		u256[i] = 'a'
	}
	if got := utf16SliceToString(u256); got != strings.Repeat("a", 256) {
		t.Fatalf("utf16SliceToString(256) len=%d", len(got))
	}
	if allocs := testing.AllocsPerRun(50, func() {
		_ = utf16SliceToString(u256)
	}); allocs > 1 {
		t.Fatalf("utf16SliceToString(256 ASCII) allocs = %.1f, want <= 1", allocs)
	}
	u257 := append(u256, 'b')
	if got := utf16SliceToString(u257); got != strings.Repeat("a", 256)+"b" {
		t.Fatalf("utf16SliceToString(257) len=%d", len(got))
	}
	if got := utf16SliceToString([]uint16{0x7f}); got != "\x7f" {
		t.Fatalf("utf16SliceToString(0x7f) = %q, want \\x7f", got)
	}
	if got := utf16SliceToString([]uint16{0x80}); got != "\u0080" || len(got) != 2 {
		t.Fatalf("utf16SliceToString(0x80) = %q (len=%d), want U+0080 (2 UTF-8 bytes)", got, len(got))
	}
	rocket := utf16.Encode([]rune("🚀"))
	if got := utf16SliceToString(rocket); got != "🚀" {
		t.Fatalf("utf16SliceToString(rocket) = %q, want 🚀", got)
	}
}
