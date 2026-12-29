package contract

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"reflect"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/surface"
)

func stdlibDecodeDocument(raw []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	if HasTrailingBytes(dec, raw) {
		return nil, ErrTrailingData
	}
	return v, nil
}

func stdlibEncodeCanonical(v any) (string, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return "", err
	}
	return buf.String(), nil
}

func TestParseJSONDocumentParityWithStdlib(t *testing.T) {
	cases := []string{
		`{}`,
		`[]`,
		`null`,
		`true`,
		`false`,
		`0`,
		`-0`,
		`1234567890`,
		`-1.25e+10`,
		`1e999`,
		`1` + strings.Repeat("0", 400),
		`""`,
		`"hello world"`,
		`"<>\"\\/\b\f\n\r\t"`,
		`"\u0000\u0001\u001f\u007f"`,
		`"\u2028\u2029"`,
		`"\uD83D\uDE00"`,
		`"\uD800"`,
		`"\uDC00"`,
		`"\uD800\u0041"`,
		`"\uD800\uD83D\uDE00"`,
		"\"valid utf8: café 日本語 🚀\"",
		"\"invalid utf8: \xff\xfe\"",
		" \t\r\n{\"z\":1,\"a\":[true,false,null,{\"k\":\"v\"}]}\r\n\t ",
		`{"dup":1,"dup":2}`,
		`{"k1":1,"k2":2,"k3":3,"k4":4,"k5":5,"k6":6,"k7":7,"k8":8,"k9":9,"k10":10}`,
		// Error cases
		``,
		`   `,
		`{`,
		`[`,
		`"unterminated`,
		`"bad\escape"`,
		`"bad\u123g"`,
		`"bad\u12"`,
		"\"raw\nnewline\"",
		"\"raw\x00nul\"",
		`{"a":}`,
		`{"a":1,}`,
		`[1,]`,
		`{nope}`,
		`{"a" 1}`,
		`{"a":1 "b":2}`,
		`[1 2]`,
		`tru`,
		`txue`,
		`fals`,
		`fx`,
		`nul`,
		`nx`,
		`-`,
		`-a`,
		`1.`,
		`1.a`,
		`1e`,
		`1e+`,
		`1e+a`,
		`{"a":01}`,
		`{} {}`,
		`{"a":1} ]`,
		`{"a":1} tail`,
		`01`,
		`truefalse`,
		`{"a":` + strings.Repeat("[", 10001) + strings.Repeat("]", 10001) + `}`,
		strings.Repeat(`{"a":`, 10001) + `1` + strings.Repeat(`}`, 10001),
		strings.Repeat("[", 10000) + strings.Repeat("]", 10000),
		strings.Repeat("[", 10001) + strings.Repeat("]", 10001),
		// Truncation inside objects, arrays, and strings (fast & slow paths)
		`{"a"`,
		`{"a":1`,
		`{"a":1,`,
		`[1`,
		`[1,`,
		`"a\`,
		`"a\n`,
		`"a\u`,
		`"a\u123`,
		"\"a\\n\x1f\"",
		"\"a\\n \x7f\x80é\\n\"",
		"\"\x7f\"",
		"\"\x80\"",
		// Exact UTF-16 surrogate pair and hex digit boundaries
		`"\uD7FF\uD800\uDC00\uDBFF\uDFFF\uE000"`,
		`"\uD800\uDBFF\uD800\uE000\uDC00\uDFFF"`,
		`"\uD800\u123"`,
		`"\uD800\uDC00`,
		`"\u0099\uaaff\uAAFF"`,
		`"\u000/"`,
		`"\u000:"`,
		`"\u000@"`,
		`"\u000G"`,
		"\"\\u000`\"",
		`"\u000g"`,
		// Number digit and exponent boundaries
		`1`,
		`9`,
		`109`,
		`1.0`,
		`1.9`,
		`1.09`,
		`1e0`,
		`1e9`,
		`1e-0`,
		`1e-9`,
		`1e+0`,
		`1e+9`,
		`1e-19`,
		`1E+109`,
		`1./`,
		`1.:`,
		`1e/`,
		`1e:`,
		`1e-`,
		`1e-a`,
		// Exact 8-key (stack) and 9-key (heap) map sorting boundaries
		`{"h":1,"g":2,"f":3,"e":4,"d":5,"c":6,"b":7,"a":8}`,
		`{"i":1,"h":2,"g":3,"f":4,"e":5,"d":6,"c":7,"b":8,"a":9}`,
	}
	for _, raw := range cases {
		t.Run(raw[:min(len(raw), 32)], func(t *testing.T) {
			got, gotErr := ParseJSONDocument([]byte(raw))
			want, wantErr := stdlibDecodeDocument([]byte(raw))
			if (gotErr != nil) != (wantErr != nil) {
				t.Fatalf("input %q: err=%v, stdlib err=%v (got=%#v want=%#v)", raw, gotErr, wantErr, got, want)
			}
			if gotErr != nil {
				if errors.Is(wantErr, ErrTrailingData) != errors.Is(gotErr, ErrTrailingData) {
					t.Fatalf("input %q: trailing mismatch gotErr=%v wantErr=%v", raw, gotErr, wantErr)
				}
				if errors.Is(wantErr, io.EOF) && !errors.Is(gotErr, io.EOF) {
					t.Fatalf("input %q: gotErr=%v, want io.EOF", raw, gotErr)
				}
				if errors.Is(wantErr, io.ErrUnexpectedEOF) && !errors.Is(gotErr, io.ErrUnexpectedEOF) {
					t.Fatalf("input %q: gotErr=%v, want io.ErrUnexpectedEOF", raw, gotErr)
				}
				return
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("input %q:\ngot  = %#v\nwant = %#v", raw, got, want)
			}
		})
	}
}

func TestAppendCanonicalJSONParityWithStdlib(t *testing.T) {
	var allControls strings.Builder
	for b := range 32 {
		allControls.WriteByte(byte(b))
	}
	values := []any{
		nil,
		true,
		false,
		"",
		"plain ascii 123",
		allControls.String(),
		`<>\"/&'`,
		"line\u2028para\u2029end",
		"bad\xff\xfeutf8",
		"café 日本語 🚀",
		"\x7f",
		"\x80",
		"a\x80b",
		"\u2028",
		"a\u2028",
		"\u2029",
		"a\u2029",
		`"a`,
		json.Number(""),
		json.Number("0"),
		json.Number("-0"),
		json.Number("1"),
		json.Number("9"),
		json.Number("109"),
		json.Number("1.0"),
		json.Number("1.9"),
		json.Number("1.09"),
		json.Number("1e0"),
		json.Number("1e9"),
		json.Number("1e-0"),
		json.Number("1e-9"),
		json.Number("1e+0"),
		json.Number("1e+9"),
		json.Number("1e-19"),
		json.Number("1E+109"),
		json.Number("1.00e+2"),
		json.Number("1" + strings.Repeat("0", 400)),
		[]any{},
		[]any(nil),
		map[string]any(nil),
		map[string]any{},
		map[string]any{"only": "one"},
		map[string]any{"z": json.Number("1"), "a": "<b>&c", "m": []any{true, false, nil}},
		map[string]any{
			"h": "8", "g": "7", "f": "6", "e": "5", "d": "4", "c": "3", "b": "2", "a": "1",
		},
		map[string]any{
			"k9": "9", "k2": "2", "k7": "7", "k1": "1", "k5": "5",
			"k8": "8", "k3": "3", "k10": "10", "k4": "4", "k6": "6",
		},
	}
	for _, v := range values {
		got, err := encode(v)
		if err != nil {
			t.Fatalf("encode(%#v) err = %v", v, err)
		}
		want, err := stdlibEncodeCanonical(v)
		if err != nil {
			t.Fatalf("stdlib(%#v) err = %v", v, err)
		}
		if got != want {
			t.Fatalf("encode(%#v):\ngot  = %q\nwant = %q", v, got, want)
		}
	}

	// Invalid json.Number values must fail with the exact stdlib wording.
	for _, bad := range []json.Number{
		"abc", "+1", "01", "1.", "1./", "1.:", "1e", "1e+", "1e-", "1e/", "1e:",
		"-", "-a", "1.a", "1e+a", "1e-a", "1e1a", "1e1/", "1e1:", "1 2",
	} {
		_, gotErr := encode(bad)
		_, wantErr := stdlibEncodeCanonical(bad)
		if gotErr == nil || wantErr == nil || gotErr.Error() != wantErr.Error() {
			t.Fatalf("encode(json.Number(%q)): gotErr=%v wantErr=%v", bad, gotErr, wantErr)
		}
	}

	// Unsupported Go type must fail cleanly.
	if _, err := encode(struct{}{}); err == nil {
		t.Fatal("encode(struct{}{}) succeeded, want error")
	}
}

func TestParseJSONObjectFloat64(t *testing.T) {
	if got, err := ParseJSONObjectFloat64([]byte("null")); err != nil || got != nil {
		t.Fatalf("null: got=%#v err=%v", got, err)
	}
	if got, err := ParseJSONObjectFloat64([]byte(`{"n":1.5,"a":[2,true,null]}`)); err != nil || !reflect.DeepEqual(got, map[string]any{"n": float64(1.5), "a": []any{float64(2), true, nil}}) {
		t.Fatalf("object: got=%#v err=%v", got, err)
	}
	for _, bad := range []string{"", "{", "[1]", `"x"`, `{"a":1} {}`, `{"n":1e999}`, `{"n":` + strings.Repeat("9", 400) + `}`} {
		if _, err := ParseJSONObjectFloat64([]byte(bad)); err == nil {
			t.Fatalf("ParseJSONObjectFloat64(%q) succeeded, want error", bad)
		}
	}
}

func TestNeutralToolReadInputAndDecodeInputIsolation(t *testing.T) {
	event, err := NewEvent(EventParts{
		Surface:  surface.ClaudeCode,
		ToolName: "Bash",
		ToolInput: map[string]any{
			"command": "echo hi",
			"nested":  map[string]any{"list": []any{"a", json.Number("42"), json.Number("")}},
			"nilMap":  map[string]any(nil),
			"nilList": []any(nil),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	neutral, err := event.Read()
	if err != nil {
		t.Fatal(err)
	}
	ro, err := neutral.Tool.ReadInput()
	if err != nil {
		t.Fatal(err)
	}
	fresh, err := neutral.Tool.DecodeInput()
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(ro, fresh) {
		t.Fatalf("ReadInput=%#v != DecodeInput=%#v", ro, fresh)
	}
	// Mutating the fresh copy from DecodeInput must not affect ReadInput.
	fresh["command"] = "mutated"
	fresh["nested"].(map[string]any)["list"].([]any)[0] = "mutated"
	if ro["command"] != "echo hi" || ro["nested"].(map[string]any)["list"].([]any)[0] != "a" {
		t.Fatalf("DecodeInput mutation leaked into cached ReadInput: %#v", ro)
	}

	// Invalid UTF-8 map keys fall back cleanly to InputRaw parsing while preserving exact canonical bytes.
	badKeyEvent, err := NewEvent(EventParts{
		Surface:   surface.ClaudeCode,
		ToolName:  "Bash",
		ToolInput: map[string]any{"k\xff": "v\xfe"},
	})
	if err != nil {
		t.Fatal(err)
	}
	badNeutral, err := badKeyEvent.Read()
	if err != nil {
		t.Fatal(err)
	}
	badGot, err := badNeutral.Tool.ReadInput()
	if err != nil || badGot["k\ufffd"] != "v\ufffd" {
		t.Fatalf("invalid UTF-8 key decode = %#v, %v", badGot, err)
	}
	badFresh, err := badNeutral.Tool.DecodeInput()
	if err != nil || !reflect.DeepEqual(badFresh, badGot) {
		t.Fatalf("invalid UTF-8 key DecodeInput = %#v, %v", badFresh, err)
	}
}

// TestNeutralToolDecodedInputMatchesInputRaw requires the snapshot NewEvent
// keeps to equal what encoding/json decodes from InputRaw, down to an untyped
// nil for every null, including input whose decoding fails or falls back.
func TestNeutralToolDecodedInputMatchesInputRaw(t *testing.T) {
	nilMap, nilList := map[string]any(nil), []any(nil)
	huge := json.Number(strings.Repeat("9", 400))
	for name, toolInput := range map[string]map[string]any{
		"nil map":                   {"v": nilMap},
		"nil list":                  {"v": nilList},
		"nil map in a map":          {"v": map[string]any{"v": nilMap, "w": "x"}},
		"nil map in a list":         {"v": []any{nilMap, nilList, "x"}},
		"empty containers":          {"v": map[string]any{}, "w": []any{}},
		"nil map and invalid value": {"v": nilMap, "w": "\xff"},
		"nil map and invalid key":   {"v": nilMap, "k\xff": []any{nilMap}},
		"nested invalid key":        {"v": map[string]any{"k\xff": nilMap}, "w": []any{nilMap}},
		"nil map and huge integer":  {"v": nilMap, "w": []any{huge, nilMap}},
		"huge integer in a map":     {"v": map[string]any{"n": huge, "v": nilMap}},
	} {
		t.Run(name, func(t *testing.T) {
			event, err := NewEvent(EventParts{Surface: surface.ClaudeCode, ToolName: "Bash", ToolInput: toolInput})
			if err != nil {
				t.Fatal(err)
			}
			neutral, err := event.Read()
			if err != nil {
				t.Fatal(err)
			}
			var want map[string]any
			wantErr := json.Unmarshal(neutral.Tool.InputRaw, &want)
			for method, decode := range map[string]func() (map[string]any, error){
				"ReadInput": neutral.Tool.ReadInput, "DecodeInput": neutral.Tool.DecodeInput,
			} {
				got, err := decode()
				if (err != nil) != (wantErr != nil) {
					t.Fatalf("%s error = %v, encoding/json gives %v for %s", method, err, wantErr, neutral.Tool.InputRaw)
				}
				if err == nil && !reflect.DeepEqual(got, want) {
					t.Errorf("%s = %#v, encoding/json gives %#v for %s", method, got, want, neutral.Tool.InputRaw)
				}
			}
		})
	}
}

func FuzzJSONCodecParity(f *testing.F) {
	seeds := []string{
		`{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"echo <a> && b"}}`,
		`{"n":1.00e+2,"big":` + "1" + strings.Repeat("0", 400) + `}`,
		`{"s":"\uD83D\uDE00\uD800\u2028\u2029\b\f\n\r\t"}`,
		`{"a":[1,true,false,null,{}]}`,
		`{} {}`,
		`{"unterminated":`,
	}
	for _, s := range seeds {
		f.Add([]byte(s))
	}
	f.Fuzz(func(t *testing.T, raw []byte) {
		got, gotErr := ParseJSONDocument(raw)
		want, wantErr := stdlibDecodeDocument(raw)
		if (gotErr != nil) != (wantErr != nil) {
			t.Fatalf("decode error mismatch on %q: gotErr=%v wantErr=%v", raw, gotErr, wantErr)
		}
		if gotErr != nil {
			if errors.Is(wantErr, ErrTrailingData) != errors.Is(gotErr, ErrTrailingData) {
				t.Fatalf("trailing mismatch on %q: gotErr=%v wantErr=%v", raw, gotErr, wantErr)
			}
			return
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("decode value mismatch on %q:\ngot  = %#v\nwant = %#v", raw, got, want)
		}
		gotEnc, err1 := encode(got)
		wantEnc, err2 := stdlibEncodeCanonical(want)
		if (err1 != nil) != (err2 != nil) || gotEnc != wantEnc {
			t.Fatalf("encode mismatch on %q: got=(%q,%v) want=(%q,%v)", raw, gotEnc, err1, wantEnc, err2)
		}
	})
}
