package contract

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

// Outcome kinds distinguish hook decisions before provider rendering.
const (
	KindPass     = "pass"
	KindContinue = "continue"
	KindDeny     = "deny"
	KindContext  = "context"
	KindError    = "error"
)

// Keep provider spellings at the boundary. Zero is reserved for a missing result.
type outcomeKind uint8

const (
	passKind outcomeKind = iota + 1
	continueKind
	denyKind
	contextKind
	errorKind
)

// Outcome is one hook result. Only the five constructors create valid values;
// the zero value represents a handler that failed to produce an outcome.
type Outcome struct {
	kind    outcomeKind
	payload string
}

// Format preserves the two-string struct diagnostics used by guards. Apply
// the verb to each field so quoting and field labels survive the typed kind.
func (o Outcome) Format(state fmt.State, verb rune) {
	field := fmt.FormatString(state, verb)
	format := "{" + field + " " + field + "}"
	if verb == 'v' && state.Flag('#') {
		format = "contract.Outcome{kind:" + field + ", payload:" + field + "}"
	} else if verb == 'v' && state.Flag('+') {
		format = "{kind:" + field + " payload:" + field + "}"
	}
	fmt.Fprintf(state, format, o.Kind(), o.payload)
}

// Kind identifies the decision independently of its provider rendering.
// It returns an empty string for a missing or unknown kind.
func (o Outcome) Kind() string {
	switch o.kind {
	case passKind:
		return KindPass
	case continueKind:
		return KindContinue
	case denyKind:
		return KindDeny
	case contextKind:
		return KindContext
	case errorKind:
		return KindError
	default:
		return ""
	}
}

// Payload is the deny reason or the context or error message.
// Pass and continue have no payload.
func (o Outcome) Payload() string { return o.payload }

// Valid reports whether a handler produced one of the five supported outcomes.
func (o Outcome) Valid() bool {
	switch o.kind {
	case passKind, continueKind:
		return o.payload == ""
	case denyKind, contextKind, errorKind:
		return true
	default:
		return false
	}
}

// Pass reports that the hook ran and raised no objection.
func Pass() Outcome { return Outcome{kind: passKind} }

// Continue reports that the hook declined to act and the turn should proceed.
func Continue() Outcome { return Outcome{kind: continueKind} }

// Deny blocks the tool call with a reason shown to the user.
func Deny(reason string) Outcome { return newOutcome(denyKind, reason) }

// Context injects additional context into the turn.
func Context(message string) Outcome { return newOutcome(contextKind, message) }

// Error reports that the hook itself failed.
func Error(message string) Outcome { return newOutcome(errorKind, message) }

func newOutcome(kind outcomeKind, payload string) Outcome {
	if !utf8.ValidString(payload) {
		// Match encoding/json: replace each invalid byte, not each run of bytes.
		var normalized strings.Builder
		normalized.Grow(len(payload))
		for _, r := range payload {
			normalized.WriteRune(r)
		}
		payload = normalized.String()
	}
	return Outcome{kind: kind, payload: payload}
}
