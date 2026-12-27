package flow

import (
	"bytes"
	"maps"
	"slices"
	"strings"
	"testing"
)

type flowRows struct {
	writes, logical []string
}

func loadFlowRows(body []byte) flowRows {
	var got flowRows
	rows := parseRows(bytes.Clone(body), func(r stateRow) {
		got.writes = append(got.writes, strings.Join(r, "\t"))
	})
	for _, r := range rows {
		got.logical = append(got.logical, strings.Join(r, "\t"))
	}
	return got
}

func (got flowRows) mismatch(want flowRows) string {
	if !slices.Equal(got.writes, want.writes) {
		return "physical write mismatch"
	}
	if !slices.Equal(got.logical, want.logical) {
		return "logical row mismatch"
	}
	return ""
}

func flowRowRegression() (string, string, string) {
	first := row("2026-10-14T09:00:00Z", "spec", "create", "spec.md", "ok", "draft", "spec.md", "spec go")
	short := strings.TrimSuffix(first, "\tspec go")
	last := row("2026-10-14T10:00:00Z", "spec", "approve", "spec.md", "ok", "approved", "text="+strings.Repeat("a", 64), "decompose go")
	return first, short, last
}

func TestFlowRowsAfterShortLine(t *testing.T) {
	first, short, last := flowRowRegression()
	body := []byte(strings.Join([]string{first, short, last}, "\n"))
	want := flowRows{writes: []string{first, last}, logical: []string{first, last}}
	got := loadFlowRows(body)
	if reason := got.mismatch(want); reason != "" {
		t.Fatalf("%s after short line: got %+q, want %+q", reason, got, want)
	}

	// Keep both observations but lose the logical row after the short line.
	broken := got
	broken.logical = broken.logical[:1]
	if reason := broken.mismatch(want); reason != "logical row mismatch" {
		t.Fatalf("lost trailing row: got %q, want logical row mismatch", reason)
	}
}

// Bucket first occurrences by timestamp so ties stay in file order. Unlike
// the small history fixtures, fuzz inputs can have many rows in one second.
func expectedFlowRows(body []byte) flowRows {
	var want flowRows
	groups := make(map[string][]string)
	seen := make(map[string]bool)
	for line := range strings.SplitSeq(string(body), "\n") {
		ts, _, _ := strings.Cut(line, "\t")
		if strings.HasPrefix(ts, "#") || ts == "ts" || strings.Count(line, "\t") < 8 {
			continue
		}
		want.writes = append(want.writes, line)
		if !seen[line] {
			groups[ts] = append(groups[ts], line)
			seen[line] = true
		}
	}
	for _, ts := range slices.Sorted(maps.Keys(groups)) {
		want.logical = append(want.logical, groups[ts]...)
	}
	return want
}

func FuzzFlowRows(f *testing.F) {
	first, short, last := flowRowRegression()
	done, reopen := historyTies()
	f.Add([]byte{})
	f.Add([]byte(last + "\n" + last))
	f.Add([]byte(first + "\n" + short + "\n" + last))
	f.Add([]byte(strings.Join([]string{reopen, headerRow, "#" + first, done, reopen, first}, "\n")))
	f.Fuzz(func(t *testing.T, body []byte) {
		want := expectedFlowRows(body)
		for i := range 2 {
			got := loadFlowRows(body)
			if reason := got.mismatch(want); reason != "" {
				t.Fatalf("load %d: %s: got %d writes and %d rows, want %d writes and %d rows",
					i+1, reason, len(got.writes), len(got.logical), len(want.writes), len(want.logical))
			}
		}
	})
}
