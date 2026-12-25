// Package asciifold lowers exactly the runes Go's (?i) folds into ASCII
// letters: A-Z, U+017F (LATIN SMALL LETTER LONG S) and U+212A (KELVIN SIGN).
// Contains on the folded text is therefore false only when a case-insensitive
// regexp requiring that literal cannot match -- the invariant every guard
// prefilter needs.
package asciifold

// String returns s with ASCII A-Z lowered and the two non-ASCII runes that
// fold into ASCII letters replaced by their ASCII fold. Every other byte is
// copied unchanged, invalid UTF-8 included. It returns s itself when no
// byte changes.
func String(s string) string {
	// UTF-8 is self-synchronizing: U+017F (0xC5 0xBF) and U+212A (0xE2 0x84 0xAA)
	// cannot appear inside any other rune's encoding, so matching their exact byte
	// sequences keeps lowercase UTF-8 zero-alloc while preserving invalid UTF-8.
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'A' && c <= 'Z') ||
			(c == 0xC5 && i+1 < len(s) && s[i+1] == 0xBF) ||
			(c == 0xE2 && i+2 < len(s) && s[i+1] == 0x84 && s[i+2] == 0xAA) {
			return fold(s, i)
		}
	}
	return s
}

func fold(s string, start int) string {
	out := make([]byte, 0, len(s))
	runStart := 0
	for i := start; i < len(s); {
		c := s[i]
		if c >= 'A' && c <= 'Z' {
			out = append(out, s[runStart:i]...)
			out = append(out, c+('a'-'A'))
			i++
			runStart = i
		} else if c == 0xC5 && i+1 < len(s) && s[i+1] == 0xBF {
			out = append(out, s[runStart:i]...)
			out = append(out, 's')
			i += 2
			runStart = i
		} else if c == 0xE2 && i+2 < len(s) && s[i+1] == 0x84 && s[i+2] == 0xAA {
			out = append(out, s[runStart:i]...)
			out = append(out, 'k')
			i += 3
			runStart = i
		} else {
			i++
		}
	}
	out = append(out, s[runStart:]...)
	return string(out)
}
