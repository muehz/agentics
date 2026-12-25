package asciifold

import (
	"regexp"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestStringFoldsExactlyTheRunesGoFoldsIntoASCII(t *testing.T) {
	cases := map[string]string{
		"":                                "",
		"already lower":                   "already lower",
		"MiXeD Case 123":                  "mixed case 123",
		"\u017F" + "ecret=x":              "secret=x",
		"\u212A" + "elvin K":              "kelvin k",
		"caf" + "\u00e9" + " " + "\u00c9": "caf" + "\u00e9" + " " + "\u00c9", // Latin-1 letters are not ASCII letters
		"\xff\xfeAB":                      "\xff\xfeab",                      // invalid UTF-8 bytes copy through
	}
	for in, want := range cases {
		if got := String(in); got != want {
			t.Errorf("String(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestStringReturnsInputWhenUnchanged(t *testing.T) {
	in := "lower only, no folds"
	if got := String(in); got != in {
		t.Fatalf("changed a string with nothing to fold")
	}
	if n := testing.AllocsPerRun(100, func() { String(in) }); n != 0 {
		t.Fatalf("String allocated %v times on an unchanged input", n)
	}
}

// TestPrefilterSoundness is the invariant every gate in the guards rests
// on: when the folded text lacks a literal, no (?i) regexp requiring that
// literal can match the original text. Seeds are joined at run time so
// none of them is a credential-shaped literal in the source.
func TestPrefilterSoundness(t *testing.T) {
	literals := []string{"secret", "key", "sudo ", "rm -rf /", "kubectl"}
	value := " = " + strings.Repeat("x", 8)
	seeds := []string{
		"SECRET" + value, "\u017F" + "ecret" + value, "\u212A" + "EY" + value, "Kelvin K", "kubectl apply",
		"KUBECTL APPLY", "\u212A" + "ubectl apply", "sudo rm -rf /", "SUDO RM -RF /", "\u017F" + "udo ls",
		"nothing here", "s" + "\u0301" + "ecret", "\u017F", "\u212A", "\xffSECRET" + value,
	}
	for _, literal := range literals {
		re := regexp.MustCompile("(?i)" + regexp.QuoteMeta(literal))
		for _, seed := range seeds {
			if re.MatchString(seed) && !strings.Contains(String(seed), literal) {
				t.Errorf("gate %q would skip %q, which %s matches", literal, seed, re)
			}
		}
	}
}

func foldReference(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); {
		if s[i] < utf8.RuneSelf {
			c := s[i]
			if c >= 'A' && c <= 'Z' {
				c += 'a' - 'A'
			}
			b.WriteByte(c)
			i++
			continue
		}
		r, n := utf8.DecodeRuneInString(s[i:])
		switch r {
		case '\u017f':
			b.WriteByte('s')
		case '\u212a':
			b.WriteByte('k')
		default:
			b.WriteString(s[i : i+n])
		}
		i += n
	}
	return b.String()
}

func TestStringMatchesUTF8Reference(t *testing.T) {
	inputs := []string{
		"",
		"plain lowercase",
		"ALL UPPER",
		"aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789",
		"\u017f",
		"\u212a",
		"\u017f\u212aA\u017fB\u212a",
		"café naïve résumé 日本語 🚀",
		"Łódź – — → ™ ©",
		"\xc5",
		"\xe2",
		"\xe2\x84",
		"\xc5\xe2\x84\xaa",
		"\xe2\xc5\xbf",
		"\xc5\xbf\xe2\x84\xaa",
		"\xff\xc5\xbf",
		"\xe2\x84\xff",
		"prefix\xc5\xbe\xc5\xbf\xe2\x84\xa9\xe2\x84\xaa\xe2\x84\xabsuffix",
		strings.Repeat("x", 64) + "\u017f" + strings.Repeat("y", 64) + "Z" + "\u212a",
	}
	for _, in := range inputs {
		if got, want := String(in), foldReference(in); got != want {
			t.Errorf("String(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestStringZeroAllocOnLowerNonASCII(t *testing.T) {
	// Include runes that share leading UTF-8 bytes 0xC5 (with U+017F) and 0xE2 (with U+212A)
	// plus truncated sequences to prove the fast path avoids unnecessary allocations.
	in := "café naïve łódź ş – — → 日本語 \xc5\xe2\x84"
	if got := String(in); got != in {
		t.Fatalf("String(%q) = %q, want unchanged", in, got)
	}
	if n := testing.AllocsPerRun(100, func() { _ = String(in) }); n != 0 {
		t.Fatalf("String allocated %v times on lowercase UTF-8 input", n)
	}
}

func BenchmarkStringASCII(b *testing.B) {
	in := strings.Repeat("git status --short --branch /workspace/hooks/go/internal/shellwords\n", 16)
	b.SetBytes(int64(len(in)))
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		if len(String(in)) != len(in) {
			b.Fatal("unexpected length")
		}
	}
}

func BenchmarkStringLowerUTF8(b *testing.B) {
	in := strings.Repeat("echo café naïve łódź — 日本語 /workspace/docs/notes.md\n", 16)
	b.SetBytes(int64(len(in)))
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		if len(String(in)) != len(in) {
			b.Fatal("unexpected length")
		}
	}
}

func BenchmarkStringMixedUTF8(b *testing.B) {
	in := strings.Repeat("echo Café NAÏVE \u017fecret \u212aelvin 日本語 — /workspace/Docs\n", 16)
	b.SetBytes(int64(len(in)))
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		if len(String(in)) == 0 {
			b.Fatal("empty")
		}
	}
}

func BenchmarkStringFold64KiB(b *testing.B) {
	in := strings.Repeat("git commit -m 'Fix parser allocs' && echo Done\n", 1400)
	b.SetBytes(int64(len(in)))
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		if len(String(in)) != len(in) {
			b.Fatal("unexpected length")
		}
	}
}
