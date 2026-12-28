package shellwords

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"
)

func parserFixtureOptions(f budgetFixture) ScriptOptions {
	return ScriptOptions{Reader: fakeReader{"/ws/s.sh": {Text: f.text, Bytes: len(f.text)}}, Context: provenPOSIX, Cwd: "/ws"}
}

func parseWithWork(command string, opts ScriptOptions) (Result, parserWork) {
	p := newParser(context.Background(), POSIX, opts)
	p.observing = true
	result := p.parse(command)
	return result, p.work
}

func TestParserWorkFixtures(t *testing.T) {
	for _, f := range budgetFixtures() {
		t.Run(fmt.Sprintf("%s/%d", f.family, f.nominal), func(t *testing.T) {
			opts := parserFixtureOptions(f)
			ctx := context.Background()
			const command = "bash /ws/s.sh"
			var want, got Result
			var work parserWork
			ordinary := testing.AllocsPerRun(budgetRepetitions, func() {
				want = ParseScripts(ctx, command, POSIX, opts)
			})
			observed := testing.AllocsPerRun(budgetRepetitions, func() {
				got, work = parseWithWork(command, opts)
			})
			if err := f.check(want, nil); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(want, got) {
				t.Fatal("observation changed parse result")
			}
			t.Logf("allocations ordinary=%g observed=%g work=%+v", ordinary, observed, work)
			if observed > ordinary {
				t.Errorf("observation added allocations: %g > %g", observed, ordinary)
			}
			n := int64(f.actual)
			if work.prescans != (parserPass{1, n, n}) || work.parameters.calls != 1 || work.parameters.bytes != n || work.parameters.visits == 0 ||
				work.extents.bytes != n || work.comments.visits == 0 || work.locations.calls == 0 {
				t.Fatalf("missing script work: %+v", work)
			}
			if work.commands != 2 || work.splits.calls != 2 || work.lexes.calls < int64(len(want.Invocations)+1) || work.tokens <= work.lexes.calls || work.nested == 0 {
				t.Fatalf("missing child parse: %+v", work)
			}
			switch f.family {
			case "heredoc":
				// Both extent discovery and parameter inspection walk the
				// body including its terminator. Only the opener reaches splitting.
				body := int64(f.nominal + 5)
				if work.bodies != (parserPass{2, 2 * body, 2 * body}) || work.blanks.visits != int64(f.nominal+1) || work.splits.bytes != int64(len(command)+len("cat <<'END'\n")) {
					t.Fatalf("body work lost before stripping: %+v", work)
				}
			case "quotes":
				if work.nested != 2 || work.tokens != 7 || work.rescans.visits < int64(f.nominal) {
					t.Fatalf("missing substitution work: %+v", work)
				}
			}
		})
	}
}

func TestParserWorkConcurrent(t *testing.T) {
	for _, f := range budgetFixtures() {
		opts := parserFixtureOptions(f)
		expected, want := parseWithWork("bash /ws/s.sh", opts)
		t.Run(fmt.Sprintf("%s/%d", f.family, f.nominal), func(t *testing.T) {
			t.Parallel()
			result, got := parseWithWork("bash /ws/s.sh", opts)
			if !reflect.DeepEqual(result, expected) || got != want {
				t.Fatalf("concurrent parse changed: got %+v want %+v", got, want)
			}
		})
	}
}

func TestParserWorkNestedTokens(t *testing.T) {
	const inner = "echo a b"
	const command = "bash -c '" + inner + "'"
	got, work := parseWithWork(command, ScriptOptions{})
	if !reflect.DeepEqual(got, Parse(command, POSIX)) || work.commands != 2 || work.nested != 1 || work.tokens != 6 || work.commandBytes != int64(len(command)+len(inner)) {
		t.Fatalf("nested command work: %+v", work)
	}
	// A second lex of the same segment must charge both its tokens and
	// its input, even if the caller discards the result.
	before := work
	work.lexSegmentInto(inner, POSIX, false, nil, nil)
	if work.tokens-before.tokens != 3 || work.lexes.calls-before.lexes.calls != 1 || work.lexes.bytes-before.lexes.bytes != int64(len(inner)) || work.lexes.visits-before.lexes.visits != int64(len(inner)) {
		t.Fatalf("missing second lex: before %+v after %+v", before, work)
	}
}

func TestParserWorkAbandonedFork(t *testing.T) {
	waitForNoLeakedForks(t)
	p := newParser(context.Background(), POSIX, ScriptOptions{})
	p.observing = true
	p.observer().prescan("before")
	before := p.work
	// Force timeout before any child work. After the caller returns, let
	// the child finish and verify that it only mutated its private copy.
	p.script.deadline = time.Now()
	release := make(chan struct{})
	finished := make(chan parserWork, 1)
	adopted := p.parseForked(func(child *parser) {
		<-release
		child.observer().prescan("late")
		finished <- child.work
	})
	close(release)
	waitForNoLeakedForks(t)
	select {
	case child := <-finished:
		if adopted || child.prescans != (parserPass{2, 10, 10}) || p.work != before {
			t.Fatalf("adopted=%v child=%+v parent=%+v", adopted, child, p.work)
		}
	default:
		t.Fatal("abandoned child did not complete")
	}
}

func TestParserWorkPrescanBoundary(t *testing.T) {
	for _, extra := range []int{0, 1} {
		body := strings.Repeat("\n", maxScriptLines+extra)
		opts := parserFixtureOptions(budgetFixture{text: body})
		got, work := parseWithWork("bash /ws/s.sh", opts)
		want := ParseScripts(context.Background(), "bash /ws/s.sh", POSIX, opts)
		n := int64(len(body))
		if !reflect.DeepEqual(got, want) || work.prescans != (parserPass{1, n, n}) {
			t.Fatalf("lines=%d: changed decision or incomplete prescan %+v", n, work)
		}
		if extra == 0 {
			if len(got.Scripts) != 1 || work.parameters.calls != 1 {
				t.Fatal("boundary script was not parsed")
			}
		} else if firstScriptReason(got) != "script-budget" || work.parameters.calls != 0 || work.commands != 1 {
			t.Fatal("oversize script passed prescan")
		}
	}
}

func TestParserWorkExtraPrescan(t *testing.T) {
	for _, f := range budgetFixtures() {
		if f.family != "heredoc" || f.nominal != 64<<10 {
			continue
		}
		opts := parserFixtureOptions(f)
		got, normal := parseWithWork("bash /ws/s.sh", opts)
		if err := f.check(got, nil); err != nil {
			t.Fatal(err)
		}
		p := newParser(context.Background(), POSIX, opts)
		p.observing = true
		if p.observer().prescan(f.text) != RuleNone || !reflect.DeepEqual(p.parse("bash /ws/s.sh"), got) {
			t.Fatal("extra pass changed the result")
		}
		a, b := normal.prescans, p.work.prescans
		if b.visits <= a.visits {
			t.Fatalf("64 KiB heredoc: extra prescan went undetected: visits=%d limit=%d", b.visits, a.visits)
		}
		n := int64(f.actual)
		if a != (parserPass{1, n, n}) || b != (parserPass{2, 2 * n, 2 * n}) {
			t.Fatalf("prescan: ordinary %+v, repeated %+v", a, b)
		}
		var probe parserWork
		if extra := testing.AllocsPerRun(budgetRepetitions, func() { probe.prescan(f.text) }); extra != 0 {
			t.Fatalf("extra pass allocated %g times", extra)
		}
		t.Logf("64 KiB heredoc prescan visits=%d repeated=%d", a.visits, b.visits)
		return
	}
	t.Fatal("missing 64 KiB heredoc fixture")
}
