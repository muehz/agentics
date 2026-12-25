package flow

import (
	"fmt"
	"regexp"
	"strings"
	"sync"
)

const (
	phases      = "intent spec decompose execute gate"
	events      = "create challenge approve revoke diverge verify revert demote block unblock pivot waive branch release change skip na enter bind pause done review escape order commit drop note"
	statuses    = "ok failed blocked pending declined cancelled"
	reviewKinds = "plan packet quality integration spec"
	escapeKinds = "plan packet quality integration"
	commitKinds = "fix triage user housekeeping"
	noteTargets = "slices slice-S<n> lane-S<n> coverage policy"

	noCommitShape = "no-commit exit=<n> cmd=<command> out=<excerpt>"
	// A no-commit cell quotes a command and its output, so it is bounded to keep the row readable.
	noCommitLimit = 500
)

var (
	evidenceTimestamp = sync.OnceValue(func() *regexp.Regexp {
		return regexp.MustCompile(`^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$`)
	})
	noteSliceTarget = sync.OnceValue(func() *regexp.Regexp { return regexp.MustCompile(`^slice-S[1-9][0-9]*$`) })
	noteLaneTarget  = sync.OnceValue(func() *regexp.Regexp { return regexp.MustCompile(`^lane-S[1-9][0-9]*$`) })
	evidenceIssue   = sync.OnceValue(func() *regexp.Regexp {
		return regexp.MustCompile(`^([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)?#[1-9][0-9]*$`)
	})

	cellWhitespace = strings.NewReplacer("\t", " ", "\r", " ", "\n", " ")
)

func isEvidencePair(s string) bool {
	eq := strings.IndexByte(s, '=')
	if eq <= 0 || eq == len(s)-1 {
		return false
	}
	for i := 0; i < eq; i++ {
		c := s[i]
		if !(c >= 'a' && c <= 'z' || c == '-') {
			return false
		}
	}
	return strings.IndexByte(s[eq+1:], ' ') < 0
}

func isPositiveInt(s string) bool {
	if len(s) == 0 || s[0] < '1' || s[0] > '9' {
		return false
	}
	for i := 1; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func isNonZeroExit(s string) bool {
	if strings.HasPrefix(s, "-") {
		s = s[1:]
	}
	return isPositiveInt(s)
}

func isCommitID(s string) bool {
	if len(s) < 7 || len(s) > 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

func isEvidenceWord(s string) bool {
	if len(s) == 0 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
			return false
		}
	}
	return true
}

func isEvidenceSlices(s string) bool {
	if s == "" {
		return false
	}
	for part := range strings.SplitSeq(s, ",") {
		if len(part) < 2 || part[0] != 'S' || !isPositiveInt(part[1:]) {
			return false
		}
	}
	return true
}

type cellError struct{ field, value, reason string }

// Error describes the invalid cell and why it was rejected.
func (e *cellError) Error() string {
	return fmt.Sprintf("flow: invalid %s: '%s' -- %s", e.field, e.value, e.reason)
}

// ExitCode is the flow invalid-cell status, independent of hook deny codes.
func (e *cellError) ExitCode() int { return 2 }

func invalidCell(field, value, reason string) error {
	return &cellError{field, value, reason}
}

func inSet(value, set string) bool {
	for item := range strings.SplitSeq(set, " ") {
		if value == item {
			return true
		}
	}
	return false
}

func stripCell(value string) string {
	value = cellWhitespace.Replace(value)
	return strings.Trim(value, " \t\n\v\f\r")
}

func cleanCell(value string) string {
	value = stripCell(value)
	if value != "" && strings.ContainsRune("=+-@'", rune(value[0])) {
		return "'" + value
	}
	return value
}

func sessionCell(value string) string {
	if value = cleanCell(value); value == "" {
		return "-"
	}
	return value
}

// validateCells returns pre-guard values so callers can resolve auto evidence
// before applying the spreadsheet guard to the stored cells.
func validateCells(values [7]string) ([7]string, error) {
	for i := range values {
		values[i] = stripCell(values[i])
	}
	checks := []struct {
		index              int
		field, set, reason string
	}{
		{0, "phase", phases, "expected one of: " + phases},
		{1, "event", events, "expected one of: " + events},
		{2, "target", "", "a target is required"},
		{3, "status", statuses, "expected one of: " + statuses},
		{4, "why", "", "a one-line reason is required"},
		{5, "evidence", "", "evidence is required; write none when there is nothing to point at"},
		{6, "next", "", "next is required on every row"},
	}
	for _, check := range checks {
		value := values[check.index]
		if (check.set != "" && !inSet(value, check.set)) || (check.set == "" && value == "") {
			return values, invalidCell(check.field, value, check.reason)
		}
	}
	token, _, _ := strings.Cut(values[6], " ")
	if !inSet(token, phases+" done") {
		return values, invalidCell("next", values[6], "the first word must be a phase name or done")
	}
	return values, validateEvidence(values[1], values[2], values[3], values[5])
}
