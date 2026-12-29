package contract

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestOutcomeKindAssignments(t *testing.T) {
	source, err := os.ReadFile("outcome.go")
	if err != nil {
		t.Fatal(err)
	}
	// Compile each assignment alone against the real private field. The valid
	// fixture also checks that the compiler and imports work in isolation.
	for _, tc := range []struct{ name, expression, diagnostic string }{
		{"valid", "Pass().kind", ""},
		{"arbitrary_string", `"arbitrary"`, `cannot use "arbitrary" (untyped string constant) as outcomeKind value in struct literal`},
		{"foreign_severity", "high", "cannot use high (variable of uint8 type severity) as outcomeKind value in struct literal"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.WriteFile(filepath.Join(dir, "outcome.go"), source, 0600); err != nil {
				t.Fatal(err)
			}
			fixture := `package contract
type severity uint8
var high severity = 1
var _ = Outcome{kind: ` + tc.expression + "}\n"
			if err := os.WriteFile(filepath.Join(dir, "fixture.go"), []byte(fixture), 0600); err != nil {
				t.Fatal(err)
			}
			cmd := exec.Command("go", "build", "outcome.go", "fixture.go")
			cmd.Dir = dir
			cmd.Env = append(os.Environ(), "GOWORK=off")
			output, err := cmd.CombinedOutput()
			if tc.diagnostic == "" {
				if err != nil {
					t.Fatalf("valid assignment failed: %v\n%s", err, output)
				}
				return
			}
			if err == nil {
				t.Fatalf("compiler accepted %s as an outcome kind", tc.expression)
			}
			if !strings.HasSuffix(strings.TrimSpace(string(output)), "fixture.go:4:23: "+tc.diagnostic) {
				t.Fatalf("unexpected compiler failure: %v\n%s", err, output)
			}
		})
	}
}

func TestOutcomeDiagnostics(t *testing.T) {
	for _, tc := range []struct {
		value Outcome
		want  string
	}{
		{Outcome{}, "{ }"},
		{Pass(), "{pass }"},
		{Continue(), "{continue }"},
		{Deny("D"), "{deny D}"},
		{Context("C"), "{context C}"},
		{Error("E"), "{error E}"},
	} {
		if got := fmt.Sprintf("%s", tc.value); got != tc.want {
			t.Errorf("guard diagnostic = %q, want %q", got, tc.want)
		}
	}

	// Guard diagnostics rely on fmt's quoting and field labels for two string fields.
	value := Deny("line\n100%")
	for format, want := range map[string]string{
		"%v":  "{deny line\n100%}",
		"%+v": "{kind:deny payload:line\n100%}",
		"%#v": `contract.Outcome{kind:"deny", payload:"line\n100%"}`,
		"%q":  `{"deny" "line\n100%"}`,
	} {
		if got := fmt.Sprintf(format, value); got != want {
			t.Errorf("%s diagnostic = %q, want %q", format, got, want)
		}
	}
}

func TestOutcomeConstructors(t *testing.T) {
	for _, text := range []string{"", "review line 1\n\"line 2\" <>& café 🚀", strings.Repeat("x", 1100000)} {
		cases := []struct {
			value         Outcome
			kind, payload string
		}{
			{Pass(), KindPass, ""}, {Continue(), KindContinue, ""},
			{Deny(text), KindDeny, text},
			{Context(text), KindContext, text}, {Error(text), KindError, text},
		}
		for _, tc := range cases {
			if !tc.value.Valid() || tc.value.Kind() != tc.kind || tc.value.Payload() != tc.payload {
				t.Fatalf("kind %s: result does not preserve kind and payload", tc.kind)
			}
		}
	}
}

func TestInvalidOutcomes(t *testing.T) {
	var zero Outcome
	if zero.Valid() || zero.Kind() != "" || zero.Payload() != "" {
		t.Fatalf("zero outcome became a decision: %#v", zero)
	}
	for _, kind := range []outcomeKind{0, errorKind + 1, 255} {
		for _, payload := range []string{"", "unexpected"} {
			value := Outcome{kind: kind, payload: payload}
			if value.Valid() || value.Kind() != "" {
				t.Errorf("unknown kind %d became a decision: %#v", kind, value)
			}
		}
	}
	for _, kind := range []outcomeKind{passKind, continueKind} {
		value := Outcome{kind: kind, payload: "unexpected"}
		if value.Valid() {
			t.Errorf("invalid outcome accepted: %#v", value)
		}
	}
}

func TestConstructorsReplaceEachInvalidUTF8Byte(t *testing.T) {
	for _, input := range []string{"bad\xffbytes", "\xff\xfe", "a\xe2\x82z", "\xc0\xaf", "valid � café"} {
		encoded, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		var want string
		if err := json.Unmarshal(encoded, &want); err != nil {
			t.Fatal(err)
		}
		for _, build := range []func(string) Outcome{Deny, Context, Error} {
			got := build(input)
			if !got.Valid() || got.Payload() != want {
				t.Fatalf("input %q: got %q, want %q", input, got.Payload(), want)
			}
		}
	}
}
