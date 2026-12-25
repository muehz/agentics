// Package contract owns typed provider-neutral events and hook outcomes.
package contract

import (
	"bytes"
	"encoding/json"
)

// ---------------------------------------------------------------------------
// Emission
// ---------------------------------------------------------------------------

// encode renders v compact, with HTML escaping off and one trailing newline.
func encode(v any) (string, error) {
	out, err := appendCanonicalJSON(nil, v)
	if err != nil {
		return "", err
	}
	out = append(out, '\n')
	return string(out), nil
}

// jsonSpace reports whether r is JSON whitespace: the four characters a JSON
// parser may skip between tokens. No wider set is tolerated anywhere in this
// package.
func jsonSpace(r rune) bool {
	return r == ' ' || r == '\t' || r == '\r' || r == '\n'
}

// HasTrailingBytes reports whether anything but JSON whitespace follows the
// document dec has just decoded from raw, the whole input dec was built on.
// dec.InputOffset is the end of that document, so the tail is the rest of
// raw: the same bytes dec.Buffered and the unread reader would yield,
// without copying them. Decoder.More cannot answer this question — it
// reports false at a stray ']' or '}', which is trailing content.
func HasTrailingBytes(dec *json.Decoder, raw []byte) bool {
	return len(bytes.TrimFunc(raw[dec.InputOffset():], jsonSpace)) != 0
}
