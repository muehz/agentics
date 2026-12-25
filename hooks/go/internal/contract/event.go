package contract

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/muehz/agentics/hooks/go/internal/surface"
)

// Event is a provider-normalized event with deferred handler validation. Its
// zero value is absent, distinct from a present event with null fields.
type Event struct {
	present bool
	value   NeutralEvent
	readErr error
}

// Present reports whether the provider produced an event.
func (e Event) Present() bool { return e.present }

// Read returns the normalized fields, or the handler-facing validation error.
func (e Event) Read() (NeutralEvent, error) {
	if !e.present || e.readErr != nil {
		return NeutralEvent{}, ErrEventInvalid
	}
	return e.value, nil
}

// EventParts are the typed pieces a provider adapter decodes from a payload.
// A nil pointer is JSON null, distinct from an empty string.
type EventParts struct {
	Surface                surface.ID
	SessionID, TurnID, Cwd *string
	Runtime                NeutralRuntime
	ToolName               string
	ToolInput              map[string]any // JSON-decoded, numbers as json.Number
	// NULOnly holds payload strings that no check reads. They are walked for
	// NUL only and are not kept in the event. Each adapter fixes the position
	// of every element and keeps nil elements, so a position always names the
	// same payload field.
	NULOnly []*string
}

// NewEvent validates typed provider parts and snapshots the fields handlers
// read. Each invalid UTF-8 byte in a string field becomes U+FFFD, and each
// string is copied, so a later write through the caller's pointer does not
// reach the event. Tool.Name is never nil. Only ToolInput is encoded, because
// its canonical text is itself observable: compact, HTML escaping off, number
// literals verbatim.
//
// A NUL anywhere in the parts but Surface does not fail construction: the
// event stays present and Read returns ErrEventInvalid. A single check
// consults its skip switch before reading the event, so the switch still
// wins, while the grouped event denies even with every skip switch set.
func NewEvent(parts EventParts) (Event, error) {
	surfaceName := string(parts.Surface)
	if !utf8.ValidString(surfaceName) {
		return Event{}, errors.New("contract: event field is not valid UTF-8")
	}
	if _, ok := surface.Parse(surfaceName); !ok {
		return Event{}, fmt.Errorf("contract: invalid normalized event surface %q", surfaceName)
	}
	if parts.ToolInput == nil {
		return Event{}, errors.New("contract: normalized event tool input must be an object")
	}

	// Single-pass validation, NUL detection, canonical size estimation, and
	// immutable float64 snapshot for zero-unmarshal toolcall.Read.
	var scan inputScanState
	decoded, err := scan.snapshotMap(parts.ToolInput)
	if err != nil {
		return Event{}, err
	}
	raw, err := appendCanonicalJSON(make([]byte, 0, scan.estSize), parts.ToolInput)
	if err != nil {
		return Event{}, err
	}

	// Pack all non-nil scalar strings into one contiguous slice so nullable
	// fields do not each escape separately to the heap.
	count := 1 // ToolName is always non-nil
	scalars := [7]*string{
		parts.SessionID, parts.TurnID, parts.Cwd,
		parts.Runtime.PluginRoot, parts.Runtime.DataRoot, parts.Runtime.VaultOverride, parts.Runtime.LogRoot,
	}
	scalarNUL := strings.IndexByte(parts.ToolName, 0) >= 0
	for _, ptr := range scalars {
		if ptr != nil {
			count++
			if !scalarNUL && strings.IndexByte(*ptr, 0) >= 0 {
				scalarNUL = true
			}
		}
	}
	slots := make([]string, count)
	nextSlot := 0
	put := func(ptr *string) *string {
		if ptr == nil {
			return nil
		}
		s := *ptr
		if !utf8.ValidString(s) {
			s = string([]rune(s))
		}
		slots[nextSlot] = s
		p := &slots[nextSlot]
		nextSlot++
		return p
	}

	tool := NeutralTool{
		Name:     put(&parts.ToolName),
		InputRaw: json.RawMessage(raw),
	}
	if !scan.invalidKeyUTF8 {
		tool.hasDecoded = true
		if scan.decodeErr != nil {
			tool.decodeErr = scan.decodeErr
		} else {
			tool.decoded = decoded
		}
	}

	e := Event{present: true, value: NeutralEvent{
		Surface:   surfaceName,
		SessionID: put(parts.SessionID),
		TurnID:    put(parts.TurnID),
		Cwd:       put(parts.Cwd),
		Runtime: NeutralRuntime{
			PluginRoot:    put(parts.Runtime.PluginRoot),
			DataRoot:      put(parts.Runtime.DataRoot),
			VaultOverride: put(parts.Runtime.VaultOverride),
			LogRoot:       put(parts.Runtime.LogRoot),
		},
		Tool: tool,
	}}
	if scalarNUL || anyHoldsNUL(parts.NULOnly) || scan.hasNUL {
		e.readErr = ErrEventInvalid
	}
	return e, nil
}

// inputScanState accumulates single-pass metrics while validating and
// snapshotting parts.ToolInput.
type inputScanState struct {
	hasNUL         bool
	invalidKeyUTF8 bool
	decodeErr      error
	estSize        int
}

func (s *inputScanState) snapshotMap(m map[string]any) (map[string]any, error) {
	s.estSize += 2
	var out map[string]any
	if s.decodeErr == nil && !s.invalidKeyUTF8 {
		out = make(map[string]any, len(m))
	}
	first := true
	for k, v := range m {
		if !first {
			s.estSize++
		}
		first = false
		extra, nul, validUTF8 := scanJSONString(k)
		s.estSize += len(k) + extra + 3 // "key":
		if nul {
			s.hasNUL = true
		}
		if !validUTF8 {
			s.invalidKeyUTF8 = true
			out = nil
		}
		snap, err := s.snapshotValue(v)
		if err != nil {
			return nil, err
		}
		if out != nil && s.decodeErr == nil && !s.invalidKeyUTF8 {
			out[k] = snap
		}
	}
	if s.decodeErr != nil || s.invalidKeyUTF8 {
		return nil, nil
	}
	return out, nil
}

func (s *inputScanState) snapshotValue(value any) (any, error) {
	switch v := value.(type) {
	case nil:
		s.estSize += 4
		return nil, nil
	case bool:
		if v {
			s.estSize += 4
		} else {
			s.estSize += 5
		}
		return v, nil
	case string:
		extra, nul, validUTF8 := scanJSONString(v)
		s.estSize += len(v) + extra + 2
		if nul {
			s.hasNUL = true
		}
		if !validUTF8 {
			return string([]rune(v)), nil
		}
		return v, nil
	case json.Number:
		lit := v.String()
		if lit == "" {
			s.estSize++
			return float64(0), nil
		}
		s.estSize += len(lit)
		isFloat := strings.ContainsAny(lit, ".eE")
		f, err := strconv.ParseFloat(lit, 64)
		if isFloat {
			if err != nil || math.IsInf(f, 0) || math.IsNaN(f) {
				return nil, fmt.Errorf("contract: non-finite JSON constant: %s", lit)
			}
			return f, nil
		}
		// An integer literal has no range limit at construction and survives
		// verbatim in InputRaw, failing lazily only when decoded as float64.
		if err != nil || math.IsInf(f, 0) || math.IsNaN(f) {
			if s.decodeErr == nil {
				s.decodeErr = fmt.Errorf("json: cannot unmarshal number %s into Go value of type float64", lit)
			}
			return nil, nil
		}
		return f, nil
	case map[string]any:
		// Returning the nil map itself would box a typed nil, which readers
		// take for an object where InputRaw holds null.
		if v == nil {
			s.estSize += 4
			return nil, nil
		}
		return s.snapshotMap(v)
	case []any:
		if v == nil {
			s.estSize += 4
			return nil, nil
		}
		s.estSize += 2
		var out []any
		if s.decodeErr == nil && !s.invalidKeyUTF8 {
			out = make([]any, len(v))
		}
		for i, item := range v {
			if i > 0 {
				s.estSize++
			}
			snap, err := s.snapshotValue(item)
			if err != nil {
				return nil, err
			}
			if out != nil && s.decodeErr == nil && !s.invalidKeyUTF8 {
				out[i] = snap
			}
		}
		if s.decodeErr != nil || s.invalidKeyUTF8 {
			return nil, nil
		}
		return out, nil
	default:
		return nil, fmt.Errorf("contract: unexpected decoded JSON type %T", value)
	}
}

// scanJSONString computes in one pass the exact byte expansion needed by
// AppendJSONString, whether s contains a NUL byte, and whether s is valid UTF-8.
func scanJSONString(s string) (extra int, hasNUL bool, validUTF8 bool) {
	validUTF8 = true
	for i := 0; i < len(s); {
		b := s[i]
		if b < 0x80 {
			if b >= 0x20 && b != '"' && b != '\\' {
				i++
				continue
			}
			switch b {
			case '"', '\\', '\b', '\t', '\n', '\f', '\r':
				extra++
			default:
				if b == 0 {
					hasNUL = true
				}
				extra += 5 // \u00xx
			}
			i++
			continue
		}
		r, size := utf8.DecodeRuneInString(s[i:])
		if r == utf8.RuneError && size == 1 {
			validUTF8 = false
			extra += 2 // 1 invalid byte -> 3-byte U+FFFD
			i++
			continue
		}
		if r == '\u2028' || r == '\u2029' {
			extra += 3 // 3-byte rune -> 6-byte \u2028/\u2029
		}
		i += size
	}
	return extra, hasNUL, validUTF8
}

// anyHoldsNUL reports whether a non-nil element contains NUL.
func anyHoldsNUL(values []*string) bool {
	for _, ptr := range values {
		if ptr != nil && strings.IndexByte(*ptr, 0) >= 0 {
			return true
		}
	}
	return false
}
