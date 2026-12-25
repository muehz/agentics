package contract

import (
	"encoding/json"
	"errors"
)

// ErrEventInvalid is the handler-facing event rejection. Each handler maps
// this sentinel to its own fixed diagnostic.
var ErrEventInvalid = errors.New("contract: normalized event is invalid")

// NeutralEvent contains validated fields used by hook cores.
type NeutralEvent struct {
	Surface   string
	SessionID *string
	TurnID    *string
	Cwd       *string
	Runtime   NeutralRuntime
	Tool      NeutralTool
}

// NeutralRuntime preserves null separately from an explicitly empty root.
type NeutralRuntime struct {
	PluginRoot    *string
	DataRoot      *string
	VaultOverride *string
	LogRoot       *string
}

// NeutralTool holds the tool identity and its canonical input text.
type NeutralTool struct {
	Name *string
	// InputRaw retains number literals and unescaped HTML characters. The
	// command guardian scans this text, so rebuilding it changes behavior.
	InputRaw json.RawMessage

	// Pre-decoded immutable float64 view populated by NewEvent so guards avoid
	// re-parsing InputRaw. Zero-value NeutralTool literals built directly from
	// InputRaw leave hasDecoded false and fall back to parsing InputRaw.
	decoded    map[string]any
	decodeErr  error
	hasDecoded bool
}

// ReadInput returns a read-only decoded input map using plain encoding/json
// semantics (numbers as float64). Callers must not mutate the returned map or
// any nested maps/slices. When constructed via NewEvent, this returns the
// pre-decoded snapshot without re-parsing InputRaw.
func (t NeutralTool) ReadInput() (map[string]any, error) {
	if t.hasDecoded {
		if t.decodeErr != nil {
			return nil, t.decodeErr
		}
		return t.decoded, nil
	}
	return ParseJSONObjectFloat64(t.InputRaw)
}

// DecodeInput uses plain encoding/json semantics: numbers become float64.
// An enormous integer is valid at construction but may fail here. The caller
// controls when decoding happens; cores that ignore input never incur its cost.
// Each call returns a fresh map that callers may inspect independently.
func (t NeutralTool) DecodeInput() (map[string]any, error) {
	if t.hasDecoded {
		if t.decodeErr != nil {
			return nil, t.decodeErr
		}
		return cloneJSONMap(t.decoded), nil
	}
	return ParseJSONObjectFloat64(t.InputRaw)
}

func cloneJSONMap(m map[string]any) map[string]any {
	if m == nil {
		return nil
	}
	out := make(map[string]any, len(m))
	for k, v := range m {
		out[k] = cloneJSONValue(v)
	}
	return out
}

func cloneJSONValue(v any) any {
	switch val := v.(type) {
	case map[string]any:
		return cloneJSONMap(val)
	case []any:
		if val == nil {
			return nil
		}
		out := make([]any, len(val))
		for i, item := range val {
			out[i] = cloneJSONValue(item)
		}
		return out
	default:
		return v
	}
}
