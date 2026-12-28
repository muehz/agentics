package shellwords

import (
	"slices"
	"strings"
	"testing"
)

func TestScannerWorkPasses(t *testing.T) {
	for _, tc := range []struct {
		name, text string
		joined     []string
		want       []textHit
	}{
		{"empty", "", nil, nil},
		{"blank", "\n \n", nil, nil},
		{"clean", "echo ok", nil, nil},
		{"terminal", "\\", []string{""}, nil},
		{"joined", "ok\necho ${PA\\\nT\\\nH:=x}\ne\\\nnd", []string{"echo ${PATH:=x}", "end"}, []textHit{{constructPinnedAssignment, 2}}},
		{"multiline", "((\nPATH=1))\n[[\na[$(true)]]", nil, []textHit{{constructPinnedAssignment, 1}, {constructArithmeticSubstitution, 3}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ordinary := scanTextConstructs(tc.text)
			var w scannerWork
			got := scanTextConstructsWithWork(tc.text, &w)
			if !slices.Equal(got, ordinary) || !slices.Equal(got, tc.want) {
				t.Fatalf("ordinary=%v observed=%v want=%v", ordinary, got, tc.want)
			}
			lines := strings.Split(tc.text, "\n")
			var count, size int
			for _, line := range lines {
				if line != "" {
					count++
					size += len(line)
				}
			}
			var continued, reread int
			if len(tc.joined) > 0 {
				continued, reread = len(lines), len(tc.text)
			}
			joinedBytes := len(strings.Join(tc.joined, ""))
			if w.physicalLines != len(lines) || w.physicalBytes != len(tc.text) ||
				w.continuationLines != continued || w.continuationBytes != reread ||
				w.joinedScans != len(tc.joined) || w.joinedBytes != joinedBytes ||
				w.lineScans != count+len(tc.joined) || w.lineBytes != size+joinedBytes {
				t.Fatalf("wrong traversal counts: %+v", w)
			}
		})
	}
}

func TestScannerWorkInnerSearches(t *testing.T) {
	var w scannerWork
	var c hitCollector
	scanMultiLineSpan("((1))((2))", "((", "))", true, &c, &w)
	// Each span searches for two delimiters and a newline. The searches
	// receive overlapping suffixes but stop at the first matching delimiter.
	if len(c.hits) != 0 || w.innerVisits != 2 || w.searches != 6 ||
		w.submittedBytes != 10+8+1+5+3+1 || w.visitedBytes != 2*(2+3+1) {
		t.Fatalf("wrong inner span work: %+v hits=%v", w, c.hits)
	}
	var compact, spaced scannerWork
	scanFuncDefParensWithWork("report()", 1, &c, &compact)
	scanFuncDefParensWithWork("report(  )", 1, &c, &spaced)
	if spaced.innerVisits-compact.innerVisits != 2 || spaced.visitedBytes-compact.visitedBytes != 2 {
		t.Fatalf("inner whitespace visits: compact=%+v spaced=%+v", compact, spaced)
	}
}

func TestScannerWorkStable(t *testing.T) {
	for _, f := range budgetFixtures() {
		var hits []textHit
		ordinary := testing.AllocsPerRun(budgetRepetitions, func() {
			hits = scanTextConstructs(f.text)
		})
		var want scannerWork
		got := scanTextConstructsWithWork(f.text, &want)
		if len(hits) != 0 || !slices.Equal(got, hits) || want.physicalBytes != f.actual ||
			want.lineBytes != f.actual-strings.Count(f.text, "\n") || want.visitedBytes < f.actual {
			t.Fatalf("%s/%d: unexpected scan: %+v hits=%v ordinary=%v", f.family, f.nominal, want, got, hits)
		}
		observed := testing.AllocsPerRun(budgetRepetitions, func() {
			var w scannerWork
			if got := scanTextConstructsWithWork(f.text, &w); !slices.Equal(got, hits) || w != want {
				t.Fatalf("%s/%d: got %+v hits=%v, want %+v", f.family, f.nominal, w, got, want)
			}
		})
		if observed != ordinary {
			t.Fatalf("%s/%d: ordinary=%v observed=%v allocations, want parity", f.family, f.nominal, ordinary, observed)
		}
		t.Logf("%s/%d: ordinary=%v observed=%v work=%+v", f.family, f.nominal, ordinary, observed, want)
	}
}

func TestScannerWorkDetectsResubmission(t *testing.T) {
	const line = "report(  )"
	measure := func(repeat bool) (scannerWork, float64) {
		var work scannerWork
		allocs := testing.AllocsPerRun(budgetRepetitions, func() {
			work = scannerWork{}
			var c hitCollector
			scanLineInto(line, 1, &c, &work)
			if repeat {
				scanLineInto(line, 1, &c, &work)
			}
			if len(c.hits) != 0 {
				t.Fatal("resubmission changed the clean decision")
			}
		})
		return work, allocs
	}

	once, normal := measure(false)
	twice, repeated := measure(true)
	if normal != 0 || repeated != normal {
		t.Fatalf("allocations: single=%v repeated=%v, want zero for both", normal, repeated)
	}
	if twice.lineScans-once.lineScans != 1 || twice.lineBytes-once.lineBytes != len(line) ||
		twice.innerVisits <= once.innerVisits || twice.visitedBytes <= once.visitedBytes ||
		twice.submittedBytes <= once.submittedBytes {
		t.Fatalf("resubmitted line went uncounted: single=%+v repeated=%+v", once, twice)
	}
}
