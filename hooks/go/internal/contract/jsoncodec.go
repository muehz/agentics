package contract

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// ErrTrailingData is returned by ParseJSONDocument when non-whitespace bytes
// follow the root JSON value.
var ErrTrailingData = errors.New("trailing data after the JSON document")

// maxJSONDepth bounds container nesting to prevent stack overflow on hostile
// input, matching encoding/json's nesting limit.
const maxJSONDepth = 10000

// ParseJSONDocument parses a single RFC 8259 JSON document directly from raw
// without reflection or streaming buffer copies. Numbers are returned verbatim
// as json.Number. Non-whitespace bytes after the root value return
// ErrTrailingData.
func ParseJSONDocument(raw []byte) (any, error) {
	p := jsonParser{data: raw, useNumber: true}
	p.skipSpace()
	if p.pos == len(p.data) {
		return nil, io.EOF
	}
	val, err := p.parseValue(0)
	if err != nil {
		return nil, err
	}
	p.skipSpace()
	if p.pos < len(p.data) {
		return nil, ErrTrailingData
	}
	return val, nil
}

// ParseJSONObjectFloat64 parses a single RFC 8259 JSON object (or null) from
// raw with numbers decoded as float64, matching encoding/json.Unmarshal into
// map[string]any.
func ParseJSONObjectFloat64(raw []byte) (map[string]any, error) {
	p := jsonParser{data: raw, useNumber: false}
	p.skipSpace()
	if p.pos == len(p.data) {
		return nil, io.ErrUnexpectedEOF
	}
	val, err := p.parseValue(0)
	if err != nil {
		return nil, err
	}
	p.skipSpace()
	if p.pos < len(p.data) {
		return nil, ErrTrailingData
	}
	if val == nil {
		return nil, nil
	}
	obj, ok := val.(map[string]any)
	if !ok {
		return nil, errors.New("json: cannot unmarshal non-object into Go value of type map[string]interface {}")
	}
	return obj, nil
}

type jsonParser struct {
	data      []byte
	pos       int
	useNumber bool
}

func (p *jsonParser) skipSpace() {
	for p.pos < len(p.data) {
		switch p.data[p.pos] {
		case ' ', '\t', '\r', '\n':
			p.pos++
		default:
			return
		}
	}
}

func (p *jsonParser) parseValue(depth int) (any, error) {
	if p.pos >= len(p.data) {
		return nil, io.ErrUnexpectedEOF
	}
	switch p.data[p.pos] {
	case '{':
		return p.parseObject(depth)
	case '[':
		return p.parseArray(depth)
	case '"':
		return p.parseString()
	case 't':
		if err := p.parseLiteral("true"); err != nil {
			return nil, err
		}
		return true, nil
	case 'f':
		if err := p.parseLiteral("false"); err != nil {
			return nil, err
		}
		return false, nil
	case 'n':
		if err := p.parseLiteral("null"); err != nil {
			return nil, err
		}
		return nil, nil
	case '-', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9':
		return p.parseNumber()
	default:
		return nil, fmt.Errorf("invalid character %q looking for beginning of value", p.data[p.pos])
	}
}

func (p *jsonParser) parseLiteral(lit string) error {
	for i := 0; i < len(lit); i++ {
		if p.pos+i >= len(p.data) {
			return io.ErrUnexpectedEOF
		}
		if p.data[p.pos+i] != lit[i] {
			return fmt.Errorf("invalid character %q in literal %s", p.data[p.pos+i], lit)
		}
	}
	p.pos += len(lit)
	return nil
}

func (p *jsonParser) parseObject(depth int) (map[string]any, error) {
	if depth >= maxJSONDepth {
		return nil, errors.New("exceeded max depth")
	}
	p.pos++ // consume '{'
	p.skipSpace()
	if p.pos >= len(p.data) {
		return nil, io.ErrUnexpectedEOF
	}
	obj := make(map[string]any)
	if p.data[p.pos] == '}' {
		p.pos++
		return obj, nil
	}
	for {
		if p.data[p.pos] != '"' {
			return nil, fmt.Errorf("invalid character %q looking for beginning of object key string", p.data[p.pos])
		}
		key, err := p.parseString()
		if err != nil {
			return nil, err
		}
		p.skipSpace()
		if p.pos >= len(p.data) {
			return nil, io.ErrUnexpectedEOF
		}
		if p.data[p.pos] != ':' {
			return nil, fmt.Errorf("invalid character %q after object key", p.data[p.pos])
		}
		p.pos++
		p.skipSpace()
		val, err := p.parseValue(depth + 1)
		if err != nil {
			return nil, err
		}
		obj[key] = val
		p.skipSpace()
		if p.pos >= len(p.data) {
			return nil, io.ErrUnexpectedEOF
		}
		switch p.data[p.pos] {
		case ',':
			p.pos++
			p.skipSpace()
			if p.pos >= len(p.data) {
				return nil, io.ErrUnexpectedEOF
			}
		case '}':
			p.pos++
			return obj, nil
		default:
			return nil, fmt.Errorf("invalid character %q after object key:value pair", p.data[p.pos])
		}
	}
}

func (p *jsonParser) parseArray(depth int) ([]any, error) {
	if depth >= maxJSONDepth {
		return nil, errors.New("exceeded max depth")
	}
	p.pos++ // consume '['
	p.skipSpace()
	if p.pos >= len(p.data) {
		return nil, io.ErrUnexpectedEOF
	}
	if p.data[p.pos] == ']' {
		p.pos++
		return []any{}, nil
	}
	arr := make([]any, 0, 4)
	for {
		val, err := p.parseValue(depth + 1)
		if err != nil {
			return nil, err
		}
		arr = append(arr, val)
		p.skipSpace()
		if p.pos >= len(p.data) {
			return nil, io.ErrUnexpectedEOF
		}
		switch p.data[p.pos] {
		case ',':
			p.pos++
			p.skipSpace()
			if p.pos >= len(p.data) {
				return nil, io.ErrUnexpectedEOF
			}
		case ']':
			p.pos++
			return arr, nil
		default:
			return nil, fmt.Errorf("invalid character %q after array element", p.data[p.pos])
		}
	}
}

func (p *jsonParser) parseString() (string, error) {
	p.pos++ // consume opening '"'
	start := p.pos
	// Fast path: scan unescaped valid UTF-8 directly without a scratch buffer.
	for p.pos < len(p.data) {
		c := p.data[p.pos]
		if c == '"' {
			s := string(p.data[start:p.pos])
			p.pos++
			return s, nil
		}
		if c == '\\' {
			break
		}
		if c < 0x20 {
			return "", fmt.Errorf("invalid character %q in string literal", c)
		}
		if c < 0x80 {
			p.pos++
			continue
		}
		r, size := utf8.DecodeRune(p.data[p.pos:])
		if r == utf8.RuneError && size == 1 {
			break
		}
		p.pos += size
	}
	if p.pos >= len(p.data) {
		return "", io.ErrUnexpectedEOF
	}

	// Slow path: string contains escape sequences or invalid UTF-8 bytes.
	// Pre-scan to the closing quote so strings.Builder allocates once at the
	// exact upper bound and returns a zero-copy string.
	end := p.pos
	for end < len(p.data) {
		c := p.data[end]
		if c == '"' {
			break
		}
		if c == '\\' {
			end += 2
			continue
		}
		end++
	}
	var buf strings.Builder
	if end < len(p.data) {
		buf.Grow(end - start)
	} else {
		buf.Grow((p.pos - start) + 32)
	}
	buf.Write(p.data[start:p.pos])
	for p.pos < len(p.data) {
		c := p.data[p.pos]
		if c == '"' {
			p.pos++
			return buf.String(), nil
		}
		if c < 0x20 {
			return "", fmt.Errorf("invalid character %q in string literal", c)
		}
		if c == '\\' {
			p.pos++
			if p.pos >= len(p.data) {
				return "", io.ErrUnexpectedEOF
			}
			switch esc := p.data[p.pos]; esc {
			case '"', '\\', '/':
				buf.WriteByte(esc)
				p.pos++
			case 'b':
				buf.WriteByte('\b')
				p.pos++
			case 'f':
				buf.WriteByte('\f')
				p.pos++
			case 'n':
				buf.WriteByte('\n')
				p.pos++
			case 'r':
				buf.WriteByte('\r')
				p.pos++
			case 't':
				buf.WriteByte('\t')
				p.pos++
			case 'u':
				p.pos++
				r1, err := p.parseHex4()
				if err != nil {
					return "", err
				}
				if 0xD800 <= r1 && r1 <= 0xDBFF {
					if p.pos+6 <= len(p.data) && p.data[p.pos] == '\\' && p.data[p.pos+1] == 'u' {
						if r2, ok := parseHex4Slice(p.data[p.pos+2 : p.pos+6]); ok && 0xDC00 <= r2 && r2 <= 0xDFFF {
							p.pos += 6
							r1 = utf16.DecodeRune(r1, r2)
						} else {
							r1 = utf8.RuneError
						}
					} else {
						r1 = utf8.RuneError
					}
				} else if 0xDC00 <= r1 && r1 <= 0xDFFF {
					r1 = utf8.RuneError
				}
				buf.WriteRune(r1)
			default:
				return "", fmt.Errorf("invalid character %q in string escape code", esc)
			}
			continue
		}
		if c < 0x80 {
			runStart := p.pos
			p.pos++
			for p.pos < len(p.data) {
				b := p.data[p.pos]
				if b == '"' || b == '\\' || b < 0x20 || b >= 0x80 {
					break
				}
				p.pos++
			}
			buf.Write(p.data[runStart:p.pos])
			continue
		}
		r, size := utf8.DecodeRune(p.data[p.pos:])
		if r == utf8.RuneError && size == 1 {
			buf.WriteRune(utf8.RuneError)
			p.pos++
		} else {
			buf.Write(p.data[p.pos : p.pos+size])
			p.pos += size
		}
	}
	return "", io.ErrUnexpectedEOF
}

func (p *jsonParser) parseHex4() (rune, error) {
	var v rune
	for range 4 {
		if p.pos >= len(p.data) {
			return 0, io.ErrUnexpectedEOF
		}
		d, ok := hexDigit(p.data[p.pos])
		if !ok {
			return 0, fmt.Errorf("invalid character %q in \\u hexadecimal character escape", p.data[p.pos])
		}
		v = (v << 4) | d
		p.pos++
	}
	return v, nil
}

func parseHex4Slice(b []byte) (rune, bool) {
	var v rune
	for i := range 4 {
		d, ok := hexDigit(b[i])
		if !ok {
			return 0, false
		}
		v = (v << 4) | d
	}
	return v, true
}

func hexDigit(c byte) (rune, bool) {
	switch {
	case c >= '0' && c <= '9':
		return rune(c - '0'), true
	case c >= 'a' && c <= 'f':
		return rune(c-'a') + 10, true
	case c >= 'A' && c <= 'F':
		return rune(c-'A') + 10, true
	default:
		return 0, false
	}
}

func (p *jsonParser) parseNumber() (any, error) {
	start := p.pos
	if p.data[p.pos] == '-' {
		p.pos++
		if p.pos >= len(p.data) {
			return nil, io.ErrUnexpectedEOF
		}
	}
	switch c := p.data[p.pos]; {
	case c == '0':
		p.pos++
	case c >= '1' && c <= '9':
		p.pos++
		for p.pos < len(p.data) && p.data[p.pos] >= '0' && p.data[p.pos] <= '9' {
			p.pos++
		}
	default:
		return nil, fmt.Errorf("invalid character %q in numeric literal", c)
	}
	if p.pos < len(p.data) && p.data[p.pos] == '.' {
		p.pos++
		if p.pos >= len(p.data) {
			return nil, io.ErrUnexpectedEOF
		}
		if p.data[p.pos] < '0' || p.data[p.pos] > '9' {
			return nil, fmt.Errorf("invalid character %q after decimal point in numeric literal", p.data[p.pos])
		}
		p.pos++
		for p.pos < len(p.data) && p.data[p.pos] >= '0' && p.data[p.pos] <= '9' {
			p.pos++
		}
	}
	if p.pos < len(p.data) && (p.data[p.pos] == 'e' || p.data[p.pos] == 'E') {
		p.pos++
		if p.pos < len(p.data) && (p.data[p.pos] == '+' || p.data[p.pos] == '-') {
			p.pos++
		}
		if p.pos >= len(p.data) {
			return nil, io.ErrUnexpectedEOF
		}
		if p.data[p.pos] < '0' || p.data[p.pos] > '9' {
			return nil, fmt.Errorf("invalid character %q in exponent of numeric literal", p.data[p.pos])
		}
		p.pos++
		for p.pos < len(p.data) && p.data[p.pos] >= '0' && p.data[p.pos] <= '9' {
			p.pos++
		}
	}
	lit := string(p.data[start:p.pos])
	if p.useNumber {
		return json.Number(lit), nil
	}
	f, err := strconv.ParseFloat(lit, 64)
	if err != nil || math.IsInf(f, 0) || math.IsNaN(f) {
		return nil, fmt.Errorf("json: cannot unmarshal number %s into Go value of type float64", lit)
	}
	return f, nil
}

// isValidJSONNumber reports whether s is a valid RFC 8259 JSON number literal.
func isValidJSONNumber(s string) bool {
	if len(s) == 0 {
		return false
	}
	i := 0
	if s[i] == '-' {
		i++
		if i == len(s) {
			return false
		}
	}
	switch {
	case s[i] == '0':
		i++
	case s[i] >= '1' && s[i] <= '9':
		i++
		for i < len(s) && s[i] >= '0' && s[i] <= '9' {
			i++
		}
	default:
		return false
	}
	if i < len(s) && s[i] == '.' {
		i++
		if i == len(s) || s[i] < '0' || s[i] > '9' {
			return false
		}
		i++
		for i < len(s) && s[i] >= '0' && s[i] <= '9' {
			i++
		}
	}
	if i < len(s) && (s[i] == 'e' || s[i] == 'E') {
		i++
		if i < len(s) && (s[i] == '+' || s[i] == '-') {
			i++
		}
		if i == len(s) || s[i] < '0' || s[i] > '9' {
			return false
		}
		i++
		for i < len(s) && s[i] >= '0' && s[i] <= '9' {
			i++
		}
	}
	return i == len(s)
}

const hexChars = "0123456789abcdef"

// AppendJSONString appends s encoded as a canonical JSON string literal to dst,
// matching encoding/json with SetEscapeHTML(false): HTML characters (<, >, &)
// stay raw, control bytes escape (\b, \t, \n, \f, \r, \u00xx), U+2028/U+2029
// escape as \u2028/\u2029, and each invalid UTF-8 byte becomes U+FFFD.
func AppendJSONString(dst []byte, s string) []byte {
	dst = append(dst, '"')
	start := 0
	for i := 0; i < len(s); {
		b := s[i]
		if b < 0x80 {
			if b >= 0x20 && b != '"' && b != '\\' {
				i++
				continue
			}
			if start < i {
				dst = append(dst, s[start:i]...)
			}
			switch b {
			case '"':
				dst = append(dst, '\\', '"')
			case '\\':
				dst = append(dst, '\\', '\\')
			case '\b':
				dst = append(dst, '\\', 'b')
			case '\t':
				dst = append(dst, '\\', 't')
			case '\n':
				dst = append(dst, '\\', 'n')
			case '\f':
				dst = append(dst, '\\', 'f')
			case '\r':
				dst = append(dst, '\\', 'r')
			default:
				dst = append(dst, '\\', 'u', '0', '0', hexChars[b>>4], hexChars[b&0x0f])
			}
			i++
			start = i
			continue
		}
		r, size := utf8.DecodeRuneInString(s[i:])
		if r == utf8.RuneError && size == 1 {
			if start < i {
				dst = append(dst, s[start:i]...)
			}
			dst = append(dst, '\xef', '\xbf', '\xbd')
			i++
			start = i
			continue
		}
		if r == '\u2028' || r == '\u2029' {
			if start < i {
				dst = append(dst, s[start:i]...)
			}
			if r == '\u2028' {
				dst = append(dst, `\u2028`...)
			} else {
				dst = append(dst, `\u2029`...)
			}
			i += size
			start = i
			continue
		}
		i += size
	}
	if start < len(s) {
		dst = append(dst, s[start:]...)
	}
	return append(dst, '"')
}

// appendCanonicalJSON appends v encoded as compact canonical JSON (sorted
// object keys, HTML escaping off, verbatim json.Number) without reflection.
func appendCanonicalJSON(dst []byte, v any) ([]byte, error) {
	switch val := v.(type) {
	case nil:
		return append(dst, "null"...), nil
	case bool:
		if val {
			return append(dst, "true"...), nil
		}
		return append(dst, "false"...), nil
	case string:
		return AppendJSONString(dst, val), nil
	case json.Number:
		s := string(val)
		if s == "" {
			return append(dst, '0'), nil
		}
		if !isValidJSONNumber(s) {
			return nil, fmt.Errorf("json: error calling MarshalJSONTo for type *json.Number: cannot parse %q as JSON number: invalid syntax", s)
		}
		return append(dst, s...), nil
	case []any:
		if val == nil {
			return append(dst, "null"...), nil
		}
		dst = append(dst, '[')
		for i, item := range val {
			if i > 0 {
				dst = append(dst, ',')
			}
			var err error
			dst, err = appendCanonicalJSON(dst, item)
			if err != nil {
				return nil, err
			}
		}
		return append(dst, ']'), nil
	case map[string]any:
		if val == nil {
			return append(dst, "null"...), nil
		}
		dst = append(dst, '{')
		n := len(val)
		if n == 0 {
			return append(dst, '}'), nil
		}
		if n == 1 {
			for k, item := range val {
				dst = AppendJSONString(dst, k)
				dst = append(dst, ':')
				var err error
				dst, err = appendCanonicalJSON(dst, item)
				if err != nil {
					return nil, err
				}
			}
			return append(dst, '}'), nil
		}
		var stackKeys [8]string
		var keys []string
		if n <= len(stackKeys) {
			keys = stackKeys[:0]
		} else {
			keys = make([]string, 0, n)
		}
		for k := range val {
			keys = append(keys, k)
		}
		if len(keys) <= len(stackKeys) {
			for i := 1; i < len(keys); i++ {
				key := keys[i]
				j := i - 1
				for j >= 0 && keys[j] > key {
					keys[j+1] = keys[j]
					j--
				}
				keys[j+1] = key
			}
		} else {
			slices.Sort(keys)
		}
		for i, k := range keys {
			if i > 0 {
				dst = append(dst, ',')
			}
			dst = AppendJSONString(dst, k)
			dst = append(dst, ':')
			var err error
			dst, err = appendCanonicalJSON(dst, val[k])
			if err != nil {
				return nil, err
			}
		}
		return append(dst, '}'), nil
	default:
		return nil, fmt.Errorf("contract: unexpected decoded JSON type %T", v)
	}
}
