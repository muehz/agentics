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

// TestParserWorkSearches checks that rescans count submitted bytes and actual visits separately.
func TestParserWorkSearches(t *testing.T) {
	t.Run("assignment token", func(t *testing.T) {
		const command = "echo ok"
		_, plain := parseWithWork(command, ScriptOptions{})
		_, typed := parseWithWork(command, parserFixtureOptions(budgetFixture{}))
		// Heredoc, grouping and lex capacity each search the whole command.
		// Prefix detection searches "echo" once, then twice more for typed input.
		if plain.searches != (parserPass{4, 25, 25}) || typed.searches != (parserPass{6, 33, 33}) {
			t.Fatalf("prefix searches plain=%+v typed=%+v", plain.searches, typed.searches)
		}
	})
	t.Run("parameter assignment", func(t *testing.T) {
		var work parserWork
		used, splits := work.scanParams("NAME=$1")
		if !used || splits || work.rescans != (parserPass{3, 10, 9}) {
			t.Fatalf("assignment rescans=%+v", work.rescans)
		}
	})
	t.Run("loop position and variable", func(t *testing.T) {
		var work parserWork
		used, _ := work.scanParams("  for item; do :; done")
		if !used || work.rescans != (parserPass{2, 22, 6}) {
			t.Fatalf("loop rescans=%+v", work.rescans)
		}
	})
	t.Run("inspection", func(t *testing.T) {
		const command = "bash --version"
		result, work := parseWithWork(command, ScriptOptions{})
		if !reflect.DeepEqual(result, Parse(command, POSIX)) || work.rescans != (parserPass{1, 14, 14}) {
			t.Fatalf("inspection rescans=%+v", work.rescans)
		}
	})
	t.Run("grouping", func(t *testing.T) {
		_, miss := parseWithWork("echo 'xxx'", ScriptOptions{})
		_, hit := parseWithWork("echo '(x)'", ScriptOptions{})
		if miss.searches.visits-hit.searches.visits != 3 {
			t.Fatalf("group search miss=%+v hit=%+v", miss.searches, hit.searches)
		}
	})
	t.Run("intro grouping", func(t *testing.T) {
		var miss, hit parserWork
		miss.readHeredocExtentsMode("cat <<END # xxx\nEND\n", false)
		hit.readHeredocExtentsMode("cat <<END # (xx\nEND\n", false)
		if miss.searches.visits-hit.searches.visits != 2 {
			t.Fatalf("intro group search miss=%+v hit=%+v", miss.searches, hit.searches)
		}
	})
	t.Run("split capacity", func(t *testing.T) {
		for _, size := range []int{63, 64} {
			command := "echo " + strings.Repeat("a", size-5)
			want := splitSegments(command, POSIX, new(int))
			var work parserWork
			for pass := int64(1); pass <= 2; pass++ {
				got := work.splitCommandSegments(context.Background(), command, POSIX, new(int), false)
				if !reflect.DeepEqual(got, want) {
					t.Fatal("repeating split changed segments")
				}
				var expected parserPass
				if size >= 64 {
					expected = parserPass{pass, pass * 64, pass * 64}
				}
				if work.searches != expected {
					t.Fatalf("size=%d pass=%d capacity searches=%+v want %+v", size, pass, work.searches, expected)
				}
			}
		}
	})
	t.Run("quoted body", func(t *testing.T) {
		const text = "cat <<'END'\nhello\nEND\n"
		h := readHeredocExtents(text)
		var work parserWork
		for pass := int64(1); pass <= 2; pass++ {
			got, sure, odd := work.blankQuotedAndComments(text, h.extents)
			if !sure || odd != 0 || got != "cat <<'END'\n     \nEND\n" {
				t.Fatal("repeating blanking changed the quoted body")
			}
			// The reverse search submits "hello\nEND" but stops after "\nEND".
			if want := (parserPass{pass, pass * 9, pass * 4}); work.searches != want {
				t.Fatalf("pass=%d closing line searches=%+v want %+v", pass, work.searches, want)
			}
		}
	})
	t.Run("empty unquoted body", func(t *testing.T) {
		var work parserWork
		end, used, ok := work.heredocBodiesUse("END\n", 0, []heredoc{{delimiter: "END"}})
		if !ok || used || end != 4 {
			t.Fatal("empty body changed parameter decision")
		}
		// Forward newline search followed by a reverse miss over "END".
		if work.searches != (parserPass{2, 7, 7}) {
			t.Fatalf("empty body searches=%+v", work.searches)
		}
	})
	t.Run("intro carriage return", func(t *testing.T) {
		var work parserWork
		var lexer heredocLexer
		const line = "abc\rde"
		lexer.inspect(line, nil, true, line, 0, &work)
		if work.searches != (parserPass{1, 6, 3}) {
			t.Fatalf("carriage return searches=%+v", work.searches)
		}
	})
	t.Run("substitution quote", func(t *testing.T) {
		var work parserWork
		var state lineState
		state.scan("\"$(\"abc\")\"", &work)
		if !state.clean() || work.searches != (parserPass{1, 6, 4}) {
			t.Fatalf("nested quote searches=%+v", work.searches)
		}
	})
	t.Run("location needle", func(t *testing.T) {
		var work parserWork
		lines := scriptLines{text: "echo", work: &work}
		if line, _ := lines.locate(0, "echo\nmore"); line != 1 || work.searches != (parserPass{1, 9, 5}) {
			t.Fatalf("line=%d needle searches=%+v", line, work.searches)
		}
	})
}

func measureParserWork(reference parserWork, parse func() (Result, parserWork)) (Result, float64, error) {
	var got Result
	// Sample zero is the AllocsPerRun warmup. Save the first mismatch
	// and defer formatting until after the allocation measurement.
	var mismatch parserWork
	sample, first := 0, -1
	allocs := testing.AllocsPerRun(budgetRepetitions, func() {
		var work parserWork
		got, work = parse()
		if work != reference && first < 0 {
			first, mismatch = sample, work
		}
		sample++
	})
	if first >= 0 {
		return got, allocs, fmt.Errorf("parser work changed at sample %d: got %+v want %+v", first, mismatch, reference)
	}
	return got, allocs, nil
}

// TestParserWorkEarlierExcess checks that later samples cannot hide an earlier extra search.
func TestParserWorkEarlierExcess(t *testing.T) {
	const command = "echo ok"
	want, reference := parseWithWork(command, ScriptOptions{})
	for _, excessAt := range []int{0, 1, budgetRepetitions - 1} {
		sample := 0
		got, _, err := measureParserWork(reference, func() (Result, parserWork) {
			result, work := parseWithWork(command, ScriptOptions{})
			if sample == excessAt {
				work.count(command, "\n")
			}
			sample++
			return result, work
		})
		if sample != budgetRepetitions+1 || !reflect.DeepEqual(got, want) {
			t.Fatal("expected warmup and all repetitions with unchanged final result")
		}
		if err == nil || !strings.Contains(err.Error(), fmt.Sprintf("parser work changed at sample %d:", excessAt)) {
			t.Errorf("extra search at sample %d followed by good samples: %v", excessAt, err)
		}
	}
}

// TestParserWorkFixtures checks for stable work counts without changing results or adding allocations.
func TestParserWorkFixtures(t *testing.T) {
	for _, f := range budgetFixtures() {
		t.Run(fmt.Sprintf("%s/%d", f.family, f.nominal), func(t *testing.T) {
			opts := parserFixtureOptions(f)
			ctx := context.Background()
			const command = "bash /ws/s.sh"
			var want Result
			ordinary := testing.AllocsPerRun(budgetRepetitions, func() {
				want = ParseScripts(ctx, command, POSIX, opts)
			})
			initial, work := parseWithWork(command, opts)
			got, observed, err := measureParserWork(work, func() (Result, parserWork) {
				return parseWithWork(command, opts)
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := f.check(want, nil); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(want, initial) || !reflect.DeepEqual(want, got) {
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
			case "benign":
				// Each repeated block contains one quoted heredoc.
				if want := 2 * int64(f.blocks); work.bodies.calls != want {
					t.Fatalf("heredoc body passes: got %d, want %d", work.bodies.calls, want)
				}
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
			default:
				t.Fatalf("unknown fixture family %q", f.family)
			}
		})
	}
}

// TestParserWorkConcurrent checks that concurrent parses keep results and counters independent.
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

// TestParserWorkNestedTokens checks that nested commands and repeated lexing charge tokens and bytes.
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

// TestParserWorkAbandonedFork checks that a timed-out child cannot change its parent's counters.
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

// TestParserWorkPrescanBoundary checks full prescan accounting at and just above the line limit.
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

// TestParserWorkExtraPrescan checks that an allocation-free second pass doubles recorded visits.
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
