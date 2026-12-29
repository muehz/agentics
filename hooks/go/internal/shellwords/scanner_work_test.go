package shellwords

import (
	"context"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// TestScannerWorkParserResubmission checks that the parser counts a duplicate scan by its child.
func TestScannerWorkParserResubmission(t *testing.T) {
	const command = "bash /ws/s.sh"
	const text = "echo ok\n"
	opts := parserFixtureOptions(budgetFixture{text: text})
	want, once := parseWithWork(command, opts)
	if len(want.Scripts) != 1 || !reflect.DeepEqual(want, ParseScripts(context.Background(), command, POSIX, opts)) {
		t.Fatal("expected the same expanded script with observation enabled")
	}
	_, normal, err := measureParserWork(once, func() (Result, parserWork) {
		return parseWithWork(command, opts)
	})
	if err != nil {
		t.Fatal(err)
	}

	// Resubmit the clean scan view in the real child before adoption.
	// Its work must survive alongside the parent's ordinary submission.
	lines := newScriptLines(text)
	repeat := func(child *parser) {
		child.markScriptTextConstructs(lines, 0, nil, nil, -1, true)
	}
	var twice parserWork
	got, repeated, err := measureParserWork(once, func() (Result, parserWork) {
		p := newParser(context.Background(), POSIX, opts)
		p.observing = true
		p.script.parseHook = repeat
		result := p.parse(command)
		twice = p.work
		return result, twice
	})
	if !reflect.DeepEqual(got, want) || repeated != normal {
		t.Fatalf("resubmission changed decision or allocations: single=%g repeated=%g", normal, repeated)
	}
	t.Logf("allocations single=%g repeated=%g", normal, repeated)
	if once.scannerCalls != 1 || once.scannerBytes != int64(len(text)) ||
		twice.scannerCalls != 2 || twice.scannerBytes != 2*int64(len(text)) {
		t.Fatalf("scanner submissions (calls/bytes): single=%d/%d repeated=%d/%d",
			once.scannerCalls, once.scannerBytes, twice.scannerCalls, twice.scannerBytes)
	}
	if err == nil || !strings.Contains(err.Error(), "parser work changed at sample 0:") {
		t.Fatalf("duplicate submission went undetected: %v", err)
	}
}

// TestScannerWorkParserFixtures checks that each script reaches the scanner once at full length.
func TestScannerWorkParserFixtures(t *testing.T) {
	const command = "bash /ws/s.sh"
	for _, f := range budgetFixtures() {
		opts := parserFixtureOptions(f)
		got, work := parseWithWork(command, opts)
		if err := f.check(got, nil); err != nil {
			t.Fatalf("%s/%d: %v", f.family, f.nominal, err)
		}
		if !reflect.DeepEqual(got, ParseScripts(context.Background(), command, POSIX, opts)) {
			t.Fatalf("%s/%d: observation changed the parse", f.family, f.nominal)
		}
		// Blanking preserves offsets, so the scanner gets the full script
		// even when the command parser gets only a heredoc opener.
		n := int64(f.actual)
		t.Logf("%s/%d: scanner=%d/%d prescan=%+v bodies=%+v", f.family, f.nominal,
			work.scannerCalls, work.scannerBytes, work.prescans, work.bodies)
		if work.scannerCalls != 1 || work.scannerBytes != n || work.prescans != (parserPass{1, n, n}) {
			t.Errorf("%s/%d: want one prescan and one scanner submission of %d bytes", f.family, f.nominal, n)
		}
		if f.family == "heredoc" {
			body := int64(f.nominal + len("\nEND\n"))
			if work.bodies != (parserPass{2, 2 * body, 2 * body}) {
				t.Errorf("heredoc/%d: want two independent body passes of %d bytes", f.nominal, body)
			}
		}
	}
}

// TestScannerWorkStaysOnSubmittingFork checks that only the submitting child records its scan.
func TestScannerWorkStaysOnSubmittingFork(t *testing.T) {
	p := newParser(context.Background(), POSIX, ScriptOptions{})
	p.observing = true
	lines := p.observer().newScriptLines("echo ${PATH:=x}\n")
	before := p.work
	child := p.fork()
	// The scan view was prepared on the parent. Only the child is still
	// observing, and its work must not reach the parent without adoption.
	p.observing = false
	child.markScriptTextConstructs(lines, 0, nil, nil, -1, true)
	p.markScriptTextConstructs(lines, 0, nil, nil, -1, true)
	if len(p.result.Invocations) != 1 || p.result.Invocations[0].Inspectable || !reflect.DeepEqual(p.result, child.result) {
		t.Fatal("expected the same refusal on both forks")
	}
	if p.work != before || child.work.scannerCalls != 1 || child.work.scannerBytes != int64(len(lines.scan)) {
		t.Fatalf("scanner work escaped its fork: parent=%d/%d child=%d/%d",
			p.work.scannerCalls, p.work.scannerBytes, child.work.scannerCalls, child.work.scannerBytes)
	}
}

// TestScannerWorkPasses checks separate counts for physical and joined lines while preserving hits.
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

// TestScannerWorkInnerSearches distinguishes submitted bytes from visits in overlapping searches.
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

// TestScannerWorkStable checks repeatable counters and unchanged scan hits and allocations.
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

// TestScannerWorkDetectsResubmission checks that a second allocation-free line scan adds work.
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
